<script setup lang="ts">
// `build` stacks the stones bottom-up when the slide opens (cover only); static renders show the mark.
withDefaults(defineProps<{ size?: number, build?: boolean }>(), { size: 48, build: false })
</script>

<template>
  <!-- Exact geometry from hub/ui/components/icons.mjs:CairnMark. -->
  <svg
    class="cairn-mark"
    :class="{ 'is-building': build }"
    :width="size"
    :height="size"
    viewBox="0 0 32 32"
    aria-hidden="true"
  >
    <path
      d="M3 27.5c4-2.2 8.3-3.3 13-3.3s9 1.1 13 3.3"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      opacity="0.55"
    />
    <ellipse class="s1" cx="16" cy="20.6" rx="8.2" ry="3.4" fill="currentColor" />
    <ellipse class="s2" cx="15.2" cy="14.4" rx="5.9" ry="2.8" fill="currentColor" opacity="0.82" />
    <ellipse class="s3" cx="16.4" cy="9.2" rx="3.7" ry="2.2" fill="currentColor" opacity="0.64" />
  </svg>
</template>

<style scoped>
.is-building ellipse { animation: cairn-stone 520ms var(--cairn-ease) both; }
.is-building .s2 { animation-delay: 220ms; }
.is-building .s3 { animation-delay: 440ms; }
@keyframes cairn-stone { from { opacity: 0; transform: translateY(-6px); } }
@media (prefers-reduced-motion: reduce) { .is-building ellipse { animation: none; } }
</style>
