import { useEffect, useState } from 'react'

declare const __XSPACE_BUILD_ID__: string | null

export function useAppUpdate() {
  const [available, setAvailable] = useState<string>()
  const [deferred, setDeferred] = useState<string>()

  useEffect(() => {
    if (!__XSPACE_BUILD_ID__) return
    let request: AbortController | undefined

    async function check() {
      if (document.visibilityState !== 'visible' || request) return
      const controller = new AbortController()
      request = controller
      const timeout = window.setTimeout(() => controller.abort(), 8_000)
      try {
        const response = await fetch('/app-version.json', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) return
        const { version } = await response.json()
        if (!controller.signal.aborted && typeof version === 'string' &&
          /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(version)) {
          setAvailable(version === __XSPACE_BUILD_ID__ ? undefined : version)
        }
      } catch {
        // The calendar stays usable while the version check is offline.
      } finally {
        window.clearTimeout(timeout)
        request = undefined
      }
    }

    void check()
    const interval = window.setInterval(check, 60_000)
    window.addEventListener('focus', check)
    window.addEventListener('pageshow', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      request?.abort()
      window.clearInterval(interval)
      window.removeEventListener('focus', check)
      window.removeEventListener('pageshow', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [])

  useEffect(() => {
    if (!deferred) return
    const timer = window.setTimeout(() => setDeferred(undefined), 15 * 60_000)
    return () => window.clearTimeout(timer)
  }, [deferred])

  return {
    available: Boolean(available) && deferred !== available,
    later: () => setDeferred(available),
  }
}

export function AppUpdate({ update, hasDraft }: { update: ReturnType<typeof useAppUpdate>; hasDraft: boolean }) {
  if (!update.available) return null
  return <aside className="notice update-banner" aria-label="Оновлення X-space">
    <div role="status">
      <strong>Доступна нова версія X-space</strong>
      {hasDraft && <p>Збережи чернетку, щоб оновити сторінку.</p>}
    </div>
    <div className="update-actions">
      <button className="primary" type="button" disabled={hasDraft}
        onClick={() => window.location.reload()}>Оновити</button>
      <button className="quiet" type="button" onClick={update.later}>Пізніше</button>
    </div>
  </aside>
}
