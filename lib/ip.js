import { BlockList, isIP } from 'node:net'

function parseAddress(input) {
  if (!input || input.includes('%')) return null
  const version = isIP(input)
  if (version === 4) return { address: input, family: 'ipv4' }
  if (version !== 6) return null

  const address = new URL(`http://[${input}]`).hostname.slice(1, -1)
  const mapped = /^::ffff:([a-f\d]+):([a-f\d]+)$/.exec(address)
  if (!mapped) return { address, family: 'ipv6' }
  const high = Number.parseInt(mapped[1], 16)
  const low = Number.parseInt(mapped[2], 16)
  return { address: [high >> 8, high & 255, low >> 8, low & 255].join('.'), family: 'ipv4', mapped: true }
}

export function compileIpRules(entries) {
  const ipv4 = new BlockList()
  const ipv6 = new BlockList()
  const normalized = new Set()

  for (const entry of entries) {
    const [raw, mask, extra] = entry.split('/')
    const ip = parseAddress(raw)
    if (!ip || extra !== undefined || (mask !== undefined && !/^\d{1,3}$/.test(mask))) {
      throw new Error(`无效的 IP 或网段「${entry}」。`)
    }
    const list = ip.family === 'ipv4' ? ipv4 : ipv6
    if (mask === undefined) {
      list.addAddress(ip.address, ip.family)
      normalized.add(ip.address)
      continue
    }
    const prefix = Number(mask) - (ip.mapped ? 96 : 0)
    const max = ip.family === 'ipv4' ? 32 : 128
    if (prefix < 0 || prefix > max) throw new Error(`无效的网段前缀「${entry}」。`)
    list.addSubnet(ip.address, prefix, ip.family)
    normalized.add(`${ip.address}/${prefix}`)
  }

  return {
    entries: [...normalized],
    matches(ip) {
      if (!ip) return false
      const list = ip.family === 'ipv4' ? ipv4 : ipv6
      return list.check(ip.address, ip.family)
    },
  }
}

export function socketIp(request) {
  return parseAddress(request.socket.remoteAddress)
}

export function requestIp(request, trustedProxies) {
  const peer = socketIp(request)
  if (!trustedProxies.matches(peer)) return peer

  const forwarded = request.headers['x-forwarded-for']
  if (typeof forwarded !== 'string' || !forwarded) return null
  const chain = forwarded.split(',')
  for (let index = chain.length - 1; index >= 0; index--) {
    const ip = parseAddress(chain[index].trim())
    if (!ip || !trustedProxies.matches(ip)) return ip
  }
  return null
}
