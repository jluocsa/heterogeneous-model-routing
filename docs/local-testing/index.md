---
title: Zero-Spend Local HTTP/SSE Lab & Automated Verification
description: Run the credential-free loopback HTTP/SSE gateway with --fail-once fault injection and verify all 48 automated Python, PowerShell, and Bicep checks locally.
---

# Zero-Spend Local HTTP/SSE Lab &amp; Verification Matrix

<PageBrief
  stepLabel="OFFLINE LAB & TEST SUITE"
  readTime="3 min read"
  problem="Testing multi-region APIM routing, 429 Retry-After circuit breakers, and SSE error handling directly in Azure requires provisioning 7 accounts and inducing live throttling."
  takeaway="Run the zero-dependency Python loopback HTTP/SSE simulator locally in 5 seconds with explicit --fail-once fault injection and 48 automated tests—zero Azure spend or credentials."
  practicalUse="Run npm run verify or the Python/PowerShell/Bicep commands below to verify every contract locally before touching cloud resources."
/>

## 1. Run the Loopback HTTP/SSE Simulator Locally

Start the loopback-only server (`127.0.0.1` only; never makes outbound network calls) with explicit fault injection:

```bash
python -m lab.server --port 8080 \
  --fail-once foundry3/gpt-5.6-terra-ptu:429 \
  --fail-once foundry2/gpt-5-mini-ptu:429 \
  --fail-once foundry6:429
```

Exercise every scenario using [`examples/requests.http`](https://github.com/jluocsa/heterogeneous-model-routing/blob/main/examples/requests.http) or `curl`:

```bash
# Test GPT-5.6 PTU -> Standard spillover (observe x-lab-attempts: 2 & x-lab-deployment: gpt-5.6-terra-std)
curl -i http://127.0.0.1:8080/inference/v1/responses \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5.6-terra",
    "prompt_cache_key": "app:evaluator:v1:shard-0",
    "prompt_cache_options": {"mode": "explicit", "ttl": "30m"},
    "input": [{"role": "developer", "content": [{"type": "input_text", "text": "Static prefix", "prompt_cache_breakpoint": {"mode": "explicit"}}]}],
    "store": false
  }'

# Test Responses-only capability guard (returns HTTP 400 unsupported_operation)
curl -i http://127.0.0.1:8080/inference/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model": "gpt-6.2-sol", "messages": [{"role": "user", "content": "Hello"}]}'
```

## 2. Complete Automated Verification Matrix

| Verification Gate | Command | What It Verifies |
| :--- | :--- | :--- |
| **Sanitization &amp; Zero-Telemetry Gate** | `npm run check:sanitized` | Confirms zero customer identifiers, secrets, corporate emails, raw tenant GUIDs, internal npm feeds, or third-party trackers across all source files. |
| **Declarative Drift Check** | `python -m lab.render --check` | Fails if `policies/policy.xml` or `openapi.json` diverges from `config/routes.json`. |
| **Unit, Routing &amp; Loopback HTTP/SSE Suite (40 tests)** | `python -m unittest discover -s tests -p "test_*.py" -v` | Validates catalog schema, all 8 routes &amp; allowed operations, `gpt-6.2-sol` / `gpt-5-pro` Responses-only guards, `gpt-5.6-terra` PTU breakpoint stripping &amp; Standard restoration, same-account &amp; priority-pool 429 failover, `Retry-After` HTTP-date parsing, exact `102,400`-byte boundary, unbuffered SSE streaming, and JSON error preservation. |
| **Deterministic Scenario Runner (19 scenarios)** | `python -m lab.demo` | Executes end-to-end JSON scenario traces across all 8 routes, spillover paths, pool exhaustion (`503`), and non-replay of `500` errors. |
| **Browser Simulator Parity (64 states per alias)** | `npm run check:simulator` | Replays every alias, operation, fault mode, and toggle combination of the [Route Simulator](/simulator/) through `python -m lab.trace`, and fails if the browser trace differs from `lab/routing.py` in rejection code, backend attempts, cache-control rewriting, open pool circuits, or the outcome of the next request. |
| **Mocked PowerShell Preflight Tests (8 checks)** | `powershell -NoProfile -File .\tests\test_deploy.ps1` | Mocks `az` completely to verify default `what-if`, explicit `-Apply`, Consumption SKU rejection, missing Managed Identity, region/kind mismatch, missing deployment, CLI failure abort, and placeholder rejection. |
| **Bicep Compilation** | `az bicep build --file infra/main.bicep --outfile build/main.json` &amp; `foundation.bicep` | Validates strict Bicep types, `loadJsonContent` / `loadTextContent` bindings, and module contracts. |
| **Site Build &amp; Link Integrity** | `npm run docs:build && npm run check:links` | Verifies production VitePress compilation and 100% of rendered local hyperlinks and HTML fragments. |
