## Summary

- What changed (route catalog, APIM policy generator, Bicep IaC, offline simulator, or docs):
- Verified Microsoft Learn URLs (if Azure APIM / Foundry capability rules changed):

## Verification Checklist

- [ ] `npm run check:sanitized` passes with zero violations
- [ ] `python -m lab.render --check` passes (generated `policies/policy.xml` and `openapi.json` match `config/routes.json`)
- [ ] `python -m unittest discover -s tests -p "test_*.py"` and `python -m lab.demo` pass
- [ ] `npm run check:simulator` passes (browser Route Simulator matches `lab/routing.py` in every reachable state)
- [ ] `az bicep build` compiles `infra/main.bicep` and `infra/foundation.bicep`
- [ ] `npm run docs:build` and `npm run check:links` pass with zero broken links or anchors
- [ ] No customer names, credentials, real subscription GUIDs, or personal attribution added
