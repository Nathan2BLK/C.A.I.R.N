<script setup lang="ts">
// A small cairn: `count` split stones, widest at the bottom. state: past (stones of a walked
// section), current (stones plus a lichen capstone: you are here), ahead (dashed: not yet walked),
// plan (stones, no cap). `settle` lets the stones land one after another when the slide opens.
import { computed } from 'vue'
import { cairnStones } from '../utils/shapes'

const props = withDefaults(defineProps<{ count?: number, width?: number, state?: 'past' | 'current' | 'ahead' | 'plan', seed?: number, settle?: boolean, delay?: number }>(),
  { count: 3, width: 48, state: 'plan', seed: 1, settle: false, delay: 0 })
const n = computed(() => Math.max(1, Math.min(6, Math.round(props.count))))
// The box is as tall as the cairn: measure a pile on a far ground, then stand it on the box floor.
const height = computed(() => {
  const probe = cairnStones(props.width / 2, 1000, props.width * 0.92, n.value, props.seed)
  return Math.ceil(1000 - Math.min(...probe.map((stone) => stone.y)) + 2)
})
const stones = computed(() => cairnStones(props.width / 2, height.value - 1, props.width * 0.92, n.value, props.seed))
</script>

<template>
  <svg class="cairn-pile" :class="[`is-${state}`, { 'is-settling': settle }]" :width="width" :height="height" :viewBox="`0 0 ${width} ${height}`" aria-hidden="true">
    <path
      v-for="(stone, index) in stones"
      :key="index"
      :d="stone.d"
      :class="{ cap: index === stones.length - 1 }"
      :style="settle ? { animationDelay: `calc(${delay}ms + var(--cairn-dur-stagger) * ${index * 2})` } : undefined"
    />
  </svg>
</template>
