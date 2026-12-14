import json
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

SCRIP_MASTER_URL = "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json"
LOCAL_CACHE_PATH = Path(__file__).resolve().parent.parent.parent / "scrip_master_cache.json"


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
        async with httpx.AsyncClient(timeout=45.0) as client:
            resp = await client.get(SCRIP_MASTER_URL)
            resp.raise_for_status()
            raw = resp.json()
        filtered = [r for r in raw if r.get("exch_seg") in ("NFO", "NSE", "BFO", "BSE")]
        LOCAL_CACHE_PATH.write_text(json.dumps(filtered[:25000]), encoding="utf-8")
        count = self.load_records(filtered, source="ANGELONE_LIVE_MASTER")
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

    def get_by_symbol(self, symbol: str) -> Optional[Dict[str, Any]]:
        sym = symbol.upper()
        for r in self._records:
            if str(r.get("symbol", "")).upper() == sym:
                return r
        return None


scrip_master = ScripMasterService()
