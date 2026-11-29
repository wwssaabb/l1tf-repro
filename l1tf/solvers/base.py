"""Abstract solver interface and shared configuration.

All solvers solve: minimize  (1/2)||y-x||_2^2 + λ||D x||_1  (paper Eq. 5).
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class SolverConfig:
    """Tunable solver parameters. Kept immutable so results stay reproducible."""

    rho: float = 1.0            # ADMM penalty parameter (auto-scaled when rho_mode='auto')
    rho_mode: str = "auto"      # 'auto' -> rho = 2*lam (see solver notes); 'fixed' -> use rho
    max_iter: int = 20000
    tol: float = 1e-6           # relative residual tolerance for early stopping
    check_every: int = 50

    def __post_init__(self):
        if self.rho <= 0:
            raise ValueError("rho must be > 0")
        if self.rho_mode not in ("auto", "fixed"):
            raise ValueError("rho_mode must be 'auto' or 'fixed'")
        if self.max_iter <= 0:
            raise ValueError("max_iter must be > 0")
        if self.tol <= 0:
            raise ValueError("tol must be > 0")
        if self.check_every <= 0:
            raise ValueError("check_every must be > 0")


class TrendSolver(ABC):
    """Base class for ℓ1 trend filtering solvers.

    Subclass contract
    -----------------
    implement ``solve(y, lam)`` returning the trend estimate x (np.ndarray, shape (n,)).
    """

    name = "base"

    def __init__(self, config: SolverConfig | None = None, verbose: bool = False):
        self.config = config or SolverConfig()
        self.verbose = verbose
        self.last_iterations = 0
        self.last_residual = float("nan")

    @abstractmethod
    def solve(self, y: np.ndarray, lam: float) -> np.ndarray:
        """Compute the ℓ1 trend estimate for observations y and penalty λ."""

    def _validate(self, y: np.ndarray, lam: float) -> np.ndarray:
        y = np.asarray(y, dtype=float)
        if y.ndim != 1 or len(y) < 3:
            raise ValueError("y must be a 1-D array with length >= 3")
        if lam < 0:
            raise ValueError("lam must be >= 0")
        if not np.all(np.isfinite(y)):
            raise ValueError("y must contain only finite values")
        return y
