#!/usr/bin/env node
/**
 * Configures local git `core.hooksPath = .githooks` so `git push` automatically
 * routes commits through Pull Requests, ARB review, approval, squash-merge & Pages deploy.
 * Safely no-ops inside CI runners or non-git tarballs.
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = path.resolve(fileURLToPath(import.meta.url))
const ROOT = path.resolve(path.dirname(SELF), '..')

function main() {
  if (process.env.CI === '1' || process.env.GITHUB_ACTIONS === 'true') {
    return
  }

  const hooksDir = path.join(ROOT, '.githooks')
  const prePush = path.join(hooksDir, 'pre-push')
  if (!fs.existsSync(prePush)) {
    return
  }

  const inGit = spawnSync('git', ['-C', ROOT, 'rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (inGit.status !== 0) {
    return
  }

  const res = spawnSync('git', ['-C', ROOT, 'config', 'core.hooksPath', '.githooks'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (res.status !== 0) {
    throw new Error(`Failed setting core.hooksPath: ${(res.stderr || '').trim()}`)
  }

  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(prePush, 0o755)
    } catch {}
  }

  console.log('✅ Configured local git hooks (`core.hooksPath = .githooks`) for automatic PR creation on `git push`.')
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  try {
    main()
  } catch (err) {
    console.error(`❌ install-hooks failed: ${err.message}`)
    process.exit(1)
  }
}
