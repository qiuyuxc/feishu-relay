import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAuth, requireAdminHeader } from './lib/auth.js'
import { deliver, parseMessage, readMessageBody, textMessage, validateWebhook } from './lib/feishu.js'
import { HttpError, json, readObject } from './lib/http.js'
import { compileIpRules, requestIp, socketIp } from './lib/ip.js'
import { openStore } from './lib/store.js'

const assetFiles = {
  '/': ['index.html', 'text/html'],
  '/appearance.js': ['appearance.js', 'text/javascript'],
  '/app.js': ['app.js', 'text/javascript'],
  '/app.css': ['app.css', 'text/css'],
}
const hookPath = /^\/hook\/([\w-]{32})$/
const adminRelayPath = /^\/api\/relays\/([a-f\d-]{36})(?:\/(test|signing))?$/

function ipEntries(value) {
  return value.split(/[\s,，]+/).filter(Boolean)
}

function relayChanges(input, creating = false) {
  const changes = {}
  if (creating || Object.hasOwn(input, 'name')) {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) {
      throw new HttpError(400, '请填写 1 到 64 个字符的中转名称。')
    }
    changes.name = name
  }
  if (creating || Object.hasOwn(input, 'webhook')) changes.webhook = validateWebhook(input.webhook)
  if (Object.hasOwn(input, 'secret')) {
    if (input.secret !== null && typeof input.secret !== 'string') {
      throw new HttpError(400, '签名密钥必须为文本，移除时请提交空值。')
    }
    const secret = input.secret?.trim()
    if (secret && (secret.length > 512 || /[\u0000-\u001f\u007f]/.test(secret))) {
      throw new HttpError(400, '签名密钥最多 512 个字符，且不能包含控制字符。')
    }
    changes.secret = secret || null
  }
  if (Object.hasOwn(input, 'allowlist')) {
    if (typeof input.allowlist !== 'string') throw new HttpError(400, '请使用文本填写 IP 白名单。')
    const entries = ipEntries(input.allowlist)
    if (entries.length > 64 || entries.some((entry) => entry.length > 64)) {
      throw new HttpError(400, 'IP 白名单最多支持 64 条有效 IP 或 CIDR 网段。')
    }
    try {
      changes.allowlist = compileIpRules(entries).entries
    } catch (error) {
      throw new HttpError(400, error.message)
    }
  }
  return changes
}

