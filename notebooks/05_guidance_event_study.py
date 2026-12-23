# ---
# jupyter:
#   jupytext:
#     formats: py:percent
#   kernelspec:
#     display_name: Python 3
#     name: python3
# ---

# %% [markdown]
# # 05 · Do stocks drift after a company changes its forecast?
#
# **Plan, fixed on 23 Dec 2026 before any return was computed (PRD findings log):**
# - Events: a fixed random 15% of S&P 500 earnings releases from 2019–2025 (leavers included) whose
#   company has prices, labelled by guidance-v2 with a local qwen2.5:7b.
# - Return: the stock minus SPY, from the first open strictly after publication, held 1, 5 or 20 days.
# - **Primary test: 20-day abnormal return after "raised".** The other rows are exploratory.
# - 95% intervals resample whole months. Fewer than 30 events reads "insufficient n".
#
# The jump between the release and that first open is **not** in these returns: nobody could trade it.

# %%
import matplotlib.pyplot as plt
import pandas as pd

from signaldesk.config import REPO_ROOT
from signaldesk.db import connect
from signaldesk.event_study import HORIZONS, event_returns, load, summarize
from signaldesk.guidance import LABELS, VERSION, study_sample

REPORTS = REPO_ROOT / "reports"
EXTRACTOR, SHARE = f"{VERSION}/qwen2.5:7b", 0.15
pd.set_option("display.width", 160)

with connect() as conn:
    sample = study_sample(conn, REPO_ROOT / "eval/universe/sp500_2019_2025.csv", SHARE)
    events, prices, market = load(conn, EXTRACTOR, sample)
print(f"{len(events)} of {len(sample)} sampled releases labelled, {events.cik.nunique()} companies")
if len(events) < len(sample):
    print("PARTIAL RUN: do not quote these numbers")

# %% [markdown]
# ## The table

# %%
er = event_returns(events, prices, market)
table = summarize(er)
table["value"] = pd.Categorical(table.value, LABELS, ordered=True)
table = table.sort_values(["value", "horizon"]).reset_index(drop=True)
table.to_csv(REPORTS / "05_event_study.csv", index=False)
show = table.copy()
for c in ("mean", "lo", "hi"):
    show[c] = (100 * show[c]).round(2)
print("Abnormal return in %, with 95% interval")
print(show.to_string(index=False))

# %% [markdown]
# ## The chart

# %%
fig, axes = plt.subplots(1, len(HORIZONS), figsize=(11, 3.8), sharey=True)
for ax, h in zip(axes, HORIZONS, strict=True):
    t = table[table.horizon == h].iloc[::-1].reset_index(drop=True)
    ok = t[t.note == ""]
    ax.axvline(0, color="#999", lw=1)
    ax.errorbar(100 * ok["mean"], ok.index, xerr=[100 * (ok["mean"] - ok.lo), 100 * (ok.hi - ok["mean"])],
                fmt="o", capsize=3, color="#2f5bd3")
    for i in t.index[t.note != ""]:
        ax.text(0, i, " insufficient n", va="center", fontsize=8, color="#777")
    ax.set_yticks(t.index, [f"{r.value} (n={r.n})" for r in t.itertuples()])
    ax.set_title(f"{h} trading day{'s' if h > 1 else ''}", fontsize=10)
    ax.set_xlabel("return minus SPY, %")
fig.suptitle("After the first tradable open: mean abnormal return by guidance label, 95% interval (n at 20 days)")
fig.tight_layout()
fig.savefig(REPORTS / "05_event_study.png", dpi=150)

# %% [markdown]
# ## Checks: missing returns, extreme values, and how much the quote check removed

# %%
no_return = er[er.abn_20.isna()]
print(f"no 20-day return: {len(no_return)} of {len(er)} ({', '.join(sorted(set(no_return.ticker))[:20])})")
print("\nlargest 20-day moves (is each a real price move?)")
top = er.reindex(er.abn_20.abs().sort_values(ascending=False).index).head(8)
print(top[["ticker", "entry", "value", "ret_20", "mkt_20", "abn_20"]].round(3).to_string(index=False))
print("\nmedian 20-day abnormal return, % (less moved by extremes than the mean)")
print((100 * er.groupby("value").abn_20.median()).round(2).to_string())
with connect() as conn:
    q = pd.DataFrame(conn.execute(
        "SELECT quote_check, count(*) FROM signals WHERE extractor = %s AND document_id = ANY(%s)"
        " GROUP BY 1 ORDER BY 2 DESC", (EXTRACTOR, sample)).fetchall(), columns=["quote_check", "releases"])
print("\n" + q.to_string(index=False))
