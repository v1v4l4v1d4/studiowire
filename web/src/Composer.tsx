import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { ArrowUp, ImagePlus, X } from 'lucide-react'
import { Avatar, label, nonce, type Agent, type Room } from './shared'

export type MentionTarget = 'all' | Agent

export type DraftImage = {
  id: string
  name: string
  dataUrl: string
}

export type ComposerHandle = {
  insertMention: (who: Agent) => void
  clear: () => void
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

const ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_IMAGES = 4
const MAX_IMAGE_BYTES = 10 * 1024 * 1024

function readAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = () => reject(new Error('读取图片失败'))
    r.readAsDataURL(file)
  })
}

function isMentionEl(n: Node | null): n is HTMLElement {
  return !!n && n.nodeType === Node.ELEMENT_NODE && !!(n as HTMLElement).dataset.mention
}

function createMentionSpan(target: MentionTarget) {
  const span = document.createElement('span')
  span.className = 'mentionToken'
  span.contentEditable = 'false'
  span.dataset.mention = target
  span.textContent = '@' + (target === 'all' ? '所有人' : label[target])
  return span
}

export function extractDraft(root: HTMLElement): { body: string; to: MentionTarget } {
  const mentioned = new Set<MentionTarget>()
  let out = ''
  const walk = (node: Node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += (child.nodeValue || '').replace(/\u00a0/g, ' ')
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement
        if (el.dataset.sentinel) continue
        if (el.dataset.mention) {
          const m = el.dataset.mention as MentionTarget
          mentioned.add(m)
          out += el.textContent || ''
        } else if (el.tagName === 'BR') {
          out += '\n'
        } else {
          const block = el.tagName === 'DIV' || el.tagName === 'P'
          if (block && out && !out.endsWith('\n')) out += '\n'
          walk(el)
        }
      }
    }
  }
  walk(root)

  const plainRegex =
    /(^|[^a-zA-Z0-9._+/-])[@＠](codex|antigravity|所有人|all)(?=$|[^a-zA-Z0-9_-])/gi
  let m: RegExpExecArray | null
  while ((m = plainRegex.exec(out)) !== null) {
    const raw = m[2].toLowerCase()
    if (raw === 'codex') mentioned.add('codex')
    else if (raw === 'antigravity') mentioned.add('antigravity')
    else mentioned.add('all')
  }

  let to: MentionTarget = 'all'
  if (!mentioned.has('all')) {
    const hasC = mentioned.has('codex')
    const hasA = mentioned.has('antigravity')
    if (hasC && !hasA) to = 'codex'
    else if (hasA && !hasC) to = 'antigravity'
  }
  return { body: out.slice(0, 12000), to }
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
    room: Room
    mobile: boolean
    sidecar: boolean
    posting: boolean
    onError: (msg: string) => void
    onTargetChange: (to: MentionTarget) => void
    onLayoutChange: () => void
    onSend: (body: string, to: MentionTarget, images: DraftImage[]) => void
  }
