import type { DatasetKey, Properties, Report, ScreenReport, Series } from '../types'

/** Dataset registry: label + static JSON paths emitted by the Python runner. */
export const DATASETS: Record<DatasetKey, {
  label: string
  short: string
  description: string
  report: string
  series: string
}> = {
  'synthetic-small': {
    label: '合成数据 · 快速演示',
    short: 'SYN-300',
    description: 'n=300 · σ=20 · 4 个真实折点 · seed=0',
    report: './data/synthetic-small-report.json',
    series: './data/synthetic-small-series.json',
  },
  synthetic: {
    label: '合成数据 · 论文参数',
    short: 'SYN-1000',
    description: 'n=1000 · σ=20 · p=0.99 · b=0.5 · seed=0',
    report: './data/synthetic-report.json',
    series: './data/synthetic-series.json',
  },
  sp500: {
    label: 'S&P 500 风格序列',
    short: 'SP500-2K',
    description: 'n=2000 · 对数价格 · 合成示例（非真实历史数据）',
    report: './data/sp500-report.json',
    series: './data/sp500-series.json',
  },
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`加载失败：${url}（HTTP ${response.status}）`)
  }
  return (await response.json()) as T
}

/** Load report + series for a dataset in parallel. */
export async function loadDataset(key: DatasetKey): Promise<{ report: Report; series: Series }> {
  const spec = DATASETS[key]
  const [report, series] = await Promise.all([
    fetchJson<Report>(spec.report),
    fetchJson<Series>(spec.series),
  ])
  return { report, series }
}

/** Load the paper property verification results. */
export function loadProperties(): Promise<Properties> {
  return fetchJson<Properties>('./data/properties.json')
}

/** Load the stock trend screening report. */
export function loadScreenReport(): Promise<ScreenReport> {
  return fetchJson<ScreenReport>('./data/screen-report.json')
}

/** Format a number compactly: 35000 -> 35k, 0.001 -> 1e-3. */
export function formatLambda(lambda: number): string {
  if (lambda >= 1000) return `${lambda / 1000}k`
  if (lambda >= 1) return String(lambda)
  if (lambda >= 0.01) return String(lambda)
  return lambda.toExponential(0)
}

/** Format metric values for display. */
export function formatMetric(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) >= 1e5) return value.toExponential(2)
  return value.toFixed(digits)
}
