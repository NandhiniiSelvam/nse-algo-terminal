import base64
import hashlib
from functools import lru_cache
from typing import List
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    PLATFORM_ENV: str = "development"
    DEFAULT_EXECUTION_MODE: str = "LIVE"

    # Centralized ₹800 Risk Budget defaults
    CENTRAL_DAILY_MAX_LOSS_INR: float = 800.0
    INITIAL_RISK_PER_TRADE_INR: float = 100.0
    MAX_CONCURRENT_RISK_INR: float = 200.0
    REMAINING_RISK_RESERVE_INR: float = 600.0
    ALLOW_NAKED_OPTION_SELLING: bool = False

    # Server & Security
    BACKEND_HOST: str = "127.0.0.1"
    BACKEND_PORT: int = 8000
    JWT_SECRET_KEY: str = "dev-insecure-change-me-in-production-64-chars-minimum"
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRE_MINUTES: int = 720
    CREDENTIALS_FERNET_KEY: str = ""
    ALLOWED_ORIGINS: str = "http://localhost:5173,http://127.0.0.1:5173,https://nandhiniiselvam.github.io"

    # Database & Redis
    # Production: postgresql+asyncpg://algo_user:pass@localhost:5432/nse_algo_db
    # Local dev fallback when Postgres isn't running: sqlite+aiosqlite:///./nse_algo_dev.db
    DATABASE_URL: str = "sqlite+aiosqlite:///./nse_algo_dev.db"
    REDIS_URL: str = "redis://localhost:6379/0"

    # SEBI & Angel One SmartAPI caps
    ANGELONE_MAX_OPS: int = 9  # Kept strictly below SEBI 10 OPS threshold
    ANGELONE_CANDLE_RPS: int = 3
    SMARTAPI_PROXY_URL: str = ""  # Optional static-IP HTTP/SOCKS5 proxy (e.g. http://user:pass@1.2.3.4:8888)

    # Optional pre-configured Angel One credentials (for Render env-based auto-TOTP morning login)
    ANGELONE_CLIENT_CODE: str = ""
    ANGELONE_API_KEY: str = ""
    ANGELONE_PIN: str = ""
    ANGELONE_TOTP_SECRET: str = ""
    ANGELONE_STATIC_IPV4: str = ""

    # Default operator seed (development convenience; change password in production)
    DEFAULT_OPERATOR_EMAIL: str = "desk@apex-nse.in"
    DEFAULT_OPERATOR_PASSWORD: str = "ApexNse!2026"

    @property
    def cors_origins(self) -> List[str]:
        return [o.strip() for o in self.ALLOWED_ORIGINS.split(",") if o.strip()]

    @property
    def resolved_database_url(self) -> str:
        url = self.DATABASE_URL.strip()
        if url.startswith("psql "):
            url = url[5:].strip()
        url = url.strip("'\"")

        if url.startswith("postgres://"):
            url = "postgresql+asyncpg://" + url[len("postgres://") :]
        elif url.startswith("postgresql://"):
            url = "postgresql+asyncpg://" + url[len("postgresql://") :]

        if "postgresql+asyncpg://" in url:
            parsed = urlparse(url)
            filtered_params = []
            has_ssl = False
            for k, v in parse_qsl(parsed.query, keep_blank_values=True):
                kl = k.lower()
                if kl == "channel_binding":
                    continue
                if kl == "sslmode":
                    filtered_params.append(("ssl", "require" if v == "require" else v))
                    has_ssl = True
                elif kl == "ssl":
                    filtered_params.append((k, v))
                    has_ssl = True
                else:
                    filtered_params.append((k, v))
            if not has_ssl and "neon.tech" in (parsed.hostname or "").lower():
                filtered_params.append(("ssl", "require"))
            url = urlunparse(parsed._replace(query=urlencode(filtered_params)))
        return url

    @property
    def resolved_fernet_key(self) -> bytes:
        if self.CREDENTIALS_FERNET_KEY:
            return self.CREDENTIALS_FERNET_KEY.encode("utf-8")
        # Derive deterministic dev-only Fernet key from JWT_SECRET_KEY when none supplied
        digest = hashlib.sha256(self.JWT_SECRET_KEY.encode("utf-8")).digest()
        return base64.urlsafe_b64encode(digest)


@lru_cache
def get_settings() -> Settings:
    return Settings()
