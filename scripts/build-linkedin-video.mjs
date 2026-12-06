#!/usr/bin/env node
/**
 * Deterministic ~75s Intro Trailer Builder
 * for Heterogeneous Multi-Model Routing on Azure.
 *
 * Orchestrates:
 *   1. Real live VitePress RouteSimulator screenshots captured via headless Chromium
 *   2. Neural voiceover + 48 kHz stereo keynote score + .srt & .vtt captions
 *   3. Parallel headless Chromium CDP workers rendering linkedin-stage.html @ 1080p 30fps
 *   4. Single-pass iPhone-smooth H.264 isom High@L4.0 yuv420p BT.709 + 48 kHz AAC MP4 (+faststart)
 *   5. High-contrast 1920x1080 poster & clickable README video preview card
 */

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolvePython3Command } from './run-python.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST_DIR = path.join(ROOT, 'docs', '.vitepress', 'dist')
const BUILD_DIR = path.join(ROOT, 'cache', 'linkedin-video-build')
const SHOTS_DIR = path.join(BUILD_DIR, 'sim-shots')
const PUBLIC_VIDEO_DIR = path.join(ROOT, 'docs', 'public', 'video')

const STAGE_HTML = path.join(__dirname, 'video-studio', 'linkedin-stage.html')
const AUDIO_SCRIPT = path.join(__dirname, 'video-studio', 'synthesize-linkedin-audio.py')

const OUT_MP4 = path.join(PUBLIC_VIDEO_DIR, 'heterogeneous-model-routing-intro.mp4')
const OUT_POSTER = path.join(PUBLIC_VIDEO_DIR, 'heterogeneous-model-routing-intro-poster.png')
const OUT_README_CARD = path.join(PUBLIC_VIDEO_DIR, 'readme-video-card.png')

const FPS = Number(process.env.LINKEDIN_VIDEO_FPS || 30)
const DSF = Number(process.env.LINKEDIN_VIDEO_DSF || 1)
const WORKERS = Math.min(5, Math.max(2, Math.floor((os.cpus()?.length || 4) * 0.65)))

const args = new Set(process.argv.slice(2))
const keyframesOnly = args.has('--keyframes-only')
const skipAudio = args.has('--skip-audio')

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
}

function findExecutableOnPath(names) {
  const pathDirs = (process.env.PATH || '').split(path.delimiter)
  for (const name of names) {
    for (const dir of pathDirs) {
      if (!dir) continue
      const full = path.join(dir, name)
      if (fs.existsSync(full)) return full
    }
  }
  return null
}

function walkMatch(baseDir, matcher, maxDepth = 5, depth = 0) {
  if (!baseDir || !fs.existsSync(baseDir) || depth > maxDepth) return []
  const found = []
  let entries = []
  try { entries = fs.readdirSync(baseDir, { withFileTypes: true }) } catch { return found }
  for (const entry of entries) {
    const full = path.join(baseDir, entry.name)
    if (entry.isDirectory()) found.push(...walkMatch(full, matcher, maxDepth, depth + 1))
    else if (matcher(full, entry.name)) found.push(full)
  }
  return found
}

function findFfmpeg() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH
  const onPath = findExecutableOnPath(process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg'])
  if (onPath) return onPath
  const localApp = process.env.LOCALAPPDATA || ''
  if (localApp) {
    const uvBins = walkMatch(path.join(localApp, 'uv', 'cache'), (_f, n) => /^ffmpeg.*\.exe$/i.test(n), 5)
    uvBins.sort((a, b) => Number(!a.includes('imageio_ffmpeg')) - Number(!b.includes('imageio_ffmpeg')))
    if (uvBins.length > 0) return uvBins[0]
    const pwBins = walkMatch(path.join(localApp, 'ms-playwright'), (_f, n) => /^ffmpeg.*\.exe$/i.test(n), 3)
    if (pwBins.length > 0) return pwBins[0]
  }
  throw new Error('FFmpeg binary not found. Set FFMPEG_PATH or install ffmpeg.')
}

function findBrowser() {
  if (process.env.BROWSER_PATH && fs.existsSync(process.env.BROWSER_PATH)) return process.env.BROWSER_PATH
  const winCandidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ]
  for (const c of winCandidates) if (fs.existsSync(c)) return c
  const unixCandidates = findExecutableOnPath(['google-chrome', 'microsoft-edge', 'chromium', 'chromium-browser'])
  if (unixCandidates) return unixCandidates
  throw new Error('Chromium/Chrome/Edge browser not found. Set BROWSER_PATH.')
}

