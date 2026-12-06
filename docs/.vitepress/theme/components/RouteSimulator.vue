<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import routesConfig from '../../../../config/routes.json'
import { buildCatalog, curlCommand, trace } from '../simulator/engine.js'

// The catalog is built from config/routes.json and the trace logic lives in ../simulator/engine.js,
// which scripts/check-simulator-parity.mjs holds to the Python reference model in lab/routing.py.
const catalog = buildCatalog(routesConfig)
const ROUTES = catalog.routes

const selectedModel = ref((ROUTES.find((r) => r.stripPrimaryCacheControls) || ROUTES[0]).model)
const operation = ref<'responses' | 'chat/completions'>('responses')
const faultMode = ref<'healthy' | 'primary-429' | 'both-429' | 'primary-500'>('primary-429')
const includeCacheControls = ref(true)
const includeStatefulFlag = ref(false)
const streamSse = ref(true)
const copiedCurl = ref(false)

const route = computed(() => ROUTES.find((r) => r.model === selectedModel.value) || ROUTES[0])
const options = computed(() => ({
  operation: operation.value,
  faultMode: faultMode.value,
  includeCacheControls: includeCacheControls.value,
  includeStatefulFlag: includeStatefulFlag.value,
  streamSse: streamSse.value,
}))
const sim = computed(() => trace(catalog, route.value, options.value))
const curlSnippet = computed(() => curlCommand(catalog, route.value, options.value))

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
            {{ r.model }} — {{ r.tierLabel }} ({{ r.region }})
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
