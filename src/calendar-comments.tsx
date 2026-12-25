import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { supabase } from './api.ts'
import type { Photos } from './api.ts'
import { Face } from './avatar.tsx'
import { Icon } from './icons.tsx'
import { actionError } from './notification-state.ts'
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

export type CommentDraft = {
  text: string
  replyTo?: number
  request?: { body: string; replyTo: number | undefined; id: string }
  edit?: { id: number; editedAt: string | null; original: string; body: string }
}

export const emptyDraft: CommentDraft = { text: '' }

export const hasUnsavedText = (draft: CommentDraft) =>
  Boolean(draft.text.trim() || (draft.edit && draft.edit.body.trim() !== draft.edit.original))

export function commentDayFromLocation() {
  const day = new URLSearchParams(window.location.search).get('comments')
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000')) return undefined
  const date = new Date(day + 'T00:00:00Z')
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day ? day : undefined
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

export function DayComments({ family, day, members, photos, parent, draft, onDraft, reveal, onChanged }: {
  family: string
  day: string
  members: Member[]
  photos: Photos
  parent: Parent
  draft: CommentDraft
  onDraft: (day: string, update: (draft: CommentDraft) => CommentDraft) => void
  reveal: boolean
  onChanged: () => void
}) {
  const [comments, setComments] = useState<DayComment[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [working, setWorking] = useState<number>()
  const [failure, setFailure] = useState<{ id: number; message: string }>()
  const [menu, setMenu] = useState<number>()
  const [deleting, setDeleting] = useState<number>()
  const section = useRef<HTMLElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const focusNext = useRef<string>(undefined)
  const refreshRequest = useRef(0)
  const byId = new Map(comments?.map(comment => [comment.id, comment]))
  const { replyTo, edit } = draft
  const replyTarget = replyTo === undefined ? undefined : byId.get(replyTo)
  const replyUnavailable = replyTo !== undefined && !replyTarget
  const authorName = (comment: DayComment) => members.find(member => member.parent === comment.author)?.label ?? ''
  const change = (values: Partial<CommentDraft>) => onDraft(day, current => ({ ...current, ...values }))
  const loaded = comments !== undefined

  useEffect(() => {
    const node = section.current
    const body = node?.closest('.sheet-body')
    if (reveal && node && body) body.scrollTop += node.getBoundingClientRect().top - body.getBoundingClientRect().top
  }, [reveal, loaded])

  useEffect(() => {
    const node = focusNext.current && document.getElementById(focusNext.current)
    if (!node || node.matches(':disabled')) return
    focusNext.current = undefined
    node.focus()
    if (node instanceof HTMLTextAreaElement) node.setSelectionRange(node.value.length, node.value.length)
  })

  const refresh = useCallback(async () => {
    const request = ++refreshRequest.current
    try {
      const data = await fetchComments(family, day)
      if (request === refreshRequest.current) {
        setComments(data)
        setLoadError('')
      }
    } catch (reason) {
      if (request === refreshRequest.current) {
        setLoadError(actionError(reason, 'Не вдалося завантажити коментарі. Перевір інтернет.'))
      }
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

  useEffect(() => {
    if (comments && edit && !comments.some(comment => comment.id === edit.id)) change({ edit: undefined })
  }, [comments])

  async function reload() {
    await refresh()
    onChanged()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = draft.text.trim()
    if (!body || busy || replyUnavailable) return
    const request = draft.request?.body === body && draft.request.replyTo === replyTo
      ? draft.request : { body, replyTo, id: crypto.randomUUID() }
    change({ request })
    setBusy(true)
    setError('')
    try {
      const { error } = await supabase!.rpc('add_calendar_comment', {
        p_family: family, p_day: day, p_body: body, p_request: request.id, p_reply_to: replyTo ?? null,
      })
      if (error) throw error
      onDraft(day, current => current.request?.id !== request.id ? current : {
        ...current,
        request: undefined,
        ...(current.text.trim() === body ? { text: '', replyTo: undefined } : {}),
      })
      focusNext.current = 'comment-text'
      await reload()
    } catch (reason) {
      setError(actionError(reason, 'Не вдалося надіслати. Текст лишився в полі, спробуй ще раз.'))
      await reload()
    } finally {
      setBusy(false)
    }
  }

  async function changeComment(comment: DayComment, action: 'delete' | 'read' | { body: string; editedAt: string | null }) {
    if (working !== undefined) return
    setWorking(comment.id)
    setFailure(undefined)
    try {
      const params = { p_family: family, p_comment: comment.id, p_edited_at: comment.edited_at }
      const { error } = typeof action === 'object'
        ? await supabase!.rpc('edit_calendar_comment', { ...params, p_body: action.body.trim(), p_edited_at: action.editedAt })
        : await supabase!.rpc(action === 'delete' ? 'delete_calendar_comment' : 'confirm_calendar_comment_read', params)
      if (error) throw error
      if (typeof action === 'object') change({ edit: undefined })
      if (action === 'delete') {
        setComments(previous => previous?.filter(item => item.id !== comment.id))
        setDeleting(undefined)
      }
      focusNext.current = action === 'delete' ? 'comment-text' : 'more-' + comment.id
      await reload()
    } catch (reason) {
      setDeleting(undefined)
      setFailure({ id: comment.id, message: actionError(reason, 'Не вдалося виконати дію. Перевір інтернет і спробуй ще раз.') })
      await reload()
    } finally {
      setWorking(undefined)
    }
  }

  function quote(id: number) {
    const original = byId.get(id)
    if (!original) return <div className="quote">Коментар видалено</div>
    return <button className="quote" type="button" onClick={() => document.getElementById('comment-' + id)?.focus()}>
      <b>{authorName(original)}</b><span>{original.body}</span>
    </button>
  }

  return <section className="comments" aria-labelledby="comments-heading" ref={section}>
    <h3 id="comments-heading">Коментарі</h3>
    {loadError && <p role="alert" className="error">{loadError}</p>}
    {!comments && !loadError && <p className="empty" role="status">Завантажуємо коментарі…</p>}
    {comments?.length === 0 && !loadError && <p className="empty">На цей день ще немає коментарів.</p>}
    {!!comments?.length && <ul className="comment-list" aria-label="Коментарі за день">
      {comments.map(comment => {
        const own = comment.author === parent
        const time = commentTime.format(new Date(comment.created_at))
        const editing = edit?.id === comment.id ? edit : undefined
        return <li className="comment" key={comment.id} id={'comment-' + comment.id} tabIndex={-1}>
          <span className={'who parent-' + comment.author} aria-hidden="true"><Face name={authorName(comment)} photo={photos[comment.author]} /></span>
          <div className="comment-main">
            <header>
              <b>{authorName(comment)}</b><time dateTime={comment.created_at}>{time}</time>
              {comment.edited_at && <> · <time dateTime={comment.edited_at}
                title={commentTime.format(new Date(comment.edited_at))}>Змінено</time></>}
            </header>
            {comment.reply_to !== null && quote(comment.reply_to)}
            {editing ? <form className="comment-editor" onSubmit={event => {
              event.preventDefault()
              void changeComment(comment, editing)
            }}>
              <textarea id={'edit-' + comment.id} aria-label="Текст коментаря" rows={3} maxLength={2000} required
                value={editing.body} disabled={working === comment.id}
                onChange={event => change({ edit: { ...editing, body: event.target.value } })} />
              <div className="actions">
                <button className="ghost" type="button" disabled={working === comment.id} onClick={() => {
                  change({ edit: undefined })
                  setFailure(undefined)
                  focusNext.current = 'more-' + comment.id
                }}>Скасувати</button>
                <button className="primary" disabled={working !== undefined || !editing.body.trim() ||
                  (editing.body.trim() === comment.body && editing.editedAt === comment.edited_at)}>
                  {working === comment.id ? 'Зберігаємо…' : 'Зберегти'}
                </button>
              </div>
            </form> : <p className="comment-body">{comment.body}</p>}
            {comment.read_at
              ? <p className="state">✓ Прочитано · <time dateTime={comment.read_at}>{commentTime.format(new Date(comment.read_at))}</time></p>
              : own ? <p className="state">Очікує підтвердження</p>
              : <button type="button" className="quiet read" disabled={working !== undefined} onClick={() => void changeComment(comment, 'read')}>
                <Icon name="check" />{working === comment.id ? 'Зберігаємо…' : 'Позначити прочитаним'}
              </button>}
            {deleting === comment.id && <div className="confirm" role="alertdialog" aria-label="Видалити коментар?">
              <b>Видалити цей коментар?</b>
              <div className="actions">
                <button id={'keep-' + comment.id} className="ghost" type="button" disabled={working !== undefined} onClick={() => {
                  setDeleting(undefined)
                  focusNext.current = 'more-' + comment.id
                }}>Залишити</button>
                <button className="ghost delete" type="button" disabled={working !== undefined}
                  onClick={() => void changeComment(comment, 'delete')}>Видалити</button>
              </div>
            </div>}
            {failure?.id === comment.id && <p className="error" role="alert">{failure.message}</p>}
          </div>
          {!editing && <button id={'more-' + comment.id} className="icon more" type="button" aria-expanded={menu === comment.id}
            aria-label={'Дії з коментарем: ' + authorName(comment) + ', ' + time}
            onClick={() => setMenu(menu === comment.id ? undefined : comment.id)}>…</button>}
          {menu === comment.id && !editing && <div className="comment-actions">
            <button className="ghost" type="button" disabled={busy} onClick={() => {
              setMenu(undefined)
              setError('')
              change({ replyTo: comment.id })
              focusNext.current = 'comment-text'
            }}>Відповісти</button>
            {own && <>
              <button className="ghost" type="button" disabled={working !== undefined || Boolean(edit)} onClick={() => {
                setMenu(undefined)
                setFailure(undefined)
                change({ edit: { id: comment.id, editedAt: comment.edited_at, original: comment.body, body: comment.body } })
                focusNext.current = 'edit-' + comment.id
              }}>Редагувати</button>
              <button className="ghost delete" type="button" disabled={working !== undefined} onClick={() => {
                setMenu(undefined)
                setDeleting(comment.id)
                focusNext.current = 'keep-' + comment.id
              }}>Видалити</button>
            </>}
          </div>}
        </li>
      })}
    </ul>}
    {replyTo !== undefined && <div className="replying">
      {replyTarget ? <div className="quote"><b>{authorName(replyTarget)}</b><span>{replyTarget.body}</span></div>
        : <div className="quote">{comments ? 'Коментар видалено' : 'Відповідь'}</div>}
      <button className="icon" type="button" aria-label="Скасувати відповідь" disabled={busy} onClick={() => {
        change({ replyTo: undefined })
        setError('')
        composer.current?.focus({ preventScroll: true })
      }}><Icon name="close" /></button>
    </div>}
    {error && <p role="alert" className="error">{error}</p>}
    <form className="composer" onSubmit={submit}>
      <textarea id="comment-text" ref={composer} rows={1} maxLength={2000} required disabled={busy} value={draft.text}
        aria-label={replyTo === undefined ? 'Новий коментар' : 'Відповідь'}
        placeholder={replyTo === undefined ? 'Новий коментар' : 'Відповідь'}
        onChange={event => change({ text: event.target.value })} />
      <button className="send" disabled={busy || !draft.text.trim() || replyUnavailable}
        aria-label={busy ? 'Додаємо…' : replyTo === undefined ? 'Додати коментар' : 'Надіслати відповідь'}>
        <Icon name="send" />
      </button>
    </form>
  </section>
}
