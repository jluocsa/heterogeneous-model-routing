#!/usr/bin/env node
/**
 * Heterogeneous Multi-Model Routing on Azure — One-Command PR Ship Helper (`npm run ship`)
 *
 * Converts local working-tree changes into a feature branch + Pull Request so the
 * GitHub Actions ARB Agent verifies, approves, squash-merges, and publishes GitHub Pages.
 *
 * Usage:
 *   npm run ship -- "feat(hero): refine open-source pill"
 *   npm run ship -- "docs: tighten BCP math" --draft
 *   npm run ship -- "chore: experiment" --no-automerge
 *   npm run ship -- "feat: ..." --watch
 *   npm run ship -- --dry-run "test: preview"
 *   node scripts/ship-pr.mjs --self-test
 */

import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = path.resolve(fileURLToPath(import.meta.url))
const ROOT = path.resolve(path.dirname(SELF), '..')
const DEFAULT_COAUTHOR = 'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>'

function runCmd(cmd, args, { cwd = ROOT, env = process.env, allowFail = false, inherit = false } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  })
  if (res.error && !allowFail) throw res.error
  if (res.status !== 0 && !allowFail) {
    throw new Error(`${cmd} ${args.join(' ')} exited ${res.status}: ${(res.stderr || res.stdout || '').trim().slice(0, 600)}`)
  }
  return res
}

export function slugifyBranch(title) {
  const cleaned = String(title || 'update')
    .toLowerCase()
    .replace(/^[a-z]+(\([^)]+\))?:\s*/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
  return cleaned || 'update'
}

function formatStamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export function parseShipArgs(argv) {
  const opts = {
    selfTest: false,
    dryRun: false,
    draft: false,
    noAutoMerge: false,
    watch: false,
    keepBranch: false,
    noCoAuthor: false,
    skipSanitize: false,
    fromMainCommits: false,
    branch: '',
    message: '',
  }
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--self-test') opts.selfTest = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '--draft') opts.draft = true
    else if (a === '--no-automerge') opts.noAutoMerge = true
    else if (a === '--watch') opts.watch = true
    else if (a === '--keep-branch') opts.keepBranch = true
    else if (a === '--no-coauthor') opts.noCoAuthor = true
    else if (a === '--skip-sanitize') opts.skipSanitize = true
    else if (a === '--from-main-commits') opts.fromMainCommits = true
    else if (a === '--branch' && argv[i + 1]) opts.branch = argv[++i]
    else if (a === '-m' && argv[i + 1]) opts.message = argv[++i]
    else if (!a.startsWith('-')) positional.push(a)
  }
  if (!opts.message && positional.length > 0) {
    opts.message = positional.join(' ').trim()
  }
  return opts
}

export function buildCommitMessage(title, { includeCoAuthor = true } = {}) {
  const trimmed = String(title || '').trim()
  if (!trimmed) throw new Error('Commit/PR title is required. Example: npm run ship -- "feat(studio): improve export"')
  if (!includeCoAuthor || /co-authored-by:/i.test(trimmed)) return trimmed
  return `${trimmed}\n\n${DEFAULT_COAUTHOR}`
}

export function buildPrBody({ title, branch, changedFiles, noAutoMerge, draft }) {
  const lines = [
    '## Summary',
    '',
    `- **Change:** ${title}`,
    `- **Branch:** \`${branch}\``,
    `- **Automation Mode:** ${draft ? 'Draft PR (advisory review only)' : noAutoMerge ? 'Review & Approve only (`no-automerge`)' : 'Automated Verify -> ARB Approve -> Squash-Merge -> Pages Deploy'}`,
    '',
    `## Changed Files (${changedFiles.length})`,
    ...changedFiles.slice(0, 30).map(f => `- \`${f}\``),
    ...(changedFiles.length > 30 ? [`- ...and ${changedFiles.length - 30} more file(s)`] : []),
  ]
  return lines.join('\n')
}

