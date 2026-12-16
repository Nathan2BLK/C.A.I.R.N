<script lang="ts">
let spotCount = 0
</script>

<script setup lang="ts">
// Walk one diagram zone by zone. The default slot is the headline; slot `canvas` holds the
// diagram (image, Mermaid or HTML), or frontmatter `image` shows a screenshot in a window frame
// (its `ratio`, default 16/9, keeps the zones on it). frontmatter: zones: [{ x, y, w, h, note }] in percent of
// the stage. Click n lights zone n and dims the rest; click 0 shows the whole picture.
import { computed } from 'vue'
import { useSlideContext } from '@slidev/client'
import Trail from '../components/Trail.vue'

const { $frontmatter, $clicks, $renderContext } = useSlideContext()
// One mask id per instance: a shared id makes the first mask in the page win on every spotlight slide.
const maskId = `cairn-spot-${++spotCount}`
type Zone = { x: number, y: number, w: number, h: number, note?: string }
const zones = computed(() => ($frontmatter.zones || []) as Zone[])
// A note with an unquoted comma is cut by YAML into a stray key: report it, deck-check fails on console errors.
const ZONE_KEYS = ['x', 'y', 'w', 'h', 'note']
for (const [i, z] of zones.value.entries()) {
  const extra = Object.keys(z || {}).filter((key) => !ZONE_KEYS.includes(key))
  if (extra.length) console.error(`spotlight zone ${i + 1}: unknown key ${extra.map((key) => `"${key}"`).join(', ')} (allowed: ${ZONE_KEYS.join(', ')}). Quote a note that contains a comma.`)
}
const live = computed(() => $renderContext.value === 'slide' || $renderContext.value === 'presenter')
const zone = computed(() => (live.value && $clicks.value >= 1 ? zones.value[Math.min($clicks.value, zones.value.length) - 1] : null))
const captionStyle = computed(() => {
  const z = zone.value
  if (!z) return {}
  const below = z.y + z.h < 78
  return below
    ? { left: `${z.x}%`, top: `calc(${z.y + z.h}% + 0.5rem)` }
    : { left: `${z.x}%`, bottom: `calc(${100 - z.y}% + 0.5rem)` }
})
</script>

<template>
  <main class="slidev-layout cairn-spotlight">
    <slot />
    <div class="stage" :class="{ 'is-shot': $frontmatter.image }" :style="$frontmatter.image ? { aspectRatio: String($frontmatter.ratio || '16/9') } : undefined">
      <div class="canvas">
        <img v-if="$frontmatter.image" class="shot" :src="$frontmatter.image" :alt="$frontmatter.alt || ''">
        <slot v-else name="canvas" />
      </div>
      <svg v-if="zone" class="veil" viewBox="0 0 100 100" preserveAspectRatio="none">
        <defs>
          <mask :id="maskId">
            <rect x="0" y="0" width="100" height="100" fill="white" />
            <rect class="hole" :x="zone.x" :y="zone.y" :width="zone.w" :height="zone.h" rx="1.5" fill="black" />
          </mask>
        </defs>
        <rect class="shade" x="0" y="0" width="100" height="100" :mask="`url(#${maskId})`" />
      </svg>
      <div v-if="zone && zone.note" class="caption" :style="captionStyle">{{ zone.note }}</div>
      <span v-for="n in zones.length" :key="n" v-click="n" style="display:none" />
    </div>
    <Trail />
  </main>
</template>
