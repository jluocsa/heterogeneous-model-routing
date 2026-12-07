#!/usr/bin/env node
/**
 * Deterministic Architecture Diagram Builder for Heterogeneous Multi-Model Routing on Azure.
 *
 * Renders a 2x Retina (3200x1960) architectural diagram at docs/public/architecture-diagram.png
 * using headless Chromium/Edge CDP and DOM-measured SVG routing connectors so arrows align
 * to exact element anchors with zero label collisions.
 */

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const OUT_PNG = path.join(ROOT, 'docs', 'public', 'architecture-diagram.png')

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

function buildDiagramHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1600px; height: 960px; overflow: hidden;
    font-family: "Segoe UI Variable Display", "Segoe UI", -apple-system, Inter, sans-serif;
    background: #061327; color: #f8fafc;
    -webkit-font-smoothing: antialiased;
  }
  code, .mono {
    font-family: "Cascadia Code", "JetBrains Mono", Consolas, monospace;
  }
  .canvas {
    position: relative;
    width: 1600px; height: 960px;
    padding: 22px 28px 20px;
    background:
      radial-gradient(760px 420px at 88% 10%, rgba(0, 183, 195, 0.16), transparent 68%),
      radial-gradient(740px 420px at 14% 8%, rgba(0, 120, 212, 0.24), transparent 68%),
      radial-gradient(560px 360px at 60% 94%, rgba(139, 92, 246, 0.14), transparent 68%),
      linear-gradient(180deg, #07162e 0%, #051022 60%, #040c1a 100%);
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .ribbon {
    position: absolute; top: 0; left: 0; right: 0; height: 5px;
    background: linear-gradient(90deg, #0078d4 0%, #00b7c3 50%, #8b5cf6 100%);
    z-index: 15;
  }
  .grid-bg {
    position: absolute; inset: 0;
    background-image:
      linear-gradient(to right, rgba(56, 189, 248, 0.05) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(56, 189, 248, 0.05) 1px, transparent 1px);
    background-size: 32px 32px;
    pointer-events: none;
  }
  #arrows {
    position: absolute; inset: 0; width: 1600px; height: 960px;
    pointer-events: none; z-index: 10;
  }

  /* Header */
  .header {
    position: relative; z-index: 4;
    display: flex; align-items: flex-end; justify-content: space-between; gap: 16px;
    padding-bottom: 12px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.18);
  }
  .title-block .eyebrow {
    display: inline-flex; align-items: center; gap: 8px;
    font-size: 11px; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: #7dd3fc; margin-bottom: 4px;
  }
  .eyebrow-dot {
    width: 8px; height: 8px; border-radius: 50%;
    background: #2dd4bf; box-shadow: 0 0 10px rgba(45, 212, 191, 0.9);
  }
  .title-block h1 {
    font-size: 25px; font-weight: 800; letter-spacing: -0.025em; color: #ffffff; line-height: 1.15;
  }
  .title-block .sub {
    margin-top: 3px; font-size: 12.2px; color: #94a3b8; font-weight: 500; white-space: nowrap;
  }
  .title-block .sub strong { color: #e2e8f0; font-weight: 700; }

  .legend {
    display: flex; align-items: center; gap: 7px; flex-wrap: nowrap; flex-shrink: 0;
  }
  .leg-item {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 4px 8.5px; border-radius: 999px;
    background: rgba(15, 28, 49, 0.85);
    border: 1px solid rgba(148, 163, 184, 0.24);
    font-size: 10.2px; font-weight: 650; color: #cbd5e1; white-space: nowrap;
  }
  .leg-line { width: 16px; height: 0; border-top: 2.4px solid #38bdf8; }
  .leg-line.amber { border-top-color: #fbbf24; border-top-style: dashed; }
  .leg-line.violet { border-top-color: #a78bfa; }
  .leg-line.teal { border-top-color: #2dd4bf; }
  .leg-line.muted { border-top-color: #94a3b8; border-top-style: dotted; }

  /* Main 4-lane architecture body */
  .main {
    position: relative; z-index: 4;
    flex: 1;
    display: grid;
    grid-template-columns: 278px 330px 172px 1fr;
    gap: 0;
    align-items: stretch;
    margin: 22px 0 12px;
  }

  /* Lane 1: Callers */
  .col-ingress {
    display: flex; flex-direction: column; justify-content: center; gap: 16px;
    padding-right: 32px;
  }
  .box {
    border-radius: 12px;
    background: rgba(10, 22, 42, 0.90);
    border: 1px solid rgba(56, 189, 248, 0.28);
    box-shadow: 0 10px 28px rgba(2, 6, 18, 0.45);
    padding: 13px 14px;
  }
  .box-kicker {
    font-size: 10px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase;
    color: #38bdf8; margin-bottom: 5px;
    display: flex; align-items: center; gap: 6px;
  }
  .box-title {
    font-size: 14.5px; font-weight: 780; color: #ffffff; line-height: 1.25;
  }
  .box-desc {
    margin-top: 5px; font-size: 11.2px; color: #94a3b8; line-height: 1.42;
  }
  .chip-list {
    margin-top: 10px; display: flex; flex-direction: column; gap: 6px;
  }
  .ep-chip {
    padding: 5.5px 8px; border-radius: 7px;
    background: rgba(2, 132, 199, 0.14);
    border: 1px solid rgba(56, 189, 248, 0.32);
    font-size: 9.6px; font-weight: 700; color: #7dd3fc;
    letter-spacing: -0.02em; white-space: nowrap;
  }
  .sec-badge {
    margin-top: 10px;
    display: inline-flex; align-items: center; gap: 6px;
    padding: 5px 8px; border-radius: 6px;
    background: rgba(16, 185, 129, 0.12);
    border: 1px solid rgba(45, 212, 191, 0.34);
    font-size: 10.5px; font-weight: 700; color: #5eead4;
  }
  .sim-box {
    border-color: rgba(167, 139, 250, 0.30);
    background: rgba(14, 21, 44, 0.85);
  }
  .sim-box .box-kicker { color: #c4b5fd; }
  .sim-stat {
    margin-top: 8px; display: flex; flex-wrap: wrap; gap: 5px;
  }
  .mini-pill {
    padding: 3px 7px; border-radius: 5px;
    background: rgba(15, 23, 42, 0.85);
    border: 1px solid rgba(148, 163, 184, 0.24);
    font-size: 10px; font-weight: 700; color: #cbd5e1;
  }
  .mini-pill.violet { border-color: rgba(167, 139, 250, 0.38); color: #ddd6fe; background: rgba(124, 58, 237, 0.14); }
  .mini-pill.teal { border-color: rgba(45, 212, 191, 0.38); color: #99f6e4; background: rgba(13, 148, 136, 0.15); }
  .mini-pill.amber { border-color: rgba(251, 191, 36, 0.42); color: #fde68a; background: rgba(217, 119, 6, 0.16); }
  .mini-pill.blue { border-color: rgba(56, 189, 248, 0.42); color: #bae6fd; background: rgba(2, 132, 199, 0.16); }
  .mini-pill.slate { border-color: rgba(148, 163, 184, 0.32); color: #94a3b8; background: rgba(51, 65, 85, 0.25); }

  /* Lane 2: APIM Gateway Hero Column */
  .col-apim {
    display: flex; flex-direction: column; justify-content: center;
  }
  .apim-card {
    border-radius: 14px;
    background: linear-gradient(180deg, rgba(8, 29, 62, 0.96) 0%, rgba(7, 20, 44, 0.96) 100%);
    border: 1.5px solid rgba(56, 189, 248, 0.55);
    box-shadow: 0 14px 40px rgba(0, 120, 212, 0.22), inset 0 1px 0 rgba(125, 211, 252, 0.25);
    padding: 15px 16px 14px;
    position: relative;
  }
  .apim-head {
    display: flex; align-items: center; justify-content: space-between;
    padding-bottom: 10px;
    border-bottom: 1px solid rgba(56, 189, 248, 0.22);
    margin-bottom: 10px;
  }
  .apim-title-wrap { display: flex; align-items: center; gap: 9px; }
  .apim-icon {
    width: 34px; height: 34px; border-radius: 9px;
    background: linear-gradient(135deg, #0078d4 0%, #00b7c3 100%);
    display: flex; align-items: center; justify-content: center;
    box-shadow: 0 4px 14px rgba(0, 120, 212, 0.45);
    flex-shrink: 0;
  }
  .apim-title { font-size: 15.5px; font-weight: 800; color: #ffffff; line-height: 1.15; }
  .apim-sub { font-size: 10.8px; color: #7dd3fc; font-weight: 650; margin-top: 2px; }

  .stage-list { display: flex; flex-direction: column; gap: 7px; }
  .stage {
    padding: 8px 10px; border-radius: 8px;
    background: rgba(6, 16, 34, 0.80);
    border: 1px solid rgba(148, 163, 184, 0.18);
    border-left: 3px solid #38bdf8;
  }
  .stage.s-guard { border-left-color: #f472b6; }
  .stage.s-route { border-left-color: #38bdf8; }
  .stage.s-cache { border-left-color: #fbbf24; }
  .stage.s-auth { border-left-color: #2dd4bf; }
  .stage-head {
    display: flex; align-items: center; justify-content: space-between;
    font-size: 11px; font-weight: 800; color: #f1f5f9; letter-spacing: 0.01em;
  }
  .stage-tag {
    font-size: 9.5px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase;
    padding: 2px 6px; border-radius: 4px;
    background: rgba(56, 189, 248, 0.14); color: #7dd3fc;
  }
  .s-guard .stage-tag { background: rgba(244, 114, 182, 0.15); color: #f9a8d4; }
  .s-cache .stage-tag { background: rgba(251, 191, 36, 0.15); color: #fde68a; }
  .s-auth .stage-tag { background: rgba(45, 212, 191, 0.15); color: #5eead4; }
  .stage-body {
    margin-top: 3px; font-size: 10.7px; color: #cbd5e1; line-height: 1.38;
  }
  .stage-body code {
    color: #93c5fd; font-size: 10.2px; font-weight: 600;
  }

  .apim-foot {
    margin-top: 10px; padding-top: 8px;
    border-top: 1px dashed rgba(56, 189, 248, 0.24);
    display: flex; justify-content: space-between; align-items: center;
    font-size: 10.2px; color: #94a3b8; font-weight: 650;
  }
  .apim-foot span strong { color: #5eead4; }

  /* Lane 3: Dedicated Routing Channel Gutter (SVG arrows live here) */
  .col-gutter { position: relative; }

  /* Lane 4: 3 Azure Regions */
  .col-regions {
    display: flex; flex-direction: column; justify-content: space-between; gap: 11px;
  }
  .region {
    border-radius: 13px;
    background: rgba(9, 20, 39, 0.78);
    border: 1px solid rgba(56, 189, 248, 0.24);
    padding: 11px 14px 12px;
    position: relative;
  }
  .region.r-central { border-color: rgba(251, 191, 36, 0.30); }
  .region.r-sweden { border-color: rgba(45, 212, 191, 0.34); }
  .region-head {
    display: flex; align-items: center; justify-content: space-between;
    margin-bottom: 9px;
  }
  .region-label {
    display: inline-flex; align-items: center; gap: 8px;
    font-size: 11.5px; font-weight: 850; letter-spacing: 0.08em; text-transform: uppercase;
    color: #7dd3fc;
  }
  .r-central .region-label { color: #fde68a; }
  .r-sweden .region-label { color: #5eead4; }
  .region-pill {
    font-size: 10px; font-weight: 700; color: #94a3b8;
    padding: 2px 8px; border-radius: 999px;
    background: rgba(15, 23, 42, 0.85);
    border: 1px solid rgba(148, 163, 184, 0.22);
  }

  /* East US 2 internal grid */
  .east-top {
    display: grid; grid-template-columns: 1.46fr 1fr; gap: 12px; align-items: stretch;
  }
  .east-right-stack {
    display: flex; flex-direction: column; justify-content: space-between; gap: 22px;
  }
  .east-pool-row {
    margin-top: 10px;
    padding-bottom: 20px;
    display: grid; grid-template-columns: 206px 56px 1fr; gap: 0; align-items: center;
  }
  .pool-members {
    display: grid; grid-template-columns: 1fr 1fr; gap: 10px;
  }

  /* Account cards */
  .acct {
    border-radius: 10px;
    background: rgba(13, 27, 50, 0.94);
    border: 1px solid rgba(148, 163, 184, 0.24);
    padding: 10px 12px;
    position: relative;
  }
  .acct.a-blue { border-top: 3px solid #38bdf8; }
  .acct.a-amber { border-top: 3px solid #fbbf24; }
  .acct.a-violet { border-top: 3px solid #a78bfa; }
  .acct.a-teal { border-top: 3px solid #2dd4bf; }
  .acct.a-classic { border-top: 3px solid #60a5fa; }
  .acct.a-discovery {
    background: rgba(15, 23, 42, 0.62);
    border: 1.5px dashed rgba(148, 163, 184, 0.38);
    padding: 8px 11px;
  }

  .acct-top {
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    margin-bottom: 6px;
  }
  .acct-name { font-size: 13px; font-weight: 800; color: #ffffff; }
  .acct-kind {
    font-size: 9.5px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase;
    padding: 2px 6px; border-radius: 4px;
    background: rgba(56, 189, 248, 0.14); color: #7dd3fc;
    white-space: nowrap;
  }
  .acct-kind.classic { background: rgba(96, 165, 250, 0.16); color: #bfdbfe; }
  .acct-kind.disc { background: rgba(100, 116, 139, 0.22); color: #cbd5e1; }
  .acct-kind.p1 { background: rgba(167, 139, 250, 0.22); color: #ddd6fe; }
  .acct-kind.p2 { background: rgba(251, 191, 36, 0.16); color: #fde68a; }

  .dep-list { display: flex; flex-direction: column; gap: 5px; }
  .dep-row {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 5px 8px; border-radius: 6px;
    background: rgba(6, 16, 33, 0.78);
    border: 1px solid rgba(148, 163, 184, 0.14);
    font-size: 11px;
  }
  .dep-row.spill {
    border-color: rgba(251, 191, 36, 0.34);
    background: rgba(217, 119, 6, 0.10);
  }
  .dep-name { font-weight: 750; color: #f8fafc; font-size: 11px; }
  .dep-arrow { color: #fbbf24; font-weight: 800; margin: 0 3px; }
  .dep-note { font-size: 10px; color: #94a3b8; font-weight: 600; white-space: nowrap; }
  .dep-note.amber { color: #fde68a; }
  .dep-note.pink { color: #f9a8d4; }
  .dep-note.teal { color: #5eead4; }
  .dep-note.blue { color: #93c5fd; }

  /* Pool hub box */
  .pool-hub {
    border-radius: 10px;
    background: linear-gradient(135deg, rgba(76, 29, 149, 0.42) 0%, rgba(28, 25, 68, 0.92) 100%);
    border: 1.5px solid rgba(167, 139, 250, 0.62);
    box-shadow: 0 6px 20px rgba(124, 58, 237, 0.20);
    padding: 10px 12px;
  }
  .pool-hub .acct-name { color: #ede9fe; font-size: 12.5px; }
  .pool-sub { font-size: 10.2px; color: #c4b5fd; line-height: 1.38; margin-top: 3px; }

  /* Central US & Sweden Central 2-column compact layouts */
  .central-grid {
    display: grid; grid-template-columns: 1.35fr 1fr; gap: 10px; align-items: stretch;
  }
  .sweden-grid {
    display: flex; align-items: center; justify-content: space-between; gap: 14px;
  }

  /* Footer: Spec-Driven Control Plane */
  .footer {
    position: relative; z-index: 4;
    display: flex; align-items: center; justify-content: space-between; gap: 14px;
    padding: 10px 16px;
    border-radius: 10px;
    background: rgba(8, 20, 40, 0.92);
    border: 1px solid rgba(56, 189, 248, 0.22);
  }
  .foot-left {
    display: flex; align-items: center; gap: 9px; flex-wrap: wrap;
    font-size: 11.5px; color: #cbd5e1; font-weight: 650;
  }
  .foot-kicker {
    font-size: 10px; font-weight: 850; letter-spacing: 0.08em; text-transform: uppercase;
    color: #38bdf8; padding-right: 4px;
  }
  .pipe-chip {
    padding: 3px 8px; border-radius: 5px;
    background: rgba(15, 28, 49, 0.95);
    border: 1px solid rgba(56, 189, 248, 0.28);
    color: #e2e8f0; font-size: 11px; font-weight: 700;
  }
  .pipe-chip.teal { border-color: rgba(45, 212, 191, 0.36); color: #99f6e4; }
  .pipe-sep { color: #38bdf8; font-weight: 800; }
  .foot-right {
    font-size: 11px; color: #94a3b8; font-weight: 650; white-space: nowrap;
  }
  .foot-right strong { color: #5eead4; }
</style>
</head>
<body>
  <div class="canvas" id="canvas">
    <div class="ribbon"></div>
    <div class="grid-bg"></div>
    <svg id="arrows" viewBox="0 0 1600 960" xmlns="http://www.w3.org/2000/svg"></svg>

    <!-- Header -->
    <div class="header">
      <div class="title-block">
        <div class="eyebrow"><span class="eyebrow-dot"></span><span>AZURE ARCHITECTURE REFERENCE &middot; SPEC-DRIVEN AI GATEWAY</span></div>
        <h1>Heterogeneous Multi-Model Routing on Azure</h1>
        <div class="sub">
          <strong>1 OpenAI v1 Surface</strong> &middot; <strong>8 Routes</strong> &middot; <strong>3 Regions</strong> &middot; <strong>6 Serving + 1 Discovery</strong> &middot; Keyless MI &amp; Dual 429 Spillover
        </div>
      </div>
      <div class="legend">
        <div class="leg-item"><span class="leg-line"></span>Direct</div>
        <div class="leg-item"><span class="leg-line amber"></span>Same-Acct 429 (PTU&rarr;PAYG)</div>
        <div class="leg-item"><span class="leg-line violet"></span>Priority Pool</div>
        <div class="leg-item"><span class="leg-line teal"></span>EU Pin</div>
        <div class="leg-item"><span class="leg-line muted"></span>Discovery (No RBAC)</div>
      </div>
    </div>

    <!-- Main 4-column architecture grid -->
    <div class="main">
      <!-- Column 1: Ingress & Local Simulator -->
      <div class="col-ingress">
        <div class="box" id="node-client">
          <div class="box-kicker">INGRESS &middot; CALLERS</div>
          <div class="box-title">Apps, Agents &amp; OpenAI v1 SDKs</div>
          <div class="box-desc">Unified client contract across frontier reasoning, PTU workhorses, fast routers &amp; legacy deployments.</div>
          <div class="chip-list">
            <div class="ep-chip mono">POST /inference/v1/chat/completions</div>
            <div class="ep-chip mono">POST /inference/v1/responses</div>
          </div>
          <div class="sec-badge">&#128274; Inbound keys stripped at edge</div>
        </div>

        <div class="box sim-box" id="node-local">
          <div class="box-kicker">ZERO-SPEND PARITY</div>
          <div class="box-title">Offline HTTP/SSE &amp; Browser Simulators</div>
          <div class="box-desc">Same <code style="color:#ddd6fe">config/routes.json</code> drives local Python fault injection and browser trace parity.</div>
          <div class="sim-stat">
            <span class="mini-pill violet mono">lab.server :8080</span>
            <span class="mini-pill teal">40 Python Tests</span>
            <span class="mini-pill blue">512 Parity States</span>
            <span class="mini-pill amber">429 Fault Inject</span>
          </div>
        </div>
      </div>

      <!-- Column 2: APIM Inference Gateway -->
      <div class="col-apim">
        <div class="apim-card" id="node-apim">
          <div class="apim-head">
            <div class="apim-title-wrap">
              <div class="apim-icon">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M4 6h7l3 6-3 6H4" />
                  <path d="M14 12h6" />
                  <path d="M17 9l3 3-3 3" />
                </svg>
              </div>
              <div>
                <div class="apim-title">Azure API Management</div>
                <div class="apim-sub">Generated <code>policies/policy.xml</code> + <code>openapi.json</code></div>
              </div>
            </div>
          </div>

          <div class="stage-list">
            <div class="stage">
              <div class="stage-head"><span>1. Ingress &amp; Payload Guard</span><span class="stage-tag">&le; 100 KB</span></div>
              <div class="stage-body">Validates JSON body cap; strips inbound <code>api-key</code> and caller <code>Authorization</code>.</div>
            </div>
            <div class="stage s-guard">
              <div class="stage-head"><span>2. Stateless &amp; Capability Guard</span><span class="stage-tag">400 Edge</span></div>
              <div class="stage-body">Enforces <code>store: false</code> on <code>/responses</code> (rejects <code>previous_response_id</code>, <code>conversation</code>, <code>background: true</code>); blocks Chat on Responses-only frontier models.</div>
            </div>
            <div class="stage s-route">
              <div class="stage-head"><span>3. Declarative Alias Dispatch</span><span class="stage-tag">8 Routes</span></div>
              <div class="stage-body">Deterministic <code>body["model"]</code> switch across <code>direct</code>, <code>deployment</code>, and <code>pool</code> topologies.</div>
            </div>
            <div class="stage s-cache">
              <div class="stage-head"><span>4. SKU-Aware Cache Rewriter</span><span class="stage-tag">GPT-5.6</span></div>
              <div class="stage-body">Strips <code>prompt_cache_options</code> / <code>breakpoint</code> on PTU leg (keeps <code>prompt_cache_key</code>); restores verbatim from <code>original-body</code> on 429 Standard spillover.</div>
            </div>
            <div class="stage s-auth">
              <div class="stage-head"><span>5. Keyless Managed Identity &amp; SSE</span><span class="stage-tag">Zero Keys</span></div>
              <div class="stage-body">System-assigned MI (<code>Cognitive Services OpenAI User</code> on serving accounts only); <code>buffer-response="false"</code>, <code>timeout="240"</code>, retry on 429 only (no 5xx replay).</div>
            </div>
          </div>

          <div class="apim-foot">
            <span>Auth: <strong>Entra MI Bearer</strong></span>
            <span>Failover: <strong>Bounded 429 Only</strong></span>
          </div>
        </div>
      </div>

      <!-- Column 3: Routing Channel Gutter -->
      <div class="col-gutter"></div>

      <!-- Column 4: 3 Azure Regions -->
      <div class="col-regions">
        <!-- Region 1: East US 2 -->
        <div class="region" id="region-east">
          <div class="region-head">
            <div class="region-label">&#9670; East US 2 &middot; Primary Frontier, Pool &amp; Legacy Bridge</div>
            <div class="region-pill">4 Serving + 1 Discovery Account</div>
          </div>

          <div class="east-top">
            <!-- foundry3 -->
            <div class="acct a-blue" id="node-f3">
              <div class="acct-top">
                <span class="acct-name mono">foundry3</span>
                <span class="acct-kind">AIServices &middot; Serving</span>
              </div>
              <div class="dep-list">
                <div class="dep-row">
                  <span class="dep-name mono">gpt-6.2-sol</span>
                  <span class="dep-note pink">Responses only &middot; Cache opts kept</span>
                </div>
                <div class="dep-row">
                  <span class="dep-name mono">gpt-5-pro</span>
                  <span class="dep-note pink">Responses only &middot; Stateless</span>
                </div>
                <div class="dep-row spill">
                  <span class="dep-name mono">gpt-5.6-terra-ptu<span class="dep-arrow">&rarr;</span>std</span>
                  <span class="dep-note amber">429 rewrite + restore cache</span>
                </div>
              </div>
            </div>

            <!-- foundry4 + foundry5 -->
            <div class="east-right-stack">
              <div class="acct a-classic" id="node-f4">
                <div class="acct-top">
                  <span class="acct-name mono">foundry4</span>
                  <span class="acct-kind classic">Classic OpenAI</span>
                </div>
                <div class="dep-list">
                  <div class="dep-row">
                    <span class="dep-name mono">legacy-gpt-4o</span>
                    <span class="dep-note blue">Direct v1 bridge</span>
                  </div>
                </div>
              </div>

              <div class="acct a-discovery" id="node-f5">
                <div class="acct-top" style="margin-bottom:3px">
                  <span class="acct-name mono" style="color:#cbd5e1;font-size:12px">foundry5</span>
                  <span class="acct-kind disc">Discovery Only</span>
                </div>
                <div style="font-size:10.3px;color:#94a3b8;line-height:1.35">
                  <code style="color:#cbd5e1">serving: false</code> &middot; Excluded from APIM backends &amp; RBAC
                </div>
              </div>
            </div>
          </div>

          <!-- East US 2 Priority Pool Row -->
          <div class="east-pool-row">
            <div class="pool-hub" id="node-pool">
              <div class="acct-top" style="margin-bottom:2px">
                <span class="acct-name mono">gpt54mini-pool</span>
                <span class="acct-kind p1">APIM Pool</span>
              </div>
              <div class="pool-sub">
                Native 429 circuit breaker &middot; <code style="color:#e9d5ff">acceptRetryAfter: true</code> (60s trip)
              </div>
            </div>

            <div></div>

            <div class="pool-members">
              <div class="acct a-violet" id="node-f6">
                <div class="acct-top">
                  <span class="acct-name mono">foundry6</span>
                  <span class="acct-kind p1">Priority 1</span>
                </div>
                <div class="dep-row">
                  <span class="dep-name mono">gpt-5.4-mini</span>
                  <span class="dep-note" style="color:#ddd6fe">100% healthy traffic</span>
                </div>
              </div>

              <div class="acct a-amber" id="node-f7">
                <div class="acct-top">
                  <span class="acct-name mono">foundry7</span>
                  <span class="acct-kind p2">Priority 2</span>
                </div>
                <div class="dep-row spill">
                  <span class="dep-name mono">gpt-5.4-mini</span>
                  <span class="dep-note amber">429 spillover target</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Region 2: Central US -->
        <div class="region r-central">
          <div class="region-head">
            <div class="region-label">&#9670; Central US &middot; Same-Account PTU Spillover + Isolated Sibling</div>
            <div class="region-pill">1 Serving Account &middot; No Account-Wide Breaker</div>
          </div>
          <div class="acct a-amber" id="node-f2">
            <div class="acct-top">
              <span class="acct-name mono">foundry2</span>
              <span class="acct-kind">AIServices &middot; Serving</span>
            </div>
            <div class="central-grid">
              <div class="dep-row spill">
                <span class="dep-name mono">gpt-5-mini-ptu<span class="dep-arrow">&rarr;</span>gpt-5-mini-tpm</span>
                <span class="dep-note amber">429 body["model"] rewrite</span>
              </div>
              <div class="dep-row">
                <span class="dep-name mono">gpt-5-nano</span>
                <span class="dep-note blue">Direct &middot; sibling unaffected</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Region 3: Sweden Central -->
        <div class="region r-sweden">
          <div class="region-head">
            <div class="region-label">&#9670; Sweden Central &middot; EU Data Residency Pinning</div>
            <div class="region-pill">1 Serving Account &middot; Direct Pass-Through</div>
          </div>
          <div class="acct a-teal" id="node-f1">
            <div class="sweden-grid">
              <div style="display:flex;align-items:center;gap:10px">
                <span class="acct-name mono">foundry1</span>
                <span class="acct-kind" style="background:rgba(45,212,191,0.16);color:#5eead4">AIServices &middot; EU Serving</span>
              </div>
              <div class="dep-row" style="flex:1;max-width:440px">
                <span class="dep-name mono">gpt-4.1</span>
                <span class="dep-note teal">Direct EU pin &middot; preserves 429 (never silently degrades)</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Bottom Spec-Driven Control Plane Bar -->
    <div class="footer">
      <div class="foot-left">
        <span class="foot-kicker">SPEC-DRIVEN CONTROL PLANE</span>
        <span class="pipe-chip mono">config/routes.json</span>
        <span class="pipe-sep">&rarr;</span>
        <span class="pipe-chip mono">lab.render --check</span>
        <span class="pipe-sep">&rarr;</span>
        <span class="pipe-chip mono">policies/policy.xml</span>
        <span class="pipe-chip mono">openapi.json</span>
        <span class="pipe-chip teal mono">infra/main.bicep (MI RBAC &middot; what-if)</span>
        <span class="pipe-chip mono">engine.js (512 parity tests)</span>
      </div>
      <div class="foot-right"><strong>Zero Upstream Keys</strong> &middot; MIT &amp; CC BY 4.0</div>
    </div>
  </div>

<script>
window.drawConnectors = function () {
  const svg = document.getElementById('arrows')
  const canvasRect = document.getElementById('canvas').getBoundingClientRect()
  const ns = 'http://www.w3.org/2000/svg'

  function rect(id) {
    const r = document.getElementById(id).getBoundingClientRect()
    return {
      left: r.left - canvasRect.left,
      right: r.right - canvasRect.left,
      top: r.top - canvasRect.top,
      bottom: r.bottom - canvasRect.top,
      cx: (r.left + r.right) / 2 - canvasRect.left,
      cy: (r.top + r.bottom) / 2 - canvasRect.top,
      w: r.width,
      h: r.height,
    }
  }

  function el(tag, attrs, parent = svg) {
    const n = document.createElementNS(ns, tag)
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v))
    parent.appendChild(n)
    return n
  }

  // Arrowhead markers
  const defs = el('defs', {})
  const colors = {
    blue: '#38bdf8',
    amber: '#fbbf24',
    violet: '#a78bfa',
    teal: '#2dd4bf',
    muted: '#64748b',
  }
  for (const [name, fill] of Object.entries(colors)) {
    const m = el('marker', {
      id: 'arr-' + name,
      viewBox: '0 0 10 10',
      refX: '8.5',
      refY: '5',
      markerWidth: '6.5',
      markerHeight: '6.5',
      orient: 'auto-start-reverse',
    }, defs)
    el('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill }, m)
  }

  function addLabel(x, y, text, color, bg = '#071429', fontSize = 10.1) {
    const g = el('g', {})
    const padX = fontSize < 9.5 ? 6 : 8
    const approxW = text.length * (fontSize * 0.61) + padX * 2
    const h = fontSize < 9.5 ? 18 : 21
    el('rect', {
      x: x - approxW / 2,
      y: y - h / 2,
      width: approxW,
      height: h,
      rx: 6,
      fill: bg,
      stroke: color,
      'stroke-opacity': '0.68',
      'stroke-width': '1.2',
    }, g)
    const t = el('text', {
      x,
      y: y + (fontSize < 9.5 ? 3.2 : 3.6),
      'text-anchor': 'middle',
      fill: '#f1f5f9',
      'font-family': '"Cascadia Code", Consolas, monospace',
      'font-size': String(fontSize),
      'font-weight': '700',
    }, g)
    t.textContent = text
  }

  function drawCurve(x1, y1, x2, y2, colorKey, opts = {}) {
    const dx = Math.abs(x2 - x1)
    const c1x = opts.c1x ?? (x1 + dx * 0.48)
    const c2x = opts.c2x ?? (x2 - dx * 0.48)
    const d = 'M ' + x1 + ' ' + y1 + ' C ' + c1x + ' ' + y1 + ', ' + c2x + ' ' + y2 + ', ' + x2 + ' ' + y2
    el('path', {
      d,
      fill: 'none',
      stroke: colors[colorKey],
      'stroke-width': opts.width || '2.2',
      'stroke-dasharray': opts.dash || '',
      'stroke-opacity': opts.opacity || '0.95',
      'marker-end': 'url(#arr-' + colorKey + ')',
    })
    el('circle', { cx: x1, cy: y1, r: '3.2', fill: colors[colorKey] })
    if (opts.label) {
      const lx = opts.lx ?? (x1 + x2) / 2
      const ly = opts.ly ?? (y1 + y2) / 2
      addLabel(lx, ly, opts.label, colors[colorKey], '#071429', opts.fontSize || 10.1)
    }
  }

  const client = rect('node-client')
  const apim = rect('node-apim')
  const regionEast = rect('region-east')
  const f3 = rect('node-f3')
  const f4 = rect('node-f4')
  const f5 = rect('node-f5')
  const pool = rect('node-pool')
  const f6 = rect('node-f6')
  const f7 = rect('node-f7')
  const f2 = rect('node-f2')
  const f1 = rect('node-f1')

  // 1. Client -> APIM
  drawCurve(client.right + 2, client.cy, apim.left - 5, client.cy, 'blue', { width: '2.8' })

  // 2. APIM right edge -> 5 clean fan-out lanes (ordered top-to-bottom with ZERO crossings)
  const gutterMid = (apim.right + regionEast.left) / 2
  const apimStartX = apim.right + 2

  // Route 1 (highest port): APIM -> foundry4 routed cleanly ABOVE East US 2 top border -> drops cleanly into foundry4 top-left (clearing the region pill)
  const pTopY = apim.top + apim.h * 0.12
  const skyY = regionEast.top - 16
  const f4DropX = f4.left + 36
  const laneLegacy = [
    'M ' + apimStartX + ' ' + pTopY,
    'C ' + (apimStartX + 46) + ' ' + pTopY + ', ' + (gutterMid - 22) + ' ' + skyY + ', ' + (gutterMid + 22) + ' ' + skyY,
    'L ' + (f4DropX - 10) + ' ' + skyY,
    'Q ' + f4DropX + ' ' + skyY + ', ' + f4DropX + ' ' + (skyY + 10),
    'L ' + f4DropX + ' ' + (f4.top - 5),
  ].join(' ')
  el('path', {
    d: laneLegacy,
    fill: 'none',
    stroke: colors.blue,
    'stroke-width': '2',
    'stroke-opacity': '0.92',
    'marker-end': 'url(#arr-blue)',
  })
  el('circle', { cx: apimStartX, cy: pTopY, r: '3.2', fill: colors.blue })
  addLabel(f3.cx + 70, skyY, 'legacy-gpt-4o (classic OpenAI)', colors.blue, '#071429', 9.4)

  // Route 2: APIM -> foundry3 (gpt-6.2-sol · gpt-5-pro · gpt-5.6-terra)
  const p2y = apim.top + apim.h * 0.28
  drawCurve(apimStartX, p2y, f3.left - 5, f3.cy, 'blue', {
    label: '6.2-sol · 5-pro · 5.6-terra',
    lx: gutterMid,
    ly: f3.cy - 18,
    fontSize: 9.1,
  })

  // Route 3: APIM -> gpt54mini-pool
  const p3y = apim.top + apim.h * 0.50
  drawCurve(apimStartX, p3y, pool.left - 5, pool.cy, 'violet', {
    label: 'gpt-5.4-mini',
    lx: gutterMid,
    ly: pool.cy - 2,
  })

  // Route 4: APIM -> foundry2 (Central US)
  const p4y = apim.top + apim.h * 0.72
  drawCurve(apimStartX, p4y, f2.left - 5, f2.cy, 'amber', {
    dash: '7,4',
    label: 'gpt-5-mini · gpt-5-nano',
    lx: gutterMid,
    ly: f2.cy,
    fontSize: 9.5,
  })

  // Route 5: APIM -> foundry1 (Sweden Central)
  const p5y = apim.top + apim.h * 0.89
  drawCurve(apimStartX, p5y, f1.left - 5, f1.cy, 'teal', {
    label: 'gpt-4.1 (EU)',
    lx: gutterMid,
    ly: f1.cy,
  })

  // 3. Inside East US 2: gpt54mini-pool -> foundry6 (P1 healthy) and foundry7 (P2 429 Retry-After)
  const poolMidX = (pool.right + f6.left) / 2
  drawCurve(pool.right + 2, pool.cy - 10, f6.left - 5, f6.cy, 'violet', {
    width: '2.2',
    c1x: poolMidX,
    c2x: poolMidX,
    label: 'P1',
    lx: poolMidX,
    ly: f6.cy - 18,
    fontSize: 9,
  })
  const railY = Math.max(f6.bottom, f7.bottom) + 12
  const f7Path = [
    'M ' + (pool.right + 2) + ' ' + (pool.cy + 14),
    'L ' + (poolMidX - 4) + ' ' + (pool.cy + 14),
    'Q ' + poolMidX + ' ' + (pool.cy + 14) + ', ' + poolMidX + ' ' + (pool.cy + 18),
    'L ' + poolMidX + ' ' + (railY - 4),
    'Q ' + poolMidX + ' ' + railY + ', ' + (poolMidX + 4) + ' ' + railY,
    'L ' + (f7.cx - 4) + ' ' + railY,
    'Q ' + f7.cx + ' ' + railY + ', ' + f7.cx + ' ' + (railY - 4),
    'L ' + f7.cx + ' ' + (f7.bottom + 5),
  ].join(' ')
  el('path', {
    d: f7Path,
    fill: 'none',
    stroke: colors.amber,
    'stroke-width': '2',
    'stroke-dasharray': '5,4',
    'marker-end': 'url(#arr-amber)',
  })
  el('circle', { cx: pool.right + 2, cy: pool.cy + 14, r: '3', fill: colors.amber })
  addLabel((f6.cx + f7.cx) / 2, railY, '429 Retry-After -> P2', colors.amber, '#071429', 9)

  // 4. Inside East US 2: foundry5 (Discovery) -.metadata.-> foundry4
  el('path', {
    d: 'M ' + f5.cx + ' ' + (f5.top - 2) + ' L ' + f4.cx + ' ' + (f4.bottom + 5),
    fill: 'none',
    stroke: '#94a3b8',
    'stroke-width': '1.8',
    'stroke-dasharray': '3,4',
    'marker-end': 'url(#arr-muted)',
  })
  addLabel(f5.cx, (f5.top + f4.bottom) / 2, 'metadata only', '#94a3b8', '#091427', 8.8)
}
</script>
</body>
</html>`
}

async function renderPng(browserBin, html, width, height, scale, port) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmr-arch-'))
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
      await new Promise((r) => setTimeout(r, 150))
    }
    if (!wsUrl) throw new Error('Timed out waiting for headless browser CDP endpoint.')

    const ws = new WebSocket(wsUrl)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', reject, { once: true })
    })

    let nextId = 1
    const pending = new Map()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString())
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message))
        else resolve(msg.result)
      }
    })
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++
        pending.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params }))
      })

    await send('Page.enable')
    await send('Runtime.enable')
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: scale,
      mobile: false,
    })

    const tmpHtml = path.join(userDataDir, 'diagram.html')
    fs.writeFileSync(tmpHtml, html, 'utf8')
    const fileUrl = 'file:///' + tmpHtml.replace(/\\/g, '/')
    await send('Page.navigate', { url: fileUrl })
    await new Promise((r) => setTimeout(r, 700))
    await send('Runtime.evaluate', { expression: 'window.drawConnectors()' })
    await new Promise((r) => setTimeout(r, 250))

    const { data } = await send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
    })
    ws.close()
    return Buffer.from(data, 'base64')
  } finally {
    try { proc.kill() } catch {}
    await new Promise((r) => setTimeout(r, 300))
    try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch {}
  }
}

async function main() {
  const browserBin = findBrowser()
  console.log(`Rendering high-DPI architecture diagram via ${path.basename(browserBin)}...`)
  const png = await renderPng(browserBin, buildDiagramHtml(), 1600, 960, 1.5, 9461)
  fs.writeFileSync(OUT_PNG, png)
  console.log(`✅ Wrote ${path.relative(ROOT, OUT_PNG)} (${(png.length / 1024).toFixed(1)} KB, 2400x1440)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
