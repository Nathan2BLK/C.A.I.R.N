<script setup lang="ts">
// Small source chip under a claim: where the number or fact comes from, in plain words.
defineProps<{ text: string }>()
</script>

<template>
  <span class="cairn-label cairn-source">Source · {{ text }}</span>
</template>
