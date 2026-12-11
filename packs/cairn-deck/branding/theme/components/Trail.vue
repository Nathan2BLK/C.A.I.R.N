<script setup lang="ts">
// Progress trail: where the audience is in the talk. Each `section` slide is a cairn (stop) on the
// path; the walked part is solid. Replaces slide numbers and private chapter codes.
import { computed } from 'vue'
import { useNav, useSlideContext } from '@slidev/client'

const { slides, total } = useNav()
const { $page, $frontmatter } = useSlideContext()

const stops = computed(() => slides.value
  .filter((route) => route.meta?.slide?.frontmatter?.layout === 'section')
  .map((route) => ({ no: route.no, title: route.meta?.slide?.frontmatter?.chapter || route.meta?.slide?.title || '' })))
const position = (no: number) => (total.value > 1 ? ((no - 1) / (total.value - 1)) * 100 : 0)
const here = computed(() => position($page.value))
const chapter = computed(() => {
  const passed = stops.value.filter((stop) => stop.no <= $page.value)
  return passed.length ? passed[passed.length - 1].title : ''
})
</script>

<template>
  <div v-if="$frontmatter.trail !== false && total > 1" class="cairn-trail" aria-hidden="true">
    <span class="chapter">{{ chapter }}</span>
    <div class="path">
      <div class="walked" :style="{ width: `${here}%` }" />
      <span
        v-for="stop in stops"
        :key="stop.no"
        class="stop"
        :class="{ 'is-passed': stop.no <= $page }"
        :style="{ left: `${position(stop.no)}%` }"
      />
      <span class="here" :style="{ left: `${here}%` }" />
    </div>
  </div>
</template>
