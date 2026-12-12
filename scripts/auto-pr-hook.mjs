#!/usr/bin/env node
/**
 * Heterogeneous Multi-Model Routing on Azure â€” Automatic Zero-Step Git `pre-push` PR Hook
 *
 * Installed via `npm run hooks:install` (or automatically on `npm install` via `prepare`).
 *
 * Behavior:
 *   1. Escape hatches: skips immediately when `BYPASS_PR_HOOK=1`, `CI=1`, pushing tags,
 *      branch deletes, `gh-pages`, `improve/auto-*`, or non-`origin` remotes.
 *   2. Direct `git push` on `main`: runs local sanitization check, automatically redirects
 *      commits onto a `ship/<slug>-<stamp>` branch, pushes it, opens a Pull Request authored
 *      by your GitHub user, resets clean local `main` back to `origin/main`, and cancels the
 *      raw direct push so GitHub Actions verifies, ARB-approves, squash-merges & deploys Pages.
 *   3. Normal `git push` on any feature branch: runs local sanitization check, ensures the
 *      branch is pushed, automatically opens a Pull Request if none is open yet, and exits 0.
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPrBody, slugifyBranch } from './ship-pr.mjs'

const SELF = path.resolve(fileURLToPath(import.meta.url))
const ROOT = path.resolve(path.dirname(SELF), '..')
const ZERO_SHA = '0000000000000000000000000000000000000000'

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function getHookLogPath() {
  const res = spawnSync('git', ['-C', ROOT, 'rev-parse', '--absolute-git-dir'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  const gitDir = res.status === 0 ? res.stdout.trim() : path.join(ROOT, '.git')
  return path.join(gitDir, 'auto-pr-hook.log')
}

function hookLog(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`
  try {
    fs.appendFileSync(getHookLogPath(), `${line}\n`, 'utf8')
  } catch {}
}

function runCmd(cmd, args, { cwd = ROOT, env = process.env, allowFail = false, inherit = false, timeout = 300000 } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe',
    timeout,
    windowsHide: true,
    maxBuffer: 25 * 1024 * 1024,
  })
  if (res.error && !allowFail) throw res.error
  if (res.status !== 0 && !allowFail) {
    throw new Error(`${cmd} ${args.join(' ')} exited ${res.status}: ${(res.stderr || res.stdout || '').trim().slice(0, 600)}`)
  }
  return res
}

function resolveRepoSlug() {
  const res = runCmd('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], { allowFail: true })
  if (res.status === 0 && res.stdout.trim()) return res.stdout.trim()
  const remote = runCmd('git', ['remote', 'get-url', 'origin'], { allowFail: true }).stdout.trim()
  const m = remote.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i)
  return m ? m[1] : 'jluocsa/heterogeneous-model-routing'
}

export function isActionsRunnerBlocked(runs, jobsForLatest = []) {
  if (!Array.isArray(runs) || runs.length === 0) return false
  const latest = runs[0]
  if (String(latest.status || '').toLowerCase() !== 'completed') return false
  if (String(latest.conclusion || '').toLowerCase() !== 'failure') return false
  // Billing lock / runner startup block fails immediately with zero executed steps across failed jobs.
  const failedJobs = (jobsForLatest || []).filter(j => String(j.conclusion || '').toLowerCase() === 'failure')
  return failedJobs.length > 0 && failedJobs.every(j => !Array.isArray(j.steps) || j.steps.length === 0)
}

function formatStamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export function parsePrePushStdin(stdinText) {
  const updates = []
  for (const rawLine of String(stdinText || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const parts = line.split(/\s+/)
    if (parts.length < 4) continue
    updates.push({
      localRef: parts[0],
      localSha: parts[1],
      remoteRef: parts[2],
      remoteSha: parts[3],
    })
  }
  return updates
}

export function classifyPrePushAction(update, remoteName = 'origin', env = process.env) {
  if (env.BYPASS_PR_HOOK === '1' || env.CI === '1') {
    return { action: 'pass', reason: 'bypassed via env' }
  }
  if (remoteName !== 'origin') {
    return { action: 'pass', reason: `non-origin remote (${remoteName})` }
  }
  if (!update || update.localSha === ZERO_SHA || !update.localRef.startsWith('refs/heads/')) {
    return { action: 'pass', reason: 'delete or non-branch ref' }
  }
  const branch = update.localRef.slice('refs/heads/'.length)
  if (branch === 'gh-pages' || branch.startsWith('improve/auto-')) {
    return { action: 'pass', reason: `managed branch (${branch})` }
  }
  if (update.remoteRef === 'refs/heads/main') {
    return { action: 'redirect-main-to-pr', branch }
  }
  return { action: 'ensure-feature-pr', branch }
}

function runSanitizeCheck(commitSha = '') {
  if (!commitSha || commitSha === ZERO_SHA) {
    runCmd(process.execPath, [path.join(ROOT, 'scripts', 'check-sanitized.mjs')], { inherit: true })
    return
  }
  // Check the exact immutable commit being pushed (in a short-lived detached worktree if tree is dirty).
  const headSha = runCmd('git', ['rev-parse', 'HEAD'], { allowFail: true }).stdout.trim()
  const dirty = runCmd('git', ['status', '--porcelain'], { allowFail: true }).stdout.trim()
  if (headSha === commitSha && !dirty) {
    runCmd(process.execPath, [path.join(ROOT, 'scripts', 'check-sanitized.mjs')], { inherit: true })
    return
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'san-check-'))
  try {
    runCmd('git', ['worktree', 'add', '--detach', tmpDir, commitSha])
    const localSan = path.join(ROOT, '.sanitize-local.txt')
    if (fs.existsSync(localSan)) fs.copyFileSync(localSan, path.join(tmpDir, '.sanitize-local.txt'))
    // Copy trusted sanitizer into tmpDir/scripts so import.meta.url scans tmpDir (exact immutable commit) using trusted rules.
    const tmpScripts = path.join(tmpDir, 'scripts')
    fs.mkdirSync(tmpScripts, { recursive: true })
    const trustedCopy = path.join(tmpScripts, '.check-sanitized-trusted.mjs')
    fs.copyFileSync(path.join(ROOT, 'scripts', 'check-sanitized.mjs'), trustedCopy)
    try {
      runCmd(process.execPath, [trustedCopy], { cwd: tmpDir, inherit: true })
    } finally {
      fs.rmSync(trustedCopy, { force: true })
    }
  } finally {
    runCmd('git', ['worktree', 'remove', '--force', tmpDir], { allowFail: true })
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

function hasOpenPr(branch) {
  const res = runCmd('gh', ['pr', 'view', branch, '--json', 'state,url,number'], { allowFail: true })
  if (res.status !== 0 || !res.stdout.trim()) return null
  try {
    const pr = JSON.parse(res.stdout)
    if (String(pr.state || '').toUpperCase() === 'OPEN') return pr
  } catch {}
  return null
}

function openPrForBranch(branch, title) {
  const changedFiles = runCmd('git', ['diff', '--name-only', `origin/main...${branch}`], { allowFail: true })
    .stdout.split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)

  const body = buildPrBody({
    title,
    branch,
    changedFiles,
    noAutoMerge: false,
    draft: false,
  })
  const created = runCmd(
    'gh',
    ['pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body', body],
    { allowFail: true }
  )
  if (created.status !== 0) {
    throw new Error(`gh pr create failed: ${(created.stderr || created.stdout || '').trim()}`)
  }
  return created.stdout.trim()
}

function runSelfTest() {
  const parsed = parsePrePushStdin(
    'refs/heads/main 1111111111111111111111111111111111111111 refs/heads/main 2222222222222222222222222222222222222222\n'
  )
  if (parsed.length !== 1 || parsed[0].localRef !== 'refs/heads/main') {
    throw new Error(`Failed parsing pre-push stdin: ${JSON.stringify(parsed)}`)
  }

  const mainAct = classifyPrePushAction(parsed[0], 'origin', {})
  if (mainAct.action !== 'redirect-main-to-pr') {
    throw new Error(`Expected redirect-main-to-pr, got ${JSON.stringify(mainAct)}`)
  }

  const bypassAct = classifyPrePushAction(parsed[0], 'origin', { BYPASS_PR_HOOK: '1' })
  if (bypassAct.action !== 'pass') {
    throw new Error(`Expected pass when BYPASS_PR_HOOK=1, got ${JSON.stringify(bypassAct)}`)
  }

  const pagesAct = classifyPrePushAction(
    { localRef: 'refs/heads/gh-pages', localSha: 'aaaa', remoteRef: 'refs/heads/gh-pages', remoteSha: 'bbbb' },
    'origin',
    {}
  )
  if (pagesAct.action !== 'pass') {
    throw new Error(`Expected pass for gh-pages, got ${JSON.stringify(pagesAct)}`)
  }

  const featAct = classifyPrePushAction(
    { localRef: 'refs/heads/feat/badge', localSha: 'aaaa', remoteRef: 'refs/heads/feat/badge', remoteSha: ZERO_SHA },
    'origin',
    {}
  )
  if (featAct.action !== 'ensure-feature-pr' || featAct.branch !== 'feat/badge') {
    throw new Error(`Expected ensure-feature-pr, got ${JSON.stringify(featAct)}`)
  }

  const deleteAct = classifyPrePushAction(
    { localRef: '(delete)', localSha: ZERO_SHA, remoteRef: 'refs/heads/old', remoteSha: 'aaaa' },
    'origin',
    {}
  )
  if (deleteAct.action !== 'pass') {
    throw new Error(`Expected pass for delete ref, got ${JSON.stringify(deleteAct)}`)
  }

  if (!isActionsRunnerBlocked([{ status: 'completed', conclusion: 'failure' }], [{ conclusion: 'failure', steps: [] }])) {
    throw new Error('Expected zero-step Actions failure to be detected as runner-blocked')
  }
  if (isActionsRunnerBlocked([{ status: 'completed', conclusion: 'failure' }], [{ conclusion: 'failure', steps: [{ name: 'verify' }] }])) {
    throw new Error('Real test failure with executed steps must NOT be treated as runner-blocked')
  }

  console.log('✅ auto-pr-hook.mjs self-test PASSED (pre-push stdin parser, main redirect, feature auto-PR, runner-block detector & bypass guards verified).')
}

function spawnDetachedWorker(args) {
  const child = spawn(process.execPath, [SELF, ...args], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, BYPASS_PR_HOOK: '1' },
  })
  child.unref()
}

function runLocalFallbackReviewAndMerge(prNumber, branch) {
  const repoSlug = resolveRepoSlug()
  hookLog(`Running local fallback verify + ARB review + squash-merge + Pages deploy for PR #${prNumber} (${branch})...`)

  const prMetaRes = runCmd(
    'gh',
    ['pr', 'view', String(prNumber), '-R', repoSlug, '--json', 'state,headRefOid,baseRefName'],
    { allowFail: true }
  )
  if (prMetaRes.status !== 0 || !prMetaRes.stdout.trim()) {
    hookLog(`Could not read PR #${prNumber} metadata for local fallback.`)
    return
  }
  const prMeta = JSON.parse(prMetaRes.stdout)
  if (String(prMeta.state || '').toUpperCase() !== 'OPEN' || !prMeta.headRefOid) {
    hookLog(`PR #${prNumber} is ${prMeta.state} or missing headRefOid; aborting fallback.`)
    return
  }

  const headSha = String(prMeta.headRefOid).trim()
  const baseRef = String(prMeta.baseRefName || 'main').trim()
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-fallback-'))
  const wtDir = path.join(tmpBase, 'wt')
  const wtModules = path.join(wtDir, 'node_modules')
  const rootModules = path.join(ROOT, 'node_modules')

  try {
    runCmd('git', ['fetch', 'origin', baseRef, branch], { allowFail: true })
    const baseSha = runCmd('git', ['rev-parse', `origin/${baseRef}`]).stdout.trim()
    // Pin BOTH immutable PR headSha and exact baseSha so verification, ARB review, and merge audit the same tree.
    runCmd('git', ['worktree', 'add', '--detach', wtDir, headSha])
    const mergeBase = runCmd('git', ['merge', '--no-edit', baseSha], { cwd: wtDir, allowFail: true })
    if (mergeBase.status !== 0) {
      runCmd('git', ['merge', '--abort'], { cwd: wtDir, allowFail: true })
      hookLog(`Local fallback aborted: PR #${prNumber} @ ${headSha.slice(0, 12)} has a merge conflict with ${baseSha.slice(0, 12)}.`)
      return
    }
    if (fs.existsSync(rootModules) && !fs.existsSync(wtModules)) {
      fs.symlinkSync(rootModules, wtModules, process.platform === 'win32' ? 'junction' : 'dir')
    }
    const localSan = path.join(ROOT, '.sanitize-local.txt')
    if (fs.existsSync(localSan)) {
      fs.copyFileSync(localSan, path.join(wtDir, '.sanitize-local.txt'))
    }

    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const verifyRes = spawnSync(npmCmd, ['run', 'verify'], {
      cwd: wtDir,
      encoding: 'utf8',
      timeout: 360000,
      windowsHide: true,
      shell: process.platform === 'win32',
    })
    if (verifyRes.status !== 0) {
      hookLog(`Local fallback verify FAILED for PR #${prNumber} @ ${headSha.slice(0, 12)}: ${(verifyRes.stderr || verifyRes.stdout || '').slice(-500)}`)
      return
    }
    const daemonRes = spawnSync(npmCmd, ['run', 'check:pr-agent'], {
      cwd: wtDir,
      encoding: 'utf8',
      timeout: 180000,
      windowsHide: true,
      shell: process.platform === 'win32',
    })
    if (daemonRes.status !== 0) {
      hookLog(`Local fallback check:pr-agent FAILED for PR #${prNumber} @ ${headSha.slice(0, 12)}: ${(daemonRes.stderr || daemonRes.stdout || '').slice(-500)}`)
      return
    }

    // Run reviewer script & rubric from trusted local ROOT (outside candidate wtDir), bound to exact headSha + baseSha.
    const reviewRes = runCmd(
      process.execPath,
      [
        path.join(ROOT, 'scripts', 'pr-agent-review.mjs'),
        '--pr',
        String(prNumber),
        '--expected-head',
        headSha,
        '--expected-base-sha',
        baseSha,
        '--candidate-dir',
        wtDir,
        '--rubric-dir',
        ROOT,
      ],
      {
        cwd: ROOT,
        env: { ...process.env, GITHUB_REPOSITORY: repoSlug, BYPASS_PR_HOOK: '1' },
        timeout: 600000,
        allowFail: true,
      }
    )
    hookLog(`Local pr-agent-review exit=${reviewRes.status}: ${`${reviewRes.stdout || ''}\n${reviewRes.stderr || ''}`.trim().slice(-600)}`)
    if (reviewRes.status !== 0) return

    // Confirm PR merged, then publish freshly merged origin/main to gh-pages.
    const prState = runCmd('gh', ['pr', 'view', String(prNumber), '-R', repoSlug, '--json', 'state', '--jq', '.state'], {
      allowFail: true,
    }).stdout.trim()
    if (prState.toUpperCase() === 'MERGED') {
      runCmd('git', ['fetch', 'origin', 'main'], { allowFail: true })
      const deployWt = path.join(tmpBase, 'deploy-wt')
      const deployModules = path.join(deployWt, 'node_modules')
      try {
        runCmd('git', ['worktree', 'add', '--detach', deployWt, 'origin/main'])
        if (fs.existsSync(rootModules) && !fs.existsSync(deployModules)) {
          fs.symlinkSync(rootModules, deployModules, process.platform === 'win32' ? 'junction' : 'dir')
        }
        if (fs.existsSync(localSan)) {
          fs.copyFileSync(localSan, path.join(deployWt, '.sanitize-local.txt'))
        }
        const dep = runCmd(process.execPath, [path.join(deployWt, 'scripts', 'deploy-gh-pages.mjs')], {
          cwd: deployWt,
          env: { ...process.env, BYPASS_PR_HOOK: '1' },
          timeout: 600000,
          allowFail: true,
        })
        hookLog(`Local fallback deploy-gh-pages exit=${dep.status}`)
      } finally {
        try {
          if (fs.lstatSync(deployModules).isSymbolicLink()) fs.unlinkSync(deployModules)
        } catch {}
        runCmd('git', ['worktree', 'remove', '--force', deployWt], { allowFail: true })
      }

      // Sync clean local main if user is currently on main
      const curBranch = runCmd('git', ['branch', '--show-current'], { allowFail: true }).stdout.trim()
      const dirty = runCmd('git', ['status', '--porcelain'], { allowFail: true }).stdout.trim()
      if (curBranch === 'main' && !dirty) {
        runCmd('git', ['pull', '--ff-only', 'origin', 'main'], { allowFail: true })
      }
    }
  } finally {
    try {
      if (fs.lstatSync(wtModules).isSymbolicLink()) fs.unlinkSync(wtModules)
    } catch {}
    runCmd('git', ['worktree', 'remove', '--force', wtDir], { allowFail: true })
    fs.rmSync(tmpBase, { recursive: true, force: true })
  }
}

function monitorActionsOrFallback(prNumber, branch) {
  const repoSlug = resolveRepoSlug()
  if (process.env.DISABLE_LOCAL_PR_FALLBACK === '1') return

  // Give GitHub Actions ~15s to spawn the workflow run and report whether runners can start.
  sleepSync(15000)

  const prState = runCmd('gh', ['pr', 'view', String(prNumber), '-R', repoSlug, '--json', 'state', '--jq', '.state'], {
    allowFail: true,
  }).stdout.trim()
  if (prState.toUpperCase() !== 'OPEN') {
    hookLog(`PR #${prNumber} is already ${prState}; no fallback needed.`)
    return
  }

  const runsRes = runCmd(
    'gh',
    ['run', 'list', '-R', repoSlug, '--branch', branch, '--limit', '3', '--json', 'databaseId,status,conclusion,workflowName'],
    { allowFail: true }
  )
  let runs = []
  try {
    runs = JSON.parse(runsRes.stdout || '[]').filter(r => String(r.workflowName || '').includes('PR Verify'))
  } catch {}

  if (runs.length === 0) {
    hookLog(`No PR Verify GitHub Actions run detected for PR #${prNumber} (${branch}); triggering local fallback.`)
    runLocalFallbackReviewAndMerge(prNumber, branch)
    return
  }

  const latest = runs[0]
  if (String(latest.status || '').toLowerCase() !== 'completed') {
    hookLog(`GitHub Actions run ${latest.databaseId} is ${latest.status} for PR #${prNumber}; cloud workflow owns review & merge.`)
    return
  }

  const jobsRes = runCmd('gh', ['api', `repos/${repoSlug}/actions/runs/${latest.databaseId}/jobs`, '--jq', '.jobs'], {
    allowFail: true,
  })
  let jobs = []
  try {
    jobs = JSON.parse(jobsRes.stdout || '[]')
  } catch {}

  if (isActionsRunnerBlocked(runs, jobs)) {
    hookLog(`GitHub Actions run ${latest.databaseId} failed with 0 executed steps (runner/billing lock); running local fallback for PR #${prNumber}.`)
    runLocalFallbackReviewAndMerge(prNumber, branch)
  } else {
    hookLog(`GitHub Actions run ${latest.databaseId} finished (${latest.conclusion}) with executed steps; skipping local fallback.`)
  }
}

function handlePostPushWorker(branch, localSha) {
  hookLog(`Post-push worker started for branch=${branch} sha=${localSha}`)
  // Wait up to 20s for the outer `git push` to finish updating origin/<branch>
  let synced = false
  for (let i = 0; i < 30; i++) {
    sleepSync(2000)
    const ls = runCmd('git', ['ls-remote', '--heads', 'origin', branch], { allowFail: true }).stdout.trim()
    if (ls && (!localSha || ls.startsWith(localSha))) {
      synced = true
      break
    }
  }
  if (!synced) {
    hookLog(`Timed out waiting for origin/${branch} to reach ${localSha}; exiting worker.`)
    return
  }

  runCmd('git', ['fetch', 'origin', 'main', branch], { allowFail: true })
  let pr = hasOpenPr(branch)
  if (!pr) {
    const title = runCmd('git', ['log', '-1', '--format=%s', localSha], { allowFail: true }).stdout.trim() || `chore: ${branch}`
    try {
      const url = openPrForBranch(branch, title)
      const m = url.match(/\/pull\/(\d+)/)
      pr = { number: m ? Number(m[1]) : 0, url }
      hookLog(`Opened PR #${pr.number}: ${url}`)
    } catch (err) {
      hookLog(`Failed to open PR for ${branch}: ${err.message}`)
      return
    }
  } else {
    hookLog(`PR #${pr.number} already open for ${branch}: ${pr.url}`)
  }

  if (pr && pr.number) {
    monitorActionsOrFallback(pr.number, branch)
  }
}

function main() {
  if (process.argv.includes('--self-test')) {
    runSelfTest()
    return
  }

  const postIdx = process.argv.indexOf('--post-push-pr')
  if (postIdx !== -1) {
    const branch = process.argv[postIdx + 1]
    const sha = process.argv[postIdx + 2] || ''
    if (branch) handlePostPushWorker(branch, sha)
    return
  }

  const watchIdx = process.argv.indexOf('--watch-pr')
  if (watchIdx !== -1) {
    const prNum = Number(process.argv[watchIdx + 1])
    const branch = process.argv[watchIdx + 2] || ''
    if (prNum && branch) monitorActionsOrFallback(prNum, branch)
    return
  }

  const remoteName = process.argv[2] || 'origin'
  let stdinText = ''
  try {
    stdinText = fs.readFileSync(0, 'utf8')
  } catch {}

  const updates = parsePrePushStdin(stdinText)
  if (updates.length === 0) return

  let redirectedMain = false
  for (const update of updates) {
    const decision = classifyPrePushAction(update, remoteName, process.env)
    if (decision.action === 'pass') continue

    if (decision.action === 'redirect-main-to-pr') {
      runCmd('git', ['fetch', 'origin', 'main'])
      const originMainSha = runCmd('git', ['rev-parse', 'origin/main']).stdout.trim()
      if (update.localSha === originMainSha) continue

      const aheadRes = runCmd('git', ['rev-list', '--count', `${originMainSha}..${update.localSha}`])
      const ahead = Number(aheadRes.stdout.trim())
      if (!Number.isInteger(ahead) || ahead <= 0) {
        console.error('🛡️  Auto-PR Hook: blocked force-push / non-fast-forward rollback to `origin/main` (set BYPASS_PR_HOOK=1 to override explicitly).')
        redirectedMain = true
        continue
      }

      console.log('🛡️  Auto-PR Hook: redirecting direct push on `main` into an automated PR...')
      runSanitizeCheck(update.localSha)

      const title = runCmd('git', ['log', '-1', '--format=%s', update.localSha]).stdout.trim() || 'chore: hub update'
      const prBranch = `ship/${slugifyBranch(title)}-${formatStamp()}`
      runCmd('git', ['branch', prBranch, update.localSha])
      runCmd('git', ['push', '-u', 'origin', prBranch], {
        env: { ...process.env, BYPASS_PR_HOOK: '1' },
        inherit: true,
      })

      const prUrl = openPrForBranch(prBranch, title)
      const m = prUrl.match(/\/pull\/(\d+)/)
      console.log(`🚀 Opened automated PR: ${prUrl}`)
      console.log('   Automated ARB review, approval, squash-merge, and GitHub Pages deploy are now running (see .git/auto-pr-hook.log if local fallback triggers).')
      if (m) {
        spawnDetachedWorker(['--watch-pr', m[1], prBranch])
      }

      // Only reset local `main` when HEAD is clean, checked out on `main`, AND matches the exact commit preserved on `prBranch`.
      const dirty = runCmd('git', ['status', '--porcelain'], { allowFail: true }).stdout.trim()
      const curBranch = runCmd('git', ['branch', '--show-current'], { allowFail: true }).stdout.trim()
      const curHeadSha = runCmd('git', ['rev-parse', 'HEAD'], { allowFail: true }).stdout.trim()
      if (!dirty && curBranch === 'main' && curHeadSha === update.localSha) {
        runCmd('git', ['reset', '--hard', originMainSha], { allowFail: true })
        console.log('   Reset clean local `main` to `origin/main` (run `git pull` once the PR auto-merges).')
      }
      redirectedMain = true
      continue
    }

    if (decision.action === 'ensure-feature-pr') {
      const branch = decision.branch
      runSanitizeCheck(update.localSha)

      // Let the outer `git push` complete with zero ref-lock collision, then open/monitor the PR in a detached worker.
      spawnDetachedWorker(['--post-push-pr', branch, update.localSha])
      console.log(`🚀 Auto-PR Hook: scheduled automatic PR creation & ARB review for \`${branch}\` right after push completes.`)
    }
  }

  if (redirectedMain) {
    console.log('ℹ️  Direct push to `origin/main` intentionally stopped (set BYPASS_PR_HOOK=1 to force a direct push).')
    process.exit(1)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  try {
    main()
  } catch (err) {
    console.error(`❌ auto-pr-hook failed: ${err.message}`)
    process.exit(1)
  }
}
