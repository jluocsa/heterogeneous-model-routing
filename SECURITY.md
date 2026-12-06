# Security Policy

## Reporting a Security or Confidentiality Issue

This repository contains sanitized reference architecture documentation, a 100% client-side interactive browser simulator (zero telemetry, zero backend calls), a loopback-only offline HTTP/SSE simulator, generated Azure API Management policy XML, and keyless Managed Identity Bicep templates.

- **Do not** open a public issue containing real Azure endpoints, subscription GUIDs, API keys, credentials, or customer-identifying details.
- Report security issues, accidental confidential strings, or broken sanitization rules privately through GitHub's [Security Advisory tab](https://github.com/jluocsa/heterogeneous-model-routing/security/advisories/new).

## Security Design Principles

- **Zero API keys upstream:** [policies/policy.xml](policies/policy.xml) deletes incoming `api-key`, `Ocp-Apim-Subscription-Key`, and `subscription-key` parameters and authenticates upstream exclusively via APIM's system-assigned Managed Identity (`https://cognitiveservices.azure.com`).
- **Least-privilege RBAC:** [infra/main.bicep](infra/main.bicep) assigns `Cognitive Services OpenAI User` strictly to serving accounts (excluding discovery-only metadata accounts).
- **Disabled local auth & TLS 1.2+:** [infra/foundation.bicep](infra/foundation.bicep) sets `disableLocalAuth: true` on all AI accounts and disables TLS 1.0/1.1 on APIM frontend and backend legs.
- **Stateless fail-closed contract:** Rejects unknown model aliases, incompatible API operations (e.g., Chat Completions against Responses-only frontier models), oversized payloads (`>102,400` bytes), and stateful Responses flags (`previous_response_id`, `conversation`, `store: true`, `background: true`).
