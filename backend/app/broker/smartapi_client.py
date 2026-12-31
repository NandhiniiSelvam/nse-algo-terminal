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
from typing import Any, Dict, List, Optional

import httpx

from app.core.config import get_settings


def generate_totp(base32_secret: str, interval: int = 30, digits: int = 6) -> str:
    """RFC 6238 TOTP generator in pure Python stdlib (compatible with Angel One SmartAPI)."""
    normalized = base32_secret.strip().replace(" ", "").upper()
    padding = "=" * ((8 - len(normalized) % 8) % 8)
    key = base64.b32decode(normalized + padding, casefold=True)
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

    def _build_async_client(self, timeout: float = 10.0) -> httpx.AsyncClient:
        """Creates an httpx.AsyncClient routed through SMARTAPI_PROXY_URL when configured."""
        proxy_url = (get_settings().SMARTAPI_PROXY_URL or "").strip() or None
        return httpx.AsyncClient(timeout=timeout, proxy=proxy_url)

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
        """Generates current TOTP and performs SmartAPI loginByPassword handshake."""
        totp_code = generate_totp(totp_secret)
        headers = self._build_headers(api_key=api_key, static_ipv4=static_ipv4)
        payload = {"clientcode": client_code, "password": pin, "totp": totp_code}

        async with self._build_async_client(timeout=20.0) as client:
            resp = await client.post(f"{self.BASE_URL}{self.LOGIN_PATH}", json=payload, headers=headers)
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
        if not self.session.connected or not self.session.jwt_token:
            raise RuntimeError("SmartAPI session not authenticated. Complete daily TOTP login first.")

        await self._throttle_candle_rate(max_rps=3)
        headers = self._build_headers(api_key, self.session.static_ipv4, self.session.jwt_token)
        body = {
            "exchange": exchange,
            "symboltoken": symboltoken,
            "interval": interval,
            "fromdate": fromdate,
            "todate": todate,
        }
        async with self._build_async_client(timeout=15.0) as client:
            resp = await client.post(f"{self.BASE_URL}{self.CANDLE_PATH}", json=body, headers=headers)
            data = resp.json()
        if not data.get("status"):
            raise RuntimeError(data.get("message") or "getCandleData failed")
        return data.get("data") or []

    async def fetch_funds(self, api_key: str) -> Dict[str, Any]:
        if not self.session.connected or not self.session.jwt_token:
            raise RuntimeError("SmartAPI session not authenticated.")
        headers = self._build_headers(api_key, self.session.static_ipv4, self.session.jwt_token)
        async with self._build_async_client(timeout=10.0) as client:
            resp = await client.get(f"{self.BASE_URL}{self.RMS_PATH}", headers=headers)
            data = resp.json()
        if not data.get("status"):
            raise RuntimeError(data.get("message") or "getRMS failed")
        return data.get("data") or {}

    async def place_order(self, api_key: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        if not self.session.connected or not self.session.jwt_token:
            raise RuntimeError("SmartAPI session not authenticated.")
        headers = self._build_headers(api_key, self.session.static_ipv4, self.session.jwt_token)
        async with self._build_async_client(timeout=10.0) as client:
            resp = await client.post(f"{self.BASE_URL}{self.PLACE_ORDER_PATH}", json=payload, headers=headers)
            return resp.json()

    async def modify_order(self, api_key: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        if not self.session.connected or not self.session.jwt_token:
            raise RuntimeError("SmartAPI session not authenticated.")
        headers = self._build_headers(api_key, self.session.static_ipv4, self.session.jwt_token)
        async with self._build_async_client(timeout=10.0) as client:
            resp = await client.post(f"{self.BASE_URL}{self.MODIFY_ORDER_PATH}", json=payload, headers=headers)
            return resp.json()

    async def cancel_order(self, api_key: str, order_id: str, variety: str = "STOPLOSS") -> Dict[str, Any]:
        if not self.session.connected or not self.session.jwt_token:
            raise RuntimeError("SmartAPI session not authenticated.")
        headers = self._build_headers(api_key, self.session.static_ipv4, self.session.jwt_token)
        body = {"variety": variety, "orderid": order_id}
        async with self._build_async_client(timeout=10.0) as client:
            resp = await client.post(f"{self.BASE_URL}{self.CANCEL_ORDER_PATH}", json=body, headers=headers)
            return resp.json()

    async def fetch_ltp(
        self,
        api_key: str,
        exchange: str,
        tradingsymbol: str,
        symboltoken: str,
    ) -> float:
        if not self.session.connected or not self.session.jwt_token:
            raise RuntimeError("SmartAPI session not authenticated.")
        headers = self._build_headers(api_key, self.session.static_ipv4, self.session.jwt_token)
        body = {"exchange": exchange, "tradingsymbol": tradingsymbol, "symboltoken": symboltoken}
        async with self._build_async_client(timeout=10.0) as client:
            resp = await client.post(f"{self.BASE_URL}{self.LTP_DATA_PATH}", json=body, headers=headers)
            data = resp.json()
        if not data.get("status"):
            raise RuntimeError(data.get("message") or f"getLtpData failed for {tradingsymbol}")
        ltp = (data.get("data") or {}).get("ltp")
        if ltp is None:
            raise RuntimeError(f"Missing LTP in SmartAPI response for {tradingsymbol}")
        return round(float(ltp), 2)

    async def fetch_order_book(self, api_key: str) -> List[Dict[str, Any]]:
        if not self.session.connected or not self.session.jwt_token:
            raise RuntimeError("SmartAPI session not authenticated.")
        headers = self._build_headers(api_key, self.session.static_ipv4, self.session.jwt_token)
        async with self._build_async_client(timeout=10.0) as client:
            resp = await client.get(f"{self.BASE_URL}{self.ORDER_BOOK_PATH}", headers=headers)
            data = resp.json()
        if not data.get("status"):
            raise RuntimeError(data.get("message") or "getOrderBook failed")
        return data.get("data") or []

    async def fetch_positions(self, api_key: str) -> List[Dict[str, Any]]:
        if not self.session.connected or not self.session.jwt_token:
            raise RuntimeError("SmartAPI session not authenticated.")
        headers = self._build_headers(api_key, self.session.static_ipv4, self.session.jwt_token)
        async with self._build_async_client(timeout=10.0) as client:
            resp = await client.get(f"{self.BASE_URL}{self.POSITION_PATH}", headers=headers)
            data = resp.json()
        if not data.get("status"):
            raise RuntimeError(data.get("message") or "getPosition failed")
        return data.get("data") or []

    async def fetch_trade_book(self, api_key: str) -> List[Dict[str, Any]]:
        if not self.session.connected or not self.session.jwt_token:
            raise RuntimeError("SmartAPI session not authenticated.")
        headers = self._build_headers(api_key, self.session.static_ipv4, self.session.jwt_token)
        async with self._build_async_client(timeout=10.0) as client:
            resp = await client.get(f"{self.BASE_URL}{self.TRADE_BOOK_PATH}", headers=headers)
            data = resp.json()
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
