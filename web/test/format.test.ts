import { expect, it } from 'vitest'
import { user } from '../../core/test/fixture.ts'
import { amount, rate, short, trouble } from '../../shared/format.ts'

it('writes numbers and failures for people', () => {
  expect(amount(71965351832333n)).toBe('7,196,535.18')
  expect(amount(71965351832333n, 0)).toBe('7,196,535')
  expect(rate(85847236n)).toBe('8.58')
  expect(rate(2n)).toBe('0.0000002')
  expect(short(user)).toBe('GDPK…XSQX')
  expect(trouble(Object.assign(Error('RPC rate limit (429)'), { name: 'RpcUnavailable' }))).toContain('limiting')
})
