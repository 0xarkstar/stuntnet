import { readFileSync } from 'node:fs'
import { brotliDecompressSync } from 'node:zlib'
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk'
import { expect, test } from 'vitest'
import { DeploymentError, soroswap, usdc, xlm } from '../index.ts'
import { networkSettings } from '../state.ts'
import { fixture, user } from './fixture.ts'

// repeat(target, function, args) calls the host's d._ 80 times and returns
// the last result. Its own spec names error 8 Paused, unlike the token.
const wasm = readFileSync(new URL('./repeat.wasm', import.meta.url))
const address = (id: string) => new Address(id).toScVal()

async function repeat(target: string, fn: string, args: xdr.ScVal[]) {
  const file = readFileSync(new URL('../../accuracy/budget.json.br', import.meta.url))
  const { settings } = JSON.parse(brotliDecompressSync(file).toString())
  const { budget } = await networkSettings(async () => settings)
  const session = await fixture(undefined, budget)
  const contract = await session.deploy({ wasm, as: user })
  return session.preview({
    contract, fn: 'repeat', as: user,
    args: [address(target), xdr.ScVal.scvSymbol(fn), xdr.ScVal.scvVec(args)]
  })
}

test('does not give a nested asset error the name from the caller', async () => {
  const failed = await repeat(xlm, 'transfer', [address(user), address(soroswap), nativeToScVal(-1n, { type: 'i128' })])
  expect(failed.error).toBe('Error(Contract, #8)')
  expect(failed.errorName).toBeUndefined()
  expect(failed.errorContract).toBe(xlm)
})

test('names a nested error from the router spec', async () => {
  const failed = await repeat(soroswap, 'swap_exact_tokens_for_tokens', [
    nativeToScVal(1n, { type: 'i128' }), nativeToScVal(1n, { type: 'i128' }),
    xdr.ScVal.scvVec([address(usdc), address(xlm)]), address(user), xdr.ScVal.scvU64(0n)
  ])
  expect(failed.error).toBe('Error(Contract, #503)')
  expect(failed.errorName).toBe('RouterDeadlineExpired')
  expect(failed.errorContract).toBe(soroswap)
})

test('records 80 nested router calls within the network transaction budget', async () => {
  const result = await repeat(soroswap, 'get_factory', [])
  expect(result.error).toBeUndefined()
  const calls = result.diagnostics.filter(raw => {
    const [tag, , fn] = xdr.DiagnosticEvent.fromXDR(raw, 'base64').event.body.v0.topics
    return tag?.type === 'scvSymbol' && tag.sym.toString() === 'fn_call' &&
      fn?.type === 'scvSymbol' && fn.sym.toString() === 'get_factory'
  })
  expect(calls).toHaveLength(80)
  expect(result.value).toBe('CA4HEQTL2WPEUYKYKCDOHCDNIV4QHNJ7EL4J4NQ6VADP7SYHVRYZ7AW2')
})

const nested = readFileSync(new URL('./nested.wasm', import.meta.url))

test('attributes the returned code to the caller after it caught a different asset error', async () => {
  const session = await fixture()
  const contract = await session.deploy({ wasm: nested, as: user, constructorArgs: [xlm, 'ok'] })
  const failed = await session.call({ contract, fn: 'caught', as: user, args: [xlm] })
  expect(failed.error).toBe('Error(Contract, #10)')
  expect(failed.errorContract).toBe(contract)
  expect(failed.errorName).toBe('RequestTimedOut')
})

test('does not name a nested asset error from the constructor spec', async () => {
  const session = await fixture()
  await expect(session.deploy({ wasm: nested, as: user, constructorArgs: [xlm, 'pass'] }))
    .rejects.toMatchObject({ name: 'Error', message: 'Error(Contract, #8)', errorContract: xlm, errorName: undefined })
  expect(session.history).toEqual([])
})

test('labels a constructor error from the staged spec after a caught failure', async () => {
  const session = await fixture()
  const failure = await session.deploy({ wasm: nested, as: user, constructorArgs: [xlm, 'catch'] })
    .catch(error => error)
  expect(failure).toBeInstanceOf(DeploymentError)
  expect(failure.name).toBe('Error')
  expect(failure.message).toBe('RequestTimedOut Error(Contract, #10)')
  expect(failure.errorName).toBe('RequestTimedOut')
  expect(failure.contract).toMatch(/^C/)
  expect(failure.errorContract).toBe(failure.contract)
})

test('preserves a constructor budget error as a host failure', async () => {
  const session = await fixture()
  await expect(session.deploy({ wasm: nested, as: user, constructorArgs: [xlm, 'budget'] }))
    .rejects.toMatchObject({ name: 'Error', message: expect.stringContaining('Error(Budget') })
})
