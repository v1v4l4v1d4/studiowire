import { t } from './i18n'
import {
  classifySelectedFile,
  FILE_INPUT_ACCEPT,
  MAX_ATTACHMENTS,
  MAX_AUDIO_BYTES,
  MAX_DOC_BYTES,
  MAX_IMAGE_SOURCE_BYTES,
  Picture,
  prepareImageAttachment,
  prepareVideoAttachment,
  type DraftImage,
} from './Media'
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { ArrowUp, AtSign, Eraser, Maximize2, Minimize2, Paperclip, X } from 'lucide-react'
import {
  agentAliases,
  agents,
  Avatar,
  label,
  nonce,
  roomAgents,
  type Agent,
  type Room,
} from './shared'
import { getStickyMention, setStickyMention } from './Backends'
import {
  cacheDraftImages,
  clearDraftImages,
  clearDraftSegments,
  loadDraftImages,
  loadDraftSegments,
  saveDraftSegments,
  type DraftSegment,
} from './workspaceState'

export type MentionTarget = 'all' | Agent

export type ComposerHandle = {
  insertMention: (who: Agent) => void
  clear: (keepSticky?: Agent | null) => void
  restore: (text: string, to: MentionTarget, imgs?: DraftImage[]) => void
  focus: () => void
}

type Trigger = {
  node: Text
  start: number
  end: number
  query: string
}

type Option = {
  id: MentionTarget
  title: string
  subtitle: string
  keywords: string
}

function isMentionEl(n: Node | null): n is HTMLElement {
  return !!n && n.nodeType === Node.ELEMENT_NODE && !!(n as HTMLElement).dataset.mention
}

function createMentionSpan(target: MentionTarget) {
  const span = document.createElement('span')
  span.className = 'mentionToken'
  span.contentEditable = 'false'
  span.dataset.mention = target
  span.textContent = '@' + label[target]
  return span
}

function serializeDraftSegments(root: HTMLElement): DraftSegment[] {
  const segments: DraftSegment[] = []
  const pushText = (text: string) => {
    if (!text) return
    const last = segments[segments.length - 1]
    if (last?.type === 'text') last.text += text
    else segments.push({ type: 'text', text })
  }
  const walk = (node: Node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE) {
        pushText((child.nodeValue || '').replace(/\u00a0/g, ' '))
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement
        if (el.dataset.sentinel) continue
        if (el.dataset.mention) {
          const target = el.dataset.mention as MentionTarget
          if (target === 'all' || (agents as readonly string[]).includes(target))
            segments.push({ type: 'mention', target })
        } else if (el.tagName === 'BR') {
          pushText('\n')
        } else {
          const block = el.tagName === 'DIV' || el.tagName === 'P'
          if (block && segments.length) pushText('\n')
          walk(el)
        }
      }
    }
  }
  walk(root)
  return segments
}

function appendDraftSegments(root: HTMLElement, segments: DraftSegment[]) {
  root.innerHTML = ''
  for (const segment of segments) {
    if (segment.type === 'mention') {
      root.append(createMentionSpan(segment.target))
      continue
    }
    const lines = segment.text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) root.append(document.createTextNode(lines[i]))
      if (i < lines.length - 1) root.append(document.createElement('br'))
    }
  }
  if (root.lastChild?.nodeName === 'BR') {
    const sentinel = document.createElement('br')
    sentinel.dataset.sentinel = '1'
    root.append(sentinel)
  }
}

