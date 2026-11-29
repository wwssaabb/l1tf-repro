"""Reproducible experiment runner and paper-property verification."""
from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone

import numpy as np

from ..data import create_dataset
from ..metrics import compute_metrics, detect_kinks, kink_precision_recall
from ..operators import (
    best_affine_fit, hp_filter, lambda_max, second_difference,
    max_fit_error_bound,
)
from ..solvers import create_solver


def _round_metrics(m: dict) -> dict:
    return {k: (round(v, 8) if isinstance(v, float) else v) for k, v in m.items()}


def run_experiment(dataset: dict, lambdas: list[float], solver: str = "admm",
                   output_dir: str = "outputs", compare_hp: bool = True,
                   solver_config: dict | None = None,
                   save_series: bool = False) -> dict:
    """Run the full comparison workflow for a dataset and a sweep of λ.

    For each λ:
      1. fit ℓ1 trend filtering (the paper's method)
      2. fit H-P filter with the same λ (baseline)
      3. compute fit / trend / kink / optimality metrics
      4. optionally also fit H-P with λ matched to the same fitting error
         (as done in the paper's Figure 1 & 2)

    Results are written to ``<output_dir>/report.json`` (and optionally
    ``<output_dir>/series.json``) and returned as a dict.
    """
    from ..solvers import SolverConfig

    cfg = SolverConfig(**(solver_config or {}))
    batch = create_dataset(dataset).load()
    os.makedirs(output_dir, exist_ok=True)

    # Precompute the (D D^T)^{-1} cache once; used by all KKT checks.
    n = batch.n
    Dmat = np.zeros((n - 2, n))
    idx = np.arange(n - 2)
    Dmat[idx, idx], Dmat[idx, idx + 1], Dmat[idx, idx + 2] = 1.0, -2.0, 1.0
    M_inv = np.linalg.inv(Dmat @ Dmat.T)

    report = {
        "meta": {
            "created_utc": datetime.now(timezone.utc).isoformat(),
            "solver": solver,
            "solver_config": {
                "rho": cfg.rho, "rho_mode": cfg.rho_mode,
                "max_iter": cfg.max_iter, "tol": cfg.tol,
            },
            "paper": "ℓ1 Trend Filtering, Kim et al., SIAM Review 51(2), 2009",
        },
        "dataset": {
            "name": batch.name,
            "n": batch.n,
            "has_ground_truth": batch.x_true is not None,
            "true_kink_count": len(batch.kinks) if batch.kinks is not None else None,
            "config": dataset,
        },
        "experiments": [],
    }
    series = {
        "n": batch.n,
        "y": batch.y.tolist(),
        "x_true": batch.x_true.tolist() if batch.x_true is not None else None,
        "kinks": batch.kinks or [],
        "lambdas": [],
    }

    for lam in lambdas:
        lam = float(lam)
        t0 = time.perf_counter()
        solver_obj = create_solver(solver, config=cfg)
        x_l1 = solver_obj.solve(batch.y, lam)
        t_l1 = time.perf_counter() - t0
        m_l1 = compute_metrics(
            batch.y, batch.x_true if batch.x_true is not None else x_l1,
            x_l1, lam, batch.kinks, M_inv=M_inv,
        )
        entry = {
            "lambda": lam,
            "l1": _round_metrics(m_l1),
            "runtime_l1_s": round(t_l1, 6),
            "admm_iterations": solver_obj.last_iterations,
        }

        if compare_hp:
            x_hp = hp_filter(batch.y, lam)
            m_hp = compute_metrics(
                batch.y, batch.x_true if batch.x_true is not None else x_hp,
                x_hp, lam, batch.kinks, M_inv=M_inv,
            )
            entry["hp_same_lambda"] = _round_metrics(m_hp)

            # H-P with λ tuned to the same L2 fitting error as the ℓ1 estimate
            target = m_l1["fit_l2"]
            lam_hp = _match_hp_lambda(batch.y, target, m_l1["fit_l2"])
            x_hp_matched = hp_filter(batch.y, lam_hp)
            m_hpm = compute_metrics(
                batch.y, batch.x_true if batch.x_true is not None else x_hp_matched,
                x_hp_matched, lam_hp, batch.kinks, M_inv=M_inv,
            )
            entry["hp_matched_fit"] = {
                "lambda_hp": round(lam_hp, 4),
                **_round_metrics(m_hpm),
            }

        report["experiments"].append(entry)
        if save_series:
            series["lambdas"].append({
                "lambda": lam,
                "x_l1": x_l1.tolist(),
                "x_hp": hp_filter(batch.y, lam).tolist() if compare_hp else None,
            })

    with open(os.path.join(output_dir, "report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)
    if save_series:
        with open(os.path.join(output_dir, "series.json"), "w", encoding="utf-8") as f:
            json.dump(series, f, ensure_ascii=False)

    return report


def _match_hp_lambda(y: np.ndarray, target_fit_l2: float, l1_fit_l2: float) -> float:
    """Bisection to find λ_hp such that ||y - x_hp||_2 ≈ target.

    The H-P fit error increases monotonically with λ (paper Eq. 4).
    Uses the eigendecomposition of DᵀD so each bisection step is O(n²) rather
    than an O(n³) solve — important for n in the thousands.
    """
    n = len(y)
    D = np.zeros((n - 2, n))
    i = np.arange(n - 2)
    D[i, i], D[i, i + 1], D[i, i + 2] = 1.0, -2.0, 1.0
    DtD = D.T @ D
    eigvals, eigvecs = np.linalg.eigh(DtD)
    y_proj = eigvecs.T @ y

    def fit_err(lam: float) -> float:
        # x = V (1/(1+2λ·eig)) V^T y  =>  y - x = V (2λ·eig/(1+2λ·eig)) V^T y
        factor = 2.0 * lam * eigvals / (1.0 + 2.0 * lam * eigvals)
        return float(np.linalg.norm(eigvecs @ (factor * y_proj)))

    lo, hi = 0.0, 1.0
    for _ in range(50):
        if fit_err(hi) >= target_fit_l2:
            break
        hi *= 2.0
        if hi > 1e14:
            return hi
    for _ in range(50):
        mid = 0.5 * (lo + hi)
        if fit_err(mid) < target_fit_l2:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def run_property_checks(n: int = 120, seed: int = 2, lam: float = 200.0) -> dict:
    """Verify the paper's stated analytical properties numerically.

    Checks
    ------
    - hp_fit_error_bound : Eq. 4 relative fitting error bound for H-P
    - l1_max_fit_error_bound : Eq. 6 ||y - x_lt||_∞ <= 4λ
    - finite_convergence_to_affine : Eq. 7 λ >= λ_max gives best affine fit
    - affine_equivariance : Section 3 commutation with affine adjustment
    - piecewise_linearity : Dx_lt is sparse (many exact zeros)
    """
    from ..data.synthetic import generate_synthetic
    from ..solvers import create_solver

    x_true, y, _ = generate_synthetic(n=n, seed=seed)
    solver = create_solver("admm")
    results: dict[str, dict] = {}

    # Eq. 4
    checks = []
    for l in (0.001, 0.1, 10.0):
        ratio = np.linalg.norm(y - hp_filter(y, l)) / np.linalg.norm(y)
        bound = 32 * l / (1 + 32 * l)
        checks.append(bool(ratio <= bound + 1e-8))
    results["hp_fit_error_bound"] = {"passed": all(checks), "details": checks}

    # Eq. 6
    x_l1 = solver.solve(y, lam)
    err_linf = float(np.max(np.abs(y - x_l1)))
    results["l1_max_fit_error_bound"] = {
        "passed": bool(err_linf <= max_fit_error_bound(lam) + 1e-2),
        "observed": err_linf, "bound": max_fit_error_bound(lam),
    }

    # Eq. 7
    lm = lambda_max(y)
    x_at_max = solver.solve(y, lm * 1.3)
    a, b = best_affine_fit(y)
    x_affine = a + b * np.arange(1, n + 1)
    affine_err = float(np.max(np.abs(x_at_max - x_affine)))
    results["finite_convergence_to_affine"] = {
        "passed": bool(affine_err < 5e-2), "lambda_max": lm,
        "max_abs_diff": affine_err,
    }

    # Affine equivariance
    shift_a, shift_b = 3.0, -0.7
    t = np.arange(1, n + 1)
    x_base = solver.solve(y, lam)
    x_shift = solver.solve(y - shift_a - shift_b * t, lam)
    equiv_err = float(np.max(np.abs(x_shift - (x_base - shift_a - shift_b * t))))
    results["affine_equivariance"] = {
        "passed": bool(equiv_err < 5e-2), "max_abs_diff": equiv_err,
    }

    # Piecewise linearity
    dx = second_difference(x_l1)
    zero_frac = float(np.mean(np.abs(dx) < 1e-4))
    results["piecewise_linearity"] = {
        "passed": bool(zero_frac > 0.5), "fraction_zero_second_differences": zero_frac,
    }

    return results
