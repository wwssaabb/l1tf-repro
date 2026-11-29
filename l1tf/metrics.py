"""Evaluation metrics for trend estimation and kink detection."""
from __future__ import annotations

import numpy as np

from .operators import second_difference


def detect_kinks(x: np.ndarray, tol: float = 1e-6, relative: bool = True) -> list[int]:
    """Return 1-based time indices where the estimated trend changes slope.

    A kink occurs at time t when the second difference (Dx)_{t-1} != 0.
    D has rows indexed 0..n-3 corresponding to (Dx)_i = x_i - 2x_{i+1} + x_{i+2}
    (1-based), so the kink is at 1-based index i+1 = row+2.

    With ``relative=True`` (default) the effective threshold is
    ``max(tol, 1e-3 * median(|Dx|))`` so that tiny numerical noise is not
    mistaken for a kink when the series amplitude is small.
    """
    dx = second_difference(x)
    eff_tol = max(tol, 1e-3 * float(np.median(np.abs(dx)))) if relative else tol
    return [int(i + 2) for i in np.where(np.abs(dx) > eff_tol)[0]]


def kink_precision_recall(predicted: list[int], actual: list[int],
                          tolerance: int = 2) -> tuple[float, float]:
    """Match kinks within ``tolerance`` time steps; return (precision, recall)."""
    if not predicted and not actual:
        return 1.0, 1.0
    if not predicted:
        return 0.0, 0.0
    if not actual:
        return 0.0, 0.0
    matched_pred = set()
    for a in actual:
        best, best_d = None, tolerance + 1
        for i, p in enumerate(predicted):
            if i in matched_pred:
                continue
            d = abs(p - a)
            if d <= tolerance and d < best_d:
                best, best_d = i, d
        if best is not None:
            matched_pred.add(best)
    tp = len(matched_pred)
    return tp / len(predicted), tp / len(actual)


def kkt_residual(y: np.ndarray, x: np.ndarray, lam: float,
                 M_inv: np.ndarray | None = None,
                 nu: np.ndarray | None = None) -> dict[str, float]:
    """Measure violation of the paper's optimality condition (12).

    Returns both absolute violations of (a) |ν| <= λ and (b) sign
    consistency ν_t = sign((Dx)_t)·λ when (Dx)_t != 0, and a *relative*
    measure ``max_violation`` = absolute / max(λ, 1).  Relative is the
    meaningful quantity: an absolute slip of 0.07 at λ=35000 is only 2e-6
    and is numerically optimal, whereas the same slip at λ=0.1 is 70%.
    ``max_violation < 1e-3`` means the estimate is numerically optimal.

    ``nu`` may be supplied by an ADMM solver as ``rho * u`` (its scaled dual
    variable). At convergence ``y - x = Dᵀnu``, so this is exactly the ν in
    condition (12) and avoids an ill-conditioned dense (D Dᵀ) solve.
    """
    y = np.asarray(y, dtype=float)
    x = np.asarray(x, dtype=float)
    n = len(y)
    D = np.zeros((n - 2, n))
    i = np.arange(n - 2)
    D[i, i], D[i, i + 1], D[i, i + 2] = 1.0, -2.0, 1.0
    if nu is None:
        dy = D @ (y - x)
        if M_inv is not None:
            nu = M_inv @ dy
        else:
            nu = np.linalg.solve(D @ D.T, dy)
    nu = np.asarray(nu, dtype=float)
    dx = D @ x
    bound = float(np.max(np.maximum(np.abs(nu) - lam, 0.0)))
    # A second difference counts as nonzero only if it is significant
    # relative to the trend's amplitude; otherwise numerical noise in an
    # otherwise affine fit is misread as an active kink (→ false 2λ violation).
    dx_thresh = max(1e-9, 1e-7 * (float(np.max(x)) - float(np.min(x))))
    sign_bad = float(np.max(np.abs(np.where(np.abs(dx) > dx_thresh,
                                            nu * np.sign(dx) - lam, 0.0))))
    absolute = max(bound, sign_bad)
    return {
        "nu_bound_violation": bound,
        "sign_violation": sign_bad,
        "absolute_violation": absolute,
        # relative to λ (floored at 1 so tiny-λ data is not over-penalised)
        "max_violation": absolute / max(lam, 1.0),
    }


def compute_metrics(y: np.ndarray, x_true: np.ndarray, x_hat: np.ndarray,
                    lam: float, kinks_true: list[int] | None = None,
                    kink_tol: int = 2, M_inv: np.ndarray | None = None) -> dict:
    """Compute the full metric bundle for one fitted trend.

    Keys
    ----
    fit_l2, fit_linf, relative_fit_error, trend_rmse (if x_true given),
    kink_count, objective, kkt_max_violation, and kink precision/recall
    (if kinks_true given).
    """
    y = np.asarray(y, dtype=float)
    x_true = np.asarray(x_true, dtype=float)
    x_hat = np.asarray(x_hat, dtype=float)
    residual = y - x_hat
    dx = second_difference(x_hat)
    kink_thresh = max(1e-6, 1e-3 * float(np.median(np.abs(dx))))
    metrics = {
        "fit_l2": float(np.linalg.norm(residual)),
        "fit_linf": float(np.max(np.abs(residual))),
        "relative_fit_error": float(np.linalg.norm(residual) / np.linalg.norm(y)),
        "trend_rmse": float(np.sqrt(np.mean((x_hat - x_true) ** 2))),
        "kink_count": int(np.sum(np.abs(dx) > kink_thresh)),
        "objective": float(0.5 * np.sum(residual ** 2) + lam * np.sum(np.abs(dx))),
        "kkt_max_violation": kkt_residual(y, x_hat, lam, M_inv=M_inv)["max_violation"],
    }
    if kinks_true is not None:
        p, r = kink_precision_recall(detect_kinks(x_hat), kinks_true, tolerance=kink_tol)
        metrics["kink_precision"] = p
        metrics["kink_recall"] = r
    return metrics
