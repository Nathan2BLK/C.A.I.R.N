<script setup lang="ts">
// One figure and the trail that led to it: the number counts up, the ground line draws itself
// through the series, then one stone settles on each point; the latest stone is lichen.
// frontmatter: value, decimals?, prefix?, suffix?, unit, series: [numbers] (3-12, oldest first),
// labels: [short text per point], seriesUnit? (after the first and last values), source.
import { computed } from 'vue'
import { useSlideContext } from '@slidev/client'
import CountUp from '../components/CountUp.vue'
import Source from '../components/Source.vue'
import Trail from '../components/Trail.vue'
import { smoothLine, stonePath, strata, type Point } from '../utils/shapes'

const { $frontmatter } = useSlideContext()
const W = 816
const H = 190
const series = computed(() => (($frontmatter.series || []) as number[]).map(Number))
const labels = computed(() => ($frontmatter.labels || []) as string[])
const range = computed(() => {
  const min = Math.min(...series.value)
  const max = Math.max(...series.value)
  return { min, max: max === min ? min + 1 : max }
})
const top = 34
const bottom = H - 46
const points = computed<Point[]>(() => series.value.map((value, i) => [
  48 + (series.value.length > 1 ? i / (series.value.length - 1) : 0.5) * (W - 96),
  bottom - ((value - range.value.min) / (range.value.max - range.value.min)) * (bottom - top),
]))
const ridge = computed(() => (points.value.length ? smoothLine([[-10, points.value[0][1] + 8], ...points.value, [W + 10, points.value[points.value.length - 1][1] - 6]]) : ''))
const area = computed(() => `${ridge.value} L${W + 10} ${H - 24} L-10 ${H - 24} Z`)
const lines = strata(W, 20, H - 24, 6)
const last = computed(() => series.value.length - 1)
const fmt = (value: number) => `${value}`.replace('-', '−') + ($frontmatter.seriesUnit ? ` ${$frontmatter.seriesUnit}` : '')
const showValue = (i: number) => i === 0 || i === last.value || series.value[i] === range.value.max || series.value[i] === range.value.min
</script>

<template>
  <main class="slidev-layout cairn-trail-number">
    <div class="top">
      <div>
        <div class="figure">
          <CountUp :to="Number($frontmatter.value)" :decimals="$frontmatter.decimals || 0" :prefix="$frontmatter.prefix || ''" /><span v-if="$frontmatter.suffix" class="suffix">{{ $frontmatter.suffix }}</span>
        </div>
        <div class="unit">{{ $frontmatter.unit }}</div>
      </div>
      <div>
        <slot />
      </div>
    </div>
    <div class="chart">
      <svg :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="`${$frontmatter.unit}: ${series.join(', ')}`">
        <defs><clipPath id="cairn-trail-number-ground"><path :d="area" /></clipPath></defs>
        <path class="area" :d="area" />
        <path class="strata" :d="lines" clip-path="url(#cairn-trail-number-ground)" />
        <path class="ridge" :d="ridge" pathLength="1" />
        <g v-for="(point, i) in points" :key="i">
          <path
            class="stone"
            :class="{ 'is-now': i === last, 'is-past': i < last - 3 }"
            :d="stonePath(point[0] - 15, point[1] - 11, 30, 10, i + 3)"
            :style="{ animationDelay: `calc(var(--cairn-dur-trail) * 0.6 + var(--cairn-dur-stagger) * ${i})` }"
          />
          <text v-if="showValue(i)" class="value" :x="point[0]" :y="point[1] - 19" text-anchor="middle">{{ fmt(series[i]) }}</text>
          <text :class="{ 'is-now': i === last }" :x="point[0]" :y="H - 4" text-anchor="middle">{{ labels[i] || '' }}</text>
        </g>
      </svg>
    </div>
    <Source v-if="$frontmatter.source" :text="$frontmatter.source" />
    <Trail />
  </main>
</template>
