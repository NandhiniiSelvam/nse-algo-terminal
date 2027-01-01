from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.broker.smartapi_client import generate_totp
from app.core.security import decrypt_secret, encrypt_secret, mask_secret
from app.db.models import AuditLog, BrokerCredential, User
from app.db.session import get_db
from app.schemas.domain import BrokerSettingsMaskedResponse, BrokerSettingsRequest

router = APIRouter(prefix="/settings", tags=["Broker & Compliance Settings"])


@router.get("/broker", response_model=BrokerSettingsMaskedResponse)
async def get_broker_settings(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> BrokerSettingsMaskedResponse:
    res = await db.execute(select(BrokerCredential).where(BrokerCredential.user_id == user.id))
    cred = res.scalar_one_or_none()
    if cred is None:
        return BrokerSettingsMaskedResponse(
            configured=False,
            broker_name="Angel One SmartAPI",
            client_code_masked="NOT CONFIGURED",
            api_key_masked="",
            static_ipv4="",
            max_ops=9,
            details={"vaultEncryption": "Fernet AES-128-CBC + HMAC-SHA256"},
        )

    client_plain = decrypt_secret(cred.client_code_enc)
    api_plain = decrypt_secret(cred.api_key_enc)
    return BrokerSettingsMaskedResponse(
        configured=True,
        broker_name=cred.broker_name,
        client_code_masked=mask_secret(client_plain, 2),
        api_key_masked=mask_secret(api_plain, 4),
        static_ipv4=cred.static_ipv4,
        max_ops=cred.max_ops,
        updated_at=cred.updated_at.isoformat() if cred.updated_at else None,
        details={"vaultEncryption": "Fernet AES-128-CBC + HMAC-SHA256", "secretsExposedToFrontend": False},
    )


@router.put("/broker", response_model=BrokerSettingsMaskedResponse)
async def save_broker_settings(
    body: BrokerSettingsRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> BrokerSettingsMaskedResponse:
    try:
        generate_totp(body.totp_secret)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    res = await db.execute(select(BrokerCredential).where(BrokerCredential.user_id == user.id))
    cred = res.scalar_one_or_none()

    if cred is None:
        cred = BrokerCredential(user_id=user.id)
        db.add(cred)

    cred.client_code_enc = encrypt_secret(body.client_code)
    cred.api_key_enc = encrypt_secret(body.api_key)
    cred.pin_enc = encrypt_secret(body.pin)
    cred.totp_secret_enc = encrypt_secret(body.totp_secret)
    cred.static_ipv4 = body.static_ipv4
    cred.max_ops = body.max_ops
    cred.jwt_token_enc = ""
    cred.refresh_token_enc = ""
    cred.feed_token_enc = ""
    cred.session_last_login_at = None

    db.add(
        AuditLog(
            actor="USER",
            action="BROKER_CREDENTIALS_ENCRYPTED",
            detail=f"{user.email} stored encrypted SmartAPI credentials (Static IPv4: {body.static_ipv4}, OPS={body.max_ops})",
            severity="INFO",
        )
    )
    await db.commit()
    await db.refresh(cred)

    return BrokerSettingsMaskedResponse(
        configured=True,
        broker_name=cred.broker_name,
        client_code_masked=mask_secret(body.client_code, 2),
        api_key_masked=mask_secret(body.api_key, 4),
        static_ipv4=cred.static_ipv4,
        max_ops=cred.max_ops,
        updated_at=cred.updated_at.isoformat() if cred.updated_at else None,
        details={"vaultEncryption": "Fernet AES-128-CBC + HMAC-SHA256", "secretsExposedToFrontend": False},
    )
