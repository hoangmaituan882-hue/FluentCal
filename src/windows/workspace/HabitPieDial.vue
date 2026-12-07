<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    done: number;
    total: number;
    size?: number;
    focused?: boolean;
    isFuture?: boolean;
    /** True once the climax beat has settled (morphs N wedges into solid emerald circle + checkmark). */
    settledAllDone?: boolean;
  }>(),
  {
    size: 32,
    focused: false,
    isFuture: false,
    settledAllDone: false,
  },
);

const CX = 18;
const CY = 18;
const PIE_R = 13.8;
const FOCUS_R = 16.8;
const RING_R = 11.4;
const RING_C = 2 * Math.PI * RING_R;

const clampedTotal = computed(() => Math.max(0, Math.round(props.total)));
const clampedDone = computed(() => Math.max(0, Math.min(clampedTotal.value, Math.round(props.done))));
const isAllFilled = computed(() => !props.isFuture && clampedTotal.value > 0 && clampedDone.value >= clampedTotal.value);
const showSettledCheck = computed(() => isAllFilled.value && props.settledAllDone);
const useWedges = computed(() => !props.isFuture && clampedTotal.value >= 2 && clampedTotal.value <= 8);
const useSingleDisc = computed(() => !props.isFuture && clampedTotal.value === 1);
const useArcFallback = computed(() => !props.isFuture && clampedTotal.value > 8);

const ratio = computed(() => (clampedTotal.value > 0 ? clampedDone.value / clampedTotal.value : 0));
const arcOffset = computed(() => RING_C * (1 - ratio.value));

interface PieWedge {
  idx: number;
  d: string;
  filled: boolean;
}

const wedges = computed<PieWedge[]>(() => {
  if (!useWedges.value) return [];
  const n = clampedTotal.value;
  const step = (2 * Math.PI) / n;
  const largeArc = step > Math.PI ? 1 : 0;
  const out: PieWedge[] = [];

  for (let i = 0; i < n; i++) {
    const a0 = -Math.PI / 2 + i * step;
    const a1 = a0 + step;
    const x0 = CX + PIE_R * Math.cos(a0);
    const y0 = CY + PIE_R * Math.sin(a0);
    const x1 = CX + PIE_R * Math.cos(a1);
    const y1 = CY + PIE_R * Math.sin(a1);
    const d = `M ${CX} ${CY} L ${x0.toFixed(3)} ${y0.toFixed(3)} A ${PIE_R} ${PIE_R} 0 ${largeArc} 1 ${x1.toFixed(3)} ${y1.toFixed(3)} Z`;
    out.push({ idx: i, d, filled: i < clampedDone.value });
  }
  return out;
});
</script>

<template>
  <span
    class="hpd-root"
    :class="{ focused, future: isFuture, settled: showSettledCheck }"
    :style="{ width: `${size}px`, height: `${size}px` }"
    aria-hidden="true"
  >
    <svg class="hpd-svg" viewBox="0 0 36 36" fill="none">
      <!-- Outer crisp focus ring for active / selected day -->
      <circle
        v-if="focused"
        class="hpd-focus-ring"
        :cx="CX"
        :cy="CY"
        :r="FOCUS_R"
      />

      <!-- Future or empty-habit soft disc -->
      <circle
        v-if="isFuture || clampedTotal === 0"
        class="hpd-future-disc"
        :cx="CX"
        :cy="CY"
        :r="PIE_R"
      />

      <!-- 2..8 habits: N-slice pie dial with crisp radial gaps -->
      <g v-else-if="useWedges" class="hpd-wedges" :class="{ hidden: showSettledCheck }">
        <path
          v-for="w in wedges"
          :key="w.idx"
          class="hpd-wedge"
          :class="{ filled: w.filled }"
          :d="w.d"
        />
      </g>

      <!-- Single habit: clean solid fill circle -->
      <circle
        v-else-if="useSingleDisc"
        class="hpd-single-disc"
        :class="{ filled: clampedDone >= 1 }"
        :cx="CX"
        :cy="CY"
        :r="PIE_R"
      />

      <!-- > 8 habits: smooth continuous ring arc fallback -->
      <g v-else-if="useArcFallback" class="hpd-arc-group" :class="{ hidden: showSettledCheck }">
        <circle class="hpd-arc-bg" :cx="CX" :cy="CY" :r="PIE_R" />
        <circle
          class="hpd-arc-fill"
          :cx="CX"
          :cy="CY"
          :r="RING_R"
          :stroke-dasharray="RING_C"
          :stroke-dashoffset="arcOffset"
          transform="rotate(-90 18 18)"
        />
      </g>

      <!-- Settled All-Done solid emerald circle + crisp white checkmark -->
      <g class="hpd-done-layer" :class="{ visible: showSettledCheck }">
        <circle class="hpd-done-disc" :cx="CX" :cy="CY" :r="PIE_R" />
        <path
          class="hpd-done-check"
          d="M12.2 18.4 16.1 22.1 23.9 14.1"
        />
      </g>
    </svg>
  </span>
