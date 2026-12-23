from signaldesk.alert_test import interval, score


def row(alert, one, two, owner="", pool="2026"):
    return {"pool": pool, "alert": alert, "reader_1": one, "reader_2": two, "owner": owner}


def test_score_uses_agreement_then_the_owner():
    got = score([
        row("raised", "raised", "raised"),
        row("raised", "neither", "neither"),
        row("raised", "raised", "mixed"),                    # open
        row("raised", "raised", "mixed", owner="raised"),
        row("raised", "raised", "raised", owner="neither"),  # the owner's spot check wins
        row("raised", "unclear", "unclear"),                 # agreeing that it is unclear settles nothing
        row("lowered", "raised", "raised", pool="older"),
        row("not_sure", "raised", "raised"),                 # a missed raise
        row("not_sure", "neither", "neither"),
    ])
    assert got["2026", "raised"] == {"right": 2, "wrong": 2, "open": 2}
    assert got["older", "lowered"] == {"right": 0, "wrong": 1, "open": 0}
    assert got["2026", "not_sure"] == {"right": 1, "wrong": 1, "open": 0}


def test_interval_is_not_certain_even_when_all_are_right():
    lo, hi = interval(14, 14)
    assert 0.78 < lo < 0.79 and hi == 1.0
