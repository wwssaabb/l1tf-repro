// Headless smoke test: 3 modes, time-window re-scoring, theme consistency.
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173/'
const OUT = 'smoke-shots'
mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const errors = []
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })

// Make the smoke test offline-deterministic: external Google Fonts can hang
// screenshots waiting for fonts. Serve an empty stylesheet and use the
// system-font fallbacks defined in tokens.css.
await page.route('https://fonts.googleapis.com/**', (route) =>
  route.fulfill({ status: 200, contentType: 'text/css', body: '' }))
await page.route('https://fonts.gstatic.com/**', (route) => route.abort())

// The compact full-A report is ~23 MB; `networkidle` can exceed the default
// 30s navigation timeout on a cold preview. Wait for the actual UI instead.
await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 })
await page.waitForSelector('#screener', { timeout: 30000 })
await page.waitForTimeout(400)

const report = { title: await page.title() }
report.screenKpis = await page.locator('.stat-value').allInnerTexts()
report.pageRows = await page.locator('.screen-table tbody tr').count()
await page.screenshot({ path: `${OUT}/01-screen-dark.png`, fullPage: true })

const darkSelect = await page.evaluate(() => {
  const cs = getComputedStyle(document.querySelector('#sort-select'))
  return { bg: cs.backgroundColor, color: cs.color, colorScheme: cs.colorScheme }
})
report.darkSelect = darkSelect

const before = await page.locator('.screen-table tbody tr').first().locator('td').nth(3).innerText()
await page.locator('#window-select').selectOption('66')
await page.waitForTimeout(1200)
const after = await page.locator('.screen-table tbody tr').first().locator('td').nth(3).innerText()
report.windowRescore = { fullWindow: before, threeMonth: after }
report.windowNote = await page.locator('.panel-body .mono').first().innerText()
await page.screenshot({ path: `${OUT}/02-window-3m.png`, fullPage: true })

await page.locator('.screen-table tbody tr').first().getByRole('button', { name: '分析 ↗' }).click()
await page.waitForSelector('.stat-strip', { timeout: 15000 })
await page.waitForTimeout(300)
report.realStockKpis = await page.locator('.stat-value').allInnerTexts()

// Single-stock lab: stock picker, time windows and extrapolation table.
const labNote = () => page.locator('#stock-lab .hint').filter({ hasText: '数据源' }).first().innerText()
const labPrice = () => page.locator('#stock-lab .stat-value').nth(2).innerText()
report.lab = {
  selected: await page.locator('#stock-picker-input').inputValue(),
  window: await page.locator('#lab-window-select').inputValue(),
  range: await labNote(),
  projectionRows: await page.locator('#stock-lab .screen-table tbody tr').count(),
  // Top two panels should share the same grid row height.
  topPanelHeights: await page.locator('#stock-lab .stock-grid > .panel').evaluateAll(
    (els) => els.map((el) => Math.round(el.getBoundingClientRect().height))),
}

// Open the combobox: all 5572 stocks are searchable but only the visible
// rows are mounted (virtual scrolling).
await page.locator('#stock-picker-input').click()
await page.waitForSelector('#stock-option-list')
report.lab.combobox = {
  totalLabel: await page.locator('#stock-picker-input').getAttribute('placeholder'),
  renderedRows: await page.locator('#stock-option-list .stock-picker-option').count(),
  // Portal + fixed positioning keeps the list out of the panel's overflow clip.
  position: await page.locator('#stock-option-list').evaluate((el) => getComputedStyle(el).position),
  box: await page.locator('#stock-option-list').boundingBox(),
}
await page.screenshot({ path: `${OUT}/06-stock-picker.png`, fullPage: false })
await page.locator('#stock-picker-input').fill('000001')
await page.waitForTimeout(200)
report.lab.combobox.filteredRows = await page.locator('#stock-option-list .stock-picker-option').count()
await page.locator('#stock-option-list .stock-picker-option').first().click()
await page.waitForTimeout(600)
report.lab.afterStockSwitch = {
  selected: await page.locator('#stock-picker-input').inputValue(),
  range: await labNote(),
  price: await labPrice(),
}

await page.selectOption('#lab-window-select', '22')
await page.waitForTimeout(600)
report.lab.afterWindowSwitch = {
  window: await page.locator('#lab-window-select').inputValue(),
  range: await labNote(),
  price: await labPrice(),
}

await page.selectOption('#lab-window-select', '0')
await page.fill('#lab-start-date', '2026-01-01')
await page.fill('#lab-end-date', '2026-06-30')
await page.waitForTimeout(600)
report.lab.customWindow = { range: await labNote(), price: await labPrice() }

// Keyboard path: type a name, press Enter to commit the filtered row.
await page.locator('#stock-picker-input').click()
await page.locator('#stock-picker-input').fill('贵州茅台')
await page.keyboard.press('Enter')
await page.waitForTimeout(400)
report.lab.keyboardSelect = await page.locator('#stock-picker-input').inputValue()
await page.screenshot({ path: `${OUT}/05-stock-lab.png`, fullPage: true })

await page.getByRole('button', { name: '趋势筛选' }).click()
await page.waitForSelector('#screener', { timeout: 15000 })
await page.locator('.theme-toggle').click()
await page.waitForTimeout(300)
const lightSelect = await page.evaluate(() => {
  const cs = getComputedStyle(document.querySelector('#sort-select'))
  return { bg: cs.backgroundColor, color: cs.color, colorScheme: cs.colorScheme }
})
report.lightSelect = lightSelect
await page.screenshot({ path: `${OUT}/03-screen-light.png`, fullPage: true })

// Verify mode: conditional sections must still be revealed after a mode
// switch, otherwise the right metrics column stays invisible (opacity 0)
// and the two-column grid looks half-empty.
await page.getByRole('button', { name: '论文验证' }).click()
await page.waitForSelector('.main-grid', { timeout: 15000 })
await page.waitForTimeout(400)
report.verify = await page.evaluate(() => {
  const grid = document.querySelector('.main-grid')
  const right = grid?.querySelector(':scope > div.reveal')
  const strip = document.querySelector('.stat-strip')
  const w = (e) => e ? Math.round(e.getBoundingClientRect().width) : 0
  return {
    rightOpacity: right ? getComputedStyle(right).opacity : null,
    metricRows: document.querySelectorAll('.main-grid table tbody tr').length,
    stripWidth: w(strip),
    gridWidth: w(grid),
  }
})
await page.screenshot({ path: `${OUT}/07-verify.png`, fullPage: false })

await page.setViewportSize({ width: 390, height: 844 })
await page.waitForTimeout(300)
await page.screenshot({ path: `${OUT}/04-mobile.png`, fullPage: true })
report.mobileHorizontalOverflow = await page.evaluate(
  () => document.documentElement.scrollWidth > window.innerWidth + 1,
)
report.errors = errors
console.log(JSON.stringify(report, null, 2))
await browser.close()
process.exit(errors.length > 0 ? 1 : 0)