export function extractDraft(
  root: HTMLElement,
  present: Agent[],
): {
  body: string
  to: MentionTarget
  explicitSingle: Agent | null
  hasMessageText: boolean
} {
  const mentioned = new Set<MentionTarget>()
  let out = ''
  let textWithoutMentions = ''
  const walk = (node: Node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE) {
        const chunk = (child.nodeValue || '').replace(/\u00a0/g, ' ')
        out += chunk
        textWithoutMentions += chunk
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement
        if (el.dataset.sentinel) continue
        if (el.dataset.mention) {
          const m = el.dataset.mention as MentionTarget
          mentioned.add(m)
          out += el.textContent || ''
        } else if (el.tagName === 'BR') {
          out += '\n'
          textWithoutMentions += '\n'
        } else {
          const block = el.tagName === 'DIV' || el.tagName === 'P'
          if (block && out && !out.endsWith('\n')) {
            out += '\n'
            textWithoutMentions += '\n'
          }
          walk(el)
        }
      }
    }
  }
  walk(root)

  const plainRegex = new RegExp(
    `(^|[^a-zA-Z0-9._+/-])([@＠](${agents.join('|')}|所有人|all))(?=$|[^a-zA-Z0-9_-])`,
    'gi',
  )
  let m: RegExpExecArray | null
  while ((m = plainRegex.exec(out)) !== null) {
    const raw = m[3].toLowerCase()
    if (raw === 'all' || raw === '所有人') mentioned.add('all')
    else if ((agents as readonly string[]).includes(raw)) mentioned.add(raw as Agent)
  }
  const strippedPlain = textWithoutMentions.replace(plainRegex, '$1')

  let explicitSingle: Agent | null = null
  if (!mentioned.has('all')) {
    const named = agents.filter((a) => mentioned.has(a) && present.includes(a))
    if (named.length === 1) explicitSingle = named[0]
  }

  let to: MentionTarget = 'all'
  if (explicitSingle) {
    to = explicitSingle
  } else if (present.length === 1) {
    to = present[0]
  }

  return {
    body: out.slice(0, 12000),
    to,
    explicitSingle,
    hasMessageText: strippedPlain.trim().length > 0,
  }
}

function detectTrigger(root: HTMLElement): Trigger | null {
  const sel = window.getSelection()
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return null
  const range = sel.getRangeAt(0)
  if (!root.contains(range.startContainer)) return null
  let node: Node = range.startContainer
  let offset = range.startOffset
  if (node.nodeType === Node.ELEMENT_NODE && offset > 0) {
    const prev = node.childNodes[offset - 1]
    if (prev && prev.nodeType === Node.TEXT_NODE) {
      node = prev
      offset = (prev as Text).data.length
    }
  }
  if (node.nodeType !== Node.TEXT_NODE) return null
  const textNode = node as Text
  const before = textNode.data.slice(0, offset)
  const match = /(^|[^a-zA-Z0-9._+/-])([@＠])([^\s@＠]{0,24})$/.exec(before)
  if (!match) return null
  return {
    node: textNode,
    start: match.index + match[1].length,
    end: offset,
    query: match[3],
  }
}

function placeCaret(node: Node, offset: number) {
  const sel = window.getSelection()
  if (!sel) return
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range)
}

function hasContentAfter(node: Node): boolean {
  for (let cur = node.nextSibling; cur; cur = cur.nextSibling) {
    if (cur.nodeType === Node.TEXT_NODE) {
      if ((cur as Text).data.length > 0) return true
    } else if (cur.nodeType === Node.ELEMENT_NODE) {
      if (!(cur as HTMLElement).dataset.sentinel) return true
    }
  }
  return false
}

function normalizeSentinels(root: HTMLElement) {
  const sentinels = Array.from(root.querySelectorAll<HTMLElement>('br[data-sentinel="1"]'))
  for (let i = 0; i < sentinels.length; i++) {
    const s = sentinels[i]
    if (hasContentAfter(s) || i < sentinels.length - 1) {
      delete s.dataset.sentinel
    }
  }
}

function ensureTrailingSentinel(root: HTMLElement, br: HTMLBRElement) {
  normalizeSentinels(root)
  if (hasContentAfter(br)) return
  const parent = br.parentNode
  if (!parent) return
  while (
    br.nextSibling &&
    br.nextSibling.nodeType === Node.TEXT_NODE &&
    !(br.nextSibling as Text).data
  ) {
    br.nextSibling.remove()
  }
  if (!root.querySelector('br[data-sentinel="1"]')) {
    const sentinel = document.createElement('br')
    sentinel.dataset.sentinel = '1'
    parent.insertBefore(sentinel, br.nextSibling)
  }
}

function scrollCaretIntoView(root: HTMLElement) {
  const sel = window.getSelection()
  if (!sel || !sel.rangeCount) return
  const range = sel.getRangeAt(0)
  if (!root.contains(range.startContainer)) return

  const probe = document.createElement('span')
  probe.dataset.sentinel = '1'
  probe.textContent = '\u200b'
  const probeRange = range.cloneRange()
  probeRange.collapse(true)
  probeRange.insertNode(probe)

  const caretRect = probe.getBoundingClientRect()
  const rootRect = root.getBoundingClientRect()

  const restored = document.createRange()
  restored.setStartBefore(probe)
  restored.collapse(true)
  probe.remove()
  sel.removeAllRanges()
  sel.addRange(restored)

  const pad = 4
  if (caretRect.height > 0 && rootRect.height > 0) {
    if (caretRect.bottom > rootRect.bottom - pad) {
      root.scrollTop += caretRect.bottom - (rootRect.bottom - pad)
    } else if (caretRect.top < rootRect.top + pad) {
      root.scrollTop -= rootRect.top + pad - caretRect.top
    }
  }
}

