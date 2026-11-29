# ℓ1 Trend Filtering · 趋势分析面板（前端）

配套的 React 可视化前端，包含三种模式：

1. **趋势筛选（默认）**：展示 A 股股票池的 ℓ1 趋势向上筛选结果排名，含真实行情名称/代码、评分、末段斜率、上升持续性、折点、KKT 与迷你趋势图，可一键进入单只分析。
2. **单只分析**：通过输入框+下拉一体的 Combobox 从全 A 报告 5572 只股票中即时搜索选择（列表虚拟滚动，输入关键字自动匹配），选时间区间（近1月~近2年或自定义起止日期），在浏览器本地运行 ℓ1 trend filtering 估计趋势、定位折点并外推未来交易日；也支持导入 CSV。数据不上传服务器。
3. **论文验证**：读取 Python runner 的 `report.json` / `series.json`，展示趋势对比、λ 扫描指标与论文性质验证。

> ⚠️ 股票模块是**趋势外推工具**（论文 §7 的自然扩展），基于"趋势延续"假设，不是价格预测或投资建议。界面内含完整风险提示。

## 1. 设计定调

- **目的**：让研究者直观对比 ℓ1 趋势与 H-P 滤波、定位折点、核查数值性质，无须写代码。
- **调性**：Industrial / utilitarian 数据实验室 —— 深墨色底、暖白字、单一琥珀强调色、发丝网格、等宽数字。
- **记忆点**：琥珀色折点标尺线贯穿图表；大标题 "看见趋势背后的折点"。
- **字体**：展示字 Archivo Black；正文 Noto Sans SC；数据 JetBrains Mono。
- **配色**：60% 深墨底 + 30% 面板层级 + 10% 琥珀强调；浅色主题为语义令牌覆盖，组件代码不变。

## 2. 运行

前置：Node ≥ 20，pnpm ≥ 9（npm 亦可）。

```bash
cd frontend
pnpm install
pnpm dev        # http://127.0.0.1:5173
pnpm build      # 生产构建 → dist/
pnpm preview    # 预览生产构建
```

## 3. 股票数据获取与趋势向上筛选

数据由上层 Python 后端获取并计算（**真实行情，非合成示例**）：

```bash
# 全 A 股扫描（~5581 只，8 线程并发 + 7 req/s 全局限流，首次约 15 分钟，之后走缓存秒级）
python -m l1tf.cli screen --all --workers 8 --days 500

# 默认股票池（configs/screen.json，20 只 A 股蓝筹）
python -m l1tf.cli screen

# 自定义股票代码与天数（历史越长，前端可选时间段越宽）
python -m l1tf.cli screen --codes 600519,000001,300750 --days 500
```

**时间段**：前端提供 近1月/近3月/近6月/近1年/近2年 五档，切换后在浏览器本地对**当前页**重新求解 ℓ1 趋势并重算评分（零后端请求）。后端报告存 500 日历史（顶层 `dates` 全局日期表 + 每只 `close`；次新股等独立日历保留逐股 `dates`，保证日期与价格对齐）。排名用全量预计算评分，当前页指标按所选窗口重算。

**分页**：全 A 股 5581 只按 30 只/页展示，支持代码/名称搜索，避免浏览器卡顿。

**报告压缩**：全量原始报告约 77 MB（每只存 close + trend_series 各 500 点）。用压缩脚本去掉可由前端重算的 `trend_series`、降低精度，并保留与全局日历不同的逐股日期，当前约 23 MB：

```bash
python scripts/compact_report.py outputs/screen/report-all.json frontend/public/data/screen-report.json
```

- **数据源**：腾讯行情 kline 直连（qfq 前复权，10s 超时 + 3 次重试 + 7 req/s 全局限流）；单只交互模式保留 akshare 多源降级 腾讯 → 新浪 → 东财。每只结果带 `source` 和 `as_of`（最近交易日），报告标注来源与时点。
- **趋势向上判据**：最近 60 个交易日 ℓ1 趋势斜率 > 0 且上升趋势占比 ≥ 0.5。
- **综合评分**（0–100，描述性排序，非收益预测）：strength 40% + persistence 25% + smoothness 20% + fit_quality 15%，权重在报告里显式给出。
- 默认股票池输出 `outputs/screen/report.json`；全 A 输出 `outputs/screen/report-all.json`。全 A 报告请先压缩再复制到 `frontend/public/data/screen-report.json`（见上方压缩命令），刷新页面即可。

筛选表点"分析 ↗"可把该股票和所选时间段一键载入单只分析模式。

