#!/usr/bin/env node
/**
 * Heterogeneous Multi-Model Routing on Azure — Automated PR ARB Review, Approval & Squash-Merge Gate
 *
 * Self-contained, zero-dependency Node ESM reviewer & merge gate:
 *   1. Pre-checkout eligibility mode (`--check-eligibility`) inspects PR metadata using trusted base
 *      code before any candidate checkout or dependency install runs. External forks are strictly
 *      blocked from privileged tokens, approval, and auto-merge.
 *   2. Immutable SHA & base-SHA binding (`--expected-head <sha>`, `--expected-base-sha <sha>`):
 *      validates headRefOid and base branch revision before review, before commit-bound REST API
 *      approval (`commit_id`), and atomically at merge via `gh pr merge --match-head-commit`.
 *   3. Complete bounded-chunk review (`chunkDiffByFile`): never silently truncates diffs. Splits
 *      large diffs by file into bounded chunks and requires every chunk AND all 3 mandatory gates
 *      to return PASS/APPROVE (failing closed otherwise).
 *   4. Dual LLM backend: Copilot CLI (`--agent hub-arb-reviewer`, loaded strictly from trusted
 *      `--rubric-dir`) when available, or zero-PAT GitHub Models REST API (`models: read`) via
 *      built-in `GITHUB_TOKEN`.
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = path.resolve(fileURLToPath(import.meta.url))
const ROOT = path.resolve(path.dirname(SELF), '..')
const DEFAULT_REPO_SLUG = 'jluocsa/heterogeneous-model-routing'
const DEFAULT_MODELS = ['openai/gpt-4.1', 'openai/gpt-4.1-mini', 'openai/gpt-4o-mini']
const MODELS_ENDPOINT = process.env.GITHUB_MODELS_ENDPOINT || 'https://models.github.ai/inference/chat/completions'
const DEFAULT_MAX_CHUNK_CHARS = 20000
const MAX_REVIEW_CHUNKS = 10

const PROTECTED_EXACT = new Set([
  'scripts/check-sanitized.mjs',
  'scripts/auto-improve-daemon.mjs',
  'scripts/auto-improve-service.mjs',
  'scripts/pr-agent-review.mjs',
  'scripts/ship-pr.mjs',
  'scripts/auto-pr-hook.mjs',
  'scripts/install-hooks.mjs',
  'scripts/run-python.mjs',
  'scripts/deploy-gh-pages.mjs',
  'LICENSE',
  '.github/CODEOWNERS',
])

export function checkProtectedFiles(changedPaths) {
  const violations = []
  for (const rel of changedPaths) {
    const norm = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '')
    if (
      PROTECTED_EXACT.has(norm) ||
      norm.startsWith('.github/agents/') ||
      norm.startsWith('.github/workflows/') ||
      norm.startsWith('.githooks/')
    ) {
      violations.push(`Protected governance/workflow path modified: ${norm}`)
    }
  }
  return violations
}

function formatFindingItem(f) {
  if (typeof f === 'string') return f.trim()
  if (f && typeof f === 'object') {
    const parts = [f.severity, f.file || f.path || f.location, f.message || f.detail || f.issue || f.description]
      .map(x => String(x || '').trim())
      .filter(Boolean)
    return parts.length > 0 ? parts.join(' — ') : JSON.stringify(f)
  }
  return String(f || '').trim()
}

export function parseArbVerdict(rawText) {
  const tagMatch = String(rawText || '').match(/<arb_verdict>\s*([\s\S]*?)\s*<\/arb_verdict>/i)
  const candidate = tagMatch ? tagMatch[1].trim() : null
  if (!candidate) {
    return {
      verdict: 'REJECT',
      gate1_sanitization: 'UNKNOWN',
      gate2_architecture: 'UNKNOWN',
      gate3_ip_safety: 'UNKNOWN',
      confidence: 0,
      summary: 'Reviewer output did not include a valid <arb_verdict> JSON block.',
      findings: ['Missing <arb_verdict> structured output block.'],
    }
  }
  try {
    const cleaned = candidate.replace(/^```json\s*/i, '').replace(/\s*```$/, '').trim()
    const parsed = JSON.parse(cleaned)
    const verdict = String(parsed.verdict || '').toUpperCase() === 'APPROVE' ? 'APPROVE' : 'REJECT'
    return {
      verdict,
      gate1_sanitization: String(parsed.gate1_sanitization || 'UNKNOWN').toUpperCase(),
      gate2_architecture: String(parsed.gate2_architecture || 'UNKNOWN').toUpperCase(),
      gate3_ip_safety: String(parsed.gate3_ip_safety || 'UNKNOWN').toUpperCase(),
      confidence: Number(parsed.confidence ?? 0.9),
      summary: String(parsed.summary || 'Automated ARB review completed.'),
      findings: Array.isArray(parsed.findings) ? parsed.findings.map(formatFindingItem).filter(Boolean) : [],
    }
  } catch (err) {
    return {
      verdict: 'REJECT',
      gate1_sanitization: 'ERROR',
      gate2_architecture: 'ERROR',
      gate3_ip_safety: 'ERROR',
      confidence: 0,
      summary: `Failed to parse <arb_verdict> JSON: ${err.message}`,
      findings: ['Malformed JSON inside <arb_verdict>.'],
    }
  }
}

export function resolveCopilotLoader() {
  const candidates = [
    path.join(ROOT, 'node_modules', '@github', 'copilot', 'npm-loader.js'),
    process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@github', 'copilot', 'npm-loader.js')
      : '',
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }

  const npmRootCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const globalRoot = spawnSync(npmRootCmd, ['root', '-g'], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    shell: process.platform === 'win32',
  })
  if (globalRoot.status === 0 && globalRoot.stdout) {
    const globalLoader = path.join(globalRoot.stdout.trim(), '@github', 'copilot', 'npm-loader.js')
    if (fs.existsSync(globalLoader)) return globalLoader
  }

  return ''
}

function setGitHubOutput(name, value) {
  const outFile = process.env.GITHUB_OUTPUT
  if (!outFile) return
  try {
    fs.appendFileSync(outFile, `${name}=${String(value)}\n`, 'utf8')
  } catch {}
}

function appendStepSummary(markdown) {
  const summaryFile = process.env.GITHUB_STEP_SUMMARY
  if (!summaryFile) return
  try {
    fs.appendFileSync(summaryFile, `${markdown}\n\n`, 'utf8')
  } catch {}
}

function runCmd(cmd, args, { cwd = process.cwd(), env = process.env, timeout = 180000, allowFail = false } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env: {
      ...env,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      CI: '1',
    },
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    maxBuffer: 30 * 1024 * 1024,
  })
  if (res.error && !allowFail) throw res.error
  if (res.status !== 0 && !allowFail) {
    throw new Error(`${cmd} ${args.join(' ')} exited ${res.status}: ${(res.stderr || res.stdout || '').trim().slice(0, 800)}`)
  }
  return res
}

export function evaluatePrEligibility(pr, repoSlug, options = {}) {
  const [baseOwner = '', baseRepo = ''] = String(repoSlug || '').split('/')
  const headOwner = String(pr.headRepositoryOwner?.login || '')
  const headRepo = String(pr.headRepository?.name || '')
  const headRef = String(pr.headRefName || '')
  const author = String(pr.author?.login || '')
  const isSameRepo =
    Boolean(baseOwner && baseRepo) &&
    headOwner.toLowerCase() === baseOwner.toLowerCase() &&
    headRepo.toLowerCase() === baseRepo.toLowerCase()

  const allowedActors = new Set(
    (options.allowedActors || [baseOwner, 'github-actions', 'github-actions[bot]', 'app/github-actions'])
      .map(s => String(s || '').trim().toLowerCase())
      .filter(Boolean)
  )
  const isAllowedAuthor = allowedActors.has(author.toLowerCase())
  const isAutoImproveBranch = headRef.startsWith('improve/auto-')
  const labels = (pr.labels || []).map(l => String(typeof l === 'string' ? l : l?.name || '').toLowerCase())
  const hasNoAutoMergeLabel = labels.includes('no-automerge')
  const isDraft = Boolean(pr.isDraft)

  if (!isSameRepo) {
    return {
      isSameRepo: false,
      isAllowedAuthor: false,
      isAutoImproveBranch,
      eligibleForApprove: false,
      eligibleForAutoMerge: false,
      reason: `External fork PR (${headOwner}/${headRepo}); read-only verification only — auto-approve and auto-merge are blocked.`,
    }
  }

  if (!isAllowedAuthor) {
    return {
      isSameRepo: true,
      isAllowedAuthor: false,
      isAutoImproveBranch,
      eligibleForApprove: false,
      eligibleForAutoMerge: false,
      reason: `Author "${author}" is not in allowed auto-merge actors; read-only verification only.`,
    }
  }

  if (hasNoAutoMergeLabel) {
    return {
      isSameRepo: true,
      isAllowedAuthor: true,
      isAutoImproveBranch,
      eligibleForApprove: true,
      eligibleForAutoMerge: false,
      reason: 'PR carries `no-automerge` label; will post review/approval without merging.',
    }
  }

  if (isDraft && !isAutoImproveBranch) {
    return {
      isSameRepo: true,
      isAllowedAuthor: true,
      isAutoImproveBranch,
      eligibleForApprove: false,
      eligibleForAutoMerge: false,
      reason: 'Draft PR; will post advisory review comment without approving or merging.',
    }
  }

  return {
    isSameRepo: true,
    isAllowedAuthor: true,
    isAutoImproveBranch,
    eligibleForApprove: true,
    eligibleForAutoMerge: true,
    reason: isAutoImproveBranch
      ? 'Same-repo automated improvement PR eligible for ARB approval, promotion, and squash-merge.'
      : 'Same-repo non-draft owner PR eligible for ARB approval and automatic squash-merge.',
  }
}

export function validateExpectedHeadSha(actualSha, expectedSha) {
  const actual = String(actualSha || '').trim().toLowerCase()
  const expected = String(expectedSha || '').trim().toLowerCase()
  if (!actual) {
    throw new Error('PR headRefOid is missing; refusing to approve or merge without an immutable commit SHA.')
  }
  if (expected && actual !== expected) {
    throw new Error(`PR head SHA changed during verification/review (expected ${expected}, actual ${actual}); aborting to prevent merging an unverified commit.`)
  }
  return actual
}

export function chunkDiffByFile(fullDiff, maxChunkChars = DEFAULT_MAX_CHUNK_CHARS, maxChunks = MAX_REVIEW_CHUNKS) {
  const text = String(fullDiff || '')
  if (!text.trim()) {
    return { chunks: [], truncated: false, oversizedReason: '' }
  }

  const sections = text.split(/(?=^diff --git )/m).filter(Boolean)
  const chunks = []
  let current = ''

  const pushSliceOfLargeSection = section => {
    const lines = section.split('\n')
    const header = lines.slice(0, 4).join('\n')
    let part = ''
    for (const line of lines) {
      const candidate = part ? `${part}\n${line}` : line
      if (candidate.length > maxChunkChars && part) {
        chunks.push(part)
        part = `${header}\n... [continued file diff]\n${line}`
      } else if (line.length > maxChunkChars) {
        if (part) chunks.push(part)
        for (let i = 0; i < line.length; i += maxChunkChars) {
          chunks.push(line.slice(i, i + maxChunkChars))
        }
        part = ''
      } else {
        part = candidate
      }
    }
    if (part) chunks.push(part)
  }

  for (const sec of sections) {
    if (sec.length > maxChunkChars) {
      if (current) {
        chunks.push(current)
        current = ''
      }
      pushSliceOfLargeSection(sec)
      continue
    }
    if (current && current.length + sec.length > maxChunkChars) {
      chunks.push(current)
      current = sec
    } else {
      current += sec
    }
  }
  if (current) chunks.push(current)

  if (chunks.length > maxChunks) {
    return {
      chunks,
      truncated: true,
      oversizedReason: `Diff requires ${chunks.length} bounded review chunks (limit ${maxChunks}); refusing to silently truncate or approve unseen code.`,
    }
  }

  return { chunks, truncated: false, oversizedReason: '' }
}

export function mergeChunkVerdicts(verdicts) {
  if (!Array.isArray(verdicts) || verdicts.length === 0) {
    return {
      verdict: 'REJECT',
      gate1_sanitization: 'FAIL',
      gate2_architecture: 'FAIL',
      gate3_ip_safety: 'UNKNOWN',
      confidence: 0,
      summary: 'No ARB verdict chunks were evaluated.',
      findings: ['No review chunks produced a verdict.'],
    }
  }

  const gateStatus = key => {
    const vals = verdicts.map(v => String(v[key] || 'UNKNOWN').toUpperCase())
    if (vals.includes('FAIL') || vals.includes('ERROR')) return 'FAIL'
    if (vals.every(v => v === 'PASS')) return 'PASS'
    return 'UNKNOWN'
  }

  const g1 = gateStatus('gate1_sanitization')
  const g2 = gateStatus('gate2_architecture')
  const g3 = gateStatus('gate3_ip_safety')
  const allGatesPassed = g1 === 'PASS' && g2 === 'PASS' && g3 === 'PASS'
  const allVerdictsApproved = verdicts.every(v => String(v.verdict || '').toUpperCase() === 'APPROVE')
  const allApproved = allVerdictsApproved && allGatesPassed

  const findings = []
  const seen = new Set()
  for (const v of verdicts) {
    for (const f of v.findings || []) {
      const clean = formatFindingItem(f)
      if (clean && !seen.has(clean)) {
        seen.add(clean)
        findings.push(clean)
      }
    }
  }
  if (allVerdictsApproved && !allGatesPassed) {
    const msg = `Fail-closed gate guard: rejected APPROVE because mandatory gates were not all PASS (Gate1=${g1}, Gate2=${g2}, Gate3=${g3}).`
    if (!seen.has(msg)) findings.push(msg)
  }

  const minConf = Math.min(...verdicts.map(v => Number(v.confidence ?? 0)))
  const summary = allApproved
    ? verdicts.length === 1
      ? verdicts[0].summary
      : `All ${verdicts.length} bounded diff chunks passed ARB review. ${verdicts[verdicts.length - 1].summary}`
    : verdicts
        .filter(
          v =>
            String(v.verdict || '').toUpperCase() !== 'APPROVE' ||
            String(v.gate1_sanitization || '').toUpperCase() !== 'PASS' ||
            String(v.gate2_architecture || '').toUpperCase() !== 'PASS' ||
            String(v.gate3_ip_safety || '').toUpperCase() !== 'PASS'
        )
        .map(v => v.summary)
        .join(' ') || 'One or more mandatory ARB gates did not pass.'

  return {
    verdict: allApproved ? 'APPROVE' : 'REJECT',
    gate1_sanitization: g1,
    gate2_architecture: g2,
    gate3_ip_safety: g3,
    confidence: Number.isFinite(minConf) ? minConf : 0,
    summary,
    findings,
  }
}

export function extractCoAuthorTrailers(commitLogText) {
  const seen = new Set()
  const trailers = []
  for (const rawLine of String(commitLogText || '').split(/\r?\n/)) {
    const m = rawLine.trim().match(/^Co-authored-by:\s*(.+)$/i)
    if (!m) continue
    const normalized = `Co-authored-by: ${m[1].trim()}`
    const key = normalized.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      trailers.push(normalized)
    }
  }
  return trailers
}

export function buildSquashCommitBody({ prNumber, headSha, verdictSummary, engine, trailers = [] }) {
  const lines = [
    `Merged automatically after deterministic verification (\`npm run verify\`) and ARB review (${engine}).`,
    `PR: #${prNumber}`,
    ...(headSha ? [`Verified-Head-Commit: ${headSha}`] : []),
  ]
  if (verdictSummary) {
    lines.push(`ARB Summary: ${verdictSummary}`)
  }
  if (trailers.length > 0) {
    lines.push('', ...trailers)
  }
  return lines.join('\n')
}

