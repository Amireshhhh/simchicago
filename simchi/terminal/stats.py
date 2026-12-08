"""Small exact statistics used by the boards (pure functions, tested on constructed data)."""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta


def month_add(ym: str, k: int) -> str:
    y, m = int(ym[:4]), int(ym[5:7])
    t = y * 12 + (m - 1) + k
    return f"{t // 12:04d}-{t % 12 + 1:02d}"


def last_complete_month(today: date) -> str:
    return month_add(f"{today.year:04d}-{today.month:02d}", -1)


def month_range(end_ym: str, n: int) -> list[str]:
    return [month_add(end_ym, -k) for k in range(n - 1, -1, -1)]


def weighted_median(pairs) -> float | None:
    """Median of a distribution given as (value, count) pairs: the lower median when the total is even and the
    middle falls between two values is replaced by their mean (the usual median)."""
    pts = sorted((float(v), int(c)) for v, c in pairs if c and c > 0)
    n = sum(c for _, c in pts)
    if n == 0:
        return None

    def at(k):  # k-th smallest, 0-based
        acc = 0
        for v, c in pts:
            acc += c
            if k < acc:
                return v
        return pts[-1][0]
    return at(n // 2) if n % 2 else (at(n // 2 - 1) + at(n // 2)) / 2


def day(s: str) -> date:
    return datetime.fromisoformat(str(s)[:19]).date() if "T" in str(s) else date.fromisoformat(str(s)[:10])


TIME = re.compile(r"^\s*(\d{1,2}):?(\d{2})")


def hour_of(t) -> int | None:
    """Hour from 'H:MM', 'HH:MM', 'HHMM' or 'HMM'; None when unparseable or out of range."""
    if t is None:
        return None
    s = str(t).strip()
    if re.fullmatch(r"\d{3,4}", s):
        s = s.zfill(4)
        h, m = int(s[:2]), int(s[2:])
    else:
        mt = TIME.match(s)
        if not mt:
            return None
        h, m = int(mt.group(1)), int(mt.group(2))
    return h if 0 <= h < 24 and 0 <= m < 60 else None


def pct_change(new: float, old: float) -> float | None:
    return None if not old else (new - old) / old


def fmt_int(x: float) -> str:
    return f"{round(x):,}"


def fmt_pct(x: float | None) -> str:
    return "n/a" if x is None else f"{x:+.1%}"


def trailing(series: dict, end: str, n: int) -> list[float]:
    return [series.get(m, 0) for m in month_range(end, n)]


def days_between_pairs(rows, a: str, b: str, n: str = "n"):
    """(days, count) pairs from rows grouped by two day-truncated dates."""
    out = []
    for r in rows:
        if r.get(a) and r.get(b):
            out.append(((day(r[b]) - day(r[a])).days, int(float(r[n]))))
    return out


def since(today: date, days: int) -> str:
    return (today - timedelta(days=days)).isoformat()
