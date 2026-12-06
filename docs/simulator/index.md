---
title: Interactive Route, Capability Guard & 429 Failover Simulator
description: Test all 8 heterogeneous model routes, Responses-only guards, GPT-5.6 PTU breakpoint stripping, and dual-mode 429 spillover right in your browser (zero telemetry).
---

# Interactive Route, Capability Guard &amp; 429 Failover Simulator

<PageBrief
  stepLabel="LIVE BROWSER SIMULATOR · ZERO TELEMETRY"
  readTime="Interactive"
  problem="Multi-model gateways combine subtly different rules per alias—direct vs. deployment vs. pool routing, Responses-only guards, stateless constraints, and SKU-specific cache breakpoint stripping."
  takeaway="Trace any of the 8 heterogeneous model routes across healthy, 429-throttled, and 500-error scenarios in your browser, then copy the exact curl command for the offline loopback server."
  practicalUse="Try selecting gpt-5.6-terra with Primary 429 + cache controls enabled to see PTU breakpoint stripping on Attempt 1 and Standard PAYG restoration on Attempt 2."
/>

<div id="sim">
  <RouteSimulator />
</div>

## What This Simulator Mirrors

This browser trace models the exact behavioral contract implemented in `lab/routing.py` and compiled into `policies/policy.xml` by `python -m lab.render`:

- **Inbound Fail-Closed Guards:** Rejects unknown model aliases (`400 unknown_model`), Chat Completions against Responses-only frontier models (`400 unsupported_operation`), and stateful Responses flags (`400 stateless_requests_only`) before any backend call or quota draw.
- **Bounded 429-Only Retries (`count="1"`):** Retries strictly on HTTP `429` for `deployment` and `pool` routes. Direct routes (`gpt-6.2-sol`, `gpt-5-pro`, `gpt-5-nano`, `gpt-4.1`, `legacy-gpt-4o`) and non-429 errors (`401`/`403`/`408`/`500`/`503`) are never replayed.
- **SKU-Aware Prompt Cache Rewriting:** On `gpt-5.6-terra`, Attempt 1 (`gpt-5.6-terra-ptu`) strips `prompt_cache_options` and `prompt_cache_breakpoint` while preserving `prompt_cache_key`; Attempt 2 (`gpt-5.6-terra-std`) replays from `original-body` with all cache breakpoints restored.

The route catalog is read from `config/routes.json` at build time. `npm run check:simulator` replays every reachable state of this page through `lab/routing.py` and fails on any difference, so drift from the reference model fails verification.

## Next Steps

- [Read the 3-Region Heterogeneous Architecture](/architecture/)
- [Inspect Generated APIM XML &amp; OpenAPI 3.0.3](/gateway-policy/)
- [Run the Loopback HTTP/SSE Lab Locally](/local-testing/)
