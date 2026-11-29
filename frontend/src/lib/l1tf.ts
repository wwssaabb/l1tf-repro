/**
 * Browser-side ℓ1 trend filtering solver (paper Eq. 5), pure TypeScript.
 *
 *   minimize  ½‖y - x‖₂² + λ‖D x‖₁
 *
 * ADMM with ρ = 2λ (validated in the Python backend): soft-threshold level
 * λ/ρ = 0.5, matching the slope increments of typical financial series.
 *
 * The x-update solves (I + ρ DᵀD) x = rhs.  DᵀD is pentadiagonal (bandwidth 2),
 * so we factor it once with a banded Cholesky in O(n) and solve in O(n) each
 * iteration — reproducing the paper's linear-per-iteration complexity claim
 * without a dense n×n inverse.
 */

export interface SolveResult {
  x: number[]
  iterations: number
  kktRelative: number
  converged: boolean
}

interface BandedCholesky {
  solve: (rhs: Float64Array<ArrayBufferLike>) => Float64Array<ArrayBufferLike>
}

/** Build A = I + ρ DᵀD in banded form and factor it. O(n). */
function factorSystem(n: number, rho: number): BandedCholesky {
  const diag = new Float64Array(n)
  const off1 = new Float64Array(n - 1)
  const off2 = new Float64Array(n - 2)

  // D rows r=0..n-3 have entries [1, -2, 1] at columns r, r+1, r+2.
  // Accumulate DᵀD bands, then add identity.
  for (let r = 0; r <= n - 3; r++) {
    diag[r] += 1
    diag[r + 1] += 4
    diag[r + 2] += 1
    off1[r] += -2
    off1[r + 1] += -2
    off2[r] += 1
  }
  for (let i = 0; i < n; i++) diag[i] = 1 + rho * diag[i]
  for (let i = 0; i < n - 1; i++) off1[i] *= rho
  for (let i = 0; i < n - 2; i++) off2[i] *= rho

  // Banded Cholesky: A = L Lᵀ, L lower bandwidth 2.
  const l0 = new Float64Array(n)
  const l1 = new Float64Array(n - 1)
  const l2 = new Float64Array(n - 2)

  const getL = (i: number, k: number): number => {
    if (i === k) return l0[i]
    if (i - k === 1) return l1[k]
    if (i - k === 2) return l2[k]
    return 0
  }
  const getA = (i: number, j: number): number => {
    if (i === j) return diag[i]
    if (i === j + 1) return off1[j]
    if (i === j + 2) return off2[j]
    return 0
  }

  for (let j = 0; j < n; j++) {
    const iMax = Math.min(j + 2, n - 1)
    for (let i = j; i <= iMax; i++) {
      let sum = getA(i, j)
      const kStart = Math.max(0, i - 2)
      for (let k = kStart; k < j; k++) sum -= getL(i, k) * getL(j, k)
      if (i === j) {
        l0[j] = Math.sqrt(Math.max(sum, 1e-12))
      } else if (i === j + 1) {
        l1[j] = sum / l0[j]
      } else {
        l2[j] = sum / l0[j]
      }
    }
  }

  const solve = (rhs: Float64Array<ArrayBufferLike>): Float64Array<ArrayBufferLike> => {
    const tmp = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      let s = rhs[i]
      for (let k = Math.max(0, i - 2); k < i; k++) s -= getL(i, k) * tmp[k]
      tmp[i] = s / l0[i]
    }
    const out = new Float64Array(n)
    for (let i = n - 1; i >= 0; i--) {
      let s = tmp[i]
      for (let k = i + 1; k <= Math.min(i + 2, n - 1); k++) s -= getL(k, i) * out[k]
      out[i] = s / l0[i]
    }
    return out
  }

  return { solve }
}

/** Second difference Dx (length n-2). O(n). */
function secondDiff(x: Float64Array<ArrayBufferLike> | number[]): Float64Array<ArrayBufferLike> {
  const n = x.length
  const out = new Float64Array(n - 2)
  for (let i = 0; i < n - 2; i++) out[i] = x[i] - 2 * x[i + 1] + x[i + 2]
  return out
}

/** Transpose second difference Dᵀv (length n). O(n). */
function secondDiffT(v: Float64Array): Float64Array {
  const n = v.length + 2
  const out = new Float64Array(n)
  for (let r = 0; r < n - 2; r++) {
    out[r] += v[r]
    out[r + 1] += -2 * v[r]
    out[r + 2] += v[r]
  }
  return out
}

/**
 * Solve ℓ1 trend filtering for observations y and penalty λ.
 * Returns the trend estimate plus convergence diagnostics.
 */
