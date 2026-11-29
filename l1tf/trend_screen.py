"""Batch trend-up screening using ℓ1 trend filtering.

This is a *descriptive* ranking of stocks whose most-recent trend segment is
upward, not a return forecast.  Every score is derived from the paper's
piecewise-linear trend estimate (Kim et al., SIAM Review 2009).

Score components (all computed on log prices so cross-stock comparison is
scale-free):
  1. direction  : slope of the final ℓ1 segment > 0
  2. strength   : final slope normalised by the price scale (%/day)
  3. persistence: fraction of the last 20% of samples where the trend rises
  4. smoothness : fewer kinks in the last 20% => steadier trend
  5. fit_quality: R² of the ℓ1 trend vs the observed log prices

The composite score is a weighted sum; weights are explicit and configurable
so users can see exactly how the ranking is built (finance policy: rankings
must state a quantifiable basis, not vague "strength" language).
"""
from __future__ import annotations

import contextlib
import io
import json
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Iterable

import numpy as np

from .operators import second_difference
from .solvers import create_solver
from .stock_data import (
    StockSeries, fetch_all_a_codes, fetch_stock, fetch_stock_names,
)

DEFAULT_WEIGHTS = {
    "strength": 0.40,
    "persistence": 0.25,
    "smoothness": 0.20,
    "fit_quality": 0.15,
}


@dataclass
class TrendScore:
    code: str
    name: str
    source: str
    as_of: str
    n: int
    lambda_used: float
    final_slope_pct: float      # % per trading day (log-return slope)
    persistence: float          # 0..1 fraction of rising steps in final window
    kink_count: int
    recent_kink_count: int
    r2: float
    kkt_relative: float
    score: float                # 0..100 composite
    upward: bool
    price_last: float
    trend_last: float
    trend_series: list[float]   # full fitted trend (log prices) for sparkline
    dates: list[str]
    close: list[float]
    error: str | None = None


def _auto_lambda(y: np.ndarray, factor: float = 3.0) -> float:
    """Pick λ from the data's second-difference scale.

    λ_max (paper Eq. 7) is unusable as a reference for log-prices: it is
    ~160 while a useful λ is ~0.01 — four orders of magnitude apart.  The
    median |D y| is the right scale: λ ≈ 3 × median|Dy| yields a tractable
    number of segments while keeping ADMM convergence acceptable.
    """
    d2 = np.abs(y[:-2] - 2 * y[1:-1] + y[2:])
    scale = float(np.median(d2))
    return float(max(scale * factor, 1e-8))


def score_stock(series: StockSeries, name: str = "", lam: float | None = None,
                weights: dict[str, float] | None = None,
                tail_fraction: float = 0.20) -> TrendScore:
    """Compute the trend-up score for one stock series."""
    w = weights or DEFAULT_WEIGHTS
    close = np.asarray(series.close, dtype=float)
    y = np.log(close)
    n = len(y)
    lam_used = float(lam) if lam is not None else _auto_lambda(y)

    # Adaptive ρ (same strategy as the TS solver): λ/ρ must be on the scale
    # of the signal's second differences or ADMM stalls at a false optimum.
    from .solvers import SolverConfig
    d2_scale = float(np.median(np.abs(y[:-2] - 2 * y[1:-1] + y[2:])))
    rho = float(max(lam_used / max(d2_scale, 1e-9), lam_used * 2))
    solver = create_solver("admm", config=SolverConfig(
        rho=rho, rho_mode="fixed", max_iter=8000, tol=1e-7, check_every=100
    ))
    x = solver.solve(y, lam_used)
    dx = second_difference(x)
    # Relative to the trend amplitude: a fixed 1e-6 would flag almost every
    # point for small-amplitude log-price trends.
    amplitude = float(np.max(x)) - float(np.min(x))
    dx_thresh = max(1e-9, 1e-3 * amplitude)
    kinks = [int(i + 2) for i in np.where(np.abs(dx) > dx_thresh)[0]]

    # Recent-trend slope: least squares over the last `window` samples.
    # Using a fixed recent window (rather than "after the final kink") is
    # robust: a noisy kink near the end would otherwise leave a 2-point
    # segment and produce an unstable slope. This is the paper's idea of a
    # locally linear segment, applied at a consistent horizon.
    window = min(n, 60)
    seg = x[-window:]
    t = np.arange(window, dtype=float)
    slope = float(np.polyfit(t, seg, 1)[0]) if window >= 2 else 0.0
    slope_pct = slope * 100.0  # log-price slope → % per day

    # Persistence: fraction of rising steps in final window.
    tail_n = max(10, int(n * tail_fraction))
    tail = x[-tail_n:]
    rising = int(np.sum(np.diff(tail) > 0))
    persistence = rising / max(len(tail) - 1, 1)

    # Recent kinks: kinks inside the final window (fewer => steadier).
    recent_kink_count = int(sum(1 for k in kinks if k >= n - tail_n))

    # Fit quality: R² of trend vs observed log prices.
    ss_res = float(np.sum((y - x) ** 2))
    ss_tot = float(np.sum((y - np.mean(y)) ** 2))
    r2 = float(1 - ss_res / ss_tot) if ss_tot > 0 else 0.0

    # KKT relative residual from the solver's own dual certificate ν = ρu.
    # Reusing it avoids a second ill-conditioned (D Dᵀ) solve per stock.
    from .metrics import kkt_residual
    kkt = kkt_residual(y, x, lam_used, nu=solver.last_nu)["max_violation"]

    # Normalise components into 0..1 for a transparent composite score.
    strength_norm = _sigmoid(slope_pct * 20)          # +0.05%/day → ~0.65
    smoothness_norm = 1.0 / (1.0 + recent_kink_count)
    fit_norm = float(np.clip(r2, 0, 1))
    composite = (
        w["strength"] * strength_norm
        + w["persistence"] * persistence
        + w["smoothness"] * smoothness_norm
        + w["fit_quality"] * fit_norm
    ) * 100.0

    return TrendScore(
        code=series.code,
        name=name or series.code,
        source=series.source,
        as_of=series.as_of,
        n=n,
        lambda_used=lam_used,
        final_slope_pct=slope_pct,
        persistence=persistence,
        kink_count=len(kinks),
        recent_kink_count=recent_kink_count,
        r2=r2,
        kkt_relative=kkt,
        score=composite,
        upward=bool(slope_pct > 0 and persistence >= 0.5),
        price_last=float(close[-1]),
        trend_last=float(np.exp(x[-1])),
        trend_series=[float(np.exp(v)) for v in x],
        dates=series.dates,
        close=close.tolist(),
    )