export function buildReviewCommentBody({
  verdict,
  engine,
  headSha = '',
  chunksReviewed = 1,
  protectedFiles = [],
  isAutoImproveBranch = false,
  eligibility,
}) {
  const approved = verdict.verdict === 'APPROVE'
  const header = approved
    ? '✅ **Autonomous ARB Reviewer Agent — APPROVED**'
    : '❌ **Autonomous ARB Reviewer Agent — CHANGES REQUESTED**'

  const lines = [
    header,
    '',
    '| Gate | Result |',
    '| :--- | :--- |',
    '| **Deterministic `npm run verify`** | `PASS` |',
    `| **Gate 1 · Sanitization & Governance** | \`${verdict.gate1_sanitization}\` |`,
    `| **Gate 2 · Source & Architecture (\`[M]\`/\`[Arch]\`/\`[Agree]\`)** | \`${verdict.gate2_architecture}\` |`,
    `| **Gate 3 · IP & Prior-Art Safety** | \`${verdict.gate3_ip_safety}\` |`,
    `| **Reviewed Commit & Coverage** | \`${headSha ? headSha.slice(0, 12) : 'n/a'}\` (${chunksReviewed} complete chunk(s), zero truncation) |`,
    `| **Reviewer Engine** | \`${engine}\` |`,
    '',
    `**ARB Summary (Confidence ${(Number(verdict.confidence || 0) * 100).toFixed(0)}%):** ${verdict.summary}`,
  ]

  if (protectedFiles.length > 0 && !isAutoImproveBranch) {
    lines.push(
      '',
      `**Governance / Workflow Paths Audited (${protectedFiles.length}):** ${protectedFiles.map(p => `\`${p}\``).join(', ')}`
    )
  }

  if (verdict.findings && verdict.findings.length > 0) {
    lines.push('', '**Findings:**', ...verdict.findings.map(f => `- ${f}`))
  }

  if (eligibility && !eligibility.eligibleForAutoMerge) {
    lines.push('', `> **Merge status:** ${eligibility.reason}`)
  }

  return lines.join('\n')
}

export function selectReviewerEngine(env = process.env, { resolveLocalToken } = {}) {
  let copilotToken = (env.COPILOT_GITHUB_TOKEN || env.HUB_AUTOMATION_PAT || '').trim()
  if (!copilotToken && env.GITHUB_ACTIONS !== 'true' && typeof resolveLocalToken === 'function') {
    copilotToken = String(resolveLocalToken() || '').trim()
  }
  if (copilotToken) {
    try {
      const loader = resolveCopilotLoader()
      if (loader && fs.existsSync(loader)) {
        return { kind: 'copilot-cli', token: copilotToken, loader }
      }
    } catch {}
  }
  const modelsToken = (env.MODELS_TOKEN || env.GITHUB_TOKEN || env.GH_TOKEN || '').trim()
  if (modelsToken) {
    const configured = (env.ARB_MODELS_MODEL || '').trim()
    const models = configured ? [configured, ...DEFAULT_MODELS.filter(m => m !== configured)] : DEFAULT_MODELS
    return { kind: 'github-models', token: modelsToken, models }
  }
  return { kind: 'none', token: '' }
}

function loadRubricSystemPrompt(rubricDir) {
  const candidates = [
    rubricDir ? path.join(rubricDir, '.github', 'agents', 'hub-arb-reviewer.agent.md') : '',
    path.join(ROOT, '.github', 'agents', 'hub-arb-reviewer.agent.md'),
  ].filter(Boolean)

  for (const rubricPath of candidates) {
    if (fs.existsSync(rubricPath)) {
      const raw = fs.readFileSync(rubricPath, 'utf8')
      return raw.replace(/^---[\s\S]*?---\s*/, '').trim()
    }
  }
  return 'You are the read-only Architecture Review Board (ARB) reviewer. Emit a JSON object inside <arb_verdict>...</arb_verdict>.'
}

function buildReviewPrompt({
  pr,
  headSha,
  changedFiles,
  protectedFiles,
  diffStat,
  diffChunk,
  chunkIndex,
  chunkTotal,
  isAutoImproveBranch,
}) {
  const governanceGuidance = isAutoImproveBranch
    ? 'This is an automated `improve/auto-*` PR: ANY modification to protected governance/workflow files is an automatic REJECT.'
    : protectedFiles.length > 0
      ? `This is a repo-owner human PR modifying governance/workflow files (${protectedFiles.join(', ')}). Do NOT reject merely because those paths changed; instead audit them carefully for security (no external fork auto-merge, no leaked tokens, no weakened sanitization, immutable SHA binding) and correctness.`
      : 'This is a repo-owner PR with no protected governance files modified.'

  return [
    `Audit Pull Request #${pr.number} ("${pr.title}") at verified commit ${headSha} from branch \`${pr.headRefName}\` -> \`${pr.baseRefName || 'main'}\` by @${pr.author?.login || 'unknown'}.`,
    `Review Slice: Chunk ${chunkIndex + 1} of ${chunkTotal} (complete, non-truncated coverage across all chunks; every chunk must return APPROVE for the PR to merge).`,
    chunkTotal > 1
      ? 'Multi-chunk instruction: audit the changes in this chunk carefully. Do NOT reject this chunk merely because other files in the PR are audited in sibling chunks.'
      : 'Single-chunk complete diff: all changed text files are included below.',
    governanceGuidance,
    'Deterministic verification suite (`npm run verify` + `npm run check:pr-agent`) ALREADY PASSED on this exact merge tree.',
    `All changed files in PR (${changedFiles.length}): ${changedFiles.join(', ')}`,
    '',
    '--- DIFF STAT ---',
    diffStat,
    '',
    `--- BEGIN GIT DIFF CHUNK ${chunkIndex + 1}/${chunkTotal} (lockfiles/binaries excluded) ---`,
    diffChunk,
    `--- END GIT DIFF CHUNK ${chunkIndex + 1}/${chunkTotal} ---`,
    '',
    'Evaluate Gate 1 (Sanitization & Governance), Gate 2 (Architecture, Cross-Platform & Source Discipline), and Gate 3 (IP & Prior-Art Safety). Conclude with one valid JSON object inside <arb_verdict>...</arb_verdict>.',
  ].join('\n')
}

