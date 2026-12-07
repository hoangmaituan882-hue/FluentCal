<script setup lang="ts">
import { ref, watch } from 'vue';
import NumberPop from './NumberPop.vue';

const props = withDefaults(
  defineProps<{
    streak: number;
    ignited: boolean;
    compact?: boolean;
  }>(),
  {
    compact: false,
  },
);

const numDir = ref<'up' | 'down'>('up');
watch(
  () => props.streak,
  (next, prev) => {
    numDir.value = next >= prev ? 'up' : 'down';
  },
);
</script>

<template>
  <div class="hsf-root" :class="{ ignited, compact }" :aria-label="`连续 ${streak} 天`">
    <div class="hsf-top">
      <svg class="hsf-flame" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path
          class="hsf-flame-path"
          d="M9.6 1.8c.2 2.4-1.3 3.9-2.2 4.9-.9 1-1.9 2.2-1.9 4.1 0 2.5 1.8 4.4 4.1 4.4 2.5 0 4.2-1.9 4.2-4.6 0-2.7-1.7-4.7-2.6-5.7-.3 1.2-.9 2-1.6 2.4.7-1.6.6-3.7 0-5.5Z"
        />
      </svg>
      <strong class="hsf-val tabular">
        <NumberPop :value="streak" :direction="numDir" />
        <span class="hsf-unit">天</span>
      </strong>
    </div>
    <span class="hsf-sub">连胜</span>
  </div>
</template>

<style scoped>
.hsf-root {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  flex: none;
  user-select: none;
}

.hsf-top {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.hsf-flame {
  width: 15px;
  height: 15px;
  display: block;
  flex: none;
  overflow: visible;
  transform-origin: center 75%;
  transition: transform 280ms cubic-bezier(0.34, 1.36, 0.64, 1);
}

.hsf-flame-path {
  fill: transparent;
  stroke: #9ca3af;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition:
    fill 240ms cubic-bezier(0.22, 1, 0.36, 1),
    stroke 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.hsf-root.ignited .hsf-flame {
  animation: hsf-ignite 420ms cubic-bezier(0.34, 1.36, 0.64, 1);
}

.hsf-root.ignited .hsf-flame-path {
  fill: #e57322;
  stroke: #e57322;
}

@keyframes hsf-ignite {
  0% {
    transform: scale(0.82) rotate(-6deg);
  }
  45% {
    transform: scale(1.22) rotate(4deg);
  }
  75% {
    transform: scale(0.96) rotate(-1deg);
  }
  100% {
    transform: scale(1) rotate(0deg);
  }
}

.hsf-val {
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
  font-size: 14.5px;
  font-weight: 650;
  line-height: 1.15;
  letter-spacing: -0.015em;
  color: var(--ws-ink, #18181b);
  transition: color 220ms ease;
}

.hsf-unit {
  font-size: 13px;
  font-weight: 600;
}

.hsf-sub {
  font-size: 11px;
  font-weight: 450;
  line-height: 1.2;
  color: var(--ws-muted, #8e8e93);
}

.hsf-root.compact .hsf-val {
  font-size: 13.5px;
}

.hsf-root.compact .hsf-flame {
  width: 14px;
  height: 14px;
}

@media (prefers-reduced-motion: reduce) {
  .hsf-flame,
  .hsf-flame-path {
    animation: none !important;
    transition: none !important;
  }
}
</style>

<style>
html[data-ws-theme='dark'] .hsf-flame-path {
  stroke: rgba(255, 255, 255, 0.42);
}

html[data-ws-theme='dark'] .hsf-root.ignited .hsf-flame-path {
  fill: #f97316;
  stroke: #f97316;
}
</style>
