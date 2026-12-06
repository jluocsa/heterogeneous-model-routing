# Changelog

All notable changes to **Heterogeneous Multi-Model Routing on Azure** are documented in this file.

## [Unreleased]

### Added
- `npm run check:simulator`, now part of `npm run verify`: replays every reachable state of the browser Route Simulator through the Python reference model (`python -m lab.trace`) and fails on any difference in rejection code, backend attempts, cache-control rewriting, open pool circuits, or the outcome of the next request.

### Changed
- The browser Route Simulator builds its catalog from `config/routes.json` instead of a hand-maintained copy. Its trace logic moved to `docs/.vitepress/theme/simulator/engine.js`.

### Fixed
- Browser simulator: a `deployment` route whose PTU and fallback legs both return `429` no longer shows "Next Pool Call -> 503". No breaker trips on that path, so the next call goes back to the primary deployment.
- Offline gateway: the stateless Responses guard now runs before alias and operation resolution, in the inbound order of the generated `policies/policy.xml`. An unknown alias sent with `previous_response_id` returns `stateless_requests_only` instead of `unknown_model`.

## [1.0.0] — 2026-12-06

### Added
- Declarative route catalog (`config/routes.json`) routing **8 heterogeneous model aliases** across **6 serving Azure accounts + 1 discovery-only account** spanning **3 regions** (`East US 2`, `Central US`, `Sweden Central`) and **2 resource generations** (modern Microsoft Foundry `AIServices` + classic Azure `OpenAI`).
- Frontier capability guards for Responses-only models (`gpt-6.2-sol`, `gpt-5-pro`) and strict stateless Responses enforcement (`store: false`, rejecting `previous_response_id`, `conversation`, and `background: true`).
- Dual-mode bounded HTTP `429` spillover:
  - **Same-account deployment failover** (`gpt-5-mini-ptu` → `gpt-5-mini-tpm`; `gpt-5.6-terra-ptu` → `gpt-5.6-terra-std` with SKU-aware stripping of `prompt_cache_options` / `prompt_cache_breakpoint` on the GPT-5.6 PTU leg and full restoration from `original-body` on Standard spillover while preserving `prompt_cache_key`).
  - **Cross-account priority-pool failover** (`gpt54mini-pool`: `foundry6` → `foundry7` with native APIM circuit breaker honoring `Retry-After` and automatic recovery).
- Zero-dependency generator (`python -m lab.render`) producing `policies/policy.xml` and `openapi.json` with drift checking (`--check`).
- Credential-free loopback HTTP/SSE simulator (`lab/server.py`, `lab/routing.py`, `lab/demo.py`) with 40 automated unit & HTTP tests.
- Keyless Managed Identity Bicep templates (`infra/main.bicep`, `infra/foundation.bicep`, `infra/models.bicep`) and guarded `what-if`-by-default deployment wrapper (`scripts/Deploy-Lab.ps1`) with 8 mocked preflight tests (`tests/test_deploy.ps1`).
- Zero-telemetry VitePress documentation site with interactive browser Route & Failover Simulator (`docs/simulator/`), corporate deep-blue favicons, 1200×630 OpenGraph card, and automated GitHub Actions CI.
