// Cross-check the TypeScript solver against the Python backend's series.json.
import { readFileSync } from 'node:fs'
import { solveL1Trend, detectKinks } from '../src/lib/l1tf.ts'

const series = JSON.parse(readFileSync(new URL('../public/data/synthetic-small-series.json', import.meta.url), 'utf8'))
const report = JSON.parse(readFileSync(new URL('../public/data/synthetic-small-report.json', import.meta.url), 'utf8'))

let maxDiff = 0
let maxKkt = 0
for (const exp of report.experiments) {
  const t0 = performance.now()
  // Python report was produced with max_iter=20000; use the same budget so
  // the comparison measures the solver, not an iteration-limit artifact.
  const res = solveL1Trend(series.y, exp.lambda, { maxIter: 20000 })
  const elapsed = performance.now() - t0
  const py = series.lambdas.find((l) => l.lambda === exp.lambda).x_l1
  const diff = Math.max(...res.x.map((v, i) => Math.abs(v - py[i])))
  maxDiff = Math.max(maxDiff, diff)
  maxKkt = Math.max(maxKkt, res.kktRelative)
  console.log(
    `λ=${exp.lambda}: iters=${res.iterations} max|x_ts-x_py|=${diff.toExponential(2)} ` +
    `kkt_rel=${res.kktRelative.toExponential(2)} time=${elapsed.toFixed(1)}ms ` +
    `py_kinks=${exp.l1.kink_count} ts_kinks=${detectKinks(res.x).length}`,
  )
}
console.log(`SUMMARY maxDiff=${maxDiff.toExponential(2)} maxKkt=${maxKkt.toExponential(2)}`)

// scale test: n=2000
const big = Array.from({ length: 2000 }, (_, i) => Math.sin(i / 80) * 3 + Math.sin(i / 7) * 0.3)
const t0 = performance.now()
const bigRes = solveL1Trend(big, 5)
console.log(`n=2000: iters=${bigRes.iterations} time=${(performance.now() - t0).toFixed(0)}ms kkt=${bigRes.kktRelative.toExponential(2)}`)

// Regression guard: the old dense fallback returned 0 for n > 1500, which
// made an unconverged solve look perfectly optimal.
if (!Number.isFinite(bigRes.kktRelative) || bigRes.kktRelative <= 0) {
  throw new Error('large-n KKT certificate is missing or fake-zero')
}
process.exit(maxDiff < 1e-2 ? 0 : 1)
