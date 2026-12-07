<script setup lang="ts">
import { computed, ref } from 'vue';

const props = withDefaults(
  defineProps<{
    displayName: string;
    handle?: string;
    ownerTitle?: string;
    passNumber?: string;
    accentColor?: string;
    statusTone?: 'ok' | 'warn' | 'err' | 'busy' | 'idle';
    statusCode?: string;
    statusLabel?: string;
    syncSummary?: string;
    channelLabel?: string;
    protocolLabel?: string;
    compact?: boolean;
    interactive?: boolean;
  }>(),
  {
    handle: '',
    ownerTitle: '个人多端加密工作台',
    passNumber: 'FC-01',
    accentColor: '#10A37F',
    statusTone: 'idle',
    statusCode: 'LOCAL',
    statusLabel: '仅本地存储',
    syncSummary: '',
    channelLabel: 'LOCAL VAULT',
    protocolLabel: 'TLS · E2E',
    compact: false,
    interactive: true,
  },
);

const cardRef = ref<HTMLElement | null>(null);
const sheenRef = ref<HTMLElement | null>(null);
let cachedRect: DOMRect | null = null;
let hoverRaf = 0;
let targetRx = 0;
let targetRy = 0;
let targetSx = 0;
let targetSy = 0;

const initials = computed(() => {
  const clean = props.displayName.trim();
  if (!clean || clean === '个人本地空间') return 'FC';
  const parts = clean.split(/[\s._@-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
});

function applyHoverTransform() {
  hoverRaf = 0;
  if (cardRef.value) {
    cardRef.value.style.transform = `perspective(900px) rotateX(${targetRx.toFixed(2)}deg) rotateY(${targetRy.toFixed(2)}deg)`;
  }
  if (sheenRef.value) {
    sheenRef.value.style.transform = `translate3d(${targetSx.toFixed(1)}%, ${targetSy.toFixed(1)}%, 0)`;
  }
}

function onPointerEnter(e: PointerEvent) {
  if (!props.interactive || props.compact || e.pointerType === 'touch') return;
  cachedRect = cardRef.value?.getBoundingClientRect() ?? null;
}

function onPointerMove(e: PointerEvent) {
  if (!props.interactive || props.compact || e.pointerType === 'touch') return;
  const rect = cachedRect ?? cardRef.value?.getBoundingClientRect();
  if (!rect || rect.width === 0 || rect.height === 0) return;
  const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1));
  const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1));
  targetRy = nx * 5.2;
  targetRx = -ny * 4.2;
  targetSx = nx * 16;
  targetSy = ny * 14;
  if (!hoverRaf) hoverRaf = requestAnimationFrame(applyHoverTransform);
}

function onPointerLeave() {
  cachedRect = null;
  if (hoverRaf) {
    cancelAnimationFrame(hoverRaf);
    hoverRaf = 0;
  }
  if (cardRef.value) cardRef.value.style.transform = '';
  if (sheenRef.value) sheenRef.value.style.transform = '';
}
</script>

