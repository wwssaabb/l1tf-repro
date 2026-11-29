"""Tests for linear operators and paper-stated properties (Eq. 2, 3, 4, 6, 7)."""
import unittest
import numpy as np

from l1tf.operators import (
    second_difference_matrix,
    second_difference,
    hp_filter,
    best_affine_fit,
    lambda_max,
    max_fit_error_bound,
)
from l1tf.data.synthetic import generate_synthetic


class TestOperators(unittest.TestCase):
    def setUp(self):
        self.n = 80
        self.rng = np.random.default_rng(7)
        self.y = self.rng.normal(size=self.n) * 5 + np.arange(self.n) * 0.3
        self.D = second_difference_matrix(self.n)

    def test_D_shape_and_row(self):
        self.assertEqual(self.D.shape, (self.n - 2, self.n))
        np.testing.assert_allclose(self.D[0], [1, -2, 1] + [0] * (self.n - 3))

    def test_second_difference_matches_matrix(self):
        np.testing.assert_allclose(second_difference(self.y), self.D @ self.y)

    def test_hp_filter_matches_closed_form(self):
        lam = 12.0
        x_hp = hp_filter(self.y, lam)
        expected = np.linalg.solve(np.eye(self.n) + 2 * lam * self.D.T @ self.D, self.y)
        np.testing.assert_allclose(x_hp, expected, atol=1e-10)

    def test_hp_lambda_zero_is_identity(self):
        np.testing.assert_allclose(hp_filter(self.y, 0.0), self.y, atol=1e-10)

    def test_hp_lambda_large_is_affine(self):
        x = hp_filter(self.y, 1e8)
        np.testing.assert_allclose(second_difference(x), 0, atol=1e-5)

    def test_hp_fit_error_bound_eq4(self):
        # ||y-x_hp||_2/||y||_2 <= 32*lam/(1+32*lam)
        for lam in [0.001, 0.1, 10.0]:
            x = hp_filter(self.y, lam)
            ratio = np.linalg.norm(self.y - x) / np.linalg.norm(self.y)
            self.assertLessEqual(ratio, 32 * lam / (1 + 32 * lam) + 1e-8)

    def test_best_affine_fit(self):
        a, b = best_affine_fit(self.y)
        t = np.arange(1, self.n + 1)
        residual = self.y - (a + b * t)
        self.assertAlmostEqual(float(np.sum(residual)), 0.0, places=6)
        self.assertAlmostEqual(float(np.sum(t * residual)), 0.0, places=4)

    def test_lambda_max_finite_convergence_property(self):
        # For lam >= lambda_max the l1 trend equals best affine fit (Eq. 7).
        from l1tf.solvers import create_solver
        x, y, _ = generate_synthetic(n=120, seed=3)
        lm = lambda_max(y)
        self.assertGreater(lm, 0)
        solver = create_solver("admm")
        x_fit = solver.solve(y, lm * 1.2)
        a, b = best_affine_fit(y)
        # ADMM stops on the KKT certificate; at λ>λ_max the solution is
        # affine up to solver tolerance (relative error ~1e-2).
        np.testing.assert_allclose(x_fit, a + b * np.arange(1, len(y) + 1), atol=1e-2)

    def test_max_fit_error_bound(self):
        self.assertAlmostEqual(max_fit_error_bound(5.0), 20.0)


if __name__ == "__main__":
    unittest.main()
