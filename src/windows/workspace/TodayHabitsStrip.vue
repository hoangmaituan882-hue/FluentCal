<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { FIcon, showMenu, type MenuItem } from '@/fluent';
import type { ISODate } from '@/types';
import { parts, weekday, WEEKDAY_SHORT } from '@/lib/date';
import {
  buildHabitDayStrip,
  computeAllHabitsStreak,
  evaluateHabitWindow,
  formatClockHHMM,
  getHabitIcon,
  HABIT_TIME_META,
  isHabitTask,
  resolveHabit,
  stepCountHabit,
  toggleCheckHabit,
  toggleQuitRelapse,
  toggleSkipHabit,
  type ResolvedHabit,
} from '@/lib/habits';
import { saveTask } from '@/lib/tasks';
import { now } from '@/composables/now';
import { doc, taskList } from '@/stores/doc';
import { notify } from '../desk/state';
import HabitPieDial from './HabitPieDial.vue';
import HabitStreakFlame from './HabitStreakFlame.vue';
import NumberPop from './NumberPop.vue';

const props = withDefaults(
  defineProps<{
    date: ISODate;
    compact?: boolean;
  }>(),
  {
    compact: false,
  },
);

const emit = defineEmits<{
  openHabits: [];
}>();

const weekStart = computed<0 | 1>(() => doc.settings.calendar.weekStart);
const activeDate = ref<ISODate>(props.date);
const expandedAll = ref(false);
const hoveredHabitId = ref<string | null>(null);
const statusAnnouncement = ref('');

watch(
  () => props.date,
  (next) => {
    activeDate.value = next;
  },
);

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

// Live minute clock for fixed time-window habits
function readNowMin(): number {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}
const nowMin = ref<number>(readNowMin());
let clockTimer: ReturnType<typeof setInterval> | null = null;
let climaxTimer: ReturnType<typeof setTimeout> | null = null;

onMounted(() => {
  clockTimer = setInterval(() => {
    nowMin.value = readNowMin();
  }, 30_000);
});

onBeforeUnmount(() => {
  if (clockTimer) clearInterval(clockTimer);
  if (climaxTimer) clearTimeout(climaxTimer);
});

const rawHabitTasks = computed(() =>
  taskList.value
    .filter(isHabitTask)
    .filter((t) => !t.habit.archived)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt),
);

const habits = computed<ResolvedHabit[]>(() =>
  rawHabitTasks.value.map((t) => resolveHabit(t, activeDate.value, now.value, weekStart.value)),
);

const isViewingToday = computed(() => activeDate.value === now.value);

const windowMap = computed(() => {
  const map = new Map<string, ReturnType<typeof evaluateHabitWindow>>();
  if (!isViewingToday.value) return map;
  for (const h of habits.value) {
    if (h.meta.windowStart) {
      map.set(h.task.id, evaluateHabitWindow(h.meta, h.day, nowMin.value, now.value));
    }
  }
  return map;
});

const summary = computed(() => {
  let done = 0;
  let active = 0;
  for (const h of habits.value) {
    if (h.day.state === 'skip') continue;
    active++;
    if (h.day.state === 'done') done++;
  }
  return {
    done,
    active,
    allDone: active > 0 && done >= active,
  };
});

// 280ms Climax Choreography: let final pie slice fill first, then morph circle + ignite flame + roll streak + swap title.
const settledAllDone = ref(summary.value.allDone);

watch(
  () => [summary.value.allDone, activeDate.value] as const,
  ([allDone, date], prev) => {
    if (climaxTimer) {
      clearTimeout(climaxTimer);
      climaxTimer = null;
    }
    const dateChanged = prev && prev[1] !== date;
    if (!allDone) {
      // Unchecking reverses immediately (0ms delay)
      settledAllDone.value = false;
      return;
    }
    if (dateChanged || prefersReducedMotion()) {
      settledAllDone.value = true;
      return;
    }
    climaxTimer = setTimeout(() => {
      settledAllDone.value = true;
      climaxTimer = null;
    }, 280);
  },
  { immediate: true },
);

const weekStrip = computed(() =>
  buildHabitDayStrip(rawHabitTasks.value, activeDate.value, now.value, weekStart.value, 'week'),
);

