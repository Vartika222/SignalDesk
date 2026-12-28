// Optional accounts: sign in with Google and the watchlist follows you to other devices. There are no passwords and
// no usernames here, so there is none to guess or leak. What an account may do is decided by db/accounts.sql, not here.
import { useEffect, useRef, useState } from "react";
import { SUPABASE, accountsOn, mergeLists } from "./account.config.js";
import { Page } from "./ui.jsx";
import { stored, useFollows, useStored } from "./watch.jsx";

const ON = accountsOn(SUPABASE), SESSION = "signaldesk.session";
let client;
/** Loaded only by people who sign in. */
const service = () => client ??= import("@supabase/supabase-js").then(({ createClient }) =>
  createClient(SUPABASE.url, SUPABASE.key, { auth: { flowType: "pkce", storageKey: SESSION } }));

const onAccountPage = () => location.pathname === "/account" || new URLSearchParams(location.search).get("page") === "account";

/** The signed-in user, null for nobody, undefined while finding out. */
function useUser() {
  const [user, setUser] = useState(ON ? undefined : null);
  useEffect(() => {
    if (!ON) return;
    if (!stored("session", null) && !onAccountPage()) return setUser(null);
    let stop = () => {}, gone = false;
    service().then((s) => {
      const { data } = s.auth.onAuthStateChange((_, session) => setUser((u) => (u?.id === session?.user.id ? u ?? null : session?.user ?? null)));
      stop = () => data.subscription.unsubscribe();
      if (gone) stop();
    }).catch(() => setUser(null));
    return () => { gone = true; stop(); };
  }, []);
  return user;
}

/** Saves what changed here since `base`, on top of what other devices saved meanwhile. Returns the list, or throws.
 *  shortcut: two devices saving in the same instant can still miss each other, check a version in save_watchlist if it matters. */
async function save(base, here) {
  const s = await service();
  const { data, error } = await s.from("watchlists").select("tickers").maybeSingle();
  if (error) throw error;
  const list = mergeLists(base, here, data?.tickers ?? []);
  const done = await s.rpc("save_watchlist", { list });
  if (done.error) throw done.error;
  return list;
}

/** Keeps the watchlist here and the one in the account the same. */
export function Sync() {
  const user = useUser();
  const [follows, setFollows] = useFollows();
  const [agreed, setAgreed] = useStored("synced", null); // { user, tickers } both last had
  const [ready, setReady] = useState(null);
  const now = useRef(follows), base = useRef(agreed);
  now.current = follows; base.current = agreed;
  useEffect(() => {
    if (!user) return setReady(null);
    service().then((s) => s.from("watchlists").select("tickers").maybeSingle()).then(({ data, error }) => {
      if (error) return; // the list in this browser goes on working; the next visit tries again
      const there = data?.tickers ?? [], mine = agreed?.user === user.id;
      // A list left here by another account is not this person's.
      setFollows(agreed && !mine ? there : mergeLists(mine ? agreed.tickers : [], now.current, there));
      setAgreed({ user: user.id, tickers: there });
      setReady(user.id);
    });
  }, [user?.id]);
  useEffect(() => {
    if (!ready || ready !== user?.id || String(follows) === String(agreed?.tickers)) return;
    const t = setTimeout(async () => {
      try {
        const list = await save(base.current.tickers, follows);
        if (base.current?.user !== user.id) return; // signed out meanwhile
        setAgreed({ user: user.id, tickers: list });
        setFollows(mergeLists(follows, now.current, list)); // with what the other devices added
      } catch { /* the list in this browser goes on working; the next change tries again */ }
    }, 1000);
    return () => clearTimeout(t);
  }, [ready, follows]);
  return null;
}

export function Account() {
  const user = useUser();
  const [follows] = useFollows();
  const [agreed] = useStored("synced", null);
  const [problem, setProblem] = useState(() => (new URLSearchParams(location.search).has("error") ? "Signing in didn’t work. Please try again." : ""));
  const [sure, setSure] = useState(false);
  const attempt = (what) => async () => {
    setProblem("");
    try { const { error } = await what(await service()); if (error) throw error; } catch { setProblem("That didn’t work. Please try again in a minute."); }
  };
  const signIn = attempt((s) => s.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname + (location.pathname === "/account" ? "" : "?page=account") } }));
  /** Leaves nothing behind for the next person at this computer. */
  const leave = async (s) => {
    const done = await s.auth.signOut({ scope: "local" });
    for (const key of ["follows", "synced", "visit", "notified", "notify"]) localStorage.removeItem(`signaldesk.${key}`);
    dispatchEvent(new Event("signaldesk"));
    return done;
  };
  const signOut = attempt(async (s) => {
    // Throws if it can't save, so nothing is cleared. A list left here by another account is not this person's.
    if (!agreed || agreed.user === user.id) await save(agreed?.tickers ?? [], follows);
    return leave(s);
  });
  const remove = attempt(async (s) => { const done = await s.rpc("delete_account"); return done.error ? done : leave(s); });

  // Another site could show this page inside its own and trick you into pressing a button.
  if (window.top !== window.self) return <Page title="Your account" lede="Open Signal Desk in its own tab to use your account." current="account" />;
  return (
    <Page title="Your account" lede="Optional. The terminal works without one." current="account">
      <div className="account">
        <section className="card" aria-live="polite">
          {!ON ? <p>Accounts aren’t open yet. Your watchlist of {follows.length} {follows.length === 1 ? "company" : "companies"} is saved in this browser only.</p>
            : user === undefined ? <p><span className="spinner" />Checking…</p>
            : user ? <>
              <p>Signed in as <b>{user.email}</b>. Your watchlist of {follows.length} {follows.length === 1 ? "company" : "companies"} is the same wherever you sign in.</p>
              <div className="row"><button className="btn" onClick={signOut}>Sign out</button>
                {sure ? <><button className="btn fill" onClick={remove}>Yes, delete it for good</button><button className="btn" onClick={() => setSure(false)}>Keep it</button></>
                  : <button className="btn" onClick={() => setSure(true)}>Delete my account</button>}</div>
              <p className="muted">Signing out also clears the watchlist from this browser.</p>
            </> : <><p>Sign in to see your watchlist on your phone and your computer.</p><button className="btn fill" onClick={signIn}>Continue with Google</button></>}
          {problem && <p role="alert">{problem}</p>}
        </section>
        <h2>What an account keeps</h2>
        <ul><li>Your email address, name and picture link, which Google sends when you sign in.</li><li>The companies you watch.</li></ul>
        <h2>What it never asks for</h2>
        <ul><li>A password, phone number, bank or payment details.</li><li>What you own or how much.</li></ul>
        <h2>Who can see it</h2>
        <ul><li>You. No other visitor can, signed in or not.</li><li>The person who runs this site, and Supabase, the company that stores it. It isn’t sold or used for ads.</li><li>Deleting your account removes it from the live database at once.</li></ul>
      </div>
    </Page>
  );
}
