export class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message)
    this.status = status
    this.details = details
  }
}

export function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(data))
}

export function mediaType(request) {
  return (request.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase()
}

export async function readBody(request, limit) {
  const encoding = request.headers['content-encoding']
  if (encoding && encoding.toLowerCase() !== 'identity') {
    throw new HttpError(415, '请发送未压缩的请求体。')
  }
  const tooLarge = new HttpError(413, '请求体超出大小限制。')
  if (Number(request.headers['content-length']) > limit) throw tooLarge

  const chunks = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) throw tooLarge
    chunks.push(chunk)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length))
  } catch {
    throw new HttpError(400, '请求体必须使用 UTF-8 编码。')
  }
}

export function parseJson(body) {
  try {
    return JSON.parse(body)
  } catch {
    throw new HttpError(400, '请求体不是有效的 JSON。')
  }
}

export async function readObject(request) {
  if (mediaType(request) !== 'application/json') {
    throw new HttpError(415, '请使用 application/json。')
  }
  const value = parseJson(await readBody(request, 12 * 1024))
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, '请求体必须是 JSON 对象。')
  }
  return value
}
