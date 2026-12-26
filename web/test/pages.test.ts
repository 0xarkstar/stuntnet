import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('keeps checks that fetch public ledger data outside the Pages dependency', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/engine.yml', import.meta.url), 'utf8')
  const jobs = Object.fromEntries(workflow.split(/^  (?=\w+:$)/m).slice(1).map(job => [job.split(':')[0], job]))
  expect(jobs.pages).toContain('needs: check')
  expect(jobs.check).toContain('npm run web-build')
  expect(jobs.check).not.toMatch(/npm run (core-test|rpc-test|accuracy|web-test|web-render)/)
  expect(jobs.check).toContain('--offline')
  for (const command of ['core-test', 'rpc-test', 'accuracy', 'web-test']) {
    expect(jobs.recorded).toContain('npm run ' + command)
  }
  expect(jobs.live).toContain('npm run web-render')
})
