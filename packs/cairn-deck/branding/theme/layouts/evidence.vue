<script setup lang="ts">
// A claim next to its proof. frontmatter: kicker. Slots: default (claim), source (the proof card).
import CairnMark from '../components/CairnMark.vue'
import Trail from '../components/Trail.vue'
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-header">
      <CairnMark :size="18" />
      <span>{{ $frontmatter.kicker || 'Evidence' }}</span>
    </div>
    <div class="cairn-evidence">
      <section>
        <slot />
      </section>
      <aside class="cairn-card">
        <slot name="source" />
      </aside>
    </div>
    <Trail />
  </main>
</template>
