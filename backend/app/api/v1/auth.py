from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.security import create_access_token, hash_password, verify_password
from app.db.models import AuditLog, User
from app.db.session import get_db
from app.schemas.domain import LoginRequest, RegisterRequest, TokenResponse

router = APIRouter(prefix="/auth", tags=["Authentication"])


@router.post("/login", response_model=TokenResponse)
async def login(body: LoginRequest, db: AsyncSession = Depends(get_db)) -> TokenResponse:
    res = await db.execute(select(User).where(User.email == body.email))
    user = res.scalar_one_or_none()
    if user is None or not verify_password(body.password, user.password_hash):
        db.add(AuditLog(actor="USER", action="LOGIN_FAILED", detail=f"Failed login for {body.email}", severity="WARN"))
        await db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or passphrase")

    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Operator account disabled")

    token = create_access_token(subject=user.email, role=user.role)
    db.add(AuditLog(actor="USER", action="LOGIN_SUCCESS", detail=f"Session issued for {user.email}", severity="INFO"))
    await db.commit()
    return TokenResponse(access_token=token, email=user.email, role=user.role)


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
async def register(body: RegisterRequest, db: AsyncSession = Depends(get_db)) -> TokenResponse:
    existing = await db.execute(select(User).where(User.email == body.email))
    if existing.scalar_one_or_none() is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Operator email already registered")

    user = User(email=body.email, password_hash=hash_password(body.password), role="operator", is_active=True)
    db.add(user)
    db.add(AuditLog(actor="USER", action="OPERATOR_REGISTERED", detail=f"Created user {body.email}", severity="INFO"))
    await db.commit()

    token = create_access_token(subject=user.email, role=user.role)
    return TokenResponse(access_token=token, email=user.email, role=user.role)


@router.get("/me")
async def get_me(user: User = Depends(get_current_user)) -> dict:
    return {"id": user.id, "email": user.email, "role": user.role, "is_active": user.is_active}
