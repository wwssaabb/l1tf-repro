import { useMemo, useState } from 'react'
import type { ScreenReport, ScreenResult } from '../types'
import { rescoreWindow, WINDOWS, type WindowScore } from '../lib/screener'

interface Props {
  report: ScreenReport
  loading: boolean
  error: string | null
  onAnalyze: (r: ScreenResult, windowScore?: WindowScore) => void
}

const PAGE_SIZE = 30

/** Lightweight inline SVG sparkline of the fitted trend. */
function Sparkline({ values, upward }: { values: number[]; upward: boolean }) {
  const { path, min, max } = useMemo(() => {
    const n = values.length
    if (n < 2) return { path: '', min: 0, max: 0 }
    const mn = Math.min(...values), mx = Math.max(...values)
    const span = mx - mn || 1
    const pts = values.map((v, i) => {
      const x = (i / (n - 1)) * 100
      const y = 28 - ((v - mn) / span) * 24
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    return { path: `M${pts.join(' L')}`, min: mn, max: mx }
  }, [values])
  const color = upward ? 'var(--color-teal)' : 'var(--color-red)'
  return (
    <svg width="100" height="30" viewBox="0 0 100 30" role="img"
         aria-label={`趋势迷你图，最新值 ${values[values.length - 1]?.toFixed(2)}`}>
      <path d={path} fill="none" stroke={color} strokeWidth="1.6" />
      <circle cx="100" cy={28 - ((values[values.length - 1] - min) / (max - min || 1)) * 24}
              r="2.5" fill={color} />
    </svg>
  )
}

const DISCLAIMER =
  '本筛选基于公开行情与 ℓ1 趋势估计，属描述性排序，不是收益预测或投资建议。' +
  '"趋势向上"仅表示所选时间窗口内估计斜率 > 0 且上升趋势占比 ≥ 0.5，历史趋势不代表未来表现。' +
  '切换时间段会在浏览器本地对当前页重新求解；排名依据全量预计算评分，当前页指标按所选窗口实时重算。' +
  '市场有风险，投资需谨慎。'

export function StockScreener({ report, loading, error, onAnalyze }: Props) {
  const [onlyUp, setOnlyUp] = useState(true)
  const [sortBy, setSortBy] = useState<'score' | 'slope' | 'persistence'>('score')
  const [windowDays, setWindowDays] = useState<number>(500)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')

  // Pre-computed ranking from the backend report (full universe).
  const ranked = useMemo(() => {
    let list = report.results.filter((r) => !onlyUp || r.upward)
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      list = list.filter((r) => r.code.includes(q) || r.name.toLowerCase().includes(q))
    }
    return [...list].sort((a, b) => {
      if (sortBy === 'score') return b.score - a.score
      if (sortBy === 'slope') return b.final_slope_pct - a.final_slope_pct
      return b.persistence - a.persistence
    })
  }, [report, onlyUp, sortBy, search])

  const totalPages = Math.max(1, Math.ceil(ranked.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pageRows = useMemo(
    () => ranked.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [ranked, safePage],
  )

  // Re-score ONLY the visible page — avoids freezing the browser on 5000 stocks.
  const rescored = useMemo(() => {
    const isFull = windowDays >= (report.history_days ?? 500)
    if (isFull) return null   // use backend numbers as-is
    const map = new Map<string, WindowScore>()
    for (const r of pageRows) {
      map.set(r.code, rescoreWindow(r, windowDays, report.dates))
    }
    return map
  }, [pageRows, windowDays, report.dates, report.history_days])

  const val = (r: ScreenResult, key: 'score' | 'slope' | 'persistence' | 'kinks' | 'r2' | 'kkt'): number => {
    const s = rescored?.get(r.code)
    if (!s) {
      if (key === 'score') return r.score
      if (key === 'slope') return r.final_slope_pct
      if (key === 'persistence') return r.persistence
      if (key === 'kinks') return r.recent_kink_count
      if (key === 'r2') return r.r2
      return r.kkt_relative
    }
    if (key === 'score') return s.score
    if (key === 'slope') return s.slopePct
    if (key === 'persistence') return s.persistence
    if (key === 'kinks') return s.recentKinks
    if (key === 'r2') return s.r2
    return s.kkt
  }
  const isUp = (r: ScreenResult) => (rescored?.get(r.code)?.upward ?? r.upward)
  // Compact reports omit trend_series (recomputable from close); fall back to
  // close so the sparkline still renders.
  const trend = (r: ScreenResult) =>
    (rescored?.get(r.code)?.trendSeries ?? r.trend_series ?? r.close)

  if (loading) return <div className="state-box"><div className="spinner" />正在加载股票筛选结果…</div>
  if (error) return <div className="state-box" style={{ color: 'var(--color-red)' }}>加载失败：{error}</div>
  if (!report.results.length) return <div className="state-box">暂无筛选结果，请先运行 python -m l1tf.cli screen --all</div>

  const asOf = report.results[0]?.as_of ?? '—'
  const generated = report.generated_utc?.slice(0, 16).replace('T', ' ') + ' UTC'
  const windowLabel = WINDOWS.find((w) => w.days === windowDays)?.label ?? `${windowDays}日`

  return (
    <section className="stock-lab" id="screener" aria-label="股票趋势筛选">
      <div className="stock-head">
        <div>
          <div className="panel-kicker">Batch screening · ℓ1 trend filtering</div>
          <h2 style={{ fontSize: 'var(--text-2xl)', fontFamily: 'var(--font-display)', letterSpacing: '-0.03em' }}>
            趋势向上筛选
          </h2>
          <p style={{ color: 'var(--color-muted)', fontSize: 'var(--text-sm)', maxWidth: '74ch', marginTop: 'var(--space-2)' }}>
            对 A 股股票池逐只运行 ℓ1 trend filtering，按趋势斜率、上升持续性与折点结构排序。
            选择时间段可在浏览器本地重新求解当前页，无需重新拉取数据。评分为描述性排序，不代表未来收益。
          </p>
        </div>
        <div className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faint)', textAlign: 'right' }}>
          <div>数据源：{report.data_sources}</div>
          <div>行情截至：{asOf} · 生成：{generated}</div>
        </div>
      </div>

      <div className="stat-strip">
        <div className="stat">
          <div className="stat-label">扫描股票</div>
          <div className="stat-value mono">{report.universe_size ?? report.results.length}</div>
        </div>
        <div className="stat">
          <div className="stat-label">趋势向上</div>
          <div className="stat-value accent mono">{report.upward_count}</div>
        </div>
        <div className="stat">
          <div className="stat-label">占比</div>
          <div className="stat-value mono">{(report.upward_count / Math.max(report.results.length, 1) * 100).toFixed(0)}%</div>
        </div>
        <div className="stat">
          <div className="stat-label">失败</div>
          <div className="stat-value mono">{report.failures.length}</div>
        </div>
      </div>

      <div className="panel" style={{ marginTop: 'var(--space-5)' }}>
        <div className="panel-head">
          <div>
            <div className="panel-kicker">Ranking</div>
            <div className="panel-title">筛选结果 · {ranked.length} 只</div>
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
            <label className="field-label" style={{ margin: 0 }} htmlFor="window-select">时间段</label>
            <select id="window-select" className="select" value={windowDays}
                    onChange={(e) => { setWindowDays(Number(e.target.value)); setPage(1) }}>
              {WINDOWS.map((w) => (
                <option key={w.days} value={w.days}>{w.label}</option>
              ))}
            </select>
            <button className="ghost-btn" aria-pressed={onlyUp}
                    onClick={() => { setOnlyUp((v) => !v); setPage(1) }}
                    style={onlyUp ? { borderColor: 'var(--color-accent)', color: 'var(--color-accent)' } : undefined}>
              {onlyUp ? '仅看向上' : '显示全部'}
            </button>
            <label className="field-label" style={{ margin: 0 }} htmlFor="sort-select">排序</label>
            <select id="sort-select" className="select" value={sortBy}
                    onChange={(e) => { setSortBy(e.target.value as typeof sortBy); setPage(1) }}>
              <option value="score">综合评分</option>
              <option value="slope">末段斜率</option>
              <option value="persistence">上升持续性</option>
            </select>
            <input id="stock-search" className="csv-input" style={{ width: 150, minHeight: 44, padding: '8px 10px' }}
                   placeholder="搜索代码/名称" value={search}
                   onChange={(e) => { setSearch(e.target.value); setPage(1) }} />
          </div>
        </div>

        <div className="panel-body" style={{ overflowX: 'auto' }}>
          <div className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faint)', marginBottom: 'var(--space-3)' }}>
            {windowLabel}窗口 · 当前页 {pageRows.length} 只{rescored ? ' · 指标已按该窗口本地重算' : ' · 全量历史指标'}
          </div>
          <table className="screen-table">
            <thead>
              <tr>
                <th>#</th>
                <th>代码 / 名称</th>
                <th>趋势</th>
                <th>评分</th>
                <th>末段斜率</th>
                <th>持续性</th>
                <th>近期折点</th>
                <th>KKT</th>
                <th>迷你趋势</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((r, i) => (
                <tr key={r.code}>
                  <td className="mono" style={{ color: 'var(--color-faint)' }}>{(safePage - 1) * PAGE_SIZE + i + 1}</td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{r.name}</div>
                    <div className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faint)' }}>
                      {r.code} · ¥{r.price_last.toFixed(2)}
                    </div>
                  </td>
                  <td><span className={`badge ${isUp(r) ? 'up' : 'down'}`}>{isUp(r) ? '向上' : '非向上'}</span></td>
                  <td className="mono" style={{ color: isUp(r) ? 'var(--color-accent)' : undefined }}>{val(r, 'score').toFixed(1)}</td>
                  <td className="mono" style={{ color: val(r, 'slope') >= 0 ? 'var(--color-teal)' : 'var(--color-red)' }}>
                    {val(r, 'slope') >= 0 ? '+' : ''}{val(r, 'slope').toFixed(3)}%
                  </td>
                  <td className="mono">{(val(r, 'persistence') * 100).toFixed(0)}%</td>
                  <td className="mono">{val(r, 'kinks')}</td>
                  <td className="mono" style={{ color: val(r, 'kkt') < 1e-3 ? 'var(--color-teal)' : 'var(--color-faint)' }}>
                    {val(r, 'kkt').toExponential(1)}
                  </td>
                  <td><Sparkline values={trend(r)} upward={isUp(r)} /></td>
                  <td>
                    <button className="ghost-btn" style={{ minHeight: 32, padding: '4px 10px' }}
                            onClick={() => onAnalyze(r, rescored?.get(r.code))}>分析 ↗</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pageRows.length === 0 && <div className="state-box">当前筛选条件下无结果</div>}

          <div className="pager">
            <button className="ghost-btn" disabled={safePage <= 1} onClick={() => setPage((p) => p - 1)}>← 上一页</button>
            <span className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-muted)' }}>
              第 {safePage} / {totalPages} 页
            </span>
            <button className="ghost-btn" disabled={safePage >= totalPages} onClick={() => setPage((p) => p + 1)}>下一页 →</button>
          </div>
        </div>

        <div className="panel-body" style={{ borderTop: '1px solid var(--color-border)', paddingTop: 'var(--space-4)' }}>
          <div className="panel-kicker" style={{ marginBottom: 'var(--space-2)' }}>评分依据</div>
          <p style={{ fontSize: 'var(--text-xs)', color: 'var(--color-muted)', lineHeight: 1.8 }}>
            {report.criteria.upward_definition}。综合评分 ={' '}
            {Object.entries(report.weights).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(' + ')}，
            各分量归一化到 0–1 后加权。λ 设置：{String(report.lambda)}。历史数据 {report.history_days ?? 500} 日。
            {report.failures.length > 0 && ` 失败标的 ${report.failures.length} 只。`}
          </p>
        </div>
      </div>

      <aside className="risk-banner" role="note">
        <strong>免责声明</strong>
        <p>{DISCLAIMER}</p>
      </aside>
    </section>
  )
}