function runSelfTest() {
  const slug = slugifyBranch('feat(hero): highlight OPEN-SOURCE pill!')
  if (slug !== 'highlight-open-source-pill') {
    throw new Error(`Unexpected slug: ${slug}`)
  }

  const parsed = parseShipArgs(['feat(docs): update bcp', '--draft', '--no-automerge', '--watch', '--branch', 'feat/custom'])
  if (
    parsed.message !== 'feat(docs): update bcp' ||
    !parsed.draft ||
    !parsed.noAutoMerge ||
    !parsed.watch ||
    parsed.branch !== 'feat/custom'
  ) {
    throw new Error(`Unexpected parsed args: ${JSON.stringify(parsed)}`)
  }

  const commitMsg = buildCommitMessage('fix(kit): handle empty input')
  if (!commitMsg.includes(DEFAULT_COAUTHOR)) {
    throw new Error('Expected default Co-authored-by trailer in commit message')
  }

  const noCo = buildCommitMessage('fix(kit): handle empty input', { includeCoAuthor: false })
  if (noCo.includes('Co-authored-by')) {
    throw new Error('Did not expect Co-authored-by when includeCoAuthor=false')
  }

  const body = buildPrBody({
    title: 'feat(studio): add preset',
    branch: 'ship/add-preset-20261211-183000',
    changedFiles: ['docs/index.md'],
    noAutoMerge: false,
    draft: false,
  })
  if (!body.includes('Automated Verify -> ARB Approve -> Squash-Merge -> Pages Deploy')) {
    throw new Error(`Unexpected PR body: ${body}`)
  }

  console.log('✅ ship-pr.mjs self-test PASSED (branch slugifier, CLI flags, Co-authored-by builder & PR body verified).')
}

