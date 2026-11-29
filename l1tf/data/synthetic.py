"""Synthetic piecewise-linear trend generator (paper Section 4, Eq. 11).

    y_t = x_t + z_t,  x_{t+1} = x_t + v_t,  x_1 = 0

z_t ~ IID N(0, σ²). Slope v evolves as a Markov process: with probability p
it stays unchanged; with probability 1-p it is redrawn from U[-b, b].
Hence the mean time between slope changes is 1/(1-p) and the standard
deviation of the change in x between slope changes is
    sqrt((1+p)/3) * b/(1-p).

Paper's illustrative example: n=1000, p=0.99, σ=20, b=0.5.
"""
from __future__ import annotations

import numpy as np

from .base import Batch, Dataset


def generate_synthetic(n: int = 1000, p: float = 0.99, sigma: float = 20.0,
                       b: float = 0.5, seed: int | None = 0,
                       x0: float = 0.0) -> tuple[np.ndarray, np.ndarray, list[int]]:
    """Generate (x_true, y, kink_times).

    ``kink_times`` contains 1-based time indices where a slope change occurs.
    """
    if n < 3:
        raise ValueError("n must be >= 3")
    if not (0.0 <= p < 1.0):
        raise ValueError("p must be in [0, 1)")
    if sigma < 0 or b < 0:
        raise ValueError("sigma and b must be >= 0")

    rng = np.random.default_rng(seed)
    x = np.empty(n, dtype=float)
    x[0] = x0
    v = float(rng.uniform(-b, b))
    kinks: list[int] = []
    for t in range(1, n):
        if rng.random() >= p:          # slope change (prob 1-p)
            v = float(rng.uniform(-b, b))
            # Dx row i is nonzero at 1-based index i+2, and Dx[t-1] is the
            # first non-zero second difference when the slope changes at step
            # t; hence the kink is at 1-based index t (matches detect_kinks).
            kinks.append(t)
        x[t] = x[t - 1] + v
    z = rng.normal(0.0, sigma, n)
    return x, x + z, kinks


class SyntheticDataset(Dataset):
    """Config-driven wrapper around :func:`generate_synthetic`."""

    name = "synthetic"

    def __init__(self, n: int = 1000, p: float = 0.99, sigma: float = 20.0,
                 b: float = 0.5, seed: int | None = 0):
        self.n, self.p, self.sigma, self.b, self.seed = n, p, sigma, b, seed

    def load(self) -> Batch:
        x, y, kinks = generate_synthetic(
            n=self.n, p=self.p, sigma=self.sigma, b=self.b, seed=self.seed
        )
        return Batch(y=y, x_true=x, kinks=kinks, name="synthetic")
