"""One small interface to the AI model, so the provider can be swapped by a setting.

The rest of the app only ever calls `adapter.complete(system, messages)`. Which company
answers is decided here, from LLM_PROVIDER. Adding a third provider means one new class.
We talk to the providers' plain HTTP APIs (no SDKs), so there is nothing extra to install.
"""

from dataclasses import dataclass
from typing import Protocol

import httpx

from .config import get_settings

TIMEOUT_SECONDS = 20.0
MAX_OUTPUT_TOKENS = 400


class LLMError(Exception):
    """The model could not answer (network, bad key, rate limit, odd response).

    The message is for our logs only. Guests never see it.
    """


@dataclass
class LLMReply:
    text: str
    tokens_in: int | None = None
    tokens_out: int | None = None


class LLMAdapter(Protocol):
    provider: str
    model: str

    def complete(self, system: str, messages: list[dict]) -> LLMReply:
        """messages: [{"role": "user" | "assistant", "content": "..."}], oldest first,
        starting and ending with a user message."""
        ...


def _post(client: httpx.Client | None, url: str, headers: dict, body: dict) -> dict:
    try:
        if client is None:
            with httpx.Client(timeout=TIMEOUT_SECONDS) as c:
                res = c.post(url, headers=headers, json=body)
        else:
            res = client.post(url, headers=headers, json=body)
    except httpx.HTTPError as exc:
        raise LLMError(f"network problem: {type(exc).__name__}") from exc
    if res.status_code != 200:
        # Keep the provider's explanation for our logs. It never contains our key.
        raise LLMError(f"provider returned {res.status_code}: {res.text[:300]}")
    try:
        return res.json()
    except ValueError as exc:
        raise LLMError("provider sent something that is not JSON") from exc


class GroqAdapter:
    """Groq's OpenAI-style chat endpoint."""

    provider = "groq"
    URL = "https://api.groq.com/openai/v1/chat/completions"

    def __init__(self, api_key: str, model: str, client: httpx.Client | None = None):
        self.api_key, self.model, self._client = api_key, model, client

    def complete(self, system: str, messages: list[dict]) -> LLMReply:
        data = _post(
            self._client,
            self.URL,
            {"Authorization": f"Bearer {self.api_key}"},
            {
                "model": self.model,
                "messages": [{"role": "system", "content": system}, *messages],
                "temperature": 0.2,  # low: we want facts from the menu, not creativity
                "max_tokens": MAX_OUTPUT_TOKENS,
            },
        )
        try:
            text = data["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError, TypeError) as exc:
            raise LLMError("unexpected Groq response shape") from exc
        usage = data.get("usage") or {}
        return LLMReply(text.strip(), usage.get("prompt_tokens"), usage.get("completion_tokens"))


class GeminiAdapter:
    """Google Gemini's generateContent endpoint."""

    provider = "gemini"
    URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

    def __init__(self, api_key: str, model: str, client: httpx.Client | None = None):
        self.api_key, self.model, self._client = api_key, model, client

    def complete(self, system: str, messages: list[dict]) -> LLMReply:
        data = _post(
            self._client,
            self.URL.format(model=self.model),
            {"x-goog-api-key": self.api_key},  # in a header, so it never lands in URL logs
            {
                "systemInstruction": {"parts": [{"text": system}]},
                "contents": [
                    {"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": m["content"]}]}
                    for m in messages
                ],
                "generationConfig": {"temperature": 0.2, "maxOutputTokens": MAX_OUTPUT_TOKENS},
            },
        )
        try:
            parts = data["candidates"][0]["content"]["parts"]
            text = "".join(p.get("text", "") for p in parts)
        except (KeyError, IndexError, TypeError) as exc:
            # Gemini sends no content when its safety filter blocks an answer.
            raise LLMError("Gemini sent no answer (possibly blocked)") from exc
        usage = data.get("usageMetadata") or {}
        return LLMReply(text.strip(), usage.get("promptTokenCount"), usage.get("candidatesTokenCount"))


def get_adapter() -> LLMAdapter | None:
    """The adapter chosen by settings, or None when the assistant is switched off
    (no provider set, or the provider's key is missing)."""
    s = get_settings()
    provider = s.llm_provider.strip().lower()
    if provider == "groq" and s.groq_api_key:
        return GroqAdapter(s.groq_api_key, s.groq_model)
    if provider == "gemini" and s.gemini_api_key:
        return GeminiAdapter(s.gemini_api_key, s.gemini_model)
    return None
