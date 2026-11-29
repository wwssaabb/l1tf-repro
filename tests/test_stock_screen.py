"""Tests for stock data helpers and trend screening (no network required)."""
import unittest
import numpy as np

from l1tf.stock_data import normalize_code
from l1tf.trend_screen import _auto_lambda, score_stock
from l1tf.stock_data import StockSeries
from l1tf.solvers import create_solver


class TestStockHelpers(unittest.TestCase):
    def test_normalize_code(self):
        self.assertEqual(normalize_code("600519"), ("600519", "sh"))
        self.assertEqual(normalize_code("sh600519"), ("600519", "sh"))
        self.assertEqual(normalize_code("000001"), ("000001", "sz"))
        self.assertEqual(normalize_code("sz000001"), ("000001", "sz"))
        with self.assertRaises(ValueError):
            normalize_code("abc")

    def test_auto_lambda_from_data_scale(self):
        t = np.arange(300)
        trend = 0.001 * t
        y = trend + np.random.default_rng(0).normal(0, 0.01, 300)
        lam = _auto_lambda(y)
        self.assertGreater(lam, 0)
        self.assertLess(lam, 1.0)  # log-price scale, not λ_max (~100s)


class TestScoring(unittest.TestCase):
    def _synthetic_stock(self, slope=0.001, n=200, seed=1):
        t = np.arange(n)
        rng = np.random.default_rng(seed)
        close = np.exp(4.5 + slope * t + rng.normal(0, 0.01, n))
        return StockSeries(
            code="000000", name="测试", source="test", as_of="2026-01-01",
            dates=[f"d{i}" for i in range(n)], close=close.tolist(),
        )

    def test_upward_stock_scores_higher(self):
        up = score_stock(self._synthetic_stock(slope=0.002, seed=3))
        down = score_stock(self._synthetic_stock(slope=-0.002, seed=3))
        self.assertTrue(up.upward)
        self.assertFalse(down.upward)
        self.assertGreater(up.score, down.score)
        self.assertGreater(up.final_slope_pct, 0)
        self.assertLess(down.final_slope_pct, 0)

    def test_score_fields_present(self):
        s = score_stock(self._synthetic_stock())
        self.assertGreaterEqual(s.score, 0)
        self.assertLessEqual(s.score, 100)
        self.assertEqual(len(s.trend_series), s.n)
        self.assertIn("r2", s.__dict__)


if __name__ == "__main__":
    unittest.main()