<template>
  <div class="pp-wrap" :class="{ compact }" :style="{ '--pp-accent': accentColor || '#10A37F' }">
    <!-- Short Woven Lanyard Ribbon + Brushed Titanium Clasp Entering the Badge Slot -->
    <div class="pp-hanger" aria-hidden="true">
      <div class="pp-strap">
        <span class="pp-strap-stitch" />
      </div>
      <svg class="pp-clasp" width="28" height="28" viewBox="-14 -10 28 28">
        <defs>
          <linearGradient id="ppMetal" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#e5e7eb" />
            <stop offset="48%" stop-color="#9ca3af" />
            <stop offset="100%" stop-color="#4b5563" />
          </linearGradient>
        </defs>
        <rect x="-10" y="-9" width="20" height="8" rx="2.5" fill="url(#ppMetal)" stroke="#1f2937" stroke-width="0.8" />
        <circle cx="0" cy="3" r="5" fill="none" stroke="url(#ppMetal)" stroke-width="2.6" />
        <rect x="-3.5" y="5.5" width="7" height="12" rx="3.5" fill="url(#ppMetal)" stroke="#374151" stroke-width="0.8" />
        <circle cx="0" cy="11" r="1.4" fill="#1f2937" />
      </svg>
    </div>

    <!-- Physical Tactile ID Pass Card -->
    <article
      ref="cardRef"
      class="pp-card"
      :class="[`tone-${statusTone}`]"
      @pointerenter="onPointerEnter"
      @pointermove="onPointerMove"
      @pointerleave="onPointerLeave"
    >
      <div ref="sheenRef" class="pp-sheen" aria-hidden="true" />
      <div class="pp-grain" aria-hidden="true" />

      <!-- Punched Oval Slot & Corner Crosshairs -->
      <div class="pp-slot-row" aria-hidden="true">
        <span class="pp-reg left">+</span>
        <span class="pp-slot-punch" />
        <span class="pp-reg right">+</span>
      </div>

      <!-- Registration Header Band -->
      <header class="pp-top-band">
        <div class="pp-brand">
          <span class="pp-wordmark">FLUENTCAL</span>
          <span class="pp-sub pp-mono">PERSONAL ACCESS PASS</span>
        </div>
        <div class="pp-meta">
          <span class="pp-led" :class="statusTone">
            <span class="pp-led-dot" />
            <span class="pp-mono">{{ statusCode }}</span>
          </span>
          <span class="pp-serial pp-mono">NO. {{ passNumber || 'FC-01' }}</span>
        </div>
      </header>

      <div class="pp-hairline" />

      <!-- Owner Identity Block -->
      <div class="pp-identity">
        <div class="pp-avatar">
          <span>{{ initials }}</span>
          <span class="pp-nfc" aria-hidden="true" />
        </div>
        <div class="pp-id-body">
          <div class="pp-name">{{ displayName || '个人本地空间' }}</div>
          <div class="pp-role">
            <span class="pp-clearance pp-mono">OWNER</span>
            <span class="pp-role-text">{{ ownerTitle || '个人多端加密工作台' }}</span>
          </div>
          <div v-if="handle" class="pp-handle pp-mono">{{ handle }}</div>
        </div>
      </div>

      <!-- Micro Telemetry Wells -->
      <div class="pp-telemetry">
        <div class="pp-cell">
          <span class="pp-cell-k pp-mono">STATUS</span>
          <span class="pp-cell-v">{{ statusLabel }}</span>
        </div>
        <div class="pp-cell">
          <span class="pp-cell-k pp-mono">CHANNEL</span>
          <span class="pp-cell-v">{{ channelLabel }}</span>
        </div>
      </div>

      <p v-if="syncSummary" class="pp-sync-note">{{ syncSummary }}</p>

      <!-- Architectural Barcode & Protocol Strip -->
      <footer class="pp-foot" aria-hidden="true">
        <svg class="pp-barcode" viewBox="0 0 180 16" preserveAspectRatio="none">
          <rect x="0" y="0" width="3" height="16" />
          <rect x="5" y="0" width="1.5" height="16" />
          <rect x="9" y="0" width="4" height="16" />
          <rect x="16" y="0" width="2" height="16" />
          <rect x="21" y="0" width="1.5" height="16" />
          <rect x="25" y="0" width="5" height="16" />
          <rect x="33" y="0" width="2" height="16" />
          <rect x="38" y="0" width="3" height="16" />
          <rect x="44" y="0" width="1.5" height="16" />
          <rect x="48" y="0" width="4" height="16" />
          <rect x="55" y="0" width="2" height="16" />
          <rect x="61" y="0" width="3.5" height="16" />
          <rect x="67" y="0" width="1.5" height="16" />
          <rect x="72" y="0" width="5" height="16" />
          <rect x="80" y="0" width="2" height="16" />
          <rect x="85" y="0" width="1.5" height="16" />
          <rect x="90" y="0" width="4" height="16" />
          <rect x="97" y="0" width="2.5" height="16" />
          <rect x="103" y="0" width="1.5" height="16" />
          <rect x="108" y="0" width="4.5" height="16" />
          <rect x="116" y="0" width="2" height="16" />
          <rect x="121" y="0" width="3" height="16" />
          <rect x="127" y="0" width="1.5" height="16" />
          <rect x="132" y="0" width="5" height="16" />
          <rect x="140" y="0" width="2" height="16" />
          <rect x="145" y="0" width="3.5" height="16" />
          <rect x="152" y="0" width="1.5" height="16" />
          <rect x="157" y="0" width="4" height="16" />
          <rect x="164" y="0" width="2" height="16" />
          <rect x="169" y="0" width="4" height="16" />
          <rect x="176" y="0" width="3" height="16" />
        </svg>
        <div class="pp-foot-meta pp-mono">
          <span>PERSONAL CLOUD SYNC</span>
          <span>{{ protocolLabel }}</span>
        </div>
      </footer>
    </article>
  </div>
</template>

<style scoped>
.pp-wrap {
  --pp-bg: #fcfbf8;
  --pp-bg-2: #f2f0e9;
  --pp-slot-bg: #ebe9e2;
  --pp-border: rgba(28, 25, 23, 0.13);
  --pp-ink: #161618;
  --pp-ink-2: #5b5954;
  --pp-ink-muted: #8b877e;
  --pp-well: rgba(28, 25, 23, 0.045);
  --pp-well-border: rgba(28, 25, 23, 0.09);

  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 24px;
}

