// The login service (a free Supabase project). Empty: the site has no accounts, and watchlists stay in the browser.
// Both values are public by design, so they belong in this file: what protects people's data is db/accounts.sql.
// NEVER put the "secret" or "service_role" key here. The build refuses it.
export const SUPABASE = { url: "", key: "" };

/** True when set up, false when empty; throws on anything else, so a wrong key can never be published. */
export function accountsOn({ url, key }) {
  if (!url && !key) return false;
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url)) throw new Error("account.config.js: url should look like https://abcd.supabase.co");
  if (!/^sb_publishable_[\w-]+$/.test(key)) throw new Error("account.config.js: use the PUBLISHABLE key (sb_publishable_…). Any other key could expose everyone's data.");
  return true;
}

/** The watchlist after someone changed it here and somewhere else since both last agreed on `base`. */
export const mergeLists = (base, here, there) => [...new Set([...there.filter((t) => here.includes(t) || !base.includes(t)), ...here.filter((t) => !base.includes(t))])];
