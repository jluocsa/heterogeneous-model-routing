<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'

const VIDEO_MP4 = '/video/heterogeneous-model-routing-intro.mp4?v=2'
const VIDEO_POSTER = '/video/heterogeneous-model-routing-intro-poster.png?v=2'
const VIDEO_VTT = '/video/heterogeneous-model-routing-intro.vtt?v=2'

const videoRef = ref<HTMLVideoElement | null>(null)
const sectionRef = ref<HTMLElement | null>(null)
const isMounted = ref(false)
const isMobileTouch = ref(false)
const isPlaying = ref(false)
const hasStarted = ref(false)
const mutedFallback = ref(false)
const loadError = ref(false)
const stallDiagnostics = ref('')
const trackedEvents = new Set<string>()
let stallTimer: ReturnType<typeof setTimeout> | null = null
let recoveredCurrentFilm = false
let isRecovering = false

function clearStallTimer() {
  if (stallTimer !== null) {
    clearTimeout(stallTimer)
    stallTimer = null
  }
}

function captureDiag(el: HTMLVideoElement | null) {
  if (!el) return ''
  const srcName = (el.currentSrc || el.getAttribute('src') || '').split('/').pop() || 'none'
  const errCode = el.error ? String(el.error.code) : '0'
  const dur = Number.isFinite(el.duration) ? el.duration.toFixed(1) : 'NaN'
  return `${srcName} · rs=${el.readyState} ns=${el.networkState} dur=${dur} err=${errCode}`
}

function scheduleStallCheck() {
  clearStallTimer()
  stallTimer = setTimeout(() => {
    const el = videoRef.value
    if (!el || el.paused) return
    if (el.readyState >= 2 && Number.isFinite(el.duration) && el.duration > 0) return

    if (!recoveredCurrentFilm) {
      recoveredCurrentFilm = true
      isRecovering = true
      el.src = withBase(VIDEO_MP4)
      el.load()
      el.play().catch(() => {})
      isRecovering = false
      clearStallTimer()
      stallTimer = setTimeout(() => {
        const cur = videoRef.value
        if (!cur) return
        if (cur.readyState < 2 || !Number.isFinite(cur.duration) || cur.duration <= 0) {
          stallDiagnostics.value = captureDiag(cur)
          loadError.value = true
        }
      }, 3500)
      return
    }

    stallDiagnostics.value = captureDiag(el)
    loadError.value = true
  }, 4000)
}

type GoatCounterWindow = Window & {
  goatcounter?: {
    count?: (vars?: { path?: string; title?: string; event?: boolean }) => void
  }
}

function trackVideoEvent(eventPath: string, title: string) {
  if (typeof window === 'undefined') return
  const storageKey = `hmr_gc_${eventPath}`
  if (trackedEvents.has(storageKey)) return
  try {
    if (window.sessionStorage.getItem(storageKey)) {
      trackedEvents.add(storageKey)
      return
    }
  } catch {}

  const gc = (window as GoatCounterWindow).goatcounter
  if (typeof gc?.count !== 'function') return

  gc.count({ path: eventPath, title, event: true })
  trackedEvents.add(storageKey)
  try {
    window.sessionStorage.setItem(storageKey, '1')
  } catch {}
}

function ensureAudible(el: HTMLVideoElement) {
  el.muted = false
  if (el.volume === 0) el.volume = 1
}

function startPlayback(el: HTMLVideoElement) {
  loadError.value = false
  mutedFallback.value = false
  hasStarted.value = true
  ensureAudible(el)
  const p = el.play()
  if (p && typeof p.catch === 'function') {
    p.catch(() => {
      el.muted = true
      mutedFallback.value = true
      el.play().catch(() => {})
    })
  }
}

function onVideoPlay() {
  isPlaying.value = true
  hasStarted.value = true
  loadError.value = false
  stallDiagnostics.value = ''
  scheduleStallCheck()
}

function onVideoPlaying() {
  clearStallTimer()
  isPlaying.value = true
  hasStarted.value = true
  loadError.value = false
  stallDiagnostics.value = ''
}

function onVideoPause() {
  if (!isRecovering) {
    clearStallTimer()
  }
  isPlaying.value = false
}

function onVideoError() {
  if (isRecovering || !videoRef.value?.getAttribute('src')) return
  clearStallTimer()
  stallDiagnostics.value = captureDiag(videoRef.value)
  loadError.value = true
  isPlaying.value = false
}

function onTimeUpdate() {
  const el = videoRef.value
  if (!el) return
  if (el.currentTime > 0.05) {
    clearStallTimer()
    hasStarted.value = true
  }
  if (el.currentTime >= 3) {
    trackVideoEvent('hmr-video-play-trailer', 'Model Routing 1:41 Trailer Played (>=3s)')
  }
  if (el.duration > 0 && el.currentTime / el.duration >= 0.8) {
    trackVideoEvent('hmr-video-complete-trailer', 'Model Routing 1:41 Trailer Completed (>=80%)')
  }
}

function onVideoEnded() {
  isPlaying.value = false
  trackVideoEvent('hmr-video-complete-trailer', 'Model Routing 1:41 Trailer Completed (>=80%)')
}

