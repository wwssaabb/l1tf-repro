import type { Properties } from '../types'

const LABELS: Record<string, string> = {
  hp_fit_error_bound: 'H-P 拟合误差界（式 4）',
  l1_max_fit_error_bound: 'ℓ1 最大拟合误差 ≤ 4λ（式 6）',
  finite_convergence_to_affine: 'λ≥λ_max 有限收敛到仿射（式 7）',
  affine_equivariance: '仿射变换可交换（§3）',
  piecewise_linearity: '分段线性 / Dx 稀疏（§3.1）',
}

interface Props {
  properties: Properties | null
  loading: boolean
  error: string | null
}

export function PropertyPanel({ properties, loading, error }: Props) {
  return (
    <div className="panel" id="properties">
      <div className="panel-head">
        <div>
          <div className="panel-kicker">Analytical properties</div>
          <div className="panel-title">论文性质验证</div>
        </div>
        {properties && (
          <span className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-teal)' }}>
            {Object.values(properties).filter((p) => p.passed).length}/{Object.keys(properties).length} PASS
          </span>
        )}
      </div>
      <div className="panel-body">
        {loading && <div className="state-box"><div className="spinner" />加载验证结果…</div>}
        {error && <div className="state-box" style={{ color: 'var(--color-red)' }}>{error}</div>}
        {properties && (
          <div className="property-list">
            {Object.entries(properties).map(([key, value]) => (
              <div key={key} className={`property-item${value.passed ? '' : ' fail'}`}>
                <span className="property-name">{LABELS[key] ?? key}</span>
                <span className="property-status">{value.passed ? 'PASS' : 'FAIL'}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
