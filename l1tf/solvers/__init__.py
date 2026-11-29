"""Pluggable solver registry.

Add a new solver by subclassing ``TrendSolver`` and registering it here;
experiment configs can then select it by name without code changes.
"""
from __future__ import annotations

from .base import SolverConfig, TrendSolver
from .admm import ADMMSolver
from .cg_admm import CgAdmmSolver

_REGISTRY: dict[str, type[TrendSolver]] = {}


def register_solver(name: str, cls: type[TrendSolver]) -> None:
    """Register a solver class under ``name`` (case-insensitive)."""
    _REGISTRY[name.lower()] = cls


def list_solvers() -> list[str]:
    return sorted(_REGISTRY)


def create_solver(name: str = "admm", config: SolverConfig | None = None,
                  verbose: bool = False) -> TrendSolver:
    """Factory: build a solver by registered name."""
    key = name.lower()
    if key not in _REGISTRY:
        raise ValueError(f"Unknown solver '{name}'. Available: {list_solvers()}")
    return _REGISTRY[key](config=config, verbose=verbose)


register_solver("admm", ADMMSolver)
register_solver("cg_admm", CgAdmmSolver)

__all__ = [
    "SolverConfig", "TrendSolver", "ADMMSolver", "CgAdmmSolver",
    "register_solver", "list_solvers", "create_solver",
]
