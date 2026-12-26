"""Model calls through a Backend (Claude, or a local Ollama model with SIGNALDESK_LLM=ollama) with a
database cache and a daily cap on paid calls. The model name is part of the cache key, so results from
different models never mix.

- Cached: the key is a hash of the full request, so a rerun of the same question with the same passages
  never pays twice, and evaluation numbers reproduce.
- Budgeted: a backend with a daily cap (Claude: SIGNALDESK_MAX_CALLS_PER_DAY, default 300) raises
  BudgetExceeded at the cap; it never silently degrades. Local backends have no cap.
- Structured: the response is JSON constrained by a schema (output_config.format).
- Refusal-aware: server-side fallback is on, and a final refusal is surfaced, not parsed as an answer.
"""

from __future__ import annotations

import functools
import hashlib
import json
import logging
import os
import time
from collections.abc import Callable
from dataclasses import dataclass, field

import psycopg

import signaldesk.config  # noqa: F401  (loads .env before default_backend() reads the environment)

log = logging.getLogger(__name__)

# Ollama's default context would silently cut long prompts off.
OLLAMA_NUM_CTX = 8192


class BudgetExceeded(RuntimeError):
    pass


class Refused(RuntimeError):
    pass


@dataclass
class LLMResult:
    data: dict
    cached: bool
    input_tokens: int | None
    output_tokens: int | None
    latency_ms: int | None


# A transport takes the request kwargs and returns (json_text, stop_reason, in_tokens, out_tokens).
Transport = Callable[[dict], tuple[str, str, int | None, int | None]]


@dataclass(frozen=True)
class Backend:
    """Which model answers, how to reach it, and whether its calls are capped per day."""

    model: str
    transport: Transport
    daily_cap: int | None = None  # None: not capped (local models are free)
    preload: Callable[[], None] = field(default=lambda: None)  # load the model now, if that means anything


def claude_backend(model: str = "claude-opus-5-5", daily_cap: int = 300) -> Backend:
    return Backend(model, _claude_transport, daily_cap)


def ollama_backend(model: str = "qwen2.5:7b", url: str = "http://localhost:11434") -> Backend:
    return Backend(model, functools.partial(_ollama_transport, url=url),
                   preload=functools.partial(_ollama_preload, url, model))


@functools.cache
def default_backend() -> Backend:
    """The backend the environment (.env) asks for. Read on first use, not at import."""
    env = os.environ
    if env.get("SIGNALDESK_LLM", "claude") == "ollama":
        return ollama_backend(env.get("SIGNALDESK_MODEL", "qwen2.5:7b"),
                              env.get("OLLAMA_URL", "http://localhost:11434"))
    return claude_backend(env.get("SIGNALDESK_MODEL", "claude-opus-5-5"),
                          int(env.get("SIGNALDESK_MAX_CALLS_PER_DAY", "300")))


@functools.cache
def answer_backend() -> Backend:
    """The model that answers questions. Locally it can be a bigger one (SIGNALDESK_ANSWER_MODEL) than the one
    that labels releases, whose accuracy was measured with that model and must not change."""
    b, env = default_backend(), os.environ
    if b.daily_cap is not None:
        return b
    return ollama_backend(env.get("SIGNALDESK_ANSWER_MODEL", "gemma4:12b"),
                          env.get("OLLAMA_URL", "http://localhost:11434"))


def _claude_transport(request: dict) -> tuple[str, str, int | None, int | None]:
    import anthropic

    client = anthropic.Anthropic()  # ANTHROPIC_API_KEY, or an `ant auth login` profile
    resp = client.beta.messages.create(
        **request,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",  # a declined request is retried on Anthropic's recommended model
    )
    if resp.stop_reason == "refusal":
        cat = resp.stop_details.category if resp.stop_details else None
        raise Refused(f"model declined (category={cat})")
    text = next((b.text for b in resp.content if b.type == "text"), "")
    return text, resp.stop_reason, resp.usage.input_tokens, resp.usage.output_tokens


