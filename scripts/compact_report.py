"""Compact a full-universe screen report for browser delivery.

The raw report stores both `close` and `trend_series` (500 floats each) per
stock — ~77 MB for 5581 stocks. The trend series can be recomputed in the
browser from `close` (see frontend/src/lib/screener.ts), so we drop it and
round closes to 2 decimals. Dates identical to the global calendar are dropped
too, but per-stock calendars (new listings, suspensions) are KEPT — dropping
those would silently misalign `close` with the date axis in the UI.

Usage:
    python scripts/compact_report.py outputs/screen/report-all.json \
        frontend/public/data/screen-report.json
"""
from __future__ import annotations

import json
import sys


def compact(src: str, dst: str) -> None:
    with open(src, "r", encoding="utf-8") as f:
        report = json.load(f)

    global_dates = report.get("dates", [])
    for r in report.get("results", []):
        r.pop("trend_series", None)
        # Only drop dates when they are exactly the shared calendar. Stocks
        # with a shorter/shifted history need their own axis for correct
        # window slicing and chart labels.
        if r.get("dates") == global_dates:
            r.pop("dates", None)
        r["close"] = [round(float(v), 2) for v in r.get("close", [])]

    with open(dst, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, separators=(",", ":"))

    import os
    print(f"压缩完成: {src} -> {dst} ({os.path.getsize(dst) / 1e6:.1f} MB)")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    compact(sys.argv[1], sys.argv[2])