export function solveL1Trend(
  y: number[],
  lam: number,
  opts: { maxIter?: number; tol?: number; rho?: number } = {},
): SolveResult {
  const n = y.length
  if (n < 3) throw new Error('至少需要 3 个数据点')
  if (!y.every(Number.isFinite)) throw new Error('数据包含非有限值')
  if (lam < 0) throw new Error('λ 必须 >= 0')

  if (lam === 0) return { x: [...y], iterations: 0, kktRelative: 0, converged: true }

  // Adaptive ρ: the soft-threshold level λ/ρ must be on the scale of the
  // signal's second differences. If λ/ρ is far too large (e.g. λ=0.01 on
  // log-prices whose |D y| ~ 0.005), z collapses to zero and ADMM stalls.
  // ρ = λ / median|Dy| makes the threshold track the data scale, while
  // ρ = 2λ is the Python backend's default for σ=20 synthetic data.
  let rho = opts.rho
  if (rho === undefined) {
    const dy = secondDiff(y)
    const scale = medianAbs(dy)
    rho = Math.max(2 * lam, lam / Math.max(scale, 1e-9))
  }
  const maxIter = opts.maxIter ?? 4000
  const tol = opts.tol ?? 1e-6
  const factor = factorSystem(n, rho)
  const threshold = lam / rho

  let x: Float64Array<ArrayBufferLike> = Float64Array.from(y)
  let z: Float64Array<ArrayBufferLike> = secondDiff(x)
  let u: Float64Array<ArrayBufferLike> = new Float64Array(n - 2)

  let iterations = maxIter
  let converged = false
  for (let it = 1; it <= maxIter; it++) {
    // x-update: (I + ρ DᵀD) x = y + ρ Dᵀ(z - u)
    const wz = secondDiffT(z)
    const wu = secondDiffT(u)
    const rhs = new Float64Array(n)
    for (let i = 0; i < n; i++) rhs[i] = y[i] + rho * (wz[i] - wu[i])
    x = factor.solve(rhs)

    // z-update: soft-threshold(Dx + u, λ/ρ)
    const dx = secondDiff(x)
    const zNew = new Float64Array(n - 2)
    for (let i = 0; i < n - 2; i++) {
      const v = dx[i] + u[i]
      zNew[i] = v > threshold ? v - threshold : v < -threshold ? v + threshold : 0
    }

    // primal / dual residuals
    let r2 = 0, s2 = 0
    for (let i = 0; i < n - 2; i++) {
      const r = dx[i] - zNew[i]
      r2 += r * r
    }
    const dz = new Float64Array(n - 2)
    for (let i = 0; i < n - 2; i++) dz[i] = zNew[i] - z[i]
    const dtDz = secondDiffT(dz)
    for (let i = 0; i < n; i++) s2 += (rho * dtDz[i]) ** 2

    for (let i = 0; i < n - 2; i++) u[i] += dx[i] - zNew[i]
    z = zNew

    if (it % 50 === 0) {
      const residualOk = Math.sqrt(r2) <= tol * (1 + Math.sqrt(dx.reduce((a, b) => a + b * b, 0))) &&
                         Math.sqrt(s2) <= tol * (1 + Math.abs(rho) * n)
      // Small primal/dual residuals do not guarantee optimality: stop only
      // when the paper's KKT certificate also passes (or we hit maxIter).
      // The certificate comes from ADMM's dual variable (ρu), so it is an
      // O(n) check with no dense matrix solve.
      const kktOk = residualOk && computeKktRelative(y, x, lam, rho, u) < 1e-3
      if (residualOk && kktOk) {
        iterations = it
        converged = true
        break
      }
    }
  }

  // KKT certificate (paper Eq. 12), relative to λ. Uses ADMM's own dual
  // variable instead of solving (D Dᵀ)ν = D(y-x).
  const kktRelative = computeKktRelative(y, x, lam, rho, u)
  return { x: Array.from(x), iterations, kktRelative, converged }
}

/**
 * Relative KKT violation from the ADMM dual certificate ν = ρu.
 *
 * At convergence `y - x = Dᵀ(ρu)`, so ρu is exactly the ν in condition (12).
 * Early iterations can satisfy |ν|<=λ while that stationarity equation is
 * still badly violated, so the returned value also includes the relative
 * stationarity error. This makes false certificates impossible, is O(n), and
 * works for any length (the old dense fallback returned a fake 0 for n>1500).
 */
