"""Dataset abstraction: every data source yields a Batch."""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass

import numpy as np


@dataclass
class Batch:
    """A time series batch.

    y        : observed series (required)
    x_true   : ground-truth trend (optional, synthetic data only)
    kinks    : 1-based indices of true slope changes (optional)
    name     : human-readable dataset name
    t        : optional time axis / index
    """

    y: np.ndarray
    x_true: np.ndarray | None = None
    kinks: list[int] | None = None
    name: str = "dataset"
    t: np.ndarray | None = None

    def __post_init__(self):
        self.y = np.asarray(self.y, dtype=float)
        if self.y.ndim != 1 or len(self.y) < 3:
            raise ValueError("y must be 1-D with length >= 3")
        if self.x_true is not None:
            self.x_true = np.asarray(self.x_true, dtype=float)
            if self.x_true.shape != self.y.shape:
                raise ValueError("x_true must have same shape as y")
        if self.t is None:
            self.t = np.arange(1, len(self.y) + 1, dtype=float)
        else:
            self.t = np.asarray(self.t, dtype=float)
            if self.t.shape != self.y.shape:
                raise ValueError("t must have same shape as y")

    @property
    def n(self) -> int:
        return len(self.y)


class Dataset(ABC):
    """Base class for data sources. ``load()`` returns a Batch."""

    name = "base"

    @abstractmethod
    def load(self) -> Batch:
        ...
