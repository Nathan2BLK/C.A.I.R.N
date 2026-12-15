<script setup lang="ts">
// A cairn on the trail: a painted blaze says "new part", and the trail below shows every section
// as a cairn (its stones are the slides of that section), walked so far in lichen. The part number
// is computed, never typed. frontmatter: chapter (the short name used on the trail).
import { computed } from 'vue'
import { useNav, useSlideContext } from '@slidev/client'
import CairnPile from '../components/CairnPile.vue'
import Contours from '../components/Contours.vue'
import { sectionStops } from '../utils/shapes'

const { slides } = useNav()
const { $page } = useSlideContext()
const stops = computed(() => sectionStops(slides.value))
const index = computed(() => stops.value.findIndex((stop) => stop.no === $page.value))
const part = computed(() => `Part ${index.value + 1} of ${stops.value.length}`)
const at = (i: number) => (stops.value.length > 1 ? 4 + (i / (stops.value.length - 1)) * 92 : 4)
const state = (i: number) => (i === index.value ? 'current' : i < index.value ? 'past' : 'ahead')
</script>

<template>
  <main class="slidev-layout cairn-section-layout">
    <Contours :cx="900" :cy="600" :rings="15" :start="40" :step="26" :sx="1.5" :sy="0.9" :seed="index + 2" />
    <div class="body">
      <div class="cairn-blaze" aria-hidden="true"><i /></div>
      <div v-if="stops.length > 1" class="part">{{ part }}</div>
      <slot />
    </div>
    <div v-if="stops.length > 1" class="cairn-route" aria-hidden="true">
      <div class="line" />
      <div class="walked" :style="{ width: `${at(Math.max(0, index))}%` }" />
      <div v-for="(stop, i) in stops" :key="stop.no" class="stop" :class="`is-${state(i)}`" :style="{ left: `${at(i)}%` }">
        <CairnPile :count="Math.max(2, Math.min(6, stop.ideas))" :width="i === index ? 46 : 34" :seed="stop.no" :state="state(i)" :settle="i === index" :delay="300" />
        <span class="name">{{ stop.chapter }}</span>
      </div>
    </div>
  </main>
</template>