const streakInfo = computed(() => computeAllHabitsStreak(rawHabitTasks.value, now.value));

const streakIgnited = computed(() =>
  isViewingToday.value ? settledAllDone.value : streakInfo.value.todayAllDone,
);

const displayStreak = computed(() => {
  if (isViewingToday.value && streakInfo.value.todayAllDone && !settledAllDone.value) {
    // Hold pre-today streak during the 280ms climax pause, then roll +1 in unison with flame ignition
    return streakInfo.value.beforeToday;
  }
  return streakInfo.value.streak;
});

const doneNumDir = ref<'up' | 'down'>('up');
watch(
  () => summary.value.done,
  (next, prev) => {
    doneNumDir.value = next >= prev ? 'up' : 'down';
  },
);

const headerTitle = computed(() => {
  if (settledAllDone.value) return '全部达成';
  if (isViewingToday.value) return '今日习惯';
  const [, m, d] = parts(activeDate.value);
  return `${m}月${d}日`;
});

const headerDateLabel = computed(() => {
  const [, m, d] = parts(activeDate.value);
  return `${m}月${d}日 周${WEEKDAY_SHORT[weekday(activeDate.value)]}`;
});

// Active vs Done split inside a single flat FLIP TransitionGroup (preserves DOM identity as rows glide across the divider)
const incompleteHabits = computed<ResolvedHabit[]>(() => {
  const list = habits.value.filter((h) => h.day.state !== 'done' && h.day.state !== 'skip');
  if (!isViewingToday.value) return list;
  return [...list].sort((a, b) => {
    const aLive = windowMap.value.get(a.task.id)?.phase === 'active' ? 0 : 1;
    const bLive = windowMap.value.get(b.task.id)?.phase === 'active' ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;
    return a.task.order - b.task.order || a.task.createdAt - b.task.createdAt;
  });
});

const doneHabits = computed<ResolvedHabit[]>(() =>
  habits.value.filter((h) => h.day.state === 'done' || h.day.state === 'skip'),
);

const maxVisible = computed(() => (props.compact ? 5 : 6));
const totalHidden = computed(() =>
  expandedAll.value ? 0 : Math.max(0, habits.value.length - maxVisible.value),
);

type FlowItem =
  | { kind: 'habit'; key: string; habit: ResolvedHabit; isDone: boolean; isFocal: boolean }
  | { kind: 'divider'; key: '__done_divider__'; count: number };

const flowItems = computed<FlowItem[]>(() => {
  const limit = expandedAll.value ? habits.value.length : maxVisible.value;
  const inc = incompleteHabits.value.slice(0, limit);
  const rem = Math.max(0, limit - inc.length);
  const doneSlice = doneHabits.value.slice(0, rem);

  const items: FlowItem[] = [];
  const hoveredIncomplete = hoveredHabitId.value
    ? inc.some((h) => h.task.id === hoveredHabitId.value)
    : false;

  inc.forEach((h, idx) => {
    const isFocal = hoveredIncomplete ? hoveredHabitId.value === h.task.id : idx === 0;
    items.push({
      kind: 'habit',
      key: h.task.id,
      habit: h,
      isDone: false,
      isFocal,
    });
  });

  if (doneSlice.length > 0) {
    items.push({
      kind: 'divider',
      key: '__done_divider__',
      count: doneHabits.value.length,
    });
    for (const h of doneSlice) {
      items.push({
        kind: 'habit',
        key: h.task.id,
        habit: h,
        isDone: true,
        isFocal: false,
      });
    }
  }

  return items;
});

function rowSubtitle(h: ResolvedHabit): string {
  if (h.day.state === 'skip') return '已请假';
  const win = isViewingToday.value ? windowMap.value.get(h.task.id) : undefined;
  if (win) {
    if (win.phase === 'active') return `剩 ${win.primaryReadout}`;
    if (win.phase === 'done' && win.doneTime) return win.doneTime;
    if (win.phase === 'upcoming') return `${h.meta.windowStart}`;
  }
  if (h.meta.kind === 'count') {
    const unit = h.meta.unit?.trim() ? ` ${h.meta.unit.trim()}` : '';
    if (h.day.value > 0 && h.day.state !== 'done') {
      return `${h.day.value}/${h.meta.target}${unit}`;
    }
    return `${h.meta.target}${unit}`;
  }
  if (h.meta.kind === 'quit') {
    return h.day.state === 'relapse' ? '当日破戒' : `稳住 ${h.currentStreak} 天`;
  }
  return HABIT_TIME_META[h.meta.timeOfDay]?.label ?? '全天';
}

