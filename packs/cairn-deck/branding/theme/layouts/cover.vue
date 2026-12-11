<script setup lang="ts">
import CairnMark from '../components/CairnMark.vue'
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-cover cairn-frame">
      <div>
        <div class="cairn-rule" />
        <slot />
        <p v-if="$frontmatter.byline" class="cairn-label">{{ $frontmatter.byline }}</p>
      </div>
      <CairnMark class="mark" :size="128" build />
    </div>
  </main>
</template>
