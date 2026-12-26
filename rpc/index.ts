import { parseArgs } from 'node:util'
import { createSession } from '@stuntnet/core'
import { checkHost, listen } from './server.ts'
import { passphrase } from './service.ts'

const { values } = parseArgs({ options: { host: { type: 'string' }, port: { type: 'string' } } })
checkHost(values.host ?? process.env.HOST)
const port = Number(values.port ?? process.env.PORT ?? 8545)
const server = listen(await createSession({ passphrase }), port)
server.on('listening', () => console.log(`Stuntnet listening at http://127.0.0.1:${port}`))
