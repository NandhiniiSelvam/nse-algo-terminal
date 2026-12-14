from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, EmailStr, Field

ExecutionEnv = Literal["DEMO", "PAPER", "LIVE"]


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=4)


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    email: str
    role: str


class StrategyRulesSchema(BaseModel):
    entryConditions: List[str] = Field(default_factory=list)
    exitConditions: List[str] = Field(default_factory=list)
    instrumentSelection: str = "Unconfigured"
    expiryPreference: str = "WEEKLY_CURRENT"
    optionSidePolicy: str = "BUY_ONLY"
    nakedSellingAllowed: Literal[False] = False
    uploadedFileName: Optional[str] = None


class StrategyCreateRequest(BaseModel):
    code: str = Field(min_length=2, max_length=64)
    name: str = Field(min_length=2, max_length=128)
    description: str = ""
    segment: str = "NIFTY_OPTIONS"
    required_capital_inr: float = Field(gt=0, default=25000.0)
    margin_required_inr: float = Field(gt=0, default=15000.0)
    risk_per_trade_inr: float = Field(gt=0, le=800, default=200.0)
    stop_loss_config: str = ""
    target_config: str = ""
    suitable_regimes: List[str] = Field(default_factory=list)
    rules: StrategyRulesSchema


class StrategyStatusUpdate(BaseModel):
    status: Literal["ACTIVE", "PAUSED", "PAPER", "DRAFT"]
    execution_mode: Optional[Literal["PAPER", "LIVE", "UNASSIGNED"]] = None


class RiskUpdateRequest(BaseModel):
    daily_max_loss_inr: Optional[float] = Field(default=None, gt=0, le=50000)
    initial_risk_per_trade_inr: Optional[float] = Field(default=None, gt=0, le=5000)
    max_concurrent_planned_risk_inr: Optional[float] = Field(default=None, gt=0, le=50000)
    max_open_positions: Optional[int] = Field(default=None, ge=1, le=20)
    max_consecutive_losses: Optional[int] = Field(default=None, ge=1, le=20)
    daily_trade_limit: Optional[int] = Field(default=None, ge=1, le=100)


class ShutdownRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class OrderCreateRequest(BaseModel):
    execution_env: ExecutionEnv = "PAPER"
    strategy_id: Optional[str] = None
    strategy_name: str
    symbol: str
    side: Literal["BUY", "SELL"]
    order_type: Literal["LIMIT", "MARKET_MPP", "SL_L", "SL_M"] = "LIMIT"
    quantity: int = Field(gt=0)
    price: float = Field(gt=0)
    trigger_price: Optional[float] = None
    trade_quality_score: int = Field(ge=0, le=100)
    min_quality_threshold: int = Field(default=65, ge=0, le=100)
    planned_risk_inr: float = Field(gt=0, default=200.0)
    is_hedged_spread: bool = False


class BrokerSettingsRequest(BaseModel):
    client_code: str = Field(min_length=2, max_length=64)
    api_key: str = Field(min_length=4, max_length=256)
    pin: str = Field(min_length=4, max_length=32)
    totp_secret: str = Field(min_length=4, max_length=256)
    static_ipv4: str = Field(min_length=7, max_length=64)
    max_ops: int = Field(default=9, ge=1, le=9)


class BrokerSettingsMaskedResponse(BaseModel):
    configured: bool
    broker_name: str
    client_code_masked: str
    api_key_masked: str
    static_ipv4: str
    max_ops: int
    sebi_ops_limit: int = 10
    updated_at: Optional[str] = None
    details: Dict[str, Any] = Field(default_factory=dict)
