<script setup lang="ts">
import CairnMark from '../components/CairnMark.vue'
import Trail from '../components/Trail.vue'
</script>

<template>
  <main class="slidev-layout cairn-default">
    <div class="cairn-header">
      <CairnMark :size="22" />
      <span>{{ $frontmatter.kicker || 'Cairn' }}</span>
    </div>
    <slot />
    <Trail />
  </main>
</template>
