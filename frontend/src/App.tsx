import { useCallback, useEffect, useRef, useState } from 'react'
import { DATASETS, formatLambda, loadDataset, loadProperties, loadScreenReport } from './data/loader'
import type { DatasetKey, Properties, Report, ScreenReport, ScreenResult, Series } from './types'
import { TrendChart } from './components/TrendChart'
import { MetricTable } from './components/MetricTable'
import { PropertyPanel } from './components/PropertyPanel'
import { StockLab } from './components/StockLab'
import { StockScreener } from './components/StockScreener'
import type { WindowScore } from './lib/screener'

const EMPTY_SCREEN: ScreenReport = {
  generated_utc: '', universe: [], criteria: { upward_definition: '', score_note: '', tail_fraction: 0.2 },
  weights: {}, lambda: '', data_sources: '', upward_count: 0, failures: [], results: [],
}

function useRevealOnScroll(mode: string) {
  // Modes render their sections conditionally. A one-shot observer at mount
  // misses nodes that appear after switching modes (e.g. the verify page's
  // right-hand metrics column), leaving them stuck at opacity 0. Re-run on
  // every mode change and observe only the not-yet-revealed nodes.
  useEffect(() => {
    const nodes = document.querySelectorAll<HTMLElement>('.reveal:not(.in)')
    if (!nodes.length) return
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('in')
            observer.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.08 },
    )
    nodes.forEach((node) => observer.observe(node))
    return () => observer.disconnect()
  }, [mode])
}