>(function Composer(
  { room, mobile, sidecar, posting, onError, onTargetChange, onLayoutChange, onSend },
  ref,
) {
  const editorRef = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<Trigger | null>(null)
  const dismissedKeyRef = useRef<string>('')
  const composingRef = useRef(false)
  const pointerHandledRef = useRef(false)

  const [empty, setEmpty] = useState(true)
  const [hasContent, setHasContent] = useState(false)
  const [images, setImages] = useState<DraftImage[]>([])
  const [dragging, setDragging] = useState(false)
  const [query, setQuery] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)

  const canSend = !posting && (hasContent || images.length > 0)

  const allOptions: Option[] = [
    {
      id: 'all',
      title: '所有人',
      subtitle: '通知工作室所有成员',
      keywords: 'all 所有人 全部',
    },
    {
      id: 'codex',
      title: 'Codex',
      subtitle: room.codex.project,
      keywords: 'codex ' + room.codex.project.toLowerCase(),
    },
    {
      id: 'antigravity',
      title: 'Antigravity',
      subtitle: sidecar ? room.antigravity.project : room.antigravity.project + ' · Sidecar 离线',
      keywords: 'antigravity agy ' + room.antigravity.project.toLowerCase(),
    },
  ]

  const filtered =
    query === null
      ? []
      : allOptions.filter((opt) => {
          const q = query.trim().toLowerCase()
          return !q || opt.keywords.includes(q) || opt.title.toLowerCase().includes(q)
        })

  const menuOpen = query !== null && filtered.length > 0

  async function addFiles(list: FileList | File[]) {
    const files = Array.from(list)
    if (!files.length) return
    if (images.length + files.length > MAX_IMAGES) {
      onError(`单条消息最多附加 ${MAX_IMAGES} 张图片`)
      return
    }
    const added: DraftImage[] = []
    for (const f of files) {
      if (!ALLOWED_TYPES.has(f.type)) {
        onError('仅支持 PNG、JPG、WEBP 或 GIF 图片')
        return
      }
      if (f.size > MAX_IMAGE_BYTES) {
        onError('单张图片大小不能超过 10MB')
        return
      }
      try {
        const dataUrl = await readAsDataURL(f)
        added.push({ id: nonce(), name: f.name || 'image.png', dataUrl })
      } catch {
        onError('读取图片失败，请重试')
        return
      }
    }
    onError('')
    setImages((old) => [...old, ...added].slice(0, MAX_IMAGES))
    setTimeout(onLayoutChange, 0)
  }

  function syncFromDOM(checkMenu = true) {
    const el = editorRef.current
    if (!el) return
    if (
      el.childNodes.length === 1 &&
      el.firstChild?.nodeName === 'BR' &&
      !(el.firstChild as HTMLElement).dataset?.sentinel
    ) {
      el.innerHTML = ''
    }
    const { body, to } = extractDraft(el)
    const isBlank = body.length === 0 && !el.querySelector('[data-mention]')
    setEmpty(isBlank)
    setHasContent(body.trim().length > 0)
    onTargetChange(to)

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
    onLayoutChange()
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
    if (trig && el.contains(trig.node)) {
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
    } else {
      const span = createMentionSpan(choice)
      const space = document.createTextNode(' ')
      el.append(span, space)
      placeCaret(space, 1)
    }
    closeMenu()
    syncFromDOM(false)
  }

  useImperativeHandle(ref, () => ({
    insertMention(who: Agent) {
      const el = editorRef.current
      if (!el) return
      el.focus({ preventScroll: true })
      if (el.querySelector(`[data-mention="${who}"]`)) {
        placeCaretAtEnd(el)
        return
      }
      const { body } = extractDraft(el)
      const onlyOtherMention =
        body.trim() === '@Codex' || body.trim() === '@Antigravity' || body.trim() === '@所有人'
      if (onlyOtherMention) {
        el.innerHTML = ''
      }
      const span = createMentionSpan(who)
      const space = document.createTextNode(' ')
      if (el.firstChild) {
        const lead = extractDraft(el).body
        if (lead && !/\s$/.test(lead)) el.append(document.createTextNode(' '))
      }
      el.append(span, space)
      placeCaret(space, 1)
      closeMenu()
      syncFromDOM(false)
    },
    clear() {
      const el = editorRef.current
      if (!el) return
      el.innerHTML = ''
      closeMenu()
      setImages([])
      setEmpty(true)
      setHasContent(false)
      onTargetChange('all')
      onLayoutChange()
    },
    restore(text: string, _to: MentionTarget, imgs?: DraftImage[]) {
      const el = editorRef.current
      if (el && !extractDraft(el).body.trim() && text) {
        el.textContent = text
        placeCaretAtEnd(el)
        syncFromDOM(false)
      }
      if (imgs?.length) setImages((old) => (old.length ? old : imgs))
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
    if (!el || posting) return
    const { body, to } = extractDraft(el)
    if (!body.trim() && images.length === 0) return
    onSend(body, to, images)
  }

  const attachButton = (
    <button
      type="button"
      className="icon attachBtn"
      aria-label="添加图片"
      title="上传或粘贴图片"
      disabled={posting || images.length >= MAX_IMAGES}
      onClick={() => fileRef.current?.click()}
    >
      <ImagePlus size={19} />
    </button>
  )

  return (
    <div
      className={'composer ' + (dragging ? 'dragging' : '')}
      ref={wrapRef}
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
        const imgFiles = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'))
        if (imgFiles.length) {
          e.preventDefault()
          void addFiles(imgFiles)
        }
      }}
    >
      <input
        ref={fileRef}
        type="file"
        aria-label="选择图片文件"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) void addFiles(e.target.files)
          e.target.value = ''
        }}
      />
      {menuOpen && (
        <div className="mentionMenu" role="listbox" aria-label="选择提及对象">
          {filtered.map((opt, idx) => {
            const active = idx === activeIndex % filtered.length
            const isFirstAgent = opt.id !== 'all' && (idx === 0 || filtered[idx - 1]?.id === 'all')
            return (
              <div key={opt.id}>
                {isFirstAgent && <div className="mentionSection">工作室成员</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={'mentionOption ' + (active ? 'active' : '')}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onPointerDown={(e) => {
                    e.preventDefault()
                    pointerHandledRef.current = true
                    pickOption(opt.id)
                  }}
                  onClick={() => {
                    if (pointerHandledRef.current) {
                      pointerHandledRef.current = false
                      return
                    }
                    pickOption(opt.id)
                  }}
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
      {images.length > 0 && (
        <div className="draftImages">
          {images.map((img) => (
            <div key={img.id} className="draftThumb">
              <img src={img.dataUrl} alt={img.name} />
              <button
                type="button"
                aria-label={'移除图片 ' + img.name}
                className="removeThumb"
                onClick={() => {
                  setImages((old) => old.filter((x) => x.id !== img.id))
                  setTimeout(onLayoutChange, 0)
                }}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="editorRow">
        {mobile && attachButton}
        <div
          ref={editorRef}
          role="textbox"
          aria-multiline="true"
          aria-label="消息正文"
          contentEditable
          suppressContentEditableWarning
          className={'richInput ' + (empty ? 'empty' : '')}
          data-placeholder={
            mobile ? '输入消息，@ 指定成员…' : '默认发给所有人，输入 @ 指定 Codex 或 Antigravity…'
          }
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
            const pastedImages = Array.from(e.clipboardData.items)
              .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
              .map((item) => item.getAsFile())
              .filter((f): f is File => !!f)
            if (pastedImages.length) {
              e.preventDefault()
              void addFiles(pastedImages)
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
            if (lastNode) {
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

            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              submitCurrent()
              return
            }

            if (e.key === 'Enter' && e.shiftKey) {
              e.preventDefault()
              const sel = window.getSelection()
              const root = editorRef.current
              if (!sel || !sel.rangeCount || !root) return
              const r = sel.getRangeAt(0)
              r.deleteContents()
              const br = document.createElement('br')
              r.insertNode(br)
              const parent = br.parentNode!
              const next = br.nextSibling
              const needSentinel =
                !next || (next.nodeType === Node.TEXT_NODE && !(next as Text).data)
              if (needSentinel && !root.querySelector('[data-sentinel="1"]')) {
                const sentinel = document.createElement('br')
                sentinel.dataset.sentinel = '1'
                parent.insertBefore(sentinel, br.nextSibling)
              }
              const idx = Array.from(parent.childNodes).indexOf(br)
              placeCaret(parent, idx + 1)
              syncFromDOM(false)
            }
          }}
        />
        {mobile && (
          <button
            type="button"
            aria-label="发送消息"
            disabled={!canSend}
            className="send"
            onClick={submitCurrent}
          >
            <ArrowUp size={21} strokeWidth={2.6} />
          </button>
        )}
      </div>
      {!mobile && (
        <div className="controls">
          {attachButton}
          <span className="hint">@ 指定成员 · 支持粘贴图片 · Enter 发送 · Shift + Enter 换行</span>
          <button
            type="button"
            aria-label="发送消息"
            disabled={!canSend}
            className="send"
            onClick={submitCurrent}
          >
            <ArrowUp size={21} strokeWidth={2.6} />
          </button>
        </div>
      )}
    </div>
  )
})
