import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

process.chdir(join(import.meta.dirname, '..'))

// Collect notices from the packages esbuild reads, including nested dependencies.
function notices(inputs) {
  const packages = new Set()
  for (const file of Object.keys(inputs)) {
    const dir = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]
    if (dir) packages.add(dir)
  }
  let text = ''
  for (const dir of [...packages].sort()) {
    const { name, version, license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    text += `\n${name} ${version} (${license})\n`
    for (const file of readdirSync(dir).sort()) {
      if (/^(licen[cs]e|notice|copying)/i.test(file)) text += readFileSync(join(dir, file), 'utf8') + '\n'
    }
  }
  return text
}

const stage = mkdtempSync(join(tmpdir(), 'stuntnet-'))
try {
  const bin = 'bin/stuntnet.mjs'
  const { metafile } = await build({
    absWorkingDir: process.cwd(), entryPoints: ['mcp/index.ts'], outfile: join(stage, bin),
    bundle: true, platform: 'node', target: 'node22', format: 'esm', minify: true, metafile: true,
    banner: { js: '#!/usr/bin/env node' }
  })
  chmodSync(join(stage, bin), 0o755)
  mkdirSync(join(stage, 'engine'))
  for (const file of ['engine/stuntnet.wasm', 'LICENSE', 'THIRD_PARTY_NOTICES']) copyFileSync(file, join(stage, file))
  writeFileSync(join(stage, 'mcp-notices.txt'), notices(metafile.inputs))
  const { version } = JSON.parse(readFileSync('mcp/package.json', 'utf8'))
  const { engines } = JSON.parse(readFileSync('package.json', 'utf8'))
  writeFileSync(join(stage, 'package.json'), JSON.stringify({
    name: 'stuntnet-mcp', version, private: true, license: 'Apache-2.0', bin, engines
  }))
  const file = execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--silent'], { cwd: stage, encoding: 'utf8' }).trim()
  mkdirSync('web/dist', { recursive: true })
  copyFileSync(join(stage, file), 'web/dist/mcp.tgz')
} finally {
  rmSync(stage, { recursive: true, force: true })
}
