import { t, commentsLabel, locale } from './i18n'
import { Fragment, useState, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  ArrowLeft,
  Check,
  Code2,
  Copy,
  Ellipsis,
  ExternalLink,
  Eye,
  FileText,
  Info,
  Maximize2,
  MessageSquareText,
  Minimize2,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  SquareDashedMousePointer,
  Trash2,
  X,
} from 'lucide-react'
import { api, label, Modal, nonce, CopyText, type Backend, type Message, type Note } from './shared'
import { MessageBody } from './MessageBody'
import './comments.css'

export function notesAt(target: EventTarget) {
  return (target as Element)
    .closest<HTMLElement>('mark[data-notes]')
    ?.dataset.notes?.split(' ')
    .map(Number)
}

export function NoteChip({
  notes,
  open,
  draft = false,
}: {
  notes: Note[]
  open: () => void
  draft?: boolean
}) {
  return (
    <button type="button" className={'noteChip' + (draft ? ' draftNote' : '')} onClick={open}>
      <MessageSquareText size={16} />
      {commentsLabel(notes.length)}
    </button>
  )
}

export type InspectorMenuItem = {
  label: string
  icon?: ReactNode
  href?: string
  disabled?: boolean
  onClick?: () => void
}

let measureCanvas: HTMLCanvasElement | null = null
function measureTextPx(text: string, font: string): number {
  if (typeof document === 'undefined') return text.length * 9
  if (!measureCanvas) measureCanvas = document.createElement('canvas')
  const ctx = measureCanvas.getContext('2d')
  if (!ctx) return text.length * 9
  ctx.font = font
  return ctx.measureText(text).width
}

