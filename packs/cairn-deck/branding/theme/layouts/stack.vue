<script setup lang="ts">
// Builds a cairn bottom-up, one stone per click: foundations first, the payoff on top. Each stone
// is a worn slab with rounded edges, set a little off the one below, and settles when it lands; the
// newest stone is lichen. frontmatter: stones: [{ title, detail? }] from the bottom (3-5).
// Slot: headline and one short line.
import { computed } from 'vue'
import { useSlideContext } from '@slidev/client'
import Trail from '../components/Trail.vue'
import { seeded, stoneClip } from '../utils/shapes'

const { $frontmatter, $clicks, $renderContext } = useSlideContext()
const stones = computed(() => ($frontmatter.stones || []) as { title: string, detail?: string }[])
const live = computed(() => $renderContext.value === 'slide' || $renderContext.value === 'presenter')
const newest = computed(() => (live.value ? Math.min($clicks.value, stones.value.length) : stones.value.length))
const shape = (index: number) => {
  const n = Math.max(1, stones.value.length - 1)
  const r = seeded(index * 7 + 3)
  const width = 100 - (index / n) * 38 + (r() - 0.5) * 4
  const offset = (r() - 0.5) * 1.6
  return { width: `${width}%`, clipPath: stoneClip(index + 2), transform: `translateX(${offset}rem)` }
}
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-stack cairn-frame">
      <div class="intro"><slot /></div>
      <div>
        <div class="stones">
          <div
            v-for="(stone, index) in stones"
            :key="index"
            v-click="index + 1"
            class="row"
            :class="{ 'is-current': newest === index + 1 }"
          >
            <div class="stone" :style="shape(index)">{{ stone.title }}</div>
            <div class="detail">{{ stone.detail }}</div>
          </div>
        </div>
        <div class="ground-row"><div class="ground" /></div>
      </div>
    </div>
    <Trail />
  </main>
</template>
