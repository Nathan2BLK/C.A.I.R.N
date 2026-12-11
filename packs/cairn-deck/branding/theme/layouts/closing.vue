<script setup lang="ts">
// Close on what to remember and the one ask. Slot: headline + an ordered list of 3 takeaways.
// frontmatter: ask (the decision or next step you want from the room).
import CairnMark from '../components/CairnMark.vue'
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-closing cairn-frame">
      <div>
        <CairnMark :size="40" style="color: var(--cairn-accent)" />
        <div class="cairn-rule" style="margin-top: 1.25rem" />
        <slot />
        <p v-if="$frontmatter.ask" class="ask">{{ $frontmatter.ask }}</p>
      </div>
    </div>
  </main>
</template>
