# Contributing to Heterogeneous Multi-Model Routing on Azure

Contributions that improve APIM policy safety, add Microsoft Foundry model capability coverage, strengthen offline failover tests, or refine Bicep templates are welcome.

## Single Source of Truth

Edit `config/routes.json` (never hand-edit `policies/policy.xml` or `openapi.json`), then regenerate artifacts:

```bash
python -m lab.render
```

The browser Route Simulator reads the same file at build time, so a catalog change needs no edit there. If you change routing behavior, change `lab/routing.py` and `docs/.vitepress/theme/simulator/engine.js` together: `npm run check:simulator` fails when they disagree.

## Pre-PR Verification

Before opening a pull request, run the full local verification suite:

```bash
npm ci
npm run verify
```

`npm run verify` runs:
1. Sanitization gate (`scripts/check-sanitized.mjs`)
2. Declarative render drift check (`python -m lab.render --check`)
3. 40 Python unit & loopback HTTP/SSE tests + offline demo scenarios (`unittest` + `lab.demo`)
4. Browser simulator parity: every reachable Route Simulator state replayed through `lab.routing` (`scripts/check-simulator-parity.mjs`)
5. 8 mocked PowerShell deployment preflight tests (`tests/test_deploy.ps1`, when PowerShell is available)
6. Bicep compilation of `infra/main.bicep` and `infra/foundation.bicep` (when `az bicep` is installed)
7. VitePress production build + rendered HTML link/anchor integrity gate
