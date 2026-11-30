from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_ENV_FILE = Path(__file__).resolve().parents[3] / ".env"


class Settings(BaseSettings):
    port: int = Field(default=8000, validation_alias="AGENT_PORT")
    backend_origin: str = Field(
        default="http://localhost:3000", validation_alias="BACKEND_ORIGIN"
    )
    internal_service_token: SecretStr = Field(default="", validation_alias="INTERNAL_SERVICE_TOKEN")
    embedding_model: str = Field(default="BAAI/bge-small-zh-v1.5", validation_alias="EMBEDDING_MODEL")
    embedding_model_revision: str = Field(
        default="7999e1d3359715c523056ef9478215996d62a620",
        validation_alias="EMBEDDING_MODEL_REVISION",
    )
    deepseek_api_key: SecretStr = Field(default="", validation_alias="DEEPSEEK_API_KEY")
    deepseek_base_url: str = Field(default="https://api.deepseek.com", validation_alias="DEEPSEEK_BASE_URL")
    deepseek_model: str = Field(default="deepseek-flash", validation_alias="DEEPSEEK_MODEL")
    deepseek_allowed_models: str = Field(default="deepseek-chat", validation_alias="DEEPSEEK_ALLOWED_MODELS")
    model_provider: Literal["deepseek", "siliconflow", "openai_compatible"] | None = Field(default=None, validation_alias="MODEL_PROVIDER")
    model_trust_env: bool = Field(default=True, validation_alias="MODEL_TRUST_ENV")
    backend_service_url: str | None = Field(default=None, validation_alias="BACKEND_SERVICE_URL")
    plugins_service_token: SecretStr = Field(default="", validation_alias="PLUGINS_SERVICE_TOKEN")
    provider_timeout: float = Field(default=15, gt=0, validation_alias="PROVIDER_TIMEOUT_SECONDS")
    knowledge_timeout: float = Field(default=10, gt=0, validation_alias="KNOWLEDGE_TIMEOUT_SECONDS")
    model_timeout: float = Field(default=60, gt=0, validation_alias="MODEL_TIMEOUT_SECONDS")
    run_timeout: float = Field(default=180, gt=0, validation_alias="RUN_TIMEOUT_SECONDS")
    workflow_run_timeout: float = Field(
        default=270, gt=0, validation_alias="WORKFLOW_RUN_TIMEOUT_SECONDS"
    )
    context_token_limit: int = Field(default=100000, ge=1024, validation_alias="CONTEXT_TOKEN_LIMIT")
    vision_enabled: bool = Field(default=False, validation_alias="VISION_ENABLED")
    vision_base_url: str = Field(
        default="https://api.siliconflow.cn/v1", validation_alias="VISION_BASE_URL"
    )
    vision_api_key: SecretStr = Field(default="", validation_alias="VISION_API_KEY")
    vision_model: str = Field(
        default="deepseek-ai/DeepSeek-V4.1-Flash", validation_alias="VISION_MODEL"
    )
    vision_timeout_seconds: float = Field(
        default=60, gt=0, validation_alias="VISION_TIMEOUT_SECONDS"
    )

    model_config = SettingsConfigDict(env_file=ROOT_ENV_FILE, extra="ignore")

    @property
    def vision_available(self) -> bool:
        """未开启或没配 Key 时静默退化为纯 OCR，不影响上传。"""
        return self.vision_enabled and bool(self.vision_api_key.get_secret_value().strip())

    @property
    def effective_backend_service_url(self) -> str:
        return self.backend_service_url or self.backend_origin

    @property
    def effective_model_provider(self) -> str:
        if self.model_provider:
            return self.model_provider
        host = urlsplit(self.deepseek_base_url).hostname
        if host in {"api.siliconflow.cn", "api.siliconflow.com"}:
            return "siliconflow"
        if host == "api.deepseek.com":
            return "deepseek"
        return "openai_compatible"


@lru_cache
def get_settings() -> Settings:
    return Settings()