## 4. 单只股票分析模块

**输入（两种模式）**：
- **股票库**（默认，报告加载完成后可用）：输入框与下拉合并为 Combobox，展示全 A 报告全部 5572 只股票；聚焦即展开，输入代码/名称关键字实时过滤（按评分排序），↑↓ 移动、Enter 确认、Esc 关闭、点击外部关闭。列表按 36px 固定行高虚拟滚动，仅挂载可视区约 14 行，不因 5572 个 DOM 节点卡顿。下拉通过 Portal 挂到 `document.body` 并以 `fixed` 定位跟随输入框，避免被面板 `overflow:hidden` 裁切；下方空间不足时自动向上翻转，滚动/缩放时保持对齐。时间区间可选近1月/近3月/近6月/近1年/近2年，或自定义起止日期（自动按每只股票的真实交易日历截取，报告保留次新股/停牌股的独立日期表）。
- **手动 CSV**：粘贴或上传 CSV（含表头，自动识别 `close`/`price`/`收盘` 等价格列），也可点"载入示例数据"。两种模式共享当前数据，切换时自动带入 CSV 文本框。

**参数**：
- λ 滑杆：基准值 `3 × median|Dy|`（与筛选页口径一致），按 0.25~8 倍调节；越大越平滑、折点越少。
- 外推长度（1~60 个交易日）：把最后一段趋势线性延伸，自动跳过周末并给出未来交易日日期。
- 对数价格开关：推荐开启，股价波动在对数尺度更稳定。

**输出**：历史价格 + ℓ1 趋势 + 外推虚线 + 95% 区间（按 √h 增长）+ 折点标尺；折点数、末段斜率（%/交易日）、外推价与涨跌幅、求解耗时与 KKT 相对残差；下方"外推明细"表逐日列出外推价、95% 上下界和累计幅度。

**求解器**：`src/lib/l1tf.ts` 是论文的浏览器端实现——ADMM + 五对角带状 Cholesky（x-update O(n)）。ρ 自适应数据尺度（`λ/median|Dy|`），收敛判据取论文式 (12) 的 KKT 证书：复用 ADMM 对偶变量 `ν=ρu`，并校验 `y−x=Dᵀν` 的平稳性，避免早期假证书；大样本不再返回伪造的 0。`scripts/verify-solver.mjs` 交叉验证了它与 Python 后端结果一致（折点数完全相同，曲线最大偏差 <1.4e-3）。n=2000 约 0.5s。

**风险提示**：界面内置完整声明；趋势外推不是预测，价格可突破任何历史趋势。

## 5. 数据源（论文验证模式）

前端读取 `public/data/` 下的静态 JSON（由上层 Python 项目生成）：

| 文件 | 来源 | 说明 |
|---|---|---|
| `synthetic-small-*.json` | `configs/synthetic_small.json` | n=300 快速演示 |
| `synthetic-*.json` | `configs/synthetic.json` | n=1000 论文参数 |
| `sp500-*.json` | `configs/sp500.json` | n=2000 S&P 风格示例 |
| `properties.json` | `python -m l1tf.cli verify` | 5 项论文性质验证 |

**刷新数据**：在 `l1tf-repro/` 根目录重跑对应实验，然后把 `outputs/<name>/report.json` 与 `series.json` 复制到 `frontend/public/data/<name>-*.json`。`series.json` 现含 `x_true` 与 `kinks` 字段（真实趋势与真实折点），用于前端的"真实趋势"开关与折点对比。

## 6. 功能（论文验证模式）

- **数据集切换**：顶部 SYN-300 / SYN-1000 / SP500-2K 三档。
- **趋势对比图**：观测值、ℓ1 趋势、H-P 滤波、真实趋势（有真值时）四条可切换曲线；折点以垂直标尺线标注。
- **λ 扫描**：点击图表下方 λ 按钮或指标表任意行，即时切换曲线与指标。
- **指标表**：各 λ 下 ℓ1 与 H-P 的 RMSE、折点数、拟合误差、KKT 残差；最优 RMSE 高亮。
- **性质面板**：5 项论文性质的 PASS/FAIL 状态。
- **主题切换**：深/浅色，走语义令牌。

## 7. 目录结构

