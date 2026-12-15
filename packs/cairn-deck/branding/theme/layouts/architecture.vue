<script setup lang="ts">
// Three boxes in a row, linked left to right: inputs, system, outputs. The middle box is the
// system (lichen edge). frontmatter: kicker. Slots: default (headline), left, center, right.
import CairnMark from '../components/CairnMark.vue'
import Trail from '../components/Trail.vue'
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-header">
      <CairnMark :size="18" />
      <span>{{ $frontmatter.kicker || 'How it fits together' }}</span>
    </div>
    <slot />
    <div class="cairn-architecture">
      <section v-click class="cairn-card"><slot name="left" /></section>
      <section v-click class="cairn-card is-core"><slot name="center" /></section>
      <section v-click class="cairn-card"><slot name="right" /></section>
    </div>
    <Trail />
  </main>
</template>
