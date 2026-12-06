<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

interface RouteDef {
  model: string
  tier: string
  mode: 'direct' | 'deployment' | 'pool'
  backend: string
  region: string
  accountKind: 'AIServices' | 'OpenAI' | 'Pool (AIServices)'
  deployment: string
  fallbackDeployment?: string
  stripPrimaryCacheControls?: boolean
  operations: ('chat/completions' | 'responses')[]
  summary: string
}

const ROUTES: RouteDef[] = [
  {
    model: 'gpt-6.2-sol',
    tier: 'Frontier Reasoning',
    mode: 'direct',
    backend: 'foundry3',
    region: 'eastus2',
    accountKind: 'AIServices',
    deployment: 'gpt-6.2-sol',
    operations: ['responses'],
    summary: 'Frontier reasoning model — Responses API only (rejects Chat Completions before backend transport).',
  },
  {
    model: 'gpt-5.6-terra',
    tier: 'Workhorse PTU + Spillover',
    mode: 'deployment',
    backend: 'foundry3',
    region: 'eastus2',
    accountKind: 'AIServices',
    deployment: 'gpt-5.6-terra-ptu',
    fallbackDeployment: 'gpt-5.6-terra-std',
    stripPrimaryCacheControls: true,
    operations: ['chat/completions', 'responses'],
    summary: 'Same-account PTU→Standard spillover. Strips unsupported prompt_cache_options/breakpoint on PTU attempt 1; restores them on Standard attempt 2.',
  },
  {
    model: 'gpt-5-pro',
    tier: 'Frontier Reasoning',
    mode: 'direct',
    backend: 'foundry3',
    region: 'eastus2',
    accountKind: 'AIServices',
    deployment: 'gpt-5-pro',
    operations: ['responses'],
    summary: 'Deep reasoning model — Responses API only with strict stateless guard (store: false).',
  },
  {
    model: 'gpt-5-mini',
    tier: 'Workhorse PTU + Spillover',
    mode: 'deployment',
    backend: 'foundry2',
    region: 'centralus',
    accountKind: 'AIServices',
    deployment: 'gpt-5-mini-ptu',
    fallbackDeployment: 'gpt-5-mini-tpm',
    operations: ['chat/completions', 'responses'],
    summary: 'Same-account PTU→TPM spillover on foundry2 without tripping an account-wide breaker that would impact gpt-5-nano.',
  },
  {
    model: 'gpt-5-nano',
    tier: 'Fast Router',
    mode: 'direct',
    backend: 'foundry2',
    region: 'centralus',
    accountKind: 'AIServices',
    deployment: 'gpt-5-nano',
    operations: ['chat/completions', 'responses'],
    summary: 'Ultra-low-latency direct route co-located on foundry2; isolated from gpt-5-mini-ptu throttling.',
  },
  {
    model: 'gpt-5.4-mini',
    tier: 'Priority Pool (Circuit Breaker)',
    mode: 'pool',
    backend: 'gpt54mini-pool',
    region: 'eastus2',
    accountKind: 'Pool (AIServices)',
    deployment: 'gpt-5.4-mini',
    operations: ['chat/completions', 'responses'],
    summary: 'Cross-account priority pool (foundry6 P1 → foundry7 P2) with native APIM 429 Retry-After circuit breaking (60s trip).',
  },
  {
    model: 'gpt-4.1',
    tier: 'Regional Direct (EU)',
    mode: 'direct',
    backend: 'foundry1',
    region: 'swedencentral',
    accountKind: 'AIServices',
    deployment: 'gpt-4.1',
    operations: ['chat/completions', 'responses'],
    summary: 'Direct regional route pinned to Sweden Central for EU data-residency workloads.',
  },
  {
    model: 'legacy-gpt-4o',
    tier: 'Legacy Migration Bridge',
    mode: 'direct',
    backend: 'foundry4',
    region: 'eastus2',
    accountKind: 'OpenAI',
    deployment: 'legacy-gpt-4o',
    operations: ['chat/completions', 'responses'],
    summary: 'Classic Azure OpenAI account exposed behind the exact same modern /inference/v1/ contract during migration.',
  },
]

