import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { googleSignInEnabled, messageOf, signInWithGoogle, supabase } from './api.ts'
import { commentDayFromLocation } from './calendar-comments.tsx'

export const pendingCommentKey = 'xspace-google-comment-day'

export function Login() {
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
  return <main className="center login">
    <p className="brand">X-space</p>
    <h1>Сімейний календар</h1>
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
    {error && <p role="alert" className="error">{error}</p>}
  </main>
}
