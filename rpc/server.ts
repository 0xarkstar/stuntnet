import { createServer, type IncomingMessage } from 'node:http'
import { InputError, type Session } from '@stuntnet/core'
import { RpcError, service } from './service.ts'

const loopback = /^(127\.0\.0\.1|localhost)(:\d+)?$/

async function request(req: IncomingMessage) {
  const parts: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 2 * 1024 * 1024) throw new RpcError('Request exceeds 2 MiB', -32600)
    parts.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    throw new RpcError('Parse error', -32700)
  }
}

export function checkHost(host = '127.0.0.1') {
  if (host !== '127.0.0.1' && host !== 'localhost') throw Error('Only loopback binding is supported')
}

export function listen(session: Session, port = 8545) {
  const dispatch = service(session)
  let pending = Promise.resolve()
  const server = createServer(async (req, res) => {
    const { origin, host } = req.headers
    if (!loopback.test(host ?? '') || (origin && !loopback.test(origin.replace(/^https?:\/\//, '')))) {
      res.writeHead(403).end()
      return
    }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Client-Name, X-Client-Version')
      res.setHeader('Access-Control-Allow-Methods', 'POST')
      res.setHeader('Vary', 'Origin')
    }
    if (req.method === 'OPTIONS') return void res.writeHead(204).end()
    if (req.method !== 'POST') return void res.writeHead(405).end()
    res.setHeader('Content-Type', 'application/json')
    let id: string | number | null = null
    try {
      const body = await request(req)
      if (body?.jsonrpc !== '2.0' || typeof body.method !== 'string'
        || !['string', 'number'].includes(typeof body.id)) throw new RpcError('Invalid request', -32600)
      id = body.id
      const params = body.params ?? {}
      if (typeof params !== 'object' || (Array.isArray(params) && params.length)) {
        throw new RpcError('Expected named parameters')
      }
      // A query must never see a partially applied send or reset.
      const run = pending.then(() => dispatch(body.method, params))
      pending = run.then(() => {}, () => {})
      const result = await run
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    } catch (err) {
      const { code, message } = err instanceof RpcError ? err
        : new RpcError(err instanceof InputError ? err.message : 'Invalid parameters or unavailable ledger data')
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }))
    }
  })
  return server.listen(port, '127.0.0.1')
}