const selectedModel = ref('gpt-5.6-terra')
const operation = ref<'responses' | 'chat/completions'>('responses')
const faultMode = ref<'healthy' | 'primary-429' | 'both-429' | 'primary-500'>('primary-429')
const includeCacheControls = ref(true)
const includeStatefulFlag = ref(false)
const streamSse = ref(true)
const copiedCurl = ref(false)

const route = computed(() => ROUTES.find((r) => r.model === selectedModel.value) || ROUTES[0])

interface SimAttempt {
  num: number
  backend: string
  deployment: string
  status: number
  note: string
  cacheControlsStatus: string
}

const sim = computed(() => {
  const r = route.value
  const op = operation.value

  // Inbound guard 1: Stateless Responses check
  if (op === 'responses' && includeStatefulFlag.value) {
    return {
      finalStatus: 400,
      verdict: 'REJECTED AT GATEWAY (stateless_requests_only)',
      tone: 'err',
      reason: 'APIM rejects previous_response_id / conversation / store=true before touching any backend so multi-account failover never breaks state.',
      attempts: [] as SimAttempt[],
      circuitState: 'Unchanged (blocked inbound)',
    }
  }

  // Inbound guard 2: Operation compatibility check
  if (!r.operations.includes(op)) {
    return {
      finalStatus: 400,
      verdict: 'REJECTED AT GATEWAY (unsupported_operation)',
      tone: 'err',
      reason: `${r.model} supports only ${r.operations.join(', ')} — APIM blocks invalid Chat Completions calls at the edge without wasting backend quota.`,
      attempts: [] as SimAttempt[],
      circuitState: 'Unchanged (blocked inbound)',
    }
  }

  const attempts: SimAttempt[] = []
  const primaryBackend = r.mode === 'pool' ? 'foundry6' : r.backend
  const secondaryBackend = r.mode === 'pool' ? 'foundry7' : r.backend
  const secondaryDeployment = r.mode === 'deployment' && r.fallbackDeployment ? r.fallbackDeployment : r.deployment

  const ptuCacheNote = includeCacheControls.value
    ? r.stripPrimaryCacheControls
      ? 'Stripped prompt_cache_options & prompt_cache_breakpoint (GPT-5.6 PTU-M safe); preserved prompt_cache_key'
      : 'Passed prompt_cache_options, breakpoints & prompt_cache_key intact'
    : 'No explicit cache controls in request'

  if (faultMode.value === 'healthy') {
    attempts.push({
      num: 1,
      backend: primaryBackend,
      deployment: r.deployment,
      status: 200,
      note: streamSse.value ? 'Unbuffered SSE stream (buffer-response="false")' : 'JSON 200 OK via Managed Identity',
      cacheControlsStatus: ptuCacheNote,
    })
    return {
      finalStatus: 200,
      verdict: `200 OK · ${primaryBackend} / ${r.deployment}`,
      tone: 'ok',
      reason: 'Single-hop Managed Identity route; client API keys stripped inbound.',
      attempts,
      circuitState: r.mode === 'pool' ? 'foundry6 CLOSED (healthy P1)' : 'No account breaker (direct/deployment)',
    }
  }

  if (faultMode.value === 'primary-500') {
    attempts.push({
      num: 1,
      backend: primaryBackend,
      deployment: r.deployment,
      status: 500,
      note: 'Returned upstream 500 immediately — APIM NEVER auto-replays 5xx/408/401/403 to avoid duplicate inference.',
      cacheControlsStatus: ptuCacheNote,
    })
    return {
      finalStatus: 500,
      verdict: `500 UPSTREAM PRESERVED (No Unsafe Replay)`,
      tone: 'warn',
      reason: 'Retry condition strictly matches StatusCode == 429 on non-direct routes; 5xx errors pass back cleanly.',
      attempts,
      circuitState: r.mode === 'pool' ? 'foundry6 CLOSED (429-only breaker)' : 'No breaker tripped',
    }
  }

  // 429 scenarios
  attempts.push({
    num: 1,
    backend: primaryBackend,
    deployment: r.deployment,
    status: 429,
    note: 'Primary throttled (HTTP 429 + Retry-After: 60). Buffered request body ready for bounded replay.',
    cacheControlsStatus: ptuCacheNote,
  })

  if (r.mode === 'direct') {
    return {
      finalStatus: 429,
      verdict: `429 RETURNED (Direct Route — No Silent Model Swap)`,
      tone: 'warn',
      reason: `${r.model} uses mode="direct"; gateway preserves 429 rather than silently degrading to a different model family.`,
      attempts,
      circuitState: 'Direct route (no pool breaker)',
    }
  }

  const secondStatus = faultMode.value === 'both-429' ? 429 : 200
  const secondCacheNote = includeCacheControls.value
    ? r.stripPrimaryCacheControls
      ? 'RESTORED prompt_cache_options & prompt_cache_breakpoint from original-body for Standard PAYG leg!'
      : 'Passed prompt_cache_options, breakpoints & prompt_cache_key intact'
    : 'No explicit cache controls in request'

  attempts.push({
    num: 2,
    backend: secondaryBackend,
    deployment: secondaryDeployment,
    status: secondStatus,
    note:
      secondStatus === 200
        ? r.mode === 'deployment'
          ? `Same-account spillover succeeded on ${secondaryDeployment} (replayed cleanly from original-body)`
          : `Priority-pool failover succeeded on ${secondaryBackend} (foundry6 circuit tripped for Retry-After)`
        : 'Secondary also throttled (HTTP 429). Bounded retry budget (count="1") exhausted; returns JSON 429 (even if stream=true).',
    cacheControlsStatus: secondCacheNote,
  })

  return {
    finalStatus: secondStatus,
    verdict:
      secondStatus === 200
        ? `200 OK AFTER SPILLOVER · ${secondaryBackend} / ${secondaryDeployment}`
        : `429 BOUNDED BUDGET EXHAUSTED (Next Pool Call -> 503)`,
    tone: secondStatus === 200 ? 'ok' : 'err',
    reason:
      secondStatus === 200
        ? r.mode === 'deployment'
          ? `Rewrote model to ${secondaryDeployment} on ${secondaryBackend} without tripping an account-wide breaker.`
          : `Tripped foundry6 circuit breaker (honoring Retry-After) and shifted subsequent traffic to foundry7 until recovery.`
        : r.mode === 'pool'
          ? 'Both foundry6 and foundry7 circuits are now open; subsequent requests immediately return HTTP 503 with Retry-After.'
          : 'Both primary PTU and fallback Standard deployments returned 429; gateway preserves Retry-After cleanly.',
    attempts,
    circuitState:
      r.mode === 'pool'
        ? secondStatus === 200
          ? 'foundry6 OPEN (60s) · foundry7 CLOSED'
          : 'foundry6 OPEN · foundry7 OPEN -> 503'
        : 'None (deployment-scoped spillover preserves sibling models)',
  }
})