function selectStripDay(iso: ISODate, isFuture: boolean) {
  if (isFuture) return;
  activeDate.value = iso;
}

const COUNT_RING_R = 10.2;
const COUNT_RING_C = 2 * Math.PI * COUNT_RING_R;

function countRingOffset(ratio: number): number {
  return COUNT_RING_C * (1 - Math.max(0, Math.min(1, ratio)));
}

async function onQuickTap(h: ResolvedHabit) {
  if (activeDate.value > now.value) return;
  const clock = activeDate.value === now.value ? formatClockHHMM() : undefined;
  let next = h.meta;
  if (h.meta.kind === 'check') {
    next = toggleCheckHabit(h.meta, activeDate.value, clock);
  } else if (h.meta.kind === 'count') {
    if (h.day.state === 'done') {
      // Reversible toggle when clicking a completed count habit inside Done section
      next = stepCountHabit(h.meta, activeDate.value, -(h.meta.step ?? 1));
    } else {
      next = stepCountHabit(h.meta, activeDate.value, undefined, clock);
    }
  } else {
    next = toggleQuitRelapse(h.meta, activeDate.value);
  }
  await saveTask({ ...h.task, habitOnly: true, habit: next });
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(8);
    } catch {
      /* ignore unsupported */
    }
  }
  const nowDone = h.day.state !== 'done';
  statusAnnouncement.value = `${h.task.title} ${nowDone ? '已完成' : '已取消完成'}`;
}

async function onCountDecrement(h: ResolvedHabit) {
  if (activeDate.value > now.value || h.day.value <= 0) return;
  const next = stepCountHabit(h.meta, activeDate.value, -(h.meta.step ?? 1));
  await saveTask({ ...h.task, habitOnly: true, habit: next });
}

async function onQuickSkip(h: ResolvedHabit) {
  if (activeDate.value > now.value) return;
  const next = toggleSkipHabit(h.meta, activeDate.value);
  await saveTask({ ...h.task, habitOnly: true, habit: next });
  notify(
    next.logs?.[activeDate.value] === 'skip'
      ? `「${h.task.title}」已标请假`
      : `已取消「${h.task.title}」请假`,
    true,
  );
}

function openStripMenu(h: ResolvedHabit, e: MouseEvent) {
  if (activeDate.value > now.value) return;
  const primaryLabel =
    h.meta.kind === 'check'
      ? h.day.state === 'done'
        ? '取消当日打卡'
        : '打卡完成'
      : h.meta.kind === 'count'
        ? `增加 +${h.meta.step ?? 1}${h.meta.unit || ''}`
        : h.day.state === 'relapse'
          ? '恢复当日稳住'
          : '记录当日破戒';

  const items: MenuItem[] = [
    {
      label: primaryLabel,
      icon: 'completed',
      action: () => void onQuickTap(h),
    },
    ...(h.meta.kind === 'count' && h.day.value > 0
      ? [
          {
            label: `减少 -${h.meta.step ?? 1}${h.meta.unit || ''}`,
            icon: 'undo' as const,
            action: () => void onCountDecrement(h),
          },
        ]
      : []),
    {
      label: h.day.state === 'skip' ? '取消当日请假' : '标记当日请假',
      icon: 'calendar',
      action: () => void onQuickSkip(h),
    },
    { separator: true },
    {
      label: '打开每日习惯管理',
      icon: 'chevronRight',
      action: () => emit('openHabits'),
    },
  ];

  void showMenu(items, { x: e.clientX, y: e.clientY });
}
</script>

