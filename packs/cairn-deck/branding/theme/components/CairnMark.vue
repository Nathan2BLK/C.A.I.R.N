<script setup lang="ts">
// Exact geometry from hub/ui/components/icons.mjs:CairnMark and branding/logos/mark.svg (Waymark
// identity): four split stones, the capstone in the accent. `build` sets the stones down bottom-up
// with the settle curve when the slide opens (cover and closing); static renders show the mark.
// No comment at the template root: the component must keep one root so class and style fall through.
withDefaults(defineProps<{ size?: number, build?: boolean }>(), { size: 48, build: false })
</script>

<template>
  <svg
    class="cairn-mark"
    :class="{ 'is-building': build }"
    :width="size"
    :height="size"
    viewBox="0 0 48 48"
    aria-hidden="true"
  >
    <g fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round">
      <path class="s1" d="M6.4 41.6 9.2 36.6 20 34.9 35.8 35.6 41.8 38.6 40.9 42.7 26 44 11 43.8Z" />
      <path class="s2" d="M10.8 31.2 13.9 27.6 27 26.5 33.9 27.9 34.9 30.9 29.9 32.4 15.2 32.8Z" />
      <path class="s3" d="M17.1 24.2 19.2 19.9 28 18.5 32.2 20.5 31.6 23.6 24 25Z" />
      <path class="s4 mark-cap" d="M20.9 15.6 22.5 11.9 27.6 11.1 29.6 13.3 27.9 16.1Z" />
    </g>
  </svg>
</template>

<style scoped>
.mark-cap { fill: var(--cairn-accent, currentColor); stroke: var(--cairn-accent, currentColor); }
.is-building path { animation: cairn-stone var(--cairn-dur-settle, 420ms) var(--cairn-ease-settle, cubic-bezier(.3, 1.25, .5, 1)) both; transform-box: fill-box; transform-origin: 50% 100%; }
.is-building .s1 { animation-delay: 300ms; }
.is-building .s2 { animation-delay: 460ms; }
.is-building .s3 { animation-delay: 620ms; }
.is-building .s4 { animation-delay: 860ms; }
@keyframes cairn-stone { from { opacity: 0; transform: translateY(-7px); } }
@media (prefers-reduced-motion: reduce) { .is-building path { animation: none; } }
</style>
