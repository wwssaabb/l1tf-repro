import type { Experiment } from '../types'
import { formatLambda, formatMetric } from '../data/loader'

interface Props {
  experiments: Experiment[]
  active: Experiment
  onSelect: (lambda: number) => void
}

/** Comparison table across λ: ℓ1 vs H-P (same λ) vs H-P (matched fit error). */
export function MetricTable({ experiments, active, onSelect }: Props) {
  const bestRmse = Math.min(...experiments.map((e) => e.l1.trend_rmse))
  const hasTruth = experiments[0]?.l1.trend_rmse > 0

  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="metric-table">
        <thead>
          <tr>
            <th>λ</th>
            <th>ℓ1 RMSE</th>
            <th>HP RMSE</th>
            <th>折点</th>
            <th>拟合 L2</th>
            <th>KKT (rel)</th>
          </tr>
        </thead>
        <tbody>
          {experiments.map((e) => {
            const isActive = e.lambda === active.lambda
            return (
              <tr
                key={e.lambda}
                onClick={() => onSelect(e.lambda)}
                style={{ cursor: 'pointer', background: isActive ? 'var(--color-accent-soft)' : undefined }}
                title={`选择 λ=${e.lambda}`}
              >
                <td style={{ color: isActive ? 'var(--color-accent)' : undefined }}>
                  {formatLambda(e.lambda)}
                </td>
                <td className={hasTruth && e.l1.trend_rmse === bestRmse ? 'best' : undefined}>
                  {formatMetric(e.l1.trend_rmse)}
                </td>
                <td>{formatMetric(e.hp_same_lambda.trend_rmse)}</td>
                <td>{e.l1.kink_count}</td>
                <td>{formatMetric(e.l1.fit_l2, 2)}</td>
                <td>{e.l1.kkt_max_violation.toExponential(1)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