export async function callGitHubModelsArb({ token, models, systemPrompt, userPrompt, fetchImpl = fetch }) {
  const errors = []
  for (const model of models) {
    const res = await fetchImpl(MODELS_ENDPOINT, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 900,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    })

    const rawBody = await res.text()
    if (!res.ok) {
      errors.push(`${model}: HTTP ${res.status} — ${rawBody.slice(0, 220)}`)
      continue
    }

    let payload
    try {
      payload = JSON.parse(rawBody)
    } catch (err) {
      errors.push(`${model}: invalid JSON response (${err.message})`)
      continue
    }

    const content = payload?.choices?.[0]?.message?.content || ''
    if (content) {
      return { model, content }
    }
    errors.push(`${model}: empty completion content`)
  }
  throw new Error(`GitHub Models ARB review failed across candidates (${errors.join(' | ')})`)
}

function runCopilotCliArb({ loader, token, userPrompt, rubricDir }) {
  // Invoke Copilot CLI with `-C rubricDir` so `--agent hub-arb-reviewer` loads the trusted base
  // agent definition rather than candidate-controlled `.github/agents/hub-arb-reviewer.agent.md`.
  const res = runCmd(
    process.execPath,
    [
      loader,
      '-C',
      rubricDir,
      '--agent',
      'hub-arb-reviewer',
      '--available-tools',
      'view',
      'grep',
      'glob',
      '--disable-builtin-mcps',
      '-s',
      '-p',
      userPrompt,
    ],
    {
      cwd: rubricDir,
      env: { ...process.env, GH_TOKEN: token, COPILOT_GITHUB_TOKEN: token },
      timeout: 300000,
      allowFail: true,
    }
  )
  if (res.status !== 0 && !(res.stdout || '').includes('<arb_verdict>')) {
    throw new Error(`Copilot CLI hub-arb-reviewer exited ${res.status}: ${(res.stderr || res.stdout || '').trim().slice(0, 400)}`)
  }
  return { model: 'copilot-cli/hub-arb-reviewer', content: res.stdout || '' }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function mergePrWithRetry({ prNumber, repoSlug, headSha, subject, body, env }) {
  let lastErr = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = runCmd(
      'gh',
      [
        'pr',
        'merge',
        String(prNumber),
        '-R',
        repoSlug,
        '--squash',
        '--delete-branch',
        '--match-head-commit',
        headSha,
        '--subject',
        subject,
        '--body',
        body,
      ],
      { env, allowFail: true, timeout: 120000 }
    )
    if (res.status === 0) return { ok: true }
    lastErr = `${res.stderr || res.stdout || ''}`.trim()
    if (/head commit|not match|expected/i.test(lastErr)) {
      return { ok: false, error: lastErr }
    }
    if (attempt < 3) {
      console.log(`Squash-merge attempt ${attempt} did not complete yet (${lastErr.slice(0, 140)}); retrying in 4s...`)
      sleepSync(4000)
    }
  }
  return { ok: false, error: lastErr }
}

