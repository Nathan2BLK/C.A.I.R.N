<script setup lang="ts">
// A real story told as a trail of steps, one per click; the line advances with the voice. Past
// steps are stones, the current one is lichen, later ones wait dashed ("not yet").
// frontmatter: steps: [{ time?, title, detail? }] (3-6), outcome? (shown after the last step).
import { computed } from 'vue'
import { useSlideContext } from '@slidev/client'
import Trail from '../components/Trail.vue'
import CairnPile from '../components/CairnPile.vue'

const { $frontmatter, $clicks, $renderContext } = useSlideContext()
const steps = computed(() => ($frontmatter.steps || []) as { time?: string, title: string, detail?: string }[])
// Static renders show the finished story.
const at = computed(() => ($renderContext.value === 'slide' || $renderContext.value === 'presenter' ? $clicks.value : steps.value.length + 1))
const state = (index: number) => (index + 1 < at.value ? 'is-done' : index + 1 === at.value ? 'is-current' : 'is-ahead')
const line = computed(() => {
  const n = steps.value.length
  if (n < 2 || at.value < 1) return '0%'
  return `${Math.min(1, (at.value - 1) / (n - 1)) * 100}%`
})
</script>

<template>
  <main class="slidev-layout cairn-journey">
    <slot />
    <div class="track">
      <div class="line" :style="{ width: line }" />
      <div v-for="(step, index) in steps" :key="index" v-click="index + 1" class="step" :class="state(index)">
        <CairnPile class="node" :count="1" :width="36" :seed="`step-${index}`" :state="state(index) === 'is-done' ? 'plan' : state(index) === 'is-current' ? 'current' : 'ahead'" :shadow="false" />
        <div v-if="step.time" class="time">{{ step.time }}</div>
        <b>{{ step.title }}</b>
        <span v-if="step.detail">{{ step.detail }}</span>
      </div>
    </div>
    <div v-if="$frontmatter.outcome" v-click="steps.length + 1" class="outcome">
      <p><span class="cairn-key">{{ $frontmatter.outcome }}</span></p>
    </div>
    <Trail />
  </main>
</template>
