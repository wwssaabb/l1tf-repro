"""Command-line entry point.

    python -m l1tf.cli run     --config configs/synthetic.json
    python -m l1tf.cli verify  --n 200 --seed 7
    python -m l1tf.cli screen  --config configs/screen.json   # 股票趋势筛选
    python -m l1tf.cli demo    # built-in quick demo
"""
from __future__ import annotations

import argparse
import json
import os
import sys

# Batch screening runs many independent ADMM solves in threads. BLAS defaults
# to a thread pool per process; with 8 workers that oversubscribes the CPU and
# makes each small 500-point solve 40x slower. Single-thread BLAS is faster
# here and keeps the full-A scan predictable.
for _var in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS",
             "NUMEXPR_NUM_THREADS"):
    os.environ.setdefault(_var, "1")

from .experiments import run_experiment, run_property_checks
from .data import list_datasets
from .solvers import list_solvers


def _load_config(path: str) -> dict:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="l1tf", description="Reproducible ℓ1 trend filtering verification"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    run = sub.add_parser("run", help="Run a configured experiment")
    run.add_argument("--config", required=True, help="path to JSON config file")
    run.add_argument("--output", default=None, help="override output_dir from config")

    verify = sub.add_parser("verify", help="Check the paper's analytical properties")
    verify.add_argument("--n", type=int, default=120)
    verify.add_argument("--seed", type=int, default=2)
    verify.add_argument("--lam", type=float, default=200.0)
    verify.add_argument("--output", default=None)

    demo = sub.add_parser("demo", help="Run a small built-in synthetic demo")
    demo.add_argument("--output", default="outputs/demo")
    demo.add_argument("--seed", type=int, default=0)

    screen = sub.add_parser("screen", help="Screen A-share stocks for upward trends")
    screen.add_argument("--config", default="configs/screen.json",
                        help="JSON config with codes/days/output (default: configs/screen.json)")
    screen.add_argument("--codes", default=None,
                        help="comma-separated stock codes, overrides config")
    screen.add_argument("--days", type=int, default=None, help="trading days to use")
    screen.add_argument("--all", action="store_true",
                        help="scan the entire A-share universe (~5500 stocks)")
    screen.add_argument("--workers", type=int, default=8,
                        help="parallel fetch threads (default 8; higher = faster but may be rate-limited)")

    sub.add_parser("list", help="List registered solvers and datasets")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if args.command == "list":
        print("solvers:", ", ".join(list_solvers()))
        print("datasets:", ", ".join(list_datasets()))
        return 0

    if args.command == "verify":
        results = run_property_checks(n=args.n, seed=args.seed, lam=args.lam)
        passed = all(v["passed"] for v in results.values())
        if args.output:
            import os
            os.makedirs(args.output, exist_ok=True)
            with open(f"{args.output}/properties.json", "w", encoding="utf-8") as f:
                json.dump(results, f, indent=2, ensure_ascii=False)
        for name, v in results.items():
            print(f"[{'PASS' if v['passed'] else 'FAIL'}] {name}")
        return 0 if passed else 1

    if args.command == "run":
        cfg = _load_config(args.config)
        output = args.output or cfg.get("output_dir", "outputs")
        report = run_experiment(
            dataset=cfg["dataset"],
            lambdas=cfg["lambdas"],
            solver=cfg.get("solver", "admm"),
            solver_config=cfg.get("solver_config"),
            output_dir=output,
            compare_hp=cfg.get("compare_hp", True),
            save_series=cfg.get("save_series", False),
        )
        print(f"Report written to {output}/report.json")
        for e in report["experiments"]:
            l1 = e["l1"]
            print(f"  λ={e['lambda']:<10g} kinks={l1['kink_count']:<4} "
                  f"fit_l2={l1['fit_l2']:.4f} "
                  f"trend_rmse={l1['trend_rmse']:.4f} "
                  f"KKT={l1['kkt_max_violation']:.2e}")
        return 0

    if args.command == "screen":
        from .trend_screen import screen_stocks
        cfg = _load_config(args.config)
        codes = args.codes.split(",") if args.codes else cfg.get("codes", [])
        days = args.days if args.days is not None else cfg.get("days", 500)
        output = cfg.get("output", "outputs/screen/report.json")
        if args.all:
            output = output.replace("report.json", "report-all.json")
        report = screen_stocks(
            codes, days=days, output_path=output,
            all_a=args.all, workers=args.workers,
        )
        print(f"趋势筛选报告: {output}  (数据源: {report['data_sources']})")
        print(f"扫描范围: {report.get('universe_size', len(report['results']))} 只 · "
              f"历史 {report.get('history_days', '?')} 日")
        print(f"数据截至: {report['results'][0]['as_of'] if report['results'] else '无'}")
        print(f"趋势向上: {report['upward_count']}/{len(report['results'])}"
              f"（失败 {len(report['failures'])}）")
        for r in report["results"][:15]:
            flag = "向上" if r["upward"] else "非向上"
            print(f"  {r['code']} {r['name']:<8} {flag} 评分={r['score']:.1f} "
                  f"末段斜率={r['final_slope_pct']:+.3f}%/日 持续={r['persistence']:.2f}")
        return 0

    if args.command == "demo":
        report = run_experiment(
            dataset={"type": "synthetic", "n": 300, "seed": args.seed,
                     "p": 0.99, "sigma": 20.0, "b": 0.5},
            lambdas=[35000.0, 5000.0, 500.0, 50.0],
            output_dir=args.output,
            save_series=True,
        )
        print(f"Demo report written to {args.output}/report.json")
        for e in report["experiments"]:
            l1 = e["l1"]
            print(f"  λ={e['lambda']:<10g} kinks={l1['kink_count']:<4} "
                  f"trend_rmse={l1['trend_rmse']:.4f} "
                  f"kink P/R={l1.get('kink_precision', 0):.2f}/{l1.get('kink_recall', 0):.2f}")
        return 0

    return 2


if __name__ == "__main__":
    sys.exit(main())