async function connectCdp(browserBin, port, userDataDir) {
  fs.mkdirSync(userDataDir, { recursive: true })
  const proc = spawn(
    browserBin,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-gpu-vsync',
      '--run-all-compositor-stages-before-draw',
      '--hide-scrollbars',
      '--mute-audio',
      '--window-size=1920,1080',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true }
  )

  let wsUrl = null
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const list = await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
          let body = ''
          res.on('data', (chunk) => (body += chunk))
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
  if (!wsUrl) { proc.kill(); throw new Error(`Timed out waiting for Chrome CDP on port ${port}`) }

  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })

  let msgId = 0
  const pending = new Map()
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'))
      else resolve(msg.result)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++msgId
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })

  return {
    send,
    async close() {
      try { ws.close() } catch {}
      try { proc.kill() } catch {}
    },
  }
}

function startDistServer() {
  const basePrefix = '/heterogeneous-model-routing'
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const parsed = new URL(req.url || '/', 'http://127.0.0.1')
        let pathname = decodeURIComponent(parsed.pathname)
        if (pathname.startsWith(basePrefix)) pathname = pathname.slice(basePrefix.length) || '/'
        let filePath = path.join(DIST_DIR, pathname)
        if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
          filePath = path.join(filePath, 'index.html')
        } else if (!fs.existsSync(filePath) && fs.existsSync(`${filePath}.html`)) {
          filePath = `${filePath}.html`
        }
        if (!fs.existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return }
        const ext = path.extname(filePath).toLowerCase()
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' })
        fs.createReadStream(filePath).pipe(res)
      } catch (err) { res.writeHead(500); res.end(String(err)) }
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

