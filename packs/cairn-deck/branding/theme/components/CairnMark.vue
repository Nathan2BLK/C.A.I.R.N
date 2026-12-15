<script setup lang="ts">
// Exact geometry from hub/ui/components/icons.mjs:CairnMark and branding/logos/mark.svg (Waymark
// identity): four worn slabs, the capstone in the accent. `build` sets the stones down bottom-up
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
      <path class="s1" d="M41 39.5 C40.9 40.3 41 41.1 40.4 41.7 C39.7 42.2 38.7 42.5 37.1 42.8 C35.6 43.1 34.3 43.3 31 43.4 C27.7 43.6 20.4 43.6 17.1 43.5 C13.9 43.4 13.2 43 11.4 42.8 C9.6 42.6 7.3 42.6 6.4 42.1 C5.5 41.6 6.1 40.6 6.2 39.7 C6.2 38.9 5.9 37.6 6.6 36.9 C7.4 36.2 8.8 35.9 10.5 35.6 C12.2 35.2 13.5 34.9 16.8 34.8 C20.2 34.7 26.9 35.1 30.4 35.2 C33.9 35.3 36.1 35.1 37.9 35.3 C39.7 35.5 40.9 36 41.4 36.7 C41.9 37.4 41.2 38.7 41 39.5Z" />
      <path class="s2" d="M35.4 29.6 C35.5 30.3 36.4 31.1 35.9 31.5 C35.3 32 33.8 32.2 32.4 32.4 C31 32.5 29.6 32.5 27.3 32.6 C25 32.6 20.7 32.9 18.6 32.7 C16.5 32.6 15.6 32.2 14.4 31.9 C13.2 31.7 12.1 31.5 11.4 31.1 C10.8 30.7 10.3 30.1 10.3 29.6 C10.4 29 11 28.2 11.7 27.7 C12.4 27.3 13.3 27 14.5 26.7 C15.7 26.5 17 26.3 19.1 26.1 C21.2 26 25.1 25.9 27.4 26 C29.6 26 31 26 32.4 26.3 C33.8 26.5 35.3 26.8 35.8 27.3 C36.3 27.9 35.4 28.9 35.4 29.6Z" />
      <path class="s3" d="M33.5 20.9 C33.5 21.5 32.8 22.1 32.3 22.5 C31.8 22.9 31.3 23.1 30.6 23.3 C29.8 23.5 29.2 23.7 27.7 23.8 C26.2 23.9 23.2 24 21.7 23.9 C20.2 23.9 19.4 23.7 18.7 23.5 C17.9 23.3 17.6 23.1 17.1 22.8 C16.7 22.5 16.3 22 16.3 21.5 C16.2 21 16.5 20.2 16.9 19.8 C17.3 19.3 17.7 19.1 18.4 18.8 C19.2 18.5 19.9 18.3 21.4 18.1 C22.9 17.9 25.9 17.8 27.4 17.8 C29 17.8 29.8 17.9 30.6 18.1 C31.4 18.3 31.8 18.5 32.3 19 C32.8 19.5 33.5 20.3 33.5 20.9Z" />
      <path class="s4 mark-cap" d="M30.3 13.2 C30.3 13.6 30.1 14 29.8 14.3 C29.5 14.6 29.1 14.8 28.7 15 C28.2 15.2 27.8 15.4 26.9 15.5 C26.1 15.6 24.5 15.7 23.6 15.6 C22.7 15.6 22.1 15.5 21.6 15.4 C21.1 15.2 20.9 15 20.7 14.7 C20.5 14.4 20.5 14 20.5 13.6 C20.5 13.2 20.3 12.6 20.4 12.2 C20.6 11.9 21.1 11.6 21.6 11.4 C22.1 11.2 22.7 11 23.5 10.9 C24.3 10.9 25.8 10.8 26.7 10.8 C27.5 10.9 28.1 10.9 28.6 11.1 C29.1 11.2 29.5 11.4 29.8 11.8 C30.1 12.1 30.3 12.8 30.3 13.2Z" />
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
