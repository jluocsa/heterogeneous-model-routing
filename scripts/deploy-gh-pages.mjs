import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST = path.join(ROOT, 'docs', '.vitepress', 'dist')
const RUN_PY = path.join(ROOT, 'scripts', 'run-python.mjs')

execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'check-sanitized.mjs')], { cwd: ROOT, stdio: 'inherit', windowsHide: true })
execFileSync(process.execPath, [RUN_PY, '-m', 'lab.render', '--check'], { cwd: ROOT, stdio: 'inherit', windowsHide: true })
execFileSync(process.execPath, [RUN_PY, '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py'], { cwd: ROOT, stdio: 'inherit', windowsHide: true })
execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'vitepress', 'bin', 'vitepress.js'), 'build', 'docs'], { cwd: ROOT, stdio: 'inherit', windowsHide: true })
execFileSync(process.execPath, [RUN_PY, path.join(ROOT, 'scripts', 'check-links.py')], { cwd: ROOT, stdio: 'inherit', windowsHide: true })

fs.writeFileSync(path.join(DIST, '.nojekyll'), '')

const remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim()
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmr-gh-pages-'))

try {
  fs.cpSync(DIST, tmpDir, { recursive: true })
  execFileSync('git', ['init', '-b', 'gh-pages'], { cwd: tmpDir, stdio: 'inherit', windowsHide: true })

  const ensureGitConfig = (key, fallback) => {
    try {
      const existing = execFileSync('git', ['config', '--get', key], {
        cwd: tmpDir,
        encoding: 'utf8',
        windowsHide: true,
      }).trim()
      if (existing) return
    } catch {}
    execFileSync('git', ['config', key, fallback], { cwd: tmpDir, stdio: 'inherit', windowsHide: true })
  }
  ensureGitConfig('user.name', 'github-actions[bot]')
  ensureGitConfig('user.email', '41898282+github-actions[bot]@users.noreply.github.com')

  execFileSync('git', ['add', '-A'], { cwd: tmpDir, stdio: 'inherit', windowsHide: true })
  execFileSync(
    'git',
    ['commit', '-m', 'Deploy Heterogeneous Multi-Model Routing on Azure to gh-pages\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>'],
    { cwd: tmpDir, stdio: 'inherit', windowsHide: true }
  )
  execFileSync('git', ['remote', 'add', 'origin', remoteUrl], { cwd: tmpDir, stdio: 'inherit', windowsHide: true })

  const pushEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim()
  if (token && /^https:\/\/github\.com\//i.test(remoteUrl)) {
    const basicAuth = Buffer.from(`x-access-token:${token}`).toString('base64')
    pushEnv.GIT_CONFIG_COUNT = '1'
    pushEnv.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader'
    pushEnv.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basicAuth}`
  }

  execFileSync('git', ['push', '-f', 'origin', 'gh-pages'], {
    cwd: tmpDir,
    env: pushEnv,
    stdio: 'inherit',
    windowsHide: true,
  })
  console.log('✅ Pushed static build + .nojekyll to origin/gh-pages')
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
