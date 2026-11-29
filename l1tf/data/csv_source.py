"""CSV data source: drop in any time series by providing a `y` column."""
from __future__ import annotations

import numpy as np
import pandas as pd

from .base import Batch, Dataset


class CsvDataset(Dataset):
    """Load observations from CSV.

    Parameters
    ----------
    path : path to CSV file
    y_col : column name holding observations (default ``y``)
    x_col : optional column holding ground-truth trend
    t_col : optional column holding the time/index axis
    """

    name = "csv"

    def __init__(self, path: str, y_col: str = "y", x_col: str | None = "x_true",
                 t_col: str | None = None):
        self.path = path
        self.y_col = y_col
        self.x_col = x_col
        self.t_col = t_col

    def load(self) -> Batch:
        df = pd.read_csv(self.path)
        if self.y_col not in df.columns:
            raise ValueError(f"CSV must contain a '{self.y_col}' column; found {list(df.columns)}")
        y = df[self.y_col].to_numpy(dtype=float)
        x_true = None
        if self.x_col and self.x_col in df.columns:
            x_true = df[self.x_col].to_numpy(dtype=float)
        t = None
        if self.t_col and self.t_col in df.columns:
            t = df[self.t_col].to_numpy(dtype=float)
        return Batch(y=y, x_true=x_true, kinks=None, t=t,
                     name=self.path.rsplit("/", 1)[-1])
