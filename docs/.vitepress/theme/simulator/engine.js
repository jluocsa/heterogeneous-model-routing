/**
 * Pure trace engine behind the browser Route Simulator.
 *
 * The route catalog is built from config/routes.json, which the caller passes in, so the
 * browser never carries its own copy of the routes. Every trace also returns structured
 * fields (rejection, attempts, openCircuits, nextRequest) next to the display strings.
 * scripts/check-simulator-parity.mjs compares those fields with the Python reference
 * model in lab/routing.py for every state the UI can reach.
 *
 * Keep this file free of imports so Node can load it without a bundler.
 */

/**
 * @typedef {'responses' | 'chat/completions'} Operation
 * @typedef {'healthy' | 'primary-429' | 'both-429' | 'primary-500'} FaultMode
 * @typedef {'none' | 'stripped' | 'forwarded'} CacheControls
 *
 * @typedef {object} RouteDef
 * @property {string} model
 * @property {string} tierLabel
 * @property {'direct' | 'deployment' | 'pool'} mode
 * @property {string} backend
 * @property {string} region
 * @property {string} accountKind
 * @property {string} deployment
 * @property {string} [fallbackDeployment]
 * @property {boolean} stripPrimaryCacheControls
 * @property {Operation[]} operations
 * @property {string} summary
 *
 * @typedef {object} Catalog
 * @property {string} apiPath
 * @property {RouteDef[]} routes
 * @property {{ id: string, members: string[] }} pool
 *
 * @typedef {object} TraceOptions
 * @property {Operation} operation
 * @property {FaultMode} faultMode
 * @property {boolean} includeCacheControls
 * @property {boolean} includeStatefulFlag
 * @property {boolean} streamSse
 *
 * @typedef {object} TraceAttempt
 * @property {number} num
 * @property {string} backend
 * @property {string} deployment
 * @property {number} status
 * @property {CacheControls} cacheControls
 * @property {string} note
 * @property {string} cacheControlsStatus
 *
 * @typedef {object} Trace
 * @property {number} finalStatus
 * @property {string | null} rejection Gateway error code when the request never reaches a backend.
 * @property {TraceAttempt[]} attempts
 * @property {{ backend: string, seconds: number }[]} openCircuits Pool breakers left open by this request.
 * @property {{ status: number, backend: string | null } | null} nextRequest What the next healthy call to this alias gets.
 * @property {string} verdict
 * @property {'ok' | 'warn' | 'err'} tone
 * @property {string} reason
 * @property {string} circuitState
 */

/** @type {Operation[]} */
export const OPERATIONS = ['responses', 'chat/completions']

/** @type {FaultMode[]} */
export const FAULT_MODES = ['healthy', 'primary-429', 'both-429', 'primary-500']

/** Retry-After carried by an injected 429; the default of MockTransport.fail_once in lab/mock.py. */
export const SIMULATED_RETRY_AFTER_SECONDS = 60

/** Display names for the tier ids used in config/routes.json. Other tiers are title-cased. */
const TIER_LABELS = {
  'frontier-reasoning': 'Frontier Reasoning',
  'workhorse-ptu-spillover': 'Workhorse PTU + Spillover',
  'fast-router': 'Fast Router',
  'priority-pool': 'Priority Pool (Circuit Breaker)',
  'regional-direct': 'Regional Direct (EU)',
  'legacy-migration': 'Legacy Migration Bridge',
}

/**
 * Editorial one-liners per public alias. An alias without an entry gets a summary derived
 * from the catalog, and the parity gate fails on an entry whose alias has left the catalog.
 */