export default function App() {
  const [datasetKey, setDatasetKey] = useState<DatasetKey>('synthetic-small')
  const [data, setData] = useState<{ report: Report; series: Series } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeLambda, setActiveLambda] = useState<number | null>(null)
  const [properties, setProperties] = useState<Properties | null>(null)
  const [propertiesLoading, setPropertiesLoading] = useState(true)
  const [propertiesError, setPropertiesError] = useState<string | null>(null)
  const [theme, setTheme] = useState<'dark' | 'light'>('dark')
  const [mode, setMode] = useState<'screen' | 'stock' | 'verify'>('screen')
  const [screen, setScreen] = useState<ScreenReport | null>(null)
  const [screenLoading, setScreenLoading] = useState(true)
  const [screenError, setScreenError] = useState<string | null>(null)
  const [selectedStock, setSelectedStock] = useState<ScreenResult | null>(null)
  const [selectedWindow, setSelectedWindow] = useState<WindowScore | null>(null)
  const [showObserved, setShowObserved] = useState(true)
  const [showHp, setShowHp] = useState(true)
  const [showTruth, setShowTruth] = useState(true)
  const [showKinks, setShowKinks] = useState(true)
  const mounted = useRef(true)

  useRevealOnScroll(mode)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    loadDataset(datasetKey)
      .then((result) => {
        if (cancelled) return
        setData(result)
        setActiveLambda((prev) =>
          prev !== null && result.report.experiments.some((e) => e.lambda === prev)
            ? prev
            : result.report.experiments[result.report.experiments.length - 1]?.lambda ?? null,
        )
      })
      .catch((err: Error) => { if (!cancelled) setError(err.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [datasetKey])

  useEffect(() => {
    loadProperties()
      .then((p) => { if (mounted.current) setProperties(p) })
      .catch((err: Error) => { if (mounted.current) setPropertiesError(err.message) })
      .finally(() => { if (mounted.current) setPropertiesLoading(false) })
  }, [])

  useEffect(() => {
    loadScreenReport()
      .then((s) => { if (mounted.current) setScreen(s) })
      .catch((err: Error) => { if (mounted.current) setScreenError(err.message) })
      .finally(() => { if (mounted.current) setScreenLoading(false) })
  }, [])

  const handleAnalyze = useCallback((r: ScreenResult, ws?: WindowScore) => {
    setSelectedStock(r)
    setSelectedWindow(ws ?? null)
    setMode('stock')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  const handleDatasetChange = useCallback((key: DatasetKey) => {
    setDatasetKey(key)
    setActiveLambda(null)
  }, [])

  const experiments = data?.report.experiments ?? []
  const active = experiments.find((e) => e.lambda === activeLambda) ?? experiments[experiments.length - 1]
  const spec = DATASETS[datasetKey]

  return (
    <div className="app">
      <div className="container">
        <header className="topbar">
          <div className="brand">
            <span className="brand-mark">ℓ1<span>TREND</span></span>
            <span className="brand-sub">verification dashboard · v0.1</span>
          </div>
          <div className="topbar-actions">
            <div className="segmented" role="group" aria-label="选择模式">
              <button aria-pressed={mode === 'screen'} onClick={() => setMode('screen')}>趋势筛选</button>
              <button aria-pressed={mode === 'stock'} onClick={() => { setSelectedStock(null); setSelectedWindow(null); setMode('stock') }}>单只分析</button>
              <button aria-pressed={mode === 'verify'} onClick={() => setMode('verify')}>论文验证</button>
            </div>
            <div className="segmented" role="group" aria-label="选择数据集" style={{ display: mode === 'verify' ? undefined : 'none' }}>
              {(Object.keys(DATASETS) as DatasetKey[]).map((key) => (
                <button
                  key={key}
                  aria-pressed={datasetKey === key}
                  onClick={() => handleDatasetChange(key)}
                  title={DATASETS[key].description}
                >
                  {DATASETS[key].short}
                </button>
              ))}
            </div>
            <button
              className="theme-toggle"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label={`切换到${theme === 'dark' ? '浅色' : '深色'}主题`}
            >
              {theme === 'dark' ? 'LIGHT' : 'DARK'}
            </button>
          </div>
        </header>

        <main>
          <section className="hero reveal">
            <div>
              <h1>看见趋势<br />背后的<em>折点</em></h1>
              <p className="hero-lead">
                ℓ1 Trend Filtering 把趋势估计改写为稀疏问题：用 |Dx| 的绝对值之和替代平方和，
                让趋势自动呈现分段线性，折点即斜率突变。本面板用该论文方法筛选 A 股趋势向上标的、
                分析单只股票，并复现论文的核心实验与性质验证。
              </p>
            </div>
            <div className="hero-eq">
              <div className="eq">min ½‖y−x‖²₂ + λ‖Dx‖₁</div>
              <div className="eq-label">D = 二阶差分算子 · λ 控制平滑度</div>
            </div>
          </section>

          {mode === 'screen' && (
            <StockScreener report={screen ?? EMPTY_SCREEN} loading={screenLoading} error={screenError}
                           onAnalyze={handleAnalyze} />
          )}

          {mode === 'stock' && <StockLab initialStock={selectedStock} windowScore={selectedWindow}
                                         globalDates={screen?.dates ?? []} stocks={screen?.results ?? []} />}

          {mode === 'verify' && (<>
          {loading && (
            <div className="state-box"><div className="spinner" />正在加载 {spec.short} 实验数据…</div>
          )}
          {error && <div className="state-box" style={{ color: 'var(--color-red)' }}>加载失败：{error}</div>}

          {data && active && (
            <>
              <section className="stat-strip" aria-label="当前实验概览">
                <div className="stat">
                  <div className="stat-label">Dataset</div>
                  <div className="stat-value">{spec.short}</div>
                </div>
                <div className="stat">
                  <div className="stat-label">Samples</div>
                  <div className="stat-value mono">{data.report.dataset.n}</div>
                </div>
                <div className="stat">
                  <div className="stat-label">Active λ</div>
                  <div className="stat-value accent mono">{formatLambda(active.lambda)}</div>
                </div>
                <div className="stat">
                  <div className="stat-label">Kink count</div>
                  <div className="stat-value mono">{active.l1.kink_count}</div>
                </div>
              </section>

              <div className="main-grid">
                <section className="panel" aria-label="趋势对比图">
                  <div className="panel-head">
                    <div>
                      <div className="panel-kicker">Trend comparison</div>
                      <div className="panel-title">趋势估计对比</div>
                    </div>
                    <span className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faint)' }}>
                      {spec.description}
                    </span>
                  </div>
                  <div className="toggle-row">
                    <label className="toggle"><input type="checkbox" checked={showObserved} onChange={(e) => setShowObserved(e.target.checked)} /> 观测值</label>
                    <label className="toggle"><input type="checkbox" checked={showTruth} onChange={(e) => setShowTruth(e.target.checked)} disabled={!data.series.x_true} /> 真实趋势</label>
                    <label className="toggle"><input type="checkbox" checked={showHp} onChange={(e) => setShowHp(e.target.checked)} /> H-P 滤波</label>
                    <label className="toggle"><input type="checkbox" checked={showKinks} onChange={(e) => setShowKinks(e.target.checked)} /> 折点标记</label>
                  </div>
                  <TrendChart
                    series={data.series}
                    experiment={active}
                    showObserved={showObserved}
                    showHp={showHp}
                    showTruth={showTruth}
                    showKinks={showKinks}
                  />
                  <div style={{ padding: '0 var(--space-5) var(--space-5)' }}>
                    <div className="lambda-row">
                      {experiments.map((e) => (
                        <button
                          key={e.lambda}
                          className="lambda-chip"
                          aria-pressed={e.lambda === active.lambda}
                          onClick={() => setActiveLambda(e.lambda)}
                        >
                          λ {formatLambda(e.lambda)}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <div className="reveal" style={{ display: 'grid', gap: 'var(--space-5)' }}>
                  <section className="panel" aria-label="指标对比">
                    <div className="panel-head">
                      <div>
                        <div className="panel-kicker">Metrics sweep</div>
                        <div className="panel-title">λ 扫描指标</div>
                      </div>
                    </div>
                    <div className="panel-body">
                      <MetricTable
                        experiments={experiments}
                        active={active}
                        onSelect={setActiveLambda}
                      />
                      <p style={{ marginTop: 'var(--space-4)', fontSize: 'var(--text-xs)', color: 'var(--color-muted)', lineHeight: 1.7 }}>
                        RMSE 为趋势估计误差（有真值时）；KKT (rel) 为论文式 (12) 最优性残差除以 λ，
                        小于 1e-3 即数值最优。点击任意行切换上方曲线。
                      </p>
                    </div>
                  </section>

                  <section className="panel" aria-label="当前 λ 详情">
                    <div className="panel-head">
                      <div>
                        <div className="panel-kicker">Active configuration</div>
                        <div className="panel-title">当前配置</div>
                      </div>
                    </div>
                    <div className="panel-body">
                      <div className="mono" style={{ fontSize: 'var(--text-xs)', lineHeight: 2, color: 'var(--color-muted)' }}>
                        <div>solver: <span style={{ color: 'var(--color-text)' }}>{data.report.meta.solver}</span></div>
                        <div>rho_mode: <span style={{ color: 'var(--color-text)' }}>{data.report.meta.solver_config.rho_mode}</span></div>
                        <div>max_iter: <span style={{ color: 'var(--color-text)' }}>{data.report.meta.solver_config.max_iter}</span></div>
                        <div>iterations: <span style={{ color: 'var(--color-text)' }}>{active.admm_iterations}</span></div>
                        <div>runtime: <span style={{ color: 'var(--color-text)' }}>{active.runtime_l1_s.toFixed(3)}s</span></div>
                        <div>fit L∞: <span style={{ color: 'var(--color-text)' }}>{active.l1.fit_linf.toFixed(3)}</span></div>
                        <div>HP λ (matched): <span style={{ color: 'var(--color-text)' }}>{active.hp_matched_fit.lambda_hp.toFixed(2)}</span></div>
                      </div>
                    </div>
                  </section>
                </div>
              </div>

              <section className="method-notes reveal" aria-label="方法说明">
                <article className="note">
                  <div className="note-num">01 / MODEL</div>
                  <h3>为何是 ℓ1</h3>
                  <p>H-P 用 ‖Dx‖²₂ 惩罚曲率，趋势光滑但折点被抹平。ℓ1 惩罚让多数二阶差分为 0，
                     得到分段线性趋势，折点对应真实动态突变。</p>
                </article>
                <article className="note">
                  <div className="note-num">02 / KKT</div>
                  <h3>最优性证书</h3>
                  <p>论文式 (12) 给出闭式最优条件：y−x = Dᵀν 且 |ν|≤λ。本项目据此计算 KKT 残差，
                     避免 ADMM 在 ρ 选择不当时停在假最优。</p>
                </article>
                <article className="note">
                  <div className="note-num">03 / SCALE</div>
                  <h3>λ 与数据尺度</h3>
                  <p>λ 越大越平滑、折点越少；λ ≥ λ_max 退化为最佳仿射直线。
                     换数据集时需重新扫描 λ——合成 σ=20 用 10²~10⁴，对数价格序列用 10⁻³~10⁻¹。</p>
                </article>
              </section>
            </>
          )}

          <div className="reveal" style={{ paddingBottom: 'var(--space-6)' }}>
            <PropertyPanel
              properties={properties}
              loading={propertiesLoading}
              error={propertiesError}
            />
          </div>
          </>)}
        </main>

        <footer className="footer">
          <span>ℓ1 TREND FILTERING · KIM ET AL. · SIAM REVIEW 51(2), 2009</span>
          <span>数据源：Python runner 输出的 report.json / series.json</span>
        </footer>
      </div>
    </div>
  )
}
