import { expect, test, vi } from 'vitest'
import { xlm } from '../known.ts'
import { fixture, user } from './fixture.ts'

test('retries the host load after a transient compilation failure', async () => {
  const session = await fixture()
  const compile = vi.spyOn(WebAssembly, 'compile').mockRejectedValueOnce(Error('Load failed'))
  try {
    await expect(session.balance(xlm, user)).rejects.toThrow('Load failed')
    expect(await session.balance(xlm, user)).toBeGreaterThan(0n)
  } finally { compile.mockRestore() }
})