const curlSnippet = computed(() => {
  const r = route.value
  const op = operation.value
  const body: Record<string, unknown> = { model: r.model }
  if (includeCacheControls.value) {
    body.prompt_cache_key = `app:${r.model.replace(/\./g, '-')}:v1:shard-0`
    body.prompt_cache_options = { mode: 'explicit', ttl: '30m' }
  }
  if (op === 'responses') {
    body.input = includeCacheControls.value
      ? [{ role: 'developer', content: [{ type: 'input_text', text: 'Static T0 prefix', prompt_cache_breakpoint: { mode: 'explicit' } }] }]
      : 'Explain the routing path.'
    body.store = includeStatefulFlag.value
    if (includeStatefulFlag.value) body.previous_response_id = 'resp_stateful_blocked'
  } else {
    body.messages = [{ role: 'user', content: 'Explain the routing path.' }]
  }
  if (streamSse.value) body.stream = true

  return `curl -i http://127.0.0.1:8080/inference/v1/${op} \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(body)}'`
})

async function copyCurl() {
  try {
    await navigator.clipboard.writeText(curlSnippet.value)
    copiedCurl.value = true
    setTimeout(() => { copiedCurl.value = false }, 2000)
  } catch {}
}

onMounted(() => {
  if (typeof window === 'undefined' || !window.location?.search) return
  const params = new URLSearchParams(window.location.search)
  const m = params.get('model')
  if (m && ROUTES.some((r) => r.model === m)) selectedModel.value = m
  const op = params.get('op')
  if (op === 'responses' || op === 'chat/completions') operation.value = op
  const fault = params.get('fault')
  if (fault === 'healthy' || fault === 'primary-429' || fault === 'both-429' || fault === 'primary-500') {
    faultMode.value = fault
  }
  const cache = params.get('cache')
  if (cache === '0' || cache === 'false') includeCacheControls.value = false
  else if (cache === '1' || cache === 'true') includeCacheControls.value = true
  const stateful = params.get('stateful')
  if (stateful === '1' || stateful === 'true') includeStatefulFlag.value = true
  else if (stateful === '0' || stateful === 'false') includeStatefulFlag.value = false
  const stream = params.get('stream')
  if (stream === '0' || stream === 'false') streamSse.value = false
  else if (stream === '1' || stream === 'true') streamSse.value = true
})
</script>

