import { defineConfig } from 'vitepress'

const base = process.env.VITEPRESS_BASE || '/heterogeneous-model-routing/'
const siteOrigin = 'https://jluocsa.github.io'
const siteUrl = `${siteOrigin}${base}`
const buildTimestamp = Date.now()

export default defineConfig({
  title: 'Heterogeneous Multi-Model Routing',
  description:
    'No single model fits all — declarative Azure API Management & Microsoft Foundry multi-model routing: OpenAPI 3.0.3, generated APIM XML, Responses-only guards, SKU-aware GPT-5.6 PTU spillover, keyless Managed Identity Bicep, and a zero-spend offline HTTP/SSE simulator.',
  lang: 'en-US',
  base,
  cleanUrls: true,
  lastUpdated: true,
  srcExclude: ['public/**'],

  transformPageData(pageData) {
    pageData.lastUpdated = buildTimestamp
  },

  sitemap: {
    hostname: siteUrl,
  },

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg?v=2` }],
    ['link', { rel: 'icon', sizes: '48x48 32x32 16x16', href: `${base}favicon.ico?v=2` }],
    ['link', { rel: 'apple-touch-icon', sizes: '180x180', href: `${base}apple-touch-icon.png?v=2` }],
    ['meta', { name: 'theme-color', content: '#053326' }],
    ['meta', { property: 'og:site_name', content: 'Heterogeneous Multi-Model Routing on Azure' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:locale', content: 'en_US' }],
    ['meta', { property: 'og:image', content: `${siteUrl}og-card.png` }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    [
      'meta',
      {
        property: 'og:image:alt',
        content: 'Heterogeneous Multi-Model Routing on Azure — No Single Model Fits All (APIM + Microsoft Foundry)',
      },
    ],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:image', content: `${siteUrl}og-card.png` }],
    [
      'script',
      {
        'data-goatcounter': 'https://jluocsa-ai-playbooks.goatcounter.com/count',
        async: '',
        src: 'https://gc.zgo.at/count.js',
      },
    ],
  ],

  transformHead({ pageData }) {
    const relPath = pageData.relativePath.replace(/index\.md$/, '').replace(/\.md$/, '')
    const canonicalUrl = `${siteUrl}${relPath}`
    const pageTitle =
      pageData.relativePath === 'index.md'
        ? 'Heterogeneous Multi-Model Routing on Azure | No Single Model Fits All'
        : `${pageData.title} | Heterogeneous Multi-Model Routing on Azure`
    const pageDesc =
      pageData.description ||
      pageData.frontmatter.description ||
      'Declarative Azure APIM + Microsoft Foundry multi-model routing: Responses-only guards, SKU-aware GPT-5.6 PTU spillover, priority-pool circuit breakers, keyless Bicep, and offline SSE simulator.'

    return [
      ['link', { rel: 'canonical', href: canonicalUrl }],
      ['meta', { property: 'og:title', content: pageTitle }],
      ['meta', { property: 'og:description', content: pageDesc }],
      ['meta', { property: 'og:url', content: canonicalUrl }],
      ['meta', { name: 'twitter:title', content: pageTitle }],
      ['meta', { name: 'twitter:description', content: pageDesc }],
    ]
  },

  themeConfig: {
    logo: '/favicon.svg',
    aside: false,
    outline: false,
    nav: [
      { text: 'Home', link: '/' },
      { text: 'Interactive Simulator', link: '/simulator/' },
      { text: 'Architecture', link: '/architecture/' },
      { text: 'Policy & OpenAPI', link: '/gateway-policy/' },
      { text: 'Bicep & Deploy', link: '/deployment/' },
      { text: 'Local Lab & Tests', link: '/local-testing/' },
    ],

    sidebar: [
      {
        text: 'Heterogeneous Multi-Model Routing',
        items: [
          { text: 'Interactive Route & Failover Simulator', link: '/simulator/' },
          { text: 'Architecture & Topology (3 Regions)', link: '/architecture/' },
          { text: 'Declarative Catalog, APIM XML & OpenAPI', link: '/gateway-policy/' },
          { text: 'Keyless Bicep IaC & Azure Acceptance', link: '/deployment/' },
          { text: 'Zero-Spend Local HTTP/SSE Lab & Tests', link: '/local-testing/' },
        ],
      },
    ],

    search: { provider: 'local' },

    lastUpdated: {
      text: 'Last updated',
      formatOptions: {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'short',
      },
    },

    editLink: {
      pattern: 'https://github.com/jluocsa/heterogeneous-model-routing/edit/main/docs/:path',
      text: 'Suggest an edit to this page on GitHub',
    },

    socialLinks: [
      { icon: 'github', link: 'https://github.com/jluocsa/heterogeneous-model-routing' },
    ],

    footer: {
      message:
        'Heterogeneous Multi-Model Routing on Azure — Part of the open-source Foundry trilogy with <a href="https://jluocsa.github.io/azure-llm-inference-economics/" target="_blank" rel="noopener">Inference Economics</a> &amp; <a href="https://jluocsa.github.io/enterprise-ai-frontier-studio/" target="_blank" rel="noopener">Enterprise AI Frontier Studio</a>.',
      copyright:
        '&copy; 2026 Contributors &middot; Documentation under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a> &middot; Code, Policy Generators &amp; Bicep under <a href="https://github.com/jluocsa/heterogeneous-model-routing/blob/main/LICENSE" target="_blank" rel="noopener">MIT License</a>',
    },
  },
})
