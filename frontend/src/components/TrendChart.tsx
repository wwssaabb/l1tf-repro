import { useMemo } from 'react'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { ChartPoint, Experiment, Series } from '../types'
import { formatLambda } from '../data/loader'

interface Props {
  series: Series
  experiment: Experiment
  showObserved: boolean
  showHp: boolean
  showTruth: boolean
  showKinks: boolean
}

/** Detect kinks from the piecewise-linear estimate: nonzero second differences. */
function detectKinks(x: number[]): number[] {
  const out: number[] = []
  const scale = x.reduce((a, b) => a + Math.abs(b), 0) / Math.max(x.length, 1)
  const tol = Math.max(1e-6, 1e-3 * scale)
  for (let i = 1; i < x.length - 1; i++) {
    const d2 = x[i - 1] - 2 * x[i] + x[i + 1]
    if (Math.abs(d2) > tol) out.push(i + 1)
  }
  return out
}

export function TrendChart({ series, experiment, showObserved, showHp, showTruth, showKinks }: Props) {
  const lambdaIndex = series.lambdas.findIndex((l) => l.lambda === experiment.lambda)
  const entry = lambdaIndex >= 0 ? series.lambdas[lambdaIndex] : series.lambdas[0]

  const data = useMemo<ChartPoint[]>(() => {
    if (!entry) return []
    return series.y.map((y, i) => ({
      t: i + 1,
      y: showObserved ? y : null,
      x_l1: entry.x_l1[i] ?? null,
      x_hp: showHp && entry.x_hp ? (entry.x_hp[i] ?? null) : null,
      x_true: showTruth && series.x_true ? (series.x_true[i] ?? null) : null,
    }))
  }, [series, entry, showObserved, showHp, showTruth])

  const kinks = useMemo(() => (showKinks && entry ? detectKinks(entry.x_l1) : []), [entry, showKinks])

  if (!entry) {
    return <div className="state-box">该数据集暂无序列数据</div>
  }

  const yValues = data.flatMap((d) => [d.y, d.x_l1, d.x_hp, d.x_true].filter((v): v is number => v != null))

  return (
    <>
      <div className="lambda-row" style={{ padding: '0 var(--space-5) var(--space-3)' }}>
        {series.lambdas.map((l) => (
          <span
            key={l.lambda}
            className="lambda-chip"
            aria-pressed={l.lambda === experiment.lambda}
            style={{ pointerEvents: 'none' }}
            title={`λ=${l.lambda}`}
          >
            λ {formatLambda(l.lambda)}
          </span>
        ))}
      </div>
      <div className="chart-wrap">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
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
              width={52}
              tickFormatter={(v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2))}
            />
            <Tooltip
              contentStyle={{
                background: 'var(--color-surface-raised)',
                border: '1px solid var(--color-border-strong)',
                borderRadius: 6,
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
              }}
              labelStyle={{ color: 'var(--color-faint)' }}
              formatter={(value: number, name: string) => [value.toFixed(4), name]}
            />
            {showTruth && series.x_true && (
              <Line
                type="linear"
                dataKey="x_true"
                name="真实趋势"
                stroke="var(--color-blue)"
                strokeWidth={1.5}
                strokeDasharray="5 3"
                dot={false}
                isAnimationActive={false}
              />
            )}
            {showObserved && (
              <Line
                type="linear"
                dataKey="y"
                name="观测 y"
                stroke="none"
                dot={{ r: 1.5, fill: 'var(--color-faint)', fillOpacity: 0.55, strokeWidth: 0 }}
                activeDot={{ r: 3, fill: 'var(--color-faint)' }}
                isAnimationActive={false}
              />
            )}
            {showHp && entry.x_hp && (
              <Line
                type="linear"
                dataKey="x_hp"
                name="H-P 滤波"
                stroke="var(--color-muted)"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                dot={false}
                isAnimationActive={false}
              />
            )}
            <Line
              type="linear"
              dataKey="x_l1"
              name="ℓ1 趋势"
              stroke="var(--color-accent)"
              strokeWidth={2.5}
              dot={false}
              isAnimationActive={false}
            />
            {showKinks && kinks.map((t) => (
              <ReferenceLine
                key={t}
                x={t}
                stroke="var(--color-accent)"
                strokeOpacity={0.28}
                strokeDasharray="2 3"
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="chart-legend">
        <span className="legend-item" style={{ color: 'var(--color-accent)' }}>
          <span className="legend-line" /> ℓ1 趋势（分段线性）
        </span>
        {showHp && (
          <span className="legend-item" style={{ color: 'var(--color-muted)' }}>
            <span className="legend-line" style={{ background: 'repeating-linear-gradient(90deg,currentColor 0 4px,transparent 4px 7px)' }} /> H-P 滤波
          </span>
        )}
        {showTruth && (
          <span className="legend-item" style={{ color: 'var(--color-blue)' }}>
            <span className="legend-line" style={{ background: 'repeating-linear-gradient(90deg,currentColor 0 5px,transparent 5px 8px)' }} /> 真实趋势
          </span>
        )}
        {showObserved && (
          <span className="legend-item" style={{ color: 'var(--color-faint)' }}>
            <span className="legend-dot" /> 观测值
          </span>
        )}
        {showKinks && (
          <span className="legend-item">
            <span className="legend-diamond" /> 折点（{kinks.length}）
          </span>
        )}
        <span className="legend-item" style={{ color: 'var(--color-faint)' }}>
          纵轴范围 {yValues.length ? `${Math.min(...yValues).toFixed(2)} ~ ${Math.max(...yValues).toFixed(2)}` : '—'}
        </span>
      </div>
    </>
  )
}
