"""ADMM solver for the ℓ1 trend filtering problem (paper Eq. 5).

Problem
-------
    minimize  (1/2)||y - x||_2^2 + λ||D x||_1

ADMM formulation
----------------
Introduce z = D x, scaled dual u:

    x-update:  x = (I + ρ DᵀD)⁻¹ (y + ρ Dᵀ(z - u))
    z-update:  z = soft_threshold(D x + u, λ/ρ)
    u-update:  u = u + D x - z

Parameter choice (important, empirically validated)
---------------------------------------------------
The soft-threshold level is λ/ρ.  A ρ that is too small makes λ/ρ huge,
z collapses to all-zeros and ADMM stalls at a *false* optimum that passes
the primal-residual test but violates the paper's KKT condition (12).
We default to ρ = 2λ (i.e. threshold = 0.5), which is on the scale of the
slope increments b in the paper's synthetic model and converges reliably.
Users can override with ``SolverConfig(rho=..., rho_mode='fixed')``.

Complexity
----------
The x-update linear system is fixed across iterations, so we invert it once
and reuse the dense matrix (O(n²) per iteration). For n ≈ 500 this is faster
in NumPy than a Python-loop banded solve; the matrix-free CG-ADMM alternative
in ``cg_admm.py`` provides the O(n) path for very long series.
"""
from __future__ import annotations

import numpy as np

from .base import SolverConfig, TrendSolver
from ..operators import second_difference_matrix


def _soft_threshold(v: np.ndarray, t: float) -> np.ndarray:
    return np.sign(v) * np.maximum(np.abs(v) - t, 0.0)


def _certified_nu(y: np.ndarray, D: np.ndarray, x: np.ndarray,
                  rho: float, u: np.ndarray) -> np.ndarray:
    """Return a ν valid for paper Eq. (12), preferring ADMM's dual ρu.

    ρu is exact only at an ADMM fixed point. Early in the iteration it may
    already satisfy |ν|≤λ and the sign rule while ``y-x ≠ Dᵀν``, which would
    be a false KKT certificate. Verify stationarity first; fall back to the
    dense (D Dᵀ) solve on the rare occasions it does not hold.
    """
    nu = rho * u
    residual = y - x
    stationarity = np.linalg.norm(residual - D.T @ nu)
    if stationarity <= 1e-5 * (1.0 + np.linalg.norm(residual)):
        return nu
    return np.linalg.solve(D @ D.T, D @ residual)


class ADMMSolver(TrendSolver):
    """Alternating Direction Method of Multipliers for ℓ1 trend filtering."""

    name = "admm"

    def __init__(self, config: SolverConfig | None = None, verbose: bool = False):
        super().__init__(config, verbose)
        self._cache: dict[tuple[int, float], object] = {}
        # KKT certificate ν = ρu from the scaled dual variable. Exposed so
        # callers (e.g. the stock screener) can reuse it instead of solving
        # the ill-conditioned (D Dᵀ) system a second time.
        self.last_nu: np.ndarray | None = None
        self.last_rho: float = 0.0

    def _make_x_update(self, y: np.ndarray, D: np.ndarray, rho: float):
        """Build a reusable solver for (I + ρ DᵀD) x = rhs.

        Override this hook for a banded or CG-based linear solver to obtain
        O(n) per iteration (see README 'Extending' section).
        """
        n = len(y)
        A = np.eye(n) + rho * (D.T @ D)
        # Precompute inverse once: A is fixed across all ADMM iterations for a
        # given (n, rho). Each x-update then costs a single BLAS mat-vec,
        # which is much faster than repeated triangular solves for n <= ~2000.
        Ainv = np.linalg.inv(A)
        return lambda rhs: Ainv @ rhs

    def solve(self, y: np.ndarray, lam: float) -> np.ndarray:
        y = self._validate(y, lam)
        n = len(y)
        if lam == 0.0:
            self.last_iterations = 0
            self.last_residual = 0.0
            self.last_nu = np.zeros(max(n - 2, 0), dtype=float)
            self.last_rho = 0.0
            return y.copy()

        D = second_difference_matrix(n)
        rho = 2.0 * lam if self.config.rho_mode == "auto" else self.config.rho
        self.last_rho = rho
        solve_x = self._make_x_update(y, D, rho)

        x = y.copy()
        z = D @ x
        u = np.zeros(n - 2)
        threshold = lam / rho

        for it in range(1, self.config.max_iter + 1):
            x = solve_x(y + rho * (D.T @ (z - u)))
            d = D @ x
            z_new = _soft_threshold(d + u, threshold)
            r = d - z_new            # primal residual
            s = rho * (D.T @ (z_new - z))  # dual residual
            u = u + r
            z = z_new

            if it % self.config.check_every == 0:
                r_norm = float(np.linalg.norm(r))
                s_norm = float(np.linalg.norm(s))
                residual_ok = (
                    r_norm <= self.config.tol * (1.0 + float(np.linalg.norm(d)))
                    and s_norm <= self.config.tol * (1.0 + float(np.linalg.norm(rho * D.T @ u)))
                )
                # The dual residual s shrinks extremely slowly when λ is very
                # large; the paper's KKT condition (12) is the authoritative
                # optimality certificate, so also stop when it is satisfied
                # relative to λ. This avoids burning 20k iterations on a
                # numerically optimal solution.
                kkt_ok = False
                if not residual_ok:
                    # ρu is the paper's ν only once y - x = Dᵀ(ρu). Early
                    # iterations can pass |ν|<=λ while this stationarity
                    # equation still fails badly — never stop on that false
                    # certificate.
                    nu = rho * u
                    stationarity_ok = (
                        float(np.linalg.norm(y - x - D.T @ nu))
                        <= 1e-5 * (1.0 + float(np.linalg.norm(y - x)))
                    )
                    if stationarity_ok:
                        bound_viol = float(np.max(np.maximum(np.abs(nu) - lam, 0.0)))
                        dx = D @ x
                        dx_thresh = max(1e-9, 1e-7 * (float(np.max(x)) - float(np.min(x))))
                        sign_viol = float(np.max(np.abs(
                            np.where(np.abs(dx) > dx_thresh, nu * np.sign(dx) - lam, 0.0))))
                        kkt_ok = max(bound_viol, sign_viol) <= 0.01
                if residual_ok or kkt_ok:
                    self.last_iterations = it
                    self.last_residual = r_norm
                    self.last_nu = _certified_nu(y, D, x, rho, u)
                    if self.verbose:
                        print(f"[admm] converged at iter {it}, r={r_norm:.3e}, s={s_norm:.3e}, kkt={kkt_ok}")
                    return x

        self.last_iterations = self.config.max_iter
        self.last_residual = float(np.linalg.norm(r))
        self.last_nu = _certified_nu(y, D, x, rho, u)
        if self.verbose:
            print(f"[admm] reached max_iter={self.config.max_iter}, r={self.last_residual:.3e}")
        return x


def _cho_solve(L: np.ndarray, rhs: np.ndarray) -> np.ndarray:
    """Solve A x = rhs given lower Cholesky factor L of A."""
    y = np.linalg.solve(L, rhs)
    return np.linalg.solve(L.T, y)


def create_admm_solver(config: SolverConfig | None = None, verbose: bool = False) -> ADMMSolver:
    return ADMMSolver(config, verbose)
