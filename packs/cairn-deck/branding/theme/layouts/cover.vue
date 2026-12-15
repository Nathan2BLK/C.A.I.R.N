<script setup lang="ts">
// The cover: a contour landscape with a cairn of lit stones set on the summit, stone by stone.
// Slot: title (h1) and one subtitle line. frontmatter: byline (who, when, for whom; separate the
// parts with commas: each part gets its own place), label? (what this is, next to the wordmark).
import { computed } from 'vue'
import { useSlideContext } from '@slidev/client'
import CairnMark from '../components/CairnMark.vue'
import CairnPile from '../components/CairnPile.vue'
import Contours from '../components/Contours.vue'
import Wordmark from '../components/Wordmark.vue'
import { smoothLine, strata, type Point } from '../utils/shapes'

const { $frontmatter } = useSlideContext()
const ridgePoints: Point[] = [[-10, 522], [200, 516], [420, 496], [590, 458], [700, 418], [786, 396], [868, 404], [970, 430]]
const ridge = smoothLine(ridgePoints)
const ground = `${ridge} L970 560 L-10 560 Z`
const lines = strata(960, 390, 560, 6)
const byline = computed(() => String($frontmatter.byline || '').split(/\s*,\s*/).filter(Boolean))
</script>

<template>
  <main class="slidev-layout cairn-cover-layout">
    <Contours :cx="790" :cy="250" :rings="16" :start="24" :step="27" :sx="1.9" :sy="0.62" :seed="4" />
    <svg class="land" viewBox="0 0 960 540" preserveAspectRatio="none" aria-hidden="true">
      <defs><clipPath id="cairn-cover-ground"><path :d="ground" /></clipPath></defs>
      <path class="ground" :d="ground" />
      <path class="strata" :d="lines" clip-path="url(#cairn-cover-ground)" />
      <path class="ridge" :d="ridge" pathLength="1" />
    </svg>
    <CairnPile class="summit" :count="5" :width="190" seed="cover" state="current" settle :delay="300" />
    <div class="brand">
      <CairnMark :size="30" />
      <Wordmark :height="26" />
      <span v-if="$frontmatter.label" class="what">{{ $frontmatter.label }}</span>
    </div>
    <div class="copy"><slot /></div>
    <p v-if="byline.length" class="byline"><span v-for="part in byline" :key="part">{{ part }}</span></p>
  </main>
</template>