def _ollama_transport(request: dict, *, url: str) -> tuple[str, str, int | None, int | None]:
    """The same request, served by a local Ollama model. The JSON schema becomes Ollama's `format`."""
    import urllib.error
    import urllib.request

    body = {
        "model": request["model"],
        "messages": [{"role": "system", "content": request["system"]}, *request["messages"]],
        "format": request["output_config"]["format"]["schema"],
        "stream": False,
        "think": False,  # gemma4 would think for minutes first; no effect on qwen2.5
        "keep_alive": "30m",  # stay loaded between questions; a cold load adds ~10 s
        "options": {"temperature": 0, "num_ctx": OLLAMA_NUM_CTX, "num_predict": request["max_tokens"]},
    }
    req = urllib.request.Request(f"{url}/api/chat", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            out = json.loads(resp.read())
    except urllib.error.HTTPError:
        raise  # e.g. 404 when the model isn't pulled: Ollama's own message is clearer
    except urllib.error.URLError as e:
        raise RuntimeError(f"Ollama not reachable at {url} ({e.reason}): start it with "
                           f"'ollama serve' and get the model with 'ollama pull {request['model']}'") from e
    stop = "max_tokens" if out.get("done_reason") == "length" else "end_turn"
    return out["message"]["content"], stop, out.get("prompt_eval_count"), out.get("eval_count")


def _ollama_preload(url: str, model: str) -> None:
    """An empty prompt only loads the model. Same context size as real calls, or Ollama reloads it."""
    import urllib.request

    body = json.dumps({"model": model, "prompt": "", "keep_alive": "30m",
                       "options": {"num_ctx": OLLAMA_NUM_CTX}}).encode()
    try:
        urllib.request.urlopen(urllib.request.Request(f"{url}/api/generate", data=body), timeout=120)
    except OSError as e:  # the first real call will report the actual problem
        log.warning("could not preload %s: %s", model, e)


def request_key(request: dict) -> str:
    return hashlib.sha256(json.dumps(request, sort_keys=True).encode()).hexdigest()


def call_json(
    conn: psycopg.Connection,
    *,
    purpose: str,
    system: str,
    user: str,
    schema: dict,
    effort: str = "medium",
    max_tokens: int = 16000,
    backend: Backend | None = None,
) -> LLMResult:
    b = backend or default_backend()
    request = {
        "model": b.model,
        "max_tokens": max_tokens,
        "system": system,
        "messages": [{"role": "user", "content": user}],
        "output_config": {"effort": effort, "format": {"type": "json_schema", "schema": schema}},
    }
    key = request_key(request)
    row = conn.execute(
        "SELECT response, input_tokens, output_tokens, latency_ms FROM llm_calls WHERE key = %s", (key,)
    ).fetchone()
    if row:
        return LLMResult(row[0], True, row[1], row[2], row[3])

    if b.daily_cap is not None:
        used = conn.execute(
            "SELECT count(*) FROM llm_calls WHERE model = %s AND created_at > now() - interval '1 day'",
            (b.model,),
        ).fetchone()[0]
        if used >= b.daily_cap:
            raise BudgetExceeded(
                f"{used} model calls in the last 24h (cap {b.daily_cap}); "
                "raise SIGNALDESK_MAX_CALLS_PER_DAY to continue"
            )

    t0 = time.perf_counter()
    stop, tin, tout = "error", None, None
    try:
        text, stop, tin, tout = b.transport(request)
        if stop == "max_tokens":
            raise RuntimeError("response truncated at max_tokens")
        data = json.loads(text)
    except Exception as e:
        # Failed calls still cost money, so they count toward the budget. The unique suffix keeps them
        # out of the cache: a retry calls the model again instead of replaying the failure.
        _record(conn, f"{key}:failed:{time.time_ns()}", b.model, purpose, request, {"error": repr(e)}, stop,
                tin, tout, int((time.perf_counter() - t0) * 1000))
        raise
    latency = int((time.perf_counter() - t0) * 1000)
    _record(conn, key, b.model, purpose, request, data, stop, tin, tout, latency)
    return LLMResult(data, False, tin, tout, latency)


def _record(conn, key, model, purpose, request, response, stop, tin, tout, latency) -> None:
    conn.execute(
        """INSERT INTO llm_calls (key, model, purpose, request, response, stop_reason, input_tokens,
               output_tokens, latency_ms) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (key) DO NOTHING""",
        (key, model, purpose, json.dumps(request), json.dumps(response), stop, tin, tout, latency),
    )