<template>
  <div class="rs-box">
    <div class="rs-head">
      <div>
        <span class="rs-kicker">INTERACTIVE BROWSER SIMULATOR &middot; ZERO TELEMETRY</span>
        <strong class="rs-title">Heterogeneous Model Routing, Capability Guards &amp; 429 Spillover Trace</strong>
      </div>
      <button type="button" class="rs-btn" @click="copyCurl">
        {{ copiedCurl ? '✓ Copied Local curl' : 'Copy Local Simulator curl' }}
      </button>
    </div>

    <div class="rs-controls">
      <label>
        <span>Public Model Alias</span>
        <select v-model="selectedModel">
          <option v-for="r in ROUTES" :key="r.model" :value="r.model">
            {{ r.model }} — {{ r.tier }} ({{ r.region }})
          </option>
        </select>
      </label>

      <label>
        <span>Client Operation (`/inference/v1/...`)</span>
        <select v-model="operation">
          <option value="responses">POST /responses (OpenAI v1 Responses)</option>
          <option value="chat/completions">POST /chat/completions (OpenAI v1 Chat)</option>
        </select>
      </label>

      <label>
        <span>Backend Fault Injection</span>
        <select v-model="faultMode">
          <option value="healthy">Healthy (200 OK on primary)</option>
          <option value="primary-429">Primary Throttled (HTTP 429 + Retry-After)</option>
          <option value="both-429">Both Primary &amp; Secondary Throttled (429 &rarr; 429)</option>
          <option value="primary-500">Primary Upstream Error (HTTP 500 — no replay)</option>
        </select>
      </label>
    </div>

    <div class="rs-toggles">
      <label class="rs-check">
        <input v-model="includeCacheControls" type="checkbox" />
        <span>Include <code>prompt_cache_options</code> + <code>prompt_cache_breakpoint</code></span>
      </label>
      <label class="rs-check">
        <input v-model="streamSse" type="checkbox" />
        <span><code>"stream": true</code> (unbuffered SSE)</span>
      </label>
      <label class="rs-check">
        <input v-model="includeStatefulFlag" type="checkbox" />
        <span>Inject stateful <code>previous_response_id</code> / <code>store: true</code></span>
      </label>
    </div>

    <div class="rs-meta-strip">
      <span><strong>Mode:</strong> <code>{{ route.mode }}</code></span>
      <span><strong>Backend:</strong> <code>{{ route.backend }}</code> ({{ route.accountKind }})</span>
      <span><strong>Region:</strong> <code>{{ route.region }}</code></span>
      <span><strong>Allowed Ops:</strong> <code>{{ route.operations.join(', ') }}</code></span>
    </div>
    <p class="rs-route-summary">{{ route.summary }}</p>

    <div :class="['rs-verdict', `tone-${sim.tone}`]">
      <div class="rs-verdict-top">
        <strong>{{ sim.verdict }}</strong>
        <span class="rs-circuit">{{ sim.circuitState }}</span>
      </div>
      <p>{{ sim.reason }}</p>
    </div>

    <div v-if="sim.attempts.length" class="rs-attempts">
      <div v-for="a in sim.attempts" :key="a.num" class="rs-attempt">
        <div class="rs-attempt-head">
          <span class="rs-step">Attempt {{ a.num }}</span>
          <code>{{ a.backend }} &rarr; {{ a.deployment }}</code>
          <span :class="['rs-code', a.status === 200 ? 'ok' : a.status === 429 ? 'warn' : 'err']">HTTP {{ a.status }}</span>
        </div>
        <div class="rs-attempt-note">{{ a.note }}</div>
        <div class="rs-attempt-cache"><strong>Payload Cache Controls:</strong> {{ a.cacheControlsStatus }}</div>
      </div>
    </div>

    <div class="rs-curl">
      <div class="rs-curl-lbl">Run identically against the offline loopback server (<code>python -m lab.server</code>):</div>
      <pre><code>{{ curlSnippet }}</code></pre>
    </div>
  </div>