function main() {
  const opts = parseShipArgs(process.argv.slice(2))
  if (opts.selfTest) {
    runSelfTest()
    return
  }

  const currentBranch = runCmd('git', ['branch', '--show-current']).stdout.trim()
  const statusOut = runCmd('git', ['status', '--porcelain']).stdout.trim()
  const hasDirty = Boolean(statusOut)

  runCmd('git', ['fetch', 'origin', 'main', '--prune'], { allowFail: true })
  const aheadMainCount = Number(
    runCmd('git', ['rev-list', '--count', 'origin/main..HEAD'], { allowFail: true }).stdout.trim() || '0'
  )

  if (!hasDirty && (currentBranch === 'main' ? aheadMainCount === 0 : aheadMainCount === 0)) {
    throw new Error('Nothing to ship: no uncommitted changes and no commits ahead of origin/main.')
  }

  if (currentBranch === 'main' && aheadMainCount > 0 && !opts.fromMainCommits) {
    throw new Error(
      `Local 'main' already has ${aheadMainCount} unpushed commit(s) ahead of origin/main. Re-run with --from-main-commits to move them cleanly onto a PR branch.`
    )
  }

  const fallbackTitle =
    aheadMainCount > 0
      ? runCmd('git', ['log', '-1', '--format=%s']).stdout.trim()
      : ''
  const title = opts.message || fallbackTitle
  if (!title) {
    throw new Error('Please pass a commit/PR title. Example: npm run ship -- "feat(hero): polish badge"')
  }

  const branchPrefix = opts.draft ? 'draft' : opts.noAutoMerge ? 'manual' : 'ship'
  const targetBranch =
    currentBranch === 'main'
      ? opts.branch || `${branchPrefix}/${slugifyBranch(title)}-${formatStamp()}`
      : currentBranch

  if (!opts.skipSanitize) {
    console.log('Running local sanitization pre-check (`scripts/check-sanitized.mjs`)...')
    runCmd(process.execPath, [path.join(ROOT, 'scripts', 'check-sanitized.mjs')], { inherit: true })
  }

  if (opts.dryRun) {
    console.log('[dry-run] Planned ship-pr execution:')
    console.log(`  currentBranch: ${currentBranch}`)
    console.log(`  targetBranch:  ${targetBranch}`)
    console.log(`  title:         ${title}`)
    console.log(`  hasDirty:      ${hasDirty}`)
    console.log(`  aheadMain:     ${aheadMainCount}`)
    console.log(`  draft:         ${opts.draft}`)
    console.log(`  noAutoMerge:   ${opts.noAutoMerge}`)
    return
  }

  const startedOnMain = currentBranch === 'main'
  if (startedOnMain) {
    runCmd('git', ['checkout', '-b', targetBranch], { inherit: true })
  }

  if (hasDirty) {
    runCmd('git', ['add', '-A'], { inherit: true })
    const fullMsg = buildCommitMessage(title, { includeCoAuthor: !opts.noCoAuthor })
    runCmd('git', ['commit', '-m', fullMsg], { inherit: true })
  }

  // Check if an open PR already exists BEFORE pushing so `--no-automerge` / `--draft` safeguards apply first.
  const existingPr = runCmd('gh', ['pr', 'view', targetBranch, '--json', 'state,url,number,isDraft'], { allowFail: true })
  let openExisting = null
  if (existingPr.status === 0 && existingPr.stdout.trim()) {
    try {
      const parsed = JSON.parse(existingPr.stdout)
      if (String(parsed.state || '').toUpperCase() === 'OPEN') openExisting = parsed
    } catch {}
  }

  if (openExisting) {
    if (opts.noAutoMerge) {
      runCmd('gh', ['pr', 'edit', String(openExisting.number), '--add-label', 'no-automerge'])
    }
    if (opts.draft && !openExisting.isDraft) {
      runCmd('gh', ['pr', 'ready', String(openExisting.number), '--undo'])
    }
  }

  runCmd('git', ['push', '-u', 'origin', targetBranch], {
    env: { ...process.env, BYPASS_PR_HOOK: '1' },
    inherit: true,
  })

  const changedFiles = runCmd('git', ['diff', '--name-only', 'origin/main...HEAD'])
    .stdout.split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)

  let prUrl = ''
  if (openExisting) {
    prUrl = openExisting.url
    console.log(`✅ Pushed update to existing PR #${openExisting.number}: ${prUrl}`)
  } else {
    const prArgs = [
      'pr',
      'create',
      '--base',
      'main',
      '--head',
      targetBranch,
      '--title',
      title,
      '--body',
      buildPrBody({
        title,
        branch: targetBranch,
        changedFiles,
        noAutoMerge: opts.noAutoMerge,
        draft: opts.draft,
      }),
    ]
    if (opts.draft) prArgs.push('--draft')
    if (opts.noAutoMerge) prArgs.push('--label', 'no-automerge')
    const createRes = runCmd('gh', prArgs, { allowFail: true })
    if (createRes.status === 0) {
      prUrl = createRes.stdout.trim()
      console.log(`🚀 Opened PR: ${prUrl}`)
    } else {
      // If auto-open-pr raced on a custom branch, enforce explicit --no-automerge / --draft safeguards immediately.
      const raced = runCmd('gh', ['pr', 'view', targetBranch, '--json', 'number,url,isDraft'], { allowFail: true })
      if (raced.status !== 0 || !raced.stdout.trim()) {
        throw new Error(`gh pr create failed: ${(createRes.stderr || createRes.stdout || '').trim()}`)
      }
      const racedPr = JSON.parse(raced.stdout)
      if (opts.noAutoMerge) runCmd('gh', ['pr', 'edit', String(racedPr.number), '--add-label', 'no-automerge'])
      if (opts.draft && !racedPr.isDraft) runCmd('gh', ['pr', 'ready', String(racedPr.number), '--undo'])
      prUrl = racedPr.url
      console.log(`🚀 Reused & enforced safeguards on PR #${racedPr.number}: ${prUrl}`)
    }
  }

  if (opts.watch) {
    console.log('Watching GitHub Actions PR verification, ARB review & auto-merge checks...')
    runCmd('gh', ['pr', 'checks', targetBranch, '--watch'], { inherit: true, allowFail: true })
  }

  if (startedOnMain && !opts.keepBranch) {
    runCmd('git', ['checkout', 'main'], { inherit: true })
    if (opts.fromMainCommits) {
      runCmd('git', ['reset', '--hard', 'origin/main'], { inherit: true })
    }
    runCmd('git', ['pull', '--ff-only', 'origin', 'main'], { allowFail: true, inherit: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  try {
    main()
  } catch (err) {
    console.error(`❌ ship-pr failed: ${err.message}`)
    process.exit(1)
  }
}
