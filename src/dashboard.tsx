import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { TouchEvent } from 'react'
import { changeCalendarDays, fetchCalendar, fetchCommentSummary, messageOf, supabase, undoCalendarEdit } from './api.ts'
import type { Calendar, CommentCount } from './api.ts'
import { AppUpdate, useAppUpdate } from './app-update.tsx'
import { Face, SantaHat, usePhotos } from './avatar.tsx'
import { commentDayFromLocation, emptyDraft, hasUnsavedText } from './calendar-comments.tsx'
import type { CommentDraft } from './calendar-comments.tsx'
import { dayStates, focusDay, isHolidaySeason, monthGrid, monthTitle, pickRange, savedNotice, shiftMonth, undoneMessage } from './calendar-model.ts'
import type { DayRange, Names } from './calendar-model.ts'
import { Legend, Month, MonthHead, OtherDay, Picker, ScheduleList, ViewSwitch, Week } from './calendar-views.tsx'
import type { Half, View } from './calendar-views.tsx'
import { DaySheet } from './day-panel.tsx'
import { CalendarHistory } from './history.tsx'
import { Icon } from './icons.tsx'
import { Menu } from './menu.tsx'
import { MultiEditor } from './multi-editor.tsx'
import { actionError } from './notification-state.ts'
import { disconnectPushOnSignOut, NotificationSettingsView, useNotifications } from './notifications.tsx'
import { addDays, localNow, otherParent, weekStart } from './schedule.ts'
import type { EditPart, Parent } from './schedule.ts'
import { Panel, Sheet } from './sheet.tsx'
import { useTelegram } from './telegram-notifications.tsx'
import { currentTheme, followTheme, toggleTheme } from './theme.ts'
import { Toast } from './toast.tsx'
import type { Notice } from './toast.tsx'

type SheetName = 'notifications' | 'history' | 'multi'

const viewKey = 'xspace-view'
const wideQuery = window.matchMedia('(min-width: 1040px)')
window.history.scrollRestoration = 'manual'

function followWidth(change: () => void) {
  wideQuery.addEventListener('change', change)
  return () => wideQuery.removeEventListener('change', change)
}

function storedView(): View | undefined {
  try {
    const view = window.localStorage.getItem(viewKey)
    return view === 'list' || view === 'week' || view === 'month' ? view : undefined
  } catch {
    return undefined
  }
}

function sheetFromHistory(): SheetName | undefined {
  const name = window.history.state?.xspaceSheet
  return name === 'notifications' || name === 'history' || name === 'multi' ? name : undefined
}

