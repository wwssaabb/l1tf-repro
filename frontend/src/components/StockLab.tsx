import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { parseStockCsv, generateDemoStock } from '../lib/csv'
import {
  solveL1Trend,
  detectKinksByAmplitude,
  forecastLastSegment,
} from '../lib/l1tf'
import { WINDOWS } from '../lib/screener'
import { StockPicker } from './StockPicker'
import type { ScreenResult } from '../types'
import type { WindowScore } from '../lib/screener'

interface ForecastPoint {
  t: number
  label: string
  observed: number | null
  trend: number | null
  forecast: number | null
  lower: number | null
  upper: number | null
}

interface LabSeries {
  labels: string[]
  values: number[]
  name: string
}

const CUSTOM_WINDOW = 0

const RISK_NOTE =
  '本工具基于论文的分段线性趋势估计，对最后一段做线性外推，属于趋势延续假设下的情景推演，' +
  '不是价格预测或投资建议。股票价格受基本面、消息面与市场情绪影响，可能突破任何历史趋势。' +
  '请仅用于技术分析学习与研究，据此交易的风险由使用者自行承担。'

interface StockLabProps {
  initialStock?: ScreenResult | null
  windowScore?: WindowScore | null
  globalDates?: string[]
  stocks?: ScreenResult[]
}

function toCsv(labels: string[], values: number[]): string {
  return 'date,close\n' + labels.map((d, i) => `${d},${values[i]}`).join('\n')
}

/** Same scale rule as the Python screener: λ = 3 × median|Dy|. */
function autoLambda(y: number[]): number {
  if (y.length < 3) return 1e-8
  const d2: number[] = []
  for (let i = 0; i < y.length - 2; i++) d2.push(Math.abs(y[i] - 2 * y[i + 1] + y[i + 2]))
  d2.sort((a, b) => a - b)
  return Math.max(d2[Math.floor(d2.length / 2)] * 3, 1e-8)
}

/** Advance the last date by horizon trading days (weekends skipped). */
function futureDates(lastDate: string, horizon: number): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDate)) {
    return Array.from({ length: horizon }, (_, i) => `+${i + 1}`)
  }
  const d = new Date(`${lastDate}T00:00:00Z`)
  const out: string[] = []
  while (out.length < horizon) {
    d.setUTCDate(d.getUTCDate() + 1)
    const day = d.getUTCDay()
    if (day === 0 || day === 6) continue
    out.push(d.toISOString().slice(0, 10))
  }
  return out
}

/** Return the full date/close pairs with per-stock dates aligned to closes. */
function stockPairs(stock: ScreenResult, globalDates: string[]): { date: string; close: number }[] {
  const close = stock.close
  let dates = stock.dates?.length ? stock.dates : globalDates
  if (dates.length !== close.length) dates = dates.slice(-close.length)
  if (dates.length !== close.length) dates = []
  return close.map((v, i) => ({ date: dates[i] ?? `T${i + 1}`, close: v }))
}

