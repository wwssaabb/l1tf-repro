/**
 * Browser-side re-scoring for different time windows.
 *
 * Mirrors the Python `trend_screen.score_stock` so switching the analysis
 * window in the UI is instant — no server round-trip. Uses the same ℓ1
 * solver (`solveL1Trend`) and the same four-component composite score.
 */
import { solveL1Trend, detectKinksByAmplitude } from './l1tf'
import type { ScreenResult } from '../types'

export interface WindowScore {
  score: number
  slopePct: number
  persistence: number
  recentKinks: number
  r2: number
  kkt: number
  upward: boolean
  trendSeries: number[]   // re-estimated trend (price scale)
  windowDates: string[]
  windowClose: number[]
}

// Matches Python DEFAULT_WEIGHTS.
const WEIGHTS = { strength: 0.40, persistence: 0.25, smoothness: 0.20, fit_quality: 0.15 }

function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-Math.max(-50, Math.min(50, z))))
}

/**
 * Re-score one stock over the last `days` trading days of its history.
 * `r.close` is the full close series; `r.dates` may be absent when the
 * backend used the compact global date table — pass `globalDates` then.
 */
export function rescoreWindow(
  r: ScreenResult,
  days: number,
  globalDates?: string[],
): WindowScore {
  const allClose = r.close
  const allDates = r.dates?.length ? r.dates : (globalDates ?? [])
  const n = Math.min(days, allClose.length)
  const close = allClose.slice(allClose.length - n)
  const dates = allDates.length ? allDates.slice(allDates.length - n) : []
  if (n < 30) {
    return {
      score: r.score, slopePct: r.final_slope_pct, persistence: r.persistence,
      recentKinks: r.recent_kink_count, r2: r.r2, kkt: r.kkt_relative,
      upward: r.upward, trendSeries: r.trend_series ?? r.close,
      windowDates: dates, windowClose: close,
    }
  }

  const y = close.map(Math.log)
  // λ = 3 × median|Dy|, same as the backend.
  const d2: number[] = []
  for (let i = 0; i < n - 2; i++) d2.push(Math.abs(y[i] - 2 * y[i + 1] + y[i + 2]))
  const sorted = [...d2].sort((a, b) => a - b)
  const scale = sorted[Math.floor(sorted.length / 2)] || 1e-8
  const lam = Math.max(scale * 3, 1e-8)

  const result = solveL1Trend(y, lam, { maxIter: 3000 })
  const x = result.x
  // Python score_stock uses an amplitude-relative threshold for kink counts.
  const kinks = detectKinksByAmplitude(x)

  // Recent-window slope: least squares over last min(60, n) points (Python same).
  const window = Math.min(n, 60)
  const seg = x.slice(n - window)
  let st = 0, st2 = 0, sx = 0, stx = 0
  for (let i = 0; i < window; i++) {
    st += i; st2 += i * i; sx += seg[i]; stx += i * seg[i]
  }
  const denom = window * st2 - st * st
  const slope = denom !== 0 ? (window * stx - st * sx) / denom : 0
  const slopePct = slope * 100

  // Persistence over last 20% (at least 10 points).
  const tailN = Math.max(10, Math.floor(n * 0.2))
  const tail = x.slice(n - tailN)
  let rising = 0
  for (let i = 1; i < tail.length; i++) if (tail[i] > tail[i - 1]) rising++
  const persistence = rising / Math.max(tail.length - 1, 1)

  const recentKinks = kinks.filter((k) => k >= n - tailN).length

  let ssRes = 0, ssTot = 0
  const mean = y.reduce((a, b) => a + b, 0) / n
  for (let i = 0; i < n; i++) {
    ssRes += (y[i] - x[i]) ** 2
    ssTot += (y[i] - mean) ** 2
  }
  const r2 = ssTot > 0 ? Math.max(0, Math.min(1, 1 - ssRes / ssTot)) : 0

  const strengthNorm = sigmoid(slopePct * 20)
  const smoothNorm = 1 / (1 + recentKinks)
  const composite = (
    WEIGHTS.strength * strengthNorm +
    WEIGHTS.persistence * persistence +
    WEIGHTS.smoothness * smoothNorm +
    WEIGHTS.fit_quality * r2
  ) * 100

  return {
    score: composite,
    slopePct,
    persistence,
    recentKinks,
    r2,
    kkt: result.kktRelative,
    upward: slopePct > 0 && persistence >= 0.5,
    trendSeries: x.map(Math.exp),
    windowDates: dates,
    windowClose: close,
  }
}

/** Preset windows in trading days. */
export const WINDOWS = [
  { label: '近1月', days: 22 },
  { label: '近3月', days: 66 },
  { label: '近6月', days: 132 },
  { label: '近1年', days: 250 },
  { label: '近2年', days: 500 },
] as const
