"""Tests for solvers: correctness against KKT conditions and paper properties."""
import unittest
import numpy as np

from l1tf.operators import second_difference_matrix, best_affine_fit, hp_filter
from l1tf.data.synthetic import generate_synthetic
from l1tf.solvers import create_solver, list_solvers
from l1tf.solvers.base import SolverConfig


class SolverTests(unittest.TestCase):
    def setUp(self):
        self.n = 150
        self.x_true, self.y, self.true_kinks = generate_synthetic(n=self.n, seed=11)
        self.D = second_difference_matrix(self.n)

    def assert_kkt(self, x, y, lam, tol=1e-2):
        """Check paper's optimality condition (12): y-x = D^T nu, nu in [-lam,lam]."""
        nu = np.linalg.solve(self.D @ self.D.T, self.D @ (y - x))
        dx = self.D @ x
        self.assertLessEqual(float(np.max(np.maximum(np.abs(nu) - lam, 0))), tol)
        # Treat Dx as nonzero only relative to the trend amplitude, otherwise
        # numerical noise in an affine fit is misread as an active kink.
        dx_thresh = max(1e-9, 1e-7 * (float(np.max(x)) - float(np.min(x))))
        sign_bad = np.abs(np.where(np.abs(dx) > dx_thresh, nu * np.sign(dx) - lam, 0.0))
        self.assertLessEqual(float(np.max(sign_bad)), tol)

    def test_kkt_relative_scaling(self):
        """KKT relative violation must be scale-invariant: same absolute
        slip at λ=35000 vs λ=0.1 yields vastly different relative values."""
        from l1tf.metrics import kkt_residual
        x = create_solver("admm").solve(self.y, 5000.0)
        r = kkt_residual(self.y, x, 5000.0)
        self.assertIn("absolute_violation", r)
        self.assertAlmostEqual(
            r["max_violation"], r["absolute_violation"] / 5000.0, places=10
        )
        self.assertLess(r["max_violation"], 1e-3)

    def test_registry(self):
        self.assertIn("admm", list_solvers())

    def test_admm_kkt(self):
        for lam in [lambda_k for lambda_k in [5000.0, 1000.0, 100.0]]:
            solver = create_solver("admm")
            x = solver.solve(self.y, lam)
            self.assert_kkt(x, self.y, lam, tol=5e-2)

    def test_admm_dual_variable_is_kkt_nu(self):
        """ADMM exposes ν = ρu, so callers avoid a second dense (D Dᵀ) solve."""
        from l1tf.metrics import kkt_residual
        lam = 1000.0
        solver = create_solver("admm")
        x = solver.solve(self.y, lam)
        self.assertIsNotNone(solver.last_nu)
        # Solver's own certificate must satisfy y - x = Dᵀν.
        stationarity = np.max(np.abs((self.y - x) - self.D.T @ solver.last_nu))
        self.assertLess(float(stationarity), 1e-2)
        via_dual = kkt_residual(self.y, x, lam, nu=solver.last_nu)
        via_dense = kkt_residual(self.y, x, lam)
        self.assertAlmostEqual(
            via_dual["max_violation"], via_dense["max_violation"], places=3
        )

    def test_admm_piecewise_linear(self):
        # l1 trend must be piecewise linear: many exact zeros in Dx.
        x = create_solver("admm").solve(self.y, 5000.0)
        dx = self.D @ x
        self.assertGreater(int(np.sum(np.abs(dx) < 1e-4)), self.n * 0.5)

    def test_admm_better_than_hp_near_kinks(self):
        """On synthetic piecewise-linear data, l1 trend tracks true trend better."""
        lam = 3000.0
        x_l1 = create_solver("admm").solve(self.y, lam)
        x_hp = hp_filter(self.y, lam)
        err_l1 = np.linalg.norm(x_l1 - self.x_true)
        err_hp = np.linalg.norm(x_hp - self.x_true)
        self.assertLess(err_l1, err_hp)

    def test_affine_equivariance(self):
        # property: filtering y - a - b*t equals filtering y minus a - b*t
        lam = 500.0
        a, b = 3.0, -0.7
        t = np.arange(1, self.n + 1)
        x_base = create_solver("admm").solve(self.y, lam)
        x_shift = create_solver("admm").solve(self.y - a - b * t, lam)
        np.testing.assert_allclose(x_shift, x_base - a - b * t, atol=2e-2)

    def test_max_fit_error_bound_l1(self):
        # paper Eq. 6: ||y - x_lt||_inf <= 4*lam
        lam = 200.0
        x = create_solver("admm").solve(self.y, lam)
        self.assertLessEqual(float(np.max(np.abs(self.y - x))), 4 * lam + 1e-2)

    def test_config_validation(self):
        with self.assertRaises(ValueError):
            SolverConfig(rho=0.0)
        with self.assertRaises(ValueError):
            SolverConfig(max_iter=0)


if __name__ == "__main__":
    unittest.main()
