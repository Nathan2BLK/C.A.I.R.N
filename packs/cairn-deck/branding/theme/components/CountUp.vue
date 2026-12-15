<script setup lang="ts">
// Counts up to `to` once when the slide becomes active, slowing as it lands. Static renders
// (export, overview, print) and reduced motion show the final value at once.
import { onMounted, ref, watch } from 'vue'
import { useIsSlideActive, useSlideContext } from '@slidev/client'

const props = withDefaults(defineProps<{ to: number, from?: number, decimals?: number, duration?: number, prefix?: string, suffix?: string, delay?: number }>(),
  { from: 0, decimals: 0, duration: 900, prefix: '', suffix: '', delay: 0 })
const { $renderContext } = useSlideContext()
const active = useIsSlideActive()
const shown = ref(props.to)

function run() {
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if ($renderContext.value !== 'slide' || reduced) { shown.value = props.to; return }
  shown.value = props.from
  const start = performance.now() + props.delay
  const step = (now: number) => {
    const t = Math.max(0, Math.min(1, (now - start) / props.duration))
    const eased = 1 - Math.pow(1 - t, 4)
    shown.value = props.from + (props.to - props.from) * eased
    if (t < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}
onMounted(() => { if (active.value) run() })
watch(active, (now) => { if (now) run() })
// A true minus sign and a thin space for thousands: numbers read like typeset numbers.
const format = (value: number) => {
  const fixed = Math.abs(value).toFixed(props.decimals)
  const [whole, part] = fixed.split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return `${value < 0 && Number(fixed) !== 0 ? '−' : ''}${grouped}${part ? `.${part}` : ''}`
}
</script>

<template>
  <span class="cairn-num">{{ prefix }}{{ format(shown) }}{{ suffix }}</span>
</template>
