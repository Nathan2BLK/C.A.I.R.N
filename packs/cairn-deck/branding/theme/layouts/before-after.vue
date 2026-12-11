<script setup lang="ts">
// Two worlds side by side. Click 1 reveals "after" and steps "before" back (dimmed, struck).
// frontmatter: beforeLabel, afterLabel. Slots: default (headline), before, after.
import { computed } from 'vue'
import { useSlideContext } from '@slidev/client'
import Trail from '../components/Trail.vue'

const { $clicks, $frontmatter } = useSlideContext()
const revealed = computed(() => $clicks.value >= 1)
</script>

<template>
  <main class="slidev-layout cairn-ba">
    <slot />
    <div class="cairn-before-after">
      <section class="before" :class="{ 'is-past': revealed }">
        <span class="cairn-label">{{ $frontmatter.beforeLabel || 'Before' }}</span>
        <slot name="before" />
      </section>
      <section v-click class="after">
        <span class="cairn-label">{{ $frontmatter.afterLabel || 'With Cairn' }}</span>
        <slot name="after" />
      </section>
    </div>
    <Trail />
  </main>
</template>
