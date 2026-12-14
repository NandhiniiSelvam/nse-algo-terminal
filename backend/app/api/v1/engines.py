from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.risk import get_or_create_today_risk, serialize_risk
from app.api.v1.strategies import serialize_strategy
from app.db.models import Position, Strategy, Trade
from app.db.session import get_db
from app.engines.ai_analyst import ai_analyst
from app.engines.auto_selector import SelectorMode, auto_selector
from app.engines.backtester import backtesting_engine
from app.engines.capital_engine import capital_engine
from app.engines.execution_engine import execution_engine
from app.engines.market_intel import market_intel_engine
from app.engines.options_engine import assemble_option_chain, compute_defined_risk_spread_payoff
from app.engines.quality_scorer import quality_scorer
from app.schemas.domain import ExecutionEnv

router = APIRouter(prefix="/engines", tags=["Quantitative & AI Engines"])


class MarketAnalyzeRequest(BaseModel):
    candles: List[Dict[str, float]]
    prev_close: Optional[float] = None
    pcr: float = 1.0
    atm_iv: float = 14.0
    india_vix: Optional[float] = None
    avg_option_spread_pct: float = 0.35
    total_option_oi: int = 4_000_000


class OptionChainRequest(BaseModel):
    spot: float = Field(gt=0)
    underlying: Literal["NIFTY", "BANKNIFTY"] = "NIFTY"
    expiry: str
    days_to_expiry: float = Field(gt=0, default=3.0)
    ticks: List[Dict[str, Any]]


class CapitalAllocateRequest(BaseModel):
    available_funds_inr: float = Field(gt=0)
    custom_capital_override_inr: Optional[float] = None
    max_utilization_pct: float = Field(default=50.0, gt=0, le=85.0)


class AutoSelectRequest(BaseModel):
    mode: SelectorMode = "CONSERVATIVE"
    available_capital_inr: float = Field(gt=0)
    market_intel: Dict[str, Any]


class QualityScoreRequest(BaseModel):
    signal_strength: float = Field(ge=0.0, le=1.0)
    regime_suitable: bool
    spread_pct: float = Field(ge=0.0)
    oi: int = Field(ge=0)
    volatility_state: str = "NORMAL"
    risk_reward_ratio: float = Field(ge=0.0)
    historical_profit_factor: float = Field(ge=0.0)
    estimated_charges_inr: float = Field(ge=0.0)
    planned_reward_inr: float = Field(gt=0.0)


class BacktestRequest(BaseModel):
    candles: List[Dict[str, float]]
    initial_capital_inr: float = Field(default=100_000.0, gt=0)
    lot_size: int = Field(default=75, gt=0)
    sl_points: float = Field(default=12.0, gt=0)
    target_points: float = Field(default=24.0, gt=0)
    slippage_bps: float = Field(default=15.0, ge=0)
    spread_cost_pct: float = Field(default=0.35, ge=0)
    walk_forward_windows: int = Field(default=3, ge=1, le=10)


class PipelineDryRunRequest(BaseModel):
    env: ExecutionEnv = "PAPER"
    strategy_id: str
    contract: Dict[str, Any]
    side: Literal["BUY", "SELL"] = "BUY"
    order_type: Literal["LIMIT", "MARKET_MPP"] = "LIMIT"
    lots: int = Field(default=1, ge=1, le=10)
    sl_points: float = Field(default=2.5, gt=0)
    target_points: float = Field(default=6.0, gt=0)
    quality_score: int = Field(default=80, ge=0, le=100)
    min_quality_threshold: int = Field(default=65, ge=0, le=100)
    available_funds_inr: float = Field(default=100_000.0, gt=0)
    is_hedged_spread: bool = False


@router.post("/market-intel")
async def analyze_market(body: MarketAnalyzeRequest) -> dict:
    return market_intel_engine.analyze(
        body.candles,
        prev_close=body.prev_close,
        pcr=body.pcr,
        atm_iv=body.atm_iv,
        india_vix=body.india_vix,
        avg_option_spread_pct=body.avg_option_spread_pct,
        total_option_oi=body.total_option_oi,
    )


@router.post("/options/chain")
async def build_option_chain(body: OptionChainRequest) -> dict:
    chain = assemble_option_chain(
        spot=body.spot,
        underlying=body.underlying,
        expiry=body.expiry,
        ticks_by_strike=body.ticks,
        days_to_expiry=body.days_to_expiry,
    )
    return {"underlying": body.underlying, "spot": body.spot, "expiry": body.expiry, "contracts": chain}


