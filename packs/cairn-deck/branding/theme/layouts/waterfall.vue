<script setup lang="ts">
// Where the credits go: a start total, then one cut per click (dashed: what is no longer spent),
// then the result in lichen with its value in blaze.
// frontmatter: unit?, bars: [{ label, value, kind: total|cut|result }]; cuts are positive amounts
// removed from the running total. source? in plain words.
import { computed } from 'vue'
import Source from '../components/Source.vue'
import Trail from '../components/Trail.vue'
import { useSlideContext } from '@slidev/client'

const { $frontmatter, $clicks, $renderContext } = useSlideContext()
const live = computed(() => $renderContext.value === 'slide' || $renderContext.value === 'presenter')
const hidden = (index: number) => live.value && index > $clicks.value
type Bar = { label: string, value: number, kind: 'total' | 'cut' | 'result' }
const bars = computed(() => ($frontmatter.bars || []) as Bar[])
const max = computed(() => Math.max(1, ...bars.value.filter((bar) => bar.kind !== 'cut').map((bar) => bar.value)))
const geometry = computed(() => {
  let running = 0
  return bars.value.map((bar) => {
    let bottom = 0
    let height = bar.value
    if (bar.kind === 'total') running = bar.value
    else if (bar.kind === 'cut') { bottom = running - bar.value; running = bottom }
    else running = bar.value
    return { ...bar, bottom: (bottom / max.value) * 100, height: (height / max.value) * 100 }
  })
})
const unit = computed(() => $frontmatter.unit || '')
const shown = (bar: Bar) => `${bar.kind === 'cut' ? '−' : ''}${bar.value}${unit.value}`
</script>

<template>
  <main class="slidev-layout cairn-waterfall">
    <slot />
    <div class="chart">
      <div v-for="(bar, index) in geometry" :key="index" class="col slidev-vclick-target" :class="{ 'slidev-vclick-hidden': hidden(index) }">
        <div class="bar" :class="bar.kind" :style="{ bottom: `${bar.bottom}%`, height: `${bar.height}%` }" />
        <div class="val cairn-num" :class="{ 'result-val': bar.kind === 'result', 'cut-val': bar.kind === 'cut' }" :style="{ bottom: `calc(${bar.bottom + bar.height}% + 0.3rem)` }">{{ shown(bar) }}</div>
      </div>
    </div>
    <div class="labels">
      <div v-for="(bar, index) in geometry" :key="index" class="slidev-vclick-target" :class="{ 'slidev-vclick-hidden': hidden(index) }">{{ bar.label }}</div>
    </div>
    <span v-for="n in Math.max(0, geometry.length - 1)" :key="`c${n}`" v-click="n" style="display:none" />
    <Source v-if="$frontmatter.source" :text="$frontmatter.source" />
    <Trail />
  </main>
</template>