</template>

<style scoped>
.hpd-root {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  --hpd-emerald: #108a47;
  --hpd-empty: #e8e9e7;
  --hpd-future: #f0f1ef;
  --hpd-focus: #18181b;
}

.hpd-svg {
  width: 100%;
  height: 100%;
  display: block;
  overflow: visible;
}

.hpd-focus-ring {
  fill: none;
  stroke: var(--hpd-focus);
  stroke-width: 1.5;
  transition: stroke 180ms ease;
}

.hpd-future-disc {
  fill: var(--hpd-future);
}

.hpd-wedges {
  opacity: 1;
  transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.hpd-wedges.hidden {
  opacity: 0;
}

.hpd-wedge {
  fill: var(--hpd-empty);
  stroke: var(--hpd-gap, var(--ws-card-bg, #ffffff));
  stroke-width: 1.7;
  stroke-linejoin: round;
  transform-origin: 18px 18px;
  transition:
    fill 220ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 280ms cubic-bezier(0.34, 1.36, 0.64, 1);
}

.hpd-wedge.filled {
  fill: var(--hpd-emerald);
  animation: hpd-wedge-pop 280ms cubic-bezier(0.34, 1.36, 0.64, 1);
}

@keyframes hpd-wedge-pop {
  0% {
    transform: scale(0.84);
  }
  60% {
    transform: scale(1.03);
  }
  100% {
    transform: scale(1);
  }
}

.hpd-single-disc {
  fill: var(--hpd-empty);
  transition: fill 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.hpd-single-disc.filled {
  fill: var(--hpd-emerald);
}

.hpd-arc-group {
  opacity: 1;
  transition: opacity 220ms ease;
}

.hpd-arc-group.hidden {
  opacity: 0;
}

.hpd-arc-bg {
  fill: var(--hpd-empty);
}

.hpd-arc-fill {
  fill: none;
  stroke: var(--hpd-emerald);
  stroke-width: 4.6;
  stroke-linecap: round;
  transition: stroke-dashoffset 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

.hpd-done-layer {
  opacity: 0;
  transform-origin: 18px 18px;
  transform: scale(0.86);
  pointer-events: none;
  transition:
    opacity 180ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 280ms cubic-bezier(0.34, 1.36, 0.64, 1);
}

.hpd-done-layer.visible {
  opacity: 1;
  transform: scale(1);
}

.hpd-done-disc {
  fill: var(--hpd-emerald);
}

.hpd-done-check {
  fill: none;
  stroke: #ffffff;
  stroke-width: 2.35;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-dasharray: 20;
  stroke-dashoffset: 20;
  transition: stroke-dashoffset 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.hpd-done-layer.visible .hpd-done-check {
  stroke-dashoffset: 0;
  transition: stroke-dashoffset 280ms cubic-bezier(0.22, 1, 0.36, 1) 70ms;
}

@media (prefers-reduced-motion: reduce) {
  .hpd-wedge,
  .hpd-wedge.filled,
  .hpd-wedges,
  .hpd-arc-fill,
  .hpd-done-layer,
  .hpd-done-check {
    animation: none !important;
    transition: none !important;
  }
}
</style>

<style>
html[data-ws-theme='dark'] .hpd-root {
  --hpd-emerald: #17a354;
  --hpd-empty: rgba(255, 255, 255, 0.13);
  --hpd-future: rgba(255, 255, 255, 0.06);
  --hpd-focus: rgba(255, 255, 255, 0.84);
}
</style>
