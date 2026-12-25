import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { messageOf, supabase } from './api.ts'
import { dateLabel } from './schedule.ts'
import type { Member, Parent } from './schedule.ts'

const PAGE_SIZE = 100

type DayComment = {
  id: number
  author: Parent
  body: string
  created_at: string
  read_at: string | null
  edited_at: string | null
  reply_to: number | null
}

export function commentDayFromLocation() {
  const day = new URLSearchParams(window.location.search).get('comments')
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000')) return undefined
  const date = new Date(day + 'T00:00:00Z')
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day ? day : undefined
}

export async function fetchCommentCounts(family: string, week: string) {
  const { data, error } = await supabase!.rpc('calendar_comment_counts', { p_family: family, p_week: week })
  if (error) throw error
  return new Map<string, number>((data ?? []).map((row: { day: string; count: number }) => [row.day, Number(row.count)]))
}

async function fetchComments(family: string, day: string): Promise<DayComment[]> {
  const results: DayComment[] = []
  let cursor = 0
  for (;;) {
    const { data, error } = await supabase!.from('calendar_comments').select('id,author,body,created_at,read_at,edited_at,reply_to')
      .eq('family_id', family).eq('day', day).gt('id', cursor).order('id').limit(PAGE_SIZE)
    if (error) throw error
    const comments: DayComment[] = data ?? []
    results.push(...comments)
    if (comments.length < PAGE_SIZE) return results
    cursor = comments[comments.length - 1].id
  }
}

const commentTime = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
})

function ReplyQuote({ comment, author }: { comment: DayComment; author: string | undefined }) {
  return <><strong>{author}</strong><span className="quote-excerpt">{comment.body}</span></>
}

