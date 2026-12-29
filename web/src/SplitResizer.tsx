import { useLayoutEffect, useRef, type PointerEvent } from 'react'
import { t } from './i18n'

const DEFAULT_RATIO = 0.47

export function normalizeSplitRatio(value?: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(0.9, Math.max(0.1, value))
    : DEFAULT_RATIO
}

// Use complete grid track values: Chromium rejects calc() containing fr units.
function applyRatio(desk: HTMLElement, ratio: number) {
  desk.style.setProperty('--split-left-fr', `${ratio * 100}fr`)
  desk.style.setProperty('--split-right-fr', `${(1 - ratio) * 100}fr`)
}

function measure(bar: HTMLElement) {
  const desk = bar.parentElement!
  const chat = desk.querySelector<HTMLElement>(':scope > .chat')!
  const pane = desk.querySelector<HTMLElement>(':scope > .artifactPane')!
  const rect = chat.getBoundingClientRect()
  const width = Math.max(1, rect.width + pane.getBoundingClientRect().width)
  const min = 320 / width
  const max = Math.max(min, 1 - 340 / width)
  return { desk, width, min, max, current: rect.width / width }
}

type Drag = ReturnType<typeof measure> & { id: number; start: number; last: number }

export function SplitResizer({ ratio, onChange }: { ratio: number; onChange: (ratio: number) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)

  useLayoutEffect(() => {
    const bar = ref.current!
    const desk = bar.parentElement!
    const chat = desk.querySelector<HTMLElement>(':scope > .chat')!
    const pane = desk.querySelector<HTMLElement>(':scope > .artifactPane')!
    applyRatio(desk, ratio)

    // A narrow window can clamp either column without changing the user's preference.
    const syncRange = () => {
      const { min, max, current } = measure(bar)
      bar.setAttribute('aria-valuemin', String(Math.round(min * 100)))
      bar.setAttribute('aria-valuemax', String(Math.round(max * 100)))
      bar.setAttribute('aria-valuenow', String(Math.round(current * 100)))
    }
    const observer = new ResizeObserver(syncRange)
    observer.observe(chat)
    observer.observe(pane)
    syncRange()
    return () => {
      observer.disconnect()
      // Crossing the split breakpoint can unmount the handle before pointerup.
      drag.current = null
      desk.classList.remove('isResizingSplit')
      desk.style.removeProperty('--split-left-fr')
      desk.style.removeProperty('--split-right-fr')
    }
  }, [ratio])

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return
    const bar = event.currentTarget
    event.preventDefault()
    bar.focus({ preventScroll: true })
    bar.setPointerCapture(event.pointerId)
    const bounds = measure(bar)
    drag.current = { ...bounds, id: event.pointerId, start: event.clientX, last: ratio }
    bounds.desk.classList.add('isResizingSplit')
    bar.classList.add('dragging')
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    const next = d.current + (event.clientX - d.start) / d.width
    d.last = Math.max(d.min, Math.min(d.max, next))
    applyRatio(d.desk, d.last)
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    drag.current = null
    d.desk.classList.remove('isResizingSplit')
    event.currentTarget.classList.remove('dragging')
    onChange(d.last)
  }

  return (
    <div
      ref={ref}
      className="splitResizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('resize_split')}
      tabIndex={0}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => onChange(DEFAULT_RATIO)}
      onKeyDown={(event) => {
        if (drag.current || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
        event.preventDefault()
        const { min, max, current } = measure(event.currentTarget)
        const next = current + (event.key === 'ArrowRight' ? 0.03 : -0.03)
        onChange(Math.max(min, Math.min(max, next)))
      }}
    >
      <span className="splitResizerPill" />
    </div>
  )
}