function parseCliArgs(argv) {
  const out = {
    selfTest: false,
    checkEligibility: false,
    prNumber: process.env.PR_NUMBER || '',
    expectedHead: process.env.EXPECTED_HEAD_SHA || '',
    expectedBaseSha: process.env.EXPECTED_BASE_SHA || '',
    candidateDir: process.env.CANDIDATE_WORKDIR || process.cwd(),
    rubricDir: process.env.TRUSTED_RUBRIC_DIR || ROOT,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--self-test') out.selfTest = true
    else if (arg === '--check-eligibility') out.checkEligibility = true
    else if (arg === '--pr' && argv[i + 1]) out.prNumber = argv[++i]
    else if (arg === '--expected-head' && argv[i + 1]) out.expectedHead = argv[++i]
    else if (arg === '--expected-base-sha' && argv[i + 1]) out.expectedBaseSha = argv[++i]
    else if (arg === '--candidate-dir' && argv[i + 1]) out.candidateDir = argv[++i]
    else if (arg === '--rubric-dir' && argv[i + 1]) out.rubricDir = argv[++i]
  }
  return out
}

function fetchPrMetadata(prNumber, repoSlug) {
  const prJson = runCmd('gh', [
    'pr',
    'view',
    String(prNumber),
    '-R',
    repoSlug,
    '--json',
    'number,title,url,state,isDraft,headRefName,headRefOid,baseRefName,author,labels,headRepository,headRepositoryOwner,mergeable',
  ]).stdout
  return JSON.parse(prJson)
}

