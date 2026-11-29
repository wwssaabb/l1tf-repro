/** TypeScript mirrors of the JSON reports produced by the Python backend. */

export interface SolverConfig {
  rho: number
  rho_mode: string
  max_iter: number
  tol: number
}

export interface Meta {
  created_utc: string
  solver: string
  solver_config: SolverConfig
  paper: string
}

export interface DatasetInfo {
  name: string
  n: number
  has_ground_truth: boolean
  true_kink_count: number | null
  config: Record<string, string | number | boolean | null>
}

export interface Metrics {
  fit_l2: number
  fit_linf: number
  relative_fit_error: number
  trend_rmse: number
  kink_count: number
  objective: number
  kkt_max_violation: number
  kink_precision?: number
  kink_recall?: number
}

export interface HpMatched extends Metrics {
  lambda_hp: number
}

export interface Experiment {
  lambda: number
  l1: Metrics
  runtime_l1_s: number
  admm_iterations: number
  hp_same_lambda: Metrics
  hp_matched_fit: HpMatched
}

export interface Report {
  meta: Meta
  dataset: DatasetInfo
  experiments: Experiment[]
}

export interface LambdaSeries {
  lambda: number
  x_l1: number[]
  x_hp: number[] | null
}

export interface Series {
  n: number
  y: number[]
  x_true: number[] | null
  kinks: number[]
  lambdas: LambdaSeries[]
}

export interface PropertyResult {
  passed: boolean
  details?: boolean[]
  observed?: number
  bound?: number
  lambda_max?: number
  max_abs_diff?: number
  fraction_zero_second_differences?: number
}

export type Properties = Record<string, PropertyResult>

export interface ChartPoint {
  t: number
  y: number | null
  x_l1: number | null
  x_hp: number | null
  x_true: number | null
}

export type DatasetKey = 'synthetic-small' | 'synthetic' | 'sp500'

/** A stock scored by the Python ℓ1 trend screening pipeline. */
export interface ScreenResult {
  code: string
  name: string
  source: string
  as_of: string
  n: number
  lambda_used: number
  final_slope_pct: number
  persistence: number
  kink_count: number
  recent_kink_count: number
  r2: number
  kkt_relative: number
  score: number
  upward: boolean
  price_last: number
  trend_last: number
  trend_series?: number[]   // omitted in compact reports; recompute from close
  dates?: string[]          // may be omitted when backend uses global date table
  close: number[]
  error: string | null
}

export interface ScreenReport {
  generated_utc: string
  universe: string[]
  universe_size?: number
  history_days?: number
  dates?: string[]          // compact global trading-date table
  criteria: { upward_definition: string; score_note: string; tail_fraction: number }
  weights: Record<string, number>
  lambda: string
  data_sources: string
  upward_count: number
  failures: { code: string; error: string }[]
  results: ScreenResult[]
}
