<script setup lang="ts">
// Waymarks: status glyphs taken from painted trail blazes, so the shape carries the meaning, not
// only the colour. ok = two bars "carry on", check = bent bar "turn", problem = X "wrong way",
// needs = filled square blaze, info = ring, pending = hollow bar ("not yet"). Always followed by a word.
withDefaults(defineProps<{ kind?: 'ok' | 'check' | 'problem' | 'needs' | 'info' | 'pending', size?: number, label?: string }>(),
  { kind: 'info', size: 16, label: '' })
</script>

<template>
  <svg
    class="cairn-waymark"
    :class="`is-${kind}`"
    :width="size"
    :height="size"
    viewBox="0 0 16 16"
    fill="currentColor"
    :role="label ? 'img' : undefined"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
  >
    <template v-if="kind === 'ok'"><rect x="2.5" y="3" width="11" height="4" rx="1" opacity=".4" /><rect x="2.5" y="9" width="11" height="4" rx="1" /></template>
    <path v-else-if="kind === 'check'" d="M2 11.5h6.5V4.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linejoin="round" />
    <path v-else-if="kind === 'problem'" d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
    <rect v-else-if="kind === 'needs'" x="3" y="3" width="10" height="10" rx="1.5" />
    <rect v-else-if="kind === 'pending'" x="2.8" y="6.3" width="10.4" height="3.4" rx="1" fill="none" stroke="currentColor" stroke-width="1.6" />
    <circle v-else cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" stroke-width="2" />
  </svg>
</template>
