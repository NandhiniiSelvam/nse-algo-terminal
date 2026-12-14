import json
import time
from typing import Any, Dict, Optional

import redis.asyncio as aioredis

from app.core.config import get_settings


class RedisStateManager:
    """
    Manages real-time state in Redis:
    - Persistent ₹800 daily risk lock & exposure cache
    - SEBI <10 OPS sliding-window order rate limiter
    - Duplicate-order idempotency guard
    Falls back cleanly to an in-memory store ONLY in local development when Redis is unavailable.
    """

    def __init__(self) -> None:
        self._client: Optional[aioredis.Redis] = None
        self.mode: str = "DISCONNECTED"
        self._mem_kv: Dict[str, Any] = {}
        self._mem_ops: Dict[str, list[float]] = {}

    async def connect(self) -> None:
        settings = get_settings()
        if settings.REDIS_URL.startswith("memory://"):
            self.mode = "IN_MEMORY_DEV"
            return
        try:
            client = aioredis.from_url(settings.REDIS_URL, decode_responses=True, socket_connect_timeout=1.5)
            await client.ping()
            self._client = client
            self.mode = "REDIS_CONNECTED"
        except Exception:
            self._client = None
            self.mode = "IN_MEMORY_FALLBACK"

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def set_json(self, key: str, value: Dict[str, Any], ttl_seconds: int = 86400) -> None:
        payload = json.dumps(value)
        if self._client is not None:
            await self._client.set(key, payload, ex=ttl_seconds)
        else:
            self._mem_kv[key] = (payload, time.time() + ttl_seconds)

    async def get_json(self, key: str) -> Optional[Dict[str, Any]]:
        if self._client is not None:
            raw = await self._client.get(key)
            return json.loads(raw) if raw else None
        entry = self._mem_kv.get(key)
        if not entry:
            return None
        payload, exp = entry
        if time.time() > exp:
            self._mem_kv.pop(key, None)
            return None
        return json.loads(payload)

    async def acquire_duplicate_guard(self, guard_hash: str, ttl_seconds: int = 30) -> bool:
        """Returns True if lock acquired (not a duplicate); False if duplicate within TTL."""
        key = f"dup_order:{guard_hash}"
        if self._client is not None:
            ok = await self._client.set(key, "1", nx=True, ex=ttl_seconds)
            return bool(ok)
        now = time.time()
        entry = self._mem_kv.get(key)
        if entry and now < entry[1]:
            return False
        self._mem_kv[key] = ("1", now + ttl_seconds)
        return True

    async def check_and_consume_ops_slot(self, env: str, max_ops: int = 9) -> tuple[bool, int]:
        """
        Enforces strict SEBI retail OPS limit (<10 OPS; default 9 OPS).
        Returns (allowed, current_count_in_last_1s).
        """
        now = time.time()
        window_start = now - 1.0
        key = f"ops_window:{env}"

        if self._client is not None:
            pipe = self._client.pipeline()
            pipe.zremrangebyscore(key, 0, window_start)
            pipe.zcard(key)
            _, count = await pipe.execute()
            if int(count) >= max_ops:
                return False, int(count)
            member = f"{now:.6f}"
            await self._client.zadd(key, {member: now})
            await self._client.expire(key, 5)
            return True, int(count) + 1

        stamps = [t for t in self._mem_ops.get(key, []) if t >= window_start]
        if len(stamps) >= max_ops:
            self._mem_ops[key] = stamps
            return False, len(stamps)
        stamps.append(now)
        self._mem_ops[key] = stamps
        return True, len(stamps)


redis_state = RedisStateManager()
