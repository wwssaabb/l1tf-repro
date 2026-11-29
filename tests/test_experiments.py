"""Tests for metrics, data sources and experiment runner."""
import os
import json
import tempfile
import unittest
import numpy as np

from l1tf.operators import second_difference_matrix
from l1tf.data import create_dataset, list_datasets
from l1tf.data.synthetic import generate_synthetic
from l1tf.data.csv_source import CsvDataset
from l1tf.metrics import compute_metrics, detect_kinks, kink_precision_recall
from l1tf.experiments import run_experiment, run_property_checks


class TestDataAndMetrics(unittest.TestCase):
    def test_generated_kinks_match_detector_on_truth(self):
        """The generator's recorded kink indices must align with detect_kinks
        applied to the (noise-free) ground-truth trend."""
        from l1tf.metrics import detect_kinks
        for seed in (0, 3, 11):
            x, _, kinks = generate_synthetic(n=200, seed=seed)
            self.assertEqual(kinks, detect_kinks(x, relative=False), f"seed={seed}")

    def test_generate_synthetic_reproducible(self):
        x1, y1, k1 = generate_synthetic(n=200, seed=42)
        x2, y2, k2 = generate_synthetic(n=200, seed=42)
        np.testing.assert_array_equal(x1, x2)
        np.testing.assert_array_equal(y1, y2)
        self.assertEqual(k1, k2)

    def test_registry(self):
        self.assertIn("synthetic", list_datasets())

    def test_csv_dataset(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "s.csv")
            with open(path, "w", encoding="utf-8") as f:
                f.write("t,y,x_true\n1,1.0,1.1\n2,2.0,2.0\n3,3.1,3.0\n4,4.0,4.1\n5,5.0,5.0\n")
            ds = CsvDataset(path)
            b = ds.load()
            self.assertEqual(b.n, 5)
            np.testing.assert_allclose(b.y, [1.0, 2.0, 3.1, 4.0, 5.0])

    def test_detect_kinks(self):
        x = np.array([0.0, 1.0, 2.0, 3.1, 4.2, 5.3, 6.3])
        kinks = detect_kinks(x, tol=1e-6)
        self.assertIn(3, kinks)  # time index 3 (1-based) is a kink

    def test_kink_precision_recall(self):
        p, r = kink_precision_recall([10, 50, 90], [10, 51], tolerance=2)
        # Two of three predicted kinks match actual ones (10->10, 50->51);
        # 90 is a false positive. Both actual kinks are recalled.
        self.assertAlmostEqual(p, 2 / 3)
        self.assertAlmostEqual(r, 1.0)

    def test_compute_metrics(self):
        x_true, y, _ = generate_synthetic(n=100, seed=1)
        m = compute_metrics(y, x_true, x_true, lam=100.0)
        self.assertAlmostEqual(m["trend_rmse"], 0.0, places=8)
        self.assertIn("kink_count", m)


class TestExperimentRunner(unittest.TestCase):
    def test_run_experiment_produces_report(self):
        with tempfile.TemporaryDirectory() as d:
            report = run_experiment(
                dataset={"type": "synthetic", "n": 120, "seed": 5, "sigma": 8.0},
                lambdas=[3000.0, 300.0],
                solver="admm",
                output_dir=d,
            )
            self.assertEqual(report["dataset"]["n"], 120)
            self.assertEqual(len(report["experiments"]), 2)
            self.assertTrue(os.path.exists(os.path.join(d, "report.json")))
            with open(os.path.join(d, "report.json"), encoding="utf-8") as f:
                saved = json.load(f)
            self.assertEqual(saved["dataset"]["n"], 120)

    def test_run_experiment_with_csv(self):
        with tempfile.TemporaryDirectory() as d:
            csv_path = os.path.join(d, "data.csv")
            x, y, _ = generate_synthetic(n=60, seed=9)
            with open(csv_path, "w", encoding="utf-8") as f:
                f.write("y,x_true\n" + "\n".join(f"{a},{b}" for a, b in zip(y, x)))
            report = run_experiment(
                dataset={"type": "csv", "path": csv_path},
                lambdas=[100.0],
                solver="admm",
                output_dir=d,
            )
            self.assertEqual(report["dataset"]["n"], 60)

    def test_property_checks(self):
        result = run_property_checks(n=120, seed=2)
        self.assertIn("hp_fit_error_bound", result)
        self.assertIn("l1_max_fit_error_bound", result)
        self.assertIn("finite_convergence_to_affine", result)
        self.assertIn("affine_equivariance", result)
        self.assertTrue(all(v["passed"] for v in result.values()), result)


if __name__ == "__main__":
    unittest.main()
