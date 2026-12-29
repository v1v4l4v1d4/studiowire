import { t, commentsLabel } from './i18n'
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math-extended'
import katex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import './artifacts.css'
import {
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Maximize2,
  Minimize2,
  Music,
  Pin,
  PinOff,
  RefreshCw,
} from 'lucide-react'
import {
  api,
  apiBlob,
  CopyText,
  Modal,
  nonce,
  type Artifact,
  type ArtifactTarget,
  type Backend,
  type Note,
  type PinRequest,
  type Room,
} from './shared'
import {
  CommentQuickActions,
  copyTextToClipboard,
  FloatingSelectionPopover,
  InspectorFloatDock,
  InspectorHeader,
  measureElementAnchor,
  measureMarkDocAnchors,
  measureNoteMarksAnchor,
  measureSelectionAnchor,
  NoteList,
  revealStageElementIfNeeded,
  sameAnchorMap,
  useCommentQuickTarget,
  useWideComments,
  useSettledSelection,
  type InspectorMenuItem,
  type NoteSpatialLayout,
  type SelectionAnchor,
} from './Comments'
import { InlineArtifactImage, MediaContext } from './Media'
import { artifactPinRequest } from './Pins'
import {
  isLocalhostPreviewUrl,
  markdownUrlTransform,
  parseLocalArtifactHref,
  prepareMarkdown,
  rehypeMarkdownMarks,
  remarkAutoLinks,
  type LocalArtifactHref,
  type MarkRange,
  type QuoteMark,
} from './MessageBody'

type DraftPick = {
  kind: string
  start: number
  end: number
  quote: string
  visible: string
  meta?: string
  anchor: SelectionAnchor
  isRegion?: boolean
}

type ImageRegion = { x: number; y: number; w: number; h: number }

type SourceRange = { id: number; start: number; end: number }

type FrameOrderItem = { id: number; y: number; x: number }

function sameFrameOrder(a: FrameOrderItem[], b: FrameOrderItem[]) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].y !== b[i].y || a[i].x !== b[i].x) return false
  }
  return true
}

function sameNumberArray(a: number[], b: number[]) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function clamp01(value: number) {
  return Math.max(0, Math.min(1, value))
}

function round5(value: number) {
  return Math.round(value * 100000) / 100000
}

