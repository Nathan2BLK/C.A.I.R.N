<script setup lang="ts">
// One sentence, full stage. Use <mark> on the one word that carries the idea.
import Trail from '../components/Trail.vue'
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-statement cairn-frame">
      <div>
        <div class="cairn-blaze" aria-hidden="true"><i /></div>
        <slot />
      </div>
    </div>
    <Trail />
  </main>
</template>
