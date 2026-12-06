<script setup lang="ts">
const props = defineProps<{
  stepLabel?: string
  readTime?: string
  verifiedAt?: string
  problem: string
  takeaway: string
  practicalUse: string
}>()
</script>

<template>
  <aside class="pb-brief" aria-label="Page summary">
    <div class="pb-brief-top">
      <div class="pb-brief-kicker">
        <span class="pb-brief-dot"></span>
        <span>{{ props.stepLabel || 'ARCHITECTURE REFERENCE' }}</span>
      </div>
      <div class="pb-brief-badges">
        <span v-if="props.readTime" class="pb-chip">{{ props.readTime }}</span>
        <span class="pb-chip pb-chip-verified">
          <span class="ms-live-dot" aria-hidden="true"></span>
          <span>Verified {{ props.verifiedAt || '2026-12-06' }}</span>
        </span>
      </div>
    </div>
    <div class="pb-brief-grid">
      <div class="pb-brief-col">
        <span class="pb-col-label">Why It Matters</span>
        <p>{{ props.problem }}</p>
      </div>
      <div class="pb-brief-col pb-brief-col-accent">
        <span class="pb-col-label">Key Takeaway</span>
        <p>{{ props.takeaway }}</p>
      </div>
      <div class="pb-brief-col">
        <span class="pb-col-label">Practical Application</span>
        <p>{{ props.practicalUse }}</p>
      </div>
    </div>
  </aside>
</template>
