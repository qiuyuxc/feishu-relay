import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { HttpError } from './http.js'

const cookieName = 'feishu_relay_session'
const sessionSeconds = 12 * 60 * 60
const attemptWindow = 15 * 60 * 1000
const digest = (value) => createHash('sha256').update(value).digest()

function sessionToken(request) {
  const cookie = request.headers.cookie?.split(';').find((part) => part.trimStart().startsWith(`${cookieName}=`))
  return cookie?.trim().slice(cookieName.length + 1)
}

function setSessionCookie(response, token, maxAge, secure) {
  response.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`)
}

export function requireAdminHeader(request) {
  const fetchSite = request.headers['sec-fetch-site']
  if (request.headers['x-relay-admin'] !== '1' || (fetchSite && fetchSite !== 'same-origin')) {
    throw new HttpError(403, '请从管理页面发起操作。')
  }
}

export function createAuth(password) {
  const expected = digest(password)
  const sessions = new Map()
  const attempts = new Map()
  const clean = setInterval(() => {
    const now = Date.now()
    for (const [key, end] of sessions) if (end <= now) sessions.delete(key)
    for (const [ip, attempt] of attempts) if (attempt.end <= now) attempts.delete(ip)
  }, 60_000).unref()

  return {
    requireSession(request) {
      const token = sessionToken(request)
      if ((sessions.get(token) ?? 0) <= Date.now()) {
        sessions.delete(token)
        throw new HttpError(401, '请登录管理后台。')
      }
    },
    login(request, response, { password: entered, ip, secure }) {
      const now = Date.now()
      let attempt = attempts.get(ip)
      if (!attempt || attempt.end <= now) {
        attempt = { count: 0, end: now + attemptWindow }
        attempts.set(ip, attempt)
      }
      if (attempt.count >= 10) {
        response.setHeader('Retry-After', Math.ceil((attempt.end - now) / 1000))
        throw new HttpError(429, '登录尝试过多，请稍后再试。')
      }
      if (typeof entered !== 'string' || !timingSafeEqual(digest(entered), expected)) {
        attempt.count += 1
        throw new HttpError(401, '管理员密码错误。')
      }
      attempts.delete(ip)
      sessions.delete(sessionToken(request))
      const token = randomBytes(32).toString('base64url')
      sessions.set(token, now + sessionSeconds * 1000)
      setSessionCookie(response, token, sessionSeconds, secure)
    },
    logout(request, response, secure) {
      sessions.delete(sessionToken(request))
      setSessionCookie(response, '', 0, secure)
    },
    close: () => clearInterval(clean),
  }
}
