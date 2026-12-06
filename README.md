# Heterogeneous Multi-Model Routing on Azure

**No single model fits all — declarative spec-driven multi-model routing for Azure API Management & Microsoft Foundry: OpenAPI 3.0.3, generated APIM XML, Responses-only capability guards, SKU-aware GPT-5.6 PTU spillover, keyless Managed Identity Bicep, and a zero-spend offline HTTP/SSE failover simulator.**

[![Live Docs & Simulator](https://img.shields.io/badge/Live_Docs_%26_Simulator-GitHub_Pages-0078d4?style=flat-square)](https://jluocsa.github.io/heterogeneous-model-routing/)
[![Interactive Route Simulator](https://img.shields.io/badge/Route_%26_429_Simulator-8_Models_%C2%B7_3_Regions-0f766e?style=flat-square)](https://jluocsa.github.io/heterogeneous-model-routing/simulator/)
[![Automated Tests](https://img.shields.io/badge/Verified_Tests-40_Python_%2B_8_PS_%2B_Bicep-2563eb?style=flat-square)](docs/local-testing/index.md)
[![License: MIT & CC BY 4.0](https://img.shields.io/badge/License-MIT_%2F_CC_BY_4.0-475569?style=flat-square)](LICENSE)

---

### Watch the 1:41 Intro Trailer

[![Watch the 1:41 Heterogeneous Multi-Model Routing Intro Trailer](docs/public/video/readme-video-card.png)](https://jluocsa.github.io/heterogeneous-model-routing/#trailer)

> Direct browser playback with sound, live Route Simulator proof, and synchronized captions on the [live site](https://jluocsa.github.io/heterogeneous-model-routing/#trailer) — or [stream / download the 1080p MP4 directly](https://jluocsa.github.io/heterogeneous-model-routing/video/heterogeneous-model-routing-intro.mp4?v=1).

---

## Why Heterogeneous Multi-Model Routing?

Production enterprise AI applications no longer send every prompt to one model. Modern agentic workloads combine **low-latency nano/mini routers**, **PTU-backed workhorses with PAYG burst spillover**, **Responses-API-only frontier reasoning models (`gpt-6.2-sol`, `gpt-5-pro`)**, and **pinned legacy deployments (`gpt-4.1`, `legacy-gpt-4o`)** spread across staggered Azure regions and mixed **Microsoft Foundry `AIServices` + classic Azure OpenAI** accounts.

This repository provides a **deterministic, spec-driven AI gateway reference implementation** (not an opaque ML prompt classifier):

- **One single source of truth ([`config/routes.json`](config/routes.json)):** Generates [`policies/policy.xml`](policies/policy.xml), [`openapi.json`](openapi.json), and drives [`infra/main.bicep`](infra/main.bicep) — verified in CI with `python -m lab.render --check`. The browser Route Simulator reads the same catalog, and `npm run check:simulator` holds it to the Python reference model.
- **Modern OpenAI v1 + Responses-only capability guards:** Exposes one clean `/inference/v1/chat/completions` & `/inference/v1/responses` surface, rejects Chat Completions against Responses-only frontier models (`gpt-6.2-sol`, `gpt-5-pro`) at the edge, and enforces stateless Responses (`store: false`, rejecting `previous_response_id` / `conversation` / `background: true`) so multi-backend failover stays safe.
- **Dual-mode bounded HTTP `429` resilience:**
  1. **Same-account deployment failover (`PTU → PAYG`):** Rewrites only `body["model"]` on `429` (`gpt-5-mini-ptu → gpt-5-mini-tpm`; `gpt-5.6-terra-ptu → gpt-5.6-terra-std`) *without* tripping an account-wide circuit breaker that would knock out sibling deployments (`gpt-5-nano`).
  2. **Cross-account priority-pool failover:** Native APIM `Pool` (`gpt54mini-pool`) with `acceptRetryAfter: true` circuit breaking from `foundry6` (P1) → `foundry7` (P2) and automatic recovery.
- **SKU-aware GPT-5.6 prompt-cache breakpoint rewriting:** Because `gpt-5.6-*` PTU-M deployments do not support explicit `prompt_cache_options` / `prompt_cache_breakpoint` (whereas GPT-5.6 Standard PAYG does), APIM automatically strips those fields on the PTU leg while preserving `prompt_cache_key`—and restores them intact from `original-body` on `429` spillover to Standard.
- **Zero upstream API keys + zero-spend local testing:** Strips client keys inbound, authenticates via APIM system-assigned Managed Identity (`Cognitive Services OpenAI User` scoped strictly to serving accounts, excluding discovery-only `foundry5`), and ships a **credential-free Python loopback HTTP/SSE simulator** with 40 unit/HTTP tests + 8 mocked PowerShell deployment preflight checks.

---

## Architecture Overview (3 Regions · 6 Serving + 1 Discovery Account)

```mermaid
flowchart LR
    client([Client / Agent]) --> apim["APIM Inference Gateway<br/>/inference/v1/{chat/completions | responses}<br/>Generated policy.xml · Managed Identity"]

    subgraph east["East US 2"]
        f3["foundry3 · AIServices<br/>gpt-6.2-sol (Responses only)<br/>gpt-5-pro (Responses only)<br/>gpt-5.6-terra-ptu → gpt-5.6-terra-std (SKU-aware 429)"]
        f4["foundry4 · Classic OpenAI<br/>legacy-gpt-4o"]
        f5["foundry5 · AIServices<br/>Discovery only (no RBAC / no backend)"]
        pool{"gpt54mini-pool<br/>Priority Pool + 429 Circuit Breaker"}
        f6["foundry6 · AIServices<br/>gpt-5.4-mini (Priority 1)"]
        f7["foundry7 · AIServices<br/>gpt-5.4-mini (Priority 2)"]
        f5 -. control-plane metadata .-> f4
        pool -->|P1 healthy| f6
        pool -.->|429 Retry-After| f7
    end

    subgraph central["Central US"]
        f2["foundry2 · AIServices<br/>gpt-5-mini-ptu → gpt-5-mini-tpm (429)<br/>gpt-5-nano (sibling unaffected)"]
    end

    subgraph sweden["Sweden Central"]
        f1["foundry1 · AIServices<br/>gpt-4.1 (EU residency)"]
    end

    apim -->|"gpt-6.2-sol / gpt-5-pro / gpt-5.6-terra"| f3
    apim -->|"legacy-gpt-4o"| f4
    apim -->|"gpt-5.4-mini"| pool
    apim -->|"gpt-5-mini / gpt-5-nano"| f2
    apim -->|"gpt-4.1"| f1
```

---

## Heterogeneous Route Catalog ([`config/routes.json`](config/routes.json))

| Public Model Alias | Tier | Mode | Target Backend(s) | Region | Allowed Operations | Special Gateway Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`gpt-6.2-sol`** | Frontier Reasoning | `direct` | `foundry3` (`AIServices`) | `eastus2` | `responses` only | Rejects Chat Completions (`400`); preserves explicit cache breakpoints |
| **`gpt-5.6-terra`** | Workhorse PTU + Spillover | `deployment` | `foundry3` (`ptu → std`) | `eastus2` | `chat`, `responses` | Strips `prompt_cache_options`/`breakpoint` on PTU; restores on `429` Standard leg |
| **`gpt-5-pro`** | Frontier Reasoning | `direct` | `foundry3` (`AIServices`) | `eastus2` | `responses` only | Rejects Chat Completions (`400`); forces stateless `store: false` |
| **`gpt-5-mini`** | Workhorse PTU + Spillover | `deployment` | `foundry2` (`ptu → tpm`) | `centralus` | `chat`, `responses` | Same-account `429` rewrite; sibling `gpt-5-nano` stays unaffected |
| **`gpt-5-nano`** | Fast Router | `direct` | `foundry2` (`AIServices`) | `centralus` | `chat`, `responses` | Low-latency direct route isolated from PTU burst throttling |
| **`gpt-5.4-mini`** | Priority Pool | `pool` | `gpt54mini-pool` (`foundry6 → 7`) | `eastus2` | `chat`, `responses` | Native APIM circuit breaker honoring `Retry-After` (`60s` trip) |
| **`gpt-4.1`** | Regional Direct (EU) | `direct` | `foundry1` (`AIServices`) | `swedencentral` | `chat`, `responses` | Direct regional pinning; never silently degrades on `429` |
| **`legacy-gpt-4o`** | Legacy Migration Bridge | `direct` | `foundry4` (`OpenAI`) | `eastus2` | `chat`, `responses` | Exposes classic Azure OpenAI behind the same modern `/inference/v1/` API |

---

## Quick Start: Run Offline in 10 Seconds (Zero Azure Cost)

No Azure subscription, API keys, or third-party Python packages are required (Python 3.11+ stdlib only):

```bash
# 1. Verify generated policy.xml & openapi.json match config/routes.json
python -m lab.render --check

# 2. Run all 19 deterministic routing, breakpoint-stripping & 429 failover scenarios
python -m lab.demo

# 3. Run the full 40-test unit & real loopback HTTP/SSE suite
python -m unittest discover -s tests -p "test_*.py" -v

# 4. Start the local loopback HTTP/SSE gateway with synthetic 429 fault injection
python -m lab.server --port 8080 \
  --fail-once foundry3/gpt-5.6-terra-ptu:429 \
  --fail-once foundry6:429
```

Then send requests from [`examples/requests.http`](examples/requests.http) or `curl` against `http://127.0.0.1:8080/inference/v1/`.

---

## Deploy to Azure (Guarded `what-if` Default)

1. Copy [`infra/parameters.example.json`](infra/parameters.example.json) to a gitignored `infra/my.parameters.local.json` with your existing APIM and Azure AI account origins (or provision a clean non-production foundation via [`infra/foundation.bicep`](infra/foundation.bicep)).
2. Preview changes first (`what-if` is the default — nothing is modified without `-Apply`):

```powershell
.\scripts\Deploy-Lab.ps1 `
  -SubscriptionId "<your-subscription-id>" `
  -ResourceGroup "<your-rg>" `
  -ParameterFile ".\infra\my.parameters.local.json"
```

3. Review the preflight checks (APIM SKU != Consumption, Managed Identity enabled, catalog region/kind match, required deployments present), then re-run with `-Apply`.

See the [Deployment Guide & 11-Point Live Azure Acceptance Checklist](https://jluocsa.github.io/heterogeneous-model-routing/deployment/) before promoting any gateway to production.

---

## Full Repository Verification

```bash
npm ci
npm run verify      # sanitization + render --check + 40 Python tests + demo + simulator parity + VitePress build + link integrity
npm run docs:dev    # local VitePress site + interactive Route & Failover Simulator
```

---

## Companion Trilogy (Open-Source Microsoft Foundry Reference Suite)

- **Inference Economics & PTU Math:** [Frontier LLM Inference Economics on Azure](https://jluocsa.github.io/azure-llm-inference-economics/) — Two-regime PTU sizing (`GPT-5.6`–`GPT-6.2`), `30m`/`12h` TTL break-even, `71%` seasonal spillover math, `pcr_lint.py` GitHub Action, and KQL gates.
- **Full 5-Layer Platform Blueprints:** [Enterprise AI Frontier Studio](https://jluocsa.github.io/enterprise-ai-frontier-studio/) — Multi-region BCP failover, sandboxed agent runtimes, Foundry IQ RAG, Fabric/Purview/Cosmos AI data plane, and 6 Decision Studio tools.

---

## Licensing

- **Documentation, architecture guides & diagrams:** [CC BY 4.0](LICENSE-DOCS)
- **Route catalog, Python generator/simulator, APIM XML, OpenAPI, Bicep IaC, PowerShell scripts & tests:** [MIT License](LICENSE)
