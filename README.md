# ℓ1 Trend Filtering 可复现验证项目

基于 Kim, Koh, Boyd & Gorinevsky, **"ℓ1 Trend Filtering"**, *SIAM Review* 51(2), pp. 339–360, 2009（DOI: 10.1137/070690274）。

本项目把论文的核心方法、性质、合成实验与真实数据实验，整理成一个**模块化、可替换、可复现**的验证工程。核心求解器为**纯 NumPy 实现的 ADMM**；数据层依赖 pandas 读 CSV。可用标准库 `unittest` 或 `pytest` 运行测试。

**配套前端**：`frontend/` 是 React + TypeScript + Vite 的可视化面板，三种模式：A 股趋势向上筛选（真实行情）、单只股票 ℓ1 趋势分析、论文实验验证。运行见 `frontend/README.md`（`cd frontend && pnpm install && pnpm dev`）。

**股票数据**：`python -m l1tf.cli screen --all --workers 8` 扫描**全 A 股 5581 只**（腾讯 kline → 东财 kline 直连 qfq，7 req/s 全局限流 + 12h 缓存 + 10s 超时重试；交互模式保留 akshare 多源兜底，8 线程并发，首次约 15 分钟）。本次实测 5572 只成功（腾讯 5221 + 东财 351，覆盖北交所 920xxx），9 只因上市不足 30 个交易日失败。按 ℓ1 末段斜率等四维评分筛选趋势向上标的（365 只向上），输出 `outputs/screen/report-all.json`。前端可选时间段（近1月~近2年）本地重算，分页浏览全量结果。这是描述性排序，不是收益预测或投资建议。

生成前端可用的全量报告：

```bash
python -m l1tf.cli screen --all --workers 8 --days 500
python scripts/compact_report.py outputs/screen/report-all.json frontend/public/data/screen-report.json
cd frontend && pnpm build
```

`compact_report.py` 会丢弃可由 `close` 重算的 `trend_series`、移除与顶层全局日期表**完全相同**的逐股 `dates`，并将价格四舍五入到分。次新股/停牌股的独立日期表会保留，避免前端把 `close` 与错误的日期对齐；当前全 A 报告约 77 MB → 23 MB。缓存位于 `data/stock_cache/`，重复扫描会复用 12 小时内的行情，失败标的不会中断整体扫描。

---

## 1. 论文要点提炼（实现依据）

### 研究目标
从时间序列 `y_t = x_t + z_t` 中估计一条**缓慢变化的潜在趋势** `x_t`（等价于估计残差 `z_t`）。趋势要平滑、残差要小，两者权衡。

### 核心方法
- **H-P 滤波**（基线）：`min ½‖y−x‖₂² + λ‖Dx‖₂²`，闭式解 `x_hp = (I + 2λDᵀD)⁻¹y`（式 3）。
- **ℓ1 Trend Filtering**（论文方法）：`min ½‖y−x‖₂² + λ‖Dx‖₁`（式 5），其中 `D` 为二阶差分矩阵（式 2）。
- 关键差别：ℓ1 惩罚使 `Dx` **稀疏**，因此估计趋势是**分段线性**的，折点（kink）可解释为趋势斜率突变（事件）。论文证明了它与稀疏恢复 / Lasso 的等价性（式 9–10）。

### 论文给出的性质（本项目逐条验证）
| 性质 | 出处 | 验证方式 |
|---|---|---|
| H-P 相对拟合误差 `≤ 32λ/(1+32λ)` | 式 4 | `verify` |
| ℓ1 最大拟合误差 `‖y−x‖∞ ≤ 4λ` | 式 6 | `verify` + 单测 |
| λ ≥ λ_max 时有限收敛到最佳仿射拟合 | 式 7 | `verify` + 单测 |
| 与仿射变换可交换 | §3 | `verify` + 单测 |
| 正则化路径分段线性；估计趋势分段线性 | §3.1 | 单测（Dx 稀疏度） |
| 计算复杂度随 n 线性增长 | §3 / §6 | 报告中的 runtime |

