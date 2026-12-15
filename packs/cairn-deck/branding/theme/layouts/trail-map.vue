<script setup lang="ts">
// The agenda as a trail: every section of the deck is a cairn on a rising ground line, its stones
// the slides of that section, labelled with its chapter and title. Computed from the section
// slides, so it never drifts from the deck. Slot: headline (and one short line).
// frontmatter: minutes? (one number per section, shown above each cairn).
import { computed } from 'vue'
import { useNav, useSlideContext } from '@slidev/client'
import CairnPile from '../components/CairnPile.vue'
import Trail from '../components/Trail.vue'
import { sectionStops, smoothLine, strata, type Point } from '../utils/shapes'

const { slides } = useNav()
const { $frontmatter, $page } = useSlideContext()
const stops = computed(() => sectionStops(slides.value))
const W = 816
const H = 240
const BAND = 30
const xs = computed(() => stops.value.map((_, i) => (stops.value.length > 1 ? 90 + (i / (stops.value.length - 1)) * (W - 180) : W / 2)))
const ys = computed(() => stops.value.map((_, i) => 150 - (stops.value.length > 1 ? i / (stops.value.length - 1) : 0) * 56))
const ridgePoints = computed<Point[]>(() => [[-10, ys.value[0] + 14], ...xs.value.map((x, i) => [x, ys.value[i]] as Point), [W + 10, ys.value[ys.value.length - 1] - 12]])
const ridge = computed(() => smoothLine(ridgePoints.value))
// The ground is a band under the trail, like the strip of a survey map: strata, not a filled hill.
const area = computed(() => {
  const below = [...ridgePoints.value].reverse().map(([x, y]) => [x, y + BAND] as Point)
  return `${ridge.value} L${below[0][0]} ${below[0][1]} ${smoothLine(below).replace(/^M[^C]*/, '')} Z`
})
const lines = strata(W, 40, H, 5)
const next = computed(() => stops.value.findIndex((stop) => stop.no > $page.value))
const minutes = (i: number) => (Array.isArray($frontmatter.minutes) ? $frontmatter.minutes[i] : undefined)
</script>

<template>
  <main class="slidev-layout cairn-map-layout">
    <div class="cairn-header"><span>{{ $frontmatter.kicker || 'The trail today' }}</span></div>
    <slot />
    <div class="map">
      <svg class="ground" :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" aria-hidden="true">
        <defs><clipPath id="cairn-map-ground"><path :d="area" /></clipPath></defs>
        <path class="area" :d="area" />
        <path class="strata" :d="lines" clip-path="url(#cairn-map-ground)" />
        <path class="ridge" :d="ridge" pathLength="1" />
      </svg>
      <div v-for="(stop, i) in stops" :key="stop.no" class="stop" :style="{ left: `${(xs[i] / W) * 100}%`, top: `${(ys[i] / H) * 100}%` }">
        <span v-if="minutes(i)" class="when">{{ minutes(i) }} min</span>
        <CairnPile :count="Math.max(2, Math.min(6, stop.ideas))" :width="76" :seed="stop.no" :state="i === next ? 'current' : stop.no < $page ? 'past' : 'plan'" settle :delay="300 + i * 180" />
        <div class="label"><b>{{ stop.chapter }}</b><span v-if="stop.title !== stop.chapter">{{ stop.title }}</span></div>
      </div>
    </div>
    <Trail />
  </main>
</template>
