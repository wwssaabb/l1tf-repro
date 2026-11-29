/** CSV parser for stock price data: paste or upload, auto-detect price column. */

export interface ParsedSeries {
  labels: string[]
  values: number[]
  priceColumn: string
  warnings: string[]
}

const PRICE_HINTS = ['close', 'price', '收盘', '收盘价', 'adj close', 'adjclose', 'last', 'y', 'value', '价']

/** Parse a CSV with a header row. Picks the first column whose name looks like a price. */
export function parseStockCsv(text: string): ParsedSeries {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('CSV 内容为空')

  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0)
  if (lines.length < 4) throw new Error('至少需要 4 行数据（含表头）')

  const split = (line: string): string[] => line.includes('\t') ? line.split('\t') : line.split(',')
  const header = split(lines[0]).map((h) => h.trim().replace(/^"|"$/g, ''))
  const warnings: string[] = []

  let col = header.findIndex((h) => PRICE_HINTS.some((hint) => h.toLowerCase() === hint))
  if (col < 0) {
    col = header.findIndex((h) => PRICE_HINTS.some((hint) => h.toLowerCase().includes(hint)))
  }
  if (col < 0) {
    // Fall back to the last numeric-looking column.
    col = header.length - 1
    warnings.push(`未识别价格列，使用最后一列「${header[col]}」；请检查是否为你想要的价格。`)
  }

  const labels: string[] = []
  const values: number[] = []
  for (let i = 1; i < lines.length; i++) {
    const cells = split(lines[i]).map((c) => c.trim().replace(/^"|"$/g, ''))
    if (cells.length <= col) continue
    const v = Number(cells[col])
    if (!Number.isFinite(v)) continue
    if (v <= 0) {
      warnings.push(`第 ${i + 1} 行的价格 ${v} <= 0，已跳过（对数变换要求正值）。`)
      continue
    }
    values.push(v)
    // Prefer a date/time column for labels; else use row index.
    const dateCol = header.findIndex((h) => /date|time|日期|时间/i.test(h))
    labels.push(dateCol >= 0 && cells[dateCol] ? cells[dateCol] : String(i))
  }

  if (values.length < 3) throw new Error('有效数据点不足 3 个，请检查 CSV 格式')
  warnings.push(`共读取 ${values.length} 个数据点，价格列「${header[col]}」。`)
  return { labels, values, priceColumn: header[col], warnings }
}

/** Generate a demo stock-like series (fake, for exploration only). */
export function generateDemoStock(n = 500, seed = 42): { labels: string[]; values: number[] } {
  let s = seed
  const rnd = () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
  const labels: string[] = []
  const values: number[] = []
  let price = 100
  let slope = 0.12
  const d = new Date('2024-01-02')
  for (let i = 0; i < n; i++) {
    if (rnd() < 0.012) slope = (rnd() - 0.45) * 0.8
    price = Math.max(5, price + slope + (rnd() - 0.5) * 2.2)
    values.push(Number(price.toFixed(2)))
    const date = new Date(d.getTime() + i * 86400000)
    labels.push(date.toISOString().slice(0, 10))
  }
  return { labels, values }
}
