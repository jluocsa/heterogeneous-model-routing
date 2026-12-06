# Contributing to Heterogeneous Multi-Model Routing on Azure

Contributions that improve APIM policy safety, add Microsoft Foundry model capability coverage, strengthen offline failover tests, or refine Bicep templates are welcome.

## Single Source of Truth

Edit `config/routes.json` (never hand-edit `policies/policy.xml` or `openapi.json`), then regenerate artifacts:

```bash
python -m lab.render
```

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
4. 8 mocked PowerShell deployment preflight tests (`tests/test_deploy.ps1`, when PowerShell is available)
5. Bicep compilation of `infra/main.bicep` and `infra/foundation.bicep` (when `az bicep` is installed)
6. VitePress production build + rendered HTML link/anchor integrity gate
