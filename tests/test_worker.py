import json
from datetime import UTC, datetime

import pytest

from signaldesk.answer import Answer, Passage
from signaldesk.verify import ClaimCheck
from signaldesk.worker import answer_json, parse_request


def test_parse_request():
    r = parse_request(b'{"question": " Net sales? ", "tickers": ["AAPL"], "as_of": "2026-06-30T23:59:59Z"}')
    assert r["question"] == "Net sales?" and r["tickers"] == ["AAPL"]
    assert r["as_of"] == datetime(2026, 6, 30, 23, 59, 59, tzinfo=UTC)
    assert parse_request(b'{"question": "q", "tickers": []}')["tickers"] is None
    for bad in [b'{"question": ""}', b'{"question": 5}', b'{"question": "q", "tickers": "AAPL"}']:
        with pytest.raises(ValueError):
            parse_request(bad)


def test_answer_json_is_serialisable():
    p = Passage("P1", 7, "AAPL", "10-K", "0000320193-26-000001", "mdna",
                datetime(2026, 10, 30, tzinfo=UTC), "https://www.sec.gov/x", "Total net sales $478,834")
    claim = ClaimCheck("Sales", "P1", "Total net sales", "exact")
    a = Answer("q", "answered", "Sales were $478,834M.", [claim], [p])
    out = json.loads(json.dumps(answer_json(a)))
    assert out["claims"][0]["ok"] is True and out["passages"][0]["published_at"].startswith("2026-10-30")
    assert out["cached"] is False


def test_each_question_gets_its_own_connection(monkeypatch):
    """A worker holding one connection answered every question with an error after Postgres restarted."""
    import threading
    import urllib.request
    from contextlib import contextmanager
    from http.server import HTTPServer

    from signaldesk import answer, worker

    opened = []

    @contextmanager
    def connect():
        opened.append(object())
        yield opened[-1]

    used = []
    reply = Answer("q", "answered", "a", [], [])
    monkeypatch.setattr(worker.db, "connect", connect)
    monkeypatch.setattr(answer, "ask", lambda conn, q, **kw: used.append(conn) or reply)
    srv = HTTPServer(("127.0.0.1", 0), worker.handler(None))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_port}/ask"
    try:
        for _ in range(2):
            urllib.request.urlopen(url, data=b'{"question": "q"}', timeout=5)
    finally:
        srv.shutdown()
        srv.server_close()
    assert used == opened and len(opened) == 2
