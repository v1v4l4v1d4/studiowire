import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  LockKeyhole,
  MessageCircleQuestion,
  Pencil,
} from 'lucide-react'
import { api, ApiError, Avatar, type Backend, type Prompt, type Room } from './shared'
import { t } from './i18n'
import './questions.css'
import { loadQuestionDrafts, saveQuestionDrafts } from './workspaceState'

function title(p: Prompt) {
  if (p.kind === 'approval') return t('question_approval')
  if (p.kind === 'desktop') return t('question_desktop')
  return t(p.blocking ? 'question_title' : 'question_soft')
}

type Pick = { choice: number; text: string }

export function Questions({
  backend,
  room,
  refresh,
}: {
  backend: Backend
  room: Room
  refresh: () => void
}) {
  const [open, setOpen] = useState<Prompt>()
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string[]>([])
  const [error, setError] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Pick[]>>(
    () => loadQuestionDrafts(backend.id, room.id) as Record<string, Pick[]>,
  )
  const start = useRef(0)
  const forms = (room.prompts || []).filter((f) => !done.includes(f.id))
  const selected = forms.find((x) => x.id === open?.id)
  const form = selected || open || forms[0]
  const closed = !!open && !selected
  const page = forms.indexOf(form)
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) setOpen(undefined)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [open, busy])
  useEffect(() => {
    const ids = new Set(room.prompts?.map((p) => p.id))
    setDone((prev) => (prev.every((id) => ids.has(id)) ? prev : prev.filter((id) => ids.has(id))))
    if (open) ids.add(open.id)
    setDrafts((old) => {
      if (Object.keys(old).every((k) => ids.has(k))) return old
      const next = Object.fromEntries(Object.entries(old).filter(([k]) => ids.has(k)))
      saveQuestionDrafts(backend.id, room.id, next)
      return next
    })
  }, [room.prompts, open])
  if (!form) return null
  const questions = form.questions || []
  const picks =
    drafts[form.id] || questions.map((q) => ({ choice: q.options?.length ? 0 : -1, text: '' }))
  const answers = questions.map((q, i) =>
    picks[i].choice < 0 ? picks[i].text.trim() : q.options![picks[i].choice].label,
  )
  const count = answers.filter(Boolean).length
  const readonly = !questions.length
  const soft = !form.blocking
  const show = (p?: Prompt) => {
    setError('')
    setOpen(p)
  }
  function change(i: number, patch: Partial<Pick>) {
    const next = picks.slice()
    next[i] = { ...next[i], ...patch }
    const updated = { ...drafts, [form.id]: next }
    setDrafts(updated)
    saveQuestionDrafts(backend.id, room.id, updated)
  }
  function clearPromptDraft(id: string) {
    setDrafts((old) => {
      if (!(id in old)) return old
      const next = { ...old }
      delete next[id]
      saveQuestionDrafts(backend.id, room.id, next)
      return next
    })
  }
  async function submit(dismiss = false) {
    if (closed || busy || readonly) return
    setBusy(true)
    setError('')
    try {
      await api(backend, 'rooms/' + encodeURIComponent(room.id) + '/answers', {
        id: form.id,
        ...(dismiss ? { dismiss: true } : { answers }),
      })
      setDone((prev) => [...prev, form.id])
      clearPromptDraft(form.id)
      show(forms.find((f) => f.id !== form.id))
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setDone((prev) => [...prev, form.id])
        clearPromptDraft(form.id)
      }
      setError((e as Error).message)
    } finally {
      setBusy(false)
      refresh()
    }
  }
  if (!open)
    return (
      <button className={'questionBar' + (soft ? ' soft' : '')} onClick={() => show(form)}>
        <span className="askSymbol">{readonly ? <LockKeyhole /> : <MessageCircleQuestion />}</span>
        <b>{title(form)}</b>
        {forms.length > 1 ? (
          <small>· {t('question_many', forms.length)}</small>
        ) : (
          questions.length > 1 && <small>· {t('question_count', questions.length)}</small>
        )}
        <span>
          {t(readonly ? 'question_details' : 'question_action')}
          <ChevronUp size={16} />
        </span>
      </button>
    )
  return (
    <>
      <button
        className="questionScrim"
        aria-label={t('collapse')}
        disabled={busy}
        onClick={() => show()}
      />
      <section className={'questionSheet' + (soft ? ' soft' : '')} aria-label={title(form)}>
        <div
          className="askHead"
          onPointerDown={(e) => {
            if ((e.target as Element).closest('button')) return
            start.current = e.clientY
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerUp={(e) => {
            if (
              e.currentTarget.hasPointerCapture(e.pointerId) &&
              !busy &&
              e.clientY - start.current > 52
            )
              show()
          }}
        >
          <span className="askAgent">
            <Avatar who="codex" />
          </span>
          <div>
            <b>{title(form)}</b>
            <small>
              {closed
                ? t('question_closed')
                : readonly
                  ? t('question_private')
                  : t(soft ? 'question_optional' : 'question_resume')}
            </small>
          </div>
          {forms.length > 1 && !closed && (
            <span className="askPages">
              <button
                disabled={busy}
                aria-label={t('question_prev')}
                onClick={() => show(forms[(page + forms.length - 1) % forms.length])}
              >
                <ChevronLeft size={17} />
              </button>
              {page + 1}/{forms.length}
              <button
                disabled={busy}
                aria-label={t('question_next')}
                onClick={() => show(forms[(page + 1) % forms.length])}
              >
                <ChevronRight size={17} />
              </button>
            </span>
          )}
          <button
            className="icon"
            aria-label={t('collapse')}
            disabled={busy}
            onClick={() => show()}
          >
            <ChevronDown />
          </button>
        </div>
        <div className="askFields" key={form.id}>
          {readonly && <p>{t('question_protected', room.members.codex?.title || room.name)}</p>}
          {questions.map((q, i) => (
            <div className="askGroup" key={i}>
              <div className="askTitle">
                <span>{i + 1}</span>
                <b>{q.title}</b>
                {q.custom && !!q.options?.length && (
                  <button
                    disabled={closed || busy}
                    onClick={() => change(i, { choice: picks[i].choice === -1 ? 0 : -1 })}
                  >
                    <Pencil size={14} />
                    {t(picks[i].choice < 0 ? 'question_choices' : 'question_custom')}
                  </button>
                )}
              </div>
              {picks[i].choice < 0 ? (
                <textarea
                  aria-label={q.title}
                  rows={2}
                  maxLength={3000}
                  placeholder={t('question_text')}
                  disabled={closed || busy}
                  value={picks[i].text}
                  onChange={(e) => change(i, { text: e.target.value })}
                />
              ) : (
                <div className="askOptions">
                  {q.options?.map((o, j) => (
                    <button
                      key={j}
                      className="askOption"
                      disabled={closed || busy}
                      aria-pressed={picks[i].choice === j}
                      onClick={() => change(i, { choice: j })}
                    >
                      <span>
                        <Check size={13} />
                      </span>
                      <div>
                        <b>{o.label}</b>
                        {o.description && <small>{o.description}</small>}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="askFoot">
          {readonly || closed ? (
            <button className="primary" onClick={() => show()}>
              {t('dismiss')}
            </button>
          ) : (
            <>
              <small>
                <i style={{ width: (28 * count) / questions.length }} />
                {t('question_progress', count, questions.length)}
              </small>
              <button
                className="bare"
                disabled={busy}
                onClick={() => (form.kind === 'async' ? void submit(true) : show())}
              >
                {t(form.kind === 'async' ? 'question_ignore' : 'question_later')}
              </button>
              <button
                className="primary"
                disabled={busy || count !== questions.length}
                onClick={() => void submit()}
              >
                {busy ? t('saving') : t('question_submit')}
                <ArrowRight size={17} />
              </button>
            </>
          )}
        </div>
      </section>
    </>
  )
}