async function captureLiveSimulatorShots(browserBin) {
  if (!fs.existsSync(path.join(DIST_DIR, 'simulator', 'index.html'))) {
    throw new Error('Missing built site in docs/.vitepress/dist. Run `npm run docs:build` first.')
  }
  fs.mkdirSync(SHOTS_DIR, { recursive: true })
  const { server, port } = await startDistServer()
  const baseUrl = `http://127.0.0.1:${port}/heterogeneous-model-routing`
  const profileDir = path.join(BUILD_DIR, 'profile-sim-shots')
  const cdp = await connectCdp(browserBin, 9520, profileDir)

  const targets = [
    {
      key: 's56_spill',
      file: 'sim-56-spill.png',
      url: `${baseUrl}/simulator/?model=gpt-5.6-terra&op=responses&fault=primary-429&cache=1&stream=1#sim`,
    },
    {
      key: 's62_guard',
      file: 'sim-62-guard.png',
      url: `${baseUrl}/simulator/?model=gpt-6.2-sol&op=chat/completions&fault=healthy&cache=1#sim`,
    },
    {
      key: 'spool_429',
      file: 'sim-pool-429.png',
      url: `${baseUrl}/simulator/?model=gpt-5.4-mini&op=chat/completions&fault=primary-429&stream=1#sim`,
    },
    {
      key: 's_stateless',
      file: 'sim-stateless.png',
      url: `${baseUrl}/simulator/?model=gpt-6.2-sol&op=responses&fault=healthy&stateful=1#sim`,
    },
  ]

  const assets = {}
  console.log('📸 Capturing real live Route Simulator UI screenshots from built VitePress site...')
  try {
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 675, deviceScaleFactor: 2, mobile: false })

    for (const item of targets) {
      await cdp.send('Page.navigate', { url: 'about:blank' })
      await new Promise((r) => setTimeout(r, 120))
      await cdp.send('Page.navigate', { url: item.url })
      await new Promise((r) => setTimeout(r, 950))
      await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          document.documentElement.classList.add('dark');
          const style = document.createElement('style');
          style.textContent = [
            '.VPNav, .VPSidebar, .VPLocalNav, .VPFooter, .VPDocFooter { display: none !important; }',
            '.vp-doc > div > :not(#sim) { display: none !important; }',
            '.VPContent.has-sidebar { padding-left: 0 !important; padding-top: 0 !important; }',
            '.VPDoc { padding: 12px 18px !important; }',
            '.VPDoc .container, .VPDoc .content-container { max-width: 1160px !important; margin: 0 auto !important; padding: 0 !important; }',
            '.rs-box { margin: 0 !important; padding: 14px 18px !important; }',
            '.rs-head { margin-bottom: 10px !important; padding-bottom: 8px !important; }',
            '.rs-curl { display: none !important; }'
          ].join(' ');
          document.head.appendChild(style);
          window.scrollTo(0, 0);
        })();`,
      })
      await new Promise((r) => setTimeout(r, 350))
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const outPath = path.join(SHOTS_DIR, item.file)
      fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'))
      assets[item.key] = pathToFileURL(outPath).href
      console.log(`   ✓ Captured live UI: ${item.file}`)
    }
  } finally {
    await cdp.close()
    await new Promise((resolve) => server.close(resolve))
  }
  return assets
}

function buildPosterHtml(durationLabel, withPlayBox = false) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1920px; height: 1080px; overflow: hidden;
    font-family: "Segoe UI Variable Display", "Segoe UI", -apple-system, Inter, sans-serif;
    background: #040a15; color: #f8fafc; -webkit-font-smoothing: antialiased;
  }
  .canvas {
    position: relative; width: 1920px; height: 1080px; padding: 58px 86px 54px;
    background:
      radial-gradient(920px 520px at 88% 12%, rgba(0, 183, 195, 0.24), transparent 68%),
      radial-gradient(880px 520px at 12% 14%, rgba(0, 120, 212, 0.30), transparent 68%),
      radial-gradient(780px 440px at 54% 94%, rgba(124, 58, 237, 0.20), transparent 70%),
      linear-gradient(180deg, #06142a 0%, #050d1e 60%, #030812 100%);
    display: flex; flex-direction: column; justify-content: space-between;
  }
  .ribbon { position: absolute; top: 0; left: 0; right: 0; height: 8px; background: linear-gradient(90deg, #0078d4 0%, #00b7c3 50%, #8b5cf6 100%); }
  .grid {
    position: absolute; inset: 0;
    background-image:
      linear-gradient(to right, rgba(56, 189, 248, 0.065) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(56, 189, 248, 0.065) 1px, transparent 1px);
    background-size: 48px 48px; pointer-events: none;
  }
  .top { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: center; }
  .pill {
    display: inline-flex; align-items: center; gap: 12px; padding: 12px 24px; border-radius: 999px;
    background: rgba(14, 165, 233, 0.16); border: 1.5px solid rgba(56, 189, 248, 0.44);
    font-size: 20px; font-weight: 800; letter-spacing: 0.09em; color: #7dd3fc; text-transform: uppercase;
  }
  .dot { width: 12px; height: 12px; border-radius: 50%; background: #2dd4bf; box-shadow: 0 0 14px #2dd4bf; }
  .badge {
    padding: 12px 24px; border-radius: 999px;
    background: rgba(15, 23, 42, 0.85); border: 1.5px solid rgba(45, 212, 191, 0.45);
    font-size: 20px; font-weight: 800; letter-spacing: 0.07em; color: #5eead4; text-transform: uppercase;
  }
  .center { position: relative; z-index: 2; display: ${withPlayBox ? 'grid' : 'block'}; grid-template-columns: 1.25fr 0.75fr; gap: 48px; align-items: center; }
  h1 { font-size: ${withPlayBox ? '80px' : '88px'}; font-weight: 850; line-height: 1.04; letter-spacing: -0.034em; color: #ffffff; }
  .accent { display: block; background: linear-gradient(92deg, #38bdf8 0%, #2dd4bf 52%, #a78bfa 100%); -webkit-background-clip: text; background-clip: text; color: transparent; }
  .sub { margin-top: 22px; font-size: 27px; line-height: 1.4; color: #cbd5e1; max-width: 1700px; }
  .sub strong { color: #ffffff; }
  .play-box {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 20px;
    padding: 44px 36px; border-radius: 26px;
    background: rgba(10, 22, 42, 0.88); border: 2px solid rgba(56, 189, 248, 0.45);
    box-shadow: 0 28px 70px rgba(0, 0, 0, 0.55), 0 0 46px rgba(0, 183, 195, 0.24);
  }
  .play-circle {
    width: 118px; height: 118px; border-radius: 50%;
    background: linear-gradient(135deg, #0078d4 0%, #00b7c3 100%);
    display: grid; place-items: center; box-shadow: 0 0 40px rgba(56, 189, 248, 0.55);
  }
  .play-label { font-size: 28px; font-weight: 800; color: #ffffff; text-align: center; }
  .play-meta { font-size: 20px; color: #7dd3fc; font-weight: 600; text-align: center; }
  .metrics { position: relative; z-index: 2; display: grid; grid-template-columns: repeat(4, 1fr); gap: 22px; }
  .mcard { padding: 26px 28px; border-radius: 18px; background: rgba(10, 22, 42, 0.90); border: 1px solid rgba(148, 163, 184, 0.24); border-top: 5px solid #38bdf8; }
  .mcard.c2 { border-top-color: #2dd4bf; }
  .mcard.c3 { border-top-color: #fbbf24; }
  .mcard.c4 { border-top-color: #a78bfa; }
  .mval { font-size: 52px; font-weight: 850; color: #38bdf8; letter-spacing: -0.03em; line-height: 1.05; }
  .c2 .mval { color: #2dd4bf; }
  .c3 .mval { color: #fbbf24; }
  .c4 .mval { color: #c4b5fd; }
  .mlbl { font-size: 21px; font-weight: 750; color: #f8fafc; margin-top: 8px; }
  .foot { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: center; padding-top: 10px; border-top: 1px solid rgba(148, 163, 184, 0.22); font-size: 22px; color: #94a3b8; font-weight: 600; }
  .foot code { font-family: "Cascadia Code", Consolas, monospace; color: #38bdf8; font-weight: 700; }
</style>
</head>
<body>
  <div class="canvas">
    <div class="ribbon"></div>
    <div class="grid"></div>
    <div class="top">
      <div class="pill"><span class="dot"></span><span>AZURE APIM + MICROSOFT FOUNDRY &middot; MULTI-MODEL GATEWAY</span></div>
      <div class="badge">OVERVIEW TRAILER &middot; ${durationLabel} &middot; 1080P HD</div>
    </div>
    <div class="center">
      <div>
        <h1>
          Heterogeneous Multi-Model
          <span class="accent">Routing on Azure</span>
        </h1>
        <p class="sub">
          <strong>No Single Model Fits All</strong> &middot; <strong>GPT-6.2 &amp; GPT-5.6 PTU Spillover</strong> &middot;
          <strong>Keyless Bicep</strong> &middot; <strong>Local SSE Lab</strong>
        </p>
      </div>
      ${withPlayBox ? `<div class="play-box">
        <div class="play-circle">
          <svg width="52" height="52" viewBox="0 0 24 24" fill="none"><path d="M8 5.14v14l11-7-11-7Z" fill="#ffffff" /></svg>
        </div>
        <div class="play-label">Watch ${durationLabel} Intro Trailer</div>
        <div class="play-meta">Live Simulator + Failover Proof &middot; Sound &amp; Captions</div>
      </div>` : ''}
    </div>
    <div class="metrics">
      <div class="mcard"><div class="mval">8 Models</div><div class="mlbl">GPT-4.1 through GPT-6.2</div></div>
      <div class="mcard c2"><div class="mval">3 Regions</div><div class="mlbl">6 Serving + 1 Discovery</div></div>
      <div class="mcard c3"><div class="mval">Dual 429</div><div class="mlbl">PTU Spillover &amp; Priority Pool</div></div>
      <div class="mcard c4"><div class="mval">48 Tests</div><div class="mlbl">Zero-Spend Local Lab</div></div>
    </div>
    <div class="foot">
      <div>MIT Code &amp; CC BY 4.0 Reference &middot; Zero Telemetry &middot; Keyless Managed Identity</div>
      <code>jluocsa.github.io/heterogeneous-model-routing</code>
    </div>
  </div>
</body>
</html>`
}