export const ROUTE_SUMMARIES = {
  'gpt-6.2-sol': 'Frontier reasoning model — Responses API only (rejects Chat Completions before backend transport).',
  'gpt-5.6-terra':
    'Same-account PTU→Standard spillover. Strips unsupported prompt_cache_options/breakpoint on PTU attempt 1; restores them on Standard attempt 2.',
  'gpt-5-pro': 'Deep reasoning model — Responses API only with strict stateless guard (store: false).',
  'gpt-5-mini':
    'Same-account PTU→TPM spillover on foundry2 without tripping an account-wide breaker that would impact gpt-5-nano.',
  'gpt-5-nano': 'Ultra-low-latency direct route co-located on foundry2; isolated from gpt-5-mini-ptu throttling.',
  'gpt-4.1': 'Direct regional route pinned to Sweden Central for EU data-residency workloads.',
  'legacy-gpt-4o':
    'Classic Azure OpenAI account exposed behind the exact same modern /inference/v1/ contract during migration.',
}

const OPERATION_LABELS = { 'chat/completions': 'Chat Completions', responses: 'Responses' }

function unique(values) {
  return [...new Set(values)]
}

function titleCase(id) {
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ')
}

function derivedSummary(route, pool, tripSeconds) {
  if (route.mode === 'pool') {
    const [first, second] = pool.members
    return `Cross-account priority pool (${first} P1 → ${second} P2) with native APIM 429 Retry-After circuit breaking (${tripSeconds}s trip).`
  }
  if (route.mode === 'deployment') {
    return `Same-account ${route.deployment} → ${route.fallbackDeployment} spillover on ${route.backend} without tripping an account-wide breaker.`
  }
  const guard = route.operations.length === 1 ? ` ${OPERATION_LABELS[route.operations[0]]} API only.` : ''
  return `Direct single-attempt route to ${route.backend} (${route.region}); an upstream 429 is returned, never swapped for another model.${guard}`
}

/**
 * Build the simulator catalog from the parsed contents of config/routes.json.
 *
 * @param {any} config
 * @returns {Catalog}
 */
export function buildCatalog(config) {
  const resources = new Map(config.resources.map((resource) => [resource.id, resource]))
  const members = [...config.pool.members].sort((a, b) => a.priority - b.priority).map((member) => member.backend)
  const pool = { id: config.pool.id, members }
  const routes = config.routes.map((row) => {
    const targets = (row.mode === 'pool' ? members : [row.backend]).map((id) => resources.get(id))
    const kinds = unique(targets.map((resource) => resource.kind))
    const kind = kinds.length === 1 ? kinds[0] : 'mixed'
    const route = {
      model: row.model,
      tierLabel: TIER_LABELS[row.tier ?? 'general'] ?? titleCase(row.tier ?? 'general'),
      mode: row.mode,
      backend: row.backend,
      region: unique(targets.map((resource) => resource.region)).join(' / '),
      accountKind: row.mode === 'pool' ? `Pool (${kind})` : kind,
      deployment: row.deployment,
      fallbackDeployment: row.fallback_deployment,
      stripPrimaryCacheControls: row.strip_primary_cache_controls === true,
      operations: [...row.operations],
      summary: '',
    }
    route.summary = ROUTE_SUMMARIES[row.model] ?? derivedSummary(route, pool, config.pool.trip_seconds)
    return route
  })
  return { apiPath: config.api.path, routes, pool }
}

/**
 * The request body offered by "Copy Local Simulator curl" for the current UI state.
 *
 * @param {RouteDef} route
 * @param {TraceOptions} options
 * @returns {Record<string, unknown>}
 */
export function requestBody(route, options) {
  const body = { model: route.model }
  if (options.includeCacheControls) {
    body.prompt_cache_key = `app:${route.model.replace(/\./g, '-')}:v1:shard-0`
    body.prompt_cache_options = { mode: 'explicit', ttl: '30m' }
  }
  if (options.operation === 'responses') {
    body.input = options.includeCacheControls
      ? [{ role: 'developer', content: [{ type: 'input_text', text: 'Static T0 prefix', prompt_cache_breakpoint: { mode: 'explicit' } }] }]
      : 'Explain the routing path.'
    body.store = options.includeStatefulFlag
    if (options.includeStatefulFlag) body.previous_response_id = 'resp_stateful_blocked'
  } else {
    body.messages = [{ role: 'user', content: 'Explain the routing path.' }]
  }
  if (options.streamSse) body.stream = true
  return body
}

