<script setup lang="ts">
// Counts up to `to` once when the slide becomes active. Static renders (export, overview,
// print) and reduced motion show the final value at once.
import { onMounted, ref, watch } from 'vue'
import { useIsSlideActive, useSlideContext } from '@slidev/client'

const props = withDefaults(defineProps<{ to: number, from?: number, decimals?: number, duration?: number, prefix?: string, suffix?: string }>(),
  { from: 0, decimals: 0, duration: 900, prefix: '', suffix: '' })
const { $renderContext } = useSlideContext()
const active = useIsSlideActive()
const shown = ref(props.to)

function run() {
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if ($renderContext.value !== 'slide' || reduced) { shown.value = props.to; return }
  const start = performance.now()
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / props.duration)
    const eased = 1 - Math.pow(1 - t, 4)
    shown.value = props.from + (props.to - props.from) * eased
    if (t < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}
onMounted(() => { if (active.value) run() })
watch(active, (now) => { if (now) run() })
const format = (value: number) => value.toFixed(props.decimals).replace('-', '−')
</script>

<template>
  <span class="cairn-num">{{ prefix }}{{ format(shown) }}{{ suffix }}</span>
</template>
