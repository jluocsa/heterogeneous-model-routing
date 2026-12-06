---
title: Keyless Bicep IaC, Preflight Deployment & Cloud Acceptance
description: Managed Identity Bicep templates (main.bicep, foundation.bicep, models.bicep), guarded what-if Deploy-Lab.ps1 wrapper, and 11-point live Azure acceptance checklist.
---

# Keyless Bicep IaC &amp; Live Azure Acceptance Checklist

<PageBrief
  stepLabel="BICEP IAC & CLOUD ACCEPTANCE"
  readTime="4 min read"
  problem="Sample Azure AI gateway templates frequently embed API keys, skip preflight SKU/region checks, or blur local mock tests with live cloud verification."
  takeaway="Uses 100% keyless Managed Identity RBAC, fails closed on Consumption APIM or mismatched deployments in what-if mode, and separates offline verification from an explicit 11-point Azure acceptance checklist."
  practicalUse="Compile locally with az bicep build, run Deploy-Lab.ps1 in default preview (what-if) mode, and walk through the 11 acceptance checks in a non-production subscription."
/>

## 1. Bicep Template Topology

| File | Scope &amp; Purpose | Key Security &amp; Safety Guardrails |
| :--- | :--- | :--- |
| **`infra/main.bicep`** | Wires the APIM API, generated `openapi.json`, generated `policies/policy.xml`, 6 single backends, `gpt54mini-pool` priority pool + `429` circuit breakers, and `Cognitive Services OpenAI User` RBAC onto an existing APIM + AI accounts. | Reads `config/routes.json` directly via `loadJsonContent`; assigns RBAC **only** to `serving: true` accounts (never `foundry5`); enforces TLS chain &amp; hostname validation. |
| **`infra/foundation.bicep`** | Optional non-production bootstrap deploying APIM (`Developer` SKU, system-assigned Managed Identity) and the 7 Azure AI accounts across `swedencentral`, `centralus`, and `eastus2`. | Sets **`disableLocalAuth: true`** on every AI account; disables TLS 1.0/1.1 on APIM frontend &amp; backend; creates **zero** model deployments by default so PTU charges are never incurred accidentally. |
| **`infra/models.bicep`** | Opt-in module deploying explicitly reviewed model versions, SKUs, and capacities (`versionUpgradeOption: 'NoAutoUpgrade'`). | Requires explicit operator-supplied model versions, SKUs, and capacities—never infers quota or billing SKUs from an alias. |

## 2. Guarded Deployment Wrapper (`scripts/Deploy-Lab.ps1`)

`Deploy-Lab.ps1` runs **preview (`what-if`) by default** and refuses to start a deployment until every preflight gate passes:

1. Rejects placeholder values (`REPLACE*`) and non-Azure-public-cloud or credential-bearing endpoint URIs.
2. Runs `python -m lab.render --check` so stale `policy.xml` / `openapi.json` cannot deploy.
3. Queries Azure CLI to reject `Consumption` APIM SKUs (no native backend circuit breakers) and APIM instances missing a system-assigned Managed Identity.
4. Verifies every serving account's actual `kind` (`AIServices` vs `OpenAI`), `location`, and deployed model names match `config/routes.json`.

```powershell
# Preview changes (default — makes no Azure modifications)
.\scripts\Deploy-Lab.ps1 `
  -SubscriptionId "<your-subscription-id>" `
  -ResourceGroup "<your-resource-group>" `
  -ParameterFile ".\infra\my.parameters.local.json"

# Apply only after reviewing the what-if output
.\scripts\Deploy-Lab.ps1 `
  -SubscriptionId "<your-subscription-id>" `
  -ResourceGroup "<your-resource-group>" `
  -ParameterFile ".\infra\my.parameters.local.json" `
  -Apply
```

## 3. Live Azure Acceptance Checklist (Run Before Production Promotion)

Offline unit tests and `az bicep build` prove template structure, policy rendering, and behavioral contracts—they do **not** validate Azure tenant permissions, regional model quota, live APIM C# expression execution, or network isolation. Verify these 11 checks in a dedicated non-production subscription before production promotion:

1. **Resource &amp; deployment inventory:** Confirm every backend maps to the intended account kind (`AIServices` vs. classic `OpenAI`), region, model snapshot version, SKU, and quota.
2. **Preview review:** Run `Deploy-Lab.ps1` without `-Apply` and review all APIM API, backend, pool, policy, and RBAC changes for naming collisions.
3. **Keyless auth verification:** Confirm missing/invalid APIM subscription keys return `401`, while valid requests reach upstream via Managed Identity with `api-key` and `Ocp-Apim-Subscription-Key` stripped.
4. **Operation &amp; rewrite path check:** Confirm APIM traces show `/openai/v1/chat/completions` and `/openai/v1/responses` reached once with `body["model"]` rewritten to the exact deployment name.
5. **Capability &amp; stateless guards:** Confirm `gpt-6.2-sol` and `gpt-5-pro` reject `/chat/completions` (`400 unsupported_operation`) and stateful `/responses` flags return `400 stateless_requests_only`.
6. **GPT-5.6 SKU-aware breakpoint rewrite:** Confirm Attempt 1 (`gpt-5.6-terra-ptu`) succeeds without HTTP `400` when callers send `prompt_cache_options` / `prompt_cache_breakpoint`, and Attempt 2 (`gpt-5.6-terra-std`) preserves them on `429` failover.
7. **Same-account deployment failover:** Induce a controlled `429` on `gpt-5-mini-ptu`; confirm exactly one fallback attempt to `gpt-5-mini-tpm` while sibling `gpt-5-nano` traffic continues undisturbed.
8. **Priority-pool circuit breaker:** Induce a controlled `429` with `Retry-After` on `foundry6`; verify native circuit trip shifts traffic to `foundry7` and recovers cleanly after reset.
9. **Pool exhaustion behavior:** Verify both pool members open returns bounded failure responses (`429` / `503`) rather than unbounded retries.
10. **Unbuffered SSE streaming:** Verify incremental token delivery on both `/chat/completions` and `/responses` (`stream: true`) with zero duplicate inference on mid-stream termination.
11. **Network &amp; operational posture:** Harden Private Endpoints, VNet integration, diagnostic log redaction (no raw prompts/keys), and token rate-limiting policies before production cutover.