/**
 * @param {Catalog} catalog
 * @param {RouteDef} route
 * @param {TraceOptions} options
 * @returns {string}
 */
export function curlCommand(catalog, route, options) {
  const body = JSON.stringify(requestBody(route, options))
  return `curl -i http://127.0.0.1:8080/${catalog.apiPath}/${options.operation} \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`
}

const CACHE_NOTES = {
  none: 'No explicit cache controls in request',
  stripped: 'Stripped prompt_cache_options & prompt_cache_breakpoint (GPT-5.6 PTU-M safe); preserved prompt_cache_key',
  forwarded: 'Passed prompt_cache_options, breakpoints & prompt_cache_key intact',
  restored: 'RESTORED prompt_cache_options & prompt_cache_breakpoint from original-body for Standard PAYG leg!',
}

function rejected(code, reason) {
  return {
    finalStatus: 400,
    rejection: code,
    attempts: [],
    openCircuits: [],
    nextRequest: null,
    verdict: `REJECTED AT GATEWAY (${code})`,
    tone: 'err',
    reason,
    circuitState: 'Unchanged (blocked inbound)',
  }
}

/**
 * Trace one request through the gateway contract.
 *
 * @param {Catalog} catalog
 * @param {RouteDef} route
 * @param {TraceOptions} options
 * @returns {Trace}
 */
