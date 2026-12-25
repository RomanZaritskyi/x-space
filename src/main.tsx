import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { fetchCalendar, googleSignInEnabled, messageOf, signInWithGoogle, supabase } from './api.ts'
import type { Calendar } from './api.ts'
import { AppUpdate } from './app-update.tsx'
import { CalendarEditor, CalendarHistory } from './calendar-editing.tsx'
import { commentDayFromLocation, DayComments, fetchCommentCounts } from './calendar-comments.tsx'
import { disconnectPushOnSignOut, NotificationPanel, updatePushWorker } from './notifications.tsx'
import { useTelegram } from './telegram-notifications.tsx'
import { addDays, calendarDay, dateLabel, localNow, rangeLabel, slotsBetween, weekday, weekStart } from './schedule.ts'
import type { Parent } from './schedule.ts'
import './style.css'

const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд']
const pendingCommentKey = 'xspace-google-comment-day'
function Brand() {
  return <span className="brand"><span className="mark" aria-hidden="true"><i /><i /></span>X<span className="brand-dash">-</span>space</span>
}

function Person({ label, parent }: { label: string; parent: Parent }) {
  return <span className={'person parent-' + parent}><span className="dot" aria-hidden="true" />{label}</span>
}

function Login() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'password' | 'google' | null>(null)

  useEffect(() => {
    const url = new URL(window.location.href)
    const hash = new URLSearchParams(url.hash.slice(1))
    const params = url.searchParams.has('error') ? url.searchParams : hash
    if (!params.has('error')) return

    const code = params.get('error_code') ?? params.get('error')
    setError(code === 'signup_disabled'
      ? 'Цей Google-акаунт не має доступу до X-space.'
      : 'Не вдалося увійти через Google. Спробуйте ще раз.')
    for (const key of ['error', 'error_code', 'error_description']) params.delete(key)
    if (params === hash) url.hash = hash.toString()
    window.history.replaceState(window.history.state, '', url)
  }, [])

  async function googleSignIn() {
    setBusy('google')
    setError('')
    try {
      const day = commentDayFromLocation()
      if (day) window.sessionStorage.setItem(pendingCommentKey, day)
      else window.sessionStorage.removeItem(pendingCommentKey)
    } catch {
      // Sign-in also works when storage is unavailable.
    }
    try {
      await signInWithGoogle()
    } catch {
      setError('Не вдалося почати вхід через Google. Спробуйте ще раз.')
      setBusy(null)
    }
  }
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy('password')
    setError('')
    try {
      const result = await supabase!.auth.signInWithPassword({
        email: String(form.get('email')).trim(), password: String(form.get('password')),
      })
      if (result.error) {
        setError(result.error.code === 'invalid_credentials'
          ? 'Перевірте email і пароль.' : messageOf(result.error))
      }
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }
  return <main className="login">
    <div className="login-panel">
      <Brand />
      <h1>Сімейний<br />календар<span>.</span></h1>
      <form onSubmit={signIn}>
        <label>Email<input name="email" type="email" autoComplete="username" required /></label>
        <label>Пароль<input name="password" type="password" autoComplete="current-password" required /></label>
        <button className="primary" disabled={busy !== null}>{busy === 'password' ? 'Входимо…' : 'Увійти'}</button>
      </form>
      {googleSignInEnabled && <div className="google-login">
        <button className="quiet" type="button" disabled={busy !== null} onClick={() => void googleSignIn()}>
          {busy === 'google' ? 'Переходимо до Google…' : 'Увійти через Google'}
        </button>
      </div>}
      {error && <p role="alert" className="error login-error">{error}</p>}
    </div>
    <div className="login-art" aria-hidden="true"><i /><i /><i /></div>
  </main>
}

