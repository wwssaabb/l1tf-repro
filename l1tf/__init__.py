"""l1tf: reproducible ℓ1 trend filtering (Kim et al., SIAM Review 2009)."""
import os as _os

# Must run before NumPy is imported: threaded BLAS oversubscribes the CPU when
# the full-A screener runs many small ADMM solves in parallel.
for _var in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS",
             "NUMEXPR_NUM_THREADS"):
    _os.environ.setdefault(_var, "1")

from .operators import second_difference_matrix, second_difference, hp_filter
from .solvers import create_solver, list_solvers
from .experiments import run_experiment, run_property_checks

__version__ = "0.1.0"
__all__ = [
    "second_difference_matrix",
    "second_difference",
    "hp_filter",
    "create_solver",
    "list_solvers",
    "run_experiment",
    "run_property_checks",
]
