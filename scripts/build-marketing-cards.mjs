#!/usr/bin/env node
/**
 * Deterministic Visual Asset Builder for Heterogeneous Multi-Model Routing on Azure.
 *
 * Renders pixel-crisp 2x supersampled PNGs + Apple Touch Icon + ICO via headless Chromium/Edge CDP:
 *   1. docs/public/og-card.png             (1200x630 OpenGraph / LinkedIn social card)
 *   2. docs/public/apple-touch-icon.png    (180x180 corporate deep-blue app icon)
 *   3. docs/public/favicon.ico             (48x48 + 32x32 PNG-embedded ICO)
 */

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const PUBLIC_DIR = path.join(ROOT, 'docs', 'public')
const OG_OUT = path.join(PUBLIC_DIR, 'og-card.png')
const APPLE_OUT = path.join(PUBLIC_DIR, 'apple-touch-icon.png')
const ICO_OUT = path.join(PUBLIC_DIR, 'favicon.ico')
const FAVICON_SVG = fs.readFileSync(path.join(PUBLIC_DIR, 'favicon.svg'), 'utf8')

function findBrowser() {
  if (process.env.BROWSER_PATH && fs.existsSync(process.env.BROWSER_PATH)) return process.env.BROWSER_PATH
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ]
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  throw new Error('Chrome/Edge not found. Set BROWSER_PATH.')
}

function buildOgCardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1200px; height: 630px; overflow: hidden;
    font-family: "Segoe UI Variable Display", "Segoe UI", -apple-system, Inter, sans-serif;
    background: #061327; color: #f8fafc;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    position: relative; width: 1200px; height: 630px;
    padding: 38px 54px 34px;
    background:
      radial-gradient(680px 380px at 88% 12%, rgba(0, 183, 195, 0.22), transparent 68%),
      radial-gradient(620px 360px at 12% 8%, rgba(0, 120, 212, 0.30), transparent 68%),
      radial-gradient(500px 320px at 56% 92%, rgba(124, 58, 237, 0.16), transparent 68%),
      linear-gradient(180deg, #07162e 0%, #061124 62%, #050d1c 100%);
    display: flex; flex-direction: column; justify-content: space-between;
  }
  .ribbon { position: absolute; top: 0; left: 0; right: 0; height: 6px; background: linear-gradient(90deg, #0078d4 0%, #00b7c3 52%, #8b5cf6 100%); }
  .grid {
    position: absolute; inset: 0;
    background-image:
      linear-gradient(to right, rgba(56, 189, 248, 0.065) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(56, 189, 248, 0.065) 1px, transparent 1px);
    background-size: 40px 40px; pointer-events: none;
  }
  .top-row { position: relative; z-index: 2; display: flex; align-items: center; justify-content: space-between; }
  .eyebrow {
    display: inline-flex; align-items: center; gap: 10px;
    padding: 7px 16px; border-radius: 999px;
    background: rgba(14, 165, 233, 0.12); border: 1px solid rgba(56, 189, 248, 0.35);
    font-size: 13px; font-weight: 700; letter-spacing: 0.09em; color: #7dd3fc; text-transform: uppercase;
  }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: #2dd4bf; box-shadow: 0 0 12px rgba(45, 212, 191, 0.9); }
  .edition-pill {
    padding: 7px 14px; border-radius: 999px;
    background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(148, 163, 184, 0.28);
    font-size: 12px; font-weight: 700; letter-spacing: 0.07em; color: #cbd5e1; text-transform: uppercase;
  }
  .hero { position: relative; z-index: 2; margin-top: 6px; }
  h1 { font-size: 55px; font-weight: 800; line-height: 1.07; letter-spacing: -0.03em; color: #ffffff; }
  .accent {
    display: block;
    background: linear-gradient(92deg, #38bdf8 0%, #2dd4bf 55%, #a78bfa 100%);
    -webkit-background-clip: text; background-clip: text; color: transparent;
  }
  .lead { margin-top: 12px; font-size: 19px; line-height: 1.42; color: #cbd5e1; max-width: 1060px; }
  .lead strong { color: #f8fafc; font-weight: 700; }
  .kpi-strip { position: relative; z-index: 2; display: flex; align-items: center; gap: 12px; margin-top: 14px; }
  .kpi-chip {
    display: inline-flex; align-items: center; gap: 8px;
    padding: 7px 13px; border-radius: 8px;
    background: rgba(15, 28, 49, 0.85); border: 1px solid rgba(56, 189, 248, 0.25);
    font-size: 13.5px; color: #cbd5e1; font-weight: 600;
  }
  .kpi-chip strong { color: #38bdf8; font-weight: 800; font-size: 14.5px; }
  .kpi-chip.teal strong { color: #2dd4bf; }
  .kpi-chip.amber strong { color: #fbbf24; }
  .kpi-chip.violet strong { color: #c4b5fd; }
  .cards { position: relative; z-index: 2; display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-top: 16px; }
  .card {
    background: rgba(11, 22, 40, 0.88); border: 1px solid rgba(148, 163, 184, 0.20);
    border-top: 3px solid #38bdf8; border-radius: 11px;
    padding: 15px 15px 14px; display: flex; flex-direction: column; justify-content: space-between; min-height: 144px;
  }
  .card.c2 { border-top-color: #2dd4bf; }
  .card.c3 { border-top-color: #fbbf24; }
  .card.c4 { border-top-color: #a78bfa; }
  .ck { font-size: 10.5px; font-weight: 750; letter-spacing: 0.08em; text-transform: uppercase; color: #38bdf8; margin-bottom: 6px; }
  .c2 .ck { color: #2dd4bf; }
  .c3 .ck { color: #fbbf24; }
  .c4 .ck { color: #c4b5fd; }
  .ct { font-size: 16px; font-weight: 750; color: #f8fafc; line-height: 1.24; }
  .cd { font-size: 12.5px; color: #94a3b8; line-height: 1.4; margin-top: 8px; }
  .foot {
    position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: center;
    padding-top: 12px; border-top: 1px solid rgba(148, 163, 184, 0.20);
    font-size: 13.5px; color: #94a3b8; font-weight: 600;
  }
  .foot code { font-family: "Cascadia Code", Consolas, monospace; color: #38bdf8; font-weight: 700; }
</style>
</head>
<body>
  <div class="canvas">
    <div class="ribbon"></div>
    <div class="grid"></div>
    <div class="top-row">
      <div class="eyebrow"><span class="dot"></span><span>AZURE APIM + MICROSOFT FOUNDRY &middot; AI GATEWAY REFERENCE</span></div>
      <div class="edition-pill">NO SINGLE MODEL FITS ALL &middot; GPT-4.1 TO GPT-6.2</div>
    </div>
    <div class="hero">
      <h1>
        Heterogeneous Multi-Model Routing
        <span class="accent">on Azure</span>
      </h1>
      <p class="lead">
        One declarative <strong>routes.json</strong> generating <strong>APIM XML</strong>, <strong>OpenAPI 3.0.3</strong>,
        <strong>keyless Bicep</strong>, dual-mode <strong>429 spillover</strong>, and a <strong>zero-spend local SSE simulator</strong>.
      </p>
    </div>
    <div class="kpi-strip">
      <div class="kpi-chip"><strong>8 Routes</strong> GPT-6.2 &middot; 5.6 &middot; 5-Pro &middot; 4.1</div>
      <div class="kpi-chip teal"><strong>3 Regions</strong> 6 Serving + 1 Discovery</div>
      <div class="kpi-chip amber"><strong>Dual 429</strong> Deployment &amp; Pool Spillover</div>
      <div class="kpi-chip violet"><strong>48 Tests</strong> Zero-Spend Local Simulator</div>
    </div>
    <div class="cards">
      <div class="card">
        <div>
          <div class="ck">01 &middot; DECLARATIVE SPEC</div>
          <div class="ct">routes.json &rarr; APIM + OpenAPI</div>
          <div class="cd">Zero drift across policy.xml, OpenAPI 3.0.3, and Bicep with automated --check gates.</div>
        </div>
      </div>
      <div class="card c2">
        <div>
          <div class="ck">02 &middot; FRONTIER GUARDS</div>
          <div class="ct">Responses-Only &amp; SKU Rewrites</div>
          <div class="cd">Enforces stateless Responses on gpt-6.2-sol / gpt-5-pro and strips GPT-5.6 PTU breakpoints.</div>
        </div>
      </div>
      <div class="card c3">
        <div>
          <div class="ck">03 &middot; DUAL 429 RESILIENCE</div>
          <div class="ct">PTU Spillover &amp; Priority Pools</div>
          <div class="cd">Same-account PTU&rarr;PAYG rewrite + cross-account Retry-After circuit breakers, unbuffered SSE.</div>
        </div>
      </div>
      <div class="card c4">
        <div>
          <div class="ck">04 &middot; KEYLESS &amp; TESTABLE</div>
          <div class="ct">Managed Identity Bicep + Lab</div>
          <div class="cd">Zero upstream API keys, scoped RBAC, what-if deploy script, and offline HTTP/SSE simulator.</div>
        </div>
      </div>
    </div>
    <div class="foot">
      <div>MIT Code &amp; CC BY 4.0 Reference &middot; Zero Telemetry &middot; Keyless Managed Identity</div>
      <code>jluocsa.github.io/heterogeneous-model-routing</code>
    </div>
  </div>
</body>
</html>`
}

function buildIconHtml(size) {
  return `<!doctype html><html><head><meta charset="utf-8"/><style>*{margin:0;padding:0}html,body{width:${size}px;height:${size}px;overflow:hidden;background:transparent}svg{width:${size}px;height:${size}px;display:block}</style></head><body>${FAVICON_SVG}</body></html>`
}

function packIco(pngBuffers) {
  // Embed PNG images directly in ICO container (standard Vista+ / modern browser format)
  const count = pngBuffers.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)

  const dirEntries = []
  let offset = 6 + count * 16
  for (const { size, buf } of pngBuffers) {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt8(0, 2)
    entry.writeUInt8(0, 3)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(buf.length, 8)
    entry.writeUInt32LE(offset, 12)
    dirEntries.push(entry)
    offset += buf.length
  }
  return Buffer.concat([header, ...dirEntries, ...pngBuffers.map((p) => p.buf)])
}

async function renderPng(browserBin, html, width, height, scale, port) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmr-cards-'))
  const proc = spawn(
    browserBin,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      `--window-size=${width},${height}`,
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true }
  )

  try {
    let wsUrl = null
    for (let i = 0; i < 80; i++) {
      try {
        const list = await new Promise((resolve, reject) => {
          http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
            let body = ''
            res.on('data', (c) => (body += c))
            res.on('end', () => {
              try { resolve(JSON.parse(body)) } catch (e) { reject(e) }
            })
          }).on('error', reject)
        })
        const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        if (target) { wsUrl = target.webSocketDebuggerUrl; break }
      } catch {}
      await new Promise((r) => setTimeout(r, 120))
    }
    if (!wsUrl) throw new Error('Could not connect to Chrome CDP for card rendering')

    const ws = new WebSocket(wsUrl)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', reject, { once: true })
    })
    let msgId = 0
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++msgId
      const onMsg = (ev) => {
        const msg = JSON.parse(ev.data)
        if (msg.id === id) {
          ws.removeEventListener('message', onMsg)
          if (msg.error) reject(new Error(msg.error.message))
          else resolve(msg.result)
        }
      }
      ws.addEventListener('message', onMsg)
      ws.send(JSON.stringify({ id, method, params }))
    })

    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false })
    await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
    const { frameTree } = await send('Page.getFrameTree')
    await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html })
    await new Promise((r) => setTimeout(r, 250))
    const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } })
    ws.close()
    return Buffer.from(shot.data, 'base64')
  } finally {
    try { proc.kill() } catch {}
    await new Promise((r) => setTimeout(r, 200))
    try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch {}
  }
}

async function main() {
  const browserBin = findBrowser()
  const ogBuf = await renderPng(browserBin, buildOgCardHtml(), 1200, 630, 2, 9511)
  fs.writeFileSync(OG_OUT, ogBuf)
  console.log(`✅ Rendered ${path.relative(ROOT, OG_OUT)} (1200x630 @2x)`)

  const appleBuf = await renderPng(browserBin, buildIconHtml(180), 180, 180, 1, 9512)
  fs.writeFileSync(APPLE_OUT, appleBuf)
  console.log(`✅ Rendered ${path.relative(ROOT, APPLE_OUT)} (180x180)`)

  const ico48 = await renderPng(browserBin, buildIconHtml(48), 48, 48, 1, 9513)
  const ico32 = await renderPng(browserBin, buildIconHtml(32), 32, 32, 1, 9514)
  fs.writeFileSync(ICO_OUT, packIco([{ size: 48, buf: ico48 }, { size: 32, buf: ico32 }]))
  console.log(`✅ Rendered ${path.relative(ROOT, ICO_OUT)} (48x48 + 32x32)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
