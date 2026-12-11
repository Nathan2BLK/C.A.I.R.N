<script setup lang="ts">
import CairnMark from '../components/CairnMark.vue'
import Trail from '../components/Trail.vue'
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-header">
      <CairnMark :size="22" />
      <span>{{ $frontmatter.kicker || 'Architecture' }}</span>
    </div>
    <slot />
    <div class="cairn-architecture">
      <section v-click class="cairn-card"><slot name="left" /></section>
      <section v-click class="cairn-card"><slot name="center" /></section>
      <section v-click class="cairn-card"><slot name="right" /></section>
    </div>
    <Trail />
  </main>
</template>
