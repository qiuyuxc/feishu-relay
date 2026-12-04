import { createHmac, timingSafeEqual } from 'node:crypto'
import { HttpError, mediaType, parseJson, readBody } from './http.js'

const maxMessageBytes = 20 * 1024
const webhookPattern = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[\w-]{1,200}$/
const feishuErrors = {
  11232: '飞书限流，请稍后再试。',
  19021: '飞书签名校验失败，请检查签名密钥和服务器时间。',
  19022: '飞书拒绝了中转服务器的出口 IP。',
  19024: '消息缺少飞书机器人要求的关键词。',
  9499: '飞书拒绝了消息格式，请检查请求内容。',
}

export function validateWebhook(value) {
  if (typeof value !== 'string' || !webhookPattern.test(value.trim())) {
    throw new HttpError(400, '请填写飞书自定义机器人的 HTTPS Webhook 地址。')
  }
  return value.trim()
}

export function textMessage(text) {
  if (!text.trim()) throw new HttpError(400, '消息内容不能为空。')
  return { msg_type: 'text', content: { text } }
}

function jsonMessage(body, original) {
  if (typeof body === 'string') return textMessage(body)
  if (body && typeof body === 'object' && Object.hasOwn(body, 'msg_type')) {
    if (typeof body.msg_type !== 'string' || !body.msg_type.trim()) {
      throw new HttpError(400, 'msg_type 必须是非空字符串。')
    }
    return body
  }
  if (body && typeof body.text === 'string' && Object.keys(body).length === 1) {
    return textMessage(body.text)
  }
  try {
    return textMessage(original === undefined ? JSON.stringify(body) : original.trim())
  } catch (error) {
    if (error instanceof RangeError) throw new HttpError(400, '消息的 JSON 嵌套层级过深。')
    throw error
  }
}

export async function readMessageBody(request) {
  const type = mediaType(request)
  const isJson = type === 'application/json' || type.endsWith('+json')
  if (!isJson && type && type !== 'text/plain') {
    throw new HttpError(415, '请发送 JSON 或 text/plain 文本。')
  }
  return { body: await readBody(request, maxMessageBytes), type, isJson }
}

function signFeishu(timestamp, secret) {
  return createHmac('sha256', `${timestamp}\n${secret}`).digest('base64')
}

function hasFeishuSignature(payload) {
  const { timestamp, sign } = payload ?? {}
  return (typeof timestamp === 'string' || typeof timestamp === 'number') &&
    /^(0|[1-9]\d{0,11})$/.test(String(timestamp)) &&
    typeof sign === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(sign)
}

function validInboundSignature({ timestamp, sign }, secrets) {
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 3600) return false
  const given = Buffer.from(sign)
  return secrets.some((secret) => timingSafeEqual(given, Buffer.from(signFeishu(timestamp, secret))))
}

function inboundJsonMessage(payload, original, secrets) {
  const signed = hasFeishuSignature(payload)
  if (secrets.length && (!signed || !validInboundSignature(payload, secrets))) {
    throw new HttpError(401, '中转签名缺失、无效或已过期。')
  }
  if (!signed) return jsonMessage(payload, original)
  const { timestamp, sign, ...message } = payload
  return jsonMessage(message)
}

export function parseMessage({ body, type, isJson }, inboundSecrets) {
  if (inboundSecrets.length && type && !isJson) throw new HttpError(401, '此中转要求带签名的 JSON 请求。')
  if (isJson || inboundSecrets.length) return inboundJsonMessage(parseJson(body), body, inboundSecrets)
  if (!type && ['{', '[', '"'].includes(body.trimStart()[0])) {
    let parsed
    try {
      parsed = JSON.parse(body)
    } catch {
      return textMessage(body)
    }
    return inboundJsonMessage(parsed, body, inboundSecrets)
  }
  return textMessage(body)
}

export function signedPayload(message, secret, timestamp = String(Math.floor(Date.now() / 1000))) {
  const sign = signFeishu(timestamp, secret)
  return JSON.stringify({ ...message, timestamp, sign })
}

export async function deliver(credentials, message, fetchWebhook) {
  let body
  try {
    if (credentials.secret) {
      body = signedPayload(message, credentials.secret)
    } else {
      const { timestamp, sign, ...unsigned } = message
      body = JSON.stringify(unsigned)
    }
  } catch (error) {
    if (error instanceof RangeError) throw new HttpError(400, '消息的 JSON 嵌套层级过深。')
    throw error
  }
  if (Buffer.byteLength(body) > maxMessageBytes) {
    throw new HttpError(413, '发送给飞书的消息超过 20 KB。')
  }

  let response
  let result
  try {
    response = await fetchWebhook(credentials.webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
    })
    result = await response.json()
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw new HttpError(504, '飞书响应超时。')
    }
    throw new HttpError(502, '无法从飞书取得有效响应。')
  }

  const code = result?.code ?? result?.StatusCode
  if (response.ok && code === 0) {
    return { code: 0, msg: 'success', StatusCode: 0, StatusMessage: 'success' }
  }
  const status = code === 11232 || response.status === 429 ? 429 : 502
  const details = Number.isInteger(code) ? { upstreamCode: code } : {}
  throw new HttpError(status, feishuErrors[details.upstreamCode] ?? '飞书未接受该消息，请检查机器人配置。', details)
}