function parseMeta(raw?: string): any {
  if (!raw) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

function isArtifactRegionNote(note: Note, kind?: string) {
  const meta = parseMeta(note.target_meta) || {}
  if (meta.mode === 'whole' || meta.mode === 'preview') return false
  if (kind === 'image') {
    const whole = meta.x === 0 && meta.y === 0 && meta.w >= 0.999 && meta.h >= 0.999
    return typeof meta.x === 'number' && typeof meta.w === 'number' && meta.w > 0 && !whole
  }
  return kind === 'html' || kind === 'url' ? meta.mode === 'region' || meta.element === true : false
}

function sortedArtifactNotes(
  artifact: Artifact | undefined,
  frameOrder: { id: number; y: number; x: number }[],
  knownOrder?: ReadonlyMap<number, { y: number; x: number }>,
) {
  if (!artifact) return []
  const orderMap = new Map(frameOrder.map((item, index) => [item.id, index]))
  const rank = (note: Note) => {
    const meta = parseMeta(note.target_meta) || {}
    const whole = meta.mode === 'whole' || meta.mode === 'preview' ? 1 : 0
    const known = knownOrder?.get(note.id)
    return {
      whole,
      order: orderMap.get(note.id),
      knownY: known?.y,
      knownX: known?.x,
      y: typeof meta.y === 'number' && Number.isFinite(meta.y) ? meta.y : Number.MAX_SAFE_INTEGER,
      x: typeof meta.x === 'number' && Number.isFinite(meta.x) ? meta.x : Number.MAX_SAFE_INTEGER,
      time: typeof meta.time === 'number' && Number.isFinite(meta.time) ? meta.time : Number.MAX_SAFE_INTEGER,
      start: note.start,
      id: note.id,
    }
  }
  return [...artifact.comments].sort((a, b) => {
    const ra = rank(a),
      rb = rank(b)
    if (ra.whole !== rb.whole) return ra.whole - rb.whole
    if (
      (artifact.kind === 'html' || artifact.kind === 'url') &&
      (ra.order !== undefined || rb.order !== undefined)
    ) {
      return (ra.order ?? Number.MAX_SAFE_INTEGER) - (rb.order ?? Number.MAX_SAFE_INTEGER)
    }
    if (
      (artifact.kind === 'html' || artifact.kind === 'url') &&
      (ra.knownY !== undefined || rb.knownY !== undefined)
    ) {
      return (
        (ra.knownY ?? Number.MAX_SAFE_INTEGER) - (rb.knownY ?? Number.MAX_SAFE_INTEGER) ||
        (ra.knownX ?? Number.MAX_SAFE_INTEGER) - (rb.knownX ?? Number.MAX_SAFE_INTEGER) ||
        ra.id - rb.id
      )
    }
    if (artifact.kind === 'image' && (ra.y !== rb.y || ra.x !== rb.x)) {
      return ra.y - rb.y || ra.x - rb.x
    }
    if (artifact.kind === 'video' && ra.time !== rb.time) return ra.time - rb.time
    if (ra.start !== rb.start) return ra.start - rb.start
    if (ra.y !== rb.y) return ra.y - rb.y
    if (ra.x !== rb.x) return ra.x - rb.x
    return ra.id - rb.id
  })
}

function artifactRegionNumbers(
  artifact: Artifact | undefined,
  frameOrder: { id: number; y: number; x: number }[],
  knownOrder?: ReadonlyMap<number, { y: number; x: number }>,
) {
  const map: Record<number, number> = {}
  let next = 0
  for (const note of sortedArtifactNotes(artifact, frameOrder, knownOrder)) {
    if (isArtifactRegionNote(note, artifact?.kind)) map[note.id] = ++next
  }
  return map
}

function extractHtmlTitle(raw?: string): string {
  if (!raw) return ''
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw)
  if (!m) return ''
  return m[1]
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

function fileName(path: string) {
  if (/^https?:\/\//i.test(path)) {
    return path.replace(/^https?:\/\//i, '').replace(/\/$/, '') || path
  }
  return path.split(/[\\/]/).pop() || path
}

function resolveSiblingPath(baseFile: string, targetPath: string) {
  if (
    targetPath.startsWith('/') ||
    targetPath.startsWith('~/') ||
    /^https?:\/\//i.test(targetPath) ||
    /^https?:\/\//i.test(baseFile)
  ) {
    return targetPath
  }
  const slash = baseFile.lastIndexOf('/')
  if (slash < 0) return targetPath
  return baseFile.slice(0, slash + 1) + targetPath
}

function resolvePreviewIframeUrl(backend: Backend, previewPath?: string): string {
  if (!previewPath) return ''
  const hubMatch = /^(.*)\/hub\/nodes\/([^/]+)$/.exec(backend.url)
  if (hubMatch) {
    const prefix = hubMatch[1]
    const nodeId = hubMatch[2]
    const rest = previewPath.replace(/^preview\//, '')
    return `${prefix}/hub/preview/${nodeId}/${rest}`
  }
  return `${backend.url}/api/${previewPath}`
}

function resolveOpenTabUrl(backend: Backend, artifact: Artifact, previewSrc: string): string {
  if (typeof window !== 'undefined' && !backend.url.includes('/hub/nodes/')) {
    try {
      const b = new URL(backend.url || window.location.origin, window.location.origin)
      const isLoop = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]'
      if (isLoop(window.location.hostname.toLowerCase()) && isLoop(b.hostname.toLowerCase())) {
        return artifact.path
      }
    } catch {}
  }
  return previewSrc || artifact.path
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

function formatTimestamp(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds))
  const minutes = Math.floor(safe / 60)
  const secs = safe % 60
  return String(minutes).padStart(2, '0') + ':' + String(secs).padStart(2, '0')
}

function sourcePieces(text: string, offset: number, marks: SourceRange[], activeNoteId?: number) {
  if (!text.length) return null
  const stops = new Set([offset, offset + text.length])
  const relevant = marks.filter((c) => c.start < offset + text.length && c.end > offset)
  for (const mark of relevant) {
    stops.add(Math.max(offset, mark.start))
    stops.add(Math.min(offset + text.length, mark.end))
  }
  const sorted = [...stops].sort((a, b) => a - b)
  return sorted.slice(1).map((end, index) => {
    const start = sorted[index]
    const ids = relevant
      .filter((mark) => mark.start <= start && mark.end > start)
      .map((mark) => mark.id)
    const value = text.slice(start - offset, end - offset)
    return ids.length ? (
      <mark
        key={start}
        data-artifact-source={start}
        data-artifact-notes={ids.join(' ')}
        className={'artifactMark' + (activeNoteId !== undefined && ids.includes(activeNoteId) ? ' active' : '')}
      >
        {value}
      </mark>
    ) : (
      <span key={start} data-artifact-source={start}>
        {value}
      </span>
    )
  })
}

function ArtifactSource({
  content,
  kind,
  comments,
  targetLine,
  targetEndLine,
  rootRef,
  readonly = false,
  onOpenNotes,
  onHoverMark,
  onLeaveMark,
  onClickMark,
  onScrollClear,
  activeNoteId,
}: {
  content: string
  kind: string
  comments: Note[]
  targetLine?: number
  targetEndLine?: number
  rootRef: RefObject<HTMLDivElement | null>
  readonly?: boolean
  onOpenNotes: (ids: number[]) => void
  onHoverMark?: (noteId: number, anchor: SelectionAnchor) => void
  onLeaveMark?: () => void
  onClickMark?: (noteId: number, anchor: SelectionAnchor) => void
  onScrollClear?: () => void
  activeNoteId?: number
}) {
  const lines = useMemo(() => {
    const out: { text: string; offset: number; no: number }[] = []
    let offset = 0
    content.split('\n').forEach((text, index) => {
      out.push({ text, offset, no: index + 1 })
      offset += text.length + 1
    })
    return out
  }, [content])
  const marks = useMemo<SourceRange[]>(
    () =>
      comments
        .filter(
          (c) =>
            c.target_kind === kind &&
            c.target_path &&
            c.start >= 0 &&
            c.end > c.start,
        )
        .map((c) => ({ id: c.id, start: c.start, end: c.end })),
    [comments, kind],
  )
  const jumpedTargetRef = useRef('')
  useEffect(() => {
    if (!targetLine || !rootRef.current) return
    const jumpKey = `${kind}:${targetLine}:${content.length}`
    if (jumpedTargetRef.current === jumpKey) return
    jumpedTargetRef.current = jumpKey
    const frame = requestAnimationFrame(() => {
      const root = rootRef.current
      if (!root) return
      const target = root.querySelector<HTMLElement>(`#artifact-line-${targetLine}`)
      if (!target) return
      const rootRect = root.getBoundingClientRect()
      const rect = target.getBoundingClientRect()
      root.scrollTop += rect.top - rootRect.top - rootRect.height / 2 + rect.height / 2
    })
    return () => cancelAnimationFrame(frame)
  }, [targetLine, content, kind, rootRef])
  const lastTarget = targetEndLine && targetEndLine >= (targetLine ?? 0) ? targetEndLine : targetLine
  return (
    <div
      className="artifactSource"
      ref={rootRef}
      tabIndex={0}
      role="region"
      aria-label={t('artifact_source')}
      onScroll={onScrollClear}
      onPointerMove={(event) => {
        if (readonly || event.buttons !== 0) return
        const mark = (event.target as Element).closest<HTMLElement>('mark[data-artifact-notes]')
        const ids = mark?.dataset.artifactNotes
          ?.split(' ')
          .map(Number)
          .filter((id) => id > 0)
        if (mark && ids?.length) {
          const targetId = ids[ids.length - 1]
          onHoverMark?.(
            targetId,
            measureNoteMarksAnchor(rootRef.current, 'data-artifact-notes', targetId, mark),
          )
        } else {
          onLeaveMark?.()
        }
      }}
      onPointerLeave={() => onLeaveMark?.()}
      onClick={(event) => {
        const mark = (event.target as Element).closest<HTMLElement>('mark[data-artifact-notes]')
        const ids = mark?.dataset.artifactNotes
          ?.split(' ')
          .map(Number)
          .filter((id) => id > 0)
        if (mark && ids?.length && window.getSelection()?.isCollapsed) {
          event.preventDefault()
          if (!onClickMark) {
            onOpenNotes(ids)
          } else {
            onClickMark(
              ids[0],
              measureNoteMarksAnchor(rootRef.current, 'data-artifact-notes', ids[0], mark),
            )
          }
        }
      }}
    >
      <div className="artifactSourceInner">
        {lines.map((line) => (
          <div
            id={`artifact-line-${line.no}`}
            key={line.no}
            className={
              'artifactLine' +
              (targetLine && line.no >= targetLine && line.no <= (lastTarget ?? targetLine)
                ? ' target'
                : '')
            }
          >
            <span className="artifactLineNo" aria-hidden="true">
              {line.no}
            </span>
            <span className="artifactLineText">
              {sourcePieces(line.text, line.offset, marks, activeNoteId)}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function sourceSelection(root: HTMLElement, content: string): Omit<DraftPick, 'kind'> | undefined {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const visible = selection.toString()
  if (!visible.trim()) return
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-artifact-source]')).filter(
    (el) => el.firstChild && range.intersectsNode(el.firstChild),
  )
  while (
    nodes.length > 1 &&
    range.startContainer === nodes[0].firstChild &&
    range.startOffset >= (nodes[0].firstChild.textContent?.length ?? 0)
  ) {
    nodes.shift()
  }
  while (
    nodes.length > 1 &&
    range.endContainer === nodes[nodes.length - 1].firstChild &&
    range.endOffset === 0
  ) {
    nodes.pop()
  }
  if (!nodes.length) return
  const first = nodes[0]
  const last = nodes[nodes.length - 1]
  const start =
    Number(first.dataset.artifactSource) +
    (range.startContainer === first.firstChild ? range.startOffset : 0)
  const end =
    Number(last.dataset.artifactSource) +
    (range.endContainer === last.firstChild ? range.endOffset : last.textContent!.length)
  if (start < 0 || end <= start || end > content.length) return
  const quote = content.slice(start, end)
  if (!quote.trim()) return
  return { start, end, quote, visible, anchor: measureSelectionAnchor(selection, range) }
}

function defaultStageAnchor(el: HTMLElement | null): SelectionAnchor {
  const box = el?.getBoundingClientRect()
  if (!box) {
    const cx = Math.round(window.innerWidth * 0.72)
    const cy = Math.round(window.innerHeight * 0.36)
    return { startX: cx - 120, endX: cx, top: cy, bottom: cy + 8 }
  }
  return {
    startX: box.left + 16,
    endX: box.right - 16,
    top: box.top + 16,
    bottom: box.top + 48,
  }
}

export function ArtifactViewer({
  request,
  backend,
  room,
  readonly,
  queued,
  queue,
  detach,
  onClose,
  onChanged,
  onNavigate,
  presentation = 'modal',
  expanded = false,
  onToggleExpand,
  onBack,
  backTitle,
  initialMode,
  onModeChange,
  onPinToggle,
}: {
  request: ArtifactTarget
  backend: Backend
  room: Room
  readonly: boolean
  queued: Note[]
  queue: (note: Note) => void
  detach: (note: Note) => void
  onClose: () => void
  onChanged: () => void
  onNavigate?: (target: LocalArtifactHref) => void
  presentation?: 'pane' | 'modal'
  expanded?: boolean
  onToggleExpand?: () => void
  onBack?: () => void
  backTitle?: string
  initialMode?: 'preview' | 'source'
  onModeChange?: (mode: 'preview' | 'source') => void
  onPinToggle?: (request: PinRequest, unpinId?: number) => void
}) {
  const cache = useContext(MediaContext)
  const [artifact, setArtifact] = useState<Artifact>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [retry, setRetry] = useState(0)
  const [mode, setMode] = useState<'preview' | 'source'>(initialMode ?? 'preview')
  const [regionMode, setRegionMode] = useState(false)
  const [pick, setPick] = useState<DraftPick>()
  const [draft, setDraft] = useState<DraftPick>()
  const [editingNote, setEditingNote] = useState<{ note: Note; anchor: SelectionAnchor }>()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useState<number[]>()
  const [activeNoteId, setActiveNoteId] = useState<number>()
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarFocusY, setSidebarFocusY] = useState<number>()
  const [editRequest, setEditRequest] = useState<{ id: number; token: number }>()
  const [frameOrder, setFrameOrder] = useState<FrameOrderItem[]>([])
  const knownFrameOrderRef = useRef<Map<number, { y: number; x: number }>>(new Map())
  const [frameDraftY, setFrameDraftY] = useState<number | undefined>(undefined)
  const [frameDocHeight, setFrameDocHeight] = useState(0)
  const frameScrollTopRef = useRef(0)
  const railScrollSyncRef = useRef<((scrollTop: number) => void) | null>(null)
  const [domSpatial, setDomSpatial] = useState<{
    anchors: Record<number, number>
    draftAnchor?: number
    scrollHeight: number
  }>({ anchors: {}, scrollHeight: 0 })
  const [frameVisibleState, setFrameVisibleState] = useState<{
    visibleIds: number[]
    markIds: number[]
  }>()
  const [frameEpoch, setFrameEpoch] = useState(0)
  const [frameReload, setFrameReload] = useState(0)
  const [frameBootSrc, setFrameBootSrc] = useState('')
  const [subNavigated, setSubNavigated] = useState(false)
  const [pageTitle, setPageTitle] = useState('')
  const [infoOpen, setInfoOpen] = useState(false)
  const [imageDragging, setImageDragging] = useState(false)
  const thumbApiPath = useMemo(
    () =>
      request.mediaId
        ? 'media/' + request.mediaId + '?thumb=1'
        : isLocalhostPreviewUrl(request.path)
          ? ''
          : `rooms/${room.id}/artifact?path=${encodeURIComponent(request.path)}&sender=${encodeURIComponent(request.sender || '')}&raw=1&thumb=1`,
    [request.mediaId, request.path, request.sender, room.id],
  )
  const [thumbSrc, setThumbSrc] = useState(() =>
    cache && thumbApiPath ? cache.peekUrl(backend, thumbApiPath) || '' : '',
  )
  const [imageSrc, setImageSrc] = useState('')
  const [imageFailed, setImageFailed] = useState(false)
  const [imageRegion, setImageRegion] = useState<ImageRegion>()
  const [imageZoom, setImageZoom] = useState(1)
  const [imagePan, setImagePan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [imagePanning, setImagePanning] = useState(false)
  const [videoSrc, setVideoSrc] = useState('')
  const [videoFailed, setVideoFailed] = useState(false)
  const shellRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const wide = useWideComments(contentRef)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const sourceRef = useRef<HTMLDivElement>(null)
  const markdownScrollRef = useRef<HTMLDivElement>(null)
  const markdownRef = useRef<HTMLDivElement>(null)
  const imageStageRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const keepStageScrollRef = useRef<{ source?: number; markdown?: number } | null>(null)
  const suppressImageContextUntil = useRef(0)
  const imageZoomRef = useRef(1)
  imageZoomRef.current = imageZoom
  const imagePanRef = useRef({ x: 0, y: 0 })
  imagePanRef.current = imagePan
  const draftRef = useRef<DraftPick | undefined>(undefined)
  draftRef.current = draft || (editingNote ? ({ kind: editingNote.note.target_kind || 'image' } as DraftPick) : undefined)
  const pickRef = useRef<DraftPick | undefined>(undefined)
  pickRef.current = pick
  const imagePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const imagePanGestureRef = useRef<{
    mode: 'pan' | 'pinch'
    startX: number
    startY: number
    originPanX: number
    originPanY: number
    startDist: number
    startZoom: number
    midX: number
    midY: number
  } | null>(null)
  const imageDrag = useRef<{
    x: number
    y: number
    clientX: number
    clientY: number
    moved: boolean
    pointerId: number
  } | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const artifactRef = useRef<Artifact | undefined>(undefined)
  artifactRef.current = artifact
  const navFetchSeq = useRef(0)
  const fallbackTitle =
    (subNavigated && artifact?.kind === 'url' ? undefined : request.nameHint) ||
    artifact?.name ||
    fileName(request.path)
  const useHtmlPageTitle =
    Boolean(pageTitle.trim()) &&
    (artifact?.kind === 'url' || (artifact?.kind === 'html' && mode === 'preview'))
  const title = useHtmlPageTitle ? pageTitle.trim() : fallbackTitle
  const quickTarget = useCommentQuickTarget(
    !readonly && !draft && !editingNote && !pick && !view && !imageDragging && !imagePanning,
  )
  const activeMarkId = draft ? 0 : (editingNote?.note.id ?? activeNoteId)
  const hoveredNote = useMemo(
    () =>
      quickTarget.target && artifact
        ? artifact.comments.find((n) => n.id === quickTarget.target!.noteId)
        : undefined,
    [artifact, quickTarget.target],
  )
  function openArtifactComments() {
    if (wide && artifact && (artifact.comments.length > 0 || Boolean(draft))) {
      setSidebarOpen(true)
      setView(undefined)
    } else {
      setView([])
    }
  }
  function revealArtifactNote(id: number, cardHeight?: number, onlyIfNeeded = true) {
    if (!artifact) return
    requestAnimationFrame(() => {
      const railItems =
        contentRef.current?.querySelector<HTMLElement>('.noteSidebar .noteListItems') ?? null
      if (artifact.kind === 'html' || (artifact.kind === 'url' && mode === 'preview')) {
        if (artifact.kind === 'html' && mode === 'source') {
          // handled below by sourceMode
        } else {
          const fb = iframeRef.current?.getBoundingClientRect()
          const ir = railItems?.getBoundingClientRect()
          const topPad =
            fb && ir ? Math.max(14, Math.round(ir.top + 6 - fb.top)) : 20
          const bottomPad =
            fb && ir ? Math.max(14, Math.round(fb.bottom - (ir.bottom - 8))) : 20
          iframeRef.current?.contentWindow?.postMessage(
            {
              type: 'sw-focus-note',
              id,
              onlyIfNeeded,
              cardHeight: cardHeight || 112,
              topPad,
              bottomPad,
            },
            '*',
          )
          return
        }
      }
      const sourceMode =
        artifact.kind === 'text' ||
        ((artifact.kind === 'markdown' || artifact.kind === 'html') && mode === 'source')
      const token = String(id)
      if (artifact.kind === 'image') {
        const target = shellRef.current?.querySelector<HTMLElement>(
          `.artifactImageMark[data-note-id="${id}"]`,
        )
        if (target && !onlyIfNeeded) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
        }
        return
      }
      const stageEl = sourceMode ? sourceRef.current : markdownScrollRef.current
      const rootEl = sourceMode ? sourceRef.current : markdownRef.current
      const target = rootEl
        ? Array.from(rootEl.querySelectorAll<HTMLElement>('mark.artifactMark')).find((el) =>
            (el.dataset.artifactNotes || '').split(' ').includes(token),
          )
        : null
      if (!target || !stageEl) return
      if (!onlyIfNeeded) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
        return
      }
      revealStageElementIfNeeded(stageEl, target, railItems, cardHeight)
    })
  }
  function focusArtifactNote(id: number, focusY?: number) {
    setActiveNoteId(id)
    setSidebarFocusY(focusY)
    quickTarget.dismissNow()
    if (wide && artifact && artifact.comments.length > 0) {
      setSidebarOpen(true)
      setView(undefined)
    } else {
      setView([])
    }
  }
  function selectArtifactSidebarNote(note: Note, cardHeight?: number) {
    setActiveNoteId(note.id)
    setSidebarFocusY(undefined)
    quickTarget.dismissNow()
    revealArtifactNote(note.id, cardHeight, true)
  }

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError('')
    setArtifact(undefined)
    setPick(undefined)
    setDraft(undefined)
    setEditingNote(undefined)
    setImageDragging(false)
    setImagePanning(false)
    setImageZoom(1)
    setImagePan({ x: 0, y: 0 })
    imagePointersRef.current.clear()
    imagePanGestureRef.current = null
    imageDrag.current = null
    suppressImageContextUntil.current = 0
    setValue('')
    setError('')
    setView(undefined)
    setActiveNoteId(undefined)
    setSidebarOpen(true)
    setSidebarFocusY(undefined)
    setEditRequest(undefined)
    knownFrameOrderRef.current.clear()
    setFrameOrder([])
    setFrameDraftY(undefined)
    setFrameDocHeight(0)
    frameScrollTopRef.current = 0
    setFrameVisibleState(undefined)
    setRegionMode(false)
    setFrameEpoch(0)
    setFrameReload(0)
    setFrameBootSrc('')
    setSubNavigated(false)
    setPageTitle('')
    setInfoOpen(false)
    navFetchSeq.current++
    setImageRegion(undefined)
    setImageSrc('')
    setThumbSrc(cache && thumbApiPath ? cache.peekUrl(backend, thumbApiPath) || '' : '')
    setImageFailed(false)
    setVideoSrc('')
    setVideoFailed(false)
    const params = new URLSearchParams({ path: request.path })
    if (request.sender) params.set('sender', request.sender)
    api<Artifact>(backend, `rooms/${room.id}/artifact?${params.toString()}`)
      .then((data) => {
        if (!active) return
        const nextArtifact = { ...data, comments: data.comments || [] }
        setArtifact(nextArtifact)
        if (nextArtifact.kind === 'url') {
          setFrameBootSrc(resolvePreviewIframeUrl(backend, nextArtifact.preview_path))
        } else if (nextArtifact.kind === 'html') {
          setPageTitle(extractHtmlTitle(nextArtifact.content))
        }
        const derivedMode: 'preview' | 'source' =
          request.line && (data.kind === 'text' || data.kind === 'markdown' || data.kind === 'html')
            ? 'source'
            : data.kind === 'text'
              ? 'source'
              : 'preview'
        const nextMode = initialMode ?? derivedMode
        setMode(nextMode)
        if (nextMode !== initialMode) onModeChange?.(nextMode)
        setLoading(false)
      })
      .catch((e) => {
        if (!active) return
        setLoadError((e as Error).message || t('artifact_load_failed'))
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [request.path, request.sender, room.id, backend.id, backend.url, backend.key, retry])

  // Image artifacts use the existing media cache so cached thumbnails display
  // immediately while full-resolution originals download in the background.
  useEffect(() => {
    if (!cache || !artifact || artifact.kind !== 'image') return
    let active = true
    setImageFailed(false)
    const apiPath = request.mediaId
      ? 'media/' + request.mediaId
      : `rooms/${room.id}/artifact?path=${encodeURIComponent(artifact.path)}&sender=${encodeURIComponent(request.sender || '')}&raw=1`
    const currentThumbPath = request.mediaId
      ? 'media/' + request.mediaId + '?thumb=1'
      : `rooms/${room.id}/artifact?path=${encodeURIComponent(artifact.path)}&sender=${encodeURIComponent(request.sender || '')}&raw=1&thumb=1`
    const hit = cache.peekUrl(backend, apiPath)
    if (hit) {
      setImageSrc(hit)
      return
    }
    const hitThumb = cache.peekUrl(backend, currentThumbPath)
    if (hitThumb) {
      setThumbSrc(hitThumb)
    } else {
      cache
        .loadUrl(backend, currentThumbPath)
        .then((url) => {
          if (active) setThumbSrc(url)
        })
        .catch(() => {})
    }
    cache
      .loadUrl(backend, apiPath)
      .then((url) => {
        if (active) setImageSrc(url)
      })
      .catch(() => {
        if (active) setImageFailed(true)
      })
    return () => {
      active = false
    }
  }, [
    cache,
    artifact?.kind,
    artifact?.path,
    request.mediaId,
    request.sender,
    room.id,
    backend.id,
    backend.url,
    backend.key,
  ])

  useEffect(() => {
    if (!artifact || (artifact.kind !== 'video' && artifact.kind !== 'audio')) return
    let active = true
    let url = ''
    setVideoFailed(false)
    const apiPath = `rooms/${room.id}/artifact?path=${encodeURIComponent(artifact.path)}&sender=${encodeURIComponent(request.sender || '')}&raw=1`
    apiBlob(backend, apiPath)
      .then((blob) => {
        if (!active) return
        url = URL.createObjectURL(blob)
        setVideoSrc(url)
      })
      .catch(() => {
        if (active) setVideoFailed(true)
      })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [
    artifact?.kind,
    artifact?.path,
    request.sender,
    room.id,
    backend.id,
    backend.url,
    backend.key,
  ])

  useEffect(() => {
    if (!artifact || (artifact.kind !== 'markdown' && artifact.kind !== 'html')) return
    if (mode !== 'preview') {
      setFrameEpoch(0)
      setFrameVisibleState(undefined)
    }
  }, [artifact?.kind, mode])

  useLayoutEffect(() => {
    setFrameEpoch(0)
    setInfoOpen(false)
    quickTarget.dismissNow()
    setPick(undefined)
    const cur = artifactRef.current
    if (cur?.kind === 'url') {
      const curSrc = resolvePreviewIframeUrl(backend, cur.preview_path)
      if (curSrc) setFrameBootSrc(curSrc)
    }
  }, [presentation])

  const regionNumbers = useMemo(
    () => artifactRegionNumbers(artifact, frameOrder, knownFrameOrderRef.current),
    [artifact, frameOrder],
  )
  const htmlMarks = useMemo(
    () =>
      artifact?.kind === 'html' || artifact?.kind === 'url'
        ? [
            ...artifact.comments.map((c) => ({
              id: c.id,
              quote: c.quote,
              meta: parseMeta(c.target_meta),
              number: regionNumbers[c.id],
            })),
            ...(draft
              ? [
                  {
                    id: 0,
                    quote: draft.quote,
                    meta: parseMeta(draft.meta),
                    number: isArtifactRegionNote(
                      {
                        target_meta: draft.meta,
                        target_kind: draft.kind,
                      } as Note,
                      artifact.kind,
                    )
                      ? Object.keys(regionNumbers).length + 1
                      : undefined,
                  },
                ]
              : []),
          ]
        : [],
    [artifact?.kind, artifact?.comments, draft, regionNumbers],
  )

  useEffect(() => {
    if (!artifact || artifact.kind !== 'html' || mode !== 'preview' || frameEpoch === 0) return
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'sw-render',
        html: artifact.content || '',
        marks: htmlMarks,
        activeNoteId: activeMarkId ?? null,
        regionMode,
        clearDraft: !pick && !draft,
      },
      '*',
    )
  }, [artifact?.kind, artifact?.content, htmlMarks, activeMarkId, regionMode, mode, frameEpoch, Boolean(pick || draft)])

  useEffect(() => {
    if (!artifact || artifact.kind !== 'url' || frameEpoch === 0) return
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'sw-sync',
        marks: htmlMarks,
        activeNoteId: activeMarkId ?? null,
        regionMode,
        clearDraft: !pick && !draft,
      },
      '*',
    )
  }, [artifact?.kind, htmlMarks, activeMarkId, regionMode, frameEpoch, frameReload, Boolean(pick || draft)])

  useEffect(() => {
    if (!artifact || (artifact.kind !== 'html' && artifact.kind !== 'url')) return
    const frameKind = artifact.kind
    function frameAnchor(raw: any, placement?: 'beside'): SelectionAnchor {
      const frameBox = iframeRef.current?.getBoundingClientRect()
      const ox = frameBox?.left ?? 0
      const oy = frameBox?.top ?? 0
      if (raw && typeof raw.endX === 'number') {
        return {
          startX: ox + Number(raw.startX ?? raw.left ?? raw.endX - 80),
          endX: ox + Number(raw.endX),
          top: oy + Number(raw.top ?? 0),
          bottom: oy + Number(raw.bottom ?? raw.top ?? 0),
          backward: Boolean(raw.backward),
          ...(placement ? { placement } : {}),
        }
      }
      if (raw && typeof raw.left === 'number') {
        const left = ox + Number(raw.left)
        const width = Number(raw.width ?? 0)
        const top = oy + Number(raw.top ?? 0)
        const bottom = oy + Number(raw.bottom ?? Number(raw.top ?? 0) + Number(raw.height ?? 0))
        return {
          startX: left,
          endX: left + width,
          top,
          bottom,
          ...(placement ? { placement } : {}),
        }
      }
      return defaultStageAnchor(iframeRef.current)
    }
    function syncFrameUrl(rawUrl: unknown, rawSuffix: unknown) {
      if (frameKind !== 'url' || typeof rawUrl !== 'string' || !rawUrl) return
      const cur = artifactRef.current
      if (!cur || cur.kind !== 'url' || rawUrl === cur.path) return
      let curParsed: URL
      let nextParsed: URL
      try {
        curParsed = new URL(cur.path)
        nextParsed = new URL(rawUrl)
      } catch {
        return
      }
      if (curParsed.origin !== nextParsed.origin) return
      const tokMatch = /^preview\/([a-f0-9]{48})(?:\/|$)/.exec(cur.preview_path || '')
      if (!tokMatch) return
      const suffix =
        typeof rawSuffix === 'string' && rawSuffix.startsWith('/')
          ? rawSuffix
          : (nextParsed.pathname || '/') + nextParsed.search + nextParsed.hash
      const nextCanonical = nextParsed.toString()
      const nextPreviewPath = `preview/${tokMatch[1]}${suffix}`
      quickTarget.dismissNow()
      setPick(undefined)
      setDraft(undefined)
      setEditingNote(undefined)
      setEditRequest(undefined)
      knownFrameOrderRef.current.clear()
      setFrameOrder([])
      setFrameDraftY(undefined)
      setFrameDocHeight(0)
      frameScrollTopRef.current = 0
      setFrameVisibleState(undefined)
      setView(undefined)
      setValue('')
      setError('')
      setSubNavigated(true)
      const nextArtifact: Artifact = {
        ...cur,
        path: nextCanonical,
        name: fileName(nextCanonical),
        preview_path: nextPreviewPath,
        comments: [],
      }
      artifactRef.current = nextArtifact
      setArtifact(nextArtifact)
      const seq = ++navFetchSeq.current
      const params = new URLSearchParams({ path: nextCanonical })
      if (request.sender) params.set('sender', request.sender)
      api<Artifact>(backend, `rooms/${room.id}/artifact?${params.toString()}`)
        .then((fresh) => {
          if (navFetchSeq.current !== seq || artifactRef.current?.path !== nextCanonical) return
          setArtifact((old) =>
            old && old.path === nextCanonical
              ? {
                  ...old,
                  name: fresh.name || old.name,
                  preview_path: fresh.preview_path || old.preview_path,
                  comments: fresh.comments || [],
                }
              : old,
          )
        })
        .catch(() => {})
    }
    function onMessage(event: MessageEvent) {
      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data
      if (!data || data.source !== 'sw-artifact') return
      if (data.type === 'ready') {
        if (typeof data.title === 'string') setPageTitle(data.title.trim())
        syncFrameUrl(data.url, data.suffix)
        setFrameEpoch((n) => n + 1)
      } else if (data.type === 'navigate') {
        if (typeof data.title === 'string') setPageTitle(data.title.trim())
        syncFrameUrl(data.url, data.suffix)
      } else if (data.type === 'page-title') {
        if (typeof data.title === 'string') setPageTitle(data.title.trim())
      } else if (data.type === 'clear-pick') {
        setPick((old) => (old?.kind === 'html' || old?.kind === 'url' ? undefined : old))
      } else if (data.type === 'select-text') {
        const quote = String(data.quote || '').trim()
        if (!quote) return
        const meta: Record<string, unknown> = {
          mode: 'text',
          selector: String(data.selector || '').slice(0, 240),
        }
        if (data.tag) meta.tag = String(data.tag).slice(0, 180)
        if (typeof data.textOffset === 'number' && Number.isFinite(data.textOffset)) {
          meta.textOffset = Math.max(0, Math.round(data.textOffset))
        }
        for (const key of ['x', 'y', 'w', 'h'] as const) {
          if (typeof data[key] === 'number' && Number.isFinite(data[key])) {
            meta[key] = Math.round(data[key])
          }
        }
        setPick({
          kind: frameKind,
          start: 0,
          end: 0,
          quote,
          visible: quote,
          meta: JSON.stringify(meta),
          anchor: frameAnchor(data.anchor || data.rect),
        })
      } else if (data.type === 'select-region') {
        const quote = String(data.quote || '').trim() || t('artifact_select_region')
        setPick({
          kind: frameKind,
          start: 0,
          end: 0,
          quote,
          visible: quote,
          meta: JSON.stringify({ mode: 'region', ...(data.meta || {}) }).slice(0, 1000),
          anchor: frameAnchor(data.anchor || data.rect),
          isRegion: true,
        })
      } else if (data.type === 'hover-note' && typeof data.id === 'number') {
        quickTarget.enterSource(
          Number(data.id),
          frameAnchor(data.anchor || data.rect, data.pin ? 'beside' : undefined),
        )
      } else if (data.type === 'leave-note') {
        quickTarget.leaveSource()
      } else if (data.type === 'click-note' && typeof data.id === 'number') {
        const id = Number(data.id)
        const y =
          typeof data.y === 'number'
            ? (iframeRef.current?.getBoundingClientRect().top ?? 0) + Number(data.y)
            : undefined
        focusArtifactNote(id, y)
      } else if (data.type === 'open-notes' && Array.isArray(data.ids)) {
        const ids = data.ids.map(Number).filter(Number.isFinite)
        if (ids.length) {
          if (wide && (artifactRef.current?.comments.length ?? 0) > 0) {
            setActiveNoteId(ids[0])
            setSidebarOpen(true)
            setView(undefined)
          } else {
            setView(ids)
          }
        }
      } else if (data.type === 'scroll') {
        const nextScroll = Math.max(0, Math.round(Number(data.scrollTop) || 0))
        frameScrollTopRef.current = nextScroll
        if (typeof data.docHeight === 'number' && Number.isFinite(data.docHeight) && data.docHeight > 0) {
          const nextH = Math.round(data.docHeight)
          setFrameDocHeight((prev) => (Math.abs(prev - nextH) <= 1 ? prev : nextH))
        }
        railScrollSyncRef.current?.(nextScroll)
      } else if (data.type === 'note-order' && Array.isArray(data.orders)) {
        const nextOrder: FrameOrderItem[] = data.orders
          .map((item: any) => ({
            id: Number(item.id),
            y: Math.round(Number(item.y) || 0),
            x: Math.round(Number(item.x) || 0),
          }))
          .filter((item: FrameOrderItem) => Number.isFinite(item.id) && item.id > 0)
        for (const item of nextOrder) {
          knownFrameOrderRef.current.set(item.id, { y: item.y, x: item.x })
        }
        setFrameOrder((prev) => (sameFrameOrder(prev, nextOrder) ? prev : nextOrder))
        const nextDraftY =
          typeof data.draftY === 'number' && Number.isFinite(data.draftY)
            ? Math.max(0, Math.round(data.draftY))
            : undefined
        setFrameDraftY((prev) => (prev === nextDraftY ? prev : nextDraftY))
        if (typeof data.docHeight === 'number' && Number.isFinite(data.docHeight) && data.docHeight > 0) {
          const nextH = Math.round(data.docHeight)
          setFrameDocHeight((prev) => (Math.abs(prev - nextH) <= 1 ? prev : nextH))
        }
        if (typeof data.scrollTop === 'number' && Number.isFinite(data.scrollTop)) {
          frameScrollTopRef.current = Math.max(0, Math.round(data.scrollTop))
        }
        const nextVisibleIds: number[] = Array.isArray(data.visibleIds)
          ? data.visibleIds
              .map(Number)
              .filter((id: number) => Number.isFinite(id) && id > 0)
          : nextOrder.map((item) => item.id)
        const nextMarkIds: number[] = Array.isArray(data.markIds)
          ? data.markIds
              .map(Number)
              .filter((id: number) => Number.isFinite(id) && id > 0)
          : nextVisibleIds
        setFrameVisibleState((prev) =>
          prev &&
          sameNumberArray(prev.visibleIds, nextVisibleIds) &&
          sameNumberArray(prev.markIds, nextMarkIds)
            ? prev
            : { visibleIds: nextVisibleIds, markIds: nextMarkIds },
        )
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [artifact?.kind, readonly, wide, room.id, request.sender, backend.id, backend.url, backend.key])

  const sourceKind = artifact?.kind === 'text' || artifact?.kind === 'markdown' || artifact?.kind === 'html'
  const sourceVisible = !!artifact && sourceKind && (artifact.kind === 'text' || mode === 'source')

  useSettledSelection(
    Boolean(sourceVisible && !draft && !editingNote && !view),
    () => {
      const root = sourceRef.current
      if (!root || !artifact) return undefined
      const found = sourceSelection(root, artifact.content || '')
      return found
        ? { ...found, kind: artifact.kind, meta: JSON.stringify({ mode: 'source' }) }
        : undefined
    },
    (next) => {
      if (next) quickTarget.dismissNow()
      setPick(next)
    },
  )

  useSettledSelection(
    Boolean(artifact && artifact.kind === 'markdown' && mode === 'preview' && !draft && !editingNote && !view),
    () => {
      const root = markdownRef.current
      const sel = window.getSelection()
      if (!root || !sel?.rangeCount || sel.isCollapsed) return undefined
      const range = sel.getRangeAt(0)
      if (!root.contains(range.commonAncestorContainer)) return undefined
      const quote = sel.toString().trim()
      if (!quote) return undefined
      const mapped = artifact ? sourceSelection(root, artifact.content || '') : undefined
      if (mapped) {
        return {
          ...mapped,
          kind: 'markdown',
          meta: JSON.stringify({ mode: 'preview' }),
        }
      }
      return {
        kind: 'markdown',
        start: 0,
        end: 0,
        quote,
        visible: quote,
        meta: JSON.stringify({ mode: 'preview' }),
        anchor: measureSelectionAnchor(sel, range),
      }
    },
    (next) => {
      if (next) {
        quickTarget.dismissNow()
        setPick(next)
      } else {
        setPick((old) => (old?.kind === 'markdown' ? undefined : old))
      }
    },
  )

  function changeMode(next: 'preview' | 'source') {
    setMode(next)
    onModeChange?.(next)
    setRegionMode(false)
    setPick(undefined)
    setDraft(undefined)
    setEditingNote(undefined)
    setValue('')
    setError('')
    quickTarget.dismissNow()
    window.getSelection()?.removeAllRanges()
  }

  function startDraft() {
    if (!pick || !pick.quote.trim()) return
    rememberStageScroll()
    setEditingNote(undefined)
    setDraft(pick)
    setPick(undefined)
    setValue('')
    setError('')
    quickTarget.dismissNow()
    if (wide) {
      setSidebarOpen(true)
      setView(undefined)
      setActiveNoteId(undefined)
      setSidebarFocusY(pick.anchor.top)
    }
    window.getSelection()?.removeAllRanges()
  }

  useLayoutEffect(() => {
    const saved = keepStageScrollRef.current
    if (!saved) return
    keepStageScrollRef.current = null
    if (saved.source !== undefined && sourceRef.current) {
      sourceRef.current.scrollTop = saved.source
    }
    if (saved.markdown !== undefined && markdownScrollRef.current) {
      markdownScrollRef.current.scrollTop = saved.markdown
    }
  })

  function rememberStageScroll() {
    keepStageScrollRef.current = {
      source: sourceRef.current?.scrollTop,
      markdown: markdownScrollRef.current?.scrollTop,
    }
  }

  function clampImagePan(nextZoom: number, rawX: number, rawY: number) {
    if (nextZoom <= 1.001) return { x: 0, y: 0 }
    const img = imageRef.current
    const stage = imageStageRef.current
    if (!img || !stage) return { x: rawX, y: rawY }
    const baseW = img.offsetWidth || 0
    const baseH = img.offsetHeight || 0
    const stageW = stage.clientWidth || baseW
    const stageH = stage.clientHeight || baseH
    const maxX = Math.max(0, (baseW * nextZoom - Math.min(baseW, stageW)) / 2)
    const maxY = Math.max(0, (baseH * nextZoom - Math.min(baseH, stageH)) / 2)
    return {
      x: Math.max(-maxX, Math.min(maxX, rawX)),
      y: Math.max(-maxY, Math.min(maxY, rawY)),
    }
  }

  function resetImageZoom() {
    quickTarget.dismissNow()
    setImageZoom(1)
    setImagePan({ x: 0, y: 0 })
    setImagePanning(false)
    imagePointersRef.current.clear()
    imagePanGestureRef.current = null
  }

  function zoomImageAround(nextZoomRaw: number, clientX: number, clientY: number) {
    const stage = imageStageRef.current
    const prevZoom = imageZoomRef.current
    const nextZoom = Math.max(1, Math.min(6, nextZoomRaw))
    if (Math.abs(nextZoom - prevZoom) < 0.001) return
    quickTarget.dismissNow()
    if (nextZoom <= 1.001 || !stage) {
      setImageZoom(1)
      setImagePan({ x: 0, y: 0 })
      return
    }
    const box = stage.getBoundingClientRect()
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    const dx = clientX - cx
    const dy = clientY - cy
    const ratio = nextZoom / prevZoom
    const prevPan = imagePanRef.current
    const clamped = clampImagePan(
      nextZoom,
      dx - (dx - prevPan.x) * ratio,
      dy - (dy - prevPan.y) * ratio,
    )
    setImageZoom(nextZoom)
    setImagePan(clamped)
  }

  useEffect(() => {
    if (artifact?.kind !== 'image') return
    const stage = imageStageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      if (imageDrag.current || draftRef.current) return
      event.preventDefault()
      if (pickRef.current?.kind === 'image') {
        cancelImageSelection()
      }
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0022))
      zoomImageAround(imageZoomRef.current * factor, event.clientX, event.clientY)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [artifact?.kind, Boolean(imageSrc || thumbSrc)])

  function cancelImageSelection() {
    imageDrag.current = null
    setImageDragging(false)
    setImageRegion(undefined)
    setPick((old) => (old?.kind === 'image' ? undefined : old))
    setDraft((old) => (old?.kind === 'image' ? undefined : old))
    setError('')
  }

  useEffect(() => {
    const hasImageSelection =
      artifact?.kind === 'image' &&
      Boolean(imageDragging || imageRegion || pick?.kind === 'image' || draft?.kind === 'image')
    if (!hasImageSelection) return
    const onOutsidePointerDown = (event: PointerEvent) => {
      if (busy) return
      const target = event.target as Element | null
      if (target?.closest('.notePopover')) return
      if (event.button === 2) {
        suppressImageContextUntil.current = performance.now() + 450
        cancelImageSelection()
        return
      }
      if (target?.closest('.artifactImageWrap')) return
      cancelImageSelection()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        event.stopPropagation()
        cancelImageSelection()
      }
    }
    document.addEventListener('pointerdown', onOutsidePointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onOutsidePointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [
    artifact?.kind,
    busy,
    Boolean(imageDragging || imageRegion || pick?.kind === 'image' || draft?.kind === 'image'),
  ])

  function imagePoint(event: ReactPointerEvent<HTMLDivElement>) {
    const rect = imageRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
    return {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
    }
  }

  function onImageDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!imageRef.current) return
    if (!regionMode || readonly) {
      if (event.button !== 0) return
      if ((event.target as Element).closest('.artifactImageMark')) return
      event.preventDefault()
      event.currentTarget.setPointerCapture?.(event.pointerId)
      const map = imagePointersRef.current
      map.set(event.pointerId, { x: event.clientX, y: event.clientY })
      quickTarget.dismissNow()
      if (map.size >= 2) {
        const [a, b] = Array.from(map.values())
        imagePanGestureRef.current = {
          mode: 'pinch',
          startX: 0,
          startY: 0,
          originPanX: imagePanRef.current.x,
          originPanY: imagePanRef.current.y,
          startDist: Math.max(12, Math.hypot(b.x - a.x, b.y - a.y)),
          startZoom: imageZoomRef.current,
          midX: (a.x + b.x) / 2,
          midY: (a.y + b.y) / 2,
        }
        setImagePanning(true)
      } else {
        imagePanGestureRef.current = {
          mode: 'pan',
          startX: event.clientX,
          startY: event.clientY,
          originPanX: imagePanRef.current.x,
          originPanY: imagePanRef.current.y,
          startDist: 0,
          startZoom: imageZoomRef.current,
          midX: event.clientX,
          midY: event.clientY,
        }
        setImagePanning(true)
      }
      return
    }
    if (event.button === 2) {
      if (imageDrag.current || imageRegion || pick?.kind === 'image' || draft?.kind === 'image') {
        suppressImageContextUntil.current = performance.now() + 450
        event.preventDefault()
        event.stopPropagation()
        cancelImageSelection()
      }
      return
    }
    if (event.button !== 0) return
    if ((event.target as Element).closest('.artifactImageMark')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const point = imagePoint(event)
    imageDrag.current = {
      x: point.x,
      y: point.y,
      clientX: event.clientX,
      clientY: event.clientY,
      moved: false,
      pointerId: event.pointerId,
    }
  }

  function onImageMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!regionMode || readonly) {
      const map = imagePointersRef.current
      if (!map.has(event.pointerId)) return
      map.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const gesture = imagePanGestureRef.current
      if (!gesture) return
      if (map.size >= 2) {
        const [a, b] = Array.from(map.values())
        const dist = Math.max(12, Math.hypot(b.x - a.x, b.y - a.y))
        const midX = (a.x + b.x) / 2
        const midY = (a.y + b.y) / 2
        if (gesture.mode !== 'pinch') {
          imagePanGestureRef.current = {
            mode: 'pinch',
            startX: 0,
            startY: 0,
            originPanX: imagePanRef.current.x,
            originPanY: imagePanRef.current.y,
            startDist: dist,
            startZoom: imageZoomRef.current,
            midX,
            midY,
          }
          return
        }
        const nextZoom = Math.max(1, Math.min(6, gesture.startZoom * (dist / gesture.startDist)))
        const stage = imageStageRef.current
        if (nextZoom <= 1.001 || !stage) {
          setImageZoom(1)
          setImagePan({ x: 0, y: 0 })
        } else {
          const box = stage.getBoundingClientRect()
          const cx = box.left + box.width / 2
          const cy = box.top + box.height / 2
          const dx = gesture.midX - cx
          const dy = gesture.midY - cy
          const ratio = nextZoom / gesture.startZoom
          const panX = dx - (dx - gesture.originPanX) * ratio + (midX - gesture.midX)
          const panY = dy - (dy - gesture.originPanY) * ratio + (midY - gesture.midY)
          setImageZoom(nextZoom)
          setImagePan(clampImagePan(nextZoom, panX, panY))
        }
        return
      }
      if (gesture.mode === 'pan' && imageZoomRef.current > 1.001) {
        const dx = event.clientX - gesture.startX
        const dy = event.clientY - gesture.startY
        setImagePan(clampImagePan(imageZoomRef.current, gesture.originPanX + dx, gesture.originPanY + dy))
      }
      return
    }
    const start = imageDrag.current
    if (!start || event.pointerId !== start.pointerId) return
    if ((event.buttons & 2) !== 0) {
      suppressImageContextUntil.current = performance.now() + 450
      cancelImageSelection()
      return
    }
    const dist = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY)
    if (!start.moved && dist <= 5) return
    if (!start.moved) {
      start.moved = true
      setImageDragging(true)
      quickTarget.dismissNow()
      setEditingNote(undefined)
      setPick(undefined)
      setDraft(undefined)
      setError('')
    }
    const point = imagePoint(event)
    setImageRegion({
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      w: Math.abs(point.x - start.x),
      h: Math.abs(point.y - start.y),
    })
  }

  function makeImageAnchor(region: ImageRegion): SelectionAnchor {
    const rect = imageRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return defaultStageAnchor(shellRef.current)
    return {
      startX: rect.left + region.x * rect.width,
      endX: rect.left + (region.x + region.w) * rect.width,
      top: rect.top + region.y * rect.height,
      bottom: rect.top + (region.y + region.h) * rect.height,
    }
  }

  function makeImagePick(region: ImageRegion): DraftPick {
    const whole = region.x === 0 && region.y === 0 && region.w >= 0.999 && region.h >= 0.999
    const quote = whole
      ? t('artifact_whole_image')
      : t(
          'artifact_image_region',
          Math.round(region.x * 100),
          Math.round(region.y * 100),
          Math.round(region.w * 100),
          Math.round(region.h * 100),
        )
    return {
      kind: 'image',
      start: 0,
      end: 0,
      quote,
      visible: quote,
      meta: JSON.stringify({
        mode: whole ? 'whole' : 'region',
        x: round5(region.x),
        y: round5(region.y),
        w: round5(region.w),
        h: round5(region.h),
      }),
      anchor: makeImageAnchor(region),
      isRegion: true,
    }
  }

  function finishImagePanPointer(pointerId: number) {
    const map = imagePointersRef.current
    map.delete(pointerId)
    if (map.size === 1) {
      const [rem] = Array.from(map.values())
      imagePanGestureRef.current = {
        mode: 'pan',
        startX: rem.x,
        startY: rem.y,
        originPanX: imagePanRef.current.x,
        originPanY: imagePanRef.current.y,
        startDist: 0,
        startZoom: imageZoomRef.current,
        midX: rem.x,
        midY: rem.y,
      }
    } else if (map.size === 0) {
      imagePanGestureRef.current = null
      setImagePanning(false)
    }
  }

  function onImageDoubleClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (regionMode) return
    if ((event.target as Element).closest('.artifactImageMark')) return
    event.preventDefault()
    if (imageZoomRef.current > 1.05) {
      resetImageZoom()
    } else {
      zoomImageAround(2.2, event.clientX, event.clientY)
    }
  }

  function onImageUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (!regionMode || readonly) {
      finishImagePanPointer(event.pointerId)
      return
    }
    const start = imageDrag.current
    if (!start || event.pointerId !== start.pointerId) return
    imageDrag.current = null
    setImageDragging(false)
    if (!start.moved) {
      if (imageRegion || pick?.kind === 'image' || draft?.kind === 'image') {
        cancelImageSelection()
      }
      return
    }
    const point = imagePoint(event)
    const dx = Math.abs(point.x - start.x)
    const dy = Math.abs(point.y - start.y)
    if (dx < 0.008 || dy < 0.008) {
      cancelImageSelection()
      return
    }
    const nextRegion: ImageRegion = {
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      w: dx,
      h: dy,
    }
    setImageRegion(nextRegion)
    if (!readonly) setPick(makeImagePick(nextRegion))
  }

  function beginImageDraft() {
    if (!artifact || readonly) return
    quickTarget.dismissNow()
    setEditingNote(undefined)
    const region =
      imageRegion && imageRegion.w > 0.005 && imageRegion.h > 0.005
        ? imageRegion
        : { x: 0, y: 0, w: 1, h: 1 }
    setDraft(makeImagePick(region))
    setPick(undefined)
    setValue('')
    setError('')
    if (wide) {
      setSidebarOpen(true)
      setView(undefined)
      setActiveNoteId(undefined)
    }
  }

  function beginVideoDraft() {
    if (!artifact || readonly) return
    const seconds = Math.round((videoRef.current?.currentTime || 0) * 1000) / 1000
    const quote = formatTimestamp(seconds)
    setDraft({
      kind: 'video',
      start: 0,
      end: 0,
      quote,
      visible: quote,
      meta: JSON.stringify({ time: seconds }),
      anchor: defaultStageAnchor(videoRef.current || shellRef.current),
    })
    setPick(undefined)
    setValue('')
    setError('')
    if (wide) {
      setSidebarOpen(true)
      setView(undefined)
      setActiveNoteId(undefined)
    }
  }

  function cancelDraft() {
    rememberStageScroll()
    imageDrag.current = null
    setImageDragging(false)
    setImageRegion(undefined)
    setDraft(undefined)
    setEditingNote(undefined)
    setEditRequest(undefined)
    setValue('')
    setError('')
    iframeRef.current?.contentWindow?.postMessage({ type: 'sw-clear-selection' }, '*')
  }

  async function editComment(target: Note, nextText: string) {
    rememberStageScroll()
    const updated = await api<Note>(backend, `rooms/${room.id}/comments/update`, {
      id: target.id,
      text: nextText,
    })
    rememberStageScroll()
    setArtifact((old) =>
      old
        ? { ...old, comments: old.comments.map((item) => (item.id === updated.id ? updated : item)) }
        : old,
    )
    queue(updated)
    onChanged()
  }

  async function save() {
    if ((!draft && !editingNote) || !artifact || busy || !value.trim() || readonly) return
    if (!editingNote && !request.messageId) return
    rememberStageScroll()
    setBusy(true)
    setError('')
    try {
      if (editingNote) {
        await editComment(editingNote.note, value.trim())
        setEditingNote(undefined)
        setValue('')
        return
      }
      const note = await api<Note>(backend, `rooms/${room.id}/comments`, {
        message_id: request.messageId,
        start: draft!.start,
        end: draft!.end,
        quote: draft!.quote,
        text: value.trim(),
        key: nonce(),
        target_path: artifact.path,
        target_kind: draft!.kind,
        ...(draft!.meta ? { target_meta: draft!.meta } : {}),
      })
      rememberStageScroll()
      setArtifact((old) =>
        old
          ? { ...old, comments: [...old.comments.filter((item) => item.id !== note.id), note] }
          : old,
      )
      queue(note)
      setDraft(undefined)
      setValue('')
      setImageRegion(undefined)
      onChanged()
      iframeRef.current?.contentWindow?.postMessage({ type: 'sw-clear-selection' }, '*')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function remove(note: Note) {
    rememberStageScroll()
    await api(backend, `rooms/${room.id}/comments/delete`, { id: note.id })
    rememberStageScroll()
    setArtifact((old) =>
      old ? { ...old, comments: old.comments.filter((item) => item.id !== note.id) } : old,
    )
    detach(note)
    onChanged()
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

  async function submitDirectArtifactComment(rawText: string) {
    if (!artifact || readonly || !request.messageId) return
    const text = rawText.trim()
    if (!text) return
    rememberStageScroll()
    let quote = fileName(artifact.path)
    let meta = JSON.stringify({ mode: 'whole' })
    if (artifact.kind === 'image') {
      quote = t('artifact_whole_image')
      meta = JSON.stringify({ mode: 'whole', x: 0, y: 0, w: 1, h: 1 })
    } else if (artifact.kind === 'video' || artifact.kind === 'audio') {
      const mediaEl = artifact.kind === 'audio' ? audioRef.current : videoRef.current
      const seconds = Math.round((mediaEl?.currentTime || 0) * 1000) / 1000
      mediaEl?.pause()
      quote = formatTimestamp(seconds)
      meta = JSON.stringify({ time: seconds })
    } else if (artifact.kind === 'url') {
      quote = title || fileName(artifact.path)
      meta = JSON.stringify({ mode: 'whole' })
    }
    const note = await api<Note>(backend, `rooms/${room.id}/comments`, {
      message_id: request.messageId,
      start: 0,
      end: 0,
      quote,
      text,
      key: nonce(),
      target_path: artifact.path,
      target_kind: artifact.kind,
      target_meta: meta,
    })
    rememberStageScroll()
    setArtifact((old) =>
      old ? { ...old, comments: [...old.comments.filter((item) => item.id !== note.id), note] } : old,
    )
    if (wide) {
      setSidebarOpen(true)
      setView(undefined)
    }
    queue(note)
    onChanged()
  }

  function toggleRegionMode() {
    setInfoOpen(false)
    setRegionMode((prev) => {
      const next = !prev
      if (!next) cancelImageSelection()
      return next
    })
    imagePointersRef.current.clear()
    imagePanGestureRef.current = null
    setImagePanning(false)
    setPick(undefined)
    setDraft(undefined)
    setValue('')
  }

  function reloadUrlFrame() {
    quickTarget.dismissNow()
    setPick(undefined)
    setDraft(undefined)
    setEditingNote(undefined)
    setFrameVisibleState(undefined)
    setFrameEpoch(0)
    if (previewSrc) setFrameBootSrc(previewSrc)
    setFrameReload((n) => n + 1)
  }

  function reloadHtmlArtifact() {
    const cur = artifactRef.current
    if (!cur || cur.kind !== 'html') return
    quickTarget.dismissNow()
    setPick(undefined)
    setDraft(undefined)
    setEditingNote(undefined)
    setFrameVisibleState(undefined)
    setError('')
    const seq = ++navFetchSeq.current
    const params = new URLSearchParams({ path: cur.path })
    if (request.sender) params.set('sender', request.sender)
    api<Artifact>(backend, `rooms/${room.id}/artifact?${params.toString()}`)
      .then((fresh) => {
        if (navFetchSeq.current !== seq || artifactRef.current?.path !== cur.path) return
        const nextArtifact = { ...fresh, comments: fresh.comments || [] }
        artifactRef.current = nextArtifact
        setArtifact(nextArtifact)
        setPageTitle(extractHtmlTitle(nextArtifact.content))
        setFrameEpoch(0)
        setFrameReload((n) => n + 1)
      })
      .catch((e) => {
        setError((e as Error).message || t('artifact_load_failed'))
      })
  }

  const preparedMarkdown = useMemo(
    () => (artifact?.kind === 'markdown' ? prepareMarkdown(artifact.content || '') : ''),
    [artifact?.kind, artifact?.content],
  )
  const markdownSourceMarks = useMemo<MarkRange[]>(() => {
    if (artifact?.kind !== 'markdown') return []
    const out: MarkRange[] = artifact.comments
      .filter((c) => c.target_kind === 'markdown' && c.start >= 0 && c.end > c.start)
      .map((c) => ({ id: c.id, start: c.start, end: c.end }))
    if (draft?.kind === 'markdown' && draft.start >= 0 && draft.end > draft.start) {
      out.push({ id: 0, start: draft.start, end: draft.end })
    }
    return out
  }, [artifact?.kind, artifact?.comments, draft])
  const markdownQuoteMarks = useMemo<QuoteMark[]>(() => {
    if (artifact?.kind !== 'markdown') return []
    const out: QuoteMark[] = artifact.comments
      .filter(
        (c) =>
          c.target_kind === 'markdown' &&
          c.end <= c.start &&
          Boolean(c.quote.trim()) &&
          parseMeta(c.target_meta)?.mode !== 'whole',
      )
      .map((c) => ({ id: c.id, quote: c.quote }))
    if (draft?.kind === 'markdown' && draft.end <= draft.start && draft.quote.trim()) {
      out.push({ id: 0, quote: draft.quote })
    }
    return out
  }, [artifact?.kind, artifact?.comments, draft])
  const sourceComments = useMemo<Note[]>(() => {
    if (!artifact) return []
    if (draft && draft.kind === artifact.kind && draft.start >= 0 && draft.end > draft.start) {
      return [
        ...artifact.comments,
        {
          id: 0,
          message_id: request.messageId || 0,
          from: 'user',
          start: draft.start,
          end: draft.end,
          quote: draft.quote,
          text: '',
          line: 0,
          last_line: 0,
          time: 0,
          target_path: artifact.path,
          target_kind: artifact.kind,
        },
      ]
    }
    return artifact.comments
  }, [artifact, draft, request.messageId])

  const shownNotes = artifact
    ? artifact.comments.filter((note) => !view?.length || view.includes(note.id))
    : []
  const orderedArtifactNotes = useMemo(
    () => sortedArtifactNotes(artifact, frameOrder, knownFrameOrderRef.current),
    [artifact, frameOrder],
  )
  const offViewNoteIds = useMemo<Record<number, boolean> | undefined>(() => {
    if (
      !artifact ||
      !frameVisibleState ||
      !(artifact.kind === 'url' || (artifact.kind === 'html' && mode === 'preview'))
    ) {
      return undefined
    }
    const visibleSet = new Set(frameVisibleState.visibleIds)
    const evaluatedSet = new Set(frameVisibleState.markIds)
    const out: Record<number, boolean> = {}
    let hasAny = false
    for (const note of artifact.comments) {
      const meta = parseMeta(note.target_meta)
      if (meta?.mode === 'whole') continue
      if (evaluatedSet.has(note.id) && !visibleSet.has(note.id)) {
        out[note.id] = true
        hasAny = true
      }
    }
    return hasAny ? out : undefined
  }, [artifact, frameVisibleState, mode])
  const showSidebar =
    wide && Boolean(artifact && (artifact.comments.length > 0 || draft)) && sidebarOpen

  const isHtmlPreview =
    Boolean(artifact) &&
    (artifact!.kind === 'url' || (artifact!.kind === 'html' && mode === 'preview'))
  const isMarkdownPreview =
    Boolean(artifact) && artifact!.kind === 'markdown' && mode === 'preview'

  useLayoutEffect(() => {
    if (!showSidebar || !artifact || isHtmlPreview) return
    if (isMarkdownPreview) {
      const stageEl = markdownScrollRef.current
      const markEl = markdownRef.current
      if (!stageEl || !markEl) return
      const update = () => {
        const measured = measureMarkDocAnchors(stageEl, markEl, 'data-artifact-notes')
        let draftAnchor = measured.draftAnchor
        if (draft && draftAnchor === undefined) {
          const sr = stageEl.getBoundingClientRect()
          draftAnchor = Math.max(0, Math.round(draft.anchor.top - sr.top + stageEl.scrollTop))
        }
        setDomSpatial((prev) =>
          sameAnchorMap(prev.anchors, measured.anchors) &&
          prev.draftAnchor === draftAnchor &&
          Math.abs(prev.scrollHeight - measured.scrollHeight) <= 1
            ? prev
            : { anchors: measured.anchors, draftAnchor, scrollHeight: measured.scrollHeight },
        )
      }
      update()
      const ro = new ResizeObserver(update)
      ro.observe(markEl)
      ro.observe(stageEl)
      return () => ro.disconnect()
    }
    if (sourceVisible) {
      const stageEl = sourceRef.current
      if (!stageEl) return
      const update = () => {
        const measured = measureMarkDocAnchors(stageEl, stageEl, 'data-artifact-notes')
        const sr = stageEl.getBoundingClientRect()
        for (const c of artifact.comments) {
          if (measured.anchors[c.id] === undefined && c.line > 0) {
            const lineEl = stageEl.querySelector<HTMLElement>(`#artifact-line-${c.line}`)
            if (lineEl) {
              measured.anchors[c.id] = Math.max(
                0,
                Math.round(lineEl.getBoundingClientRect().top - sr.top + stageEl.scrollTop),
              )
            }
          }
        }
        let draftAnchor = measured.draftAnchor
        if (draft && draftAnchor === undefined) {
          draftAnchor = Math.max(0, Math.round(draft.anchor.top - sr.top + stageEl.scrollTop))
        }
        setDomSpatial((prev) =>
          sameAnchorMap(prev.anchors, measured.anchors) &&
          prev.draftAnchor === draftAnchor &&
          Math.abs(prev.scrollHeight - measured.scrollHeight) <= 1
            ? prev
            : { anchors: measured.anchors, draftAnchor, scrollHeight: measured.scrollHeight },
        )
      }
      update()
      const ro = new ResizeObserver(update)
      ro.observe(stageEl)
      return () => ro.disconnect()
    }
    if (artifact.kind === 'image') {
      const stageEl = imageStageRef.current
      if (!stageEl) return
      const update = () => {
        const sr = stageEl.getBoundingClientRect()
        const anchors: Record<number, number> = {}
        const els = stageEl.querySelectorAll<HTMLElement>('.artifactImageMark[data-note-id]')
        for (const el of els) {
          const id = Number(el.dataset.noteId)
          if (!Number.isFinite(id) || id <= 0) continue
          const rc = el.getBoundingClientRect()
          if (rc.width <= 0 && rc.height <= 0) continue
          anchors[id] = Math.max(0, Math.round(rc.top - sr.top))
        }
        let draftAnchor: number | undefined
        if (draft) {
          const draftEl = stageEl.querySelector<HTMLElement>('.artifactImageDraft')
          const rc = draftEl?.getBoundingClientRect()
          draftAnchor = Math.max(
            0,
            Math.round((rc && (rc.width > 0 || rc.height > 0) ? rc.top : draft.anchor.top) - sr.top),
          )
        }
        const sh = stageEl.clientHeight || Math.round(sr.height)
        setDomSpatial((prev) =>
          sameAnchorMap(prev.anchors, anchors) &&
          prev.draftAnchor === draftAnchor &&
          Math.abs(prev.scrollHeight - sh) <= 1
            ? prev
            : { anchors, draftAnchor, scrollHeight: sh },
        )
      }
      update()
      const ro = new ResizeObserver(update)
      ro.observe(stageEl)
      if (imageRef.current) ro.observe(imageRef.current)
      return () => ro.disconnect()
    }
    setDomSpatial((prev) =>
      Object.keys(prev.anchors).length === 0 && prev.draftAnchor === undefined
        ? prev
        : { anchors: {}, scrollHeight: 0 },
    )
  }, [
    showSidebar,
    artifact?.kind,
    artifact?.content,
    artifact?.comments,
    isHtmlPreview,
    isMarkdownPreview,
    sourceVisible,
    Boolean(draft),
    imageZoom,
    imagePan.x,
    imagePan.y,
    imageSrc,
    thumbSrc,
  ])

  const artifactSpatialLayout = useMemo<NoteSpatialLayout | undefined>(() => {
    if (!artifact) return undefined
    if (isHtmlPreview) {
      const anchors: Record<number, number> = {}
      for (const item of frameOrder) anchors[item.id] = item.y
      let draftAnchor = frameDraftY
      if (draft && draftAnchor === undefined) {
        const box = iframeRef.current?.getBoundingClientRect()
        if (box) {
          draftAnchor = Math.max(
            0,
            Math.round(draft.anchor.top - box.top + frameScrollTopRef.current),
          )
        }
      }
      return {
        getStageEl: () => iframeRef.current,
        getScrollTop: () => frameScrollTopRef.current,
        onWheelStage: (dx, dy) => {
          iframeRef.current?.contentWindow?.postMessage(
            { type: 'sw-wheel', deltaX: dx, deltaY: dy },
            '*',
          )
        },
        anchors,
        draftAnchor,
        stageScrollHeight: frameDocHeight,
        syncRef: railScrollSyncRef,
      }
    }
    if (isMarkdownPreview) {
      return {
        getStageEl: () => markdownScrollRef.current,
        getScrollTop: () => markdownScrollRef.current?.scrollTop ?? 0,
        onWheelStage: (dx, dy) => {
          markdownScrollRef.current?.scrollBy({ left: dx, top: dy })
        },
        anchors: domSpatial.anchors,
        draftAnchor: domSpatial.draftAnchor,
        stageScrollHeight: domSpatial.scrollHeight,
        syncRef: railScrollSyncRef,
      }
    }
    if (sourceVisible) {
      return {
        getStageEl: () => sourceRef.current,
        getScrollTop: () => sourceRef.current?.scrollTop ?? 0,
        onWheelStage: (dx, dy) => {
          sourceRef.current?.scrollBy({ left: dx, top: dy })
        },
        anchors: domSpatial.anchors,
        draftAnchor: domSpatial.draftAnchor,
        stageScrollHeight: domSpatial.scrollHeight,
        syncRef: railScrollSyncRef,
      }
    }
    if (artifact.kind === 'image') {
      return {
        getStageEl: () => imageStageRef.current,
        getScrollTop: () => 0,
        anchors: domSpatial.anchors,
        draftAnchor: domSpatial.draftAnchor,
        stageScrollHeight: domSpatial.scrollHeight,
        syncRef: railScrollSyncRef,
      }
    }
    return undefined
  }, [
    artifact,
    isHtmlPreview,
    isMarkdownPreview,
    sourceVisible,
    frameOrder,
    frameDraftY,
    frameDocHeight,
    Boolean(draft),
    domSpatial,
  ])
  const draftIndex = useMemo(() => {
    if (!draft) return orderedArtifactNotes.length
    const draftMeta = parseMeta(draft.meta) || {}
    const idx = orderedArtifactNotes.findIndex((note) => {
      const meta = parseMeta(note.target_meta) || {}
      if (artifact?.kind === 'html' || artifact?.kind === 'url' || artifact?.kind === 'image') {
        if (typeof draftMeta.y === 'number' && typeof meta.y === 'number') {
          return meta.y > draftMeta.y || (meta.y === draftMeta.y && (meta.x || 0) > (draftMeta.x || 0))
        }
      }
      if (draft.start > 0 && note.start > 0) return note.start > draft.start
      return false
    })
    return idx < 0 ? orderedArtifactNotes.length : idx
  }, [draft, orderedArtifactNotes, artifact?.kind])
  const imageMarks =
    artifact?.kind === 'image'
      ? artifact.comments
          .map((note, index) => ({ note, index, meta: parseMeta(note.target_meta) }))
          .filter(
            ({ meta }) =>
              meta &&
              [meta.x, meta.y, meta.w, meta.h].every(
                (n: unknown) => typeof n === 'number' && Number.isFinite(n),
              ),
          )
      : []

  const previewSrc =
    artifact?.kind === 'url' ? resolvePreviewIframeUrl(backend, artifact.preview_path) : ''
  const openTabHref =
    artifact?.kind === 'url' ? resolveOpenTabUrl(backend, artifact, previewSrc) : ''
  const displayAddress = artifact?.path || request.path
  const infoMeta = artifact
    ? artifact.kind === 'url'
      ? t('live_localhost_preview')
      : `${formatBytes(artifact.size)} · ${artifact.kind}`
    : undefined
  const isUrlTarget =
    artifact?.kind === 'url' || (!artifact && isLocalhostPreviewUrl(request.path))
  const isUnresolvedMediaPlaceholder =
    !artifact &&
    (/^media\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/[a-zA-Z0-9._-]+$/.test(displayAddress) ||
      (Boolean(request.mediaId) && displayAddress === 'media/' + request.mediaId))
  const hasCopyableAddress = isUrlTarget || !!artifact || !isUnresolvedMediaPlaceholder
  const menuItems: InspectorMenuItem[] =
    artifact?.kind === 'url'
      ? [
          {
            label: t('artifact_refresh'),
            icon: <RefreshCw size={15} aria-hidden="true" />,
            onClick: reloadUrlFrame,
          },
          ...(openTabHref
            ? [
                {
                  label: t('artifact_open_tab'),
                  icon: <ExternalLink size={15} aria-hidden="true" />,
                  href: openTabHref,
                },
              ]
            : []),
          {
            label: t('artifact_copy_url'),
            icon: <Copy size={15} aria-hidden="true" />,
            onClick: () => void copyTextToClipboard(displayAddress),
          },
        ]
      : artifact && (artifact.kind === 'markdown' || artifact.kind === 'html')
        ? [
            ...(artifact.kind === 'html'
              ? [
                  {
                    label: t('artifact_refresh'),
                    icon: <RefreshCw size={15} aria-hidden="true" />,
                    onClick: reloadHtmlArtifact,
                  },
                ]
              : []),
            {
              label: mode === 'source' ? t('artifact_view_preview') : t('artifact_view_source'),
              icon:
                mode === 'source' ? (
                  <Eye size={15} aria-hidden="true" />
                ) : (
                  <Code2 size={15} aria-hidden="true" />
                ),
              onClick: () => changeMode(mode === 'source' ? 'preview' : 'source'),
            },
            {
              label: t('artifact_copy_path'),
              icon: <Copy size={15} aria-hidden="true" />,
              onClick: () => void copyTextToClipboard(displayAddress),
            },
          ]
        : hasCopyableAddress
          ? [
              {
                label: isUrlTarget ? t('artifact_copy_url') : t('artifact_copy_path'),
                icon: <Copy size={15} aria-hidden="true" />,
                onClick: () => void copyTextToClipboard(displayAddress),
              },
            ]
          : []

  const existingPin = (room.pins || []).find(
    (pin) =>
      pin.target_type === 'artifact' &&
      (pin.path === artifact?.path || pin.path === request.path),
  )
  const pinMenuItems: InspectorMenuItem[] = []
  if (onPinToggle && !room.archived && artifact && artifact.kind !== 'unsupported') {
    const requestForPin = artifactPinRequest(artifact, title, {
      sender: request.sender,
      messageId: request.messageId,
      mediaId: request.mediaId,
      line: request.line,
      endLine: request.endLine,
    })
    pinMenuItems.push({
      label: existingPin ? t('unpin') : t('pin'),
      icon: existingPin ? (
        <PinOff size={15} aria-hidden="true" />
      ) : (
        <Pin size={15} aria-hidden="true" />
      ),
      onClick: () => onPinToggle(requestForPin, existingPin?.id),
    })
  }
  const allMenuItems = [...pinMenuItems, ...menuItems]

  const canSelectRegion =
    !readonly &&
    ((artifact?.kind === 'html' && mode === 'preview') ||
      artifact?.kind === 'url' ||
      artifact?.kind === 'image')
  const showCommentOrb =
    Boolean(artifact && artifact.kind !== 'unsupported') &&
    ((!readonly && Boolean(request.messageId)) || (artifact?.comments.length ?? 0) > 0)
  const imageZoomMoved =
    artifact?.kind === 'image' && (imageZoom > 1.01 || Math.hypot(imagePan.x, imagePan.y) > 2)

  const directPlaceholder =
    artifact?.kind === 'image'
      ? t('comment_whole_image_placeholder')
      : artifact?.kind === 'url' || artifact?.kind === 'html'
        ? t('comment_whole_page_placeholder')
        : artifact?.kind === 'video' || artifact?.kind === 'audio'
          ? t(
              'comment_video_time_placeholder',
              formatTimestamp(
                (artifact?.kind === 'audio'
                  ? audioRef.current?.currentTime
                  : videoRef.current?.currentTime) || 0,
              ),
            )
          : t('comment_whole_file_placeholder')

  const body = (
    <>
      <div className={'inspectorContent' + (showSidebar ? ' withSidebar' : '')} ref={contentRef}>
        <div className="artifactShell" ref={shellRef}>
        {loading && !thumbSrc ? (
          <div className="artifactState">{t('artifact_loading')}</div>
        ) : loadError ? (
          <div className="artifactState artifactErrorState" role="alert">
            <FileText size={28} aria-hidden="true" />
            <h3>{t('artifact_load_failed')}</h3>
            <p>{loadError}</p>
            {hasCopyableAddress && (
              <div className="artifactUnsupportedPath">
                <code>{displayAddress}</code>
                <CopyText text={displayAddress} />
              </div>
            )}
          </div>
        ) : artifact || thumbSrc ? (
          <div
            className={
              'artifactStage kind-' +
              (artifact?.kind || 'image') +
              (mode === 'source' ? ' mode-source' : '')
            }
          >
            {artifact?.kind === 'unsupported' ? (
              <div className="artifactUnsupported">
                <FileText size={30} aria-hidden="true" />
                <h3>{t('artifact_unsupported_title')}</h3>
                {artifact.reason && <p>{artifact.reason}</p>}
                <p>{t('artifact_unsupported_hint')}</p>
                <div className="artifactUnsupportedPath">
                  <code>{artifact.path}</code>
                  <CopyText text={artifact.path} />
                </div>
              </div>
            ) : artifact?.kind === 'text' ||
              (artifact?.kind === 'markdown' && mode === 'source') ||
              (artifact?.kind === 'html' && mode === 'source') ? (
              <ArtifactSource
                content={artifact.content || ''}
                kind={artifact.kind}
                comments={sourceComments}
                targetLine={request.line}
                targetEndLine={request.endLine}
                rootRef={sourceRef}
                readonly={readonly}
                activeNoteId={activeMarkId}
                onOpenNotes={(ids) => {
                  if (ids.length) focusArtifactNote(ids[0])
                }}
                onHoverMark={quickTarget.enterSource}
                onLeaveMark={quickTarget.leaveSource}
                onClickMark={(noteId, anchor) => focusArtifactNote(noteId, anchor.top)}
                onScrollClear={() => {
                  if (sourceRef.current) railScrollSyncRef.current?.(sourceRef.current.scrollTop)
                  quickTarget.dismissNow()
                  setPick((old) => (old?.kind === artifact.kind ? undefined : old))
                }}
              />
            ) : artifact?.kind === 'markdown' ? (
              <div
                className="artifactMarkdownScroll"
                ref={markdownScrollRef}
                onScroll={(event) => {
                  railScrollSyncRef.current?.(event.currentTarget.scrollTop)
                  quickTarget.dismissNow()
                  setPick((old) => (old?.kind === 'markdown' ? undefined : old))
                }}
              >
                <div
                  className="markdown artifactMarkdown"
                  ref={markdownRef}
                  onPointerMove={(event) => {
                    if (readonly || draft || editingNote || pick || view || event.buttons !== 0)
                      return
                    const mark = (event.target as Element).closest<HTMLElement>(
                      'mark[data-artifact-notes]',
                    )
                    const ids = mark?.dataset.artifactNotes
                      ?.split(' ')
                      .map(Number)
                      .filter((id) => id > 0)
                    if (mark && ids?.length) {
                      const targetId = ids[ids.length - 1]
                      quickTarget.enterSource(
                        targetId,
                        measureNoteMarksAnchor(
                          markdownRef.current,
                          'data-artifact-notes',
                          targetId,
                          mark,
                        ),
                      )
                    } else {
                      quickTarget.leaveSource()
                    }
                  }}
                  onPointerLeave={() => quickTarget.leaveSource()}
                  onClick={(event) => {
                    if ((event.target as Element).closest('a[href]')) return
                    const mark = (event.target as Element).closest<HTMLElement>(
                      'mark[data-artifact-notes]',
                    )
                    const ids = mark?.dataset.artifactNotes
                      ?.split(' ')
                      .map(Number)
                      .filter((id) => id > 0)
                    if (
                      mark &&
                      ids?.length &&
                      !draft &&
                      !editingNote &&
                      window.getSelection()?.isCollapsed
                    ) {
                      event.preventDefault()
                      const anchor = measureNoteMarksAnchor(
                        markdownRef.current,
                        'data-artifact-notes',
                        ids[0],
                        mark,
                      )
                      focusArtifactNote(ids[0], anchor.top)
                    }
                  }}
                >
                  <Markdown
                    urlTransform={markdownUrlTransform}
                    remarkPlugins={[gfm, remarkAutoLinks, math]}
                    rehypePlugins={[
                      [katex, { trust: false, maxSize: 20, maxExpand: 1000, strict: 'ignore' }],
                      rehypeMarkdownMarks(
                        artifact.content || '',
                        preparedMarkdown,
                        markdownSourceMarks,
                        {
                          sourceAttr: 'data-artifact-source',
                          notesAttr: 'data-artifact-notes',
                          markClass: 'artifactMark',
                          quoteMarks: markdownQuoteMarks,
                          activeNoteId: activeMarkId,
                        },
                      ),
                    ]}
                    skipHtml
                    components={{
                      img: ({ alt, src }) => {
                        if (src) {
                          const local = parseLocalArtifactHref(src)
                          if (local && !isLocalhostPreviewUrl(local.path)) {
                            const resolved = resolveSiblingPath(artifact.path, local.path)
                            return (
                              <InlineArtifactImage
                                backend={backend}
                                roomId={room.id}
                                path={resolved}
                                sender={request.sender}
                                alt={alt || resolved}
                                onOpen={(resolvedPath) =>
                                  onNavigate?.({ ...local, path: resolvedPath })
                                }
                              />
                            )
                          }
                        }
                        return <span>{alt}</span>
                      },
                      a: ({ href, children }) => {
                        const local = href && onNavigate ? parseLocalArtifactHref(href) : null
                        if (local && onNavigate) {
                          const resolved = resolveSiblingPath(artifact.path, local.path)
                          return (
                            <a
                              href="#artifact"
                              className="artifactLink"
                              title={resolved}
                              onClick={(event) => {
                                event.preventDefault()
                                event.stopPropagation()
                                onNavigate({ ...local, path: resolved })
                              }}
                            >
                              {children}
                            </a>
                          )
                        }
                        if (!href || href.startsWith('#')) {
                          return <span>{children}</span>
                        }
                        return (
                          <a target="_blank" rel="noreferrer" href={href}>
                            {children}
                          </a>
                        )
                      },
                    }}
                  >
                    {preparedMarkdown}
                  </Markdown>
                </div>
              </div>
            ) : artifact?.kind === 'html' ? (
              <iframe
                key={frameReload}
                ref={iframeRef}
                className="artifactFrame"
                title={artifact.name}
                sandbox="allow-scripts"
                src="./artifact-frame.html"
                onLoad={() => setFrameEpoch((n) => n + 1)}
              />
            ) : artifact?.kind === 'url' ? (
              <iframe
                key={frameReload}
                ref={iframeRef}
                className="artifactFrame"
                title={artifact.name}
                sandbox="allow-scripts allow-forms"
                src={frameBootSrc || previewSrc}
                onLoad={() => {
                  setFrameEpoch((n) => n + 1)
                  iframeRef.current?.contentWindow?.postMessage({ type: 'sw-ping' }, '*')
                }}
              />
            ) : !artifact || artifact.kind === 'image' ? (
              <div
                ref={imageStageRef}
                className="artifactStageImage"
                onScroll={() => quickTarget.dismissNow()}
                onContextMenu={(event) => {
                  const target = event.target as Element | null
                  if (target?.closest('.notePopover')) return
                  if (
                    performance.now() < suppressImageContextUntil.current ||
                    imageDrag.current ||
                    imageRegion ||
                    pick?.kind === 'image' ||
                    draft?.kind === 'image'
                  ) {
                    suppressImageContextUntil.current = 0
                    event.preventDefault()
                    event.stopPropagation()
                    cancelImageSelection()
                  }
                }}
              >
                {imageZoomMoved && !infoOpen && (
                  <button
                    type="button"
                    className="imageZoomOval"
                    title={t('double_tap_reset_zoom')}
                    aria-label={t('artifact_reset_zoom', Math.round(imageZoom * 100))}
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      resetImageZoom()
                    }}
                  >
                    {Math.round(imageZoom * 100)}%
                  </button>
                )}
                <div className="artifactImageArea lightbox">
                  {imageFailed && !thumbSrc ? (
                    <p role="alert">{t('artifact_load_failed')}</p>
                  ) : !imageSrc && !thumbSrc ? (
                    <div
                      className="attachThumb loading"
                      style={{ width: 96, height: 96 }}
                      role="img"
                      aria-label={artifact?.name || title}
                    >
                      <span className="thumbSpinner" aria-hidden="true" />
                    </div>
                  ) : (
                    <div
                      className={
                        'artifactImageWrap' +
                        (regionMode ? ' regionMode' : ' browseMode') +
                        (imagePanning ? ' panning' : '') +
                        (imageDragging ? ' dragging' : '')
                      }
                      style={
                        {
                          transform: `translate3d(${imagePan.x}px, ${imagePan.y}px, 0) scale(${imageZoom})`,
                          '--img-zoom': imageZoom,
                        } as CSSProperties
                      }
                      onPointerDown={onImageDown}
                      onPointerMove={onImageMove}
                      onPointerUp={onImageUp}
                      onDoubleClick={onImageDoubleClick}
                      onMouseDown={(event) => {
                        if (
                          regionMode &&
                          event.button === 2 &&
                          (imageDrag.current ||
                            imageRegion ||
                            pick?.kind === 'image' ||
                            draft?.kind === 'image')
                        ) {
                          suppressImageContextUntil.current = performance.now() + 450
                          event.preventDefault()
                          event.stopPropagation()
                          cancelImageSelection()
                        }
                      }}
                      onPointerCancel={(event) => {
                        if (!regionMode || readonly) {
                          finishImagePanPointer(event.pointerId)
                        } else {
                          cancelImageSelection()
                        }
                      }}
                    >
                      <img
                        ref={imageRef}
                        src={imageSrc || thumbSrc}
                        alt={artifact?.name || title}
                        draggable={false}
                      />
                      {(!artifact || !imageSrc) && (
                        <span
                          className="artifactImgLoadingBadge"
                          aria-label={t('artifact_loading')}
                        />
                      )}
                      {imageMarks.map(({ note, index, meta }) => {
                        const regionNo = regionNumbers[note.id]
                        const x = clamp01(meta.x)
                        const y = clamp01(meta.y)
                        const w = Math.min(1 - x, clamp01(meta.w))
                        const h = Math.min(1 - y, clamp01(meta.h))
                        return (
                          <button
                            key={note.id}
                            type="button"
                            className={
                              'artifactImageMark' + (activeMarkId === note.id ? ' active' : '')
                            }
                            data-note-id={note.id}
                            style={{
                              left: x * 100 + '%',
                              top: y * 100 + '%',
                              width: Math.max(1, w * 100) + '%',
                              height: Math.max(1, h * 100) + '%',
                            }}
                            title={note.quote}
                            aria-label={note.quote}
                            onPointerDown={(event) => event.stopPropagation()}
                            onPointerEnter={(event) => {
                              if (!readonly) {
                                const badge =
                                  event.currentTarget.querySelector('span') || event.currentTarget
                                quickTarget.enterSource(note.id, {
                                  ...measureElementAnchor(badge),
                                  placement: 'beside',
                                })
                              }
                            }}
                            onPointerLeave={() => quickTarget.leaveSource()}
                            onClick={(event) => {
                              event.stopPropagation()
                              const badge =
                                event.currentTarget.querySelector('span') || event.currentTarget
                              focusArtifactNote(note.id, measureElementAnchor(badge).top)
                            }}
                          >
                            {regionNo !== undefined && <span>{regionNo}</span>}
                          </button>
                        )
                      })}
                      {imageRegion && imageRegion.w > 0 && imageRegion.h > 0 && (
                        <div
                          className="artifactImageDraft"
                          style={{
                            left: imageRegion.x * 100 + '%',
                            top: imageRegion.y * 100 + '%',
                            width: imageRegion.w * 100 + '%',
                            height: imageRegion.h * 100 + '%',
                          }}
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : artifact?.kind === 'video' ? (
              <div className="artifactStageVideo">
                {videoFailed ? (
                  <p role="alert">{t('artifact_load_failed')}</p>
                ) : videoSrc ? (
                  <video ref={videoRef} className="artifactVideo" src={videoSrc} controls playsInline />
                ) : (
                  <p>{t('artifact_loading')}</p>
                )}
              </div>
            ) : artifact?.kind === 'audio' ? (
              <div className="artifactStageAudio">
                {videoFailed ? (
                  <p role="alert">{t('artifact_load_failed')}</p>
                ) : videoSrc ? (
                  <div className="artifactAudioCard">
                    <div className="artifactAudioHead">
                      <span className="artifactAudioIcon" aria-hidden="true">
                        <Music size={22} />
                      </span>
                      <div className="artifactAudioMeta">
                        <strong>{artifact.name}</strong>
                        <small>{infoMeta}</small>
                      </div>
                    </div>
                    <audio
                      ref={audioRef}
                      className="artifactAudio"
                      src={videoSrc}
                      controls
                      preload="metadata"
                    />
                  </div>
                ) : (
                  <p>{t('artifact_loading')}</p>
                )}
              </div>
            ) : null}
            <InspectorFloatDock
              canSelectRegion={canSelectRegion}
              regionActive={regionMode}
              onToggleRegion={toggleRegionMode}
              showComment={showCommentOrb}
              commentCount={artifact?.comments.length || 0}
              onOpenComments={() => {
                if (artifact?.kind === 'video') videoRef.current?.pause()
                if (artifact?.kind === 'audio') audioRef.current?.pause()
                openArtifactComments()
              }}
            />
          </div>
        ) : null}

        {hoveredNote && quickTarget.target && !draft && !editingNote && !pick && (
          <CommentQuickActions
            anchor={quickTarget.target.anchor}
            busy={busy}
            onPointerEnter={quickTarget.enterPill}
            onPointerLeave={quickTarget.leavePill}
            onFocusCapture={quickTarget.focusPill}
            onBlurCapture={quickTarget.blurPill}
            onEdit={() => {
              rememberStageScroll()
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
              setPick(undefined)
              setDraft(undefined)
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

        {artifact && !(wide && draft) && (editingNote || draft || (!readonly && pick)) && (
          <FloatingSelectionPopover
            anchor={editingNote ? editingNote.anchor : (draft ?? pick)!.anchor}
            writingQuote={
              editingNote
                ? editingNote.note.quote
                : draft
                  ? draft.visible || draft.quote
                  : undefined
            }
            focusKey={editingNote ? `edit-${editingNote.note.id}` : draft ? 'new' : undefined}
            copyText={
              !editingNote && !draft && !pick?.isRegion ? pick?.visible || pick?.quote : undefined
            }
            readonly={readonly}
            busy={busy}
            error={error}
            value={value}
            onChange={setValue}
            onCancelPick={
              !editingNote && !draft && pick?.isRegion
                ? () => {
                    if (pick.kind === 'image') cancelImageSelection()
                    else setPick(undefined)
                  }
                : undefined
            }
            onStartComment={startDraft}
            onCancelWrite={cancelDraft}
            onSaveWrite={() => void save()}
          />
        )}
        {error && !draft && !editingNote && (
          <p className="artifactError" role="alert">
            {error}
          </p>
        )}
        </div>
        {showSidebar && artifact && (
          <NoteList
            inline
            title={t('comments_panel')}
            notes={orderedArtifactNotes}
            activeId={activeNoteId}
            onSelect={selectArtifactSidebarNote}
            focusY={sidebarFocusY}
            close={() => setSidebarOpen(false)}
            remove={readonly ? undefined : remove}
            edit={readonly ? undefined : editComment}
            attach={readonly ? undefined : queue}
            pending={queued}
            regionNumbers={regionNumbers}
            offViewIds={offViewNoteIds}
            editRequest={editRequest}
            onConsumeEditRequest={() => setEditRequest(undefined)}
            spatialLayout={artifactSpatialLayout}
            draft={
              wide && draft
                ? {
                    quote: draft.visible || draft.quote,
                    regionNumber:
                      draft.isRegion ||
                      isArtifactRegionNote(
                        { target_meta: draft.meta, target_kind: draft.kind } as Note,
                        artifact.kind,
                      )
                        ? Object.keys(regionNumbers).length + 1
                        : undefined,
                    value,
                    busy,
                    error,
                    onChange: setValue,
                    onSave: () => void save(),
                    onCancel: cancelDraft,
                  }
                : undefined
            }
            draftIndex={draftIndex}
            directComment={
              !readonly && request.messageId
                ? {
                    placeholder: directPlaceholder,
                    onSubmit: submitDirectArtifactComment,
                  }
                : undefined
            }
          />
        )}
      </div>
      {view && !showSidebar && artifact && (
        <NoteList
          title={t('artifact_comments')}
          notes={shownNotes}
          activeId={activeNoteId}
          onSelect={(note) => {
            setActiveNoteId(note.id)
            revealArtifactNote(note.id, undefined, false)
          }}
          regionNumbers={regionNumbers}
          offViewIds={offViewNoteIds}
          close={() => setView(undefined)}
          remove={readonly ? undefined : remove}
          edit={readonly ? undefined : editComment}
          attach={readonly ? undefined : queue}
          pending={queued}
          directComment={
            !readonly && request.messageId
              ? {
                  placeholder: directPlaceholder,
                  onSubmit: submitDirectArtifactComment,
                }
              : undefined
          }
        />
      )}
    </>
  )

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

  const headerNode = (
    <InspectorHeader
      title={title}
      preferMiddle={!useHtmlPageTitle}
      infoAddress={hasCopyableAddress ? displayAddress : title}
      infoMeta={infoMeta}
      infoEnabled={hasCopyableAddress}
      infoOpen={infoOpen}
      onToggleInfo={() => setInfoOpen((v) => !v)}
      onCloseInfo={() => setInfoOpen(false)}
      menuItems={allMenuItems}
      reserveMenuSlot
      menuEnabled={!loading}
      onBack={
        onBack
          ? () => {
              if (busy) return
              if (draft || editingNote) cancelDraft()
              onBack()
            }
          : undefined
      }
      backTitle={backTitle}
      expandButton={expandButton}
      onClose={onClose}
    />
  )

  if (presentation === 'pane') {
    return (
      <section
        className="artifactPane artifactViewer"
        aria-label={title}
        onKeyDown={(event) => {
          if (
            event.key === 'Escape' &&
            !view &&
            !infoOpen &&
            !document.querySelector('dialog[open]')
          ) {
            if (draft || editingNote) {
              if (!busy) {
                event.stopPropagation()
                cancelDraft()
              }
              return
            }
            event.stopPropagation()
            onClose()
          }
        }}
      >
        <div className="modal">
          {headerNode}
          {body}
        </div>
      </section>
    )
  }

  return (
    <Modal
      title={title}
      close={() => {
        if (busy) return
        if (draft || editingNote) cancelDraft()
        else onClose()
      }}
      wide
      className="artifactViewer"
      customHeader={headerNode}
    >
      {body}
    </Modal>
  )
}
