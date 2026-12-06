<script setup lang="ts">
import { withBase } from 'vitepress'
import IntroVideoShowcase from './IntroVideoShowcase.vue'

const heroStack = [
  {
    layer: 'Layer 1 · Declarative Spec',
    title: 'Single routes.json → APIM XML + OpenAPI',
    meta: 'Zero drift · Strict identifier validation · Automated --check CI gate',
    href: '/gateway-policy/',
    pill: 'Spec-Driven',
  },
  {
    layer: 'Layer 2 · Frontier Capability Guards',
    title: 'Responses-Only & Stateless Enforcement',
    meta: 'gpt-6.2-sol & gpt-5-pro Responses-only · store: false · 102 KB body cap',
    href: '/architecture/',
    pill: 'OpenAI v1',
  },
  {
    layer: 'Layer 3 · Dual-Mode 429 Resilience',
    title: 'PTU→PAYG Rewrites & Priority Pools',
    meta: 'GPT-5.6 PTU breakpoint stripping + Standard restore · Retry-After circuit breakers',
    href: '/simulator/',
    pill: 'Live Sim',
  },
  {
    layer: 'Layer 4 · Keyless Bicep & Local Lab',
    title: 'Managed Identity IaC & Zero-Spend Simulator',
    meta: 'disableLocalAuth: true · Scoped RBAC (6 serving, 0 discovery) · 48 offline tests',
    href: '/local-testing/',
    pill: 'MIT IaC',
  },
]

const kpis = [
  {
    metric: '8 Models',
    unit: 'Heterogeneous Fleet',
    detail: 'Routes gpt-6.2-sol, gpt-5.6-terra, gpt-5-pro, gpt-5-mini, gpt-5-nano, gpt-5.4-mini, gpt-4.1 & legacy-gpt-4o behind one endpoint.',
  },
  {
    metric: '3 Regions',
    unit: '6 Serving + 1 Discovery',
    detail: 'Spans East US 2, Central US & Sweden Central across modern Foundry AIServices and classic Azure OpenAI accounts.',
  },
  {
    metric: 'Dual 429',
    unit: 'Bounded Failover Modes',
    detail: 'Same-account PTU→PAYG deployment spillover (preserving sibling models) + cross-account Retry-After priority pools.',
  },
  {
    metric: '0 Secrets',
    unit: 'Keyless + Offline Testable',
    detail: 'APIM strips client keys, authenticates via Managed Identity, and runs 48 local HTTP/SSE/deploy tests with zero Azure spend.',
  },
]

const catalog = [
  {
    badge: 'INTERACTIVE SIMULATOR',
    badgeTone: 'live',
    title: 'Route, Capability Guard & 429 Spillover Simulator',
    summary:
      'Test all 8 heterogeneous model aliases right in your browser—inject 429 or 500 faults, watch GPT-5.6 PTU breakpoint stripping & Standard restoration, and copy local curl commands.',
    tags: ['GPT-6.2 Sol', 'GPT-5.6 PTU Spillover', 'Zero Telemetry', 'Copy curl'],
    href: '/simulator/',
    cta: 'Launch Route Simulator',
    icon: 'compass',
  },
  {
    badge: 'ARCHITECTURE & TOPOLOGY',
    badgeTone: 'paper',
    title: 'Why No Single Model Fits All (3-Region Reference)',
    summary:
      'Full topology across 6 serving + 1 discovery-only accounts, classic OpenAI + Foundry AIServices coexistence, stateless Responses boundaries, and unbuffered SSE streaming.',
    tags: ['3 Regions', 'AIServices + OpenAI', 'Stateless Responses', 'SSE Safe'],
    href: '/architecture/',
    cta: 'Read Architecture Guide',
    icon: 'layers',
  },
  {
    badge: 'GENERATED CONTRACTS',
    badgeTone: 'code',
    title: 'Declarative routes.json → APIM policy.xml & OpenAPI 3.0.3',
    summary:
      'Inspect the live generated APIM XML policy (with pure Newtonsoft.Json breakpoint stripping and bounded retry) and OpenAPI 3.0.3 schema produced from one JSON catalog.',
    tags: ['policy.xml', 'openapi.json', 'lab.render --check', 'MIT Code'],
    href: '/gateway-policy/',
    cta: 'Inspect Generated Policy',
    icon: 'code',
  },
  {
    badge: 'KEYLESS BICEP & DEPLOY',
    badgeTone: 'shield',
    title: 'Managed Identity Bicep IaC & Azure Acceptance Checklist',
    summary:
      'Production-patterned main.bicep, optional foundation.bicep + models.bicep, what-if-by-default Deploy-Lab.ps1 preflight script, and an 11-point cloud acceptance checklist.',
    tags: ['Bicep Compiled', 'Managed Identity', 'what-if Default', 'Scoped RBAC'],
    href: '/deployment/',
    cta: 'Review Bicep & Preflight',
    icon: 'shield',
  },
  {
    badge: 'ZERO-SPEND LOCAL LAB',
    badgeTone: 'kit',
    title: 'Loopback HTTP/SSE Simulator & 48 Automated Tests',
    summary:
      'Start a local loopback gateway in 5 seconds with --fail-once fault injection, synthetic Chat & Responses SSE streaming, exact 102,400-byte limits, and zero API keys.',
    tags: ['40 Python Tests', '8 PS Preflight Checks', 'SSE Streaming', 'No Cloud Cost'],
    href: '/local-testing/',
    cta: 'Run Local Lab',
    icon: 'doc',
  },
]
</script>

