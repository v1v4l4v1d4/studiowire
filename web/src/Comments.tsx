import { t, commentsLabel, locale } from './i18n'
import { useState, useEffect, useMemo, useRef } from 'react'
import { FileText, MessageSquareText, Plus, Trash2, X } from 'lucide-react'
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

export function NoteList({
  title,
  notes,
  close,
  detach,
  remove,
  attach,
  pending = [],
}: {
  title: string
  notes: Note[]
  close: () => void
  detach?: (c: Note) => void
  remove?: (c: Note) => Promise<void>
  attach?: (c: Note) => void
  pending?: Note[]
}) {
  const [confirm, setConfirm] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  async function erase(c: Note) {
    setBusy(true)
    try {
      await remove!(c)
      setConfirm(0)
      if (notes.length === 1) close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const shown = notes.filter((c) =>
    (c.quote + ' ' + c.text).toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <Modal title={title} close={close} className="noteList">
      {(notes.length > 3 || query) && (
        <input
          placeholder={t('search_comments')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {!shown.length && <p>{t('no_comments')}</p>}
      {shown.map((c) => (
        <section key={c.id}>
          <div className="noteMeta">
            {c.target_path ? (
              <>
                <span className="noteFile" title={c.target_path}>
                  <FileText size={12} aria-hidden="true" />
                  {c.target_path.split(/[\\/]/).pop() || c.target_path}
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
          <blockquote>{c.quote}</blockquote>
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
        </section>
      ))}
    </Modal>
  )
}

type PickRange = {
  start: number
  end: number
  quote: string
  visible: string
  left: number
  top: number
  bottom: number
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
  const box = r.getBoundingClientRect()
  return {
    start,
    end,
    quote: body.slice(start, end),
    visible: s.toString(),
    left: box.left,
    top: box.top,
    bottom: box.bottom,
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
}) {
  const root = useRef<HTMLDivElement>(null)
  const [raw, setRaw] = useState(false)
  const [selected, setSelected] = useState<PickRange>()
  const [writing, setWriting] = useState<PickRange>()
  const [view, setView] = useState<number[]>()
  // Open the child dialog only after the reader has entered the top layer.
  useEffect(() => setView(initial), [initial])
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const messageNotes = useMemo(
    () => (m.comments ?? []).filter((note) => !note.target_path),
    [m.comments],
  )
  const marks = useMemo(
    () => (writing ? [...messageNotes, { ...writing, id: 0 }] : messageNotes),
    [messageNotes, writing],
  )
  useEffect(() => {
    if (writing || view) return
    function changed() {
      if (root.current) setSelected(selection(root.current, m.body))
    }
    document.addEventListener('selectionchange', changed)
    return () => document.removeEventListener('selectionchange', changed)
  }, [writing, view, m.body])
  function cancel() {
    setWriting(undefined)
    setSelected(undefined)
    setValue('')
    setError('')
  }
  async function save() {
    if (!writing || !value.trim() || busy) return
    setBusy(true)
    try {
      const { start, end, quote, key } = writing
      const note = await api<Note>(backend, endpoint + '/comments', {
        message_id: m.id,
        start,
        end,
        quote,
        text: value.trim(),
        key,
      })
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
    await api(backend, endpoint + '/comments/delete', { id: note.id })
    update((m.comments ?? []).filter((n) => n.id !== note.id))
    detach(note)
  }
  const anchor = writing ?? selected
  const width = Math.min(window.innerWidth - 24, writing ? 362 : readonly ? 60 : 148)
  const height = writing ? 234 : 48
  const top = anchor
    ? Math.max(
        10,
        Math.min(
          window.innerHeight - height - 10,
          anchor.top > height + 12 ? anchor.top - height - 8 : anchor.bottom + 8,
        ),
      )
    : 0
  const notes = messageNotes.filter((n) => !view?.length || view.includes(n.id))
  return (
    <Modal
      title={label[m.from] + ' · ' + t('message_number', m.id)}
      close={() => {
        if (busy) return
        if (writing) cancel()
        else close()
      }}
      wide
      className="messageReader"
    >
      <div className="readerActions">
        {m.body && (
          <>
            <CopyText text={m.body} />
            <button
              onClick={() => {
                setRaw(!raw)
                setSelected(undefined)
              }}
              disabled={!!writing}
            >
              {raw ? t('preview') : t('source')}
            </button>
          </>
        )}
        {messageNotes.length ? <NoteChip notes={messageNotes} open={() => setView([])} /> : null}
        <time>{new Date(m.time).toLocaleString(locale)}</time>
      </div>
      <div className="readerScroll" onScroll={() => setSelected(undefined)}>
        {children}
        <div
          className="markdown"
          ref={root}
          onClick={(e) => {
            const ids = notesAt(e.target)
            if (ids && !writing && window.getSelection()?.isCollapsed) {
              e.preventDefault()
              setView(ids)
            }
          }}
        >
          <MessageBody
            text={m.body}
            marks={marks}
            raw={raw}
            artifactBackend={backend}
            artifactRoomId={artifactRoomId}
            artifactSender={m.from}
            onOpenArtifact={onOpenArtifact}
          />
        </div>
      </div>
      {!readonly && m.body && <div className="noteHint">{t('note_hint')}</div>}
      {anchor && (
        <div
          className={'notePopover' + (writing ? ' writing' : '')}
          style={{
            width,
            top,
            left: Math.min(window.innerWidth - width - 12, Math.max(12, anchor.left)),
          }}
          onMouseDown={(e) => {
            if (!writing) e.preventDefault()
          }}
        >
          {writing ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void save()
              }}
            >
              <blockquote>{writing.visible}</blockquote>
              <textarea
                autoFocus
                value={value}
                disabled={busy}
                onChange={(e) => setValue(e.target.value)}
                maxLength={4000}
                placeholder={t('write_comment')}
                aria-label={t('write_comment')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save()
                }}
              />
              {error && <p role="alert">{error}</p>}
              <div className="noteActions">
                <button type="button" disabled={busy} onClick={cancel}>
                  {t('cancel')}
                </button>
                <button className="primary" disabled={busy || !value.trim()}>
                  {t('save_comment')}
                </button>
              </div>
            </form>
          ) : (
            <>
              <CopyText text={anchor.visible} />
              {!readonly && (
                <button
                  onClick={() => {
                    setWriting(anchor)
                    window.getSelection()?.removeAllRanges()
                  }}
                >
                  <MessageSquareText size={15} />
                  {t('comment')}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {view && (
        <NoteList
          title={t('message_comments')}
          notes={notes}
          close={() => setView(undefined)}
          remove={readonly ? undefined : remove}
          attach={readonly ? undefined : queue}
          pending={queued}
        />
      )}
    </Modal>
  )
}
