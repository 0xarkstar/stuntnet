import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { nativeToScVal, StrKey } from '@stellar/stellar-sdk'
import { fixture, user } from './fixture.ts'
import { soroswap } from '../known.ts'

const wasm = readFileSync(new URL('./add.wasm', import.meta.url))

test.each([user, soroswap])('deploy and invoke from %s', async as => {
  const session = await fixture()
  const contract = await session.deploy({ wasm, as })
  expect(StrKey.isValidContract(contract)).toBe(true)
  expect(session.history).toEqual([{ kind: 'deploy', contract, as }])
  expect((await session.spec(contract))[0].name).toBe('add')
  const input = { contract, fn: 'add', args: [20, 22], as }
  expect((await session.preview(input)).value).toBe(42)
  session.undo()
  await expect(session.spec(contract)).rejects.toThrow()
})

test('failed upload and failed creation do not commit', async () => {
  const session = await fixture()
  await expect(session.deploy({ wasm: wasm.slice(0, 10), as: user })).rejects.toThrow()
  const constructorArgs = [nativeToScVal(1, { type: 'i32' })]
  await expect(session.deploy({ wasm, as: user, constructorArgs })).rejects.toThrow()
  expect(session.history).toEqual([])
})