function onDownloadClick() {
  trackVideoEvent('hmr-video-download-trailer-mp4', 'Model Routing 1:41 Trailer MP4 Downloaded')
}

function onVolumeChange() {
  if (videoRef.value && !videoRef.value.muted) mutedFallback.value = false
}

function playWithSound() {
  const el = videoRef.value
  if (!el) return
  startPlayback(el)
}

function isMobileTouchViewport() {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(hover: none), (pointer: coarse), (max-width: 768px)').matches
  )
}

onMounted(() => {
  if (typeof window === 'undefined') return
  isMobileTouch.value = isMobileTouchViewport()
  isMounted.value = true
  const hash = window.location.hash
  if (hash === '#trailer' || hash === '#overview-video') {
    setTimeout(() => {
      sectionRef.value?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 120)
  }
})

onBeforeUnmount(() => {
  clearStallTimer()
  const el = videoRef.value
  if (el) {
    el.pause()
    el.removeAttribute('src')
    el.load()
  }
})
</script>

<template>
  <section id="overview-video" ref="sectionRef" class="ivs-section no-print">
    <div id="trailer" aria-hidden="true"></div>
    <div class="ms-container">
      <div class="ivs-card">
        <div class="ivs-header">
          <div>
            <span class="ivs-kicker">
              <span class="ivs-rec-dot" aria-hidden="true"></span>
              <span>INTRO TRAILER &middot; 1:41 &middot; 1080P HD &middot; VOICEOVER &amp; CAPTIONS</span>
            </span>
            <h2 class="ivs-title">Why No Single Model Fits All — Built &amp; Proven Locally</h2>
            <p class="ivs-sub">
              Watch how one declarative <code>routes.json</code> generates keyless APIM XML + OpenAPI 3.0.3,
              strips unsupported GPT-5.6 PTU cache breakpoints while restoring them on 429 Standard spillover,
              and verifies all 8 models offline before touching Azure.
            </p>
          </div>

          <div class="ivs-actions">
            <a
              class="ms-btn ms-btn-primary ivs-dl-btn"
              :href="withBase(VIDEO_MP4)"
              download="heterogeneous-model-routing-intro.mp4"
              @click="onDownloadClick"
            >
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M8.75 1.75a.75.75 0 0 0-1.5 0v6.69L4.97 6.16a.75.75 0 0 0-1.06 1.06l3.56 3.56a.75.75 0 0 0 1.06 0l3.56-3.56a.75.75 0 1 0-1.06-1.06L8.75 8.44V1.75ZM2.5 11.75a.75.75 0 0 0-1.5 0v1.5A1.75 1.75 0 0 0 2.75 15h10.5A1.75 1.75 0 0 0 15 13.25v-1.5a.75.75 0 0 0-1.5 0v1.5a.25.25 0 0 1-.25.25H2.75a.25.25 0 0 1-.25-.25v-1.5Z"
                />
              </svg>
              <span>Download Intro Trailer (MP4)</span>
            </a>
          </div>
        </div>

        <div class="ivs-player-wrap" :class="{ 'is-playing': isPlaying }">
          <video
            v-if="isMounted"
            ref="videoRef"
            class="ivs-video"
            :src="withBase(VIDEO_MP4)"
            controls
            playsinline
            preload="auto"
            :poster="withBase(VIDEO_POSTER)"
            @timeupdate="onTimeUpdate"
            @volumechange="onVolumeChange"
            @play="onVideoPlay"
            @playing="onVideoPlaying"
            @pause="onVideoPause"
            @ended="onVideoEnded"
            @error="onVideoError"
          >
            <track
              v-if="!isMobileTouch"
              kind="captions"
              label="English (Synchronized Captions)"
              srclang="en"
              :src="withBase(VIDEO_VTT)"
            />
            Your browser does not support HTML5 video.
          </video>
          <img
            v-else
            class="ivs-video"
            :src="withBase(VIDEO_POSTER)"
            alt="Why No Single Model Fits All — Built & Proven Locally"
          />

          <button
            v-if="isMounted && !isPlaying && !hasStarted && !loadError"
            type="button"
            class="ivs-play-overlay"
            aria-label="Play Intro Trailer with sound"
            @click="playWithSound"
          >
            <span class="ivs-play-pill">
              <span class="ivs-play-circle" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22">
                  <path fill="currentColor" d="M8 5.14v14l11-7-11-7Z" />
                </svg>
              </span>
              <span class="ivs-play-copy">
                <strong>Play Intro Trailer</strong>
                <span>1080p HD &middot; Live Simulator + Failover Proof &middot; Sound On</span>
              </span>
            </span>
          </button>
        </div>

        <p v-if="mutedFallback" class="ivs-mobile-hint">
          Your mobile browser started playback muted — tap the speaker icon on the player for narration.
        </p>
        <p v-if="loadError" class="ivs-mobile-hint">
          Inline video playback stalled or was blocked by this browser.
          <a
            :href="withBase(VIDEO_MP4)"
            target="_blank"
            rel="noopener"
          >
            Open MP4 directly in your device player &nearr;
          </a>
          <span v-if="stallDiagnostics"> ({{ stallDiagnostics }})</span>
        </p>
      </div>
    </div>
  </section>
</template>
