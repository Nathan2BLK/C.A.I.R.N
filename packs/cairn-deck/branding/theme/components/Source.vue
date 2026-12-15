<script setup lang="ts">
// Where a number or fact comes from, in plain words, under the claim.
import Waymark from './Waymark.vue'

defineProps<{ text: string }>()
</script>

<template>
  <span class="cairn-source"><Waymark kind="info" :size="12" /><span>Source: {{ text }}</span></span>
</template>