async function prepareStagePage(cdp, timeline, assets, dsf) {
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: dsf, mobile: false })
  await cdp.send('Page.navigate', { url: pathToFileURL(STAGE_HTML).href })
  await new Promise((r) => setTimeout(r, 400))
  await cdp.send('Runtime.evaluate', { expression: `window.initStage(${JSON.stringify(timeline)}, ${JSON.stringify(assets)});` })
  await cdp.send('Runtime.evaluate', {
    awaitPromise: true,
    expression: `Promise.all(Array.from(document.images).map(img => img.complete ? Promise.resolve() : new Promise(res => { img.onload = res; img.onerror = res; })))`,
  })
  await cdp.send('Runtime.evaluate', { expression: 'window.renderAt(0);' })
}

async function captureKeyframesAndPosters(browserBin, timeline, assets) {
  console.log(`🖼️  Rendering storyboard keyframes + poster + README video card...`)
  const profileDir = path.join(BUILD_DIR, 'profile-keyframes')
  const cdp = await connectCdp(browserBin, 9522, profileDir)
  try {
    await prepareStagePage(cdp, timeline, assets, 1)
    const keyframesDir = path.join(BUILD_DIR, 'keyframes')
    fs.rmSync(keyframesDir, { recursive: true, force: true })
    fs.mkdirSync(keyframesDir, { recursive: true })

    const samples = [
      { name: 'scene-01-trap.png', t: timeline.scenes[0].start + (timeline.scenes[0].end - timeline.scenes[0].start) * 0.88 },
      { name: 'scene-02-arch.png', t: timeline.scenes[1].start + (timeline.scenes[1].end - timeline.scenes[1].start) * 0.85 },
      { name: 'scene-03-sim.png', t: timeline.scenes[2].start + (timeline.scenes[2].end - timeline.scenes[2].start) * 0.18 },
      { name: 'scene-04-lab.png', t: timeline.scenes[3].start + (timeline.scenes[3].end - timeline.scenes[3].start) * 0.86 },
      { name: 'scene-05-cta.png', t: timeline.scenes[4].start + (timeline.scenes[4].end - timeline.scenes[4].start) * 0.84 },
    ]
    for (const s of samples) {
      const sampleT = Number(s.t.toFixed(2))
      await cdp.send('Runtime.evaluate', { expression: `window.renderAt(${sampleT});` })
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(keyframesDir, s.name), Buffer.from(shot.data, 'base64'))
      console.log(`   ✓ ${s.name} @ t=${sampleT}s`)
    }

    const totalSec = Math.round(Number(timeline.totalDuration || 75))
    const durLabel = `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, '0')}`
    for (const [withPlay, outFile] of [[false, OUT_POSTER], [true, OUT_README_CARD]]) {
      await cdp.send('Page.navigate', { url: 'about:blank' })
      await cdp.send('Page.setDocumentContent', {
        frameId: (await cdp.send('Page.getFrameTree')).frameTree.frame.id,
        html: buildPosterHtml(durLabel, withPlay),
      })
      await new Promise((r) => setTimeout(r, 250))
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(outFile, Buffer.from(shot.data, 'base64'))
      console.log(`✅ Saved: ${path.relative(ROOT, outFile)} (${durLabel})`)
    }
  } finally {
    await cdp.close()
  }
}

