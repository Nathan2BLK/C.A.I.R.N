<script setup lang="ts">
// Close on what to remember and the one ask. Slot: headline + an ordered list of 3 takeaways,
// shown as stones (the last one lichen). frontmatter: ask (the decision or next step you want).
// The mark stands on the summit, inside the contour lines: the trail is done.
import CairnMark from '../components/CairnMark.vue'
import Contours from '../components/Contours.vue'
import Waymark from '../components/Waymark.vue'
</script>

<template>
  <main class="slidev-layout cairn-closing-layout">
    <Contours :cx="796" :cy="420" :rings="16" :start="34" :step="24" :sx="1.25" :sy="0.85" :seed="9" />
    <CairnMark class="summit-mark" :size="120" build />
    <div class="cairn-closing cairn-frame">
      <div>
        <slot />
        <p v-if="$frontmatter.ask" class="ask"><Waymark kind="needs" :size="18" />{{ $frontmatter.ask }}</p>
      </div>
    </div>
  </main>
</template>