export function Dashboard({ email }: { email: string }) {
  const [now, setNow] = useState(() => localNow())
  const today = now.slice(0, 10)
  const [commentDay, setCommentDay] = useState(commentDayFromLocation)
  const [drafts, setDrafts] = useState<Record<string, CommentDraft>>({})
  const [cursor, setCursor] = useState(() => commentDay ?? today)
  const wide = useSyncExternalStore(followWidth, () => wideQuery.matches)
  const theme = useSyncExternalStore(followTheme, currentTheme)
  const [chosenView, setChosenView] = useState(storedView)
  const view = chosenView ?? (wide ? 'week' : 'list')
  const [scrollSeq, setScrollSeq] = useState(0)
  const [topDay, setTopDay] = useState<string>()
  const [cardAway, setCardAway] = useState(false)
  const [opened, setOpened] = useState<{ half?: Half; seq: number }>({ seq: 0 })
  const content = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLElement>(null)
  const touch = useRef<{ x: number; y: number }>(undefined)
  const [calendar, setCalendar] = useState<Calendar | null | undefined>(undefined)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<Notice>()
  const [undoing, setUndoing] = useState(false)
  const generation = useRef(0)
  const commentTrigger = useRef<string>(undefined)
  const noticeSeq = useRef(0)
  const [commentCounts, setCommentCounts] = useState<{ period: string; counts: Map<string, CommentCount> }>()
  const [commentsVersion, setCommentsVersion] = useState(0)
  const familyId = calendar?.family.id
  const { photos, save: savePhoto } = usePhotos(familyId)
  const telegram = useTelegram(Boolean(familyId))
  const [sheet, setSheet] = useState(sheetFromHistory)
  const [menuOpen, setMenuOpen] = useState(false)
  const notifications = useNotifications(telegram, Boolean(familyId), sheet === 'notifications')
  const update = useAppUpdate()
  const [range, setRange] = useState<DayRange>({})
  const [editingDay, setEditingDay] = useState<string>()
  const [anchor, setAnchor] = useState(() => focusDay(now))
  const focus = focusDay(now)
  const holding = editingDay === anchor || hasUnsavedText(drafts[anchor] ?? emptyDraft)
  const previousToday = useRef(today)
  const monday = weekStart(cursor)
  const shown = view === 'month' ? monthGrid(cursor)
    : Array.from({ length: view === 'week' ? 7 : 21 }, (_, index) => addDays(monday, index))
  const from = shown[0]
  const to = shown[shown.length - 1]
  const period = from + ':' + to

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
      setNow(localNow())
      void load()
    }, 15_000)
    function onFocus() {
      setNow(localNow())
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
    function followHistory() {
      setCommentDay(commentDayFromLocation())
      setSheet(sheetFromHistory())
      setMenuOpen(false)
      setOpened(current => ({ seq: current.seq }))
    }
    window.addEventListener('popstate', followHistory)
    return () => window.removeEventListener('popstate', followHistory)
  }, [])

  useEffect(() => {
    if (commentDay || !commentTrigger.current) return
    document.getElementById(commentTrigger.current)?.focus()
    commentTrigger.current = undefined
  }, [commentDay])

  useEffect(() => {
    if (!familyId) return
    let current = true
    let loading = false
    async function refresh() {
      if (loading) return
      loading = true
      try {
        const counts = await fetchCommentSummary(familyId!, from, to)
        if (current) setCommentCounts({ period, counts })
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
  }, [familyId, period, commentsVersion])

  const updateDraft = useCallback((day: string, update: (draft: CommentDraft) => CommentDraft) => {
    setDrafts(current => ({ ...current, [day]: update(current[day] ?? emptyDraft) }))
  }, [])
  const commentsChanged = useCallback(() => setCommentsVersion(version => version + 1), [])

  const loaded = Boolean(calendar)

  useEffect(() => {
    if (!holding) setAnchor(focus)
  }, [focus, holding])

  useEffect(() => {
    const before = previousToday.current
    if (before === today) return
    previousToday.current = today
    if (cursor !== before) return
    setCursor(today)
    if (!sheet && !commentDay && !editingDay) setScrollSeq(seq => seq + 1)
  }, [today])

  useLayoutEffect(() => {
    if (!loaded) return
    const card = content.current?.querySelector('[data-today]')
    if (view === 'list' && card && weekStart(cursor) === weekStart(today)) {
      if (wide) card.scrollIntoView({ block: 'start' })
      else window.scrollTo(0, card.getBoundingClientRect().top + window.scrollY - (header.current?.offsetHeight ?? 0) - 4)
      return
    }
    window.scrollTo(0, 0)
    content.current?.closest('.shell')?.scrollTo(0, 0)
  }, [loaded, view, scrollSeq])

  useEffect(() => {
    function follow() {
      const root = content.current
      if (!root || view !== 'list' || !header.current) {
        setTopDay(undefined)
        setCardAway(false)
        return
      }
      const top = header.current.getBoundingClientRect().bottom
      const items = [...root.querySelectorAll<HTMLElement>('[data-day]')]
      const first = items.find(item => item.getBoundingClientRect().bottom > top + 40)
      setTopDay(first?.dataset.day)
      const card = root.querySelector('[data-today]')?.getBoundingClientRect()
      setCardAway(Boolean(card && (card.bottom < top + 80 || card.top > window.innerHeight - 80)))
    }
    follow()
    document.addEventListener('scroll', follow, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', follow, { capture: true })
  }, [loaded, view, period, scrollSeq, wide])

  function chooseView(next: View) {
    setChosenView(next)
    setScrollSeq(seq => seq + 1)
    try {
      window.localStorage.setItem(viewKey, next)
    } catch {
      return
    }
  }

  function show(day: string) {
    setCursor(day)
    setScrollSeq(seq => seq + 1)
  }

  function move(step: number) {
    const next = view === 'month' ? shiftMonth(cursor, step) : addDays(cursor, 7 * step)
    const current = view === 'month' ? next.slice(0, 7) === today.slice(0, 7) : weekStart(next) === weekStart(today)
    show(current ? today : next)
  }

  function touchStart(event: TouchEvent) {
    touch.current = event.touches.length === 1
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY }
      : undefined
  }

  function touchEnd(event: TouchEvent) {
    if (!touch.current) return
    const x = event.changedTouches[0].clientX - touch.current.x
    const y = event.changedTouches[0].clientY - touch.current.y
    touch.current = undefined
    if (Math.abs(x) > 60 && Math.abs(x) > Math.abs(y) * 2) move(x < 0 ? 1 : -1)
  }

  function openDay(day: string, trigger: string, half?: Half) {
    const url = new URL(window.location.href)
    url.searchParams.set('comments', day)
    const section = trigger.endsWith('comments') ? 'comments' : 'schedule'
    if (half) dismissNotice()
    if (wide && sheet) window.history.replaceState({ xspaceDayComments: true, xspaceSection: section }, '', url)
    else if (wide && commentDay) window.history.replaceState({ ...window.history.state, xspaceSection: section }, '', url)
    else window.history.pushState({ xspaceDayComments: true, xspaceSection: section }, '', url)
    commentTrigger.current = trigger
    setSheet(undefined)
    setOpened(current => ({ half, seq: current.seq + 1 }))
    setCommentDay(day)
  }

  function closeDay() {
    setCommentDay(undefined)
    if (window.history.state?.xspaceDayComments) {
      window.history.back()
      return
    }
    const url = new URL(window.location.href)
    url.searchParams.delete('comments')
    window.history.replaceState(null, '', url)
  }

  function showNotice(values: Omit<Notice, 'seq'>) {
    setNotice({ ...values, seq: ++noticeSeq.current })
  }

  function dismissNotice() {
    ++noticeSeq.current
    setNotice(undefined)
  }

  async function saveDay(day: string, part: EditPart, parent: Parent | null) {
    dismissNotice()
    let saved
    try {
      saved = await changeCalendarDays(familyId!, day, day, part, parent)
    } catch (reason) {
      void load()
      throw reason
    }
    await load()
    if (!wide && commentDayFromLocation() === day) {
      commentTrigger.current = undefined
      closeDay()
    }
    showNotice({
      ...savedNotice(saved.changes, names, otherParent(calendar!.parent), parent),
      editId: saved.edit_id ?? undefined,
    })
  }

  async function saveRange(first: string, last: string, part: EditPart, parent: Parent | null) {
    dismissNotice()
    let saved
    try {
      saved = await changeCalendarDays(familyId!, first, last, part, parent)
    } catch (reason) {
      void load()
      throw reason
    }
    await load()
    if (sheetFromHistory() === 'multi') {
      if (commentDayFromLocation()) {
        const url = new URL(window.location.href)
        url.searchParams.delete('comments')
        window.history.replaceState(null, '', url)
        commentTrigger.current = undefined
        setCommentDay(undefined)
        setSheet(undefined)
      } else {
        closeSheet()
      }
    }
    show(saved.changes[0]?.day ?? first)
    showNotice({
      ...savedNotice(saved.changes, names, otherParent(calendar!.parent), parent),
      editId: saved.edit_id ?? undefined,
    })
  }

  async function undo(edit: number) {
    const current = notice!
    const request = noticeSeq.current
    setUndoing(true)
    try {
      const result = await undoCalendarEdit(familyId!, edit)
      await load()
      if (request === noticeSeq.current) showNotice({ title: undoneMessage(result.changes, names) })
    } catch (reason) {
      await load()
      const refused = Boolean(reason && typeof reason === 'object' && 'code' in reason && reason.code === 'P0001')
      if (request === noticeSeq.current) showNotice({
        title: current.title,
        editId: refused ? undefined : edit,
        error: actionError(reason, 'Не вдалося скасувати. Перевір інтернет і спробуй ще раз.'),
      })
    } finally {
      setUndoing(false)
    }
  }

  function openSheet(name: SheetName) {
    setMenuOpen(false)
    if (name === 'multi') {
      dismissNotice()
      setRange({})
      setOpened(current => ({ seq: current.seq }))
    }
    if (wide && sheet) window.history.replaceState({ xspaceSheet: name }, '')
    else window.history.pushState({ xspaceSheet: name }, '')
    setSheet(name)
  }

  function closeSheet() {
    setSheet(undefined)
    if (window.history.state?.xspaceSheet) window.history.back()
  }

  async function signOut() {
    setMenuOpen(false)
    await disconnectPushOnSignOut()
    const result = await supabase!.auth.signOut()
    if (result.error) setError(messageOf(result.error))
  }

  const label = (parent: Parent) => calendar?.members.find(member => member.parent === parent)?.label ?? ''
  const names: Names = { 1: label(1), 2: label(2) }
  const userName = calendar ? label(calendar.parent) : email
  const userPhoto = calendar ? photos[calendar.parent] : undefined
  const festive = isHolidaySeason(today)
  const other = focus === today ? addDays(today, 1) : today
  const states = new Map(calendar ? dayStates(calendar.family, calendar.overrides, calendar.dayOverrides,
    [...new Set([...shown, focus, other])]).map(state => [state.day, state]) : [])
  const panelDay = commentDay ?? (wide ? anchor : undefined)
  const panelState = calendar && panelDay
    ? dayStates(calendar.family, calendar.overrides, calendar.dayOverrides, [panelDay])[0]
    : undefined
  const counts = commentCounts?.period === period ? commentCounts.counts : undefined
  const titleDay = view === 'month' ? cursor : (view === 'list' && topDay) || addDays(monday, 3)
  const title = monthTitle(titleDay, today)
  const atToday = view === 'month' ? cursor.slice(0, 7) === today.slice(0, 7)
    : monday === weekStart(today) && !(view === 'list' && cardAway)
  const unit = view === 'month' ? 'місяць' : 'тиждень'
  const picking = wide && sheet === 'multi'
  const pickDay = (day: string) => setRange(current => pickRange(current, day))
  const selected = (day: string) => picking
    ? Boolean(range.from && day >= range.from && day <= (range.to ?? range.from))
    : wide && day === panelDay
  const Frame = wide ? Panel : Sheet
  const themeLabel = theme === 'dark' ? 'Увімкнути світлу тему' : 'Увімкнути темну тему'
  const banner = <AppUpdate update={update} hasDraft={Object.values(drafts).some(hasUnsavedText)} />
  const frameBanner = wide ? undefined : banner
  const viewProps = { days: shown, states, names, today, counts, selected, picking, onDay: picking ? pickDay : openDay }

  if (calendar === null) return <main className="center">
    <AppUpdate update={update} hasDraft={false} />
    <h1>Вхід виконано</h1>
    <p role="status">Цей акаунт ще не додано до сімейного календаря.</p>
    {error && <p className="error" role="alert">{error}</p>}
    <button className="quiet" type="button" onClick={() => void signOut()}>Вийти</button>
  </main>

  return <div className={'app' + (wide ? ' desk' : '') + (view === 'month' ? ' month-view' : '')}>
    <header className="top" ref={header}>
      <div className="bar">
        <h1 className="title">{calendar ? <>{title.month}{title.year && <small>{title.year}</small>}</> : 'X-space'}</h1>
        {calendar && <>
          {(wide || !atToday) && <button className="todaybtn" type="button" aria-label="Сьогодні" title="Сьогодні"
            onClick={() => show(today)}><span>Сьогодні</span><b>{Number(today.slice(8))}</b></button>}
          <button className="icon arrow" type="button" aria-label={'Попередній ' + unit} onClick={() => move(-1)}><Icon name="left" /></button>
          <button className="icon arrow" type="button" aria-label={'Наступний ' + unit} onClick={() => move(1)}><Icon name="right" /></button>
          {wide && <ViewSwitch view={view} onView={chooseView} />}
        </>}
        <button className="icon" type="button" aria-label={themeLabel} title={themeLabel} onClick={toggleTheme}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
        <button className="avatar" type="button" aria-haspopup="dialog" aria-expanded={menuOpen}
          aria-label={'Меню, ' + userName + (notifications.summary?.warn ? '. Сповіщення: ' + notifications.summary.text : '')}
          onClick={() => setMenuOpen(true)}>
          <span className="face" aria-hidden="true"><Face name={userName} photo={userPhoto} />{festive && <SantaHat />}</span>
          {notifications.summary?.warn && <i aria-hidden="true">!</i>}
        </button>
      </div>
      {calendar && !wide && <ViewSwitch view={view} onView={chooseView} />}
    </header>
    <div className="body">
      {wide && calendar && <aside className="rail" aria-label="Календарик">
        <button className="primary change-days" type="button" onClick={() => openSheet('multi')}>
          <Icon name="settings" />Змінити дні
        </button>
        <MonthHead month={cursor} today={today} onShift={step => {
          setChosenView('month')
          show(shiftMonth(cursor, step))
        }} />
        <Picker id="jump" month={cursor} from={picking ? range.from : panelDay} to={picking ? range.to : undefined}
          today={today} action={picking ? 'Вибрати день' : 'Відкрити день'} onPick={day => {
            if (picking) {
              pickDay(day)
              return
            }
            show(day)
            openDay(day, 'jump-' + day)
          }} />
        <Legend names={names} />
      </aside>}
      <main className={notice ? 'shell noticed' : 'shell'}>
        {banner}
        {error && calendar && <div className="error notice" role="alert">{error} <button className="quiet" type="button" onClick={() => void load()}>Оновити</button></div>}
        {calendar === undefined && !error && <div className="loading" role="status">
          <span className="sr">Завантажуємо календар…</span>
          <i /><i /><i /><i />
        </div>}
        {calendar === undefined && error && <div className="center" role="alert">
          <h2>Не вдалося завантажити календар</h2>
          <p>{error}</p>
          <button className="primary" type="button" onClick={() => void load()}>Спробувати ще раз</button>
        </div>}
        {calendar && <div className="content" ref={content} onTouchStart={touchStart} onTouchEnd={touchEnd}>
          {view === 'list' && <ScheduleList {...viewProps} focus={focus} other={other}
            child={calendar.family.child_label} card={!wide} />}
          {view === 'week' && <Week {...viewProps} phone={!wide} />}
          {view === 'month' && <Month {...viewProps} cursor={cursor} phone={!wide} onChange={() => openSheet('multi')} />}
        </div>}
      </main>
      {calendar && sheet === 'multi' ? <MultiEditor Frame={Frame} start={cursor} today={today} family={calendar.family}
        overrides={calendar.overrides} dayOverrides={calendar.dayOverrides} names={names} banner={frameBanner}
        range={range} onPick={pickDay} onClose={closeSheet} onSave={saveRange} />
      : calendar && sheet === 'history' ? <Frame key="history" title="Історія змін" banner={frameBanner} onClose={closeSheet} focus>
        <CalendarHistory calendar={calendar} names={names} />
      </Frame>
      : calendar && sheet === 'notifications' ? <Frame key="notifications" title="Сповіщення" banner={frameBanner} onClose={closeSheet} focus>
        <NotificationSettingsView telegram={telegram} notifications={notifications} />
      </Frame>
      : calendar && panelDay && panelState && <DaySheet
        key={(commentDay ? 'day-' + opened.seq : 'focus') + panelDay}
        Frame={Frame} day={panelDay} today={today} family={calendar.family.id} members={calendar.members} photos={photos}
        parent={calendar.parent} state={panelState} names={names}
        draft={drafts[panelDay] ?? emptyDraft} onDraft={updateDraft}
        openHalf={commentDay ? opened.half : undefined} focus={Boolean(commentDay)}
        note={wide && !commentDay && panelDay === focus ? <OtherDay names={names} today={today} count={counts?.get(other)}
          state={dayStates(calendar.family, calendar.overrides, calendar.dayOverrides, [other])[0]} /> : undefined}
        reveal={Boolean(commentDay) && window.history.state?.xspaceSection !== 'schedule'} banner={frameBanner}
        onClose={commentDay ? closeDay : undefined} onStart={dismissNotice}
        onSave={(part, parent) => saveDay(panelDay, part, parent)}
        onEditing={active => setEditingDay(current => active ? panelDay : current === panelDay ? undefined : current)}
        onCommentsChanged={commentsChanged} />}
    </div>
    <div className="dock">
      {calendar && !wide && <button className="fab" type="button" aria-label="Змінити дні"
        onClick={() => openSheet('multi')}><Icon name="settings" /></button>}
      <div className="toast-region" role="status">
        {notice && <Toast notice={notice} busy={undoing} onUndo={edit => void undo(edit)} onClose={dismissNotice} />}
      </div>
    </div>
    {menuOpen && <Menu name={userName} photo={userPhoto} festive={festive} warning={notifications.summary}
      onPhoto={calendar ? savePhoto : undefined} onClose={() => setMenuOpen(false)}
      onNotifications={calendar ? () => openSheet('notifications') : undefined}
      onHistory={calendar ? () => openSheet('history') : undefined}
      onSignOut={() => void signOut()} />}
  </div>
}
