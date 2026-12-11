<script setup lang="ts">
// A cairn on the trail: the stop number counts sections, never a private code.
import { computed } from 'vue'
import { useNav, useSlideContext } from '@slidev/client'
import CairnMark from '../components/CairnMark.vue'
import Trail from '../components/Trail.vue'

const { slides } = useNav()
const { $page } = useSlideContext()
const sections = computed(() => slides.value.filter((route) => route.meta?.slide?.frontmatter?.layout === 'section'))
const index = computed(() => sections.value.findIndex((route) => route.no === $page.value) + 1)
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-section cairn-frame">
      <div>
        <CairnMark :size="44" />
        <div class="chapter">{{ String(index).padStart(2, '0') }} / {{ String(sections.length).padStart(2, '0') }}</div>
        <slot />
      </div>
    </div>
    <Trail />
  </main>
</template>