<template>
  <div class="ms-landing">
    <section class="ms-hero">
      <div class="ms-hero-bg" aria-hidden="true"></div>
      <div class="ms-container ms-hero-grid">
        <div class="ms-hero-copy">
          <div class="ms-eyebrow">
            <span class="ms-eyebrow-dot"></span>
            <span>AZURE API MANAGEMENT + MICROSOFT FOUNDRY &middot; OPEN-SOURCE AI GATEWAY</span>
          </div>
          <h1 class="ms-hero-title">
            Heterogeneous Multi-Model Routing
            <span class="ms-hero-accent">No Single Model Fits All</span>
          </h1>
          <p class="ms-hero-lead">
            Enterprise AI apps mix fast routers, PTU workhorses, Responses-only frontier reasoners
            (<strong>GPT-6.2 Sol</strong>, <strong>GPT-5-Pro</strong>), and legacy models across regions and account generations.
            This repo turns <strong>one declarative <code>routes.json</code></strong> into verified APIM XML, OpenAPI 3.0.3,
            keyless Managed Identity Bicep, and a <strong>zero-spend local HTTP/SSE failover simulator</strong>.
          </p>
          <div class="ms-hero-actions">
            <a class="ms-btn ms-btn-primary" :href="withBase('/simulator/')">
              <span>Try Interactive Route Simulator</span>
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M6.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06-1.06L9.94 8 6.22 4.28a.75.75 0 0 1 0-1.06Z"/></svg>
            </a>
            <a class="ms-btn ms-btn-secondary" :href="withBase('/architecture/')">
              Explore 3-Region Architecture
            </a>
            <a class="ms-btn ms-btn-ghost" :href="withBase('/gateway-policy/')">
              Inspect Generated APIM XML
            </a>
          </div>
          <div class="ms-hero-trust">
            <span class="ev-badge ev-m">OpenAI v1 + Responses</span>
            <span class="ev-badge ev-arch">Dual-Mode 429 Spillover</span>
            <span class="ev-badge ev-agree">48 Automated Tests</span>
            <span class="pb-chip pb-chip-verified">
              <span class="ms-live-dot" aria-hidden="true"></span>
              <span>Zero Telemetry &middot; Keyless Managed Identity</span>
            </span>
          </div>
        </div>

        <aside class="ms-blueprint-card" aria-label="Heterogeneous Routing Four-Layer Stack">
          <div class="ms-bp-header">
            <span class="ms-bp-kicker">AI GATEWAY ARCHITECTURE &middot; FOUR LAYERS</span>
            <span class="ms-bp-status">MIT &amp; CC BY 4.0</span>
          </div>
          <div class="ms-bp-layers">
            <a v-for="item in heroStack" :key="item.title" :href="withBase(item.href)" class="ms-bp-row">
              <div class="ms-bp-row-top">
                <span class="ms-bp-layer">{{ item.layer }}</span>
                <span class="ms-bp-pill">{{ item.pill }}</span>
              </div>
              <div class="ms-bp-title">{{ item.title }}</div>
              <div class="ms-bp-meta">{{ item.meta }}</div>
            </a>
          </div>
        </aside>
      </div>
    </section>

    <section class="ms-kpi-band" aria-label="Gateway Reference Metrics">
      <div class="ms-container">
        <div class="ms-kpi-grid">
          <div v-for="k in kpis" :key="k.unit" class="ms-kpi-card">
            <div class="ms-kpi-top">
              <span class="ms-kpi-num">{{ k.metric }}</span>
              <span class="ms-kpi-unit">{{ k.unit }}</span>
            </div>
            <p class="ms-kpi-desc">{{ k.detail }}</p>
          </div>
        </div>
      </div>
    </section>

    <!-- Embedded 1:41 Intro Trailer -->
    <IntroVideoShowcase />

    <section class="ms-section">
      <div class="ms-container">
        <div class="ms-section-head">
          <div>
            <span class="ms-section-kicker">RUNNABLE REFERENCE IMPLEMENTATION</span>
            <h2 class="ms-section-title">Spec, Policy Generator, Keyless Bicep &amp; Local Simulator</h2>
          </div>
          <p class="ms-section-sub">
            Deterministic, policy-enforced routing—not an opaque ML prompt classifier. Every route, failover leg,
            and capability guard is verifiable offline before deploying a single Azure resource.
          </p>
        </div>

        <div class="ms-catalog-grid">
          <a v-for="card in catalog" :key="card.title" :href="withBase(card.href)" class="ms-cat-card">
            <div class="ms-cat-top">
              <span class="ms-cat-icon" aria-hidden="true">
                <svg v-if="card.icon === 'layers'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3 2 8l10 5 10-5-10-5Z"/><path d="m2 12 10 5 10-5"/><path d="m2 16 10 5 10-5"/></svg>
                <svg v-else-if="card.icon === 'shield'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>
                <svg v-else-if="card.icon === 'code'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/></svg>
                <svg v-else-if="card.icon === 'compass'" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
                <svg v-else viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h6"/></svg>
              </span>
              <span :class="['ms-cat-badge', `tone-${card.badgeTone}`]">{{ card.badge }}</span>
            </div>
            <h3 class="ms-cat-title">{{ card.title }}</h3>
            <p class="ms-cat-summary">{{ card.summary }}</p>
            <div class="ms-cat-tags">
              <span v-for="t in card.tags" :key="t" class="ms-tag">{{ t }}</span>
            </div>
            <div class="ms-cat-cta">
              <span>{{ card.cta }}</span>
              <span aria-hidden="true">&rarr;</span>
            </div>
          </a>
        </div>

        <div class="ms-operating-banner" style="margin-top:28px;">
          <div>
            <strong>Part of the Open-Source Microsoft Foundry Engineering Trilogy</strong>
            <p>
              Pair this runnable multi-model gateway with
              <strong>Frontier LLM Inference Economics</strong> (two-regime PTU &amp; 71% spillover math) and
              <strong>Enterprise AI Frontier Studio</strong> (full 5-layer multi-region BCP, agentic RAG &amp; data-plane blueprints).
            </p>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <a class="ms-btn ms-btn-secondary" href="https://jluocsa.github.io/azure-llm-inference-economics/" target="_blank" rel="noopener">
              Inference Economics &nearr;
            </a>
            <a class="ms-btn ms-btn-secondary" href="https://jluocsa.github.io/enterprise-ai-frontier-studio/" target="_blank" rel="noopener">
              Enterprise AI Frontier Studio &nearr;
            </a>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
