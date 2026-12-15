<script setup lang="ts">
// An anecdote or a quote, told big. Name people by role, never by name, unless they agreed.
// Slot: the quote (one paragraph, up to about 30 words). frontmatter: context? (when and where,
// one short line above), who (role), where? (team or setting), after? (one line on what it shows).
import Contours from '../components/Contours.vue'
import Trail from '../components/Trail.vue'
</script>

<template>
  <main class="slidev-layout cairn-quote-layout">
    <Contours :cx="1010" :cy="-60" :rings="12" :start="60" :step="30" :sx="1.4" :sy="1" :seed="6" />
    <div class="cairn-quote cairn-frame">
      <div>
        <div v-if="$frontmatter.context" class="context">{{ $frontmatter.context }}</div>
        <blockquote><slot /></blockquote>
        <div v-if="$frontmatter.who" class="who"><span class="cairn-blaze" aria-hidden="true"><i /></span><span><b>{{ $frontmatter.who }}</b><template v-if="$frontmatter.where">, {{ $frontmatter.where }}</template></span></div>
        <p v-if="$frontmatter.after" class="after">{{ $frontmatter.after }}</p>
      </div>
    </div>
    <Trail />
  </main>
</template>