</template>

<style scoped>
.rs-box {
  margin: 20px 0;
  padding: 20px 22px;
  border: 1px solid var(--ms-border-subtle);
  border-top: 3px solid var(--vp-c-brand-1);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  box-shadow: var(--ms-shadow-sm);
}
.rs-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 10px;
  padding-bottom: 12px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--ms-border-subtle);
}
.rs-kicker {
  display: block;
  font-size: 0.68rem;
  font-weight: 700;
  letter-spacing: 0.075em;
  color: var(--vp-c-brand-1);
  margin-bottom: 2px;
}
.rs-title {
  display: block;
  font-size: 0.98rem;
  color: var(--vp-c-text-1);
}
.rs-btn {
  padding: 5px 12px;
  border-radius: 5px;
  border: 1px solid var(--vp-c-brand-1);
  background: var(--vp-c-bg);
  color: var(--vp-c-brand-1);
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}
.rs-btn:hover {
  background: var(--vp-c-brand-1);
  color: #fff;
}
.rs-controls {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.rs-controls label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--vp-c-text-2);
}
.rs-controls select {
  padding: 7px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 5px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 0.85rem;
}
.rs-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 18px;
  margin-bottom: 12px;
}
.rs-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8rem;
  color: var(--vp-c-text-1);
  cursor: pointer;
}
.rs-meta-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  font-size: 0.8rem;
  color: var(--vp-c-text-2);
}
.rs-route-summary {
  margin: 8px 0 12px;
  font-size: 0.84rem;
  color: var(--vp-c-text-2);
}
.rs-verdict {
  padding: 12px 14px;
  border-radius: 6px;
  border-left: 4px solid #0f766e;
  background: rgba(15, 118, 110, 0.08);
  margin-bottom: 12px;
}
.rs-verdict.tone-warn {
  border-left-color: #d97706;
  background: rgba(217, 119, 6, 0.09);
}
.rs-verdict.tone-err {
  border-left-color: #dc2626;
  background: rgba(220, 38, 38, 0.09);
}
.rs-verdict-top {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 0.88rem;
}
.rs-circuit {
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--vp-c-text-2);
}
.rs-verdict p {
  margin: 6px 0 0;
  font-size: 0.82rem;
  color: var(--vp-c-text-1);
}
.rs-attempts {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}
.rs-attempt {
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  font-size: 0.81rem;
}
.rs-attempt-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 4px;
}
.rs-step {
  font-weight: 700;
  color: var(--vp-c-brand-1);
}
.rs-code {
  margin-left: auto;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.74rem;
  font-weight: 700;
}
.rs-code.ok { background: rgba(15, 118, 110, 0.14); color: #0f766e; }
.rs-code.warn { background: rgba(217, 119, 6, 0.15); color: #b45309; }
.rs-code.err { background: rgba(220, 38, 38, 0.14); color: #b91c1c; }
.rs-attempt-note { color: var(--vp-c-text-1); }
.rs-attempt-cache { color: var(--vp-c-text-2); margin-top: 3px; font-size: 0.78rem; }
.rs-curl-lbl { font-size: 0.78rem; color: var(--vp-c-text-2); margin-bottom: 4px; }
.rs-curl pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  overflow-x: auto;
  font-size: 0.76rem;
}
</style>
