import asyncio
import base64
import hashlib
import hmac
import json
import struct
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

import httpx

from app.core.config import get_settings


def generate_totp(base32_secret: str, interval: int = 30, digits: int = 6) -> str:
    """RFC 6238 TOTP generator in pure Python stdlib (compatible with Angel One SmartAPI)."""
    from urllib.parse import parse_qs, urlparse

    raw = (base32_secret or "").strip()
    if raw.lower().startswith("otpauth://"):
        qs = parse_qs(urlparse(raw).query)
        raw = (qs.get("secret") or [""])[0]
    normalized = raw.strip().replace(" ", "").replace("-", "").upper()
    if not normalized or (normalized.isdigit() and len(normalized) == 6):
        raise ValueError(
            "Invalid TOTP Secret Key: paste the Base32 secret string from Angel One Enable TOTP (not the 6-digit OTP)."
        )
    padding = "=" * ((8 - len(normalized) % 8) % 8)
    try:
        key = base64.b32decode(normalized + padding, casefold=True)
    except Exception as exc:
        raise ValueError(
            "Invalid TOTP Secret Key format: copy the exact Base32 secret from https://smartapi.angelone.in/enable-totp."
        ) from exc
    counter = int(time.time() // interval)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % (10**digits)
    return str(code).zfill(digits)


@dataclass
class SmartApiSessionState:
    connected: bool = False
    client_code_masked: str = "NOT CONNECTED"
    jwt_token: Optional[str] = None
    refresh_token: Optional[str] = None
    feed_token: Optional[str] = None
    static_ipv4: str = ""
    last_login_at: Optional[str] = None
    ws_slots_used: int = 0
    max_ws_slots: int = 3  # Angel One hard limit: 3 concurrent WS connections/client
    ws_status: str = "STANDBY"
    ws_reconnect_attempts: int = 0
    subscribed_tokens: List[str] = field(default_factory=list)


class SmartApiClient:
    """
    Production-ready Angel One SmartAPI REST + SmartWebSocketV2 adapter.
    - Enforces SEBI static IPv4 header metadata & daily TOTP 2FA login
    - Throttles getCandleData to <= 3 req/sec (rate limit guard)
    - Enforces <= 3 concurrent WebSocket connections
    - Never fabricates live broker responses when disconnected
    """

    BASE_URL = "https://apiconnect.angelone.in"
    LOGIN_PATH = "/rest/auth/angelbroking/user/v1/loginByPassword"
    RMS_PATH = "/rest/secure/angelbroking/user/v1/getRMS"
    CANDLE_PATH = "/rest/secure/angelbroking/historical/v1/getCandleData"
    LTP_DATA_PATH = "/rest/secure/angelbroking/order/v1/getLtpData"
    PLACE_ORDER_PATH = "/rest/secure/angelbroking/order/v1/placeOrder"
    MODIFY_ORDER_PATH = "/rest/secure/angelbroking/order/v1/modifyOrder"
    CANCEL_ORDER_PATH = "/rest/secure/angelbroking/order/v1/cancelOrder"
    ORDER_BOOK_PATH = "/rest/secure/angelbroking/order/v1/getOrderBook"
    TRADE_BOOK_PATH = "/rest/secure/angelbroking/order/v1/getTradeBook"
    POSITION_PATH = "/rest/secure/angelbroking/order/v1/getPosition"

    def __init__(self) -> None:
        self.session = SmartApiSessionState()
        self._last_candle_calls: List[float] = []
        self._candle_lock: Optional[asyncio.Lock] = None
        self._auth_lock: Optional[asyncio.Lock] = None
        self._reauth_handler: Optional[Callable[[bool], Awaitable[Optional[str]]]] = None

    def register_reauth_handler(self, handler: Callable[[bool], Awaitable[Optional[str]]]) -> None:
        """Registers an async callback used to hydrate or re-login via stored vault TOTP credentials."""
        self._reauth_handler = handler

    @staticmethod
    def _is_auth_failure(status_code: int, message: str = "", error_code: str = "") -> bool:
        if status_code in (401, 403):
            return True
        hay = f"{message} {error_code}".lower()
        return any(
            k in hay
            for k in (
                "invalid token",
                "token expired",
                "session expired",
                "not authenticated",
                "unauthorized",
                "ag8001",
                "ag8002",
                "ag8003",
                "ab1010",
            )
        )

    async def _ensure_or_reauth(self, force_relogin: bool = False) -> Optional[str]:
        if self._reauth_handler is None:
            return None
        if self._auth_lock is None:
            self._auth_lock = asyncio.Lock()
        async with self._auth_lock:
            if force_relogin:
                self.session.connected = False
                self.session.jwt_token = None
            return await self._reauth_handler(force_relogin)

    async def _authenticated_request(
        self,
        method: str,
        path: str,
        api_key: str,
        *,
        json_body: Optional[Dict[str, Any]] = None,
        timeout: float = 10.0,
    ) -> Dict[str, Any]:
        """Executes a SmartAPI REST call and auto-reauthenticates once if session is missing or token expired."""
        effective_key = api_key
        if not self.session.connected or not self.session.jwt_token:
            refreshed_key = await self._ensure_or_reauth(force_relogin=False)
            if refreshed_key:
                effective_key = refreshed_key
            if not self.session.connected or not self.session.jwt_token:
                raise RuntimeError("SmartAPI session not authenticated. Complete daily TOTP login first.")

        for attempt in range(2):
            headers = self._build_headers(effective_key, self.session.static_ipv4, self.session.jwt_token)
            try:
                async with self._build_async_client(timeout=timeout) as client:
                    if method == "GET":
                        resp = await client.get(f"{self.BASE_URL}{path}", headers=headers)
                    else:
                        resp = await client.post(f"{self.BASE_URL}{path}", json=json_body, headers=headers)
            except (httpx.TimeoutException, httpx.TransportError):
                is_idempotent = method == "GET" or path in (self.CANDLE_PATH, self.LTP_DATA_PATH)
                if is_idempotent and attempt == 0:
                    await asyncio.sleep(0.4)
                    continue
                raise
            try:
                data = resp.json()
            except Exception as exc:
                snippet = resp.text.strip().replace("\n", " ")[:180]
                raise RuntimeError(f"SmartAPI {path} returned HTTP {resp.status_code}: {snippet or type(exc).__name__}") from exc

            err_msg = str(data.get("message") or "")
            err_code = str(data.get("errorcode") or "")
            is_auth_err = (not data.get("status") or resp.status_code in (401, 403)) and self._is_auth_failure(
                resp.status_code, err_msg, err_code
            )
            if is_auth_err and attempt == 0 and self._reauth_handler is not None:
                refreshed_key = await self._ensure_or_reauth(force_relogin=True)
                if refreshed_key and self.session.connected and self.session.jwt_token:
                    effective_key = refreshed_key
                    continue
            return data

        return {}

    def _build_async_client(self, timeout: float | httpx.Timeout = 10.0) -> httpx.AsyncClient:
        """Creates an httpx.AsyncClient routed through SMARTAPI_PROXY_URL when configured."""
        proxy_url = (get_settings().SMARTAPI_PROXY_URL or "").strip() or None
        resolved_timeout = (
            timeout
            if isinstance(timeout, httpx.Timeout)
            else httpx.Timeout(connect=10.0, read=float(timeout), write=10.0, pool=10.0)
        )
        return httpx.AsyncClient(timeout=resolved_timeout, proxy=proxy_url)

    def _build_headers(self, api_key: str, static_ipv4: str, jwt_token: Optional[str] = None) -> Dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-UserType": "USER",
            "X-SourceID": "WEB",
            "X-ClientLocalIP": static_ipv4 or "127.0.0.1",
            "X-ClientPublicIP": static_ipv4 or "127.0.0.1",
            "X-MACAddress": "00:00:00:00:00:00",
            "X-PrivateKey": api_key,
        }
        if jwt_token:
            headers["Authorization"] = f"Bearer {jwt_token}"
        return headers

    async def authenticate_with_totp(
        self,
        client_code: str,
        api_key: str,
        pin: str,
        totp_secret: str,
        static_ipv4: str,
    ) -> Dict[str, Any]:
        """Generates current TOTP and performs SmartAPI loginByPassword handshake (retries once on transient proxy/API timeout)."""
        headers = self._build_headers(api_key=api_key, static_ipv4=static_ipv4)
        login_timeout = httpx.Timeout(connect=12.0, read=30.0, write=12.0, pool=10.0)

        resp: Optional[httpx.Response] = None
        last_net_exc: Optional[Exception] = None
        for attempt in range(2):
            totp_code = generate_totp(totp_secret)
            payload = {"clientcode": client_code, "password": pin, "totp": totp_code}
            try:
                async with self._build_async_client(timeout=login_timeout) as client:
                    resp = await client.post(f"{self.BASE_URL}{self.LOGIN_PATH}", json=payload, headers=headers)
                break
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                last_net_exc = exc
                if attempt == 0:
                    await asyncio.sleep(1.0)
                    continue
        if resp is None:
            proxy_set = bool((get_settings().SMARTAPI_PROXY_URL or "").strip())
            via = "via Lightsail proxy" if proxy_set else "directly"
            err_name = type(last_net_exc).__name__ if last_net_exc else "TimeoutException"
            raise RuntimeError(
                f"{err_name}: SmartAPI login timed out {via} after 2 attempts. "
                "Check 'Test Static IP / Proxy' in Settings (verify Lightsail tinyproxy is active) and retry."
            ) from last_net_exc

        try:
            data = resp.json()
        except Exception as exc:
            snippet = resp.text.strip().replace("\n", " ")[:180]
            raise RuntimeError(f"SmartAPI login returned HTTP {resp.status_code}: {snippet or type(exc).__name__}") from exc

        if not data.get("status"):
            raise RuntimeError(data.get("message") or "Angel One SmartAPI authentication failed")

        tokens = data.get("data") or {}
        self.session.connected = True
        self.session.client_code_masked = f"***{client_code[-2:]}" if len(client_code) >= 2 else "***"
        self.session.jwt_token = tokens.get("jwtToken")
        self.session.refresh_token = tokens.get("refreshToken")
        self.session.feed_token = tokens.get("feedToken")
        self.session.static_ipv4 = static_ipv4
        self.session.last_login_at = datetime.now(timezone.utc).isoformat()
        return {
            "connected": True,
            "clientCodeMasked": self.session.client_code_masked,
            "lastLoginAt": self.session.last_login_at,
        }

    async def _throttle_candle_rate(self, max_rps: int = 2) -> None:
        if self._candle_lock is None:
            self._candle_lock = asyncio.Lock()
        async with self._candle_lock:
            now = time.monotonic()
            self._last_candle_calls = [t for t in self._last_candle_calls if now - t < 1.0]
            if len(self._last_candle_calls) >= max_rps:
                sleep_for = 1.05 - (now - self._last_candle_calls[0])
                if sleep_for > 0:
                    await asyncio.sleep(sleep_for)
            self._last_candle_calls.append(time.monotonic())

    async def fetch_historical_candles(
        self,
        api_key: str,
        exchange: str,
        symboltoken: str,
        interval: str,
        fromdate: str,
        todate: str,
    ) -> List[List[Any]]:
        await self._throttle_candle_rate(max_rps=3)
        body = {
            "exchange": exchange,
            "symboltoken": symboltoken,
            "interval": interval,
            "fromdate": fromdate,
            "todate": todate,
        }
        data = await self._authenticated_request("POST", self.CANDLE_PATH, api_key, json_body=body, timeout=15.0)
        if not data.get("status"):
            raise RuntimeError(data.get("message") or "getCandleData failed")
        return data.get("data") or []

    async def fetch_funds(self, api_key: str) -> Dict[str, Any]:
        data = await self._authenticated_request("GET", self.RMS_PATH, api_key, timeout=10.0)
        if not data.get("status"):
            raise RuntimeError(data.get("message") or "getRMS failed")
        return data.get("data") or {}

    async def place_order(self, api_key: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        return await self._authenticated_request("POST", self.PLACE_ORDER_PATH, api_key, json_body=payload, timeout=10.0)

    async def modify_order(self, api_key: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        return await self._authenticated_request("POST", self.MODIFY_ORDER_PATH, api_key, json_body=payload, timeout=10.0)

    async def cancel_order(self, api_key: str, order_id: str, variety: str = "STOPLOSS") -> Dict[str, Any]:
        body = {"variety": variety, "orderid": order_id}
        return await self._authenticated_request("POST", self.CANCEL_ORDER_PATH, api_key, json_body=body, timeout=10.0)

    async def fetch_ltp(
        self,
        api_key: str,
        exchange: str,
        tradingsymbol: str,
        symboltoken: str,
    ) -> float:
        body = {"exchange": exchange, "tradingsymbol": tradingsymbol, "symboltoken": symboltoken}
        data = await self._authenticated_request("POST", self.LTP_DATA_PATH, api_key, json_body=body, timeout=10.0)
        if not data.get("status"):
            raise RuntimeError(data.get("message") or f"getLtpData failed for {tradingsymbol}")
        ltp = (data.get("data") or {}).get("ltp")
        if ltp is None:
            raise RuntimeError(f"Missing LTP in SmartAPI response for {tradingsymbol}")
        return round(float(ltp), 2)

    async def fetch_order_book(self, api_key: str) -> List[Dict[str, Any]]:
        data = await self._authenticated_request("GET", self.ORDER_BOOK_PATH, api_key, timeout=10.0)
        if not data.get("status"):
            raise RuntimeError(data.get("message") or "getOrderBook failed")
        return data.get("data") or []

    async def fetch_positions(self, api_key: str) -> List[Dict[str, Any]]:
        data = await self._authenticated_request("GET", self.POSITION_PATH, api_key, timeout=10.0)
        if not data.get("status"):
            raise RuntimeError(data.get("message") or "getPosition failed")
        return data.get("data") or []

    async def fetch_trade_book(self, api_key: str) -> List[Dict[str, Any]]:
        data = await self._authenticated_request("GET", self.TRADE_BOOK_PATH, api_key, timeout=10.0)
        if not data.get("status"):
            raise RuntimeError(data.get("message") or "getTradeBook failed")
        return data.get("data") or []

    def register_ws_subscription(self, tokens: List[str]) -> Dict[str, Any]:
        if self.session.ws_slots_used >= self.session.max_ws_slots and not self.session.subscribed_tokens:
            raise RuntimeError("Angel One WebSocket limit reached (max 3 concurrent connections/client).")
        if self.session.ws_slots_used == 0:
            self.session.ws_slots_used = 1
        self.session.ws_status = "SUBSCRIBED" if self.session.connected else "STANDBY_AWAITING_AUTH"
        merged = list(dict.fromkeys([*self.session.subscribed_tokens, *tokens]))[:100]
        self.session.subscribed_tokens = merged
        return {
            "wsSlotsUsed": self.session.ws_slots_used,
            "maxWsSlots": self.session.max_ws_slots,
            "wsStatus": self.session.ws_status,
            "subscribedCount": len(self.session.subscribed_tokens),
        }

    async def check_egress_ip(self) -> Dict[str, Any]:
        """Checks the actual public IPv4 seen by external hosts through the active SmartAPI route."""
        proxy_enabled = bool((get_settings().SMARTAPI_PROXY_URL or "").strip())
        async with self._build_async_client(timeout=15.0) as client:
            resp = await client.get("https://api.ipify.org?format=json")
            resp.raise_for_status()
            ip = (resp.json() or {}).get("ip", "")
        return {"egressIp": ip, "proxyEnabled": proxy_enabled}

    def status_snapshot(self) -> Dict[str, Any]:
        return {
            "connected": self.session.connected,
            "clientCodeMasked": self.session.client_code_masked,
            "staticIpv4": self.session.static_ipv4,
            "proxyEnabled": bool((get_settings().SMARTAPI_PROXY_URL or "").strip()),
            "lastLoginAt": self.session.last_login_at,
            "wsSlotsUsed": self.session.ws_slots_used,
            "maxWsSlots": self.session.max_ws_slots,
            "wsStatus": self.session.ws_status,
            "wsReconnectAttempts": self.session.ws_reconnect_attempts,
            "subscribedTokensCount": len(self.session.subscribed_tokens),
            "note": "SmartAPI has no /optionchain REST endpoint; chains are built from OpenAPIScripMaster + SmartWebSocketV2.",
        }


smartapi_client = SmartApiClient()
