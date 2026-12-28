-- Accounts for the public site. Paste into the SQL editor of the free Supabase project, once. It is not part of
-- db/migrations: the local database has no users. tests/test_accounts.py attacks it.
--
-- What someone signed in can do, and all they can do: read their own watchlist, replace it, delete their account.
-- Visitors who are not signed in can do nothing. There is no admin page and no admin function.

create table public.watchlists (
    user_id  uuid primary key references auth.users on delete cascade,
    tickers  text[] not null check (
        cardinality(tickers) <= 600 -- every company on the site
        and array_position(tickers, null) is null
        and cardinality(string_to_array(array_to_string(tickers, ','), ',')) = cardinality(tickers) -- no "A,B" as one
        and array_to_string(tickers, ',') ~ '^([A-Z][A-Z.\-]{0,9}(,[A-Z][A-Z.\-]{0,9})*)?$'),
    saved_at timestamptz not null default now(),
    window_start timestamptz not null default now(), -- the minute that `saves` counts
    saves    int not null default 1
);

-- Two locks: nobody gets more than reading the tickers column, and only in the row that is theirs.
alter table public.watchlists enable row level security;
revoke all on public.watchlists from public, anon, authenticated;
grant select (tickers) on public.watchlists to authenticated;
create policy "your own watchlist" on public.watchlists for select to authenticated using ((select auth.uid()) = user_id);

-- Writing goes through these two functions. Both act on whoever is signed in; neither takes a user as an argument.
create function public.save_watchlist(list text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
    if me is null then raise exception 'sign in first' using errcode = '42501'; end if;
    insert into public.watchlists as w (user_id, tickers) values (me, list)
    on conflict (user_id) do update set tickers = excluded.tickers, saved_at = now(),
        saves = case when w.window_start < now() - interval '1 minute' then 1 else w.saves + 1 end,
        window_start = case when w.window_start < now() - interval '1 minute' then now() else w.window_start end
        where w.saves < 30 or w.window_start < now() - interval '1 minute';
    if not found then raise exception 'too many changes: wait a minute' using errcode = 'PT429'; end if;
end $$;

create function public.delete_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
    if auth.uid() is null then raise exception 'sign in first' using errcode = '42501'; end if;
    delete from auth.users where id = auth.uid(); -- the watchlist goes with it
end $$;

revoke all on function public.save_watchlist(text[]), public.delete_account() from public, anon;
grant execute on function public.save_watchlist(text[]), public.delete_account() to authenticated;