export function createRelayServer(config, fetchWebhook = fetch) {
  const trustedProxies = compileIpRules(config.trustedProxyCidrs ?? [])
  const assets = new Map(Object.entries(assetFiles).map(([path, [file, type]]) => [
    path, { body: readFileSync(new URL(`./public/${file}`, import.meta.url)), type },
  ]))
  const store = openStore(config.dataDir)
  const auth = createAuth(config.password)

  async function handleSigning(request, response, id) {
    requireAdminHeader(request)
    if (!store.byId(id)) throw new HttpError(404, '这个中转地址已不存在。')
    if (request.method === 'GET') return json(response, 200, { signing: store.signing.read(id) })
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'GET, POST')
      throw new HttpError(405, '签名设置仅支持 GET 或 POST。')
    }

    const { action, revision, graceSeconds } = await readObject(request)
    if (action !== 'generate' && (!Number.isSafeInteger(revision) || revision < 1)) {
      throw new HttpError(400, '请先生成中转签名密钥。')
    }
    let signing
    switch (action) {
      case 'generate':
        signing = store.signing.generate(id)
        break
      case 'enable':
      case 'disable':
        signing = store.signing.setEnabled(id, revision, action === 'enable')
        break
      case 'rotate':
        if (![0, 3600, 86400].includes(graceSeconds)) throw new HttpError(400, '请选择有效的旧密钥保留时间。')
        signing = store.signing.rotate(id, revision, graceSeconds)
        break
      case 'revoke-previous':
        signing = store.signing.revokePrevious(id, revision)
        break
      default:
        throw new HttpError(400, '未知的签名设置操作。')
    }
    if (!signing) {
      if (!store.byId(id)) throw new HttpError(404, '这个中转地址已不存在。')
      throw new HttpError(409, '签名设置已更新，请重新加载后再操作。')
    }
    return json(response, 200, { signing })
  }

  async function handleAdmin(request, response, path) {
    const method = request.method
    if (method !== 'GET') requireAdminHeader(request)
    const secure = request.headers.origin?.startsWith('https://') || (
      trustedProxies.matches(socketIp(request)) && request.headers['x-forwarded-proto'] === 'https'
    )
    if (path === '/api/login' && method === 'POST') {
      const { password } = await readObject(request)
      const ip = requestIp(request, trustedProxies)?.address ?? socketIp(request)?.address ?? 'unknown'
      auth.login(request, response, { password, ip, secure })
      return json(response, 200, { ok: true })
    }
    auth.requireSession(request)
    if (path === '/api/logout' && method === 'POST') {
      auth.logout(request, response, secure)
      return json(response, 200, { ok: true })
    }
    if (path === '/api/relays') {
      if (method === 'GET') return json(response, 200, {
        relays: store.list(),
        publicBaseUrl: config.publicBaseUrl ?? '',
        clientIp: requestIp(request, trustedProxies)?.address ?? null,
      })
      if (method === 'POST') {
        const changes = relayChanges(await readObject(request), true)
        return json(response, 201, { relay: store.create(changes) })
      }
    }

    const match = adminRelayPath.exec(path)
    if (match) {
      const [, id, section] = match
      if (section === 'signing') return handleSigning(request, response, id)
      if (section === 'test' && method === 'POST') {
        const row = store.byId(id)
        if (!row) throw new HttpError(404, '这个中转地址已不存在。')
        const message = textMessage(`「${row.name}」的飞书中转测试消息。`)
        return json(response, 200, await deliver(store.credentials(row), message, fetchWebhook))
      }
      if (!section && method === 'PATCH') {
        const relay = store.update(id, relayChanges(await readObject(request)))
        if (!relay) throw new HttpError(404, '这个中转地址已不存在。')
        return json(response, 200, { relay })
      }
      if (!section && method === 'DELETE') {
        if (!store.remove(id)) throw new HttpError(404, '这个中转地址已不存在。')
        return json(response, 200, { ok: true })
      }
    }
    throw new HttpError(404, '未找到这个接口。')
  }

  function permittedRelay(request, token) {
    const row = store.byToken(token)
    if (!row) throw new HttpError(404, '这个中转地址不存在。')
    const rules = JSON.parse(row.allowlist)
    if (rules.length && !compileIpRules(rules).matches(requestIp(request, trustedProxies))) {
      throw new HttpError(403, '请求来源不在 IP 白名单内。')
    }
    return row
  }

  async function handle(request, response) {
    const path = request.url.split('?', 1)[0]
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")

    try {
      if (path.startsWith('/api/')) return await handleAdmin(request, response, path)
      const hook = hookPath.exec(path)
      if (hook) {
        if (request.method !== 'POST') {
          response.setHeader('Allow', 'POST')
          throw new HttpError(405, '中转地址仅接收 POST 请求。')
        }
        permittedRelay(request, hook[1])
        const body = await readMessageBody(request)
        const row = permittedRelay(request, hook[1])
        const message = parseMessage(body, store.signing.acceptedSecrets(row.id))
        return json(response, 200, await deliver(store.credentials(row), message, fetchWebhook))
      }
      const asset = assets.get(path)
      if (asset && (request.method === 'GET' || request.method === 'HEAD')) {
        response.writeHead(200, { 'Content-Type': `${asset.type}; charset=utf-8` })
        return response.end(request.method === 'HEAD' ? undefined : asset.body)
      }
      throw new HttpError(404, '未找到这个地址。')
    } catch (error) {
      if (response.destroyed) return
      if (!request.complete) response.setHeader('Connection', 'close')
      if (error instanceof HttpError) {
        json(response, error.status, { code: error.status, msg: error.message, ...error.details })
      } else {
        console.error('处理请求时发生内部错误。', error.name)
        json(response, 500, { code: 500, msg: '中转服务暂时无法处理请求。' })
      }
      request.resume()
    }
  }

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 20_000 }, handle)
  server.on('close', () => {
    auth.close()
    store.close()
  })
  return server
}

function configFromEnv() {
  if (existsSync('.env')) process.loadEnvFile('.env')
  const env = process.env
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12) {
    throw new Error('请在 .env 中设置至少 12 个字符的 ADMIN_PASSWORD。')
  }
  const port = Number(env.PORT || '8787')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须在 1 到 65535 之间。')

  let publicBaseUrl = ''
  if (env.PUBLIC_BASE_URL) {
    const url = URL.parse(env.PUBLIC_BASE_URL)
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' ||
        url.username || url.password || url.search || url.hash) {
      throw new Error('PUBLIC_BASE_URL 必须是 HTTP 或 HTTPS 的域名或 IP，可包含端口。')
    }
    publicBaseUrl = url.origin
  }
  return {
    password: env.ADMIN_PASSWORD,
    host: env.HOST || '127.0.0.1',
    port,
    dataDir: resolve(env.DATA_DIR || './data'),
    publicBaseUrl,
    trustedProxyCidrs: ipEntries(env.TRUSTED_PROXY_CIDRS ?? ''),
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.umask(0o077)
    const config = configFromEnv()
    const server = createRelayServer(config)
    server.on('error', (error) => {
      console.error('中转服务启动失败。', error.message)
      process.exitCode = 1
    })
    server.listen(config.port, config.host, () => {
      const host = config.host.includes(':') ? `[${config.host}]` : config.host
      console.log(`飞书中转台已启动，监听 http://${host}:${config.port}`)
    })
    process.once('SIGINT', () => server.close())
    process.once('SIGTERM', () => server.close())
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
