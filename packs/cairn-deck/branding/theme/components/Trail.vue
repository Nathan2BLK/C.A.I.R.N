<script setup lang="ts">
// Progress trail: where the room is in the talk. Each `section` slide is a small cairn on the path,
// its stones the slides of that section; the walked part is solid lichen, the rest dashed ("not
// yet"). Replaces slide numbers and private chapter codes.
import { computed } from 'vue'
import { useNav, useSlideContext } from '@slidev/client'
import CairnPile from './CairnPile.vue'
import { sectionStops } from '../utils/shapes'

const { slides, total } = useNav()
const { $page, $frontmatter } = useSlideContext()

const stops = computed(() => sectionStops(slides.value))
const position = (no: number) => (total.value > 1 ? ((no - 1) / (total.value - 1)) * 100 : 0)
const here = computed(() => position($page.value))
const current = computed(() => {
  const passed = stops.value.filter((stop) => stop.no <= $page.value)
  return passed.length ? passed[passed.length - 1] : null
})
const state = (no: number) => (current.value?.no === no ? 'current' : no < $page.value ? 'past' : 'ahead')
</script>

<template>
  <div v-if="$frontmatter.trail !== false && total > 1" class="cairn-trail" aria-hidden="true">
    <span class="chapter">{{ current ? current.chapter : '' }}</span>
    <div class="path">
      <div class="walked" :style="{ width: `${here}%` }" />
      <CairnPile
        v-for="stop in stops"
        :key="stop.no"
        class="stop"
        :count="Math.max(2, Math.min(4, stop.ideas))"
        :width="17"
        :seed="stop.no"
        :state="state(stop.no)"
        :style="{ left: `${position(stop.no)}%` }"
      />
      <span class="here" :style="{ left: `${here}%` }" />
    </div>
    <span class="count"><b>{{ String($page).padStart(2, '0') }}</b> / {{ total }}</span>
  </div>
</template>