.pp-mono {
  font-family: ui-monospace, 'Cascadia Mono', 'SFMono-Regular', Consolas, monospace;
  letter-spacing: 0.07em;
}

/* Lanyard Stub + Swivel Metal Clasp */
.pp-hanger {
  position: absolute;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  z-index: 4;
  display: flex;
  flex-direction: column;
  align-items: center;
  pointer-events: none;
}

.pp-strap {
  width: 20px;
  height: 18px;
  border-radius: 3px 3px 0 0;
  background: linear-gradient(90deg, #14161a 0%, #2c313a 35%, #1b1e24 55%, #2a2f38 85%, #111317 100%);
  display: flex;
  justify-content: center;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.24);
}

.pp-strap-stitch {
  width: 2px;
  height: 100%;
  background: repeating-linear-gradient(
    180deg,
    var(--pp-accent) 0 4px,
    transparent 4px 8px
  );
  opacity: 0.9;
}

.pp-clasp {
  margin-top: -4px;
  filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.22));
}

/* Physical Badge Card */
.pp-card {
  position: relative;
  width: 100%;
  padding: 13px 18px 14px;
  border-radius: 20px;
  border: 1px solid var(--pp-border);
  background: linear-gradient(160deg, var(--pp-bg) 0%, var(--pp-bg-2) 100%);
  box-shadow:
    0 14px 30px rgba(10, 12, 18, 0.1),
    0 4px 10px rgba(10, 12, 18, 0.05),
    inset 0 1px 0 rgba(255, 255, 255, 0.65);
  overflow: hidden;
  contain: layout style;
  display: flex;
  flex-direction: column;
  gap: 11px;
  color: var(--pp-ink);
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease;
  will-change: transform;
}

.pp-card.tone-warn {
  border-color: rgba(245, 158, 11, 0.48);
}

.pp-card.tone-err {
  border-color: rgba(239, 68, 68, 0.5);
}

.pp-sheen {
  position: absolute;
  inset: -35%;
  pointer-events: none;
  will-change: transform;
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
  background: radial-gradient(
    circle at 50% 34%,
    rgba(255, 255, 255, 0.22) 0%,
    color-mix(in srgb, var(--pp-accent) 9%, transparent) 36%,
    transparent 65%
  );
}

.pp-grain {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0.028;
  background-image: repeating-linear-gradient(
    135deg,
    currentColor 0,
    currentColor 1px,
    transparent 1px,
    transparent 4px
  );
}

.pp-slot-row {
  position: relative;
  height: 15px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.pp-slot-punch {
  width: 50px;
  height: 10px;
  border-radius: 999px;
  background: var(--pp-slot-bg);
  border: 1px solid var(--pp-border);
  box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.22);
}

.pp-reg {
  position: absolute;
  top: -1px;
  font-size: 10.5px;
  color: var(--pp-ink-muted);
  opacity: 0.55;
  font-family: ui-monospace, monospace;
}
.pp-reg.left { left: 0; }
.pp-reg.right { right: 0; }

.pp-top-band {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.pp-brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pp-wordmark {
  font-family: var(--font-display, inherit);
  font-size: 16.5px;
  font-weight: 900;
  letter-spacing: -0.04em;
  line-height: 1;
}

.pp-sub {
  font-size: 8.5px;
  font-weight: 700;
  color: var(--pp-ink-muted);
}

.pp-meta {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
}

.pp-led {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--pp-well);
  border: 1px solid var(--pp-well-border);
  font-size: 8.5px;
  font-weight: 760;
  color: var(--pp-ink-2);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.pp-led-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
}

.pp-led.ok {
  color: #0d8c6d;
  background: rgba(16, 163, 127, 0.13);
  border-color: rgba(16, 163, 127, 0.34);
}
.pp-led.warn {
  color: #b45309;
  background: rgba(245, 158, 11, 0.16);
  border-color: rgba(245, 158, 11, 0.42);
}
.pp-led.err {
  color: #dc2626;
  background: rgba(239, 68, 68, 0.13);
  border-color: rgba(239, 68, 68, 0.38);
}
.pp-led.busy {
  color: #0284c7;
  background: rgba(14, 165, 233, 0.13);
  border-color: rgba(14, 165, 233, 0.35);
}

.pp-serial {
  font-size: 9px;
  font-weight: 700;
  color: var(--pp-ink-muted);
}

.pp-hairline {
  height: 1px;
  background: var(--pp-border);
}

