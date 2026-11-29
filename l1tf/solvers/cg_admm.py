"""ADMM variant with a matrix-free conjugate-gradient x-update.

For large n, the dense inverse (I + ρ DᵀD)⁻¹ costs O(n³) to build and O(n²)
memory. This solver uses CG for the x-update; each matrix-vector product
(I + ρ DᵀD)v = v + ρ Dᵀ(Dv) costs O(n) via the second-difference operator.

This is the practical realisation of the paper's claim that ℓ1 trend
filtering can be carried out in linear time per iteration (§3, §6).
"""
from __future__ import annotations

import numpy as np

from .base import SolverConfig, TrendSolver
from .admm import _soft_threshold
from ..operators import second_difference_matrix


def _cg_solve(A, rhs: np.ndarray, x0: np.ndarray, max_iter: int = 60,
              tol: float = 1e-10) -> np.ndarray:
    """Conjugate gradient for SPD system A x = rhs, warm-started at x0."""
    x = x0.copy()
    r = rhs - A(x)
    p = r.copy()
    rs = float(r @ r)
    bnorm = max(float(np.linalg.norm(rhs)), 1.0)
    for _ in range(max_iter):
        Ap = A(p)
        denom = float(p @ Ap)
        if denom <= 0:
            break
        alpha = rs / denom
        x += alpha * p
        r -= alpha * Ap
        rn = float(r @ r)
        if np.sqrt(rn) <= tol * bnorm:
            break
        p = r + (rn / rs) * p
        rs = rn
    return x


class CgAdmmSolver(TrendSolver):
    """ADMM with CG x-update — suitable for n in the thousands."""

    name = "cg_admm"

    def solve(self, y: np.ndarray, lam: float) -> np.ndarray:
        y = self._validate(y, lam)
        if lam == 0.0:
            self.last_iterations = 0
            self.last_residual = 0.0
            return y.copy()

        n = len(y)
        D = second_difference_matrix(n)
        rho = 2.0 * lam if self.config.rho_mode == "auto" else self.config.rho
        A = lambda v: v + rho * (D.T @ (D @ v))
        DTy = D @ y

        x = y.copy()
        z = D @ x
        u = np.zeros(n - 2)
        threshold = lam / rho
        # For large-data CG we use a looser relative stopping rule and cap
        # iterations; the runtime gain outweighs marginal accuracy loss.
        for it in range(1, self.config.max_iter + 1):
            x = _cg_solve(A, y + rho * (D.T @ (z - u)), x)
            d = D @ x
            z_new = _soft_threshold(d + u, threshold)
            r = d - z_new
            s = rho * (D.T @ (z_new - z))
            u = u + r
            z = z_new
            if it % self.config.check_every == 0:
                r_norm = float(np.linalg.norm(r))
                s_norm = float(np.linalg.norm(s))
                if (r_norm <= self.config.tol * 10 * (1 + float(np.linalg.norm(d)))
                        and s_norm <= self.config.tol * 10 * (1 + float(np.linalg.norm(rho * D.T @ u)))):
                    self.last_iterations = it
                    self.last_residual = r_norm
                    return x

        self.last_iterations = self.config.max_iter
        self.last_residual = float(np.linalg.norm(r))
        return x
