"""Knocks on the real login service as a stranger holding only what the public site gives everyone.

    uv run python scripts/check_accounts.py

Run it after setting up Supabase and after changing any setting there. It changes nothing and needs no secret.
"""

import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

NOBODY = "00000000-0000-0000-0000-000000000000"


def verdicts(call) -> list[tuple[str, bool]]:
    """(what must hold, whether it does). `call(method, path, body)` returns (status, parsed JSON or None)."""
    code, settings = call("GET", "/auth/v1/settings", None)
    on = (settings or {}).get("external", {})
    out = [
        ("the login service answers", code == 200),
        ("Google sign-in is on", on.get("google") is True),
        ("nothing else is: no passwords, phones or guests",
         bool(on) and [k for k, v in on.items() if v is True] == ["google"]),
    ]
    refused = {401, 403, 404, 405}
    for what, method, path, body in [
        ("a stranger can't read watchlists", "GET", "/rest/v1/watchlists?select=*", None),
        ("a stranger can't write one", "POST", "/rest/v1/watchlists", {"user_id": NOBODY, "tickers": []}),
        ("a stranger can't delete them", "DELETE", f"/rest/v1/watchlists?user_id=eq.{NOBODY}", None),
        ("a stranger can't save", "POST", "/rest/v1/rpc/save_watchlist", {"list": []}),
        ("a stranger can't delete an account", "POST", "/rest/v1/rpc/delete_account", {}),
        ("a stranger can't list users", "GET", "/auth/v1/admin/users", None),
        ("a stranger can't read the users table", "GET", "/rest/v1/users?select=*", None),
        ("a stranger can't list what the database holds", "GET", "/rest/v1/", None),
    ]:
        out.append((what, call(method, path, body)[0] in refused))
    for user, password in [("user1@example.com", "password"), ("admin@example.com", "admin")]:
        code, reply = call("POST", "/auth/v1/token?grant_type=password", {"email": user, "password": password})
        out.append((f"{user} can't log in", 400 <= code < 500 and "access_token" not in (reply or {})))
    return out


def main() -> int:
    text = (Path(__file__).parents[1] / "board/src/account.config.js").read_text()
    url, key = re.search(r'SUPABASE = \{ url: "(.*?)", key: "(.*?)" \}', text).groups()
    if not url:
        print("Accounts are off: board/src/account.config.js is empty.")
        return 0

    def call(method, path, body):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(url + path, method=method, data=data,
                                     headers={"apikey": key, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                code, raw = r.status, r.read()
        except urllib.error.HTTPError as e:
            code, raw = e.code, e.read()
        try:
            return code, json.loads(raw)
        except ValueError:
            return code, None

    results = verdicts(call)
    for what, ok in results:
        print("ok  " if ok else "BAD ", what)
    return 0 if all(ok for _, ok in results) else 1


if __name__ == "__main__":
    sys.exit(main())