def _sigmoid(z: float) -> float:
    z = float(np.clip(z, -50, 50))
    return 1.0 / (1.0 + np.exp(-z))


def screen_stocks(codes: Iterable[str] | None = None, days: int = 500,
                  lam: float | None = None, output_path: str | None = None,
                  use_cache: bool = True, all_a: bool = False,
                  workers: int = 8, progress: bool = True) -> dict:
    """Fetch and score stocks; optionally scan the entire A-share universe.

    Parameters
    ----------
    all_a    : if True, ignore ``codes`` and scan every A-share (~5500 names)
    workers  : parallel fetch threads (8 default; raise carefully to avoid
               rate-limiting the data source)
    days     : trading days of history to keep. 500 (~2 years) lets the
               frontend re-score on shorter windows without re-fetching.

    Returns a report dict. One bad ticker never kills the whole scan.
    """
    if all_a or codes is None:
        universe = fetch_all_a_codes()
        code_list = [d["code"] for d in universe]
        name_map = {d["code"]: d["name"] for d in universe}
    else:
        code_list = list(dict.fromkeys(str(c).strip() for c in codes if str(c).strip()))
        with contextlib.redirect_stderr(io.StringIO()):
            name_map = fetch_stock_names(code_list)

    total = len(code_list)
    results: list[TrendScore] = []
    failures: list[dict] = []

    def work(code: str) -> tuple[str, TrendScore | None, str | None]:
        try:
            # akshare emits tqdm bars on stderr; suppress per fetch.
            with contextlib.redirect_stderr(io.StringIO()):
                series = fetch_stock(code, days=days, use_cache=use_cache,
                                     allow_akshare_fallback=False)
            series.name = name_map.get(code, code)
            return code, score_stock(series, name=series.name, lam=lam), None
        except Exception as e:  # noqa: BLE001 - one bad ticker must not kill the scan
            return code, None, f"{type(e).__name__}: {str(e)[:160]}"

    done = 0
    with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        futures = [ex.submit(work, c) for c in code_list]
        for fut in as_completed(futures):
            code, scored, err = fut.result()
            done += 1
            if scored is not None:
                results.append(scored)
            else:
                failures.append({"code": code, "error": err or "unknown"})
            if progress and done % 100 == 0:
                print(f"  进度 {done}/{total} · 成功 {len(results)} · 失败 {len(failures)}",
                      flush=True)

    results.sort(key=lambda r: r.score, reverse=True)
    # Global trading-date table: all stocks share nearly the same calendar,
    # so store dates once instead of repeating 500 strings per stock.
    global_dates = results[0].dates if results else []
    compact_results = []
    for r in results:
        d = r.__dict__.copy()
        if d.get("dates") == global_dates:
            d.pop("dates")       # frontend uses top-level `dates`
        compact_results.append(d)

    report = {
        "generated_utc": datetime.now(timezone.utc).isoformat(),
        "universe": code_list,
        "universe_size": total,
        "criteria": {
            "upward_definition": "末段 ℓ1 斜率 > 0 且末 20% 区间上升趋势占比 ≥ 0.5",
            "score_note": "0-100 综合评分，仅用于描述性排序，不代表未来收益预测",
            "tail_fraction": 0.20,
        },
        "weights": DEFAULT_WEIGHTS,
        "lambda": "auto = 3 × median|Dy| (per stock, log-prices)" if lam is None else lam,
        "data_sources": "腾讯 kline → 东财 kline (direct, qfq; akshare fallback for interactive)",
        "history_days": days,
        "dates": global_dates,
        "upward_count": sum(1 for r in results if r.upward),
        "failures": failures,
        "results": compact_results,
    }
    if output_path:
        os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)
        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False)
    return report
