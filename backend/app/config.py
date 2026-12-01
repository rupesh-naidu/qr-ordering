from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Reads values from environment variables (and from a .env file locally)."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Postgres connection string. Locally this points at the Docker database;
    # in production it is the Supabase session-pooler connection string.
    database_url: str = "postgresql://postgres:postgres@localhost:5432/qrorder"

    # Comma-separated list of frontend URLs allowed to call this API.
    cors_origins: str = "http://localhost:3000"

    # Your Supabase project URL, e.g. https://abcdefgh.supabase.co
    # Used to check that login tokens really came from your project.
    supabase_url: str = ""

    # Only needed if your Supabase project still uses the OLD shared-secret
    # signing (HS256). New projects use public keys and leave this empty.
    supabase_jwt_secret: str = ""

    # --- Menu assistant (AI). Leave llm_provider empty to switch it off. ---
    # "groq" or "gemini". Only the key for the chosen provider is needed.
    llm_provider: str = ""
    groq_api_key: str = ""
    groq_model: str = "llama-3.3-70b-versatile"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.8-flash"

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def supabase_base(self) -> str:
        return self.supabase_url.strip().rstrip("/")

    @property
    def jwt_issuer(self) -> str:
        return f"{self.supabase_base}/auth/v1"

    @property
    def jwks_url(self) -> str:
        return f"{self.jwt_issuer}/.well-known/jwks.json"


@lru_cache
def get_settings() -> Settings:
    return Settings()
