/**
 * Zero-dependency combobox for the full A-share universe.
 *
 * The 5572-stock report is too large to mount as 5572 <option> nodes on every
 * keystroke, so the dropdown is a fixed-row-height virtual list: only the
 * visible window (+ a small overscan) exists in the DOM. Typing filters the
 * whole list by code or name, and keyboard/click/mouse-hover keep the active
 * row in sync with the input's aria-activedescendant.
 *
 * The list is rendered through a portal into document.body with fixed
 * positioning. Panels use `overflow: hidden` (for rounded corners), which
 * would otherwise clip an absolutely positioned dropdown; a portal escapes
 * that clipping and any stacking context. It also flips above the input when
 * there is not enough room below.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ScreenResult } from '../types'

const ROW_HEIGHT = 36
const LIST_HEIGHT = 288
const GAP = 6
const OVERSCAN = 3

interface ListPos {
  top: number
  left: number
  width: number
  above: boolean
}

interface StockPickerProps {
  stocks: ScreenResult[]
  value: string
  onChange: (code: string) => void
  disabled?: boolean
}

export function StockPicker({ stocks, value, onChange, disabled = false }: StockPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [pos, setPos] = useState<ListPos>({ top: 0, left: 0, width: 0, above: false })
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return stocks
    return stocks.filter((s) =>
      s.code.toLowerCase().includes(q) || (s.name || '').toLowerCase().includes(q))
  }, [stocks, query])

  const selected = useMemo(
    () => stocks.find((s) => s.code === value) ?? null,
    [stocks, value],
  )

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const visible = Math.ceil(LIST_HEIGHT / ROW_HEIGHT) + OVERSCAN * 2
  const end = Math.min(filtered.length, start + visible)
  const rows = filtered.slice(start, end)

  const scrollToIndex = (index: number) => {
    let top = scrollTop
    if (index * ROW_HEIGHT < top) top = index * ROW_HEIGHT
    else if ((index + 1) * ROW_HEIGHT > top + LIST_HEIGHT) {
      top = (index + 1) * ROW_HEIGHT - LIST_HEIGHT
    }
    top = Math.max(0, top)
    if (listRef.current) listRef.current.scrollTop = top
    setScrollTop(top)
  }

  // Close when clicking anywhere outside the combobox (input or portaled list).
  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [])

  // Keep the portaled list pinned to the input, and flip it above the input
  // when the viewport does not have enough room below. Capture scroll so
  // nested scroll containers are handled too.
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const el = inputRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const spaceBelow = window.innerHeight - r.bottom
      const spaceAbove = r.top
      const above = spaceBelow < LIST_HEIGHT + GAP + 8 && spaceAbove > spaceBelow
      setPos({
        top: above ? r.top - LIST_HEIGHT - GAP : r.bottom + GAP,
        left: r.left,
        width: r.width,
        above,
      })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open])

  // On open, show the currently selected row and park it in the middle.
  useEffect(() => {
    if (!open) return
    const idx = filtered.findIndex((s) => s.code === value)
    const top = idx >= 0
      ? Math.max(0, idx * ROW_HEIGHT - (LIST_HEIGHT - ROW_HEIGHT) / 2)
      : 0
    if (listRef.current) listRef.current.scrollTop = top
    setScrollTop(top)
    setActiveIndex(idx >= 0 ? idx : 0)
    // Deliberately only re-run when opening: typing must not jump back to the
    // previously selected row while the user is filtering.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const commit = (code: string) => {
    onChange(code)
    setOpen(false)
    setQuery('')
    inputRef.current?.blur()
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) { setOpen(true); return }
      if (!filtered.length) return
      const delta = e.key === 'ArrowDown' ? 1 : -1
      const next = Math.max(0, Math.min(filtered.length - 1, activeIndex + delta))
      setActiveIndex(next)
      scrollToIndex(next)
    } else if (e.key === 'Enter') {
      if (open && filtered[activeIndex]) {
        e.preventDefault()
        commit(filtered[activeIndex].code)
      }
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  const inputText = open
    ? query
    : selected
      ? `${selected.code} · ${selected.name || '—'}`
      : ''

  const control = (
    <div className="stock-picker" ref={rootRef}>
      <div className={`stock-picker-control${open ? ' is-open' : ''}`}>
        <input
          id="stock-picker-input"
          ref={inputRef}
          className="text-input stock-picker-input"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls="stock-option-list"
          aria-activedescendant={open && filtered[activeIndex] ? `stock-option-${activeIndex}` : undefined}
          value={inputText}
          disabled={disabled}
          autoComplete="off"
          placeholder={stocks.length ? `选择股票（共 ${stocks.length} 只）` : '股票报告尚未加载'}
          onFocus={() => { setOpen(true); setQuery('') }}
          onChange={(e) => {
            setQuery(e.target.value)
            setActiveIndex(0)
            if (listRef.current) listRef.current.scrollTop = 0
            setScrollTop(0)
          }}
          onKeyDown={handleKeyDown}
        />
        <span className="stock-picker-caret" aria-hidden="true">▾</span>
      </div>
    </div>
  )

  const list = open
    ? createPortal(
        <div
          className="stock-picker-list"
          id="stock-option-list"
          role="listbox"
          ref={listRef}
          style={{ top: pos.top, left: pos.left, width: pos.width }}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          {filtered.length === 0 ? (
            <div className="stock-picker-empty">无匹配股票，试试代码或名称关键字</div>
          ) : (
            <div className="stock-picker-spacer" style={{ height: filtered.length * ROW_HEIGHT }}>
              {rows.map((s, i) => {
                const idx = start + i
                return (
                  <div
                    key={s.code}
                    id={`stock-option-${idx}`}
                    role="option"
                    aria-selected={s.code === value}
                    className={[
                      'stock-picker-option',
                      idx === activeIndex ? 'is-active' : '',
                      s.code === value ? 'is-selected' : '',
                    ].filter(Boolean).join(' ')}
                    style={{ top: idx * ROW_HEIGHT, height: ROW_HEIGHT }}
                    onMouseDown={(e) => { e.preventDefault(); commit(s.code) }}
                    onMouseEnter={() => setActiveIndex(idx)}
                  >
                    <span className="stock-picker-code">{s.code}</span>
                    <span className="stock-picker-name">{s.name || '—'}</span>
                    <span className="stock-picker-score">{s.score.toFixed(0)}</span>
                  </div>
                )
              })}
            </div>
          )}
        </div>,
        document.body,
      )
    : null

  return <>{control}{list}</>
}