function Dashboard({ email }: { email: string }) {
  const [today, setToday] = useState(() => localNow().slice(0, 10))
  const [commentDay, setCommentDay] = useState(commentDayFromLocation)
  const [hasCommentDraft, setHasCommentDraft] = useState(false)
  const [week, setWeek] = useState(() => weekStart(commentDay ?? today))
  const [calendar, setCalendar] = useState<Calendar | null | undefined>(undefined)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [active, setActive] = useState<string | undefined>(undefined)
  const generation = useRef(0)
  const commentTrigger = useRef<string>(undefined)
  const [commentCounts, setCommentCounts] = useState<{ week: string; counts: Map<string, number> }>()
  const familyId = calendar?.family.id
  const telegram = useTelegram(Boolean(familyId))

  async function load() {
    const request = ++generation.current
    try {
      const data = await fetchCalendar()
      if (request === generation.current) {
        setCalendar(data)
        setError('')
      }
    } catch (reason) {
      if (request === generation.current) setError(messageOf(reason))
    }
  }

  useEffect(() => {
    void load()
    const tick = window.setInterval(() => {
      setToday(localNow().slice(0, 10))
      void load()
    }, 15_000)
    function onFocus() {
      setToday(localNow().slice(0, 10))
      void load()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      ++generation.current
      window.clearInterval(tick)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  useEffect(() => {
    function followHistory() { setCommentDay(commentDayFromLocation()) }
    window.addEventListener('popstate', followHistory)
    return () => window.removeEventListener('popstate', followHistory)
  }, [])

  useEffect(() => {
    if (commentDay || !commentTrigger.current) return
    document.getElementById('comments-' + commentTrigger.current)?.focus()
    commentTrigger.current = undefined
  }, [commentDay])

  useEffect(() => {
    if (!familyId || commentDay) return
    let current = true
    let loading = false
    async function refresh() {
      if (loading) return
      loading = true
      try {
        const counts = await fetchCommentCounts(familyId!, week)
        if (current) setCommentCounts({ week, counts })
      } catch {
        // Comment counts can be refreshed independently of the calendar.
      } finally {
        loading = false
      }
    }
    void refresh()
    const interval = window.setInterval(refresh, 15_000)
    window.addEventListener('focus', refresh)
    return () => {
      current = false
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
    }
  }, [familyId, week, commentDay])

  function openComments(day: string) {
    const url = new URL(window.location.href)
    url.searchParams.set('comments', day)
    window.history.pushState({ xspaceDayComments: true }, '', url)
    commentTrigger.current = day
    setCommentDay(day)
    window.scrollTo(0, 0)
  }

  function closeComments() {
    if (window.history.state?.xspaceDayComments) {
      window.history.back()
      return
    }
    const url = new URL(window.location.href)
    url.searchParams.delete('comments')
    window.history.replaceState(null, '', url)
    setCommentDay(undefined)
  }

  async function signOut() {
    await disconnectPushOnSignOut()
    const result = await supabase!.auth.signOut()
    if (result.error) setError(messageOf(result.error))
  }

  const label = (parent: Parent) => calendar?.members.find(member => member.parent === parent)?.label ?? ''
  const slots = calendar && !commentDay ? slotsBetween(calendar.family, calendar.overrides, addDays(week < today ? week : today, -7),
    week > today ? addDays(week, 8) : addDays(today, 14)) : []
  const overridesByDay = new Map(calendar?.dayOverrides.map(override => [override.day, override]))
  const dayView = (date: string) => calendarDay(slots, date, overridesByDay.get(date))
  const todayView = dayView(today)
  const monday = weekStart(today)
  const dayLabels = Array.from({ length: 7 }, (_, index) => addDays(week, index))
  const friday = addDays(monday, 4)
  const sunday = addDays(friday, 2)
  const weekendParents = [...new Set([
    dayView(friday).evening,
    dayView(addDays(friday, 1)).morning, dayView(addDays(friday, 1)).evening,
    dayView(sunday).morning, dayView(sunday).evening,
  ].filter((parent): parent is Parent => Boolean(parent)))]
  return <>
    <header className="top"><div className="bar"><Brand /><div className="account"><span>{calendar ? label(calendar.parent) : email}</span><button className="quiet exit" type="button" onClick={() => void signOut()}>Вийти</button></div></div></header>
    <main className="shell">
      <AppUpdate hasDraft={hasCommentDraft} />
      {error && <div className="error notice" role="alert">{error} <button className="quiet" onClick={() => void load()}>Оновити</button></div>}
      {status && <p className="notice success" role="status">{status}</p>}
      {calendar === undefined && !error && <p role="status">Завантажуємо календар…</p>}
      {calendar === null && <div role="status"><h2>Вхід виконано</h2><p>Цей акаунт ще не додано до сімейного календаря.</p></div>}
      {calendar && commentDay && <DayComments key={commentDay} family={calendar.family.id}
        day={commentDay} members={calendar.members} parent={calendar.parent} onBack={closeComments}
        onDraftChange={setHasCommentDraft} />}
      {calendar && !commentDay && <>
        <div className="heading"><div><p className="overline">{dateLabel(today, { weekday: 'long', day: 'numeric', month: 'long' })}</p><h1>Сімейний календар</h1></div><button className="primary" type="button" onClick={() => setActive(week === monday ? today : week)}>Редагувати графік</button></div>
        <div className="summary">
          <section className="card today"><span className="card-label">Сьогодні</span><strong>{calendar.family.child_label}</strong>
            {todayView.assignments.map(assignment => <span className="today-period" key={assignment.key}>
              {assignment.period && <span className="card-label">{assignment.period}</span>}
              <Person label={label(assignment.parent)} parent={assignment.parent} />
            </span>)}</section>
          <section className="card"><span className="card-label">Найближчі вихідні</span>
            <strong>{rangeLabel(friday, sunday)}</strong>
            <div className="weekend-parents">{weekendParents.map(parent =>
              <Person key={parent} label={label(parent)} parent={parent} />
            )}</div>
          </section>
        </div>
        <div className="workspace">
          <section className="card calendar" aria-labelledby="week-heading">
            <div className="section-head"><div><p className="card-label">Графік на тиждень</p><h2 id="week-heading">{rangeLabel(week, addDays(week, 6))}</h2></div>
              <div className="week-controls">
                <button className="quiet icon" aria-label="Попередній тиждень" onClick={() => setWeek(addDays(week, -7))}>‹</button>
                <button className="quiet" onClick={() => setWeek(monday)}>Сьогодні</button>
                <button className="quiet icon" aria-label="Наступний тиждень" onClick={() => setWeek(addDays(week, 7))}>›</button>
              </div>
            </div>
            <div className="calendar-legend" role="group" aria-label="Позначення в календарі">
              {calendar.members.map(member => <Person key={member.parent} label={member.label} parent={member.parent} />)}
            </div>
            <ul className="days" aria-label="Розклад на тиждень">
              {dayLabels.map((date, i) => {
                const count = commentCounts?.week === week ? commentCounts.counts.get(date) ?? 0 : null
                const dateName = dateLabel(date, { day: 'numeric', month: 'long' })
                return <li key={date} className={date === today ? 'day current' : 'day'}
                  aria-current={date === today ? 'date' : undefined}>
                  <button className="day-edit" type="button" onClick={() => setActive(date)}>
                    <span className="day-date">
                      <span className="weekday">{weekdays[i]}</span>
                      <strong className="day-number">{Number(date.slice(-2))}</strong>
                    </span>
                    <span className="day-assignments">
                      {dayView(date).assignments.map(assignment =>
                        <span className={'day-assignment parent-' + assignment.parent} key={assignment.key}>
                          {assignment.period && <span className="day-period">{assignment.period}</span>}
                          <Person label={label(assignment.parent)} parent={assignment.parent} />
                        </span>
                      )}
                    </span>
                  </button>
                  <button type="button" className={(count ?? 0) > 0 ? 'day-comment has-comments' : 'day-comment'}
                    id={'comments-' + date}
                    aria-label={count === null ? 'Коментарі за ' + dateName : 'Коментарі за ' + dateName + ' (' + count + ')'}
                    onClick={() => openComments(date)}>
                    <span className="comment-bubble" aria-hidden="true" />
                    {count ?? '–'}
                  </button>
                </li>
              })}
            </ul>
            <details className="handoffs">
              <summary>Хто відвозить і забирає зі школи</summary>
              {dayLabels.slice(0, 5).map(date => {
                const { morning, evening } = dayView(date)
                return <div className="handoff" key={date}>
                  <strong>{dateLabel(date, { weekday: 'long', day: 'numeric' })}</strong>
                  <div>{morning && <span>Зранку · {label(morning)} відвозить до школи</span>}
                    {evening && <span>Увечері · {label(evening)} забирає зі школи</span>}</div>
                </div>
              })}
            </details>
          </section>
          <div className="workspace-side">
            <NotificationPanel telegram={telegram} />
            <CalendarHistory calendar={calendar} />
          </div>
        </div>
        {active && <CalendarEditor key={active} day={active} calendar={calendar}
          onClose={() => setActive(undefined)} onSaved={async (from, changed) => {
            await load()
            setActive(undefined)
            setWeek(weekStart(from))
            setStatus(changed ? 'Графік збережено.' : 'Графік уже такий.')
          }} />}
      </>}
    </main>
  </>
}

function App() {
  const [account, setAccount] = useState<{ id: string; email: string } | null | undefined>(undefined)
  useEffect(() => {
    void updatePushWorker()
    const subscription = supabase?.auth.onAuthStateChange((_, session) => {
      if (session) {
        try {
          const day = window.sessionStorage.getItem(pendingCommentKey)
          if (day) {
            window.sessionStorage.removeItem(pendingCommentKey)
            if (!commentDayFromLocation()) {
              const url = new URL(window.location.href)
              url.searchParams.set('comments', day)
              window.history.replaceState(window.history.state, '', url)
            }
          }
        } catch {
          // The calendar can still open at the default page.
        }
      }
      setAccount(session ? { id: session.user.id, email: session.user.email ?? '' } : null)
    })
    return () => subscription?.data.subscription.unsubscribe()
  }, [])

  if (!supabase) return <main className="shell"><Brand /><h1>Підключіть календар</h1><p>Додайте адресу та публічний ключ Supabase до .env.local і перезапустіть вебапку.</p></main>
  if (account === undefined) return <main className="shell"><Brand /><p role="status">Завантажуємо…</p></main>
  return account ? <Dashboard key={account.id} email={account.email} /> : <Login />
}

createRoot(document.getElementById('root')!).render(<App />)