<template>
  <section
    v-if="habits.length"
    class="ths-card"
    :class="{ compact, 'all-done': settledAllDone }"
    aria-label="今日习惯"
  >
    <p class="ths-sr-only" role="status">{{ statusAnnouncement }}</p>

    <!-- Header: Dual-Axis Glanceability (State & Live Ratio Left | Ignitable Streak Right) -->
    <header class="ths-head">
      <button type="button" class="ths-head-left" @click="emit('openHabits')">
        <div class="ths-title-slot">
          <Transition name="ths-title-swap" mode="out-in">
            <h2 :key="headerTitle" class="ths-title">{{ headerTitle }}</h2>
          </Transition>
          <FIcon name="chevronRight" :size="12" class="ths-title-arrow" />
        </div>
        <div class="ths-meta tabular">
          <span>{{ headerDateLabel }}</span>
          <span class="ths-dot">·</span>
          <span class="ths-ratio">
            <NumberPop :value="summary.done" :direction="doneNumDir" /> / {{ summary.active }}
          </span>
        </div>
      </button>

      <HabitStreakFlame
        :streak="displayStreak"
        :ignited="streakIgnited"
        :compact="compact"
      />
    </header>

    <!-- 7-Day Segmented Pie Strip (M T W T F S S) -->
    <div class="ths-week" role="radiogroup" aria-label="本周习惯进度">
      <button
        v-for="d in weekStrip"
        :key="d.iso"
        type="button"
        role="radio"
        class="ths-day"
        :class="{
          active: d.iso === activeDate,
          today: d.isToday,
          future: d.isFuture,
        }"
        :aria-checked="d.iso === activeDate ? 'true' : 'false'"
        :aria-label="`${d.iso}，已完成 ${d.doneCount} / ${d.activeCount}`"
        :disabled="d.isFuture"
        @click="selectStripDay(d.iso, d.isFuture)"
      >
        <span class="ths-day-wk">{{ d.wk }}</span>
        <HabitPieDial
          :done="d.doneCount"
          :total="d.activeCount"
          :size="compact ? 30 : 34"
          :focused="d.iso === activeDate"
          :is-future="d.isFuture"
          :settled-all-done="d.iso === activeDate ? settledAllDone : d.allDone"
        />
      </button>
    </div>

    <!-- Single-Column Breathable FLIP List (Active -> Done (N)) -->
    <TransitionGroup name="ths-flow" tag="div" class="ths-list">
      <template v-for="item in flowItems" :key="item.key">
        <!-- Quiet Done (N) Divider -->
        <div v-if="item.kind === 'divider'" class="ths-done-sep">
          <span class="ths-done-label tabular">已完成 ({{ item.count }})</span>
        </div>

        <!-- Habit Row -->
        <div
          v-else
          class="ths-row"
          :class="{
            done: item.isDone,
            focal: item.isFocal,
            skip: item.habit.day.state === 'skip',
            relapse: item.habit.day.state === 'relapse',
          }"
          role="button"
          tabindex="0"
          :aria-label="`${item.habit.task.title}，${rowSubtitle(item.habit)}`"
          @pointerenter="hoveredHabitId = item.habit.task.id"
          @pointerleave="hoveredHabitId === item.habit.task.id && (hoveredHabitId = null)"
          @click="onQuickTap(item.habit)"
          @keydown.enter.prevent="onQuickTap(item.habit)"
          @keydown.space.prevent="onQuickTap(item.habit)"
          @contextmenu.prevent="openStripMenu(item.habit, $event)"
        >
          <!-- Leading Minimal Icon Disc (Solid Emerald for Focal Row, Bare Line for Others, Soft Sage for Done) -->
          <span class="ths-icon-disc" aria-hidden="true">
            <svg
              class="ths-icon-svg"
              viewBox="0 0 24 24"
              :fill="getHabitIcon(item.habit.meta.iconKey).stroke ? 'none' : 'currentColor'"
              :stroke="getHabitIcon(item.habit.meta.iconKey).stroke ? 'currentColor' : 'none'"
              :stroke-width="getHabitIcon(item.habit.meta.iconKey).stroke ? 2 : 0"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path
                v-for="(p, pi) in getHabitIcon(item.habit.meta.iconKey).paths"
                :key="pi"
                :d="p"
              />
            </svg>
          </span>

          <!-- Title & Ultra-Concise Subtitle -->
          <div class="ths-row-copy">
            <strong class="ths-row-title">{{ item.habit.task.title }}</strong>
            <span class="ths-row-sub tabular">{{ rowSubtitle(item.habit) }}</span>
          </div>

          <!-- Discreet Minus Button on Hover for Partial Count Habits -->
          <button
            v-if="item.habit.meta.kind === 'count' && item.habit.day.value > 0 && !item.isDone"
            type="button"
            class="ths-minus-btn"
            aria-label="减少计数"
            @click.stop="onCountDecrement(item.habit)"
          >
            −
          </button>

          <!-- Signature Right Circular Check Control with Hover Halo -->
          <span
            class="ths-check-wrap"
            :class="{
              checked: item.isDone && item.habit.day.state !== 'skip',
              skipped: item.habit.day.state === 'skip',
              partial: !item.isDone && item.habit.meta.kind === 'count' && item.habit.day.value > 0,
            }"
            aria-hidden="true"
          >
            <svg
              v-if="!item.isDone && item.habit.meta.kind === 'count' && item.habit.day.value > 0"
              class="ths-count-arc"
              viewBox="0 0 24 24"
              fill="none"
            >
              <circle
                class="ths-count-arc-fill"
                cx="12"
                cy="12"
                :r="COUNT_RING_R"
                :stroke-dasharray="COUNT_RING_C"
                :stroke-dashoffset="countRingOffset(item.habit.day.ratio)"
                transform="rotate(-90 12 12)"
              />
            </svg>

            <svg class="ths-chk-svg" viewBox="0 0 14 14" fill="none">
              <path
                class="ths-chk-path"
                d="M3.1 7.3 5.8 10 11 4.3"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </span>
        </div>
      </template>
    </TransitionGroup>

    <!-- Minimal Overflow Trigger Only When > maxVisible Habits Exist -->
    <button
      v-if="totalHidden > 0 || (expandedAll && habits.length > maxVisible)"
      type="button"
      class="ths-more-btn"
      @click="expandedAll = !expandedAll"
    >
      {{ expandedAll ? '收起' : `展开其余 ${totalHidden} 项` }}
    </button>
  </section>
