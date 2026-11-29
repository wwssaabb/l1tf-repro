"""Linear algebra operators and closed-form properties from the paper.

Reference: Kim, Koh, Boyd & Gorinevsky, "ℓ1 Trend Filtering", SIAM Review 51(2), 2009.
Formula numbers in docstrings refer to equations in that paper.
"""
from __future__ import annotations

import numpy as np


def second_difference_matrix(n: int) -> np.ndarray:
    """Return D in R^{(n-2) x n}, the second-order difference matrix (Eq. 2).

    Row i (0-based) is [0,...,0, 1, -2, 1, 0,...,0] with the 1 at column i.
    """
    if n < 3:
        raise ValueError("n must be >= 3 for a second-order difference matrix")
    D = np.zeros((n - 2, n), dtype=float)
    idx = np.arange(n - 2)
    D[idx, idx] = 1.0
    D[idx, idx + 1] = -2.0
    D[idx, idx + 2] = 1.0
    return D


def second_difference(x: np.ndarray) -> np.ndarray:
    """Compute Dx without materialising D (O(n))."""
    x = np.asarray(x, dtype=float)
    if x.ndim != 1:
        raise ValueError("x must be a 1-D array")
    if len(x) < 3:
        raise ValueError("length must be >= 3")
    return x[:-2] - 2.0 * x[1:-1] + x[2:]


def hp_filter(y: np.ndarray, lam: float, D: np.ndarray | None = None) -> np.ndarray:
    """Hodrick–Prescott trend estimate (Eq. 3): x_hp = (I + 2λ D^T D)^{-1} y.

    Parameters
    ----------
    y : observed time series, shape (n,)
    lam : regularization parameter λ >= 0
    D : optional precomputed second-difference matrix (reuse for repeated calls)
    """
    y = np.asarray(y, dtype=float)
    if lam < 0:
        raise ValueError("lam must be >= 0")
    if lam == 0.0:
        return y.copy()
    if D is None:
        D = second_difference_matrix(len(y))
    return np.linalg.solve(np.eye(len(y)) + 2.0 * lam * (D.T @ D), y)


def best_affine_fit(y: np.ndarray) -> tuple[float, float]:
    """Best affine (least-squares straight-line) fit x = a + b*t, t = 1..n.

    Implements alpha_ba, beta_ba from the paper (Section 2, after Eq. 4).
    """
    y = np.asarray(y, dtype=float)
    n = len(y)
    t = np.arange(1, n + 1, dtype=float)
    st, st2, sy, sty = t.sum(), (t ** 2).sum(), y.sum(), (t * y).sum()
    denom = n * st2 - st ** 2
    a = (st2 * sy - st * sty) / denom
    b = (n * sty - st * sy) / denom
    return float(a), float(b)


def lambda_max(y: np.ndarray, D: np.ndarray | None = None) -> float:
    """λ_max from Eq. 7: ||(D D^T)^{-1} D y||_∞.

    For λ >= λ_max the ℓ1 trend equals the best affine fit (finite convergence).
    """
    y = np.asarray(y, dtype=float)
    if D is None:
        D = second_difference_matrix(len(y))
    nu = np.linalg.solve(D @ D.T, D @ y)
    return float(np.max(np.abs(nu)))


def max_fit_error_bound(lam: float) -> float:
    """Paper Eq. 6: ||y - x_lt||_∞ <= 4λ."""
    return 4.0 * lam
