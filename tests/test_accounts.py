"""Attacks db/accounts.sql as a visitor could: as nobody, and as someone signed in who wants more.

Supabase is imitated inside one transaction that is rolled back: its two public roles, its generous
default grants, a table of users, and an owner who is not a superuser. scripts/check_accounts.py checks
the real one.
"""

import json
from pathlib import Path

import psycopg
import pytest
from psycopg import errors

from signaldesk.config import settings

ANN, BOB = "00000000-0000-0000-0000-00000000000a", "00000000-0000-0000-0000-00000000000b"


@pytest.fixture
def db():
    try:
        conn = psycopg.connect(settings.database_url, connect_timeout=3)
    except psycopg.OperationalError:
        pytest.skip("no database")
    with conn, conn.transaction(force_rollback=True):
        conn.execute("""
            CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE boss;
            CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, boss;
            CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
            GRANT SELECT, DELETE, REFERENCES ON auth.users TO boss;
            CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
                $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub')::uuid $$""")
        conn.execute("""
            GRANT ALL ON SCHEMA public TO boss; GRANT USAGE ON SCHEMA public TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES FOR ROLE boss IN SCHEMA public
                GRANT ALL ON TABLES TO anon, authenticated;
            ALTER DEFAULT PRIVILEGES FOR ROLE boss IN SCHEMA public
                GRANT ALL ON FUNCTIONS TO anon, authenticated;
            SET LOCAL ROLE boss""")
        conn.execute((Path(__file__).parents[1] / "db/accounts.sql").read_text())
        conn.execute("RESET ROLE")
        conn.execute("INSERT INTO auth.users VALUES (%s, 'ann@example.com'), (%s, 'bob@example.com')",
                     (ANN, BOB))
        yield conn


def run(conn, who, sql, *args):
    """One request as Supabase's API runs it: a role, and the signed-in user from a token it has checked."""
    with conn.transaction():
        conn.execute(f"SET LOCAL ROLE {'authenticated' if who else 'anon'}")
        claims = json.dumps({"sub": who}) if who else ""
        conn.execute("SELECT set_config('request.jwt.claims', %s, true)", (claims,))
        cur = conn.execute(sql, args)
        rows = cur.fetchall() if cur.description else None
        conn.execute("RESET ROLE")
        return rows


def save(conn, who, tickers):
    run(conn, who, "SELECT save_watchlist(%s::text[])", tickers)


READ = "SELECT tickers FROM watchlists"


def test_everyone_sees_only_their_own(db):
    save(db, ANN, ["AAPL", "BRK.B"])
    save(db, BOB, ["INFY"])
    save(db, ANN, ["MU"])
    assert run(db, ANN, READ) == [(["MU"],)] and run(db, BOB, READ) == [(["INFY"],)]
    assert run(db, ANN, READ + " WHERE 'INFY' = ANY(tickers)") == [], "Bob's row cannot be guessed at either"
    assert run(db, "00000000-0000-0000-0000-00000000000c", READ) == []


@pytest.mark.parametrize("who", [None, ANN])
@pytest.mark.parametrize("sql", [
    "SELECT * FROM watchlists", "SELECT user_id FROM watchlists", "SELECT count(user_id) FROM watchlists",
    "SELECT * FROM auth.users", "SELECT email FROM auth.users",
    f"INSERT INTO watchlists (user_id, tickers) VALUES ('{BOB}', '{{X}}')",
    "UPDATE watchlists SET tickers = '{}'",
    f"UPDATE watchlists SET user_id = '{BOB}'", "UPDATE watchlists SET saves = 0",
    "DELETE FROM watchlists", "TRUNCATE watchlists", f"DELETE FROM auth.users WHERE id = '{BOB}'",
    "ALTER TABLE watchlists DISABLE ROW LEVEL SECURITY", "DROP POLICY \"your own watchlist\" ON watchlists",
    "CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid'"])
def test_nobody_gets_further(db, who, sql):
    save(db, BOB, ["INFY"])
    with pytest.raises(errors.InsufficientPrivilege):
        run(db, who, sql)
    assert db.execute("SELECT user_id::text, tickers FROM watchlists").fetchall() == [(BOB, ["INFY"])]


@pytest.mark.parametrize("sql", [READ, "SELECT save_watchlist('{AAPL}')", "SELECT delete_account()"])
def test_without_signing_in_there_is_nothing(db, sql):
    with pytest.raises(errors.InsufficientPrivilege):
        run(db, None, sql)


@pytest.mark.parametrize("bad", [["aapl"], ["AAPL,MU"], ["<script>"], ["ann@example.com"], [None],
                                 ["AAPL", ""], ["A" * 11], ["AAPL"] * 601, ["AAPL\nMU"]])
def test_only_tickers_can_be_stored(db, bad):
    with pytest.raises(errors.CheckViolation):
        save(db, ANN, bad)


def test_saving_is_limited(db):
    for _ in range(30):
        save(db, ANN, ["AAPL"])
    with pytest.raises(psycopg.Error, match="wait a minute"):
        save(db, ANN, ["MU"])
    save(db, BOB, ["MU"])
    db.execute("UPDATE watchlists SET window_start = now() - interval '61 s'")
    save(db, ANN, [])
    assert run(db, ANN, READ) == [([],)]


def test_deleting_an_account_removes_everything_of_it_and_nothing_else(db):
    save(db, ANN, ["AAPL"])
    save(db, BOB, ["INFY"])
    run(db, ANN, "SELECT delete_account()")
    assert db.execute("SELECT id::text FROM auth.users").fetchall() == [(BOB,)]
    assert db.execute("SELECT user_id::text FROM watchlists").fetchall() == [(BOB,)]


def test_the_check_of_the_real_service_notices_an_open_door():
    import importlib.util

    path = Path(__file__).parents[1] / "scripts/check_accounts.py"
    spec = importlib.util.spec_from_file_location("check_accounts", path)
    check = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(check)

    def closed(method, path, body):
        if path.endswith("/settings"):
            return 200, {"external": {"google": True, "email": False, "anonymous_users": False}}
        return (400, {"code": "x"}) if "token" in path else (401, None)

    assert all(ok for _, ok in check.verdicts(closed))
    for door, reply in {"watchlists?select": (200, []), "admin/users": (200, {}), "rpc/save": (204, None),
                        "settings": (200, {"external": {"google": True, "email": True}}),
                        "token": (200, {"access_token": "x"})}.items():
        assert not all(ok for _, ok in check.verdicts(
            lambda m, p, b, door=door, reply=reply: reply if door in p else closed(m, p, b))), door