function placeCaretAtEnd(root: HTMLElement) {
  root.focus({ preventScroll: true })
  const sel = window.getSelection()
  if (!sel) return
  const range = document.createRange()
  range.selectNodeContents(root)
  range.collapse(false)
  if (root.lastChild && (root.lastChild as HTMLElement).dataset?.sentinel) {
    range.setStartBefore(root.lastChild)
    range.collapse(true)
  }
  sel.removeAllRanges()
  sel.addRange(range)
}

export const Composer = forwardRef<
  ComposerHandle,
  {
    backendId: string
    room: Room
    mobile: boolean
    sidecar: boolean
    posting: boolean
    commentAttachment?: React.ReactNode
    onError: (msg: string) => void
    onPreview: (image: DraftImage) => void
    onTargetChange?: (to: MentionTarget) => void
    hasQueuedComments?: boolean
    onClearQueued?: () => void
    onSend: (
      body: string,
      to: MentionTarget,
      images: DraftImage[],
      explicitSingle: Agent | null,
    ) => void
  }
>(function Composer(
  {
    backendId,
    room,
    mobile,
    sidecar,
    posting,
    commentAttachment,
    onError,
    onPreview,
    onTargetChange,
    hasQueuedComments = false,
    onClearQueued,
    onSend,
  },
  ref,
) {
  const editorRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<Trigger | null>(null)
  const dismissedKeyRef = useRef<string>('')
  const composingRef = useRef(false)
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const imagesHydratedRef = useRef(false)
  const clearWrapRef = useRef<HTMLSpanElement>(null)

  const present = roomAgents(room)
  const defaultTarget: MentionTarget = present.length === 1 ? present[0] : 'all'

  const [empty, setEmpty] = useState(true)
  const [hasContent, setHasContent] = useState(false)
  const [images, setImages] = useState<DraftImage[]>([])
  const [dragging, setDragging] = useState(false)
  const [query, setQuery] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const compressJobsRef = useRef<Map<string, AbortController>>(new Map())

  useEffect(() => {
    return () => {
      for (const ctrl of compressJobsRef.current.values()) ctrl.abort()
      compressJobsRef.current.clear()
    }
  }, [])

  const hasCompressing = images.some((x) => x.compressing)
  const canSend =
    !posting &&
    !hasCompressing &&
    present.length > 0 &&
    (hasContent || images.length > 0 || !!commentAttachment)

  function persistDraftNow(el = editorRef.current) {
    if (!el) return
    saveDraftSegments(backendId, room.id, serializeDraftSegments(el))
  }

  function scheduleDraftPersist() {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current)
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null
      persistDraftNow()
    }, 250)
  }

  useEffect(() => {
    if (!imagesHydratedRef.current) return
    cacheDraftImages(backendId, room.id, images)
  }, [images, backendId, room.id])

  useEffect(() => {
    if (!confirmClear) return
    const onPointerDown = (event: PointerEvent) => {
      const wrap = clearWrapRef.current
      if (wrap && !wrap.contains(event.target as Node)) setConfirmClear(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setConfirmClear(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [confirmClear])

  useEffect(() => {
    if (confirmClear && (posting || (empty && images.length === 0 && !hasQueuedComments))) {
      setConfirmClear(false)
    }
  }, [confirmClear, posting, empty, images.length, hasQueuedComments])

  const allOptions: Option[] = [
    ...(present.length > 1
      ? [
          {
            id: 'all' as const,
            title: t('everyone'),
            subtitle: t('notify_all'),
            keywords: 'all 所有人 全部',
          },
        ]
      : []),
    ...present.map((a) => {
      const project = room.members[a]?.project || ''
      return {
        id: a,
        title: label[a],
        subtitle:
          a === 'antigravity' && !sidecar ? project + ' · ' + t('sidecar_offline') : project,
        keywords: `${a} ${agentAliases[a]} ${label[a].toLowerCase()} ${project.toLowerCase()}`,
      }
    }),
  ]

  const filtered =
    query === null
      ? []
      : allOptions.filter((opt) => {
          const q = query.trim().toLowerCase()
          return !q || opt.keywords.includes(q) || opt.title.toLowerCase().includes(q)
        })

  const menuOpen = query !== null && filtered.length > 0

  useEffect(() => {
    if (!expanded && !menuOpen) return
    const back = (event: Event) => {
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      if (menuOpen) closeMenu(true)
      else setExpanded(false)
    }
    window.addEventListener('studiowire:back', back)
    return () => window.removeEventListener('studiowire:back', back)
  }, [expanded, menuOpen])

  // Resizing the same editor preserves the IME, selection, and unsent attachments.
  useLayoutEffect(() => {
    if (!mobile) {
      setExpanded(false)
      return
    }
    const el = editorRef.current
    if (
      el &&
      document.activeElement === el &&
      window.getSelection()?.isCollapsed &&
      el.scrollHeight > el.clientHeight
    ) {
      scrollCaretIntoView(el)
    }
  }, [expanded, mobile])

  function toggleSize() {
    const el = editorRef.current
    if (el && document.activeElement !== el) placeCaretAtEnd(el)
    closeMenu()
    setExpanded(!expanded)
  }

  function toggleMentions() {
    if (menuOpen) {
      closeMenu(true)
      return
    }
    const el = editorRef.current
    if (el && document.activeElement !== el) placeCaretAtEnd(el)
    triggerRef.current = null
    setActiveIndex(0)
    setQuery('')
  }

  // Restore the saved draft (text + @mention tokens + attachments) or sticky mention.
  useEffect(() => {
    const el = editorRef.current
    if (!el) return
    let alive = true
    imagesHydratedRef.current = false
    void loadDraftImages(backendId, room.id).then((savedImages) => {
      if (!alive) return
      imagesHydratedRef.current = true
      if (savedImages.length) setImages((old) => (old.length ? old : savedImages))
    })
    const draft = loadDraftSegments(backendId, room.id)
    if (draft?.some((s) => s.type === 'mention' || s.text.length > 0)) {
      appendDraftSegments(el, draft)
      syncFromDOM(false)
    } else {
      const saved = getStickyMention(backendId, room.id)
      if (saved && room.members[saved]?.id && el.childNodes.length === 0) {
        const span = createMentionSpan(saved)
        const space = document.createTextNode(' ')
        el.append(span, space)
        setEmpty(false)
        setHasContent(false)
        onTargetChange?.(saved)
        if (!mobile) {
          el.focus({ preventScroll: true })
          placeCaret(space, 1)
        }
      } else if (el.childNodes.length === 0) {
        onTargetChange?.(defaultTarget)
      }
    }
    const flush = () => {
      if (persistTimerRef.current) {
        clearTimeout(persistTimerRef.current)
        persistTimerRef.current = null
      }
      persistDraftNow(el)
    }
    window.addEventListener('pagehide', flush)
    return () => {
      alive = false
      window.removeEventListener('pagehide', flush)
      // React clears editorRef on unmount before the debounced write can run.
      if (persistTimerRef.current) flush()
    }
  }, [backendId, room.id])

  function cancelAllCompression() {
    for (const ctrl of compressJobsRef.current.values()) ctrl.abort()
    compressJobsRef.current.clear()
  }

  function removeDraftAttachment(id: string) {
    const ctrl = compressJobsRef.current.get(id)
    if (ctrl) {
      ctrl.abort()
      compressJobsRef.current.delete(id)
    }
    setImages((old) => old.filter((x) => x.id !== id))
  }

  function addFiles(list: FileList | File[]) {
    const files = Array.from(list)
    if (!files.length) return
    if (images.length + files.length > MAX_ATTACHMENTS) {
      onError(t('attachment_limit', MAX_ATTACHMENTS))
      return
    }
    const added: DraftImage[] = []
    const imageJobs: { id: string; file: File; controller: AbortController }[] = []
    const videoJobs: { id: string; file: File; controller: AbortController }[] = []
    for (const f of files) {
      const kind = classifySelectedFile(f)
      if (!kind) {
        onError(t('attachment_types'))
        return
      }
      if (kind === 'image' && f.size > MAX_IMAGE_SOURCE_BYTES) {
        onError(t('image_size'))
        return
      }
      if (kind === 'audio' && f.size > MAX_AUDIO_BYTES) {
        onError(t('audio_size'))
        return
      }
      if (kind === 'document' && f.size > MAX_DOC_BYTES) {
        onError(t('doc_size'))
        return
      }
      const id = nonce()
      if (kind === 'video') {
        const controller = new AbortController()
        videoJobs.push({ id, file: f, controller })
        added.push({
          id,
          name: f.name || 'video.mp4',
          kind: 'video',
          preview: f,
          compressing: true,
          progress: 0,
        })
      } else if (kind === 'image') {
        const controller = new AbortController()
        imageJobs.push({ id, file: f, controller })
        added.push({
          id,
          name: f.name || 'image.jpg',
          kind: 'image',
          preview: f,
          compressing: true,
        })
      } else {
        added.push({
          id,
          name: f.name || (kind === 'audio' ? 'audio.mp3' : 'document.txt'),
          kind,
          preview: f,
        })
      }
    }
    onError('')
    setImages((old) => [...old, ...added].slice(0, MAX_ATTACHMENTS))
    for (const job of imageJobs) {
      compressJobsRef.current.set(job.id, job.controller)
      void prepareImageAttachment(job.file, job.controller.signal)
        .then((res) => {
          compressJobsRef.current.delete(job.id)
          setImages((old) =>
            old.map((x) =>
              x.id === job.id
                ? {
                    ...x,
                    name: res.name,
                    preview: res.file,
                    compressing: false,
                  }
                : x,
            ),
          )
        })
        .catch((err) => {
          compressJobsRef.current.delete(job.id)
          if ((err as Error)?.name === 'AbortError') return
          setImages((old) => old.filter((x) => x.id !== job.id))
          onError((err as Error)?.message || t('image_size'))
        })
    }
    for (const job of videoJobs) {
      compressJobsRef.current.set(job.id, job.controller)
      void prepareVideoAttachment(job.file, job.controller.signal, (patch) => {
        setImages((old) => old.map((x) => (x.id === job.id ? { ...x, ...patch } : x)))
      })
        .then((res) => {
          compressJobsRef.current.delete(job.id)
          setImages((old) =>
            old.map((x) =>
              x.id === job.id
                ? {
                    ...x,
                    name: res.name,
                    preview: res.file,
                    posterUrl: res.posterUrl ?? x.posterUrl,
                    compressing: false,
                    progress: 100,
                  }
                : x,
            ),
          )
        })
        .catch((err) => {
          compressJobsRef.current.delete(job.id)
          if ((err as Error)?.name === 'AbortError') return
          setImages((old) => old.filter((x) => x.id !== job.id))
          onError((err as Error)?.message || t('video_size'))
        })
    }
  }

  function syncFromDOM(checkMenu = true) {
    const el = editorRef.current
    if (!el) return
    if (el.childNodes.length === 1 && el.firstChild?.nodeName === 'BR') {
      el.innerHTML = ''
    }
    normalizeSentinels(el)
    const { body, to, explicitSingle, hasMessageText } = extractDraft(el, present)
    const isBlank = body.length === 0 && !el.querySelector('[data-mention]')
    setEmpty(isBlank)
    setHasContent(hasMessageText)
    setStickyMention(backendId, room.id, explicitSingle)
    onTargetChange?.(to)
    scheduleDraftPersist()

    if (checkMenu && !composingRef.current) {
      const trig = detectTrigger(el)
      if (trig) {
        const key = `${trig.start}:${trig.query}`
        if (dismissedKeyRef.current === key) {
          triggerRef.current = null
          setQuery(null)
        } else {
          dismissedKeyRef.current = ''
          triggerRef.current = trig
          setQuery((prev) => {
            if (prev !== trig.query) setActiveIndex(0)
            return trig.query
          })
        }
      } else {
        dismissedKeyRef.current = ''
        triggerRef.current = null
        setQuery(null)
      }
    }
  }

  function closeMenu(rememberDismissed = false) {
    if (rememberDismissed && triggerRef.current) {
      dismissedKeyRef.current = `${triggerRef.current.start}:${triggerRef.current.query}`
    }
    triggerRef.current = null
    setQuery(null)
  }

  function pickOption(choice: MentionTarget) {
    const el = editorRef.current
    const trig = triggerRef.current
    if (!el) return
    el.focus({ preventScroll: true })
    if (!trig || !el.contains(trig.node)) {
      insertMention(choice, true)
      return
    }
    const before = trig.node.data.slice(0, trig.start)
    const after = trig.node.data.slice(trig.end).replace(/^[\s\u00a0]/, '')
    const span = createMentionSpan(choice)
    const afterNode = document.createTextNode(' ' + after)
    const parent = trig.node.parentNode!
    if (before) {
      trig.node.data = before
      parent.insertBefore(span, trig.node.nextSibling)
    } else {
      parent.replaceChild(span, trig.node)
    }
    parent.insertBefore(afterNode, span.nextSibling)
    placeCaret(afterNode, 1)
    closeMenu()
    syncFromDOM(false)
  }

  function insertMention(who: MentionTarget, atCaret = false) {
    const el = editorRef.current
    if (!el || (who !== 'all' && !room.members[who]?.id)) return
    closeMenu()
    el.focus({ preventScroll: true })
    if (el.querySelector(`[data-mention="${who}"]`)) {
      placeCaretAtEnd(el)
      return
    }
    const { body } = extractDraft(el, present)
    const onlyOtherMention = new RegExp(
      `^@(?:${agents.map((a) => label[a]).join('|')}|所有人|all)$`,
      'i',
    ).test(body.trim())
    if (onlyOtherMention) {
      el.innerHTML = ''
    }
    const span = createMentionSpan(who)
    const space = document.createTextNode(' ')
    const sel = window.getSelection()
    if (atCaret && sel?.rangeCount && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const range = sel.getRangeAt(0)
      range.deleteContents()
      range.insertNode(span)
      span.after(space)
    } else {
      if (el.firstChild && !/\s$/.test(body)) el.append(document.createTextNode(' '))
      el.append(span, space)
    }
    placeCaret(space, 1)
    syncFromDOM(false)
  }

  useImperativeHandle(ref, () => ({
    insertMention,
    clear(keepSticky?: Agent | null) {
      const el = editorRef.current
      if (!el) return
      if (persistTimerRef.current) {
        clearTimeout(persistTimerRef.current)
        persistTimerRef.current = null
      }
      const sticky = keepSticky && room.members[keepSticky]?.id ? keepSticky : null
      setStickyMention(backendId, room.id, sticky)
      clearDraftSegments(backendId, room.id)
      clearDraftImages(backendId, room.id)
      imagesHydratedRef.current = true
      el.innerHTML = ''
      closeMenu()
      setExpanded(false)
      cancelAllCompression()
      setImages([])
      if (sticky) {
        const span = createMentionSpan(sticky)
        const space = document.createTextNode(' ')
        el.append(span, space)
        el.focus({ preventScroll: true })
        placeCaret(space, 1)
        setEmpty(false)
        setHasContent(false)
        onTargetChange?.(sticky)
      } else {
        setEmpty(true)
        setHasContent(false)
        onTargetChange?.(defaultTarget)
      }
    },
    restore(text: string, _to: MentionTarget, imgs?: DraftImage[]) {
      const el = editorRef.current
      if (el && !extractDraft(el, present).hasMessageText && text) {
        appendDraftSegments(el, [{ type: 'text', text }])
        placeCaretAtEnd(el)
        syncFromDOM(false)
      }
      if (imgs?.length) {
        imagesHydratedRef.current = true
        setImages((old) => (old.length ? old : imgs))
        cacheDraftImages(backendId, room.id, imgs)
      }
    },
    focus() {
      editorRef.current?.focus({ preventScroll: true })
    },
  }))

  useEffect(() => {
    if (!menuOpen) return
    const onOutside = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        closeMenu()
      }
    }
    document.addEventListener('pointerdown', onOutside)
    return () => document.removeEventListener('pointerdown', onOutside)
  }, [menuOpen])

  function submitCurrent() {
    const el = editorRef.current
    if (!el || posting || hasCompressing || present.length === 0) return
    const { body, to, explicitSingle, hasMessageText } = extractDraft(el, present)
    if (!hasMessageText && images.length === 0 && !commentAttachment) return
    onSend(body, to, images, explicitSingle)
  }

  const attachButton = (
    <button
      type="button"
      className="icon attachBtn"
      aria-label={t('add_attachment')}
      title={t('upload_attachment')}
      disabled={posting || images.length >= MAX_ATTACHMENTS}
      onClick={() => fileRef.current?.click()}
    >
      <Paperclip size={19} />
    </button>
  )

  function clearDraft() {
    const el = editorRef.current
    if (!el || posting) return
    setConfirmClear(false)
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current)
      persistTimerRef.current = null
    }
    closeMenu()
    cancelAllCompression()
    imagesHydratedRef.current = true
    setStickyMention(backendId, room.id, null)
    clearDraftSegments(backendId, room.id)
    clearDraftImages(backendId, room.id)
    el.innerHTML = ''
    setImages([])
    setEmpty(true)
    setHasContent(false)
    setExpanded(false)
    onTargetChange?.(defaultTarget)
    onClearQueued?.()
  }

  const placeholderText =
    present.length === 1
      ? t('send_to', label[present[0]])
      : mobile
        ? t('input_hint')
        : t('default_to', present.map((a) => label[a]).join(t('separator')))
  const compact = mobile && empty && !expanded && !images.length && !commentAttachment

  return (
    <div
      className={
        'composer' +
        (dragging ? ' dragging' : '') +
        (expanded ? ' expanded' : compact ? ' compact' : '')
      }
      ref={wrapRef}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && expanded && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.preventDefault()
          setExpanded(false)
        }
      }}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={(e) => {
        setDragging(false)
        const dropped = Array.from(e.dataTransfer.files)
        if (dropped.length) {
          e.preventDefault()
          void addFiles(dropped)
        }
      }}
    >
      {expanded && (
        <button
          type="button"
          className="composerBackdrop"
          aria-label={t('back_chat')}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleSize}
        />
      )}
      <input
        ref={fileRef}
        type="file"
        aria-label={t('choose_attachments')}
        accept={FILE_INPUT_ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) void addFiles(e.target.files)
          e.target.value = ''
        }}
      />
      {menuOpen && (
        <div className="mentionMenu" role="listbox" aria-label={t('choose_mention')}>
          {filtered.map((opt, idx) => {
            const active = idx === activeIndex % filtered.length
            const isFirstAgent = opt.id !== 'all' && (idx === 0 || filtered[idx - 1]?.id === 'all')
            return (
              <div key={opt.id}>
                {isFirstAgent && <div className="mentionSection">{t('members')}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={'mentionOption ' + (active ? 'active' : '')}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pickOption(opt.id)}
                >
                  {opt.id === 'all' ? (
                    <span className="atAllIcon">@</span>
                  ) : (
                    <Avatar who={opt.id} />
                  )}
                  <span className="mentionOptionText">
                    <b>{opt.title}</b>
                    <small>{opt.subtitle}</small>
                  </span>
                </button>
              </div>
            )
          })}
        </div>
      )}
      {commentAttachment}
      {images.length > 0 && (
        <div className="draftImages">
          {images.map((img) => (
            <div key={img.id} className="draftThumb">
              <button
                type="button"
                className="previewThumb"
                aria-label={t('preview_attachment', img.name)}
                title={img.name}
                onClick={() => onPreview(img)}
              >
                <Picture image={img} />
              </button>
              <button
                type="button"
                aria-label={t('remove_attachment', img.name)}
                className="removeThumb"
                onClick={() => removeDraftAttachment(img.id)}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="editorRow">
        <div
          ref={editorRef}
          role="textbox"
          aria-multiline="true"
          aria-label={t('body')}
          enterKeyHint={mobile ? 'enter' : 'send'}
          contentEditable
          suppressContentEditableWarning
          className={'richInput ' + (empty ? 'empty' : '')}
          data-placeholder={placeholderText}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
            syncFromDOM(true)
          }}
          onInput={() => syncFromDOM(true)}
          onClick={() => syncFromDOM(true)}
          onKeyUp={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') syncFromDOM(true)
          }}
          onPaste={(e) => {
            const pastedFiles = Array.from(e.clipboardData.items)
              .filter((item) => item.kind === 'file')
              .map((item) => item.getAsFile())
              .filter((f): f is File => !!f)
            if (pastedFiles.length) {
              e.preventDefault()
              void addFiles(pastedFiles)
              return
            }
            e.preventDefault()
            const plain = e.clipboardData.getData('text/plain')
            if (!plain) return
            const sel = window.getSelection()
            if (!sel || !sel.rangeCount) return
            const range = sel.getRangeAt(0)
            range.deleteContents()
            const lines = plain.replace(/\r\n?/g, '\n').split('\n')
            const frag = document.createDocumentFragment()
            let lastNode: Node | null = null
            for (let idx = 0; idx < lines.length; idx++) {
              const line = lines[idx]
              if (idx > 0) {
                const br = document.createElement('br')
                frag.append(br)
                lastNode = br
              }
              if (line) {
                const t = document.createTextNode(line)
                frag.append(t)
                lastNode = t
              }
            }
            range.insertNode(frag)
            const root = editorRef.current
            if (lastNode) {
              if (root && lastNode.nodeName === 'BR') {
                ensureTrailingSentinel(root, lastNode as HTMLBRElement)
              }
              if (lastNode.nodeType === Node.TEXT_NODE) {
                placeCaret(lastNode, (lastNode as Text).data.length)
              } else if (lastNode.parentNode) {
                const idx = Array.from(lastNode.parentNode.childNodes).indexOf(
                  lastNode as ChildNode,
                )
                placeCaret(lastNode.parentNode, idx + 1)
              }
            }
            syncFromDOM(true)
            if (root) scrollCaretIntoView(root)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || composingRef.current) return
            if (menuOpen) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIndex((i) => (i + 1) % filtered.length)
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length)
                return
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault()
                pickOption(filtered[activeIndex % filtered.length].id)
                return
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                closeMenu(true)
                return
              }
            }

            if (e.key === 'Backspace' || e.key === 'Delete') {
              const sel = window.getSelection()
              const root = editorRef.current
              if (sel && sel.rangeCount && sel.isCollapsed && root) {
                const r = sel.getRangeAt(0)
                if (e.key === 'Backspace') {
                  let targetSpan: HTMLElement | null = null
                  if (r.startContainer === root && r.startOffset > 0) {
                    const prev = root.childNodes[r.startOffset - 1]
                    if (isMentionEl(prev)) targetSpan = prev
                  } else if (r.startContainer.nodeType === Node.TEXT_NODE && r.startOffset === 0) {
                    const prev = r.startContainer.previousSibling
                    if (isMentionEl(prev)) targetSpan = prev
                  }
                  if (targetSpan) {
                    e.preventDefault()
                    targetSpan.remove()
                    syncFromDOM(true)
                    return
                  }
                } else {
                  let targetSpan: HTMLElement | null = null
                  if (r.startContainer === root && r.startOffset < root.childNodes.length) {
                    const next = root.childNodes[r.startOffset]
                    if (isMentionEl(next)) targetSpan = next
                  } else if (
                    r.startContainer.nodeType === Node.TEXT_NODE &&
                    r.startOffset === (r.startContainer as Text).data.length
                  ) {
                    const next = r.startContainer.nextSibling
                    if (isMentionEl(next)) targetSpan = next
                  }
                  if (targetSpan) {
                    e.preventDefault()
                    targetSpan.remove()
                    syncFromDOM(true)
                    return
                  }
                }
              }
            }

            if (e.key === 'Enter' && !mobile && !e.shiftKey) {
              e.preventDefault()
              submitCurrent()
              return
            }

            if (e.key === 'Enter') {
              e.preventDefault()
              const sel = window.getSelection()
              const root = editorRef.current
              if (!sel || !sel.rangeCount || !root) return
              const r = sel.getRangeAt(0)
              r.deleteContents()
              const br = document.createElement('br')
              r.insertNode(br)
              ensureTrailingSentinel(root, br)
              const parent = br.parentNode!
              const idx = Array.from(parent.childNodes).indexOf(br)
              placeCaret(parent, idx + 1)
              syncFromDOM(false)
              scrollCaretIntoView(root)
            }
          }}
        />
        {mobile && (
          <button
            type="button"
            className="icon composerSize"
            aria-label={expanded ? t('shrink_input') : t('expand_input')}
            aria-expanded={expanded}
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleSize}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </button>
        )}
      </div>
      <div className="controls">
        {mobile && (
          <button
            type="button"
            className="icon mentionBtn"
            aria-label={t('mention')}
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleMentions}
          >
            <AtSign />
          </button>
        )}
        {attachButton}
        {(!empty || images.length > 0 || hasQueuedComments) && !posting && (
          <span className="clearDraftWrap" ref={clearWrapRef}>
            <button
              type="button"
              className="icon clearDraftBtn"
              aria-label={t('clear_draft')}
              title={t('clear_draft')}
              aria-haspopup="dialog"
              aria-expanded={confirmClear}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setConfirmClear((open) => !open)}
            >
              <Eraser size={18} />
            </button>
            {confirmClear && (
              <div
                className="clearDraftPopover"
                role="alertdialog"
                aria-label={t('clear_draft_confirm')}
              >
                <span className="clearDraftPrompt">{t('clear_draft_confirm')}</span>
                <button
                  type="button"
                  className="clearDraftCancel"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setConfirmClear(false)}
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  className="clearDraftConfirmBtn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={clearDraft}
                >
                  {t('clear_draft_action')}
                </button>
              </div>
            )}
          </span>
        )}
        {!mobile && <span className="hint">{t('new_line')}</span>}
        <button
          type="button"
          aria-label={t('send_message')}
          disabled={!canSend}
          className="send"
          onMouseDown={(e) => e.preventDefault()}
          onClick={submitCurrent}
        >
          <ArrowUp size={21} strokeWidth={2.6} />
        </button>
      </div>
    </div>
  )
})