@router.get("/options/spread-payoff")
async def get_spread_payoff(
    long_strike: float,
    short_strike: float,
    net_premium: float,
    is_credit: bool = True,
    quantity: int = 75,
) -> dict:
    return compute_defined_risk_spread_payoff(long_strike, short_strike, net_premium, is_credit, quantity)


@router.post("/capital/allocate")
async def allocate_capital(body: CapitalAllocateRequest, db: AsyncSession = Depends(get_db)) -> dict:
    res = await db.execute(select(Strategy))
    strats = [serialize_strategy(s) for s in res.scalars().all()]
    return capital_engine.allocate(
        available_funds_inr=body.available_funds_inr,
        custom_capital_override_inr=body.custom_capital_override_inr,
        strategies=strats,
        max_utilization_pct=body.max_utilization_pct,
    )


@router.post("/quality-score")
async def score_trade_quality(body: QualityScoreRequest) -> dict:
    return quality_scorer.score_trade(
        signal_strength=body.signal_strength,
        regime_suitable=body.regime_suitable,
        spread_pct=body.spread_pct,
        oi=body.oi,
        volatility_state=body.volatility_state,
        risk_reward_ratio=body.risk_reward_ratio,
        historical_profit_factor=body.historical_profit_factor,
        estimated_charges_inr=body.estimated_charges_inr,
        planned_reward_inr=body.planned_reward_inr,
    )


@router.post("/auto-select")
async def auto_select_strategies(body: AutoSelectRequest, db: AsyncSession = Depends(get_db)) -> dict:
    res = await db.execute(select(Strategy))
    strats = [serialize_strategy(s) for s in res.scalars().all()]
    return auto_selector.recommend(
        strategies=strats,
        market_intel=body.market_intel,
        available_capital_inr=body.available_capital_inr,
        mode=body.mode,
    )


@router.post("/execution/validate")
async def validate_18_step_execution(body: PipelineDryRunRequest, db: AsyncSession = Depends(get_db)) -> dict:
    s_res = await db.execute(select(Strategy).where(Strategy.id == body.strategy_id))
    strat = s_res.scalar_one_or_none()
    if strat is None:
        raise HTTPException(status_code=404, detail="Strategy not found")

    risk = serialize_risk(await get_or_create_today_risk(db, body.env))
    p_res = await db.execute(select(Position).where(Position.execution_env == body.env))
    open_pos = [
        {"symbol": p.symbol, "underlying": p.underlying, "optionType": p.option_type, "expiry": p.expiry, "side": p.side}
        for p in p_res.scalars().all()
    ]
    return execution_engine.run_pre_trade_pipeline(
        env=body.env,
        strategy=serialize_strategy(strat),
        contract=body.contract,
        side=body.side,
        order_type=body.order_type,
        lots=body.lots,
        sl_points=body.sl_points,
        target_points=body.target_points,
        quality_score=body.quality_score,
        min_quality_threshold=body.min_quality_threshold,
        available_funds_inr=body.available_funds_inr,
        risk_state=risk,
        open_positions=open_pos,
        is_hedged_spread=body.is_hedged_spread,
    )


@router.post("/backtest")
async def run_backtest(body: BacktestRequest) -> dict:
    try:
        return backtesting_engine.run_backtest(
            body.candles,
            initial_capital_inr=body.initial_capital_inr,
            lot_size=body.lot_size,
            sl_points=body.sl_points,
            target_points=body.target_points,
            slippage_bps=body.slippage_bps,
            spread_cost_pct=body.spread_cost_pct,
            walk_forward_windows=body.walk_forward_windows,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/ai-analyst")
async def run_ai_analyst(
    env: ExecutionEnv = Query(default="PAPER"),
    db: AsyncSession = Depends(get_db),
) -> dict:
    res = await db.execute(select(Trade).where(Trade.execution_env == env))
    trades = [
        {
            "strategyName": t.strategy_name,
            "regimeAtEntry": t.regime_at_entry,
            "grossPnlInr": t.gross_pnl_inr,
            "chargesInr": t.charges_inr,
            "netPnlInr": t.net_pnl_inr,
            "exitReason": t.exit_reason,
        }
        for t in res.scalars().all()
    ]
    return ai_analyst.analyze_trades(trades)


@router.get("/leaderboard")
async def get_strategy_leaderboard(db: AsyncSession = Depends(get_db)) -> List[dict]:
    res = await db.execute(select(Strategy))
    strats = [serialize_strategy(s) for s in res.scalars().all()]
    return ai_analyst.build_leaderboard(strats)
