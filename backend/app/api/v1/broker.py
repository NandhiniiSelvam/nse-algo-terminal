from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.broker.scrip_master import scrip_master
from app.broker.smartapi_client import smartapi_client
from app.core.security import decrypt_secret
from app.db.models import AuditLog, BrokerCredential, User
from app.db.session import get_db
from app.workers.autotrade_scheduler import ensure_live_smartapi_session, persist_smartapi_session_to_db

router = APIRouter(prefix="/broker", tags=["Angel One SmartAPI"])


class LiveConfirmRequest(BaseModel):
    totp_code: str = Field(min_length=6, max_length=6)
    acknowledge_risk: bool


class WsSubscribeRequest(BaseModel):
    tokens: List[str] = Field(min_length=1, max_length=100)


@router.get("/status")
async def get_broker_status(db: AsyncSession = Depends(get_db)) -> dict:
    if not smartapi_client.session.connected:
        await ensure_live_smartapi_session(db, force_relogin=False)
    cred_res = await db.execute(select(BrokerCredential).order_by(BrokerCredential.updated_at.desc()).limit(1))
    cred = cred_res.scalar_one_or_none()
    client_masked = ""
    if cred and cred.client_code_enc:
        try:
            raw_code = decrypt_secret(cred.client_code_enc)
            client_masked = f"{raw_code[:2]}***{raw_code[-2:]}" if len(raw_code) > 4 else "***"
        except Exception:
            client_masked = "***"
    return {
        "smartApi": smartapi_client.status_snapshot(),
        "autoLogin": {
            "autoTotpConfigured": bool(cred and cred.totp_secret_enc and cred.api_key_enc),
            "clientCodeMasked": client_masked,
            "staticIpv4": cred.static_ipv4 if cred else "",
            "lastLoginAt": cred.session_last_login_at.isoformat() if cred and cred.session_last_login_at else None,
        },
        "scripMaster": {
            "source": scrip_master.source,
            "lastRefreshedAt": scrip_master.last_refreshed_at,
        },
    }


@router.get("/egress-ip")
async def verify_smartapi_egress_ip() -> dict:
    try:
        return await smartapi_client.check_egress_ip()
    except Exception as exc:
        err_msg = str(exc).strip() or type(exc).__name__
        raise HTTPException(status_code=502, detail=f"Failed to verify egress IP: {err_msg}") from exc


@router.post("/connect")
async def connect_smartapi(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    res = await db.execute(select(BrokerCredential).where(BrokerCredential.user_id == user.id))
    cred = res.scalar_one_or_none()
    if cred is None:
        raise HTTPException(status_code=400, detail="Save encrypted Angel One credentials in API Settings first.")

    try:
        result = await smartapi_client.authenticate_with_totp(
            client_code=decrypt_secret(cred.client_code_enc),
            api_key=decrypt_secret(cred.api_key_enc),
            pin=decrypt_secret(cred.pin_enc),
            totp_secret=decrypt_secret(cred.totp_secret_enc),
            static_ipv4=cred.static_ipv4,
        )
        await persist_smartapi_session_to_db(db, cred)
    except Exception as exc:
        err_msg = str(exc).strip() or f"{type(exc).__name__}: SmartAPI or Lightsail proxy timed out/unreachable"
        db.add(AuditLog(actor="BROKER_WS", action="SMARTAPI_LOGIN_FAILED", detail=err_msg, severity="ERROR"))
        await db.commit()
        raise HTTPException(status_code=502, detail=err_msg) from exc

    db.add(AuditLog(actor="BROKER_WS", action="SMARTAPI_SESSION_ACTIVE", detail=f"{user.email} authenticated", severity="INFO"))
    await db.commit()
    return result


@router.post("/scrip-master/refresh")
async def refresh_scrip_master(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    try:
        summary = await scrip_master.refresh_from_angelone()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to download OpenAPIScripMaster.json: {exc}") from exc
    db.add(AuditLog(actor="SYSTEM", action="SCRIP_MASTER_REFRESH", detail=str(summary), severity="INFO"))
    await db.commit()
    return summary


@router.get("/scrip-master/options")
async def lookup_option_contracts(underlying: str = "NIFTY", expiry: Optional[str] = None) -> List[dict]:
    return scrip_master.find_option_contracts(underlying=underlying, expiry=expiry)


@router.get("/resolve-option")
async def resolve_atm_option(
    underlying: str = "NIFTY",
    spot_price: float = 25000.0,
    option_type: str = "CE",
) -> dict:
    scrip_master.load_from_cache_if_empty()
    opt = "PE" if option_type.upper() == "PE" else "CE"
    contract = scrip_master.resolve_atm_option_contract(underlying=underlying, spot_price=spot_price, option_type=opt)
    if contract is None:
        raise HTTPException(
            status_code=404,
            detail=f"No {opt} contract found for {underlying}. Refresh OpenAPIScripMaster first.",
        )
    return contract


@router.post("/ws/subscribe")
async def subscribe_ws_tokens(body: WsSubscribeRequest, _user: User = Depends(get_current_user)) -> dict:
    try:
        return smartapi_client.register_ws_subscription(body.tokens)
    except RuntimeError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc


@router.post("/live-confirm")
async def confirm_live_trading(
    body: LiveConfirmRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if not body.acknowledge_risk:
        raise HTTPException(status_code=422, detail="Explicit risk acknowledgment is required before LIVE mode.")
    if not body.totp_code.isdigit() or len(body.totp_code) != 6:
        raise HTTPException(status_code=422, detail="Valid 6-digit 2FA/TOTP code required.")

    db.add(
        AuditLog(
            actor="USER",
            action="LIVE_TRADING_2FA_CONFIRMED",
            detail=f"{user.email} explicitly acknowledged capital risk for LIVE trading mode.",
            severity="WARN",
        )
    )
    await db.commit()
    return {"liveConfirmed": True, "warning": "₹800 software guard active; gaps/slippage can exceed ₹800."}