function computeKktRelative(
  y: number[],
  x: Float64Array<ArrayBufferLike>,
  lam: number,
  rho: number,
  u: Float64Array<ArrayBufferLike>,
): number {
  const dx = secondDiff(x)
  let xmin = Infinity, xmax = -Infinity
  for (let i = 0; i < x.length; i++) {
    xmin = Math.min(xmin, x[i])
    xmax = Math.max(xmax, x[i])
  }
  // A second difference counts as active only relative to trend amplitude.
  const dxThresh = Math.max(1e-9, 1e-7 * (xmax - xmin))
  let bound = 0, sign = 0
  const nu = new Float64Array(u.length)
  for (let i = 0; i < dx.length; i++) {
    nu[i] = rho * u[i]
    bound = Math.max(bound, Math.abs(nu[i]) - lam)
    if (Math.abs(dx[i]) > dxThresh) {
      sign = Math.max(sign, Math.abs(nu[i] * Math.sign(dx[i]) - lam))
    }
  }
  // Stationarity: y - x must equal Dᵀν. If it does not, ν is not a valid
  // certificate yet and the residual ratio keeps the diagnostic honest.
  const dtn = secondDiffT(nu)
  let stat2 = 0, resid2 = 0
  for (let i = 0; i < x.length; i++) {
    const resid = y[i] - x[i]
    const stat = resid - dtn[i]
    stat2 += stat * stat
    resid2 += resid * resid
  }
  const stationarity = Math.sqrt(stat2) / (1 + Math.sqrt(resid2))
  const kkt = Math.max(bound, sign, 0) / Math.max(lam, 1)
  return Math.max(kkt, stationarity)
}

function medianAbs(v: Float64Array): number {
  const a = Array.from(v, Math.abs).sort((x, y) => x - y)
  return a[Math.floor(a.length / 2)] || 1e-12
}

/** Detect kinks (slope changes) in a piecewise-linear trend. 1-based indices. */
export function detectKinks(x: number[]): number[] {
  const dx = secondDiff(x)
  const thr = Math.max(1e-6, 1e-3 * medianAbs(dx))
  const out: number[] = []
  for (let i = 0; i < dx.length; i++) if (Math.abs(dx[i]) > thr) out.push(i + 2)
  return out
}

/**
 * Kink detection used by the screener, matching Python `score_stock`:
 * the threshold is 1e-3 × the fitted trend's amplitude (not median|Dx|).
 * Keeping the two implementations identical makes window re-scoring agree
 * with the precomputed backend numbers when the full window is selected.
 */
export function detectKinksByAmplitude(x: number[]): number[] {
  const dx = secondDiff(x)
  let xmin = Infinity, xmax = -Infinity
  for (let i = 0; i < x.length; i++) {
    xmin = Math.min(xmin, x[i])
    xmax = Math.max(xmax, x[i])
  }
  const thr = Math.max(1e-9, 1e-3 * (xmax - xmin))
  const out: number[] = []
  for (let i = 0; i < dx.length; i++) if (Math.abs(dx[i]) > thr) out.push(i + 2)
  return out
}

export interface Forecast {
  horizon: number
  values: number[]
  lower: number[]
  upper: number[]
  slope: number
  startIndex: number
}

/**
 * Extrapolate the last linear segment forward (paper §7: the piecewise-linear
 * estimate makes linear extrapolation natural). Uncertainty grows with √h,
 * based on the residual scale of the fitted segment.
 */
export function forecastLastSegment(
  x: number[],
  y: number[],
  horizon: number,
  kinks: number[],
): Forecast {
  const n = x.length
  // Last kink in 1-based index; segment starts just after it.
  const lastKink = kinks.length ? kinks[kinks.length - 1] : 1
  const start = Math.max(0, Math.min(n - 2, lastKink - 1))
  const segLen = n - start
  let slope = 0
  if (segLen >= 2) {
    // Least-squares slope over the final segment.
    let st = 0, st2 = 0, sx = 0, stx = 0
    for (let i = start; i < n; i++) {
      const t = i - start
      st += t; st2 += t * t; sx += x[i]; stx += t * x[i]
    }
    const d = segLen * st2 - st * st
    slope = d !== 0 ? (segLen * stx - st * sx) / d : 0
  }
  // residual scale from the last segment (observed vs fitted trend)
  let sq = 0
  for (let i = start; i < n; i++) sq += (y[i] - x[i]) ** 2
  const sigma = Math.sqrt(sq / Math.max(segLen, 1)) || Math.abs(x[n - 1]) * 0.01 || 1

  const last = x[n - 1]
  const values: number[] = [], lower: number[] = [], upper: number[] = []
  for (let h = 1; h <= horizon; h++) {
    const v = last + slope * h
    const band = 1.96 * sigma * Math.sqrt(h)
    values.push(v); lower.push(v - band); upper.push(v + band)
  }
  return { horizon, values, lower, upper, slope, startIndex: start + 1 }
}
