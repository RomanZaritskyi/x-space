import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { supabase } from './api.ts'
import { commentDayFromLocation } from './calendar-comments.tsx'
import { Dashboard } from './dashboard.tsx'
import { Login, pendingCommentKey } from './login.tsx'
import { updatePushWorker } from './notifications.tsx'
import { watchTheme } from './theme.ts'
import './style.css'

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

  if (!supabase) return <main className="center"><p className="brand">X-space</p><h1>Підключіть календар</h1><p>Додайте адресу та публічний ключ Supabase до .env.local і перезапустіть вебапку.</p></main>
  if (account === undefined) return <main className="center"><p className="brand">X-space</p><p role="status">Завантажуємо…</p></main>
  return account ? <Dashboard key={account.id} email={account.email} /> : <Login />
}

watchTheme()
createRoot(document.getElementById('root')!).render(<App />)
