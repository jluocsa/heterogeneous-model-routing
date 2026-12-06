import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SELF = path.resolve(fileURLToPath(import.meta.url))

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'cache', 'build', '__pycache__'])
const TEXT_EXTS = new Set([
  '.md', '.vue', '.mts', '.ts', '.js', '.mjs', '.py', '.html',
  '.kql', '.xml', '.bicep', '.svg', '.yml', '.yaml', '.json', '.ps1', '.http', '.cff',
])

// Public well-known Azure built-in role IDs and synthetic test-only placeholder GUIDs.
const ALLOWED_PUBLIC_GUIDS = new Set([
  '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd', // Azure Built-In Role: Cognitive Services OpenAI User
  '00000000-0000-0000-0000-000000000000', // Synthetic zero placeholder in mocked unit tests
  '11111111-1111-1111-1111-111111111111', // Synthetic mock managed identity principalId in tests
])

const FORBIDDEN_RULES = [
  { id: 'CONFIDENTIAL_BANNER', regex: /\b(customer-confidential|microsoft\s+confidential|internal\s+use\s+only|do\s+not\s+distribute)\b/gi, reason: 'Confidentiality banner not permitted in public repo' },
  { id: 'INTERNAL_EMAIL', regex: /[a-z0-9._%+-]+@microsoft\.com\b/gi, reason: 'Corporate email address detected' },
  { id: 'RAW_GUID', regex: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, reason: 'Raw tenant/subscription/object GUID detected' },
  { id: 'INTERNAL_FEED', regex: /pkgs\.visualstudio\.com/gi, reason: 'Internal Azure Artifacts npm feed URL must not appear in lockfiles or docs' },
  { id: 'TRACKER', regex: /goatcounter|gc\.zgo\.at/gi, reason: 'Third-party analytics tracker violates Zero Telemetry guarantee' },
]

const localTermsPath = path.join(ROOT, '.sanitize-local.txt')
if (fs.existsSync(localTermsPath)) {
  const escapeTerm = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  const ciTerms = []
  const csTerms = []
  const emailDomains = []

  for (const rawLine of fs.readFileSync(localTermsPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('@') && line.length > 1) emailDomains.push(escapeTerm(line.slice(1)))
    else if (line.startsWith('case:') && line.length > 5) csTerms.push(escapeTerm(line.slice(5).trim()))
    else ciTerms.push(escapeTerm(line))
  }

  if (ciTerms.length > 0) {
    FORBIDDEN_RULES.push({
      id: 'LOCAL_DENYLIST',
      regex: new RegExp(`\\b(${ciTerms.join('|')})\\b`, 'gi'),
      reason: 'Local denylist identifier must be stripped',
    })
  }
  if (csTerms.length > 0) {
    FORBIDDEN_RULES.push({
      id: 'LOCAL_DENYLIST_CASE',
      regex: new RegExp(`\\b(${csTerms.join('|')})\\b`, 'g'),
      reason: 'Local case-sensitive denylist acronym must be stripped',
    })
  }
  if (emailDomains.length > 0) {
    FORBIDDEN_RULES.push({
      id: 'LOCAL_EMAIL_DOMAIN',
      regex: new RegExp(`[a-z0-9._%+-]+@(${emailDomains.join('|')})\\b`, 'gi'),
      reason: 'Local denylist email address detected',
    })
  }
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const violations = []
let scannedTextFiles = 0

for (const file of walk(ROOT)) {
  if (path.resolve(file) === SELF || path.resolve(file) === localTermsPath) continue
  const ext = path.extname(file).toLowerCase()
  const rel = path.relative(ROOT, file)

  if (path.basename(file) === 'package-lock.json') {
    const content = fs.readFileSync(file, 'utf8')
    for (const m of content.matchAll(/pkgs\.visualstudio\.com/gi)) {
      violations.push(`${rel}: [INTERNAL_FEED] "${m[0]}" — Lockfile must resolve from public registry.npmjs.org`)
    }
  } else if (TEXT_EXTS.has(ext)) {
    scannedTextFiles++
    const content = fs.readFileSync(file, 'utf8')
    for (const rule of FORBIDDEN_RULES) {
      for (const m of content.matchAll(rule.regex)) {
        if (rule.id === 'RAW_GUID' && ALLOWED_PUBLIC_GUIDS.has(m[0].toLowerCase())) continue
        violations.push(`${rel}: [${rule.id}] "${m[0]}" — ${rule.reason}`)
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`❌ Sanitization check FAILED with ${violations.length} violation(s):`)
  for (const v of violations) console.error('  -', v)
  process.exit(1)
}

console.log(`✅ Sanitization gate PASSED (${scannedTextFiles} source files verified clean).`)
