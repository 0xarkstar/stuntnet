import { hash } from '@stellar/stellar-sdk'
import type { FunctionSpec, Trial } from '@stuntnet/core'
import { wasmFunctions } from '../../core/report.ts'
import { base64 } from '../../core/state.ts'
import { InputError } from '../../core/types.ts'

export interface Version { number: number, title: string, functions: FunctionSpec[] }

function changes(functions: FunctionSpec[], previous?: Version) {
  if (!functions.length) return previous ? 'Updated contract' : 'Original contract'
  for (const fn of functions) {
    if (fn.name.startsWith('__')) continue
    const before = previous?.functions.find(f => f.name === fn.name)
    const names = fn.inputs.map(i => i.name)
    const added = names.filter(name => !before?.inputs.some(i => i.name === name))
    if (before && added.length) return fn.name + ' now also takes ' + new Intl.ListFormat('en').format(added)
    if (!before) return (previous ? 'Adds ' : '') + fn.name + '(' + names.join(', ') + ')'
    if (JSON.stringify(before) !== JSON.stringify(fn)) return fn.name + ' signature changed'
  }
  const removed = previous?.functions.find(f => !functions.some(fn => fn.name === f.name))
  return removed ? 'Removes ' + removed.name : previous ? 'Same function signatures' : 'Original contract'
}

// Run in the worker (or at build time for the start strip). Shared reports
// can omit inspections, so read signatures from the deployed bytes.
export function versions(steps: Trial[]) {
  const files = new Map<string, Version>()
  const byHash = new Map<string, Version>()
  let previous: Version | undefined
  for (const { input, outcome, label } of steps) {
    if (input.kind !== 'deploy' || outcome.status !== 'accepted' || typeof outcome.value !== 'string') continue
    const existing = files.get(input.wasm)
    if (existing) {
      if (label && !existing.title.startsWith('Agent · ')) existing.title = 'Agent · ' + label
      continue
    }
    const bytes = Uint8Array.from(atob(input.wasm), c => c.charCodeAt(0))
    const key = base64(hash(bytes))
    let version = byHash.get(key)
    if (!version) {
      let functions: FunctionSpec[] = []
      try {
        functions = wasmFunctions(bytes)
      } catch (e) {
        // An unreadable spec must not prevent reviewing the recorded outcomes.
        if (!(e instanceof InputError)) throw e
      }
      version = { number: byHash.size + 1, functions, title: changes(functions, previous) }
      previous = version
      byHash.set(key, version)
    }
    if (label) version.title = 'Agent · ' + label
    files.set(input.wasm, version)
  }
  return files
}
