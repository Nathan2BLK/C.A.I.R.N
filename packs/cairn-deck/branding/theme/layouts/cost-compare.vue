<script setup lang="ts">
// The same work at two costs. Two strata bars on one ground: the usual way in stone, the new way
// in lichen, each split into its parts; the difference is the blaze figure. Click 1 sets the new
// bar down, click 2 shows the difference. Say the usual way first.
// frontmatter: unit (what is counted, plain words), before / after: { label, value,
// parts?: [{ label, value }] } (parts must add up to the value), source. Slot: headline + one line.
import { computed } from 'vue'
import { useSlideContext } from '@slidev/client'
import CountUp from '../components/CountUp.vue'
import Source from '../components/Source.vue'
import Trail from '../components/Trail.vue'

type Part = { label: string, value: number }
type Side = { label: string, value: number, parts?: Part[] }
const { $frontmatter } = useSlideContext()
const before = computed(() => ($frontmatter.before || { label: 'Before', value: 0 }) as Side)
const after = computed(() => ($frontmatter.after || { label: 'After', value: 0 }) as Side)
const max = computed(() => Math.max(1, before.value.value, after.value.value))
const delta = computed(() => (before.value.value ? Math.round(((after.value.value - before.value.value) / before.value.value) * 100) : 0))
// 15.5rem is the tallest bar; parts keep their share of their own side.
const rem = (value: number) => `${(value / max.value) * 15.5}rem`
const parts = (side: Side) => (side.parts?.length ? side.parts : [{ label: '', value: side.value }])
const fmt = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
</script>

<template>
  <main class="slidev-layout">
    <div class="cairn-cost cairn-frame">
      <div class="story">
        <slot />
        <div v-click="2" class="delta">
          <div class="figure"><CountUp :to="delta" /><span class="suffix">%</span></div>
          <div class="what">{{ $frontmatter.unit }}, same work</div>
        </div>
        <Source v-if="$frontmatter.source" :text="$frontmatter.source" />
      </div>
      <div class="bars">
        <div class="col is-before">
          <div class="total cairn-num">{{ fmt(before.value) }}</div>
          <div class="layers">
            <div v-for="(part, p) in parts(before)" :key="p" class="layer" :style="{ height: rem(part.value) }">
              <i class="band" /><span v-if="part.label"><b>{{ fmt(part.value) }}</b> {{ part.label }}</span>
            </div>
          </div>
          <div class="name">{{ before.label }}</div>
        </div>
        <div v-click="1" class="col is-after">
          <div class="total cairn-num">{{ fmt(after.value) }}</div>
          <div class="layers">
            <div v-for="(part, p) in parts(after)" :key="p" class="layer" :style="{ height: rem(part.value) }">
              <i class="band" /><span v-if="part.label"><b>{{ fmt(part.value) }}</b> {{ part.label }}</span>
            </div>
          </div>
          <div class="name">{{ after.label }}</div>
        </div>
      </div>
    </div>
    <Trail />
  </main>
</template>