</template>

<style scoped>
.ths-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.ths-card {
  --ths-emerald: #108a47;
  --ths-emerald-soft: rgba(16, 138, 71, 0.11);
  --ths-emerald-halo: rgba(16, 138, 71, 0.15);
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 20px 14px;
  border-radius: 20px;
  background: var(--ws-card-bg, #ffffff);
  border: 1px solid var(--ws-hairline, rgba(15, 23, 42, 0.065));
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.03),
    0 6px 20px rgba(15, 23, 42, 0.035);
  transition: border-color 220ms ease, box-shadow 240ms ease;
}

.ths-card.compact {
  padding: 15px 15px 12px;
  gap: 12px;
  border-radius: 18px;
}

.ths-card.compact .ths-row {
  min-height: 46px;
}

/* ── Header ── */
.ths-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.ths-head-left {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  min-width: 0;
}

.ths-title-slot {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ths-title {
  margin: 0;
  font-size: 16px;
  font-weight: 660;
  line-height: 1.25;
  letter-spacing: -0.02em;
  color: var(--ws-ink, #18181b);
}

.ths-title-arrow {
  color: var(--ws-muted, #8e8e93);
  opacity: 0;
  transform: translateX(-3px);
  transition: opacity 150ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.ths-head-left:hover .ths-title-arrow {
  opacity: 0.72;
  transform: translateX(0);
}

.ths-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 450;
  line-height: 1.3;
  color: var(--ws-muted, #8e8e93);
}

.ths-dot {
  opacity: 0.6;
}

.ths-ratio {
  display: inline-flex;
  align-items: baseline;
  gap: 1px;
}

/* Symmetric Text Swap (transitions-polish: 150ms, 4px, 2px blur) */
.ths-title-swap-enter-active,
.ths-title-swap-leave-active {
  transition:
    opacity 150ms ease-in-out,
    transform 150ms ease-in-out,
    filter 150ms ease-in-out;
}

.ths-title-swap-enter-from {
  opacity: 0;
  transform: translateY(4px);
  filter: blur(2px);
}

.ths-title-swap-leave-to {
  opacity: 0;
  transform: translateY(-4px);
  filter: blur(2px);
}

/* ── 7-Day Segmented Pie Strip ── */
.ths-week {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 4px;
  padding: 2px 0 4px;
}

.ths-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 2px 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  user-select: none;
  transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.ths-day:not(:disabled):hover {
  transform: translateY(-1px);
}

.ths-day:not(:disabled):active {
  transform: scale(0.94);
}

.ths-day.future {
  cursor: default;
}

.ths-day-wk {
  font-size: 11px;
  font-weight: 520;
  line-height: 1;
  color: var(--ws-muted, #8e8e93);
  transition: color 160ms ease, font-weight 160ms ease;
}

.ths-day.active .ths-day-wk {
  color: var(--ws-ink, #18181b);
  font-weight: 700;
}

.ths-day.future .ths-day-wk {
  opacity: 0.45;
}

/* ── Unified FLIP Habit List ── */
.ths-list {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ths-done-sep {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 4px 4px;
  margin-top: 2px;
  border-top: 1px solid rgba(15, 23, 42, 0.055);
}

.ths-list > .ths-done-sep:first-child {
  margin-top: 0;
  padding-top: 8px;
}

.ths-done-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ws-muted, #9ca3af);
  letter-spacing: 0.01em;
}

.ths-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 7px 6px;
  margin: 0 -6px;
  border-radius: 12px;
  cursor: pointer;
  user-select: none;
  transition:
    background-color 160ms ease,
    opacity 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.ths-row:hover {
  background: rgba(15, 23, 42, 0.028);
}

.ths-row:focus-visible {
  outline: 2px solid var(--ths-emerald);
  outline-offset: -1px;
}

/* Leading Icon Disc */
.ths-icon-disc {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  flex: none;
  background: transparent;
  color: var(--ws-ink, #27272a);
  transition:
    background-color 240ms cubic-bezier(0.22, 1, 0.36, 1),
    color 220ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 240ms cubic-bezier(0.34, 1.36, 0.64, 1);
}

.ths-row.focal:not(.done) .ths-icon-disc {
  background: var(--ths-emerald);
  color: #ffffff;
}

.ths-row.done .ths-icon-disc {
  background: var(--ths-emerald-soft);
  color: var(--ths-emerald);
}

.ths-row.relapse .ths-icon-disc {
  background: rgba(245, 158, 11, 0.14);
  color: #d97706;
}

.ths-icon-svg {
  width: 16px;
  height: 16px;
  display: block;
}

/* Row Copy */
.ths-row-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.ths-row-title {
  font-size: 13.5px;
  font-weight: 560;
  line-height: 1.3;
  color: var(--ws-ink, #18181b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 220ms ease;
}

.ths-row.done .ths-row-title {
  color: #8e8e93;
  font-weight: 480;
}

.ths-row-sub {
  font-size: 11.5px;
  font-weight: 430;
  line-height: 1.3;
  color: #9ca3af;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ths-row.done .ths-row-sub {
  color: #b0b3b8;
}

/* Quiet Hover Decrement for Count Habits */
.ths-minus-btn {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 0;
  background: rgba(15, 23, 42, 0.06);
  color: var(--ws-muted, #71717a);
  font-size: 13px;
  line-height: 1;
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  opacity: 0;
  transform: scale(0.88);
  transition:
    opacity 150ms ease,
    transform 180ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 140ms ease;
}

.ths-row:hover .ths-minus-btn,
.ths-minus-btn:focus-visible {
  opacity: 1;
  transform: scale(1);
}

.ths-minus-btn:hover {
  background: rgba(15, 23, 42, 0.12);
  color: var(--ws-ink, #18181b);
}

/* Signature Right Circular Check Button + Hover Halo */
.ths-check-wrap {
  position: relative;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 1.6px solid #d4d4d8;
  background: transparent;
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  margin-right: 2px;
  transition:
    background-color 180ms cubic-bezier(0.22, 1, 0.36, 1),
    border-color 180ms cubic-bezier(0.22, 1, 0.36, 1),
    box-shadow 200ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 220ms cubic-bezier(0.34, 1.36, 0.64, 1);
}

.ths-row:hover .ths-check-wrap:not(.checked):not(.skipped) {
  border-color: var(--ths-emerald);
  background: var(--ths-emerald);
  box-shadow: 0 0 0 5px var(--ths-emerald-halo);
}

.ths-row:active .ths-check-wrap {
  transform: scale(0.86);
}

.ths-check-wrap.checked {
  border-color: var(--ths-emerald);
  background: var(--ths-emerald);
}

.ths-row:hover .ths-check-wrap.checked {
  box-shadow: 0 0 0 5px var(--ths-emerald-halo);
}

.ths-check-wrap.skipped {
  border-color: transparent;
  background: rgba(156, 163, 175, 0.25);
  color: #71717a;
}

.ths-check-wrap.partial {
  border-color: rgba(16, 138, 71, 0.28);
}

.ths-count-arc {
  position: absolute;
  inset: -2px;
  width: calc(100% + 4px);
  height: calc(100% + 4px);
  pointer-events: none;
}

.ths-count-arc-fill {
  stroke: var(--ths-emerald);
  stroke-width: 2;
  stroke-linecap: round;
  transition: stroke-dashoffset 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.ths-chk-svg {
  width: 12px;
  height: 12px;
  display: block;
}

.ths-chk-path {
  stroke-dasharray: 16;
  stroke-dashoffset: 16;
  transition: stroke-dashoffset 150ms cubic-bezier(0.22, 1, 0.36, 1);
}

/* Preview checkmark smoothly draws in on hover (matching video 00:00 & 00:01!) */
.ths-row:hover .ths-check-wrap:not(.checked):not(.skipped) .ths-chk-path {
  stroke-dashoffset: 0;
  opacity: 0.92;
  transition: stroke-dashoffset 200ms cubic-bezier(0.22, 1, 0.36, 1) 40ms;
}

.ths-check-wrap.checked .ths-chk-path {
  stroke-dashoffset: 0;
  transition: stroke-dashoffset 260ms cubic-bezier(0.22, 1, 0.36, 1) 50ms;
}

/* FLIP TransitionGroup Smooth Glide */
.ths-flow-move {
  transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1);
}

.ths-flow-enter-active {
  transition:
    opacity 220ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 260ms cubic-bezier(0.22, 1, 0.36, 1);
}

.ths-flow-leave-active {
  position: absolute;
  left: 0;
  right: 0;
  pointer-events: none;
  transition:
    opacity 160ms ease,
    transform 180ms ease;
}

.ths-flow-enter-from,
.ths-flow-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

.ths-more-btn {
  align-self: center;
  padding: 4px 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ws-muted, #8e8e93);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.ths-more-btn:hover {
  background: rgba(15, 23, 42, 0.05);
  color: var(--ws-ink, #18181b);
}

@media (prefers-reduced-motion: reduce) {
  .ths-flow-move,
  .ths-flow-enter-active,
  .ths-flow-leave-active,
  .ths-title-swap-enter-active,
  .ths-title-swap-leave-active,
  .ths-icon-disc,
  .ths-check-wrap,
  .ths-chk-path,
  .ths-count-arc-fill {
    animation: none !important;
    transition: none !important;
  }
}
</style>

<style>
html[data-ws-theme='dark'] .ths-card {
  --ths-emerald: #17a354;
  --ths-emerald-soft: rgba(23, 163, 84, 0.16);
  --ths-emerald-halo: rgba(23, 163, 84, 0.22);
  background: var(--ws-card-bg, #1b1c20);
  border-color: rgba(255, 255, 255, 0.08);
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.26);
}

html[data-ws-theme='dark'] .ths-done-sep {
  border-top-color: rgba(255, 255, 255, 0.075);
}

html[data-ws-theme='dark'] .ths-row:hover {
  background: rgba(255, 255, 255, 0.04);
}

html[data-ws-theme='dark'] .ths-row.done .ths-row-title {
  color: rgba(255, 255, 255, 0.44);
}

html[data-ws-theme='dark'] .ths-row-sub {
  color: rgba(255, 255, 255, 0.45);
}

html[data-ws-theme='dark'] .ths-row.done .ths-row-sub {
  color: rgba(255, 255, 255, 0.30);
}

html[data-ws-theme='dark'] .ths-check-wrap:not(.checked):not(.skipped) {
  border-color: rgba(255, 255, 255, 0.24);
}

html[data-ws-theme='dark'] .ths-minus-btn {
  background: rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.65);
}
</style>
