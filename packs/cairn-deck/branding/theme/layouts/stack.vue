<script setup lang="ts">
// Builds a cairn bottom-up, one stone per click: foundations first, the payoff on top.
// frontmatter: stones: [{ title, detail? }] from the bottom (3-5). Slot: headline and short text.
import { computed } from 'vue'
import { useSlideContext } from '@slidev/client'
import Trail from '../components/Trail.vue'

const { $frontmatter, $clicks } = useSlideContext()
const stones = computed(() => ($frontmatter.stones || []) as { title: string, detail?: string }[])
const width = (index: number) => `${100 - index * (40 / Math.max(1, stones.value.length - 1))}%`
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-stack cairn-frame">
      <div><slot /></div>
      <div>
        <div class="stones">
          <div
            v-for="(stone, index) in stones"
            :key="index"
            v-click="index + 1"
            class="stone"
            :class="{ 'is-current': $clicks === index + 1 }"
            :style="{ width: width(index) }"
          >
            <b>{{ stone.title }}</b>
            <span v-if="stone.detail">{{ stone.detail }}</span>
          </div>
        </div>
        <div class="ground" />
      </div>
    </div>
    <Trail />
  </main>
</template>
