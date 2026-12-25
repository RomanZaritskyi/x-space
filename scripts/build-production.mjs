import { execFileSync } from 'node:child_process'
import { loadEnv } from 'vite'

const env = loadEnv('production', process.cwd(), 'VITE_')
const { VITE_SUPABASE_URL: apiUrl, VITE_SUPABASE_PUBLISHABLE_KEY: key } = env

function isPublicKey(value) {
  if (!value) return false
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true
  try {
    const parts = value.split('.')
    return parts.length === 3 &&
      JSON.parse(Buffer.from(parts[1], 'base64url').toString()).role === 'anon'
  } catch {
    return false
  }
}

const url = URL.canParse(apiUrl) ? new URL(apiUrl) : null
if (!url || !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url.origin) ||
    url.pathname !== '/' || url.search || url.hash || url.username || url.password || !isPublicKey(key)) {
  throw new Error('Для деплою задайте URL хмарного проєкту Supabase і публічний ключ у .env.production.local.')
}

execFileSync('npm', ['run', 'build'], { env: { ...process.env, ...env }, stdio: 'inherit' })