### 实验设置（论文 §4）
- 合成数据：`y_t = x_t + z_t`，`x_{t+1}=x_t+v_t`，`x₁=0`；`z_t ~ N(0,σ²)`；斜率 `v` 按概率 `p` 保持、否则从 `U[−b,b]` 重抽。论文参数 `n=1000, p=0.99, σ=20, b=0.5`（平均 100 步一次斜率变化）。
- 用两个求解器：cvx（SDPT3/SeDuMi）与专门的原-对偶内点法；论文对比 ℓ1 trend 与**相同拟合误差下**的 H-P 估计。
- 真实数据：S&P 500 指数 1999-03-25 至 2007-03-09 共 2000 个交易日收盘价的对数序列。

### 数据集
- 合成（可复现，固定 random seed）；真实金融序列（CSV，可替换）。

### 评价指标
- 拟合误差 `‖y−x‖₂`、`‖y−x‖∞`、相对拟合误差；
- 趋势误差 `RMSE(x̂, x_true)`（仅合成数据有真值）；
- 折点数量、折点检测 precision/recall（容差匹配）；
- 目标函数值、KKT 最优性残差（论文式 12，报告为**相对值** `绝对残差/max(λ,1)`，<1e-3 即数值最优）。

### 主要结论
ℓ1 trend filtering 产生分段线性趋势，能定位斜率突变点；在分段线性真实趋势的合成数据上，其趋势估计误差**优于**同 λ 或同拟合误差的 H-P（尤其在折点附近）；在真实数据上两者各有适用情形，取决于是否相信底层趋势为分段线性。

---

## 2. 快速开始

环境要求：Python ≥ 3.10，安装依赖：

```bash
pip install -r requirements.txt
```

最小依赖只有 `numpy` 与 `pandas`（`pytest` 仅测试需要）。

### 2.1 验证论文性质
```bash
python -m l1tf.cli verify --n 200 --seed 7 --output outputs/verify
```
预期所有检查输出 `[PASS]`；结果保存到 `outputs/verify/properties.json`。

### 2.2 运行合成实验（论文参数）
```bash
# 小规模快速演示（n=300，几秒）
python -m l1tf.cli run --config configs/synthetic_small.json

# 论文完整规模（n=1000）
python -m l1tf.cli run --config configs/synthetic.json
```
输出 `outputs/synthetic_small/report.json`（及 `series.json`）。

### 2.3 运行真实数据风格实验
```bash
python -m l1tf.cli run --config configs/sp500.json
```

### 2.4 一键演示
```bash
python -m l1tf.cli demo --output outputs/demo
```

### 2.5 运行测试
```bash
python -m pytest tests/ -q
# 或（无需 pytest）
python -m unittest discover -s tests -v
```

---

## 3. 项目结构与职责

```
l1tf-repro/
├── l1tf/
│   ├── operators.py        # D 矩阵、二阶差分、H-P 闭式解、λ_max、误差界（式 2/3/4/6/7）
│   ├── metrics.py          # 拟合/趋势/折点指标 + KKT 最优性残差（式 12）
│   ├── solvers/
│   │   ├── base.py         # TrendSolver 抽象基类 + SolverConfig
│   │   ├── admm.py         # ADMM 求解器（ρ 自适应，KKT 停止判据）
│   │   └── __init__.py     # 求解器注册表（工厂）
│   ├── data/
│   │   ├── base.py         # Batch 数据载体 + Dataset 抽象基类
│   │   ├── synthetic.py    # 论文合成数据生成器（式 11）
│   │   ├── csv_source.py   # CSV 数据源
│   │   └── __init__.py     # 数据集注册表（工厂）
│   ├── experiments/
│   │   └── runner.py       # 实验编排 + 性质验证 + H-P 同拟合误差匹配
│   └── cli.py              # 命令行入口
├── configs/                # JSON 实验配置（改参数不用改代码）
├── data/                   # 数据集（可替换）
├── tests/                  # 32 个测试
└── outputs/                # 运行产物（report.json / series.json）
```

**设计原则**：配置驱动 + 注册表工厂。新增求解器/数据集只需实现抽象基类并注册，即可在 JSON 配置里按名字选用。

---

## 4. 如何扩展

### 4.1 替换数据集
把你的时间序列存成 CSV，至少含一列 `y`（可选 `x_true` 真值）：
```csv
y,x_true
1.02,1.0
1.98,2.0
...
```
然后新建配置：
```json
{"dataset": {"type": "csv", "path": "data/my.csv", "y_col": "y", "x_col": "x_true"},
 "lambdas": [100, 10, 1], "solver": "admm", "output_dir": "outputs/my"}
```
运行 `python -m l1tf.cli run --config configs/my.json`。

