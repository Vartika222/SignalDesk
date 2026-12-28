# Switching accounts on

Accounts are built but off. Until this is done the site has no logins and stores nothing about anyone.
It needs no server and no card: Supabase's free plan can't charge you. Past its limits it stops working instead.

1. **Make a free project** at supabase.com. Never add a payment card.
2. **SQL Editor:** paste all of [`db/accounts.sql`](../db/accounts.sql) and run it once.
3. **Google Cloud console:** create an OAuth client of type "Web application".
   - Authorized JavaScript origin: `https://vartika222.github.io`
   - Authorized redirect URI: the callback address Supabase shows on its Google provider page
4. **Supabase, Authentication, sign-in providers:** turn Google on and paste the client ID and secret there, nowhere else.
   Turn **Email off**. Leave phone and anonymous sign-ins off. That way there are no passwords to guess.
5. **Supabase, Authentication, URL configuration:** set the site URL and the only redirect URL to
   `https://vartika222.github.io/SignalDesk/?page=account`. No wildcards.
6. **`board/src/account.config.js`:** paste the project URL and the **publishable** key (`sb_publishable_…`).
   Those two are meant to be public. The build refuses any other key.
7. **Check it:** `uv run python scripts/check_accounts.py`. Every line must say `ok` before you publish.
8. Turn on two-step login for your own Google, GitHub and Supabase logins. Whoever gets into those gets everything.

## What protects people

| Worry | Answer |
|---|---|
| Someone opens `/admin` | There is no admin page, on the site or in the app |
| Someone logs in as `user1` | There are no usernames or passwords. Google does the sign-in |
| Someone signed in asks for another person's data | The database returns only the row that belongs to the signed-in user. `tests/test_accounts.py` tries to get round this |
| Someone floods it | Saving is limited to 30 a minute per person, and Supabase limits sign-ins per address. Reading has no limit of ours: a flood could use up the free quota and pause accounts. It can't cost money or show anyone's data. The terminal doesn't need accounts to work |
| Someone reads the site's code | It holds nothing secret |

Known limits: other projects on `vartika222.github.io` share this site's browser storage, so don't host code you don't
trust there. A free project pauses after a week without use. You, the owner, can see users' email addresses in Supabase.