function middleTruncateToWidth(raw: string, availPx: number, font: string): string {
  if (!raw || availPx <= 24) return raw
  if (measureTextPx(raw, font) <= availPx) return raw
  const chars = Array.from(raw)
  if (chars.length <= 5) return raw
  let lo = 2
  let hi = chars.length - 1
  let best = chars[0] + '…' + chars[chars.length - 1]
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const headLen = Math.max(1, Math.ceil(mid * 0.56))
    const tailLen = Math.max(1, mid - headLen)
    const candidate =
      chars.slice(0, headLen).join('') + '…' + chars.slice(chars.length - tailLen).join('')
    if (measureTextPx(candidate, font) <= availPx) {
      best = candidate
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

export function InspectorHeader({
  title,
  preferMiddle = false,
  infoAddress,
  infoCopyValue,
  infoMeta,
  infoEnabled = true,
  infoOpen,
  onToggleInfo,
  onCloseInfo,
  menuItems = [],
  reserveMenuSlot = false,
  menuEnabled = true,
  onBack,
  backTitle,
  expandButton,
  onClose,
}: {
  title: string
  preferMiddle?: boolean
  infoAddress: string
  infoCopyValue?: string
  infoMeta?: string
  infoEnabled?: boolean
  infoOpen: boolean
  onToggleInfo: () => void
  onCloseInfo: () => void
  menuItems?: InspectorMenuItem[]
  reserveMenuSlot?: boolean
  menuEnabled?: boolean
  onBack?: () => void
  backTitle?: string
  expandButton?: ReactNode
  onClose: () => void
}) {
  const leadRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const infoWrapRef = useRef<HTMLDivElement>(null)
  const infoPopoverRef = useRef<HTMLDivElement>(null)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const [fittedTitle, setFittedTitle] = useState(title)
  const [copied, setCopied] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [infoPos, setInfoPos] = useState<{ left: number; arrowX: number }>({ left: 0, arrowX: 13 })

  useEffect(() => {
    setCopied(false)
  }, [infoAddress, infoOpen])

  const canOpenMenu = menuEnabled && menuItems.length > 0
  useEffect(() => {
    if (!canOpenMenu && menuOpen) setMenuOpen(false)
  }, [canOpenMenu, menuOpen])
  useEffect(() => {
    if (!infoEnabled && infoOpen) onCloseInfo()
  }, [infoEnabled, infoOpen, onCloseInfo])

  useLayoutEffect(() => {
    if (!infoOpen) return
    const wrap = infoWrapRef.current
    const pop = infoPopoverRef.current
    if (!wrap || !pop) return
    const updatePos = () => {
      const wrapRect = wrap.getBoundingClientRect()
      const popW = pop.offsetWidth || 280
      const hostRect = wrap.closest('.modal')?.getBoundingClientRect()
      const minScreenX = Math.max(8, hostRect ? Math.round(hostRect.left + 8) : 8)
      const maxScreenX = Math.min(
        window.innerWidth - 8,
        hostRect ? Math.round(hostRect.right - 8) : window.innerWidth - 8,
      )
      // Align left edge directly under the (i) button by default; shift left only if needed to avoid right-edge clipping.
      let idealScreenX = Math.round(wrapRect.left - 4)
      if (idealScreenX + popW > maxScreenX) {
        idealScreenX = maxScreenX - popW
      }
      if (idealScreenX < minScreenX) {
        idealScreenX = minScreenX
      }
      const left = Math.round(idealScreenX - wrapRect.left)
      const arrowX = Math.max(12, Math.min(popW - 14, Math.round(wrapRect.width / 2 - left)))
      setInfoPos({ left, arrowX })
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    return () => window.removeEventListener('resize', updatePos)
  }, [infoOpen, fittedTitle, title])

  useLayoutEffect(() => {
    setFittedTitle(title)
    if (!preferMiddle) return
    const slot = leadRef.current
    const heading = titleRef.current
    if (!slot || !heading) return
    const update = () => {
      const style = getComputedStyle(heading)
      const font =
        style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily || 'sans-serif'}`
      const slotStyle = getComputedStyle(slot)
      const padRight = parseFloat(slotStyle.paddingRight || '24') || 24
      const backReserve = onBack ? 38 : 0
      const infoReserve = 30
      const avail = slot.clientWidth - padRight - backReserve - infoReserve
      setFittedTitle(middleTruncateToWidth(title, avail, font))
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(slot)
    return () => ro.disconnect()
  }, [title, preferMiddle, Boolean(onBack)])

  useEffect(() => {
    if (!infoOpen && !menuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (infoOpen && infoWrapRef.current && target && !infoWrapRef.current.contains(target)) {
        onCloseInfo()
      }
      if (menuOpen && menuWrapRef.current && target && !menuWrapRef.current.contains(target)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (infoOpen) {
          e.stopPropagation()
          onCloseInfo()
        }
        if (menuOpen) {
          e.stopPropagation()
          setMenuOpen(false)
        }
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [infoOpen, menuOpen, onCloseInfo])

  return (
    <header className="inspectorHeader">
      <div className="inspectorLeadSlot" ref={leadRef}>
        {onBack && (
          <button
            type="button"
            className="icon inspectorBackBtn"
            aria-label={t('back')}
            title={backTitle ? t('back_to', backTitle) : t('back')}
            onClick={onBack}
          >
            <ArrowLeft />
          </button>
        )}
        <h2 ref={titleRef} className="inspectorTitle" title={title} aria-label={title}>
          {preferMiddle ? fittedTitle : title}
        </h2>
        <div className="inspectorAnchorWrap" ref={infoWrapRef}>
          <button
            type="button"
            className={'icon inspectorInfoBtn' + (infoEnabled && infoOpen ? ' active' : '')}
            aria-label={t('item_info')}
            title={t('item_info')}
            aria-expanded={infoEnabled && infoOpen}
            disabled={!infoEnabled}
            onClick={() => {
              if (!infoEnabled) return
              setMenuOpen(false)
              onToggleInfo()
            }}
          >
            <Info size={16} />
          </button>
          {infoEnabled && infoOpen && (
            <div
              ref={infoPopoverRef}
              className="inspectorInfoPopover"
              role="dialog"
              aria-label={t('item_info')}
              style={
                {
                  left: infoPos.left,
                  '--info-arrow-x': `${infoPos.arrowX}px`,
                } as React.CSSProperties
              }
            >
              <button
                type="button"
                className="inspectorInfoPath"
                onClick={async () => {
                  await copyTextToClipboard(infoCopyValue ?? infoAddress)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1400)
                }}
              >
                <code>{infoAddress}</code>
              </button>
              <div className="inspectorInfoMeta">
                <span>{infoMeta || ''}</span>
                <span className={'inspectorCopyHint' + (copied ? ' copied' : '')}>
                  {copied ? t('copied_check') : t('tap_to_copy')}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="inspectorRightBtns">
        {(reserveMenuSlot || menuItems.length > 0) && (
          <div className="inspectorAnchorWrap" ref={menuWrapRef}>
            <button
              type="button"
              className={'icon inspectorMoreBtn' + (menuOpen && canOpenMenu ? ' active' : '')}
              aria-label={t('more_actions')}
              title={t('more_actions')}
              aria-expanded={menuOpen && canOpenMenu}
              disabled={!canOpenMenu}
              onClick={() => {
                if (!canOpenMenu) return
                if (infoOpen) onCloseInfo()
                setMenuOpen((v) => !v)
              }}
            >
              <Ellipsis size={18} />
            </button>
            {menuOpen && canOpenMenu && (
              <div className="inspectorMoreMenu" role="menu" aria-label={t('more_actions')}>
                {menuItems.map((item) =>
                  item.href ? (
                    <a
                      key={item.label}
                      role="menuitem"
                      className="inspectorMoreItem"
                      href={item.href}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => setMenuOpen(false)}
                    >
                      {item.icon && (
                        <span className="inspectorMoreIcon" aria-hidden="true">
                          {item.icon}
                        </span>
                      )}
                      <span className="inspectorMoreLabel">{item.label}</span>
                    </a>
                  ) : (
                    <button
                      key={item.label}
                      type="button"
                      role="menuitem"
                      className="inspectorMoreItem"
                      disabled={item.disabled}
                      onClick={() => {
                        setMenuOpen(false)
                        item.onClick?.()
                      }}
                    >
                      {item.icon && (
                        <span className="inspectorMoreIcon" aria-hidden="true">
                          {item.icon}
                        </span>
                      )}
                      <span className="inspectorMoreLabel">{item.label}</span>
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
        )}
        {expandButton}
        <button
          type="button"
          aria-label={t('dismiss')}
          title={t('dismiss')}
          className="icon"
          onClick={onClose}
        >
          <X />
        </button>
      </div>
    </header>
  )
}

export function InspectorFloatDock({
  canSelectRegion = false,
  regionActive = false,
  onToggleRegion,
  showComment = false,
  commentCount = 0,
  onOpenComments,
}: {
  canSelectRegion?: boolean
  regionActive?: boolean
  onToggleRegion?: () => void
  showComment?: boolean
  commentCount?: number
  onOpenComments?: () => void
}) {
  if (!canSelectRegion && !showComment) return null
  const commentTitle = commentCount > 0 ? commentsLabel(commentCount) : t('comment')
  return (
    <div className="inspectorFloatDock" role="toolbar" aria-label={t('comment')}>
      {canSelectRegion && (
        <button
          type="button"
          className={'dockIconBtn' + (regionActive ? ' active' : '')}
          aria-label={t('artifact_select_region')}
          title={t('select_short')}
          data-tip={t('select_short')}
          aria-pressed={regionActive}
          onClick={onToggleRegion}
        >
          <SquareDashedMousePointer size={18} strokeWidth={2.05} />
        </button>
      )}
      {canSelectRegion && showComment && <span className="dockDivider" aria-hidden="true" />}
      {showComment && (
        <button
          type="button"
          className="dockIconBtn commentBtn"
          aria-label={commentTitle}
          title={t('comment')}
          data-tip={t('comment')}
          onClick={onOpenComments}
        >
          <MessageSquareText size={17} strokeWidth={2.1} />
          {commentCount > 0 && (
            <span className="dockCountBadge">{commentCount > 99 ? '99+' : commentCount}</span>
          )}
        </button>
      )}
    </div>
  )
}

function isCommentSubmitEnter(e: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
  if (e.key !== 'Enter') return false
  if (e.nativeEvent.isComposing || e.keyCode === 229) return false
  if (e.metaKey || e.ctrlKey) return true
  if (e.shiftKey || e.altKey) return false
  const touchOnly =
    typeof window !== 'undefined' &&
    window.matchMedia('(hover: none) and (pointer: coarse)').matches
  return !touchOnly
}

export type NoteSpatialLayout = {
  getStageEl: () => HTMLElement | null
  getScrollTop: () => number
  anchors: Record<number, number>
  draftAnchor?: number
  stageScrollHeight?: number
  syncRef?: { current: ((scrollTop: number) => void) | null }
}

export function sameAnchorMap(a: Record<number, number>, b: Record<number, number>) {
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  if (ak.length !== bk.length) return false
  for (const k of ak) {
    if (a[Number(k)] !== b[Number(k)]) return false
  }
  return true
}

export function measureMarkDocAnchors(
  stageEl: HTMLElement | null,
  markRoot: ParentNode | null,
  attr: 'data-notes' | 'data-artifact-notes',
): { anchors: Record<number, number>; draftAnchor?: number; scrollHeight: number } {
  if (!stageEl || !markRoot) return { anchors: {}, scrollHeight: 0 }
  const stageRect = stageEl.getBoundingClientRect()
  const scrollTop = stageEl.scrollTop
  const anchors: Record<number, number> = {}
  let draftAnchor: number | undefined
  const marks = markRoot.querySelectorAll<HTMLElement>(`mark[${attr}]`)
  for (const mark of marks) {
    const raw = mark.getAttribute(attr)
    if (!raw) continue
    const rect =
      Array.from(mark.getClientRects()).find((rc) => rc.width > 0 || rc.height > 0) ||
      mark.getBoundingClientRect()
    if (rect.width <= 0 && rect.height <= 0) continue
    const docY = Math.max(0, Math.round(rect.top - stageRect.top + scrollTop))
    for (const token of raw.split(' ')) {
      if (!token) continue
      const id = Number(token)
      if (!Number.isFinite(id)) continue
      if (id === 0) {
        if (draftAnchor === undefined) draftAnchor = docY
      } else if (id > 0 && anchors[id] === undefined) {
        anchors[id] = docY
      }
    }
  }
  return { anchors, draftAnchor, scrollHeight: stageEl.scrollHeight }
}

export function NoteList({
  title,
  notes,
  close,
  detach,
  remove,
  edit,
  attach,
  pending = [],
  directComment,
  inline = false,
  activeId,
  onSelect,
  focusY,
  draft,
  draftIndex,
  editRequest,
  onConsumeEditRequest,
  regionNumbers,
  offViewIds,
  spatialLayout,
}: {
  title: string
  notes: Note[]
  close: () => void
  detach?: (c: Note) => void
  remove?: (c: Note) => Promise<void>
  edit?: (c: Note, text: string) => Promise<void>
  attach?: (c: Note) => void
  pending?: Note[]
  directComment?: {
    placeholder: string
    onSubmit: (text: string) => Promise<void>
  }
  inline?: boolean
  activeId?: number
  onSelect?: (c: Note) => void
  focusY?: number
  draft?: {
    quote: string
    regionNumber?: number
    value: string
    busy: boolean
    error?: string
    onChange: (value: string) => void
    onSave: () => void
    onCancel: () => void
  }
  draftIndex?: number
  editRequest?: { id: number; token: number }
  onConsumeEditRequest?: () => void
  regionNumbers?: Record<number, number>
  offViewIds?: Record<number, boolean>
  spatialLayout?: NoteSpatialLayout
}) {
  const [confirm, setConfirm] = useState(0)
  const [editingId, setEditingId] = useState(0)
  const [editText, setEditText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [directText, setDirectText] = useState('')
  const [directBusy, setDirectBusy] = useState(false)
  const editAreaRef = useRef<HTMLTextAreaElement>(null)
  const draftAreaRef = useRef<HTMLTextAreaElement>(null)
  const draftCardRef = useRef<HTMLElement>(null)
  const itemsRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const cardRefs = useRef<Record<number, HTMLElement | null>>({})
  const lastRailWheelAtRef = useRef(0)
  const wasSpatialRef = useRef(false)
  const hadDraftRef = useRef(false)
  useLayoutEffect(() => {
    if (!editingId) return
    const el = editAreaRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    const end = el.value.length
    el.setSelectionRange(end, end)
    el.scrollTop = el.scrollHeight
  }, [editingId])
  useLayoutEffect(() => {
    if (!draft) return
    const el = draftAreaRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    const end = el.value.length
    el.setSelectionRange(end, end)
    el.scrollTop = el.scrollHeight
  }, [Boolean(draft)])
  useEffect(() => {
    if (!editRequest) return
    const target = notes.find((n) => n.id === editRequest.id)
    if (!target) return
    setConfirm(0)
    setEditingId(target.id)
    setEditText(target.text)
    onConsumeEditRequest?.()
  }, [editRequest?.token])
  useEffect(() => {
    if (!activeId) return
    const card = cardRefs.current[activeId]
    if (!card) return
    if (inline && typeof focusY === 'number') {
      const scroller = itemsRef.current
      if (!scroller) return
      const s = scroller.getBoundingClientRect()
      const r = card.getBoundingClientRect()
      const next = Math.max(
        0,
        Math.min(
          scroller.scrollHeight - scroller.clientHeight,
          scroller.scrollTop + (r.top - s.top) - (focusY - s.top),
        ),
      )
      scroller.scrollTo({ top: next, behavior: 'smooth' })
    } else {
      card.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
  }, [activeId, inline, focusY, notes.length])
  async function erase(c: Note) {
    setBusy(true)
    try {
      await remove!(c)
      setConfirm(0)
      if (notes.length === 1 && !directComment) close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function submitDirect() {
    if (!directComment || !directText.trim() || directBusy) return
    setDirectBusy(true)
    setError('')
    try {
      await directComment.onSubmit(directText.trim())
      setDirectText('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setDirectBusy(false)
    }
  }
  async function saveEdit(c: Note) {
    if (!edit || !editText.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await edit(c, editText.trim())
      setEditingId(0)
      setEditText('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const shown = notes.filter((c) =>
    (c.quote + ' ' + c.text).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const hasSpatialAnchor =
    Boolean(spatialLayout) &&
    ((Boolean(draft) && typeof spatialLayout!.draftAnchor === 'number') ||
      shown.some(
        (c) => !offViewIds?.[c.id] && typeof spatialLayout!.anchors[c.id] === 'number',
      ))
  const useSpatial = Boolean(inline && !query.trim() && hasSpatialAnchor)

  useLayoutEffect(() => {
    const syncTarget = spatialLayout?.syncRef
    if (syncTarget) {
      syncTarget.current = (stageScrollTop: number) => {
        const scroller = itemsRef.current
        if (!useSpatial || !scroller) return
        if (performance.now() - lastRailWheelAtRef.current < 260) return
        scroller.scrollTop = Math.max(0, stageScrollTop)
      }
    }
    return () => {
      if (syncTarget) syncTarget.current = null
    }
  }, [spatialLayout?.syncRef, useSpatial])

  useLayoutEffect(() => {
    const scroller = itemsRef.current
    const track = trackRef.current
    if (!scroller || !track) return
    if (!useSpatial || !spatialLayout) {
      wasSpatialRef.current = false
      hadDraftRef.current = Boolean(draft)
      track.style.height = ''
      if (draftCardRef.current) draftCardRef.current.style.top = ''
      for (const el of Object.values(cardRefs.current)) {
        if (el) el.style.top = ''
      }
      return
    }

    const recompute = (ensureDraftVisible = false) => {
      const stageEl = spatialLayout.getStageEl()
      const itemsRect = scroller.getBoundingClientRect()
      const stageRect = stageEl?.getBoundingClientRect()
      const stageOffset = stageRect ? Math.round(stageRect.top - itemsRect.top) : 0
      const itemsHeight = scroller.clientHeight || Math.round(itemsRect.height) || 0
      const stageViewHeight =
        stageEl?.clientHeight || (stageRect ? Math.round(stageRect.height) : itemsHeight)
      const stageDocHeight =
        spatialLayout.stageScrollHeight ||
        stageEl?.scrollHeight ||
        stageViewHeight
      const maxStageScroll = Math.max(0, stageDocHeight - stageViewHeight)
      const bottomLimit = Math.max(60, maxStageScroll + itemsHeight - 8)

      const entries: { el: HTMLElement; height: number; idealY?: number; isDraft?: boolean }[] = []
      const insertAt = Math.max(0, Math.min(shown.length, draftIndex ?? shown.length))
      const pushDraft = () => {
        const el = draftCardRef.current
        if (!draft || !el) return
        const rawY = spatialLayout.draftAnchor
        entries.push({
          el,
          height: el.offsetHeight || 156,
          idealY:
            typeof rawY === 'number' && Number.isFinite(rawY)
              ? Math.max(6, Math.round(rawY + stageOffset))
              : undefined,
          isDraft: true,
        })
      }
      shown.forEach((c, idx) => {
        if (idx === insertAt) pushDraft()
        const el = cardRefs.current[c.id]
        if (!el) return
        const rawY = offViewIds?.[c.id] ? undefined : spatialLayout.anchors[c.id]
        entries.push({
          el,
          height: el.offsetHeight || 104,
          idealY:
            typeof rawY === 'number' && Number.isFinite(rawY)
              ? Math.max(6, Math.round(rawY + stageOffset))
              : undefined,
        })
      })
      if (insertAt >= shown.length) pushDraft()

      const GAP = 10
      const placed = entries.map((e) => ({ ...e, top: 0 }))
      let cursor = 6
      for (const p of placed) {
        p.top = p.idealY !== undefined ? Math.max(cursor, p.idealY) : cursor
        cursor = p.top + p.height + GAP
      }
      if (placed.length > 0) {
        const last = placed[placed.length - 1]
        if (last.top + last.height > bottomLimit) {
          let ceiling = bottomLimit
          for (let i = placed.length - 1; i >= 0; i--) {
            const p = placed[i]
            const maxTop = ceiling - p.height
            if (p.top > maxTop) p.top = Math.max(6, maxTop)
            ceiling = p.top - GAP
          }
          let minTop = 6
          for (const p of placed) {
            if (p.top < minTop) p.top = minTop
            minTop = p.top + p.height + GAP
          }
        }
      }
      let maxBottom = 0
      let draftPlaced: { top: number; height: number } | undefined
      for (const p of placed) {
        const rounded = Math.round(p.top)
        p.el.style.top = `${rounded}px`
        maxBottom = Math.max(maxBottom, rounded + p.height)
        if (p.isDraft) draftPlaced = { top: rounded, height: p.height }
      }
      const trackHeight = Math.max(
        itemsHeight,
        Math.round(maxBottom + 10),
        Math.round(maxStageScroll + itemsHeight),
      )
      track.style.height = `${trackHeight}px`

      if (!wasSpatialRef.current) {
        wasSpatialRef.current = true
        scroller.scrollTop = Math.max(0, spatialLayout.getScrollTop())
      }
      if (ensureDraftVisible && draftPlaced) {
        const stageScroll = Math.max(0, spatialLayout.getScrollTop())
        let targetScroll = scroller.scrollTop
        if (Math.abs(targetScroll - stageScroll) > itemsHeight * 0.5) {
          targetScroll = stageScroll
        }
        if (draftPlaced.top + draftPlaced.height > targetScroll + itemsHeight - 8) {
          targetScroll = Math.max(0, draftPlaced.top + draftPlaced.height - itemsHeight + 12)
        }
        if (draftPlaced.top < targetScroll + 6) {
          targetScroll = Math.max(0, draftPlaced.top - 6)
        }
        scroller.scrollTop = targetScroll
      }
    }

    const draftJustOpened = Boolean(draft) && !hadDraftRef.current
    hadDraftRef.current = Boolean(draft)
    recompute(draftJustOpened)

    const ro = new ResizeObserver(() => recompute(false))
    ro.observe(scroller)
    const stageEl = spatialLayout.getStageEl()
    if (stageEl) ro.observe(stageEl)
    if (draftCardRef.current) ro.observe(draftCardRef.current)
    for (const c of shown) {
      const el = cardRefs.current[c.id]
      if (el) ro.observe(el)
    }
    const onWinResize = () => recompute(false)
    window.addEventListener('resize', onWinResize)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', onWinResize)
    }
  }, [
    useSpatial,
    spatialLayout,
    shown.map((c) => `${c.id}:${c.text.length}:${offViewIds?.[c.id] ? 1 : 0}`).join(','),
    Boolean(draft),
    draftIndex,
    editingId,
    confirm,
  ])

  const draftCard = draft ? (
    <section ref={draftCardRef} className="noteCard noteDraftCard active" key="draft">
      <div className="noteQuoteRow">
        {draft.regionNumber !== undefined && (
          <span className="noteRegionBadge" aria-hidden="true">
            {draft.regionNumber}
          </span>
        )}
        <blockquote>{draft.quote}</blockquote>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          draft.onSave()
        }}
      >
        <textarea
          ref={draftAreaRef}
          value={draft.value}
          disabled={draft.busy}
          maxLength={4000}
          placeholder={t('write_comment')}
          aria-label={t('write_comment')}
          onChange={(e) => draft.onChange(e.target.value)}
          onKeyDown={(e) => {
            if (isCommentSubmitEnter(e)) {
              e.preventDefault()
              draft.onSave()
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              draft.onCancel()
            }
          }}
        />
        {draft.error && <p role="alert">{draft.error}</p>}
        <div className="noteActions">
          <button type="button" disabled={draft.busy} onClick={draft.onCancel}>
            {t('cancel')}
          </button>
          <button className="primary" disabled={draft.busy || !draft.value.trim()}>
            {draft.busy ? t('saving') : t('save_comment')}
          </button>
        </div>
      </form>
    </section>
  ) : null
  const content = (
    <>
      {(notes.length > 3 || query) && (
        <input
          placeholder={t('search_comments')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {error && <p role="alert">{error}</p>}
      <div
        className={'noteListItems' + (useSpatial ? ' spatial' : '')}
        ref={itemsRef}
        onWheel={() => {
          lastRailWheelAtRef.current = performance.now()
        }}
      >
        {!shown.length && !(inline && draftCard && !query.trim()) && (
          <p className="noteEmpty">{query.trim() ? t('no_comments') : t('no_comments_yet')}</p>
        )}
        <div className="noteSpatialTrack" ref={trackRef}>
        {shown.map((c, index) => (
        <Fragment key={c.id}>
        {inline && draftCard && index === (draftIndex ?? shown.length) && draftCard}
        <section
          key={c.id}
          ref={(el) => {
            cardRefs.current[c.id] = el
          }}
          className={
            'noteCard' +
            (activeId === c.id || editingId === c.id ? ' active' : '') +
            (offViewIds?.[c.id] ? ' offView' : '')
          }
          onClick={(e) => {
            if (!onSelect) return
            if ((e.target as Element).closest('button,textarea,input,a,form')) return
            onSelect(c)
          }}
        >
          <div className="noteMeta">
            {c.target_path ? (
              <>
                <span className="noteFile" title={c.target_path}>
                  <FileText size={12} aria-hidden="true" />
                  {c.target_kind === 'url' || /^https?:\/\//i.test(c.target_path)
                    ? c.target_path.replace(/^https?:\/\//i, '').replace(/\/$/, '')
                    : c.target_path.split(/[\\/]/).pop() || c.target_path}
                </span>{' '}
                · {label[c.from]} ·{' '}
                {c.line > 0 ? (
                  c.last_line > c.line ? (
                    t('line_range', c.line, c.last_line)
                  ) : (
                    t('line_number', c.line)
                  )
                ) : (
                  <span className="noteKind">{c.target_kind || 'file'}</span>
                )}{' '}
                · {t('message_number', c.message_id)}
                {offViewIds?.[c.id] && (
                  <span className="noteOffViewTag">{t('comment_off_view')}</span>
                )}
              </>
            ) : (
              <>
                {label[c.from]} · {t('message_number', c.message_id)} ·{' '}
                {c.last_line === c.line
                  ? t('line_number', c.line)
                  : t('line_range', c.line, c.last_line)}
              </>
            )}
          </div>
          <div className="noteQuoteRow">
            {regionNumbers?.[c.id] !== undefined && (
              <span className="noteRegionBadge" aria-hidden="true">
                {regionNumbers[c.id]}
              </span>
            )}
            <blockquote>{c.quote}</blockquote>
          </div>
          {editingId === c.id ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void saveEdit(c)
              }}
            >
              <textarea
                ref={editAreaRef}
                value={editText}
                disabled={busy}
                maxLength={4000}
                aria-label={t('write_comment')}
                onChange={(e) => setEditText(e.target.value)}
                onKeyDown={(e) => {
                  if (isCommentSubmitEnter(e)) {
                    e.preventDefault()
                    void saveEdit(c)
                    return
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    setEditingId(0)
                  }
                }}
              />
              <div className="noteActions">
                <span className="noteKeyHint">{t('new_line')}</span>
                <button type="button" disabled={busy} onClick={() => setEditingId(0)}>
                  {t('cancel')}
                </button>
                <button className="primary" disabled={busy || !editText.trim()}>
                  {busy ? t('saving') : t('save_comment')}
                </button>
              </div>
            </form>
          ) : (
            <>
              <p>{c.text}</p>
              <div className="noteActions">
                {detach && (
                  <button
                    onClick={() => {
                      detach(c)
                      if (notes.length === 1) close()
                    }}
                  >
                    <X size={14} />
                    {t('detach')}
                  </button>
                )}
                {attach &&
                  (pending.some((n) => n.id === c.id) ? (
                    <small>{t('attached')}</small>
                  ) : (
                    <button onClick={() => attach(c)}>
                      <Plus size={14} />
                      {t('attach')}
                    </button>
                  ))}
                {edit && confirm !== c.id && (
                  <button
                    onClick={() => {
                      setConfirm(0)
                      setEditingId(c.id)
                      setEditText(c.text)
                    }}
                  >
                    <Pencil size={14} />
                    {t('edit_comment')}
                  </button>
                )}
                {remove &&
                  (confirm === c.id ? (
                    <>
                      <button disabled={busy} onClick={() => setConfirm(0)}>
                        {t('cancel')}
                      </button>
                      <button className="dangerText" disabled={busy} onClick={() => void erase(c)}>
                        {t('confirm_delete')}
                      </button>
                    </>
                  ) : (
                    <button onClick={() => setConfirm(c.id)}>
                      <Trash2 size={14} />
                      {t('delete')}
                    </button>
                  ))}
              </div>
            </>
          )}
        </section>
        </Fragment>
      ))}
        {inline && draftCard && (draftIndex ?? shown.length) >= shown.length && draftCard}
        </div>
      </div>
      {directComment && (
        <form
          className="noteDirectComposer"
          onSubmit={(e) => {
            e.preventDefault()
            void submitDirect()
          }}
        >
          <textarea
            value={directText}
            disabled={directBusy}
            maxLength={4000}
            placeholder={directComment.placeholder}
            aria-label={directComment.placeholder}
            onChange={(e) => setDirectText(e.target.value)}
            onKeyDown={(e) => {
              if (isCommentSubmitEnter(e)) {
                e.preventDefault()
                void submitDirect()
              }
            }}
          />
          <div className="noteActions">
            <span className="noteKeyHint">{t('new_line')}</span>
            <button className="primary" disabled={directBusy || !directText.trim()}>
              {directBusy ? t('saving') : t('add_comment')}
            </button>
          </div>
        </form>
      )}
    </>
  )
  const collapseDisabled = Boolean(draft || editingId > 0)
  if (inline)
    return (
      <div role="complementary" className="noteList noteSidebar" aria-label={title}>
        <header className="noteSidebarHead">
          <h3>
            {title} ({notes.length})
          </h3>
          <button
            type="button"
            className="icon noteSidebarCollapse"
            aria-label={t('collapse')}
            title={t('collapse')}
            disabled={collapseDisabled}
            onClick={() => {
              if (!collapseDisabled) close()
            }}
          >
            <span aria-hidden="true">»</span>
          </button>
        </header>
        {content}
      </div>
    )
  return (
    <Modal title={title} close={close} className="noteList">
      {content}
    </Modal>
  )
}

export type SelectionAnchor = {
  startX: number
  endX: number
  top: number
  bottom: number
  backward?: boolean
  placement?: 'beside'
}

export function measureElementAnchor(el: Element): SelectionAnchor {
  const rects = Array.from(el.getClientRects()).filter((rc) => rc.width > 0 || rc.height > 0)
  const box = el.getBoundingClientRect()
  const first = rects[0] || box
  const last = rects[rects.length - 1] || box
  return {
    startX: first.left || box.left,
    endX: last.right || box.right || box.left,
    top: first.top || box.top,
    bottom: last.bottom || box.bottom,
  }
}

export function measureNoteMarksAnchor(
  root: ParentNode | null,
  attr: 'data-notes' | 'data-artifact-notes',
  noteId: number,
  fallbackEl: Element,
): SelectionAnchor {
  if (!root) return measureElementAnchor(fallbackEl)
  const token = String(noteId)
  const marks = Array.from(root.querySelectorAll<HTMLElement>(`mark[${attr}]`)).filter((m) =>
    (m.getAttribute(attr) || '').split(' ').includes(token),
  )
  if (marks.length <= 1) return measureElementAnchor(marks[0] || fallbackEl)
  const rects = marks.flatMap((m) =>
    Array.from(m.getClientRects()).filter((rc) => rc.width > 0 || rc.height > 0),
  )
  if (!rects.length) return measureElementAnchor(fallbackEl)
  const first = rects[0]
  const last = rects[rects.length - 1]
  return {
    startX: first.left,
    endX: last.right,
    top: first.top,
    bottom: last.bottom,
  }
}

export function useCommentQuickTarget(enabled: boolean) {
  const [target, setTarget] = useState<{ noteId: number; anchor: SelectionAnchor; pinned: boolean }>()
  const targetRef = useRef(target)
  targetRef.current = target
  const overSourceRef = useRef(false)
  const overPillRef = useRef(false)
  const pillFocusRef = useRef(false)
  const pinnedRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const clearHideTimer = () => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
  }

  const dismissNow = () => {
    clearHideTimer()
    overSourceRef.current = false
    overPillRef.current = false
    pillFocusRef.current = false
    pinnedRef.current = false
    setTarget(undefined)
  }

  const scheduleHide = (delayMs = 500) => {
    clearHideTimer()
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined
      if (
        overSourceRef.current ||
        overPillRef.current ||
        pillFocusRef.current ||
        pinnedRef.current
      ) {
        return
      }
      setTarget(undefined)
    }, delayMs)
  }

  const enterSource = (noteId: number, anchor: SelectionAnchor) => {
    if (!enabled) return
    clearHideTimer()
    overSourceRef.current = true
    setTarget((old) => {
      if (old?.noteId === noteId) return { ...old, anchor }
      pinnedRef.current = false
      return { noteId, anchor, pinned: false }
    })
  }

  const leaveSource = () => {
    if (!overSourceRef.current) return
    overSourceRef.current = false
    if (targetRef.current && !pinnedRef.current) scheduleHide(500)
  }

  const clickSource = (noteId: number, anchor: SelectionAnchor) => {
    if (!enabled) return
    clearHideTimer()
    const touchOnly = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches
    overSourceRef.current = !touchOnly
    pinnedRef.current = touchOnly
    setTarget({ noteId, anchor, pinned: touchOnly })
  }

  const enterPill = () => {
    clearHideTimer()
    overPillRef.current = true
  }

  const leavePill = () => {
    overPillRef.current = false
    pinnedRef.current = false
    scheduleHide(500)
  }

  const focusPill = () => {
    clearHideTimer()
    pillFocusRef.current = true
  }

  const blurPill = (nextFocused: EventTarget | null, pillEl: HTMLElement | null) => {
    if (pillEl && nextFocused instanceof Node && pillEl.contains(nextFocused)) return
    pillFocusRef.current = false
    if (!overSourceRef.current && !overPillRef.current && !pinnedRef.current) {
      scheduleHide(500)
    }
  }

  useEffect(() => {
    if (!enabled) {
      dismissNow()
      return
    }
    return () => clearHideTimer()
  }, [enabled])

  useEffect(() => {
    if (!target) return
    const onPointerDown = (e: PointerEvent) => {
      const el = e.target as Element | null
      if (
        el?.closest(
          '.commentQuickPill, mark[data-notes], mark[data-artifact-notes], .artifactImageMark',
        )
      ) {
        return
      }
      dismissNow()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismissNow()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [Boolean(target)])

  return {
    target,
    enterSource,
    leaveSource,
    clickSource,
    enterPill,
    leavePill,
    focusPill,
    blurPill,
    dismissNow,
  }
}

export function CommentQuickActions({
  anchor,
  busy = false,
  onPointerEnter,
  onPointerLeave,
  onFocusCapture,
  onBlurCapture,
  onEdit,
  onDelete,
}: {
  anchor: SelectionAnchor
  busy?: boolean
  onPointerEnter: () => void
  onPointerLeave: () => void
  onFocusCapture: () => void
  onBlurCapture: (nextFocused: EventTarget | null, pillEl: HTMLElement | null) => void
  onEdit: () => void
  onDelete: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 12, top: 12 })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const w = el.offsetWidth || 56
      const h = el.offsetHeight || 29
      const host = el.closest('.modal')?.getBoundingClientRect()
      const minX = Math.max(8, host ? Math.round(host.left + 8) : 8)
      const maxX = Math.max(
        minX,
        Math.min(
          window.innerWidth - w - 8,
          host ? Math.round(host.right - w - 8) : window.innerWidth - w - 8,
        ),
      )
      const maxBottom = host ? Math.min(window.innerHeight - 8, host.bottom - 8) : window.innerHeight - 8
      const minTop = host ? Math.max(8, host.top + 8) : 8
      if (anchor.placement === 'beside') {
        const rightSide = Math.round(anchor.endX + 5)
        const leftSide = Math.round(anchor.startX - w - 5)
        const left =
          rightSide + w <= maxX
            ? Math.max(minX, rightSide)
            : Math.max(minX, Math.min(maxX, leftSide))
        const centeredTop = Math.round((anchor.top + anchor.bottom - h) / 2)
        const top = Math.max(minTop, Math.min(Math.max(minTop, maxBottom - h), centeredTop))
        setPos({ left, top })
        return
      }
      const left = Math.min(maxX, Math.max(minX, Math.round(anchor.endX - w)))
      const below = Math.round(anchor.bottom + 4)
      const above = Math.round(anchor.top - h - 4)
      const top = below + h <= maxBottom ? below : Math.max(minTop, above)
      setPos({ left, top })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    window.addEventListener('resize', update)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [anchor.startX, anchor.endX, anchor.top, anchor.bottom, anchor.placement])

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={t('comment')}
      className="commentQuickPill"
      style={{ left: pos.left, top: pos.top }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onFocusCapture={onFocusCapture}
      onBlurCapture={(e) => onBlurCapture(e.relatedTarget, ref.current)}
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className="commentQuickBtn"
        disabled={busy}
        aria-label={t('edit_comment')}
        title={t('edit_comment')}
        onClick={onEdit}
      >
        <Pencil size={13.5} strokeWidth={2.05} />
      </button>
      <button
        type="button"
        className="commentQuickBtn danger"
        disabled={busy}
        aria-label={t('delete_comment')}
        title={t('delete_comment')}
        onClick={onDelete}
      >
        <Trash2 size={13.5} strokeWidth={2.05} />
      </button>
    </div>
  )
}

export function measureSelectionAnchor(s: Selection, r: Range): SelectionAnchor {
  const rects = Array.from(r.getClientRects()).filter((rc) => rc.width > 0 || rc.height > 0)
  const box = r.getBoundingClientRect()
  const first = rects[0] || box
  const last = rects[rects.length - 1] || box
  let backward = false
  if (s.anchorNode && s.focusNode) {
    if (s.anchorNode === s.focusNode) {
      backward = s.focusOffset < s.anchorOffset
    } else {
      const pos = s.anchorNode.compareDocumentPosition(s.focusNode)
      backward = Boolean(pos & Node.DOCUMENT_POSITION_PRECEDING)
    }
  }
  const target = backward ? first : last
  return {
    startX: first.left || box.left,
    endX: last.right || box.right || box.left,
    top: target.top || box.top,
    bottom: target.bottom || box.bottom,
    backward,
  }
}

export function useWideComments(container: { current: HTMLElement | null }, threshold = 660) {
  const [wide, setWide] = useState(false)
  const observedRef = useRef<{ el: HTMLElement | null; cleanup?: () => void }>({ el: null })
  useLayoutEffect(() => {
    const el = container.current
    if (observedRef.current.el === el) return
    observedRef.current.cleanup?.()
    if (!el) {
      observedRef.current = { el: null }
      return
    }
    const update = () => {
      const dockedWide =
        window.innerWidth >= 1820 &&
        window.innerHeight >= 560 &&
        Boolean(el.closest('.desk > section.artifactPane'))
      const next = dockedWide || el.getBoundingClientRect().width >= threshold
      setWide((prev) => (prev === next ? prev : next))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    window.addEventListener('resize', update)
    observedRef.current = {
      el,
      cleanup: () => {
        observer.disconnect()
        window.removeEventListener('resize', update)
      },
    }
  })
  useEffect(() => () => observedRef.current.cleanup?.(), [])
  return wide
}

export function useSettledSelection<T>(
  enabled: boolean,
  compute: () => T | undefined,
  onChange: (value: T | undefined) => void,
) {
  const computeRef = useRef(compute)
  computeRef.current = compute
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    if (!enabled) return
    let pointerDown = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }

    const schedule = (delayMs: number) => {
      clearTimer()
      timer = setTimeout(() => {
        timer = undefined
        if (pointerDown) return
        onChangeRef.current(computeRef.current())
      }, delayMs)
    }

    const onPointerDown = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.('.notePopover')) return
      pointerDown = true
      clearTimer()
      onChangeRef.current(undefined)
    }

    const onPointerUp = () => {
      if (!pointerDown) return
      pointerDown = false
      schedule(75)
    }

    const onSelectionChange = () => {
      const sel = window.getSelection()
      if (!sel || !sel.rangeCount || sel.isCollapsed) {
        clearTimer()
        onChangeRef.current(undefined)
        return
      }
      if (pointerDown) {
        clearTimer()
        return
      }
      schedule(150)
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerUp, true)
    document.addEventListener('pointercancel', onPointerUp, true)
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      clearTimer()
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      document.removeEventListener('pointercancel', onPointerUp, true)
      document.removeEventListener('selectionchange', onSelectionChange)
    }
  }, [enabled])
}

export async function copyTextToClipboard(text: string) {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return
    }
  } catch {}
  const el = document.createElement('textarea')
  el.value = text
  el.style.position = 'fixed'
  el.style.opacity = '0'
  ;(document.querySelector('dialog[open]') || document.body).append(el)
  el.select()
  document.execCommand('copy')
  el.remove()
}

export function FloatingSelectionPopover({
  anchor,
  writingQuote,
  focusKey,
  copyText,
  readonly = false,
  busy = false,
  error = '',
  value = '',
  onChange,
  onCancelPick,
  onStartComment,
  onCancelWrite,
  onSaveWrite,
}: {
  anchor: SelectionAnchor
  writingQuote?: string
  focusKey?: string | number
  copyText?: string
  readonly?: boolean
  busy?: boolean
  error?: string
  value?: string
  onChange?: (next: string) => void
  onCancelPick?: () => void
  onStartComment?: () => void
  onCancelWrite?: () => void
  onSaveWrite?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [copied, setCopied] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 12, top: 12 })
  const writing = writingQuote !== undefined
  const writerWidth = Math.min(window.innerWidth - 24, 362)

  useLayoutEffect(() => {
    if (!writing) return
    const el = textareaRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    const end = el.value.length
    el.setSelectionRange(end, end)
    el.scrollTop = el.scrollHeight
  }, [writing, focusKey])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const w = writing ? writerWidth : el.offsetWidth || 152
      const h = el.offsetHeight || (writing ? 234 : 42)
      const host = el.closest('.modal')?.getBoundingClientRect()
      const minX = Math.max(12, host ? Math.round(host.left + 10) : 12)
      const maxX = Math.max(
        minX,
        Math.min(
          window.innerWidth - w - 12,
          host ? Math.round(host.right - w - 10) : window.innerWidth - w - 12,
        ),
      )
      const idealLeft =
        anchor.placement === 'beside' || anchor.backward ? anchor.startX : anchor.endX - w
      const left = Math.min(maxX, Math.max(minX, idealLeft))
      const below = anchor.bottom + 9
      const above = anchor.top - h - 9
      let top: number
      if (anchor.backward) {
        top = above >= 12 ? above : below
      } else {
        top = below + h <= window.innerHeight - 12 ? below : above >= 12 ? above : below
      }
      setPos({
        left,
        top: Math.max(10, Math.min(window.innerHeight - h - 10, top)),
      })
    }
    update()
    const ro = new ResizeObserver(() => {
      // Keep the popover's top edge stationary while the user manually drags the textarea resize handle.
      if (writing && textareaRef.current?.style.height) return
      update()
    })
    ro.observe(el)
    window.addEventListener('resize', update)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [
    anchor.startX,
    anchor.endX,
    anchor.top,
    anchor.bottom,
    anchor.backward,
    anchor.placement,
    writing,
    writerWidth,
  ])

  return (
    <div
      ref={ref}
      className={'notePopover' + (writing ? ' writing' : '')}
      style={{
        width: writing ? writerWidth : undefined,
        maxHeight: writing ? Math.max(180, window.innerHeight - pos.top - 12) : undefined,
        top: pos.top,
        left: pos.left,
      }}
      onMouseDown={(e) => {
        if (!writing) e.preventDefault()
      }}
    >
      {writing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            onSaveWrite?.()
          }}
        >
          <blockquote>{writingQuote}</blockquote>
          <textarea
            ref={textareaRef}
            value={value}
            disabled={busy}
            onChange={(e) => onChange?.(e.target.value)}
            maxLength={4000}
            placeholder={t('write_comment')}
            aria-label={t('write_comment')}
            onKeyDown={(e) => {
              if (isCommentSubmitEnter(e)) {
                e.preventDefault()
                onSaveWrite?.()
                return
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                onCancelWrite?.()
              }
            }}
          />
          {error && <p role="alert">{error}</p>}
          <div className="noteActions">
            <span className="noteKeyHint">{t('new_line')}</span>
            <button type="button" disabled={busy} onClick={onCancelWrite}>
              {t('cancel')}
            </button>
            <button className="primary" disabled={busy || !value.trim()}>
              {busy ? t('saving') : t('save_comment')}
            </button>
          </div>
        </form>
      ) : (
        <>
          {copyText !== undefined && (
            <button
              type="button"
              className="floatActionBtn"
              onClick={async () => {
                await copyTextToClipboard(copyText)
                setCopied(true)
                setTimeout(() => setCopied(false), 1100)
              }}
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
              <span>{t('copy')}</span>
            </button>
          )}
          {onCancelPick && (
            <button type="button" className="floatActionBtn" onClick={onCancelPick}>
              <X size={15} />
              <span>{t('cancel')}</span>
            </button>
          )}
          {!readonly && onStartComment && (
            <button type="button" className="floatActionBtn" onClick={onStartComment}>
              <MessageSquareText size={15} />
              <span>{t('comment')}</span>
            </button>
          )}
        </>
      )}
    </div>
  )
}

type PickRange = {
  start: number
  end: number
  quote: string
  visible: string
  anchor: SelectionAnchor
  key: string
}
function selection(root: HTMLElement, body: string): PickRange | undefined {
  const s = window.getSelection()
  if (!s?.rangeCount || s.isCollapsed || !s.toString().trim()) return
  const r = s.getRangeAt(0)
  if (!root.contains(r.commonAncestorContainer)) return
  const spans = Array.from(root.querySelectorAll<HTMLElement>('[data-source]')).filter((el) =>
    r.intersectsNode(el.firstChild!),
  )
  if (!spans.length) return
  const first = spans[0],
    last = spans[spans.length - 1]
  const start =
    Number(first.dataset.source) + (r.startContainer === first.firstChild ? r.startOffset : 0)
  const end =
    Number(last.dataset.source) +
    (r.endContainer === last.firstChild ? r.endOffset : last.textContent!.length)
  if (start >= end || !body.slice(start, end).trim()) return
  return {
    start,
    end,
    quote: body.slice(start, end),
    visible: s.toString(),
    anchor: measureSelectionAnchor(s, r),
    key: nonce(),
  }
}

export function Reader({
  message: m,
  backend,
  endpoint,
  readonly,
  close,
  update,
  queued,
  queue,
  detach,
  initial,
  children,
  artifactRoomId,
  onOpenArtifact,
  presentation = 'modal',
  expanded = false,
  onToggleExpand,
  onBack,
  backTitle,
  pinned = false,
  onTogglePin,
  initialMode,
  onModeChange,
}: {
  message: Message
  backend: Backend
  endpoint: string
  readonly: boolean
  close: () => void
  update: (comments: Note[]) => void
  queued: Note[]
  queue: (n: Note) => void
  detach: (n: Note) => void
  initial?: number[]
  children: React.ReactNode
  artifactRoomId?: string
  onOpenArtifact?: (target: import('./MessageBody').LocalArtifactHref) => void
  presentation?: 'pane' | 'modal'
  expanded?: boolean
  onToggleExpand?: () => void
  onBack?: () => void
  backTitle?: string
  pinned?: boolean
  onTogglePin?: () => void
  initialMode?: 'preview' | 'source'
  onModeChange?: (mode: 'preview' | 'source') => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const wide = useWideComments(contentRef)
  const keepScrollRef = useRef<number | null>(null)
  const [raw, setRaw] = useState(initialMode === 'source')
  const [infoOpen, setInfoOpen] = useState(false)
  const [selected, setSelected] = useState<PickRange>()
  const [writing, setWriting] = useState<PickRange>()
  const [editingNote, setEditingNote] = useState<{ note: Note; anchor: SelectionAnchor }>()
  const [view, setView] = useState<number[]>()
  const [activeNoteId, setActiveNoteId] = useState<number>()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarFocusY, setSidebarFocusY] = useState<number>()
  const [editRequest, setEditRequest] = useState<{ id: number; token: number }>()
  // Open the child dialog only after the reader has entered the top layer.
  useEffect(() => {
    setView(initial)
    if (initial?.length) setActiveNoteId(initial[0])
  }, [initial])
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const messageNotes = useMemo(
    () => (m.comments ?? []).filter((note) => !note.target_path),
    [m.comments],
  )
  const orderedMessageNotes = useMemo(
    () => [...messageNotes].sort((a, b) => a.start - b.start || a.end - b.end || a.id - b.id),
    [messageNotes],
  )
  const showSidebar = wide && (messageNotes.length > 0 || Boolean(writing)) && sidebarOpen
  const activeMarkId = writing ? 0 : editingNote ? editingNote.note.id : activeNoteId
  const writingIndex = writing
    ? orderedMessageNotes.findIndex((note) => note.start > writing.start)
    : -1
  const draftIndex = writingIndex < 0 ? orderedMessageNotes.length : writingIndex
  const marks = useMemo(
    () => (writing ? [...messageNotes, { ...writing, id: 0 }] : messageNotes),
    [messageNotes, writing],
  )
  const railScrollSyncRef = useRef<((scrollTop: number) => void) | null>(null)
  const [readerSpatial, setReaderSpatial] = useState<{
    anchors: Record<number, number>
    draftAnchor?: number
    scrollHeight: number
  }>({ anchors: {}, scrollHeight: 0 })
  useLayoutEffect(() => {
    if (!showSidebar) return
    const stageEl = scrollRef.current
    const markEl = root.current
    if (!stageEl || !markEl) return
    const update = () => {
      const measured = measureMarkDocAnchors(stageEl, markEl, 'data-notes')
      let draftAnchor = measured.draftAnchor
      if (writing && draftAnchor === undefined) {
        const sr = stageEl.getBoundingClientRect()
        draftAnchor = Math.max(0, Math.round(writing.anchor.top - sr.top + stageEl.scrollTop))
      }
      setReaderSpatial((prev) =>
        sameAnchorMap(prev.anchors, measured.anchors) &&
        prev.draftAnchor === draftAnchor &&
        Math.abs(prev.scrollHeight - measured.scrollHeight) <= 1
          ? prev
          : {
              anchors: measured.anchors,
              draftAnchor,
              scrollHeight: measured.scrollHeight,
            },
      )
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(markEl)
    ro.observe(stageEl)
    return () => ro.disconnect()
  }, [showSidebar, raw, m.body, marks, Boolean(writing)])
  const readerSpatialLayout = useMemo<NoteSpatialLayout>(
    () => ({
      getStageEl: () => scrollRef.current,
      getScrollTop: () => scrollRef.current?.scrollTop ?? 0,
      anchors: readerSpatial.anchors,
      draftAnchor: readerSpatial.draftAnchor,
      stageScrollHeight: readerSpatial.scrollHeight,
      syncRef: railScrollSyncRef,
    }),
    [readerSpatial],
  )
  const quickTarget = useCommentQuickTarget(!readonly && !writing && !editingNote && !selected && !view)
  useEffect(() => {
    if (activeNoteId === undefined) return
    const frame = requestAnimationFrame(() => {
      const mark = root.current?.querySelector<HTMLElement>('mark[data-notes].active, mark[data-notes]')
      if (mark) mark.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [activeNoteId, raw, messageNotes])
  function openComment(id: number, focusY?: number) {
    setActiveNoteId(id)
    setSidebarFocusY(focusY)
    quickTarget.dismissNow()
    if (wide && messageNotes.length > 0) {
      setSidebarOpen(true)
      setView(undefined)
    } else {
      setView([])
    }
  }
  function selectSidebarNote(note: Note) {
    setActiveNoteId(note.id)
    setSidebarFocusY(undefined)
    quickTarget.dismissNow()
  }
  const hoveredNote = useMemo(
    () =>
      quickTarget.target
        ? messageNotes.find((n) => n.id === quickTarget.target!.noteId)
        : undefined,
    [messageNotes, quickTarget.target],
  )
  useSettledSelection(
    !writing && !editingNote && !view,
    () => (root.current ? selection(root.current, m.body) : undefined),
    (next) => {
      if (next) quickTarget.dismissNow()
      setSelected(next)
    },
  )
  useLayoutEffect(() => {
    if (keepScrollRef.current !== null && scrollRef.current) {
      scrollRef.current.scrollTop = keepScrollRef.current
      keepScrollRef.current = null
    }
  })
  function rememberScroll() {
    if (scrollRef.current) keepScrollRef.current = scrollRef.current.scrollTop
  }
  function cancel() {
    rememberScroll()
    setWriting(undefined)
    setEditingNote(undefined)
    setEditRequest(undefined)
    setSelected(undefined)
    setValue('')
    setError('')
  }
  async function editComment(target: Note, nextText: string) {
    rememberScroll()
    const updated = await api<Note>(backend, endpoint + '/comments/update', {
      id: target.id,
      text: nextText,
    })
    rememberScroll()
    update((m.comments ?? []).map((x) => (x.id === updated.id ? updated : x)))
    queue(updated)
  }
  async function save() {
    if ((!writing && !editingNote) || !value.trim() || busy) return
    rememberScroll()
    setBusy(true)
    setError('')
    try {
      if (editingNote) {
        await editComment(editingNote.note, value.trim())
        cancel()
        return
      }
      const { start, end, quote, key } = writing!
      const note = await api<Note>(backend, endpoint + '/comments', {
        message_id: m.id,
        start,
        end,
        quote,
        text: value.trim(),
        key,
      })
      rememberScroll()
      update([...(m.comments ?? []).filter((x) => x.id !== note.id), note])
      queue(note)
      cancel()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function remove(note: Note) {
    rememberScroll()
    await api(backend, endpoint + '/comments/delete', { id: note.id })
    rememberScroll()
    update((m.comments ?? []).filter((n) => n.id !== note.id))
    if (activeNoteId === note.id) setActiveNoteId(undefined)
    detach(note)
  }
  async function quickRemove(note: Note) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await remove(note)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const activePick = editingNote
    ? {
        anchor: editingNote.anchor,
        visible: editingNote.note.quote,
      }
    : (writing ?? selected)
  const notes = messageNotes.filter((n) => !view?.length || view.includes(n.id))
  const titleText = label[m.from] + ' · ' + t('message_number', m.id)
  const expandButton = onToggleExpand ? (
    <button
      type="button"
      className="icon"
      aria-label={expanded ? t('artifact_dock') : t('artifact_expand')}
      title={expanded ? t('artifact_dock') : t('artifact_expand')}
      onClick={onToggleExpand}
    >
      {expanded ? <Minimize2 /> : <Maximize2 />}
    </button>
  ) : undefined
  const readerMenuItems: InspectorMenuItem[] = []
  if (onTogglePin) {
    readerMenuItems.push({
      label: pinned ? t('unpin') : t('pin'),
      icon: pinned ? (
        <PinOff size={15} aria-hidden="true" />
      ) : (
        <Pin size={15} aria-hidden="true" />
      ),
      onClick: onTogglePin,
    })
  }
  if (m.body) {
    readerMenuItems.push(
      {
        label: raw ? t('view_rendered_message') : t('view_raw_message'),
        icon: raw ? <Eye size={15} aria-hidden="true" /> : <Code2 size={15} aria-hidden="true" />,
        disabled: !!writing,
        onClick: () => {
          const next = !raw
          setRaw(next)
          setSelected(undefined)
          onModeChange?.(next ? 'source' : 'preview')
        },
      },
      {
        label: t('copy_full_message'),
        icon: <Copy size={15} aria-hidden="true" />,
        onClick: () => void copyTextToClipboard(m.body),
      },
    )
  }
  const headerNode = (
    <InspectorHeader
      title={titleText}
      preferMiddle={false}
      infoAddress={`${label[m.from]} → ${label[m.to]} · ${t('message_number', m.id)}`}
      infoCopyValue={m.body || titleText}
      infoMeta={new Date(m.time).toLocaleString(locale)}
      infoOpen={infoOpen}
      onToggleInfo={() => setInfoOpen((v) => !v)}
      onCloseInfo={() => setInfoOpen(false)}
      menuItems={readerMenuItems}
      onBack={
        onBack
          ? () => {
              if (busy) return
              if (writing) cancel()
              onBack()
            }
          : undefined
      }
      backTitle={backTitle}
      expandButton={expandButton}
      onClose={() => {
        if (busy) return
        close()
      }}
    />
  )
  const content = (
    <>
      <div className={'inspectorContent' + (showSidebar ? ' withSidebar' : '')} ref={contentRef}>
        <div className="readerStage">
        <div
          className="readerScroll"
          ref={scrollRef}
          onScroll={(e) => {
            railScrollSyncRef.current?.(e.currentTarget.scrollTop)
            setSelected(undefined)
            quickTarget.dismissNow()
          }}
        >
          {children}
          <div
            className="markdown"
            ref={root}
            onPointerMove={(e) => {
              if (readonly || writing || editingNote || selected || view || e.buttons !== 0) return
              const mark = (e.target as Element).closest<HTMLElement>('mark[data-notes]')
              const ids = mark ? notesAt(mark) : undefined
              if (mark && ids?.length) {
                const targetId = ids[ids.length - 1]
                quickTarget.enterSource(
                  targetId,
                  measureNoteMarksAnchor(root.current, 'data-notes', targetId, mark),
                )
              } else {
                quickTarget.leaveSource()
              }
            }}
            onPointerLeave={() => quickTarget.leaveSource()}
            onClick={(e) => {
              const mark = (e.target as Element).closest<HTMLElement>('mark[data-notes]')
              const ids = mark ? notesAt(mark) : undefined
              if (mark && ids?.length && !writing && !editingNote && window.getSelection()?.isCollapsed) {
                e.preventDefault()
                openComment(ids[0], e.clientY)
              }
            }}
          >
            <MessageBody
              text={m.body}
              marks={marks}
              activeNoteId={activeMarkId}
              raw={raw}
              artifactBackend={backend}
              artifactRoomId={artifactRoomId}
              artifactSender={m.from}
              onOpenArtifact={onOpenArtifact}
            />
          </div>
        </div>
        <InspectorFloatDock
          showComment={messageNotes.length > 0}
          commentCount={messageNotes.length}
          onOpenComments={() => {
            if (wide && messageNotes.length > 0) {
              setSidebarOpen(true)
              setView(undefined)
            } else {
              setView([])
            }
          }}
        />
      </div>
        {showSidebar && (
          <NoteList
            inline
            title={t('comments_panel')}
            notes={orderedMessageNotes}
            activeId={activeNoteId}
            onSelect={selectSidebarNote}
            focusY={sidebarFocusY}
            close={() => setSidebarOpen(false)}
            remove={readonly ? undefined : remove}
            edit={readonly ? undefined : editComment}
            attach={readonly ? undefined : queue}
            pending={queued}
            editRequest={editRequest}
            onConsumeEditRequest={() => setEditRequest(undefined)}
            spatialLayout={readerSpatialLayout}
            draft={
              wide && writing
                ? {
                    quote: writing.visible || writing.quote,
                    value,
                    busy,
                    error,
                    onChange: setValue,
                    onSave: () => void save(),
                    onCancel: cancel,
                  }
                : undefined
            }
            draftIndex={draftIndex}
          />
        )}
      </div>
      {hoveredNote && quickTarget.target && !activePick && (
        <CommentQuickActions
          anchor={quickTarget.target.anchor}
          busy={busy}
          onPointerEnter={quickTarget.enterPill}
          onPointerLeave={quickTarget.leavePill}
          onFocusCapture={quickTarget.focusPill}
          onBlurCapture={quickTarget.blurPill}
          onEdit={() => {
            rememberScroll()
            const anchor = quickTarget.target!.anchor
            quickTarget.dismissNow()
            if (wide) {
              setActiveNoteId(hoveredNote.id)
              setSidebarOpen(true)
              setView(undefined)
              setSidebarFocusY(anchor.top)
              setEditRequest((previous) => ({
                id: hoveredNote.id,
                token: (previous?.token ?? 0) + 1,
              }))
              return
            }
            setSelected(undefined)
            setWriting(undefined)
            setEditingNote({ note: hoveredNote, anchor })
            setValue(hoveredNote.text)
            setError('')
          }}
          onDelete={() => {
            const toDelete = hoveredNote
            quickTarget.dismissNow()
            void quickRemove(toDelete)
          }}
        />
      )}
      {error && !activePick && <p role="alert">{error}</p>}
      {activePick && !(wide && writing) && (
        <FloatingSelectionPopover
          anchor={activePick.anchor}
          writingQuote={editingNote ? editingNote.note.quote : writing?.visible}
          focusKey={editingNote ? `edit-${editingNote.note.id}` : writing ? 'new' : undefined}
          copyText={!editingNote ? activePick.visible : undefined}
          readonly={readonly}
          busy={busy}
          error={error}
          value={value}
          onChange={setValue}
          onStartComment={() => {
            if (selected) {
              rememberScroll()
              setWriting(selected)
              setValue('')
              if (wide) {
                setSidebarOpen(true)
                setView(undefined)
                setSidebarFocusY(selected.anchor.top)
              }
              window.getSelection()?.removeAllRanges()
            }
          }}
          onCancelWrite={cancel}
          onSaveWrite={() => void save()}
        />
      )}
      {view && !showSidebar && (
        <NoteList
          title={t('message_comments')}
          notes={notes}
          activeId={activeNoteId}
          onSelect={(note) => setActiveNoteId(note.id)}
          close={() => setView(undefined)}
          remove={readonly ? undefined : remove}
          edit={readonly ? undefined : editComment}
          attach={readonly ? undefined : queue}
          pending={queued}
        />
      )}
    </>
  )

  if (presentation === 'pane') {
    return (
      <section
        className="artifactPane messageReader"
        aria-label={titleText}
        onKeyDown={(event) => {
          if (
            event.key === 'Escape' &&
            !writing &&
            !editingNote &&
            !view &&
            !infoOpen &&
            !document.querySelector('dialog[open]')
          ) {
            event.stopPropagation()
            close()
          }
        }}
      >
        <div className="modal">
          {headerNode}
          {content}
        </div>
      </section>
    )
  }

  return (
    <Modal
      title={titleText}
      close={() => {
        if (busy) return
        if (writing || editingNote) cancel()
        else close()
      }}
      wide
      className="messageReader"
      customHeader={headerNode}
    >
      {content}
    </Modal>
  )
}