export function trace(catalog, route, options) {
  const r = route
  const op = options.operation

  // Inbound guards run in policy.xml order: the stateless Responses check, then operation compatibility.
  if (op === 'responses' && options.includeStatefulFlag) {
    return rejected(
      'stateless_requests_only',
      'APIM rejects previous_response_id / conversation / store=true before touching any backend so multi-account failover never breaks state.',
    )
  }
  if (!r.operations.includes(op)) {
    return rejected(
      'unsupported_operation',
      `${r.model} supports only ${r.operations.join(', ')} — APIM blocks invalid ${OPERATION_LABELS[op]} calls at the edge without wasting backend quota.`,
    )
  }

  const isPool = r.mode === 'pool'
  const [poolPrimary, poolSecondary] = catalog.pool.members
  const primaryBackend = isPool ? poolPrimary : r.backend
  const secondaryBackend = isPool ? poolSecondary : r.backend
  const secondaryDeployment = r.mode === 'deployment' && r.fallbackDeployment ? r.fallbackDeployment : r.deployment

  // Only the fallback leg of a deployment route replays the untouched original body.
  /** @type {CacheControls} */
  const primaryCache = !options.includeCacheControls ? 'none' : r.stripPrimaryCacheControls ? 'stripped' : 'forwarded'
  /** @type {CacheControls} */
  const secondaryCache = r.mode === 'deployment' && primaryCache === 'stripped' ? 'forwarded' : primaryCache

  /** @type {TraceAttempt[]} */
  const attempts = []
  const attempt = (backend, deployment, status, cacheControls, note, cacheControlsStatus = CACHE_NOTES[cacheControls]) => {
    attempts.push({ num: attempts.length + 1, backend, deployment, status, cacheControls, note, cacheControlsStatus })
  }

  // A pool member opens its breaker on 429; the next healthy call goes to the first member still closed.
  const finish = (finalStatus, presentation) => {
    const openCircuits = isPool
      ? attempts
          .filter((item) => item.status === 429)
          .map((item) => ({ backend: item.backend, seconds: SIMULATED_RETRY_AFTER_SECONDS }))
      : []
    const closed = catalog.pool.members.find((member) => !openCircuits.some((open) => open.backend === member))
    const nextRequest = !isPool
      ? { status: 200, backend: r.backend }
      : closed
        ? { status: 200, backend: closed }
        : { status: 503, backend: null }
    return { finalStatus, rejection: null, attempts, openCircuits, nextRequest, ...presentation(nextRequest) }
  }

  if (options.faultMode === 'healthy') {
    attempt(
      primaryBackend,
      r.deployment,
      200,
      primaryCache,
      options.streamSse ? 'Unbuffered SSE stream (buffer-response="false")' : 'JSON 200 OK via Managed Identity',
    )
    return finish(200, () => ({
      verdict: `200 OK · ${primaryBackend} / ${r.deployment}`,
      tone: 'ok',
      reason: 'Single-hop Managed Identity route; client API keys stripped inbound.',
      circuitState: isPool ? `${poolPrimary} CLOSED (healthy P1)` : 'No account breaker (direct/deployment)',
    }))
  }

  if (options.faultMode === 'primary-500') {
    attempt(
      primaryBackend,
      r.deployment,
      500,
      primaryCache,
      'Returned upstream 500 immediately — APIM NEVER auto-replays 5xx/408/401/403 to avoid duplicate inference.',
    )
    return finish(500, () => ({
      verdict: '500 UPSTREAM PRESERVED (No Unsafe Replay)',
      tone: 'warn',
      reason: 'Retry condition strictly matches StatusCode == 429 on non-direct routes; 5xx errors pass back cleanly.',
      circuitState: isPool ? `${poolPrimary} CLOSED (429-only breaker)` : 'No breaker tripped',
    }))
  }

  // 429 scenarios
  attempt(
    primaryBackend,
    r.deployment,
    429,
    primaryCache,
    `Primary throttled (HTTP 429 + Retry-After: ${SIMULATED_RETRY_AFTER_SECONDS}). Buffered request body ready for bounded replay.`,
  )

  if (r.mode === 'direct') {
    return finish(429, () => ({
      verdict: '429 RETURNED (Direct Route — No Silent Model Swap)',
      tone: 'warn',
      reason: `${r.model} uses mode="direct"; gateway preserves 429 rather than silently degrading to a different model family.`,
      circuitState: 'Direct route (no pool breaker)',
    }))
  }

  const secondStatus = options.faultMode === 'both-429' ? 429 : 200
  attempt(
    secondaryBackend,
    secondaryDeployment,
    secondStatus,
    secondaryCache,
    secondStatus === 200
      ? r.mode === 'deployment'
        ? `Same-account spillover succeeded on ${secondaryDeployment} (replayed cleanly from original-body)`
        : `Priority-pool failover succeeded on ${secondaryBackend} (${poolPrimary} circuit tripped for Retry-After)`
      : 'Secondary also throttled (HTTP 429). Bounded retry budget (count="1") exhausted; returns JSON 429 (even if stream=true).',
    secondaryCache !== primaryCache ? CACHE_NOTES.restored : CACHE_NOTES[secondaryCache],
  )

  if (secondStatus === 200) {
    return finish(200, () => ({
      verdict: `200 OK AFTER SPILLOVER · ${secondaryBackend} / ${secondaryDeployment}`,
      tone: 'ok',
      reason:
        r.mode === 'deployment'
          ? `Rewrote model to ${secondaryDeployment} on ${secondaryBackend} without tripping an account-wide breaker.`
          : `Tripped ${poolPrimary} circuit breaker (honoring Retry-After) and shifted subsequent traffic to ${poolSecondary} until recovery.`,
      circuitState: isPool
        ? `${poolPrimary} OPEN (${SIMULATED_RETRY_AFTER_SECONDS}s) · ${poolSecondary} CLOSED`
        : 'None (deployment-scoped spillover preserves sibling models)',
    }))
  }

  return finish(429, (nextRequest) => ({
    verdict:
      nextRequest.status === 503
        ? '429 BOUNDED BUDGET EXHAUSTED (Next Pool Call -> 503)'
        : '429 BOUNDED BUDGET EXHAUSTED (Retry-After Preserved)',
    tone: 'err',
    reason: isPool
      ? `Both ${poolPrimary} and ${poolSecondary} circuits are now open; subsequent requests immediately return HTTP 503 with Retry-After.`
      : 'Both primary PTU and fallback Standard deployments returned 429; gateway preserves Retry-After cleanly.',
    circuitState: isPool
      ? `${poolPrimary} OPEN · ${poolSecondary} OPEN -> 503`
      : 'None (deployment-scoped spillover preserves sibling models)',
  }))
}
