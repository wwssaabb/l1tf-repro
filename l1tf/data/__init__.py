"""Pluggable dataset registry."""
from __future__ import annotations

import os

from .base import Batch, Dataset
from .synthetic import SyntheticDataset
from .csv_source import CsvDataset

_REGISTRY: dict[str, type[Dataset]] = {}


def register_dataset(name: str, cls: type[Dataset]) -> None:
    _REGISTRY[name.lower()] = cls


def list_datasets() -> list[str]:
    return sorted(_REGISTRY)


def create_dataset(spec: dict) -> Dataset:
    """Build a dataset from a config dict, e.g. ``{'type': 'synthetic', 'n': 1000}``."""
    spec = dict(spec)
    name = str(spec.pop("type", "synthetic")).lower()
    spec.pop("name", None)
    if name not in _REGISTRY:
        raise ValueError(f"Unknown dataset '{name}'. Available: {list_datasets()}")
    cls = _REGISTRY[name]
    if name == "csv" and "path" in spec:
        spec["path"] = os.path.expanduser(str(spec["path"]))
    return cls(**spec)


register_dataset("synthetic", SyntheticDataset)
register_dataset("csv", CsvDataset)

__all__ = ["Batch", "Dataset", "SyntheticDataset", "CsvDataset",
           "create_dataset", "list_datasets", "register_dataset"]
