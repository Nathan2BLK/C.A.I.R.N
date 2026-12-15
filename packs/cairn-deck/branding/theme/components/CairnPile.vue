<script setup lang="ts">
// A small cairn of lit stones, drawn like the Cairn Hub's (outline, lit top face, dark underside lip,
// tinted from the data series, a soft ground shadow). state: past (a walked section, faded), current
// (a lichen capstone: you are here), ahead (dashed outlines: not yet walked), plan (stones, no cap).
// `settle` lets the stones land one after another when the slide opens. `tint` false keeps plain stone.
import { computed } from 'vue'
import { groundShadow, litCairn } from '../utils/shapes'

const props = withDefaults(defineProps<{ count?: number, width?: number, state?: 'past' | 'current' | 'ahead' | 'plan', seed?: number | string, settle?: boolean, delay?: number, tint?: boolean, shadow?: boolean }>(),
  { count: 3, width: 48, state: 'plan', seed: 1, settle: false, delay: 0, tint: true, shadow: true })
const n = computed(() => Math.max(1, Math.min(8, Math.round(props.count))))
const geometry = computed(() => {
  const w = props.width * 0.9
  const h = Math.max(4, props.width * (props.width >= 100 ? 0.2 : 0.28))
  const probe = litCairn(`pile-${props.seed}`, n.value, { cx: props.width / 2, base: 1000, w, h })
  const tallest = Math.min(...probe.map((stone) => stone.top))
  const height = Math.ceil(1000 - tallest + 3)
  const base = height - 2
  return { height, base, stones: litCairn(`pile-${props.seed}`, n.value, { cx: props.width / 2, base, w, h }) }
})
const seedNo = computed(() => [...String(props.seed)].reduce((sum, ch) => sum + ch.charCodeAt(0), 0))
const tintOf = (index: number) => (props.tint ? `tint-${(seedNo.value + index) % 4}` : 'tint-0')
</script>

<template>
  <svg class="cairn-pile" :class="[`is-${state}`, { 'is-settling': settle }]" :width="width" :height="geometry.height" :viewBox="`0 0 ${width} ${geometry.height}`" aria-hidden="true">
    <path v-if="shadow && state !== 'ahead'" class="shadow" :d="groundShadow(width / 2, geometry.base, width * 0.8)" />
    <g
      v-for="(stone, index) in geometry.stones"
      :key="index"
      class="stone"
      :class="[tintOf(index), { cap: index === geometry.stones.length - 1 }]"
      :style="settle ? { animationDelay: `calc(${delay}ms + var(--cairn-dur-stagger) * ${index * 2})` } : undefined"
    >
      <path class="body" :d="stone.body" />
      <path v-if="state !== 'ahead'" class="face" :d="stone.face" />
      <path v-if="state !== 'ahead'" class="edge" :d="stone.edge" />
    </g>
  </svg>
</template>