export function DayComments({ family, day, members, parent, onBack, onDraftChange }: {
  family: string
  day: string
  members: Member[]
  parent: Parent
  onBack: () => void
  onDraftChange: (hasDraft: boolean) => void
}) {
  const [comments, setComments] = useState<DayComment[]>()
  const [draft, setDraft] = useState('')
  const [replyTo, setReplyTo] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [editor, setEditor] = useState<{ id: number; editedAt: string | null; body: string }>()
  const [working, setWorking] = useState<number>()
  const [actionError, setActionError] = useState<{ id: number; message: string }>()
  const heading = useRef<HTMLHeadingElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const pending = useRef<{ body: string; replyTo: number | undefined; id: string }>(undefined)
  const refreshRequest = useRef(0)
  const byId = new Map(comments?.map(comment => [comment.id, comment]))
  const replyTarget = replyTo === undefined ? undefined : byId.get(replyTo)
  const replyUnavailable = replyTo !== undefined && !replyTarget
  const authorName = (comment: DayComment) => members.find(member => member.parent === comment.author)?.label
  const editedComment = editor && byId.get(editor.id)
  const hasDraft = Boolean(draft.trim() || (editor && editedComment && editor.body.trim() !== editedComment.body))

  useEffect(() => {
    onDraftChange(hasDraft)
    return () => onDraftChange(false)
  }, [hasDraft, onDraftChange])

  useEffect(() => {
    heading.current?.focus()
  }, [])

  useEffect(() => {
    if (replyTo === undefined) return
    composer.current?.focus({ preventScroll: true })
    composer.current?.scrollIntoView({ block: 'center' })
  }, [replyTo])

  const refresh = useCallback(async () => {
    const request = ++refreshRequest.current
    try {
      const data = await fetchComments(family, day)
      if (request === refreshRequest.current) {
        setComments(data)
        setLoadError('')
      }
    } catch (reason) {
      if (request === refreshRequest.current) setLoadError(messageOf(reason))
    }
  }, [family, day])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(refresh, 15_000)
    window.addEventListener('focus', refresh)
    return () => {
      ++refreshRequest.current
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = draft.trim()
    if (!body || busy || replyUnavailable) return
    if (pending.current?.body !== body || pending.current.replyTo !== replyTo) {
      pending.current = { body, replyTo, id: crypto.randomUUID() }
    }
    setBusy(true)
    setError('')
    try {
      const { error } = await supabase!.rpc('add_calendar_comment', {
        p_family: family, p_day: day, p_body: body, p_request: pending.current.id, p_reply_to: replyTo ?? null,
      })
      if (error) throw error
      pending.current = undefined
      setDraft('')
      setReplyTo(undefined)
      await refresh()
    } catch (reason) {
      setError(messageOf(reason))
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  function replyToComment(comment: DayComment) {
    if (replyTo === comment.id) {
      composer.current?.focus()
      return
    }
    setReplyTo(comment.id)
    setError('')
  }

  async function changeComment(comment: DayComment, action: 'delete' | 'read' | { body: string; editedAt: string | null }) {
    if (working !== undefined) return
    if (action === 'delete' && !window.confirm('Видалити цей коментар?')) return
    setWorking(comment.id)
    setActionError(undefined)
    try {
      const params = { p_family: family, p_comment: comment.id, p_edited_at: comment.edited_at }
      const { error } = typeof action === 'object'
        ? await supabase!.rpc('edit_calendar_comment', { ...params, p_body: action.body.trim(), p_edited_at: action.editedAt })
        : await supabase!.rpc(action === 'delete' ? 'delete_calendar_comment' : 'confirm_calendar_comment_read', params)
      if (error) throw error
      if (typeof action === 'object') setEditor(undefined)
      if (action === 'delete') setComments(previous => previous?.filter(item => item.id !== comment.id))
      await refresh()
    } catch (reason) {
      setActionError({ id: comment.id, message: messageOf(reason) })
      await refresh()
    } finally {
      setWorking(undefined)
    }
  }

  return <section className="day-comments" aria-labelledby="comments-heading">
    <button type="button" className="quiet" onClick={onBack}>← До календаря</button>
    <div className="comments-heading">
      <p className="overline">{dateLabel(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
      <h1 id="comments-heading" ref={heading} tabIndex={-1}>Коментарі</h1>
    </div>
    <form className="card comments-form" onSubmit={submit}>
      {replyTo !== undefined && <div className="reply-target">
        <div className="reply-quote">{replyTarget
          ? <ReplyQuote comment={replyTarget} author={authorName(replyTarget)} />
          : 'Коментар видалено'}</div>
        <button className="quiet" type="button" disabled={busy} onClick={() => {
          setReplyTo(undefined)
          setError('')
          composer.current?.focus({ preventScroll: true })
        }}>Скасувати відповідь</button>
      </div>}
      <label>{replyTo === undefined ? 'Новий коментар' : 'Відповідь'}
        <textarea ref={composer} value={draft} onChange={event => setDraft(event.target.value)}
          rows={3} maxLength={2000} required disabled={busy} />
      </label>
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" disabled={busy || !draft.trim() || replyUnavailable}>
        {busy ? 'Додаємо…' : replyTo === undefined ? 'Додати коментар' : 'Надіслати відповідь'}
      </button>
    </form>
    {loadError && <p role="alert" className="error">{loadError}</p>}
    {!comments && !loadError && <p role="status">Завантажуємо коментарі…</p>}
    {comments?.length === 0 && !loadError && <p>На цей день ще немає коментарів.</p>}
    {!!comments?.length && <ul className="comment-list" aria-label="Коментарі за день">
      {comments.map(comment => {
        const original = comment.reply_to === null ? undefined : byId.get(comment.reply_to)
        return <li className="card comment-entry" key={comment.id} id={'comment-' + comment.id} tabIndex={-1}>
          <div>
            <strong className={'comment-author parent-' + comment.author}>
              {authorName(comment)}
            </strong>
            <time dateTime={comment.created_at}>{commentTime.format(new Date(comment.created_at))}</time>
            {comment.edited_at && <time dateTime={comment.edited_at}
              title={commentTime.format(new Date(comment.edited_at))}>Змінено</time>}
          </div>
          {original ? <button className="reply-quote quote-link" type="button"
            onClick={() => document.getElementById('comment-' + original.id)?.focus()}>
            <ReplyQuote comment={original} author={authorName(original)} />
          </button> : comment.reply_to !== null && <aside className="reply-quote">Коментар видалено</aside>}
          {editor?.id === comment.id ? <form className="comment-editor" onSubmit={event => {
            event.preventDefault()
            void changeComment(comment, editor)
          }}>
            <label>Текст коментаря
              <textarea autoFocus rows={3} maxLength={2000} required value={editor.body}
                disabled={working === comment.id} onChange={event => setEditor({ ...editor, body: event.target.value })} />
            </label>
            <div className="comment-actions">
              <button className="primary" disabled={working !== undefined || !editor.body.trim() ||
                (editor.body.trim() === comment.body && editor.editedAt === comment.edited_at)}>Зберегти</button>
              <button className="quiet" type="button" disabled={working === comment.id} onClick={() => {
                setEditor(undefined)
                setActionError(undefined)
              }}>Скасувати</button>
            </div>
          </form> : <p>{comment.body}</p>}
          <footer className="comment-receipt">
            {comment.read_at ? <span className="comment-read">
              ✓ Прочитано · <time dateTime={comment.read_at}>{commentTime.format(new Date(comment.read_at))}</time>
            </span> : comment.author === parent ? <span>Очікує підтвердження</span> :
              <button type="button" className="quiet" disabled={working !== undefined} onClick={() => changeComment(comment, 'read')}>
                {working === comment.id ? 'Зберігаємо…' : 'Позначити прочитаним'}
              </button>}
            {editor?.id !== comment.id && <div className="comment-actions">
              <button type="button" className="quiet" disabled={busy} onClick={() => replyToComment(comment)}>Відповісти</button>
              {comment.author === parent && <>
                <button type="button" className="quiet" disabled={working !== undefined || Boolean(editor)} onClick={() => {
                  setActionError(undefined)
                  setEditor({ id: comment.id, body: comment.body, editedAt: comment.edited_at })
                }}>Редагувати</button>
                <button type="button" className="quiet comment-delete" disabled={working !== undefined}
                  onClick={() => changeComment(comment, 'delete')}>Видалити</button>
              </>}
            </div>}
            {actionError?.id === comment.id && <p className="error" role="alert">{actionError.message}</p>}
          </footer>
        </li>
      })}
    </ul>}
  </section>
}
