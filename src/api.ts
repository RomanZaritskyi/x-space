import { createClient } from '@supabase/supabase-js'
import type { CalendarEdit, DayChange, DayOverride, EditPart, Family, Member, Override, Parent, PreviousAgreement } from './schedule.ts'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
export const supabase = url && key ? createClient(url, key, { auth: { flowType: 'pkce' } }) : undefined
export const googleSignInEnabled = import.meta.env.VITE_GOOGLE_SIGN_IN_ENABLED === 'true'

export async function signInWithGoogle() {
  const { error } = await supabase!.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.origin + '/',
      queryParams: { prompt: 'select_account' },
    },
  })
  if (error) throw error
}


export type Calendar = {
  family: Family
  members: Member[]
  parent: Parent
  overrides: Override[]
  dayOverrides: DayOverride[]
  history: CalendarEdit[]
  previousAgreements: PreviousAgreement[]
}

export async function fetchCalendar() {
  const client = supabase!
  const familyResponse = await client.from('families').select('*').maybeSingle()
  if (familyResponse.error) throw familyResponse.error
  if (!familyResponse.data) return null
  const family: Family = familyResponse.data
  const [members, parent, overrides, dayOverrides, history, previousAgreements] = await Promise.all([
    client.from('family_members').select('family_id,parent,label').eq('family_id', family.id),
    client.rpc('my_parent', { p_family: family.id }),
    client.from('schedule_overrides').select('slot_date,starts_at,parent').eq('family_id', family.id),
    client.from('calendar_day_overrides').select('day,morning_parent,evening_parent').eq('family_id', family.id)
      .order('day', { ascending: false }),
    client.from('calendar_edits').select('id,author,created_at,changes').eq('family_id', family.id).order('id', { ascending: false }),
    client.from('proposals').select('id,author,slot_a,slot_b,new_at').eq('family_id', family.id)
      .eq('status', 'accepted').order('created_at', { ascending: false }),
  ])
  const error = members.error ?? parent.error ?? overrides.error ?? dayOverrides.error ?? history.error ?? previousAgreements.error
  if (error) throw error
  if (members.data?.length !== 2 || (parent.data !== 1 && parent.data !== 2)) {
    throw new Error('У сімейному календарі мають бути обидві батьківські ролі.')
  }
  return {
    family, members: members.data, parent: parent.data, overrides: overrides.data ?? [],
    dayOverrides: dayOverrides.data ?? [], history: history.data ?? [], previousAgreements: previousAgreements.data ?? [],
  } satisfies Calendar
}

export type CalendarChange = { edit_id: number | null; changes: DayChange[] }
export type CommentCount = { total: number; unread: number }

export async function changeCalendarDays(familyId: string, from: string, to: string, part: EditPart, parent: Parent | null) {
  const { data, error } = await supabase!.rpc('change_calendar_days', {
    p_family: familyId, p_from: from, p_to: to, p_part: part, p_parent: parent,
  })
  if (error) throw error
  return data as CalendarChange
}

export async function undoCalendarEdit(familyId: string, edit: number) {
  const { data, error } = await supabase!.rpc('undo_calendar_edit', { p_family: familyId, p_edit: edit })
  if (error) throw error
  return data as CalendarChange
}

export async function fetchCommentSummary(familyId: string, from: string, to: string) {
  const { data, error } = await supabase!.rpc('calendar_comment_summary', { p_family: familyId, p_from: from, p_to: to })
  if (error) throw error
  return new Map<string, CommentCount>((data ?? []).map((row: { day: string; total: number; unread: number }) =>
    [row.day, { total: Number(row.total), unread: Number(row.unread) }]))
}

export type Photos = Partial<Record<Parent, string>>

export async function fetchPhotos(familyId: string) {
  const { data, error } = await supabase!.from('member_photos').select('parent,photo').eq('family_id', familyId)
  if (error) throw error
  return Object.fromEntries((data ?? []).map(row => [row.parent, row.photo])) as Photos
}

export async function saveOwnPhoto(familyId: string, photo: string | null) {
  const { error } = await supabase!.rpc('set_member_photo', { p_family: familyId, p_photo: photo })
  if (error) throw error
}

export function messageOf(error: unknown) {
  return error && typeof error === 'object' && 'message' in error
    ? String(error.message)
    : 'Не вдалося виконати дію.'
}