async function renderSegment(workerIdx, startFrame, endFrame, browserBin, ffmpegBin, timeline, assets, onProgress) {
  await new Promise((r) => setTimeout(r, workerIdx * 300))
  const segPath = path.join(BUILD_DIR, `segment_${workerIdx}.mp4`)
  const profileDir = path.join(BUILD_DIR, `profile-w${workerIdx}`)
  const port = 9530 + workerIdx

  const ff = spawn(
    ffmpegBin,
    [
      '-y', '-loglevel', 'error', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-r', String(FPS), '-i', '-',
      '-vf', 'scale=1920:1080:flags=lanczos:in_range=full:out_range=tv,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-profile:v', 'high', '-level:v', '4.2',
      '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-r', String(FPS), segPath,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true }
  )
  let ffErr = ''
  ff.stderr.on('data', (d) => (ffErr += d.toString()))

  const cdp = await connectCdp(browserBin, port, profileDir)
  try {
    await prepareStagePage(cdp, timeline, assets, DSF)
    for (let f = startFrame; f < endFrame; f++) {
      const t = f / FPS
      await cdp.send('Runtime.evaluate', { expression: `window.renderAt(${t.toFixed(5)});` })
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 96, optimizeForSpeed: true })
      const buf = Buffer.from(shot.data, 'base64')
      if (!ff.stdin.write(buf)) await new Promise((resolve) => ff.stdin.once('drain', resolve))
      onProgress()
    }
  } finally {
    await cdp.close()
    ff.stdin.end()
  }

  const exitCode = await new Promise((resolve) => ff.on('close', resolve))
  if (exitCode !== 0) throw new Error(`FFmpeg segment ${workerIdx} failed (${exitCode}): ${ffErr}`)
  return segPath
}

