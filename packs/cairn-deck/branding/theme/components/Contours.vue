<script setup lang="ts">
// Contour lines of a survey map around an off-canvas summit: the only texture of the theme. 1 px
// rings, every fifth one stronger. Use behind the cover, sections, quotes and the closing only.
import { computed } from 'vue'
import { contourRings } from '../utils/shapes'

const props = withDefaults(defineProps<{ cx?: number, cy?: number, rings?: number, start?: number, step?: number, sx?: number, sy?: number, seed?: number }>(),
  { cx: 860, cy: -20, rings: 14, start: 30, step: 30, sx: 1.7, sy: 0.75, seed: 3 })
const rings = computed(() => contourRings(props))
</script>

<template>
  <svg class="cairn-contours" viewBox="0 0 960 540" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <path v-for="(ring, index) in rings" :key="index" :d="ring.d" :class="{ 'is-index': ring.index }" />
  </svg>
</template>