async function runSelfTest() {
  const [, repoName] = DEFAULT_REPO_SLUG.split('/')

  if (checkProtectedFiles(['docs/index.md']).length !== 0) {
    throw new Error('Expected non-protected file to pass')
  }
  if (checkProtectedFiles(['scripts/check-sanitized.mjs', 'scripts/auto-improve-daemon.mjs', 'scripts/auto-improve-service.mjs', '.githooks/pre-push', '.github/workflows/pr-agent-review-merge.yml']).length !== 5) {
    throw new Error('Expected 3 protected path violations')
  }

  const forkCheck = evaluatePrEligibility(
    {
      author: { login: 'external-user' },
      headRefName: 'feat/test',
      headRepository: { name: repoName },
      headRepositoryOwner: { login: 'external-user' },
      isDraft: false,
      labels: [],
    },
    DEFAULT_REPO_SLUG
  )
  if (forkCheck.eligibleForApprove || forkCheck.eligibleForAutoMerge || forkCheck.isSameRepo) {
    throw new Error(`Fork PR should be blocked: ${JSON.stringify(forkCheck)}`)
  }

  const ownerCheck = evaluatePrEligibility(
    {
      author: { login: 'jluocsa' },
      headRefName: 'feat/docs',
      headRepository: { name: repoName },
      headRepositoryOwner: { login: 'jluocsa' },
      isDraft: false,
      labels: [],
    },
    DEFAULT_REPO_SLUG
  )
  if (!ownerCheck.eligibleForApprove || !ownerCheck.eligibleForAutoMerge) {
    throw new Error(`Owner PR should be eligible: ${JSON.stringify(ownerCheck)}`)
  }

  const optOutCheck = evaluatePrEligibility(
    {
      author: { login: 'jluocsa' },
      headRefName: 'feat/experiment',
      headRepository: { name: repoName },
      headRepositoryOwner: { login: 'jluocsa' },
      isDraft: false,
      labels: [{ name: 'no-automerge' }],
    },
    DEFAULT_REPO_SLUG
  )
  if (!optOutCheck.eligibleForApprove || optOutCheck.eligibleForAutoMerge) {
    throw new Error(`no-automerge label should skip merge: ${JSON.stringify(optOutCheck)}`)
  }

  if (validateExpectedHeadSha('abc123', 'ABC123') !== 'abc123') {
    throw new Error('Expected matching SHA to pass')
  }
  let shaMismatchCaught = false
  try {
    validateExpectedHeadSha('def456', 'abc123')
  } catch {
    shaMismatchCaught = true
  }
  if (!shaMismatchCaught) throw new Error('Expected SHA mismatch to throw')

  const sampleDiff =
    'diff --git a/a.js b/a.js\n+lineA\n' +
    'diff --git a/b.js b/b.js\n+' +
    'x'.repeat(120) +
    '\n' +
    'diff --git a/c.js b/c.js\n+lineC\n'
  const chunked = chunkDiffByFile(sampleDiff, 100, 8)
  if (chunked.truncated || chunked.chunks.length < 2) {
    throw new Error(`Expected multi-chunk non-truncated diff, got ${JSON.stringify(chunked)}`)
  }
  const oversized = chunkDiffByFile(sampleDiff, 40, 2)
  if (!oversized.truncated || !oversized.oversizedReason) {
    throw new Error('Expected oversized diff to fail closed instead of silently truncating')
  }

  const singleInconsistent = mergeChunkVerdicts([
    {
      verdict: 'APPROVE',
      gate1_sanitization: 'PASS',
      gate2_architecture: 'UNKNOWN',
      gate3_ip_safety: 'PASS',
      confidence: 0.99,
      summary: 'Claimed approve.',
      findings: [{ severity: 'P1', message: 'Structured object finding' }],
    },
  ])
  if (singleInconsistent.verdict !== 'REJECT' || singleInconsistent.findings.some(f => f.includes('[object Object]'))) {
    throw new Error(`Expected single-chunk gate guard to reject cleanly, got ${JSON.stringify(singleInconsistent)}`)
  }

  const trailers = extractCoAuthorTrailers(
    'feat: update\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>\nco-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>'
  )
  if (trailers.length !== 1) throw new Error(`Expected 1 deduplicated trailer, got ${trailers.length}`)

  let callCount = 0
  const mockFetch = async (_url, opts) => {
    callCount++
    const body = JSON.parse(opts.body)
    if (body.model === 'openai/gpt-4.1') {
      return { ok: false, status: 404, text: async () => 'model unavailable' }
    }
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ message: { content: '<arb_verdict>{"verdict":"APPROVE","gate1_sanitization":"PASS","gate2_architecture":"PASS","gate3_ip_safety":"PASS","confidence":0.95,"summary":"Clean.","findings":[]}</arb_verdict>' } }],
        }),
    }
  }
  const modelRes = await callGitHubModelsArb({
    token: 'test-token',
    models: ['openai/gpt-4.1', 'openai/gpt-4.1-mini'],
    systemPrompt: 'sys',
    userPrompt: 'usr',
    fetchImpl: mockFetch,
  })
  if (callCount !== 2 || modelRes.model !== 'openai/gpt-4.1-mini') {
    throw new Error(`Unexpected fallback behavior: calls=${callCount}, model=${modelRes.model}`)
  }

  const squashBody = buildSquashCommitBody({
    prNumber: 12,
    headSha: 'abc123def456',
    verdictSummary: 'All gates passed.',
    engine: 'github-models/openai/gpt-4.1',
    trailers,
  })
  if (!squashBody.includes('Verified-Head-Commit: abc123def456') || !squashBody.includes('Co-authored-by: Copilot')) {
    throw new Error('Squash body missing Verified-Head-Commit or Co-authored-by trailer')
  }

  console.log('✅ pr-agent-review.mjs self-test PASSED (protected paths, fork guard, immutable SHA binding, complete diff chunking, fail-closed gate aggregation, Co-authored-by preservation & Models fallback verified).')
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.selfTest) {
    await runSelfTest()
    return
  }

  const repoSlug = process.env.GITHUB_REPOSITORY || DEFAULT_REPO_SLUG
  const prNumber = Number(args.prNumber)
  if (!prNumber || Number.isNaN(prNumber)) {
    throw new Error('PR_NUMBER env var or --pr <number> is required.')
  }

  const pr = fetchPrMetadata(prNumber, repoSlug)
  const eligibility = evaluatePrEligibility(pr, repoSlug)

  if (args.checkEligibility) {
    const isOpen = String(pr.state || '').toUpperCase() === 'OPEN'
    setGitHubOutput('pr_number', String(pr.number))
    setGitHubOutput('is_open', String(isOpen))
    setGitHubOutput('is_same_repo', String(eligibility.isSameRepo))
    setGitHubOutput('is_allowed_author', String(eligibility.isAllowedAuthor))
    setGitHubOutput('eligible_privileged', String(isOpen && eligibility.isSameRepo && eligibility.isAllowedAuthor))
    setGitHubOutput('head_sha', String(pr.headRefOid || ''))
    setGitHubOutput('head_ref', String(pr.headRefName || ''))
    setGitHubOutput('base_ref', String(pr.baseRefName || 'main'))
    console.log(`Eligibility pre-check for PR #${pr.number}: state=${pr.state}, headSha=${pr.headRefOid}, ${eligibility.reason}`)
    return
  }

  setGitHubOutput('merged', 'false')
  setGitHubOutput('verdict', 'UNKNOWN')

  if (String(pr.state || '').toUpperCase() !== 'OPEN') {
    console.log(`PR #${prNumber} is ${pr.state}; nothing to review or merge.`)
    return
  }

  const verifiedHeadSha = validateExpectedHeadSha(pr.headRefOid, args.expectedHead)
  console.log(`PR #${pr.number} @ ${verifiedHeadSha.slice(0, 12)} eligibility: ${eligibility.reason}`)

  if (!eligibility.isSameRepo || !eligibility.isAllowedAuthor) {
    appendStepSummary(`### ℹ️ Read-Only PR #${pr.number}\n${eligibility.reason}`)
    return
  }

  const candidateDir = path.resolve(args.candidateDir)
  const trustedRubricDir = path.resolve(args.rubricDir)
  const baseRef = pr.baseRefName || 'main'
  runCmd('git', ['fetch', 'origin', baseRef], { cwd: candidateDir, allowFail: true })

  const verifiedBaseSha = (
    args.expectedBaseSha ||
    runCmd('git', ['rev-parse', `origin/${baseRef}`], { cwd: candidateDir }).stdout.trim()
  ).trim()

  const containsHead = runCmd('git', ['merge-base', '--is-ancestor', verifiedHeadSha, 'HEAD'], {
    cwd: candidateDir,
    allowFail: true,
  })
  if (containsHead.status !== 0) {
    throw new Error(`Candidate worktree HEAD does not contain verified PR head commit ${verifiedHeadSha}.`)
  }
  const containsBase = runCmd('git', ['merge-base', '--is-ancestor', verifiedBaseSha, 'HEAD'], {
    cwd: candidateDir,
    allowFail: true,
  })
  if (containsBase.status !== 0) {
    throw new Error(`Candidate worktree HEAD does not contain verified base commit ${verifiedBaseSha}.`)
  }

  const changedFiles = runCmd('git', ['diff', '--name-only', `${verifiedBaseSha}...HEAD`], { cwd: candidateDir })
    .stdout.split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)

  if (changedFiles.length === 0) {
    console.log(`PR #${pr.number} has zero net file changes vs ${verifiedBaseSha.slice(0, 12)}; skipping review/merge.`)
    return
  }

  const protectedViolations = checkProtectedFiles(changedFiles)
  const protectedFiles = changedFiles.filter(f => checkProtectedFiles([f]).length > 0)

  if (eligibility.isAutoImproveBranch && protectedViolations.length > 0) {
    const verdict = {
      verdict: 'REJECT',
      gate1_sanitization: 'FAIL',
      gate2_architecture: 'PASS',
      gate3_ip_safety: 'PASS',
      confidence: 1.0,
      summary: 'Autonomous improve/auto-* branch attempted to modify protected governance files.',
      findings: protectedViolations,
    }
    const body = buildReviewCommentBody({
      verdict,
      engine: 'deterministic-tamper-guard',
      headSha: verifiedHeadSha,
      chunksReviewed: 1,
      protectedFiles,
      isAutoImproveBranch: true,
      eligibility,
    })
    runCmd('gh', ['pr', 'comment', String(pr.number), '-R', repoSlug, '--body', body], { allowFail: true })
    runCmd('gh', ['pr', 'close', String(pr.number), '-R', repoSlug, '--delete-branch'], { allowFail: true })
    setGitHubOutput('verdict', 'REJECT')
    appendStepSummary(body)
    throw new Error(`Protected governance tamper blocked on PR #${pr.number}: ${protectedViolations.join('; ')}`)
  }

  const diffStat = runCmd('git', ['--no-pager', 'diff', '--stat', `${verifiedBaseSha}...HEAD`], { cwd: candidateDir }).stdout.trim()
  const fullDiff = runCmd(
    'git',
    [
      '--no-pager',
      'diff',
      `${verifiedBaseSha}...HEAD`,
      '--',
      '.',
      ':(exclude)package-lock.json',
      ':(exclude)*.png',
      ':(exclude)*.mp4',
      ':(exclude)*.webm',
      ':(exclude)*.ico',
    ],
    { cwd: candidateDir }
  ).stdout

  const { chunks, truncated, oversizedReason } = chunkDiffByFile(fullDiff)
  if (truncated) {
    const verdict = {
      verdict: 'REJECT',
      gate1_sanitization: 'UNKNOWN',
      gate2_architecture: 'FAIL',
      gate3_ip_safety: 'UNKNOWN',
      confidence: 1.0,
      summary: oversizedReason,
      findings: [oversizedReason],
    }
    const body = buildReviewCommentBody({
      verdict,
      engine: 'deterministic-coverage-guard',
      headSha: verifiedHeadSha,
      chunksReviewed: 0,
      protectedFiles,
      isAutoImproveBranch: eligibility.isAutoImproveBranch,
      eligibility,
    })
    runCmd('gh', ['pr', 'comment', String(pr.number), '-R', repoSlug, '--body', body], { allowFail: true })
    setGitHubOutput('verdict', 'REJECT')
    appendStepSummary(body)
    throw new Error(oversizedReason)
  }

  const systemPrompt = loadRubricSystemPrompt(trustedRubricDir)
  const resolveLocalToken = () => {
    const res = runCmd('gh', ['auth', 'token'], { allowFail: true })
    return res.status === 0 ? res.stdout.trim() : ''
  }
  const selected = selectReviewerEngine(process.env, { resolveLocalToken })
  if (selected.kind === 'none') {
    throw new Error('No reviewer credentials found (set GITHUB_TOKEN with models:read or COPILOT_GITHUB_TOKEN).')
  }

  const effectiveChunks = chunks.length > 0 ? chunks : ['(Binary/asset-only diff; see diff stat above.)']
  const chunkVerdicts = []
  let engineLabel = selected.kind

  for (let idx = 0; idx < effectiveChunks.length; idx++) {
    const userPrompt = buildReviewPrompt({
      pr,
      headSha: verifiedHeadSha,
      changedFiles,
      protectedFiles,
      diffStat,
      diffChunk: effectiveChunks[idx],
      chunkIndex: idx,
      chunkTotal: effectiveChunks.length,
      isAutoImproveBranch: eligibility.isAutoImproveBranch,
    })

    let rawReviewerOutput = ''
    if (selected.kind === 'copilot-cli') {
      console.log(`Running ARB review chunk ${idx + 1}/${effectiveChunks.length} via Copilot CLI (trusted hub-arb-reviewer)...`)
      try {
        const res = runCopilotCliArb({ loader: selected.loader, token: selected.token, userPrompt, rubricDir: trustedRubricDir })
        rawReviewerOutput = res.content
        engineLabel = res.model
      } catch (err) {
        const fallbackToken = (process.env.MODELS_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim()
        if (!fallbackToken) throw err
        console.warn(`Copilot CLI ARB review unavailable (${err.message}); falling back to GitHub Models API...`)
        const configured = (process.env.ARB_MODELS_MODEL || '').trim()
        const models = configured ? [configured, ...DEFAULT_MODELS.filter(m => m !== configured)] : DEFAULT_MODELS
        const res = await callGitHubModelsArb({ token: fallbackToken, models, systemPrompt, userPrompt })
        rawReviewerOutput = res.content
        engineLabel = `github-models/${res.model}`
      }
    } else {
      console.log(`Running ARB review chunk ${idx + 1}/${effectiveChunks.length} via GitHub Models API...`)
      const res = await callGitHubModelsArb({
        token: selected.token,
        models: selected.models,
        systemPrompt,
        userPrompt,
      })
      rawReviewerOutput = res.content
      engineLabel = `github-models/${res.model}`
    }

    chunkVerdicts.push(parseArbVerdict(rawReviewerOutput))
  }

  const verdict = mergeChunkVerdicts(chunkVerdicts)
  setGitHubOutput('verdict', verdict.verdict)

  const latestPr = fetchPrMetadata(prNumber, repoSlug)
  const latestEligibility = evaluatePrEligibility(latestPr, repoSlug)
  const reviewBody = buildReviewCommentBody({
    verdict,
    engine: engineLabel,
    headSha: verifiedHeadSha,
    chunksReviewed: effectiveChunks.length,
    protectedFiles,
    isAutoImproveBranch: latestEligibility.isAutoImproveBranch,
    eligibility: latestEligibility,
  })
  appendStepSummary(`### ARB Review for PR [#${pr.number}](${pr.url})\n\n${reviewBody}`)

  if (verdict.verdict !== 'APPROVE') {
    if (latestEligibility.isAutoImproveBranch) {
      runCmd('gh', ['pr', 'comment', String(pr.number), '-R', repoSlug, '--body', reviewBody], { allowFail: true })
      runCmd('gh', ['pr', 'close', String(pr.number), '-R', repoSlug, '--delete-branch'], { allowFail: true })
    } else {
      const reqRes = runCmd(
        'gh',
        [
          'api',
          `repos/${repoSlug}/pulls/${pr.number}/reviews`,
          '-X',
          'POST',
          '-f',
          `commit_id=${verifiedHeadSha}`,
          '-f',
          'event=REQUEST_CHANGES',
          '-f',
          `body=${reviewBody}`,
        ],
        { allowFail: true }
      )
      if (reqRes.status !== 0) {
        runCmd('gh', ['pr', 'comment', String(pr.number), '-R', repoSlug, '--body', reviewBody], { allowFail: true })
      }
    }
    throw new Error(`ARB reviewer rejected PR #${pr.number}: ${verdict.summary}`)
  }

  if (String(latestPr.state || '').toUpperCase() !== 'OPEN') {
    console.log(`PR #${pr.number} is now ${latestPr.state}; stopping before approval/merge.`)
    return
  }
  validateExpectedHeadSha(latestPr.headRefOid, verifiedHeadSha)
  if (String(latestPr.baseRefName || 'main') !== baseRef) {
    throw new Error(`PR #${pr.number} base branch changed during review (${baseRef} -> ${latestPr.baseRefName}); aborting approval and merge.`)
  }
  if (!latestEligibility.isSameRepo || !latestEligibility.isAllowedAuthor) {
    throw new Error(`PR #${pr.number} failed post-review eligibility re-check: ${latestEligibility.reason}`)
  }

  const remoteBaseRes = runCmd('git', ['ls-remote', '--heads', 'origin', baseRef], { cwd: candidateDir, allowFail: true })
  const currentRemoteBaseSha = (remoteBaseRes.status === 0 ? remoteBaseRes.stdout.trim().split(/\s+/)[0] : '').trim()
  if (!currentRemoteBaseSha) {
    throw new Error(
      `Fail-closed base check: unable to resolve current remote SHA for \`origin/${baseRef}\`; refusing to approve or merge.`
    )
  }
  if (currentRemoteBaseSha.toLowerCase() !== verifiedBaseSha.toLowerCase()) {
    throw new Error(
      `Base branch \`${baseRef}\` advanced during verification/review (${verifiedBaseSha.slice(0, 12)} -> ${currentRemoteBaseSha.slice(0, 12)}); re-run against latest \`${baseRef}\` before merging.`
    )
  }

  if (latestPr.isDraft && latestEligibility.isAutoImproveBranch) {
    runCmd('gh', ['pr', 'ready', String(pr.number), '-R', repoSlug], { allowFail: true })
  }

  if (latestEligibility.eligibleForApprove) {
    const approveRes = runCmd(
      'gh',
      [
        'api',
        `repos/${repoSlug}/pulls/${pr.number}/reviews`,
        '-X',
        'POST',
        '-f',
        `commit_id=${verifiedHeadSha}`,
        '-f',
        'event=APPROVE',
        '-f',
        `body=${reviewBody}`,
      ],
      { allowFail: true }
    )
    if (approveRes.status === 0) {
      console.log(`✅ Posted commit-bound APPROVED review on PR #${pr.number} @ ${verifiedHeadSha.slice(0, 12)}.`)
    } else {
      console.warn(`Could not post commit-bound APPROVE (${(approveRes.stderr || '').trim().slice(0, 180)}); posting review comment.`)
      runCmd('gh', ['pr', 'comment', String(pr.number), '-R', repoSlug, '--body', reviewBody])
    }
  } else {
    runCmd('gh', ['pr', 'comment', String(pr.number), '-R', repoSlug, '--body', reviewBody])
  }

  if (!latestEligibility.eligibleForAutoMerge) {
    console.log(`Skipping auto-merge for PR #${pr.number}: ${latestEligibility.reason}`)
    return
  }

  const commitMessages = runCmd('git', ['--no-pager', 'log', `${verifiedBaseSha}..HEAD`, '--format=%B'], {
    cwd: candidateDir,
    allowFail: true,
  }).stdout
  const trailers = extractCoAuthorTrailers(commitMessages)
  const squashSubject = `${pr.title} (#${pr.number})`
  const squashBody = buildSquashCommitBody({
    prNumber: pr.number,
    headSha: verifiedHeadSha,
    verdictSummary: verdict.summary,
    engine: engineLabel,
    trailers,
  })

  const mergeRes = mergePrWithRetry({
    prNumber: pr.number,
    repoSlug,
    headSha: verifiedHeadSha,
    subject: squashSubject,
    body: squashBody,
    env: process.env,
  })
  if (!mergeRes.ok) {
    throw new Error(`Failed to squash-merge approved PR #${pr.number} @ ${verifiedHeadSha.slice(0, 12)}: ${mergeRes.error}`)
  }

  setGitHubOutput('merged', 'true')
  console.log(`✅ PR #${pr.number} @ ${verifiedHeadSha.slice(0, 12)} approved and squash-merged into ${baseRef}!`)
  appendStepSummary(`### 🚀 Merged PR [#${pr.number}](${pr.url}) -> \`${baseRef}\`\n- **Verified Head Commit:** \`${verifiedHeadSha}\`\n- **Squash Subject:** \`${squashSubject}\`\n- **Preserved Trailers:** ${trailers.length > 0 ? trailers.map(t => `\`${t}\``).join(', ') : 'none'}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  main().catch(err => {
    console.error(`❌ pr-agent-review failed: ${err.message}`)
    process.exit(1)
  })
}