export function StockLab({ initialStock, windowScore, globalDates = [], stocks = [] }: StockLabProps) {
  const [inputMode, setInputMode] = useState<'library' | 'csv'>(stocks.length ? 'library' : 'csv')
  const [csvText, setCsvText] = useState('')
  const [csvSeries, setCsvSeries] = useState<LabSeries | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [selectedCode, setSelectedCode] = useState('')
  const [windowPreset, setWindowPreset] = useState<number>(500)
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [lambdaScale, setLambdaScale] = useState(1)
  const [horizon, setHorizon] = useState(20)
  const [useLog, setUseLog] = useState(true)
  const fileRef = useRef<HTMLInputElement>(null)

  // A stock sent from the screener should open in the library with the same
  // time window the user just selected there.
  useEffect(() => {
    if (!initialStock) return
    setInputMode('library')
    setSelectedCode(initialStock.code)
    const days = windowScore?.windowDates?.length ?? initialStock.close.length
    if (WINDOWS.some((w) => w.days === days)) {
      setWindowPreset(days)
    } else {
      setWindowPreset(CUSTOM_WINDOW)
      setStartDate(windowScore?.windowDates?.[0] ?? '')
      setEndDate(windowScore?.windowDates?.[windowScore.windowDates.length - 1] ?? '')
    }
  }, [initialStock, windowScore])

  const selectedStock = useMemo(
    () => stocks.find((s) => s.code === selectedCode) ?? initialStock ?? stocks[0] ?? null,
    [stocks, selectedCode, initialStock],
  )

  const fullPairs = useMemo(
    () => (selectedStock ? stockPairs(selectedStock, globalDates) : []),
    [selectedStock, globalDates],
  )

  const stockSeries = useMemo<LabSeries | null>(() => {
    if (!fullPairs.length) return null
    let pairs = fullPairs
    if (windowPreset > 0) {
      pairs = fullPairs.slice(-Math.min(windowPreset, fullPairs.length))
    } else if (startDate || endDate) {
      pairs = fullPairs.filter((p) =>
        (!startDate || p.date >= startDate) && (!endDate || p.date <= endDate))
    }
    if (pairs.length < 3) return null
    return {
      labels: pairs.map((p) => p.date),
      values: pairs.map((p) => p.close),
      name: selectedStock ? `${selectedStock.code} ${selectedStock.name || '—'}` : '股票',
    }
  }, [fullPairs, windowPreset, startDate, endDate, selectedStock])

  const activeSeries = inputMode === 'library' ? stockSeries : csvSeries

  // Keep the CSV box in sync so users can switch to manual mode and continue
  // from exactly the stock/window they were viewing.
  useEffect(() => {
    if (inputMode === 'library' && stockSeries) {
      setCsvText(toCsv(stockSeries.labels, stockSeries.values))
    }
  }, [inputMode, stockSeries])

  const loadText = (raw: string, name: string) => {
    try {
      const parsed = parseStockCsv(raw)
      setCsvSeries({ labels: parsed.labels, values: parsed.values, name })
      setWarnings(parsed.warnings)
      setInputMode('csv')
      setError(null)
    } catch (e) {
      setError((e as Error).message)
      setCsvSeries(null)
    }
  }

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    const raw = await file.text()
    setCsvText(raw)
    loadText(raw, file.name)
  }

  const demo = () => {
    const d = generateDemoStock(500)
    const csv = toCsv(d.labels, d.values)
    setCsvText(csv)
    loadText(csv, 'demo-stock.csv')
  }

  const analysis = useMemo(() => {
    if (!activeSeries || activeSeries.values.length < 5) return null
    const scaled = useLog ? activeSeries.values.map((v) => Math.log(v)) : activeSeries.values
    const autoLam = autoLambda(scaled)
    const lam = autoLam * lambdaScale
    const t0 = performance.now()
    const result = solveL1Trend(scaled, lam, { maxIter: 3000 })
    const ms = performance.now() - t0
    // Use the same amplitude-relative kink rule as the backend screener so
    // the extrapolation starts at the same final segment it ranks.
    const kinks = detectKinksByAmplitude(result.x)
    const fc = forecastLastSegment(result.x, scaled, horizon, kinks)
    const toPrice = (v: number) => (useLog ? Math.exp(v) : v)
    const labels = futureDates(activeSeries.labels[activeSeries.labels.length - 1], horizon)
    return { result, kinks, fc, ms, lam, autoLam, toPrice, labels }
  }, [activeSeries, lambdaScale, horizon, useLog])

  const chartData = useMemo<ForecastPoint[]>(() => {
    if (!activeSeries || !analysis) return []
    const { result, fc, toPrice, labels } = analysis
    const out: ForecastPoint[] = activeSeries.labels.map((label, i) => ({
      t: i + 1,
      label,
      observed: activeSeries.values[i],
      trend: toPrice(result.x[i]),
      forecast: null,
      lower: null,
      upper: null,
    }))
    for (let h = 1; h <= horizon; h++) {
      out.push({
        t: activeSeries.labels.length + h,
        label: labels[h - 1],
        observed: null,
        trend: null,
        forecast: toPrice(fc.values[h - 1]),
        lower: toPrice(fc.lower[h - 1]),
        upper: toPrice(fc.upper[h - 1]),
      })
    }
    return out
  }, [activeSeries, analysis, horizon])

  const rangeInfo = activeSeries
    ? `${activeSeries.labels[0]} ~ ${activeSeries.labels[activeSeries.labels.length - 1]} · ${activeSeries.values.length} 个交易日`
    : ''

  const endPrice = analysis ? analysis.toPrice(analysis.fc.values[horizon - 1]) : 0
  const lastPrice = activeSeries?.values[activeSeries.values.length - 1] ?? 0
  const changePct = lastPrice > 0 ? (endPrice / lastPrice - 1) * 100 : 0

  return (
    <section className="stock-lab" id="stock-lab" aria-label="股票趋势分析">
      <div className="stock-head">
        <div>
          <div className="panel-kicker">Live analysis · paper Eq. 5 &amp; §7</div>
          <h2 style={{ fontSize: 'var(--text-2xl)', fontFamily: 'var(--font-display)', letterSpacing: '-0.03em' }}>
            股票趋势外推
          </h2>
          <p style={{ color: 'var(--color-muted)', fontSize: 'var(--text-sm)', maxWidth: '68ch', marginTop: 'var(--space-2)' }}>
            从全 A 股报告中选择股票和时间区间，在浏览器本地求解 ℓ1 trend filtering，
            定位折点并把最后一段线性延伸为未来交易日情景。数据不会上传到任何服务器。
          </p>
        </div>
        <button className="cta" onClick={demo}>载入示例数据 ↗</button>
      </div>

      <div className="stock-grid">
        <div className="panel lab-input-panel">
          <div className="panel-head">
            <div>
              <div className="panel-kicker">Input</div>
              <div className="panel-title">数据与区间</div>
            </div>
            <div className="segmented" role="group" aria-label="数据来源">
              <button
                aria-pressed={inputMode === 'library'}
                disabled={!stocks.length}
                onClick={() => setInputMode('library')}
              >
                股票库
              </button>
              <button
                aria-pressed={inputMode === 'csv'}
                onClick={() => setInputMode('csv')}
              >
                手动 CSV
              </button>
            </div>
          </div>
          <div className="panel-body">
            {inputMode === 'library' ? (
              <>
                {!stocks.length && (
                  <div className="inline-error" role="alert">股票报告尚未加载完成，可先用手动 CSV 模式。</div>
                )}
                <label className="field-label" htmlFor="stock-picker-input">
                  选择股票（输入代码 / 名称即时筛选，↑↓ 选择，Enter 确认）
                </label>
                <StockPicker
                  stocks={stocks}
                  value={selectedStock?.code ?? ''}
                  onChange={(code) => setSelectedCode(code)}
                />

                <div className="stock-window-row" style={{ marginTop: 'var(--space-5)' }}>
                  <div>
                    <label className="field-label" htmlFor="lab-window-select">时间区间</label>
                    <select
                      id="lab-window-select"
                      className="select"
                      style={{ width: '100%' }}
                      value={windowPreset}
                      onChange={(e) => setWindowPreset(Number(e.target.value))}
                    >
                      {WINDOWS.map((w) => <option key={w.days} value={w.days}>{w.label}（{w.days} 日）</option>)}
                      <option value={CUSTOM_WINDOW}>自定义日期</option>
                    </select>
                  </div>
                  {windowPreset === CUSTOM_WINDOW && (
                    <div className="stock-window-row">
                      <div>
                        <label className="field-label" htmlFor="lab-start-date">起始</label>
                        <input
                          id="lab-start-date"
                          type="date"
                          className="text-input"
                          value={startDate}
                          onChange={(e) => setStartDate(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label" htmlFor="lab-end-date">截止</label>
                        <input
                          id="lab-end-date"
                          type="date"
                          className="text-input"
                          value={endDate}
                          onChange={(e) => setEndDate(e.target.value)}
                        />
                      </div>
                    </div>
                  )}
                </div>
                {selectedStock && (
                  <p className="hint lab-data-source">
                    数据源：{selectedStock.source} · 截至 {selectedStock.as_of} · 全历史 {selectedStock.n} 日 · 当前区间 {rangeInfo}
                  </p>
                )}
                {activeSeries && activeSeries.values.length < 5 && (
                  <p className="hint">当前区间不足 5 个交易日，无法估计趋势，请扩大区间。</p>
                )}
              </>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-3)' }}>
                  <label className="field-label" htmlFor="csv-input" style={{ margin: 0 }}>粘贴 CSV（含表头，例如 date,close）</label>
                  <button className="ghost-btn" onClick={() => fileRef.current?.click()}>上传 CSV</button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".csv,.txt,text/csv"
                    style={{ display: 'none' }}
                    onChange={(e) => handleFile(e.target.files?.[0])}
                  />
                </div>
                <textarea
                  id="csv-input"
                  className="csv-input"
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder={'date,close\n2024-01-02,100.5\n2024-01-03,101.2\n...'}
                  rows={6}
                  style={{ marginTop: 'var(--space-2)' }}
                />
                <div style={{ display: 'flex', gap: 'var(--space-3)', marginTop: 'var(--space-3)', flexWrap: 'wrap' }}>
                  <button className="cta" onClick={() => loadText(csvText, 'pasted.csv')} disabled={!csvText.trim()}>
                    解析并计算
                  </button>
                  <span className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faint)', alignSelf: 'center' }}>
                    {csvSeries ? `${csvSeries.name} · ${csvSeries.values.length} 点` : '等待数据'}
                  </span>
                </div>
                {error && <div className="inline-error" role="alert">{error}</div>}
                {warnings.length > 0 && (
                  <ul className="inline-warnings">
                    {warnings.map((w, i) => <li key={i}>{w}</li>)}
                  </ul>
                )}
              </>
            )}
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <div>
              <div className="panel-kicker">Parameters</div>
              <div className="panel-title">外推参数</div>
            </div>
          </div>
          <div className="panel-body">
            <label className="field-label" htmlFor="lambda-scale">
              平滑强度 λ = {analysis ? analysis.autoLam.toExponential(2) : '自动'} × {lambdaScale}
            </label>
            <input
              id="lambda-scale"
              className="slider"
              type="range"
              min={0.25}
              max={8}
              step={0.25}
              value={lambdaScale}
              onChange={(e) => setLambdaScale(Number(e.target.value))}
            />
            <p className="hint">基准 λ = 3 × median|Dy|，与筛选页口径一致；调大更平滑、折点更少。</p>

            <label className="field-label" htmlFor="horizon-slider" style={{ marginTop: 'var(--space-5)' }}>
              外推长度：{horizon} 个交易日
            </label>
            <input
              id="horizon-slider"
              className="slider"
              type="range"
              min={1}
              max={60}
              step={1}
              value={horizon}
              onChange={(e) => setHorizon(Number(e.target.value))}
            />
            <p className="hint">外推越远，不确定性越大（区间按 √h 增长）。</p>

            <label className="toggle" style={{ marginTop: 'var(--space-5)' }}>
              <input type="checkbox" checked={useLog} onChange={(e) => setUseLog(e.target.checked)} />
              使用对数价格（推荐，波动更稳定）
            </label>
            {analysis && (
              <div className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faint)', lineHeight: 1.9, marginTop: 'var(--space-4)' }}>
                <div>λ 实际值：{analysis.lam.toExponential(3)}</div>
                <div>KKT 相对残差：{analysis.result.kktRelative.toExponential(2)}</div>
                <div>求解：{analysis.ms.toFixed(0)}ms · {analysis.result.iterations} 次迭代</div>
              </div>
            )}
          </div>
        </div>
      </div>

      {analysis && activeSeries && (
        <>
          <div className="stat-strip" style={{ marginTop: 'var(--space-5)' }}>
            <div className="stat">
              <div className="stat-label">折点数</div>
              <div className="stat-value accent mono">{analysis.kinks.length}</div>
            </div>
            <div className="stat">
              <div className="stat-label">末段斜率/交易日</div>
              <div className="stat-value mono" style={{ color: analysis.fc.slope >= 0 ? 'var(--color-teal)' : 'var(--color-red)' }}>
                {analysis.fc.slope >= 0 ? '+' : ''}{(analysis.fc.slope * 100).toFixed(3)}%
              </div>
            </div>
            <div className="stat">
              <div className="stat-label">{horizon} 日外推价</div>
              <div className="stat-value mono">{endPrice.toFixed(2)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">外推涨跌幅</div>
              <div className="stat-value mono" style={{ color: changePct >= 0 ? 'var(--color-teal)' : 'var(--color-red)' }}>
                {changePct >= 0 ? '+' : ''}{changePct.toFixed(2)}%
              </div>
            </div>
          </div>
          <p className="hint" style={{ marginTop: 'var(--space-2)' }}>
            {activeSeries.name} · {rangeInfo} · 95% 区间 {analysis.toPrice(analysis.fc.lower[horizon - 1]).toFixed(2)} ~ {analysis.toPrice(analysis.fc.upper[horizon - 1]).toFixed(2)}
          </p>

          <div className="panel" style={{ marginTop: 'var(--space-5)' }}>
            <div className="panel-head">
              <div>
                <div className="panel-kicker">Trend + extrapolation</div>
                <div className="panel-title">趋势与外推情景</div>
              </div>
              <span className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faint)' }}>
                实线=历史 · 虚线=外推 · 阴影=95% 区间
              </span>
            </div>
            <div className="chart-wrap" style={{ height: 460 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
                  <CartesianGrid stroke="var(--color-grid)" strokeDasharray="2 4" vertical={false} />
                  <XAxis
                    dataKey="t"
                    type="number"
                    domain={['dataMin', 'dataMax']}
                    tick={{ fill: 'var(--color-faint)', fontSize: 11, fontFamily: 'var(--font-mono)' }}
                    axisLine={{ stroke: 'var(--color-border)' }}
                    tickLine={false}
                    minTickGap={40}
                  />
                  <YAxis
                    domain={['auto', 'auto']}
                    tick={{ fill: 'var(--color-faint)', fontSize: 11, fontFamily: 'var(--font-mono)' }}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                    tickFormatter={(v: number) => v.toFixed(v >= 100 ? 0 : 2)}
                  />
                  <Tooltip
                    labelFormatter={(_, payload) => payload?.[0]?.payload?.label ?? ''}
                    contentStyle={{
                      background: 'var(--color-surface-raised)',
                      border: '1px solid var(--color-border-strong)',
                      borderRadius: 6,
                      fontFamily: 'var(--font-mono)',
                      fontSize: 12,
                    }}
                    formatter={(value: number, name: string) => [Number(value).toFixed(3), name]}
                  />
                  <Area
                    type="linear"
                    dataKey="upper"
                    name="上界"
                    stroke="none"
                    fill="var(--color-accent)"
                    fillOpacity={0.12}
                    isAnimationActive={false}
                    connectNulls={false}
                  />
                  <Area
                    type="linear"
                    dataKey="lower"
                    name="下界"
                    stroke="none"
                    fill="var(--color-bg)"
                    fillOpacity={1}
                    isAnimationActive={false}
                    connectNulls={false}
                  />
                  <Line
                    type="linear"
                    dataKey="observed"
                    name="收盘价"
                    stroke="var(--color-faint)"
                    strokeWidth={1}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="linear"
                    dataKey="trend"
                    name="ℓ1 趋势"
                    stroke="var(--color-accent)"
                    strokeWidth={2.5}
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="linear"
                    dataKey="forecast"
                    name="外推"
                    stroke="var(--color-accent)"
                    strokeWidth={2}
                    strokeDasharray="5 4"
                    dot={false}
                    isAnimationActive={false}
                  />
                  {analysis.kinks.map((k) => (
                    <ReferenceLine key={k} x={k} stroke="var(--color-blue)" strokeOpacity={0.35} strokeDasharray="2 3" />
                  ))}
                  <ReferenceLine
                    x={activeSeries.values.length}
                    stroke="var(--color-text)"
                    strokeOpacity={0.4}
                    strokeDasharray="3 3"
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div className="chart-legend">
              <span className="legend-item" style={{ color: 'var(--color-accent)' }}><span className="legend-line" /> ℓ1 趋势（历史）</span>
              <span className="legend-item" style={{ color: 'var(--color-faint)' }}><span className="legend-line" /> 收盘价</span>
              <span className="legend-item" style={{ color: 'var(--color-blue)' }}><span className="legend-diamond" /> 折点 {analysis.kinks.length} 个</span>
              <span className="legend-item">虚线 = 外推情景，阴影 = 95% 区间</span>
            </div>
          </div>

          <div className="panel" style={{ marginTop: 'var(--space-5)' }}>
            <div className="panel-head">
              <div>
                <div className="panel-kicker">Projection table</div>
                <div className="panel-title">外推明细</div>
              </div>
              <span className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faint)' }}>
                周末自动跳过
              </span>
            </div>
            <div className="panel-body" style={{ maxHeight: 300, overflowY: 'auto' }}>
              <table className="screen-table">
                <thead>
                  <tr><th>交易日</th><th>外推价</th><th>95% 下界</th><th>95% 上界</th><th>累计幅度</th></tr>
                </thead>
                <tbody>
                  {analysis.labels.map((label, i) => {
                    const price = analysis.toPrice(analysis.fc.values[i])
                    const pct = lastPrice > 0 ? (price / lastPrice - 1) * 100 : 0
                    return (
                      <tr key={label}>
                        <td className="mono">{label}</td>
                        <td className="mono">{price.toFixed(2)}</td>
                        <td className="mono">{analysis.toPrice(analysis.fc.lower[i]).toFixed(2)}</td>
                        <td className="mono">{analysis.toPrice(analysis.fc.upper[i]).toFixed(2)}</td>
                        <td className="mono" style={{ color: pct >= 0 ? 'var(--color-teal)' : 'var(--color-red)' }}>
                          {pct >= 0 ? '+' : ''}{pct.toFixed(2)}%
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <aside className="risk-banner" role="note">
            <strong>风险提示</strong>
            <p>{RISK_NOTE}</p>
          </aside>
        </>
      )}
    </section>
  )
}
