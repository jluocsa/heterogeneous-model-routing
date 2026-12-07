---
title: Architecture & 3-Region Heterogeneous Topology
description: Why no single model fits all — routing across 6 serving + 1 discovery accounts, 3 Azure regions, classic OpenAI + Foundry AIServices, stateless Responses, and dual-mode 429 failover.
---

# Architecture &amp; 3-Region Heterogeneous Topology

<PageBrief
  stepLabel="ARCHITECTURE REFERENCE"
  readTime="5 min read"
  problem="Frontier models launch in staggered Azure regions, mix classic OpenAI and modern Foundry AIServices accounts, differ on Responses vs. Chat API support, and require distinct 429 spillover topologies."
  takeaway="Abstract regional, SKU, and account heterogeneity behind one deterministic OpenAI v1 APIM gateway with keyless Managed Identity and bounded dual-mode 429 failover."
  practicalUse="Use this reference topology when consolidating multi-region Foundry and legacy Azure OpenAI deployments under one governed enterprise gateway."
/>

## 1. Reference Architecture (3 Regions · 6 Serving + 1 Discovery Account)

![Heterogeneous Multi-Model Routing on Azure — 3-Region AI Gateway Architecture](/architecture-diagram.png)

## 2. Why Deterministic Multi-Model Routing Beats Single-Model Endpoints

Enterprise AI applications rarely benefit from routing every turn to one model:

1. **Cost &amp; Latency Stratification:** High-RPM intent routers (`gpt-5-nano`) need sub-second latency at minimal token cost; deep reasoning tasks (`gpt-6.2-sol`, `gpt-5-pro`) justify frontier latency and pricing.
2. **Staggered Regional &amp; Account Availability:** New frontier waves appear first in select regions (`East US 2`), EU data-residency workloads pin to `Sweden Central`, and legacy workloads remain on classic `OpenAI` accounts during migration (`foundry4`).
3. **API &amp; SKU Capability Asymmetry:** Frontier models such as `gpt-6.2-sol` and `gpt-5-pro` require the **Responses API** (`/openai/v1/responses`), while `gpt-5.6-*` PTU-M deployments do **not** support explicit prompt-cache breakpoints even though `gpt-5.6-*` Standard PAYG deployments do ([Microsoft Learn: Prompt Caching](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/prompt-caching)).
4. **Deterministic vs. Opaque ML Routing:** Unlike ML classifiers that inspect prompt text and non-deterministically pick models (adding latency and audit risk), this architecture uses **explicit alias routing** declared in `config/routes.json`—auditable, version-controlled, and zero-drift.

---

## 3. Three-Region Account Topology (6 Serving + 1 Discovery)

| Logical Account | Region | Resource Kind | Role in Gateway | Deployments Served |
| :--- | :--- | :--- | :--- | :--- |
| **`foundry1`** | `swedencentral` | `AIServices` | Serving (Direct EU) | `gpt-4.1` |
| **`foundry2`** | `centralus` | `AIServices` | Serving (Deployment Spillover + Sibling) | `gpt-5-mini-ptu`, `gpt-5-mini-tpm`, `gpt-5-nano` |
| **`foundry3`** | `eastus2` | `AIServices` | Serving (Frontier + SKU-Aware Spillover) | `gpt-6.2-sol`, `gpt-5-pro`, `gpt-5.6-terra-ptu`, `gpt-5.6-terra-std` |
| **`foundry4`** | `eastus2` | `OpenAI` *(classic)* | Serving (Legacy Migration Bridge) | `legacy-gpt-4o` |
| **`foundry5`** | `eastus2` | `AIServices` | **Discovery metadata only** (`serving: false`) | *None — excluded from APIM backends &amp; RBAC* |
| **`foundry6`** | `eastus2` | `AIServices` | Serving (`gpt54mini-pool` **Priority 1**) | `gpt-5.4-mini` |
| **`foundry7`** | `eastus2` | `AIServices` | Serving (`gpt54mini-pool` **Priority 2**) | `gpt-5.4-mini` |

> **Discovery ≠ Inference:** `foundry5` illustrates a common real-world Azure portal pattern where a Foundry project/connector discovers a classic Azure OpenAI account (`foundry4`). The gateway never routes traffic through `foundry5` and never grants it `Cognitive Services OpenAI User` RBAC.

---

## 4. Dual-Mode HTTP `429` Spillover Strategies

| Failover Mode | Routes Using It | Mechanics | Why Use This Pattern |
| :--- | :--- | :--- | :--- |
| **Same-Account Deployment Failover** (`mode: "deployment"`) | `gpt-5.6-terra`, `gpt-5-mini` | On HTTP `429` from primary PTU deployment, APIM rewrites `body["model"]` to the fallback PAYG deployment on the **same account** (`attempt == 2`) without tripping an account circuit breaker. | Protects sibling deployments on the same account (`gpt-5-nano` on `foundry2`; `gpt-6.2-sol` / `gpt-5-pro` on `foundry3`) from collateral outage during PTU bursts. |
| **Cross-Account Priority Pool** (`mode: "pool"`) | `gpt-5.4-mini` (`gpt54mini-pool`) | Native APIM `Pool` backend routes 100% of healthy traffic to Priority 1 (`foundry6`); on `429`, trips the circuit breaker honoring `Retry-After` (`acceptRetryAfter: true`, `60s` fallback) and routes cleanly to Priority 2 (`foundry7`) until reset. | Provides multi-account quota elasticity without 50/50 round-robin splitting (which fragments prompt-cache warmth across accounts). |
| **Direct Pass-Through** (`mode: "direct"`) | `gpt-6.2-sol`, `gpt-5-pro`, `gpt-5-nano`, `gpt-4.1`, `legacy-gpt-4o` | Single attempt; preserves upstream `429` rather than silently swapping to a weaker model family. | Preserves strict model-verdict reproducibility and regional data residency. |

---

## 5. Stateless Responses &amp; Unbuffered SSE Streaming Guardrails

- **Stateless Responses Boundary:** Multi-backend failover is incompatible with server-side stateful threads (`previous_response_id`, `conversation`, `store: true`, `background: true`) because Attempt 2 may land on a different Azure account that does not hold Attempt 1's stored response state. The gateway rejects stateful parameters inbound (`400 stateless_requests_only`) and forces `"store": false` on every forwarded `/responses` payload.
- **Streaming-Safe Replay:** APIM sets `buffer-request-body="true"` (so pre-stream `429` responses can cleanly replay the original request) and **`buffer-response="false"`** (so `text/event-stream` SSE tokens stream immediately to callers without gateway buffering), with `timeout="240"` for long frontier reasoning runs.
- **No Unsafe 5xx Replay:** Retries fire strictly when `StatusCode == 429` on non-direct routes—never replaying `401`, `403`, `408`, `500`, or `503` (which risks duplicate token charges or mid-stream corruption).

---

## 6. Official Microsoft Learn Grounding

- [Use a gateway in front of multiple model deployments (Azure Architecture Center)](https://learn.microsoft.com/en-us/azure/architecture/ai-ml/guide/generative-ai-gateway-multiple-models)
- [Azure API Management Backends &amp; Circuit Breakers](https://learn.microsoft.com/en-us/azure/api-management/backends)
- [Prompt Caching in Azure OpenAI (PTU-M vs. Standard Breakpoint Support)](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/prompt-caching)
- [Azure OpenAI Reasoning Models (Responses API Requirements)](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reasoning)
- [Determine PTU Sizing for a Workload](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/provisioned-throughput-sizing)