.pp-identity {
  display: flex;
  align-items: center;
  gap: 12px;
}

.pp-avatar {
  position: relative;
  flex: none;
  width: 46px;
  height: 46px;
  border-radius: 13px;
  background: linear-gradient(
    140deg,
    var(--pp-accent) 0%,
    color-mix(in srgb, var(--pp-accent) 68%, #0a4f40) 100%
  );
  color: #ffffff;
  display: grid;
  place-items: center;
  font-family: var(--font-display, inherit);
  font-size: 16.5px;
  font-weight: 860;
  box-shadow: 0 7px 16px color-mix(in srgb, var(--pp-accent) 30%, transparent);
}

.pp-nfc {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 13px;
  height: 13px;
  border-radius: 999px;
  background: var(--pp-bg);
  border: 2px solid var(--pp-accent);
}

.pp-id-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.pp-name {
  font-family: var(--font-display, inherit);
  font-size: 17px;
  font-weight: 820;
  letter-spacing: -0.025em;
  line-height: 1.15;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pp-role {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pp-clearance {
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--pp-accent) 14%, transparent);
  color: var(--pp-accent);
  font-size: 9px;
  font-weight: 800;
}

.pp-role-text {
  font-size: 11px;
  font-weight: 560;
  color: var(--pp-ink-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pp-handle {
  font-size: 10.5px;
  color: var(--pp-ink-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pp-telemetry {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}

.pp-cell {
  padding: 7px 9px;
  border-radius: 10px;
  background: var(--pp-well);
  border: 1px solid var(--pp-well-border);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.pp-cell-k {
  font-size: 8.5px;
  font-weight: 700;
  color: var(--pp-ink-muted);
}

.pp-cell-v {
  font-size: 11.5px;
  font-weight: 650;
  color: var(--pp-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pp-sync-note {
  margin: 0;
  font-size: 11px;
  color: var(--pp-ink-2);
  line-height: 1.45;
}

.pp-foot {
  margin-top: 1px;
  padding-top: 9px;
  border-top: 1px dashed var(--pp-border);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.pp-barcode {
  width: 100%;
  height: 15px;
  fill: var(--pp-ink);
  opacity: 0.68;
}

.pp-foot-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 8px;
  font-weight: 700;
  color: var(--pp-ink-muted);
}

.pp-wrap.compact {
  padding-top: 18px;
}

.pp-wrap.compact .pp-strap {
  height: 13px;
}

.pp-wrap.compact .pp-card {
  padding: 11px 14px 12px;
  border-radius: 18px;
  gap: 9px;
}

.pp-wrap.compact .pp-name {
  font-size: 15.5px;
}
</style>

<style>
html[data-ws-theme='dark'] .pp-wrap,
html[data-theme='dark'] .pp-wrap {
  --pp-bg: #181a21;
  --pp-bg-2: #111318;
  --pp-slot-bg: #0c0d11;
  --pp-border: rgba(255, 255, 255, 0.13);
  --pp-ink: #f4f3ef;
  --pp-ink-2: #a5a39c;
  --pp-ink-muted: #6f6d68;
  --pp-well: rgba(255, 255, 255, 0.055);
  --pp-well-border: rgba(255, 255, 255, 0.1);
}

html[data-ws-theme='dark'] .pp-wrap .pp-card,
html[data-theme='dark'] .pp-wrap .pp-card {
  box-shadow:
    0 18px 36px rgba(0, 0, 0, 0.48),
    0 4px 14px rgba(0, 0, 0, 0.3),
    inset 0 1px 0 rgba(255, 255, 255, 0.09);
}

html[data-ws-theme='dark'] .pp-wrap .pp-sheen,
html[data-theme='dark'] .pp-wrap .pp-sheen {
  background: radial-gradient(
    circle at 50% 34%,
    rgba(255, 255, 255, 0.08) 0%,
    color-mix(in srgb, var(--pp-accent) 14%, transparent) 38%,
    transparent 66%
  );
}

html[data-ws-theme='dark'] .pp-wrap .pp-led.ok,
html[data-theme='dark'] .pp-wrap .pp-led.ok { color: #34d399; }
html[data-ws-theme='dark'] .pp-wrap .pp-led.warn,
html[data-theme='dark'] .pp-wrap .pp-led.warn { color: #fbbf24; }
html[data-ws-theme='dark'] .pp-wrap .pp-led.err,
html[data-theme='dark'] .pp-wrap .pp-led.err { color: #f87171; }
html[data-ws-theme='dark'] .pp-wrap .pp-led.busy,
html[data-theme='dark'] .pp-wrap .pp-led.busy { color: #38bdf8; }
</style>
