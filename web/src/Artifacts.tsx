import { t, commentsLabel } from './i18n'
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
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
  Eye,
  FileText,
  Maximize2,
  MessageSquareText,
  Minimize2,
  MousePointer2,
  X,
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
  type Room,
} from './shared'
import { NoteChip, NoteList } from './Comments'
import { MediaContext } from './Media'
import {
  markdownUrlTransform,
  parseLocalArtifactHref,
  type LocalArtifactHref,
} from './MessageBody'

type DraftPick = {
  kind: string
  start: number
  end: number
  quote: string
  visible: string
  meta?: string
}

type ImageRegion = { x: number; y: number; w: number; h: number }

type SourceRange = { id: number; start: number; end: number }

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

function fileName(path: string) {
  return path.split(/[\\/]/).pop() || path
}

function resolveSiblingPath(baseFile: string, targetPath: string) {
  if (targetPath.startsWith('/') || targetPath.startsWith('~/')) return targetPath
  const slash = baseFile.lastIndexOf('/')
  if (slash < 0) return targetPath
  return baseFile.slice(0, slash + 1) + targetPath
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

function sourcePieces(text: string, offset: number, marks: SourceRange[]) {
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
        className="artifactMark"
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
  onOpenNotes,
}: {
  content: string
  kind: string
  comments: Note[]
  targetLine?: number
  targetEndLine?: number
  rootRef: RefObject<HTMLDivElement | null>
  onOpenNotes: (ids: number[]) => void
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
  useEffect(() => {
    if (!targetLine || !rootRef.current) return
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
      onClick={(event) => {
        const mark = (event.target as Element).closest<HTMLElement>('mark[data-artifact-notes]')
        const ids = mark?.dataset.artifactNotes?.split(' ').map(Number)
        if (ids?.length && window.getSelection()?.isCollapsed) {
          event.preventDefault()
          onOpenNotes(ids)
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
            <span className="artifactLineText">{sourcePieces(line.text, line.offset, marks)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function sourceSelection(root: HTMLElement, content: string): DraftPick | undefined {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const visible = selection.toString()
  if (!visible.trim()) return
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-artifact-source]')).filter(
    (el) => el.firstChild && range.intersectsNode(el),
  )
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
  return { kind: '', start, end, quote, visible }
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
}) {
  const cache = useContext(MediaContext)
  const [artifact, setArtifact] = useState<Artifact>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [retry, setRetry] = useState(0)
  const [mode, setMode] = useState<'preview' | 'source'>('preview')
  const [regionMode, setRegionMode] = useState(false)
  const [pick, setPick] = useState<DraftPick>()
  const [draft, setDraft] = useState<DraftPick>()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useState<number[]>()
  const [frameReady, setFrameReady] = useState(false)
  const [imageSrc, setImageSrc] = useState('')
  const [imageFailed, setImageFailed] = useState(false)
  const [imageRegion, setImageRegion] = useState<ImageRegion>()
  const [videoSrc, setVideoSrc] = useState('')
  const [videoFailed, setVideoFailed] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const sourceRef = useRef<HTMLDivElement>(null)
  const markdownRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const imageDrag = useRef<{ x: number; y: number } | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const title = request.nameHint || artifact?.name || fileName(request.path)

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError('')
    setArtifact(undefined)
    setPick(undefined)
    setDraft(undefined)
    setValue('')
    setError('')
    setView(undefined)
    setRegionMode(false)
    setFrameReady(false)
    setImageRegion(undefined)
    setImageSrc('')
    setImageFailed(false)
    setVideoSrc('')
    setVideoFailed(false)
    const params = new URLSearchParams({ path: request.path })
    if (request.sender) params.set('sender', request.sender)
    api<Artifact>(backend, `rooms/${room.id}/artifact?${params.toString()}`)
      .then((data) => {
        if (!active) return
        setArtifact({ ...data, comments: data.comments || [] })
        setMode(
          request.line && (data.kind === 'text' || data.kind === 'markdown' || data.kind === 'html')
            ? 'source'
            : data.kind === 'text'
              ? 'source'
              : 'preview',
        )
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

  // Image artifacts use the existing media cache so cached originals open
  // instantaneously without revoking shared blob URLs.
  useEffect(() => {
    if (!cache || !artifact || artifact.kind !== 'image') return
    let active = true
    setImageFailed(false)
    const apiPath = request.mediaId
      ? 'media/' + request.mediaId
      : `rooms/${room.id}/artifact?path=${encodeURIComponent(artifact.path)}&sender=${encodeURIComponent(request.sender || '')}&raw=1`
    const hit = cache.peekUrl(backend, apiPath)
    if (hit) {
      setImageSrc(hit)
      return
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
    if (!artifact || artifact.kind !== 'video') return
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
    if (mode !== 'preview') setFrameReady(false)
  }, [artifact?.kind, mode])

  const htmlMarks = useMemo(
    () =>
      artifact?.kind === 'html'
        ? artifact.comments.map((c) => ({ id: c.id, quote: c.quote, meta: parseMeta(c.target_meta) }))
        : [],
    [artifact?.kind, artifact?.comments],
  )

  useEffect(() => {
    if (!artifact || artifact.kind !== 'html' || mode !== 'preview' || !frameReady) return
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'sw-render',
        html: artifact.content || '',
        marks: htmlMarks,
        regionMode,
        clearDraft: !pick && !draft,
      },
      '*',
    )
  }, [artifact?.kind, artifact?.content, htmlMarks, regionMode, mode, frameReady, Boolean(pick || draft)])

  useEffect(() => {
    if (!artifact || artifact.kind !== 'html') return
    function onMessage(event: MessageEvent) {
      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data
      if (!data || data.source !== 'sw-artifact') return
      if (data.type === 'ready') {
        setFrameReady(true)
      } else if (data.type === 'select-text') {
        const quote = String(data.quote || '').trim()
        if (!quote) return
        setPick({
          kind: 'html',
          start: 0,
          end: 0,
          quote,
          visible: quote,
          meta: JSON.stringify({ mode: 'text', selector: String(data.selector || '').slice(0, 240) }),
        })
      } else if (data.type === 'select-region') {
        const quote = String(data.quote || '').trim() || t('artifact_select_region')
        setPick({
          kind: 'html',
          start: 0,
          end: 0,
          quote,
          visible: quote,
          meta: JSON.stringify({ mode: 'region', ...(data.meta || {}) }).slice(0, 1000),
        })
      } else if (data.type === 'open-notes' && Array.isArray(data.ids)) {
        const ids = data.ids.map(Number).filter(Number.isFinite)
        if (ids.length) setView(ids)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [artifact?.kind])

  const sourceKind = artifact?.kind === 'text' || artifact?.kind === 'markdown' || artifact?.kind === 'html'
  const sourceVisible = !!artifact && sourceKind && (artifact.kind === 'text' || mode === 'source')

  useEffect(() => {
    if (!sourceVisible || draft || view) return
    function changed() {
      const root = sourceRef.current
      if (!root || !artifact) return
      const found = sourceSelection(root, artifact.content || '')
      setPick(found ? { ...found, kind: artifact.kind, meta: JSON.stringify({ mode: 'source' }) } : undefined)
    }
    document.addEventListener('selectionchange', changed)
    return () => document.removeEventListener('selectionchange', changed)
  }, [sourceVisible, artifact, draft, view])

  useEffect(() => {
    if (!artifact || artifact.kind !== 'markdown' || mode !== 'preview' || draft) return
    function changed() {
      const root = markdownRef.current
      const selection = window.getSelection()
      if (!root || !selection?.rangeCount || selection.isCollapsed) {
        setPick((old) => (old?.kind === 'markdown' ? undefined : old))
        return
      }
      const range = selection.getRangeAt(0)
      if (!root.contains(range.commonAncestorContainer)) return
      const quote = selection.toString().trim()
      if (!quote) return
      setPick({
        kind: 'markdown',
        start: 0,
        end: 0,
        quote,
        visible: quote,
        meta: JSON.stringify({ mode: 'preview' }),
      })
    }
    document.addEventListener('selectionchange', changed)
    return () => document.removeEventListener('selectionchange', changed)
  }, [artifact, mode, draft])

  function changeMode(next: 'preview' | 'source') {
    setMode(next)
    setRegionMode(false)
    setPick(undefined)
    setDraft(undefined)
    setValue('')
    setError('')
    window.getSelection()?.removeAllRanges()
  }

  function startDraft() {
    if (!pick || !pick.quote.trim()) return
    setDraft(pick)
    setPick(undefined)
    setValue('')
    setError('')
    window.getSelection()?.removeAllRanges()
  }

  function imagePoint(event: ReactPointerEvent<HTMLDivElement>) {
    const rect = imageRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
    return {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
    }
  }

  function onImageDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (readonly || !imageRef.current) return
    if ((event.target as Element).closest('.artifactImageMark')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const point = imagePoint(event)
    imageDrag.current = point
    setImageRegion({ x: point.x, y: point.y, w: 0, h: 0 })
    setDraft(undefined)
    setError('')
  }

  function onImageMove(event: ReactPointerEvent<HTMLDivElement>) {
    const start = imageDrag.current
    if (!start) return
    const point = imagePoint(event)
    setImageRegion({
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      w: Math.abs(point.x - start.x),
      h: Math.abs(point.y - start.y),
    })
  }

  function onImageUp(event: ReactPointerEvent<HTMLDivElement>) {
    const start = imageDrag.current
    if (!start) return
    imageDrag.current = null
    const point = imagePoint(event)
    const dx = Math.abs(point.x - start.x)
    const dy = Math.abs(point.y - start.y)
    if (dx < 0.012 && dy < 0.012) {
      const size = 0.055
      const x = clamp01(start.x - size / 2)
      const y = clamp01(start.y - size / 2)
      setImageRegion({ x, y, w: size, h: size })
    } else {
      setImageRegion({
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        w: dx,
        h: dy,
      })
    }
  }

  function beginImageDraft() {
    if (!artifact || readonly) return
    const region =
      imageRegion && imageRegion.w > 0.005 && imageRegion.h > 0.005
        ? imageRegion
        : { x: 0, y: 0, w: 1, h: 1 }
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
    setDraft({
      kind: 'image',
      start: 0,
      end: 0,
      quote,
      visible: quote,
      meta: JSON.stringify({
        x: round5(region.x),
        y: round5(region.y),
        w: round5(region.w),
        h: round5(region.h),
      }),
    })
    setPick(undefined)
    setValue('')
    setError('')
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
    })
    setPick(undefined)
    setValue('')
    setError('')
  }

  function cancelDraft() {
    setDraft(undefined)
    setValue('')
    setError('')
  }

  async function save() {
    if (!draft || !artifact || busy || !value.trim() || !request.messageId || readonly) return
    setBusy(true)
    setError('')
    try {
      const note = await api<Note>(backend, `rooms/${room.id}/comments`, {
        message_id: request.messageId,
        start: draft.start,
        end: draft.end,
        quote: draft.quote,
        text: value.trim(),
        key: nonce(),
        target_path: artifact.path,
        target_kind: draft.kind,
        ...(draft.meta ? { target_meta: draft.meta } : {}),
      })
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
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function remove(note: Note) {
    await api(backend, `rooms/${room.id}/comments/delete`, { id: note.id })
    setArtifact((old) =>
      old ? { ...old, comments: old.comments.filter((item) => item.id !== note.id) } : old,
    )
    detach(note)
    onChanged()
  }

  const shownNotes = artifact
    ? artifact.comments.filter((note) => !view?.length || view.includes(note.id))
    : []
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

  const body = (
    <>
      <div className="artifactShell">
        <div className="artifactToolbar">
          <div className="artifactPath" title={artifact?.path || request.path}>
            <FileText size={15} aria-hidden="true" />
            <code>{artifact?.path || request.path}</code>
            {artifact && <small>{formatBytes(artifact.size)}</small>}
            <CopyText text={artifact?.path || request.path} />
          </div>
          <div className="artifactTools">
            {artifact && (artifact.kind === 'markdown' || artifact.kind === 'html') && (
              <div className="artifactToggle" role="group" aria-label={t('artifact_preview')}>
                <button
                  type="button"
                  aria-pressed={mode === 'preview'}
                  onClick={() => changeMode('preview')}
                >
                  <Eye size={14} aria-hidden="true" />
                  {t('artifact_preview')}
                </button>
                <button
                  type="button"
                  aria-pressed={mode === 'source'}
                  onClick={() => changeMode('source')}
                >
                  <Code2 size={14} aria-hidden="true" />
                  {t('artifact_source')}
                </button>
              </div>
            )}
            {artifact?.kind === 'html' && mode === 'preview' && (
              <button
                type="button"
                className={'artifactActionBtn' + (regionMode ? ' active' : '')}
                aria-pressed={regionMode}
                onClick={() => {
                  setRegionMode((value) => !value)
                  setPick(undefined)
                  setDraft(undefined)
                  setValue('')
                }}
              >
                <MousePointer2 size={15} aria-hidden="true" />
                {t('artifact_select_region')}
              </button>
            )}
            {artifact?.kind === 'image' && !readonly && (
              <button type="button" className="artifactActionBtn primary" onClick={beginImageDraft}>
                <MessageSquareText size={15} aria-hidden="true" />
                {t('artifact_comment_image')}
              </button>
            )}
            {artifact?.kind === 'video' && !readonly && (
              <button
                type="button"
                className="artifactActionBtn primary"
                onClick={beginVideoDraft}
                disabled={!videoSrc}
              >
                <MessageSquareText size={15} aria-hidden="true" />
                {t('artifact_comment_time')}
              </button>
            )}
            {artifact && artifact.comments.length > 0 && (
              <NoteChip notes={artifact.comments} open={() => setView([])} />
            )}
          </div>
        </div>

        {loading ? (
          <div className="artifactState">{t('artifact_loading')}</div>
        ) : loadError ? (
          <div className="artifactState artifactErrorState" role="alert">
            <FileText size={28} aria-hidden="true" />
            <h3>{t('artifact_load_failed')}</h3>
            <p>{loadError}</p>
            <div className="artifactUnsupportedPath">
              <code>{request.path}</code>
              <CopyText text={request.path} />
            </div>
          </div>
        ) : artifact ? (
          <div className={'artifactStage kind-' + artifact.kind + (mode === 'source' ? ' mode-source' : '')}>
            {artifact.kind === 'unsupported' ? (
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
            ) : artifact.kind === 'text' || (artifact.kind === 'markdown' && mode === 'source') || (artifact.kind === 'html' && mode === 'source') ? (
              <ArtifactSource
                content={artifact.content || ''}
                kind={artifact.kind}
                comments={artifact.comments}
                targetLine={request.line}
                targetEndLine={request.endLine}
                rootRef={sourceRef}
                onOpenNotes={setView}
              />
            ) : artifact.kind === 'markdown' ? (
              <div className="artifactMarkdownScroll">
                <div className="markdown artifactMarkdown" ref={markdownRef}>
                  <Markdown
                    urlTransform={markdownUrlTransform}
                    remarkPlugins={[gfm, math]}
                    rehypePlugins={[
                      [katex, { trust: false, maxSize: 20, maxExpand: 1000, strict: 'ignore' }],
                    ]}
                    skipHtml
                    components={{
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
                    {artifact.content || ''}
                  </Markdown>
                </div>
              </div>
            ) : artifact.kind === 'html' ? (
              <iframe
                ref={iframeRef}
                className="artifactFrame"
                title={artifact.name}
                sandbox="allow-scripts"
                src="./artifact-frame.html"
                onLoad={() => setFrameReady(true)}
              />
            ) : artifact.kind === 'image' ? (
              <div className="artifactStageImage">
                <div className="artifactImageArea lightbox">
                  {imageFailed ? (
                    <p role="alert">{t('artifact_load_failed')}</p>
                  ) : !imageSrc ? (
                    <p>{t('artifact_loading')}</p>
                  ) : (
                    <div
                      className="artifactImageWrap"
                      onPointerDown={onImageDown}
                      onPointerMove={onImageMove}
                      onPointerUp={onImageUp}
                      onPointerCancel={() => {
                        imageDrag.current = null
                      }}
                    >
                      <img ref={imageRef} src={imageSrc} alt={artifact.name} draggable={false} />
                      {imageMarks.map(({ note, index, meta }) => {
                        const x = clamp01(meta.x)
                        const y = clamp01(meta.y)
                        const w = Math.min(1 - x, clamp01(meta.w))
                        const h = Math.min(1 - y, clamp01(meta.h))
                        return (
                          <button
                            key={note.id}
                            type="button"
                            className="artifactImageMark"
                            style={{
                              left: x * 100 + '%',
                              top: y * 100 + '%',
                              width: Math.max(1, w * 100) + '%',
                              height: Math.max(1, h * 100) + '%',
                            }}
                            title={note.quote}
                            aria-label={note.quote}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.stopPropagation()
                              setView([note.id])
                            }}
                          >
                            <span>{index + 1}</span>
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
                {!readonly && <p className="artifactHint">{t('artifact_image_hint')}</p>}
              </div>
            ) : artifact.kind === 'video' ? (
              <div className="artifactStageVideo">
                {videoFailed ? (
                  <p role="alert">{t('artifact_load_failed')}</p>
                ) : videoSrc ? (
                  <video ref={videoRef} className="artifactVideo" src={videoSrc} controls playsInline />
                ) : (
                  <p>{t('artifact_loading')}</p>
                )}
                {!readonly && <p className="artifactHint">{t('artifact_video_hint')}</p>}
              </div>
            ) : null}
            {artifact.kind === 'html' && mode === 'preview' && !readonly && (
              <p className="artifactHint artifactHtmlHint">{t('artifact_html_hint')}</p>
            )}
            {sourceVisible && !readonly && (
              <p className="artifactHint artifactTextHint">{t('artifact_text_hint')}</p>
            )}
          </div>
        ) : null}

        {artifact && !readonly && pick && !draft && (
          <div className="artifactPickBar">
            <div className="artifactPickQuote">
              <span>{t('comment')}</span>
              <blockquote>{pick.visible || pick.quote}</blockquote>
            </div>
            <button type="button" className="primary" onMouseDown={(e) => e.preventDefault()} onClick={startDraft}>
              <MessageSquareText size={15} aria-hidden="true" />
              {t('comment')}
            </button>
          </div>
        )}
        {artifact && !readonly && draft && (
          <form
            className="artifactComposer"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <blockquote>{draft.visible || draft.quote}</blockquote>
            <textarea
              autoFocus
              value={value}
              disabled={busy}
              onChange={(event) => setValue(event.target.value)}
              maxLength={4000}
              placeholder={t('write_comment')}
              aria-label={t('write_comment')}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void save()
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  cancelDraft()
                }
              }}
            />
            {error && <p role="alert">{error}</p>}
            <div className="noteActions">
              <button type="button" disabled={busy} onClick={cancelDraft}>
                {t('cancel')}
              </button>
              <button className="primary" disabled={busy || !value.trim()}>
                {busy ? t('saving') : t('save_comment')}
              </button>
            </div>
          </form>
        )}
        {error && !draft && (
          <p className="artifactError" role="alert">
            {error}
          </p>
        )}
      </div>
      {view && artifact && (
        <NoteList
          title={t('artifact_comments')}
          notes={shownNotes}
          close={() => setView(undefined)}
          remove={readonly ? undefined : remove}
          attach={readonly ? undefined : queue}
          pending={queued}
        />
      )}
    </>
  )

  if (presentation === 'pane') {
    return (
      <section
        className="artifactPane artifactViewer"
        aria-label={title}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !draft && !view && !document.querySelector('dialog[open]')) {
            event.stopPropagation()
            onClose()
          }
        }}
      >
        <div className="modal">
          <header>
            <h2 title={title}>{title}</h2>
            <div className="artifactHeaderBtns">
              {onToggleExpand && (
                <button
                  type="button"
                  className="icon"
                  aria-label={t('artifact_expand')}
                  title={t('artifact_expand')}
                  onClick={onToggleExpand}
                >
                  <Maximize2 />
                </button>
              )}
              <button type="button" aria-label={t('dismiss')} title={t('dismiss')} className="icon" onClick={onClose}>
                <X />
              </button>
            </div>
          </header>
          {body}
        </div>
      </section>
    )
  }

  return (
    <Modal
      title={title}
      close={onClose}
      wide
      className="artifactViewer"
      headerExtra={
        onToggleExpand ? (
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
      }
    >
      {body}
    </Modal>
  )
}