```
frontend/
├── index.html              # 语义结构 + 字体加载
├── src/
│   ├── App.tsx             # 主界面、状态、交互编排
│   ├── main.tsx            # 入口
│   ├── types.ts            # Python JSON 的 TypeScript 镜像
│   ├── data/loader.ts      # 数据集注册表 + fetch
│   ├── components/
│   │   ├── TrendChart.tsx  # Recharts 趋势对比图 + 折点检测
│   │   ├── MetricTable.tsx # λ 扫描指标表
│   │   └── PropertyPanel.tsx
│   └── styles/
│       ├── tokens.css      # 颜色/字阶/间距/动效令牌（含浅色覆盖）
│       ├── base.css        # 重置、排版、焦点、动效降级
│       └── components.css  # 组件与响应式
├── public/data/            # 实验数据
└── pnpm-workspace.yaml     # 批准 esbuild 构建脚本
```

## 8. 扩展指南

- **新增数据集**：在 `src/data/loader.ts` 的 `DATASETS` 加一条记录，把对应 JSON 放入 `public/data/`，顶部按钮自动生成。
- **接入后端 API**：把 `loader.ts` 的 `fetchJson` 换成实际接口地址即可，组件层无需改动。
- **新增指标**：在 `types.ts` 扩展 `Metrics`，在 `MetricTable.tsx` 加列。
- **新增可视化**：参照 `TrendChart.tsx`，用同一套令牌与面板样式。

## 9. 自检结果

| 检查项 | 结果 |
|---|---|
| TypeScript 严格模式检查 | 通过（`pnpm typecheck`） |
| 生产构建 | 通过（`pnpm build`，632 模块） |
| 开发服务器 + 静态数据 | HTTP 200，数据可访问 |
| 展示字 / 正文字 / 数据字 | Archivo Black / Noto Sans SC / JetBrains Mono（均不在禁用清单） |
| 入场序列 | 5 组 `.reveal`，IntersectionObserver 触发，间隔 80ms |
| 动效降级 | `prefers-reduced-motion: reduce` 下全部关闭 |
| 响应式 | 1024px / 640px 两档断点，网格重排 |
| 可访问性 | 语义地标、唯一 h1、可见焦点圈、≥44px 点击区、键盘可达 |
| 状态覆盖 | 加载（spinner）、错误、空数据、禁用（无真值时的"真实趋势"开关） |
| 主题 | 深/浅双主题，语义令牌切换 |
| 浏览器实测 | 无头 Edge 冒烟测试通过：股票模式 3ms 求解、λ 调节生效、外推更新、论文模式 5 PASS、移动端无横向溢出、**零 console 错误**（`node scripts/smoke.mjs`） |
| 求解器交叉验证 | TS 与 Python 后端折点数完全一致，曲线最大偏差 <1.4e-3，KKT 相对残差 <1e-3；n=2000 证书非零（`node scripts/verify-solver.mjs`） |
| 股票数据 KKT | 示例股票数据四档 λ 全部收敛（<1e-3），自适应 ρ + KKT 停止判据 |
| 真实数据筛选 | 全 A 5572/5581 只获取成功（腾讯 5221 + 东财 351，覆盖北交所 920xxx），9 只次新股数据不足 30 日；365 只判定向上，KKT 多数 <1e-7，来源/时点齐全（2026-11-27） |
| 浏览器三模式 | 无头 Edge 实测：5581 只统计、30 行分页、一键载入真实股票、论文模式 5 PASS、零 console 错误 |
| 单只分析选股/区间 | 无头 Edge 实测：Combobox 覆盖 5572 只但仅渲染 14 行，列表 `position:fixed`、完整高度 288px 未被面板裁切；输入 `000001` 过滤到 1 行并选中；键盘输入“贵州茅台”+Enter 选中 600519；66 日窗口外推价 13.15、近1月 13.20、自定义 2026-01-01~06-30 得 8.26；外推明细 20 行，零 console 错误 |
| 时间段重算 | 近3月窗口切换后首行评分 78.1→89.7，浏览器本地对当前页 30 只求解生效 |
| 面板等高布局 | 单只分析顶部两面板 boundingBox 高度均为 491px（`.stock-grid` 改 `stretch`），左面板状态行贴底，窄屏单列时自动降级，零 console 错误 |
| 论文模式两列对齐 | 模式切换后右侧 λ 扫描指标列正常显现（opacity≈1、4 行指标），指标条与网格同宽 1376px 铺满，不再半空 |
| 主题统一 | 下拉框 dark: rgb(34,32,29)/colorScheme dark；light: 白底黑字/colorScheme light，与主题一致 |
| 全 A 股扫描 | CLI `--all` 拉取 5581 只代码，8 线程 + 7 req/s 限流 + 12h 缓存，原始报告 75 MB 压缩为 23 MB（全局日期表 + 1002 只独立日历） |
