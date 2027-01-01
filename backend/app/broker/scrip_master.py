import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

import httpx

IST = timezone(timedelta(hours=5, minutes=30))
SCRIP_MASTER_URL = "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json"
LOCAL_CACHE_PATH = Path(__file__).resolve().parent.parent.parent / "scrip_master_cache.json"


def _parse_expiry_date(raw_expiry: str) -> Optional[date]:
    cleaned = raw_expiry.strip().upper().replace("-", "")
    for fmt in ("%d%b%Y", "%Y%m%d"):
        try:
            return datetime.strptime(cleaned, fmt).date()
        except ValueError:
            continue
    return None


def _normalize_strike(raw_strike: Any, spot_price: float) -> float:
    val = float(raw_strike)
    # Angel One OpenAPIScripMaster stores strikes scaled by 100 (e.g. 25500 -> 2550000.000000)
    if val >= 100_000.0 and abs((val / 100.0) - spot_price) < abs(val - spot_price):
        return round(val / 100.0, 2)
    return round(val, 2)


class ScripMasterService:
    """
    Parses Angel One's daily OpenAPIScripMaster.json to index NFO Options (NIFTY, BANKNIFTY, etc.)
    and NSE Equity tokens, lot sizes, strikes, and expiries.
    """

    def __init__(self) -> None:
        self._records: List[Dict[str, Any]] = []
        self.last_refreshed_at: Optional[str] = None
        self.source: str = "UNLOADED"

    def load_records(self, records: List[Dict[str, Any]], source: str = "CACHE") -> int:
        self._records = [
            r
            for r in records
            if r.get("exch_seg") in ("NFO", "NSE", "BFO", "BSE")
            and r.get("instrumenttype") in ("OPTIDX", "OPTSTK", "FUTIDX", "")
        ]
        self.source = source
        return len(self._records)

    async def refresh_from_angelone(self) -> Dict[str, Any]:
        import asyncio
        import gc

        async with httpx.AsyncClient(timeout=45.0) as client:
            resp = await client.get(SCRIP_MASTER_URL)
            resp.raise_for_status()
            raw_bytes = resp.content

        def _extract_compact(payload_bytes: bytes) -> List[Dict[str, Any]]:
            raw = json.loads(payload_bytes)
            compact: List[Dict[str, Any]] = []
            extras = 0
            for r in raw:
                seg = r.get("exch_seg")
                if seg not in ("NFO", "NSE", "BFO", "BSE"):
                    continue
                inst = r.get("instrumenttype")
                name_up = str(r.get("name", "")).upper()
                if seg in ("NFO", "BFO") and inst == "OPTIDX" and name_up in ("NIFTY", "SENSEX"):
                    compact.append(
                        {
                            "token": r.get("token"),
                            "symbol": r.get("symbol"),
                            "name": r.get("name"),
                            "expiry": r.get("expiry"),
                            "strike": r.get("strike"),
                            "lotsize": r.get("lotsize"),
                            "instrumenttype": inst,
                            "exch_seg": seg,
                        }
                    )
                elif extras < 2000 and inst in ("OPTIDX", "OPTSTK", "FUTIDX", ""):
                    compact.append(r)
                    extras += 1
            raw.clear()
            del raw
            gc.collect()
            return compact

        compact_rows = await asyncio.to_thread(_extract_compact, raw_bytes)
        del raw_bytes
        LOCAL_CACHE_PATH.write_text(json.dumps(compact_rows), encoding="utf-8")
        count = self.load_records(compact_rows, source="ANGELONE_LIVE_MASTER")
        from datetime import datetime, timezone

        self.last_refreshed_at = datetime.now(timezone.utc).isoformat()
        return {"loadedCount": count, "source": self.source, "refreshedAt": self.last_refreshed_at}

    def find_option_contracts(
        self,
        underlying: str = "NIFTY",
        expiry: Optional[str] = None,
        limit: int = 30,
    ) -> List[Dict[str, Any]]:
        target_seg = "BFO" if underlying.upper() == "SENSEX" else "NFO"
        matches = [
            r
            for r in self._records
            if r.get("exch_seg") == target_seg
            and r.get("name", "").upper() == underlying.upper()
            and r.get("instrumenttype") == "OPTIDX"
            and (expiry is None or r.get("expiry") == expiry)
        ]
        return matches[:limit]

    def load_from_cache_if_empty(self) -> int:
        if self._records:
            return len(self._records)
        if LOCAL_CACHE_PATH.exists():
            try:
                raw = json.loads(LOCAL_CACHE_PATH.read_text(encoding="utf-8"))
                return self.load_records(raw, source="LOCAL_CACHE")
            except Exception:
                return 0
        return 0

    def resolve_option_candidates(
        self,
        *,
        underlying: str,
        spot_price: float,
        option_type: Literal["CE", "PE"],
        today_date: Optional[date] = None,
        max_candidates: int = 6,
    ) -> List[Dict[str, Any]]:
        """
        Resolves nearest-expiry CE/PE contracts ordered from closest ATM outward toward OTM strikes
        so smaller capital accounts (e.g. ₹10,000) can fall back to the closest affordable 1-lot option.
        """
        norm_underlying = "NIFTY" if underlying.upper().startswith("NIFTY") else "SENSEX"
        target_seg = "BFO" if norm_underlying == "SENSEX" else "NFO"
        default_lot = 20 if norm_underlying == "SENSEX" else 75
        ref_date = today_date or datetime.now(IST).date()

        candidates: List[tuple[date, float, Dict[str, Any]]] = []
        for r in self._records:
            if r.get("exch_seg") != target_seg:
                continue
            if str(r.get("name", "")).upper() != norm_underlying:
                continue
            if r.get("instrumenttype") != "OPTIDX":
                continue
            sym = str(r.get("symbol", "")).upper()
            if not sym.endswith(option_type):
                continue
            exp_dt = _parse_expiry_date(str(r.get("expiry", "")))
            if exp_dt is None or exp_dt < ref_date:
                continue
            try:
                strike = _normalize_strike(r.get("strike", 0), spot_price)
            except (TypeError, ValueError):
                continue
            if strike <= 0:
                continue
            candidates.append((exp_dt, abs(strike - spot_price), {**r, "_strike_num": strike, "_exp_dt": exp_dt}))

        if not candidates:
            return []

        nearest_expiry = min(c[0] for c in candidates)
        same_expiry = [c for c in candidates if c[0] == nearest_expiry]
        same_expiry.sort(key=lambda item: item[1])

        atm_entry = same_expiry[0]
        otm_entries = [
            c for c in same_expiry[1:]
            if (option_type == "CE" and float(c[2]["_strike_num"]) >= spot_price)
            or (option_type == "PE" and float(c[2]["_strike_num"]) <= spot_price)
        ]
        ordered = [atm_entry, *otm_entries, *[c for c in same_expiry[1:] if c not in otm_entries]][:max_candidates]

        out: List[Dict[str, Any]] = []
        for _, _, chosen in ordered:
            try:
                lotsize = max(1, int(float(chosen.get("lotsize") or default_lot)))
            except (TypeError, ValueError):
                lotsize = default_lot
            out.append(
                {
                    "symbol": str(chosen["symbol"]),
                    "token": str(chosen["token"]),
                    "exchange": target_seg,
                    "underlying": norm_underlying,
                    "optionType": option_type,
                    "strike": float(chosen["_strike_num"]),
                    "expiry": str(chosen.get("expiry", "")),
                    "lotsize": lotsize,
                }
            )
        return out

    def resolve_atm_option_contract(
        self,
        *,
        underlying: str,
        spot_price: float,
        option_type: Literal["CE", "PE"],
        today_date: Optional[date] = None,
    ) -> Optional[Dict[str, Any]]:
        """Resolves nearest upcoming weekly/monthly ATM CE or PE contract from Angel One OpenAPIScripMaster."""
        matches = self.resolve_option_candidates(
            underlying=underlying,
            spot_price=spot_price,
            option_type=option_type,
            today_date=today_date,
            max_candidates=1,
        )
        return matches[0] if matches else None

    def get_by_symbol(self, symbol: str) -> Optional[Dict[str, Any]]:
        sym = symbol.upper()
        for r in self._records:
            if str(r.get("symbol", "")).upper() == sym:
                return r
        return None


scrip_master = ScripMasterService()
