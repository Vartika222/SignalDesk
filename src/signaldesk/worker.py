"""Answer worker: a localhost-only HTTP endpoint that runs `ask` with models kept in memory.

The Go API (ingest/cmd/api) is the public face: it validates input and serves the pages. This worker
only answers POST /ask with JSON, so the embedder, reranker and Ollama model stay loaded between
questions instead of reloading per request.
"""

from __future__ import annotations

import json
import logging
from datetime import datetime
from http.server import BaseHTTPRequestHandler, HTTPServer

from signaldesk import db

log = logging.getLogger(__name__)


def answer_json(a) -> dict:
    return {
        "question": a.question,
        "status": a.status,
        "answer": a.answer,
        "latency_ms": a.latency_ms,
        "cached": bool(a.llm and a.llm.cached),
        "claims": [
            {"text": c.text, "passage_id": c.passage_id, "quote": c.quote, "result": c.result, "ok": c.ok}
            for c in a.claims
        ],
        "passages": [
            {"id": p.pid, "ticker": p.ticker, "form": p.form, "accession_no": p.accession_no,
             "section": p.section, "published_at": p.published_at.isoformat(), "source_url": p.source_url,
             "text": p.text}
            for p in a.passages
        ],
    }


def parse_request(body: bytes) -> dict:
    """Validate the JSON body; raises ValueError with a message the caller can show."""
    req = json.loads(body)
    question = req.get("question")
    if not isinstance(question, str) or not question.strip() or len(question) > 500:
        raise ValueError("question must be 1-500 characters")
    tickers = req.get("tickers") or None
    if tickers is not None and (not isinstance(tickers, list) or not all(isinstance(t, str) for t in tickers)):
        raise ValueError("tickers must be a list of strings")
    as_of = req.get("as_of") or None
    return {"question": question.strip(), "tickers": tickers,
            "as_of": datetime.fromisoformat(as_of) if as_of else None}


def _warm_ollama() -> None:
    """Load the local model now (an empty prompt only loads it), so the first question isn't a cold start."""
    import urllib.request

    from signaldesk import llm

    if llm.BACKEND != "ollama":
        return
    # Same context size as real calls: a different one would make Ollama reload the model.
    body = json.dumps({"model": llm.MODEL, "prompt": "", "keep_alive": "30m",
                       "options": {"num_ctx": llm.OLLAMA_NUM_CTX}}).encode()
    try:
        urllib.request.urlopen(urllib.request.Request(f"{llm.OLLAMA_URL}/api/generate", data=body), timeout=120)
    except OSError as e:  # the first question will report the real problem
        log.warning("could not preload %s: %s", llm.MODEL, e)


def serve(host: str, port: int, cfg) -> None:
    with db.connect() as conn:
        _serve(conn, host, port, cfg)


def _serve(conn, host: str, port: int, cfg) -> None:
    from signaldesk.answer import ask


    class Handler(BaseHTTPRequestHandler):
        def _send(self, code: int, payload: dict) -> None:
            body = json.dumps(payload).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):  # noqa: N802
            if self.path == "/healthz":
                return self._send(200, {"ok": True})
            self._send(404, {"error": "not found"})

        def do_POST(self):  # noqa: N802
            if self.path != "/ask":
                return self._send(404, {"error": "not found"})
            try:
                req = parse_request(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            except (ValueError, json.JSONDecodeError) as e:
                return self._send(400, {"error": str(e)})
            try:
                a = ask(conn, req["question"], cfg=cfg, tickers=req["tickers"], as_of=req["as_of"])
            except Exception as e:  # keep the worker up; the page shows the reason
                log.exception("ask failed")
                return self._send(500, {"error": f"{type(e).__name__}: {e}"})
            self._send(200, answer_json(a))

        def log_message(self, fmt, *args):
            log.info("worker %s", fmt % args)

    # Warm the embedder and reranker so the first real question doesn't pay the load time.
    from signaldesk.search import search
    search(conn, "warm up", cfg.but(k=1))
    _warm_ollama()
    # Single-threaded on purpose: one local model, one question at a time.
    log.info("answer worker on http://%s:%d", host, port)
    HTTPServer((host, port), Handler).serve_forever()