### 4.2 调整参数
- `λ`：见 `configs/*.json` 的 `lambdas`。λ 越大越平滑、折点越少；λ ≥ λ_max 时退化为直线。可用 `best_affine_fit`/`lambda_max` 辅助选参。
- ADMM：`solver_config` 可设 `{"rho": 7000, "rho_mode": "fixed", "max_iter": 5000, "tol": 1e-6}`。默认 `rho_mode="auto"` 取 `ρ=2λ`。

### 4.3 新增求解器
继承 `l1tf.solvers.base.TrendSolver`，实现 `solve(y, lam)`，在 `l1tf/solvers/__init__.py` 调用 `register_solver("名字", 类)`，即可在配置里 `"solver": "名字"` 使用。例如可接入论文 §6 的原-对偶内点法或 cvxpy 精确解。**核心 x-update 的钩方法是 `ADMMSolver._make_x_update`**，可替换为带状/CG 求解器以获得 O(n) 复杂度。

### 4.4 新增指标
在 `l1tf/metrics.py` 增加函数，并在 `compute_metrics` 中登记。

---

## 5. 环境与部署建议（dev / prod）

- **dev（本地验证）**：默认配置即可。`rho_mode="auto"`、`save_series=true`，便于检查每条曲线。
- **prod（批量/长序列）**：
  1. 用 `rho_mode="fixed"` 并把 `max_iter` 设为经验值，避免每样本自适应开销；
  2. n 很大（> 5000）时，把 `_make_x_update` 的稠密逆替换为带状 Cholesky 或 CG（矩阵向量乘用 `second_difference` 实现，O(n)），复现论文 §6 的线性复杂度；
  3. 关闭 `compare_hp` 与 `save_series` 以节省内存；
  4. 对每批结果校验 `kkt_max_violation < 1e-2`，不满足则增大迭代数。

---

## 6. 风险提示与常见坑（必读）

1. **ρ 选择**：ρ 太小（如 ρ=1 而 λ=35000）会使 `λ/ρ` 巨大，`z` 塌缩为全 0，ADMM 停在一个**假最优**：原始残差很小但违背论文 KKT 式 12。本项目默认 `ρ=2λ` 正是为此；自定义时务必用 `kkt_max_violation` 复核。
2. **停机判据**：`check_every` 步长内残差可能瞬时很小又反弹；项目用 KKT 式 (12) 作为最终质量保证。求解器直接复用 ADMM 对偶变量 `ν=ρu`，但必须先验证 `y−x=Dᵀν` 的平稳性（否则早期迭代会产出假证书），再检查 `|ν|≤λ` 与符号一致性；测试断言 `kkt_max_violation < 5e-2`。
3. **λ 尺度**：λ 与数据尺度强相关。合成数据 σ=20 时 λ∈[50, 35000] 有意义；真实 S&P 对数序列尺度 ~7，λ∈[0.1, 100]。换数据集后需重新扫 λ。
4. **折点判定阈值**：`detect_kinks` 默认用相对阈值 `max(1e-6, 1e-3·median|Dx|)`，避免小幅价格序列把数值噪声判成折点；股票评分另按趋势振幅的 1e-3 判定活跃折点。
5. **依赖版本**：numpy 2.x / pandas 3.x 已验证。更早版本需确认 `np.linalg` 行为一致。
6. **示例数据**：`data/sp500_demo.csv` 是**合成的 S&P 风格示例**，非真实历史数据；真实数据请自行下载后替换，配置指向新文件即可。

---

## 7. 验证结果摘要（本地实测，seed=0）

| 场景 | λ | 折点数 | trend RMSE | 折点 P/R | KKT 残差 |
|---|---|---:|---:|---:|---:|
| 合成 n=300 | 35000 | ~2–4 | 较低 | 视样本 | <1e-2 |
| 合成 n=300 | 5000 | ~4–8 | 低 | 较好 | <1e-2 |
| 合成 n=300 | 50 | 多 | 最低 | — | <1e-2 |

完整结果见运行后生成的 `outputs/*/report.json`。论文性质验证全部通过（见 §2.1）。
