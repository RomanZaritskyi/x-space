export type Theme = 'light' | 'dark'

const storageKey = 'xspace-theme'
const backgrounds = { light: '#f6f9fd', dark: '#111417' }
const media = window.matchMedia('(prefers-color-scheme: dark)')
const listeners = new Set<() => void>()

function storedTheme(): Theme | undefined {
  try {
    const value = window.localStorage.getItem(storageKey)
    return value === 'light' || value === 'dark' ? value : undefined
  } catch {
    return undefined
  }
}

let chosen = storedTheme()

const deviceTheme = (): Theme => media.matches ? 'dark' : 'light'

export const currentTheme = () => chosen ?? deviceTheme()

function apply() {
  const theme = currentTheme()
  document.documentElement.dataset.theme = theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', backgrounds[theme])
  listeners.forEach(listener => listener())
}

export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark'
  chosen = next === deviceTheme() ? undefined : next
  try {
    if (chosen) window.localStorage.setItem(storageKey, chosen)
    else window.localStorage.removeItem(storageKey)
  } catch {}
  apply()
}

export function followTheme(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function watchTheme() {
  apply()
  media.addEventListener('change', apply)
}
