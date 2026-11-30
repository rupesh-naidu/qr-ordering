from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Reads values from environment variables (and from a .env file locally)."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Postgres connection string. Locally this points at the Docker database;
    # in production it will be the Supabase connection string.
    database_url: str = "postgresql://postgres:postgres@localhost:5432/qrorder"

    # Comma-separated list of frontend URLs allowed to call this API.
    cors_origins: str = "http://localhost:3000"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