async function main() {
  fs.mkdirSync(BUILD_DIR, { recursive: true })
  fs.mkdirSync(PUBLIC_VIDEO_DIR, { recursive: true })
  const ffmpegBin = findFfmpeg()
  const browserBin = findBrowser()
  const pyResolved = resolvePython3Command()
  console.log(`🎬 Intro Trailer Studio | Browser: ${path.basename(browserBin)} | FFmpeg: ${path.basename(ffmpegBin)}`)

  const assets = await captureLiveSimulatorShots(browserBin)
  if (!skipAudio) {
    execFileSync(pyResolved.cmd, [...pyResolved.prefixArgs, AUDIO_SCRIPT], {
      cwd: ROOT,
      stdio: 'inherit',
      windowsHide: true,
      env: { ...process.env, FFMPEG_PATH: ffmpegBin, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    })
  }

  const timelinePath = path.join(BUILD_DIR, 'timeline.json')
  if (!fs.existsSync(timelinePath)) throw new Error(`Missing ${timelinePath}.`)
  const timeline = JSON.parse(fs.readFileSync(timelinePath, 'utf8'))

  await captureKeyframesAndPosters(browserBin, timeline, assets)
  if (keyframesOnly) return

  const totalFrames = Math.round(timeline.totalDuration * FPS)
  const exactDurStr = Number(timeline.totalDuration).toFixed(2)
  console.log(`🚀 Rendering ${totalFrames} frames (${exactDurStr}s @ ${FPS}fps) across ${WORKERS} parallel workers...`)

  const chunkSize = Math.ceil(totalFrames / WORKERS)
  let completedFrames = 0
  const startWall = performance.now()
  let lastLog = 0
  const onProgress = () => {
    completedFrames++
    const now = performance.now()
    if (now - lastLog > 3000 || completedFrames === totalFrames) {
      lastLog = now
      const pct = ((completedFrames / totalFrames) * 100).toFixed(1)
      const elapsed = ((now - startWall) / 1000).toFixed(1)
      const rate = (completedFrames / Math.max(0.1, (now - startWall) / 1000)).toFixed(1)
      console.log(`   ⏳ ${completedFrames}/${totalFrames} frames (${pct}%) | ${rate} fps | ${elapsed}s elapsed`)
    }
  }

  const promises = []
  for (let w = 0; w < WORKERS; w++) {
    const sFrame = w * chunkSize
    const eFrame = Math.min(totalFrames, (w + 1) * chunkSize)
    if (sFrame >= eFrame) continue
    promises.push(renderSegment(w, sFrame, eFrame, browserBin, ffmpegBin, timeline, assets, onProgress))
  }

  const segmentFiles = await Promise.all(promises)
  const concatListPath = path.join(BUILD_DIR, 'concat.txt')
  fs.writeFileSync(concatListPath, segmentFiles.map((p) => `file '${p.replace(/\\/g, '/')}'`).join('\n'), 'utf8')

  const masterAudio = path.join(BUILD_DIR, 'master_audio.wav')
  console.log('🔊 Encoding clean single-pass iPhone-smooth 1080p H.264 isom + 48 kHz AAC...')
  execFileSync(
    ffmpegBin,
    [
      '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', concatListPath,
      '-i', masterAudio,
      '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-profile:v', 'high', '-level:v', '4.0',
      '-pix_fmt', 'yuv420p', '-r', String(FPS),
      '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2',
      '-movflags', '+faststart',
      '-t', exactDurStr, OUT_MP4,
    ],
    { stdio: 'inherit', windowsHide: true }
  )

  const sizeMb = (fs.statSync(OUT_MP4).size / (1024 * 1024)).toFixed(2)
  const totalSec = ((performance.now() - startWall) / 1000).toFixed(1)
  console.log(`✨ Intro trailer complete in ${totalSec}s: ${OUT_MP4} (${sizeMb} MB)`)
}

main().catch((err) => {
  console.error('❌ Trailer build failed:', err)
  process.exit(1)
})
