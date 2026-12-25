import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'

const file = '.xspace-local.env'
if (!existsSync(file)) {
  const secret = randomBytes(32).toString('hex')
  const base64 = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const encode = role => {
    const message = base64({ alg: 'HS256', typ: 'JWT' }) + '.' + base64({ role, iss: 'xspace-local' })
    return message + '.' + createHmac('sha256', secret).update(message).digest('base64url')
  }
  writeFileSync(file, [
    'XSPACE_JWT_SECRET=' + secret,
    'SERVICE_ROLE_KEY=' + encode('service_role'),
    'ANON_KEY=' + encode('anon'),
    'API_URL=http://127.0.0.1:54381',
    'DB_URL=postgresql://postgres:xspace-local-db@127.0.0.1:54382/postgres',
    '',
    'XSPACE_GOOGLE_ENABLED=false',
    'XSPACE_GOOGLE_CLIENT_ID=',
    'XSPACE_GOOGLE_CLIENT_SECRET=',
    'XSPACE_GOOGLE_PARENT_1_EMAIL=',
    'XSPACE_GOOGLE_PARENT_2_EMAIL=',
    '',
  ].join('\n'), { mode: 0o600 })
}
