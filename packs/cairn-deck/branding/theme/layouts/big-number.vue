<script setup lang="ts">
// One figure that the room should repeat after the meeting. frontmatter: value, decimals?,
// prefix?, suffix?, unit (what the figure measures and against what), source (plain words).
import CountUp from '../components/CountUp.vue'
import Source from '../components/Source.vue'
import Trail from '../components/Trail.vue'
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-big-number cairn-frame">
      <div>
        <div class="figure">
          <CountUp :to="Number($frontmatter.value)" :decimals="$frontmatter.decimals || 0" :prefix="$frontmatter.prefix || ''" /><span v-if="$frontmatter.suffix" class="suffix">{{ $frontmatter.suffix }}</span>
        </div>
        <div class="unit">{{ $frontmatter.unit }}</div>
      </div>
      <div>
        <slot />
        <Source v-if="$frontmatter.source" :text="$frontmatter.source" />
      </div>
    </div>
    <Trail />
  </main>
</template>
