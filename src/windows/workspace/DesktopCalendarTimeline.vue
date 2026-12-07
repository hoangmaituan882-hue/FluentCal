<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { FIcon, showMenu, taskColor, type MenuItem } from '@/fluent';
import type { ISODate, Task } from '@/types';
import {
  addDays,
  diffDays,
  formatFriendly,
  formatMD,
  isoWeek,
  parts,
  startOfMonth,
  startOfWeek,
  weekday,
  WEEKDAY_SHORT,
} from '@/lib/date';
import { displayInfo as dayInfo } from '@/lib/lunar';
import {
  clampMinutes,
  computeCreateRange,
  DAY_MINUTES,
  DEFAULT_DURATION,
  floorMinutes,
  formatDurationLabel,
  formatMinToHHMM,
  formatRangeLabel,
  layoutDayEvents,
  MIN_DURATION,
  parseTimeMin,
  snapMinutes,
  type DayLayoutItem,
} from '@/lib/dayLayout';
import {
  buildDateBuffer,
  clamp,
  classifyPinchAxis,
  expApproach,
  formatCalicoDuration,
  type PinchAxis,
} from '@/lib/calicoTimeline';
import {
  clusterColors,
  clusterDayEvents,
  findNowOrNext,
  type CompactEventInput,
  type ZoomDays,
} from '@/lib/compactTimeline';
import {
  DESKTOP_DAY_PRESETS,
  DESKTOP_DEFAULT_DAYS,
  DESKTOP_DEFAULT_HOUR_H,
  DESKTOP_DENSITY_PRESETS,
  DESKTOP_MAX_DAYS,
  DESKTOP_MAX_HOUR_H,
  DESKTOP_MIN_DAYS,
  DESKTOP_MIN_HOUR_H,
  computeAnchoredHorizontalZoom,
  computeAnchoredScrollTop,
  computeDesktopPinchedDays,
  computeDesktopPinchedHourHeight,
  computeReleaseDaySnap,
  computeWheelDays,
  computeWheelHourHeight,
  consumeDayPanShift,
  desktopHeaderTier,
  desktopHourLabelStep,
  layoutAllDayStrip,
  normalizeWheelDelta,
  shouldClusterDesktop,
  showDesktopFineTicks,
  snapDesktopDays,
  type AllDayStripBar,
} from '@/lib/desktopTimelineZoom';
import { barLabel } from '@/lib/bar';
import { occurrences, type Occurrence } from '@/lib/recur';
import { saveTask, setDayMark, setOccurrenceDone } from '@/lib/tasks';
import { doc, storeState } from '@/stores/doc';
import { isDark } from '@/composables/theme';
import { now } from '@/composables/now';
import type { SpotlightVisualState } from '@/lib/filter';
import { chipMenu, colorSwatches, removeTask } from '../desk/menus';
import {
  clusterSpotlightStateOf,
  goToday,
  openEditor,
  setPendingDraft,
  shownTasks,
  spotlightStateOf,
  ui,
  updatePendingDraftFromTimeline,
} from '../desk/state';
import { dropTaskToDate, getDraggedTaskId, hasTaskDragPayload, workspaceDrag } from './workspaceDrag';
import TaskCheckButton from './TaskCheckButton.vue';

const props = defineProps<{
  calView: 'day' | 'multiday';
}>();

const emit = defineEmits<{
  syncCalView: [view: 'day' | 'multiday'];
  openTask: [taskId: string, date?: ISODate];
}>();

// ---------------------------------------------------------------- Persistence & Constants

const DAYS_KEY = 'fluentcal.desktop.timeline.days';
const LEGACY_DAYS_KEY = 'fluentcal.multiday.days';
const HOUR_H_KEY = 'fluentcal.desktop.timeline.hourH';
const LEGACY_HOUR_H_KEY = 'fluentcal.multiday.hourH';

const BUFFER_BEFORE = 5;
const BUFFER_AFTER = 20;
const GUTTER_PX = 64;
const RIGHT_PAD_PX = 12;
const HOURS = Array.from({ length: 24 }, (_, i) => i);

function readStoredNum(primary: string, fallback?: string): number | null {
  try {
    const raw = localStorage.getItem(primary) ?? (fallback ? localStorage.getItem(fallback) : null);
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function writeStoredNum(key: string, val: number): void {
  try {
    localStorage.setItem(key, String(Math.round(val)));
  } catch {
    /* ignore */
  }
}

function prefersReducedMotion(): boolean {
  if (doc.settings.theme.reduceMotion) return true;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return true;
  }
  return false;
}

const reduceMotion = computed(() => prefersReducedMotion());

const savedMultiDays = (() => {
  const n = readStoredNum(DAYS_KEY, LEGACY_DAYS_KEY);
  if (n !== null && n >= 2 && n <= DESKTOP_MAX_DAYS) return Math.round(n);
  return DESKTOP_DEFAULT_DAYS;
})();
const lastMultiDays = ref<number>(savedMultiDays);

const initialDaysVal = props.calView === 'day' ? 1 : lastMultiDays.value;
const continuousDays = ref<number>(initialDaysVal);
const targetDays = ref<number>(initialDaysVal);

const initialHourH = (() => {
  const n = readStoredNum(HOUR_H_KEY, LEGACY_HOUR_H_KEY);
  if (n !== null) return clamp(n, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H);
  return DESKTOP_DEFAULT_HOUR_H;
})();
const hourHeight = ref<number>(initialHourH);
const targetHourHeight = ref<number>(initialHourH);

watch(targetDays, (v) => {
  const clamped = snapDesktopDays(v);
  ui.multidaySpan = clamped;
  if (clamped >= 2) {
    lastMultiDays.value = clamped;
    writeStoredNum(DAYS_KEY, clamped);
  }
  const desiredView: 'day' | 'multiday' = clamped === 1 ? 'day' : 'multiday';
  if (desiredView !== props.calView) {
    emit('syncCalView', desiredView);
  }
}, { immediate: true });

watch(targetHourHeight, (v) => {
  writeStoredNum(HOUR_H_KEY, clamp(v, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H));
});

// React when top-bar dropdown explicitly switches between 'day' and 'multiday'
watch(
  () => props.calView,
  (nextView) => {
    if (nextView === 'day' && targetDays.value !== 1) {
      animateToDayCount(1, true);
    } else if (nextView === 'multiday' && targetDays.value === 1) {
      animateToDayCount(Math.max(2, lastMultiDays.value), true);
    }
  },
);

// ---------------------------------------------------------------- Viewport Geometry & Buffer Dates

function initialStartFor(anchor: ISODate, days: number): ISODate {
  if (days <= 1) return anchor;
  if (days === 7) return startOfWeek(anchor, doc.settings.calendar.weekStart);
  if (days >= 4) return addDays(anchor, -1);
  return anchor;
}

const rootRef = ref<HTMLElement>();
const scrollRef = ref<HTMLElement>();
const colsViewportRef = ref<HTMLElement>();
const trackWidth = ref<number>(920);
const scrollbarGapPx = ref<number>(0);

const viewportStartDate = ref<ISODate>(initialStartFor(ui.selected || now.value, initialDaysVal));
const panOffsetPx = ref<number>(0);
const snapPanTargetPx = ref<number>(0);
const pendingDayShift = ref<number>(0);
let internalUiSync = false;

const colWidth = computed(() => Math.max(38, trackWidth.value / Math.max(0.75, continuousDays.value)));
const baseTranslatePx = computed(() => -BUFFER_BEFORE * colWidth.value);
const stripTransform = computed(
  () => `translate3d(${(baseTranslatePx.value + panOffsetPx.value).toFixed(2)}px, 0, 0)`,
);

const headerTier = computed(() => desktopHeaderTier(colWidth.value));
const hourLabelStep = computed(() => desktopHourLabelStep(hourHeight.value));
const showFineTicks = computed(() => showDesktopFineTicks(hourHeight.value));
const timelineHeight = computed(() => Math.round(24 * hourHeight.value));
const densityPct = computed(() => Math.round((hourHeight.value / DESKTOP_DEFAULT_HOUR_H) * 100));
const displayDaysInt = computed(() => snapDesktopDays(continuousDays.value));

const bufferDates = computed<ISODate[]>(() =>
  buildDateBuffer(viewportStartDate.value, BUFFER_BEFORE, BUFFER_AFTER, addDays),
);

const visibleDates = computed<ISODate[]>(() => {
  const count = clamp(Math.ceil(continuousDays.value), DESKTOP_MIN_DAYS, DESKTOP_MAX_DAYS);
  return bufferDates.value.slice(BUFFER_BEFORE, BUFFER_BEFORE + count);
});

function syncSelectedIntoViewport(startIso: ISODate) {
  const span = Math.max(1, snapDesktopDays(continuousDays.value));
  const endIso = addDays(startIso, span - 1);
  internalUiSync = true;
  if (ui.selected < startIso || ui.selected > endIso) {
    ui.selected = span >= 4 ? addDays(startIso, Math.min(1, span - 1)) : startIso;
  }
  ui.cursor = startOfMonth(startIso);
  void nextTick(() => {
    internalUiSync = false;
  });
}

function shiftViewportStart(deltaDays: number) {
  if (deltaDays === 0) return;
  const next = addDays(viewportStartDate.value, deltaDays);
  viewportStartDate.value = next;
  syncSelectedIntoViewport(next);
}

watch(
  () => ui.selected,
  (sel) => {
    if (internalUiSync || !sel) return;
    const span = Math.max(1, targetDays.value);
    const start = viewportStartDate.value;
    const end = addDays(start, span - 1);
    if (sel < start || sel > end) {
      viewportStartDate.value = initialStartFor(sel, span);
      panOffsetPx.value = 0;
      snapPanTargetPx.value = 0;
      pendingDayShift.value = 0;
    }
  },
);

const rangeSummary = computed(() => {
  const dates = visibleDates.value;
  const s = dates[0] ?? viewportStartDate.value;
  const e = dates[dates.length - 1] ?? s;
  const [sy] = parts(s);
  const [ey] = parts(e);
  const curYear = parts(now.value)[0];
  if (s === e) {
    const info = dayInfo(s);
    const lunar = doc.settings.calendar.showLunar
      ? ` · ${info.festivals[0] ?? `农历${info.lunarLabel}`}`
      : '';
    return `${formatFriendly(s, now.value)}${lunar}`;
  }
  const left = sy !== curYear ? `${sy}年${formatMD(s)}` : formatMD(s);
  const right = ey !== sy ? `${ey}年${formatMD(e)}` : formatMD(e);
  return `${left} – ${right} · 第${isoWeek(s)}周`;
});

// ---------------------------------------------------------------- Cached Occurrence Window (120fps Infinite Pan)

const occWindowCenter = ref<ISODate>(viewportStartDate.value);
watch(viewportStartDate, (next) => {
  if (Math.abs(diffDays(next, occWindowCenter.value)) > 12) {
    occWindowCenter.value = next;
  }
});

const cachedOccurrences = computed(() => {
  const s = addDays(occWindowCenter.value, -24);
  const e = addDays(occWindowCenter.value, 46);
  const showDone = doc.settings.tasks.showCompleted;
  const allDay = new Map<ISODate, Occurrence[]>();
  const allDayList: Occurrence[] = [];
  const multiTimedList: Occurrence[] = [];
  const timed = new Map<ISODate, Occurrence[]>();

  for (const t of shownTasks.value) {
    for (const o of occurrences(t, s, e)) {
      if (!showDone && o.done && t.id !== ui.revealTask) continue;
      // Tasks without a time go to the continuous all-day strip; multi-day timed tasks also feed continuous spanning timeline blocks.
      const isAll = !o.task.time;
      if (isAll) allDayList.push(o);
      else if (o.start < o.end) multiTimedList.push(o);
      let cur = o.start < s ? s : o.start;
      const last = o.end > e ? e : o.end;
      while (cur <= last) {
        const bucket = isAll ? allDay : timed;
        let arr = bucket.get(cur);
        if (!arr) {
          arr = [];
          bucket.set(cur, arr);
        }
        arr.push(o);
        cur = addDays(cur, 1);
      }
    }
  }

  for (const arr of allDay.values()) {
    arr.sort((a, b) => Number(a.done) - Number(b.done) || a.task.order - b.task.order);
  }
  return { allDay, allDayList, multiTimedList, timed };
});

const allDayLayout = computed(() =>
  layoutAllDayStrip(bufferDates.value, cachedOccurrences.value.allDayList, doc.settings.tasks.completedLast),
);

const hasAnyAllDay = computed(() => allDayLayout.value.bars.length > 0);

const ALLDAY_LANE_H = 22;
const ALLDAY_BAR_H = 19;
const allDayTrackHeight = computed(() => Math.max(23, allDayLayout.value.laneCount * ALLDAY_LANE_H + 3));

function allDayBarColors(task: Task): { bar: string; onBar: string } {
  const g = task.groupId ? doc.groups[task.groupId]?.color : undefined;
  const c = taskColor(task.color || g, isDark.value);
  return { bar: c.bar, onBar: c.onBar };
}

function allDayBarMeta(bar: AllDayStripBar): { text: string; fill: number } {
  if (!bar.multiDay) return { text: '', fill: 0 };
  const c = doc.settings.calendar;
  return barLabel(bar.occ, bar.segStart, bar.span, now.value, {
    days: c.barDays,
    progress: c.barProgress,
    done: c.barDone,
  });
}

function allDayBarStyle(bar: AllDayStripBar): Record<string, string> {
  const cw = colWidth.value;
  const padL = bar.contLeft ? 0 : 2;
  const padR = bar.contRight ? 0 : 2;
  const leftPx = bar.col * cw + padL;
  const widthPx = Math.max(20, bar.span * cw - padL - padR);
  // Keep title & checkbox visible inside the viewport left edge when bar begins off-screen to the left
  const visibleLeft = (bar.col - BUFFER_BEFORE) * cw + panOffsetPx.value;
  const clipLeft = visibleLeft < 0 ? Math.min(-visibleLeft, Math.max(0, widthPx - 58)) : 0;
  const colors = allDayBarColors(bar.occ.task);
  return {
    left: `${leftPx.toFixed(2)}px`,
    width: `${widthPx.toFixed(2)}px`,
    top: `${(bar.lane * ALLDAY_LANE_H + 1).toFixed(1)}px`,
    height: `${ALLDAY_BAR_H}px`,
    paddingLeft: `${(clipLeft + 4).toFixed(1)}px`,
    '--ev-bar': colors.bar,
    '--on-bar': colors.onBar,
  };
}

// ---------------------------------------------------------------- Live Clock & Colors

function currentMinuteOfDay(): number {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}
const nowMin = ref(currentMinuteOfDay());
let nowTimer: ReturnType<typeof setInterval> | undefined;

function occKey(occ: Occurrence): string {
  return `${occ.task.id}@${occ.date}`;
}

function durationOf(task: Task): number {
  const raw = task.duration;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.min(DAY_MINUTES, Math.max(MIN_DURATION, Math.round(raw)));
  }
  return DEFAULT_DURATION;
}

function accentHexOf(task: Task): string {
  const g = task.groupId ? doc.groups[task.groupId]?.color : undefined;
  return taskColor(task.color || g, isDark.value).bar;
}

function headerMeta(d: ISODate): { wd: string; num: number; month: number; tag: string; isRest: boolean; count: number } {
  const [, m, dayNum] = parts(d);
  const wdIdx = weekday(d);
  const info = dayInfo(d);
  let tag = '';
  if (doc.settings.calendar.showHolidays && info.legal) {
    tag = info.legal.work ? '班' : '休';
  } else if (doc.settings.calendar.showLunar) {
    tag = info.festivals[0] ?? info.text;
  }
  const isRest = doc.settings.calendar.showHolidays && info.legal
    ? !info.legal.work
    : doc.settings.calendar.restDays.includes(wdIdx);
  const count = (cachedOccurrences.value.allDay.get(d)?.length ?? 0)
    + (cachedOccurrences.value.timed.get(d)?.length ?? 0);
  return { wd: WEEKDAY_SHORT[wdIdx], num: dayNum, month: m, tag, isRest, count };
}

// ---------------------------------------------------------------- Inline Popovers

const openPopover = ref<'none' | 'days' | 'density' | 'help'>('none');

function togglePopover(kind: 'days' | 'density' | 'help') {
  openPopover.value = openPopover.value === kind ? 'none' : kind;
}

// ---------------------------------------------------------------- Active Drag State (Event Move / Resize / Create)

type DragKind = 'move' | 'resize-top' | 'resize-bottom' | 'create';

interface DragState {
  kind: DragKind;
  key: string;
  origDate: ISODate;
  targetDate: ISODate;
  startDate: ISODate;
  endDate: ISODate;
  title: string;
  startMin: number;
  endMin: number;
  pillMin: number;
  color: string;
  occ: Occurrence | null;
}

const drag = ref<DragState | null>(null);
const spanDraft = ref<{ startDate: ISODate; endDate: ISODate } | null>(null);
const selectedKey = ref('');
const pinnedRightId = ref('');
let cleanupActiveDrag: (() => void) | null = null;
let autoScrollRaf = 0;
let autoScrollDir = 0;
let onScrollRecompute: (() => void) | null = null;

function stopAutoScroll() {
  if (autoScrollRaf) {
    cancelAnimationFrame(autoScrollRaf);
    autoScrollRaf = 0;
  }
  autoScrollDir = 0;
}

function updateAutoScroll(clientY: number) {
  const scroller = scrollRef.value;
  if (!scroller) return;
  const r = scroller.getBoundingClientRect();
  const zone = 44;
  let speed = 0;
  if (clientY < r.top + zone) speed = -Math.max(2, Math.round(((r.top + zone - clientY) / zone) * 10));
  else if (clientY > r.bottom - zone) speed = Math.max(2, Math.round(((clientY - (r.bottom - zone)) / zone) * 10));
  autoScrollDir = speed;
  if (speed !== 0 && !autoScrollRaf) {
    const step = () => {
      if (!autoScrollDir || !scrollRef.value) {
        autoScrollRaf = 0;
        return;
      }
      const prev = scrollRef.value.scrollTop;
      scrollRef.value.scrollTop += autoScrollDir;
      if (scrollRef.value.scrollTop !== prev) onScrollRecompute?.();
      autoScrollRaf = requestAnimationFrame(step);
    };
    autoScrollRaf = requestAnimationFrame(step);
  } else if (speed === 0) {
    stopAutoScroll();
  }
}

// ---------------------------------------------------------------- Rendered Blocks + Dynamic Clustering

interface DesktopRenderBlock {
  kind: 'single' | 'cluster';
  id: string;
  title: string;
  startMin: number;
  endMin: number;
  col: number;
  colCount: number;
  color: string;
  colors: string[];
  count: number;
  done: boolean;
  occ: Occurrence | null;
  members: Occurrence[];
  clusterStyle: 'card' | 'capsule';
  isDraft: boolean;
  isPendingDraft: boolean;
  isSelected: boolean;
  isMoving: boolean;
  isResizing: boolean;
  showDuration: boolean;
  spanDaysCount: number;
  isSpanHead: boolean;
  spotlight: SpotlightVisualState;
}

interface DesktopSpanTimedBlock extends DesktopRenderBlock {
  date: ISODate;
  endDate: ISODate;
  colIdx: number;
  span: number;
  contLeft: boolean;
  contRight: boolean;
  segStart: ISODate;
}

const isClustered = computed(() => shouldClusterDesktop(hourHeight.value, colWidth.value));

function pendingBlockColor(color?: string, groupId?: string): string {
  const k = color || (groupId ? doc.groups[groupId]?.color : undefined);
  return k ? taskColor(k, isDark.value).bar : '#ee632c';
}

const blocksByDate = computed(() => {
  const out = new Map<ISODate, DesktopRenderBlock[]>();
  const d = drag.value;
  const h = hourHeight.value;
  const cw = colWidth.value;
  const clustered = isClustered.value;
  const clusterStyle: 'card' | 'capsule' = cw < 96 ? 'capsule' : 'card';
  const zoomDaysForCluster = (clamp(Math.round(continuousDays.value), 1, 7) as ZoomDays);

  const isDraftMoveOrResize = Boolean(
    d && d.key === '__draft__' && (d.kind === 'move' || d.kind === 'resize-top' || d.kind === 'resize-bottom'),
  );
  const pending = ui.pendingDraft && (!d || d.kind !== 'create') ? ui.pendingDraft : null;
  const pendingStart = isDraftMoveOrResize && d ? d.startDate : pending?.date ?? '';
  const pendingEnd = isDraftMoveOrResize && d
    ? d.endDate
    : pending
      ? (pending.endDate && pending.endDate >= pending.date ? pending.endDate : pending.date)
      : '';
  const pendingIsSingleDay = Boolean(pendingStart && pendingStart === pendingEnd);

  for (const date of bufferDates.value) {
    const occList = cachedOccurrences.value.timed.get(date) ?? [];
    const occByKey = new Map<string, Occurrence>();
    const inputs: CompactEventInput[] = [];

    for (const occ of occList) {
      // Multi-day same-time-slot events render continuously in spanningTimedBlocks instead of separate per-day cards.
      if (occ.start < occ.end) continue;
      const key = occKey(occ);
      if (d && d.kind === 'move' && d.key === key && d.targetDate !== date) continue;
      occByKey.set(key, occ);
      const isOverride = d && d.key === key && (d.kind === 'move' || d.kind === 'resize-top' || d.kind === 'resize-bottom');
      const s = isOverride ? d.startMin : parseTimeMin(occ.task.time);
      const e = isOverride ? d.endMin : Math.min(DAY_MINUTES, s + durationOf(occ.task));
      inputs.push({
        id: key,
        title: occ.task.title,
        startMin: s,
        endMin: Math.max(s + MIN_DURATION, e),
        color: accentHexOf(occ.task),
        done: occ.done,
        order: occ.task.order,
      });
    }

    const incomingMove = Boolean(
      d && d.kind === 'move' && d.startDate === d.endDate && d.targetDate === date && d.key !== '__draft__' && !occByKey.has(d.key),
    );
    const hasCreateDraft = Boolean(d && d.kind === 'create' && d.startDate === d.endDate && d.startDate === date);
    const hasPendingHere = Boolean(!hasCreateDraft && pendingIsSingleDay && pendingStart === date);

    if (incomingMove && d) {
      inputs.push({
        id: d.key,
        title: d.title,
        startMin: d.startMin,
        endMin: d.endMin,
        color: d.color,
        done: d.occ?.done ?? false,
        order: 999_998,
      });
    }
    if (hasCreateDraft && d) {
      inputs.push({
        id: d.key,
        title: d.title,
        startMin: d.startMin,
        endMin: d.endMin,
        color: '#ee632c',
        done: false,
        order: 999_999,
      });
    } else if (hasPendingHere) {
      const s = isDraftMoveOrResize && d ? d.startMin : pending!.startMin;
      const e = isDraftMoveOrResize && d ? d.endMin : pending!.endMin;
      inputs.push({
        id: '__draft__',
        title: pending?.title || d?.title || '新建事项',
        startMin: s,
        endMin: Math.max(s + MIN_DURATION, e),
        color: pendingBlockColor(pending?.color, pending?.groupId),
        done: false,
        order: 999_999,
      });
    }

    if (!inputs.length) {
      out.set(date, []);
      continue;
    }

    if (clustered && !d && !hasPendingHere) {
      const blocks = clusterDayEvents(inputs, Math.min(h, cw < 82 ? 32 : h), zoomDaysForCluster);
      out.set(
        date,
        blocks.map((b) => {
          if (b.kind === 'cluster') {
            const members = b.items
              .map((it) => occByKey.get(it.id))
              .filter((o): o is Occurrence => !!o);
            const memberTasks = members.map((m) => m.task);
            return {
              kind: 'cluster',
              id: b.id,
              title: `${b.count} 项日程`,
              startMin: b.startMin,
              endMin: b.endMin,
              col: b.col,
              colCount: b.colCount,
              color: '#8d8e98',
              colors: clusterColors(b.items, 4),
              count: b.count,
              done: members.length > 0 && members.every((m) => m.done),
              occ: null,
              members,
              clusterStyle,
              isDraft: false,
              isPendingDraft: false,
              isSelected: false,
              isMoving: false,
              isResizing: false,
              showDuration: false,
              spanDaysCount: 1,
              isSpanHead: true,
              spotlight: clusterSpotlightStateOf(memberTasks),
            };
          }
          const occ = occByKey.get(b.id) ?? null;
          return {
            kind: 'single',
            id: b.id,
            title: b.item.title,
            startMin: b.startMin,
            endMin: b.endMin,
            col: b.col,
            colCount: b.colCount,
            color: b.item.color,
            colors: [b.item.color],
            count: 1,
            done: b.item.done,
            occ,
            members: occ ? [occ] : [],
            clusterStyle,
            isDraft: false,
            isPendingDraft: false,
            isSelected: selectedKey.value === b.id,
            isMoving: false,
            isResizing: false,
            showDuration: false,
            spanDaysCount: occ ? diffDays(occ.start, occ.end) + 1 : 1,
            isSpanHead: !occ || occ.start === date,
            spotlight: occ ? spotlightStateOf(occ.task) : 'normal',
          };
        }),
      );
      continue;
    }

    const laid = layoutDayEvents(
      inputs.map((x) => ({ id: x.id, startMin: x.startMin, endMin: x.endMin, order: x.order })),
      pinnedRightId.value || (hasPendingHere ? '__draft__' : undefined),
    );
    const laidById = new Map<string, DayLayoutItem>(laid.map((x) => [x.id, x]));

    const stableKeys = [...occByKey.keys()].sort((a, b) => a.localeCompare(b));
    if (incomingMove && d) stableKeys.push(d.key);
    if (hasCreateDraft && d) stableKeys.push(d.key);
    else if (hasPendingHere) stableKeys.push('__draft__');

    const colBlocks: DesktopRenderBlock[] = [];
    for (const id of stableKeys) {
      const l = laidById.get(id);
      if (!l) continue;
      const occ = occByKey.get(id) ?? (d?.key === id ? d.occ : null);
      const isCreate = Boolean(hasCreateDraft && d?.key === id);
      const isPendingDraft = Boolean(hasPendingHere && id === '__draft__');
      const isDraft = isCreate || isPendingDraft;
      const activeForThis = d?.key === id;
      const isMoving = Boolean(activeForThis && d?.kind === 'move');
      const isResizing = Boolean(activeForThis && (d?.kind === 'resize-top' || d?.kind === 'resize-bottom'));
      const isSelected = Boolean(isDraft || activeForThis || selectedKey.value === id);
      const showDuration = Boolean(
        isPendingDraft ||
          (activeForThis && (d?.kind === 'resize-top' || d?.kind === 'resize-bottom' || d?.kind === 'create')),
      );

      const draftStartIso = isCreate && d
        ? d.startDate
        : isPendingDraft
          ? (isDraftMoveOrResize && d ? d.startDate : pending!.date)
          : occ?.start ?? date;
      const draftEndIso = isCreate && d
        ? d.endDate
        : isPendingDraft
          ? (isDraftMoveOrResize && d ? d.endDate : pendingEnd)
          : occ?.end ?? date;
      const spanDaysCount = Math.max(1, diffDays(draftStartIso, draftEndIso) + 1);

      colBlocks.push({
        kind: 'single',
        id,
        title: occ
          ? occ.task.title
          : isPendingDraft
            ? pending?.title || d?.title || '新建事项'
            : d?.title || '新建事项',
        startMin: l.startMin,
        endMin: l.endMin,
        col: l.col,
        colCount: l.colCount,
        color: occ
          ? accentHexOf(occ.task)
          : isPendingDraft
            ? pendingBlockColor(pending?.color, pending?.groupId)
            : '#ee632c',
        colors: [],
        count: 1,
        done: occ ? occ.done : false,
        occ,
        members: occ ? [occ] : [],
        clusterStyle,
        isDraft,
        isPendingDraft,
        isSelected,
        isMoving,
        isResizing,
        showDuration,
        spanDaysCount,
        isSpanHead: date === draftStartIso,
        spotlight: occ && !isDraft ? spotlightStateOf(occ.task) : 'normal',
      });
    }
    out.set(date, colBlocks);
  }
  return out;
});

const spanningTimedBlocks = computed<DesktopSpanTimedBlock[]>(() => {
  const dates = bufferDates.value;
  if (!dates.length) return [];
  const first = dates[0];
  const last = dates[dates.length - 1];
  const idxOf = new Map<ISODate, number>();
  for (let i = 0; i < dates.length; i++) idxOf.set(dates[i], i);

  const d = drag.value;
  const clusterStyle: 'card' | 'capsule' = colWidth.value < 96 ? 'capsule' : 'card';
  const out: DesktopSpanTimedBlock[] = [];
  const seen = new Set<string>();

  const pushSpan = (
    date: ISODate,
    endDate: ISODate,
    item: Omit<DesktopSpanTimedBlock, 'date' | 'endDate' | 'colIdx' | 'span' | 'contLeft' | 'contRight' | 'segStart' | 'spanDaysCount' | 'isSpanHead'>,
  ) => {
    if (endDate < first || date > last) return;
    const segStart = date < first ? first : date;
    const segEnd = endDate > last ? last : endDate;
    const colIdx = idxOf.get(segStart) ?? 0;
    const endIdx = idxOf.get(segEnd) ?? colIdx;
    const span = Math.max(1, endIdx - colIdx + 1);
    out.push({
      ...item,
      date,
      endDate,
      colIdx,
      span,
      contLeft: date < first,
      contRight: endDate > last,
      segStart,
      spanDaysCount: Math.max(1, diffDays(date, endDate) + 1),
      isSpanHead: true,
    });
  };

  for (const occ of cachedOccurrences.value.multiTimedList) {
    const key = occKey(occ);
    if (seen.has(key)) continue;
    seen.add(key);

    const isOverride = Boolean(
      d && d.key === key && (d.kind === 'move' || d.kind === 'resize-top' || d.kind === 'resize-bottom'),
    );
    const startDate = isOverride && d?.kind === 'move' ? d.startDate : occ.start;
    const endDate = isOverride && d?.kind === 'move' ? d.endDate : occ.end;
    const startMin = isOverride && d ? d.startMin : parseTimeMin(occ.task.time);
    const endMin = Math.max(
      startMin + MIN_DURATION,
      isOverride && d ? d.endMin : Math.min(DAY_MINUTES, startMin + durationOf(occ.task)),
    );
    const isMoving = Boolean(isOverride && d?.kind === 'move');
    const isResizing = Boolean(isOverride && (d?.kind === 'resize-top' || d?.kind === 'resize-bottom'));
    const isSelected = Boolean(isOverride || selectedKey.value === key);

    pushSpan(startDate, endDate, {
      kind: 'single',
      id: key,
      title: occ.task.title,
      startMin,
      endMin,
      col: 0,
      colCount: 1,
      color: accentHexOf(occ.task),
      colors: [],
      count: 1,
      done: occ.done,
      occ,
      members: [occ],
      clusterStyle,
      isDraft: false,
      isPendingDraft: false,
      isSelected,
      isMoving,
      isResizing,
      showDuration: isResizing,
      spotlight: spotlightStateOf(occ.task),
    });
  }

  // Active 2D cross-day create draft renders as ONE continuous spanning block across startDate..endDate
  if (d && d.kind === 'create' && d.startDate < d.endDate) {
    pushSpan(d.startDate, d.endDate, {
      kind: 'single',
      id: d.key,
      title: d.title || '新建事项',
      startMin: d.startMin,
      endMin: Math.max(d.startMin + MIN_DURATION, d.endMin),
      col: 0,
      colCount: 1,
      color: '#ee632c',
      colors: [],
      count: 1,
      done: false,
      occ: null,
      members: [],
      clusterStyle,
      isDraft: true,
      isPendingDraft: false,
      isSelected: true,
      isMoving: false,
      isResizing: false,
      showDuration: true,
      spotlight: 'normal',
    });
  } else {
    const isDraftMoveOrResize = Boolean(
      d && d.key === '__draft__' && (d.kind === 'move' || d.kind === 'resize-top' || d.kind === 'resize-bottom'),
    );
    const pending = ui.pendingDraft && (!d || d.kind !== 'create') ? ui.pendingDraft : null;
    const pStart = isDraftMoveOrResize && d ? d.startDate : pending?.date ?? '';
    const pEnd = isDraftMoveOrResize && d
      ? d.endDate
      : pending?.endDate && pending.endDate >= pending.date
        ? pending.endDate
        : pStart;
    if (pStart && pEnd && pStart < pEnd) {
      const s = isDraftMoveOrResize && d ? d.startMin : pending!.startMin;
      const e = Math.max(s + MIN_DURATION, isDraftMoveOrResize && d ? d.endMin : pending!.endMin);
      pushSpan(pStart, pEnd, {
        kind: 'single',
        id: '__draft__',
        title: pending?.title || d?.title || '新建事项',
        startMin: s,
        endMin: e,
        col: 0,
        colCount: 1,
        color: pendingBlockColor(pending?.color, pending?.groupId),
        colors: [],
        count: 1,
        done: false,
        occ: null,
        members: [],
        clusterStyle,
        isDraft: true,
        isPendingDraft: true,
        isSelected: true,
        isMoving: Boolean(isDraftMoveOrResize && d?.kind === 'move'),
        isResizing: Boolean(isDraftMoveOrResize && (d?.kind === 'resize-top' || d?.kind === 'resize-bottom')),
        showDuration: true,
        spotlight: 'normal',
      });
    }
  }

  // Paint longer spans & longer durations behind shorter ones; drafts/active blocks paint on top.
  out.sort((a, b) => {
    const aActive = Number(a.isDraft || a.isMoving || a.isResizing);
    const bActive = Number(b.isDraft || b.isMoving || b.isResizing);
    if (aActive !== bActive) return aActive - bActive;
    if (a.spanDaysCount !== b.spanDaysCount) return b.spanDaysCount - a.spanDaysCount;
    const aDur = a.endMin - a.startMin;
    const bDur = b.endMin - b.startMin;
    if (aDur !== bDur) return bDur - aDur;
    return a.startMin - b.startMin || a.id.localeCompare(b.id);
  });

  return out;
});

function spanBlockStyle(b: DesktopSpanTimedBlock): Record<string, string> {
  const h = hourHeight.value;
  const cw = colWidth.value;
  const topPx = (b.startMin / 60) * h + 1.5;
  const heightPx = blockPxHeight(b);
  const padL = b.contLeft ? 0 : 2;
  const padR = b.contRight ? 0 : 2;
  const leftPx = b.colIdx * cw + padL;
  const widthPx = Math.max(24, b.span * cw - padL - padR);
  // Keep title & time cleanly pinned inside the viewport left edge when spanning block begins off-screen left
  const visibleLeft = (b.colIdx - BUFFER_BEFORE) * cw + panOffsetPx.value;
  const clipLeft = visibleLeft < 0 ? Math.min(-visibleLeft, Math.max(0, widthPx - 110)) : 0;
  return {
    top: `${topPx.toFixed(1)}px`,
    height: `${heightPx.toFixed(1)}px`,
    left: `${leftPx.toFixed(2)}px`,
    width: `${widthPx.toFixed(2)}px`,
    paddingLeft: `${(clipLeft + 10).toFixed(1)}px`,
    '--ev-bar': b.color,
    '--ev-accent': b.color,
  };
}

function showSpanDuration(b: DesktopSpanTimedBlock): boolean {
  const totalW = b.span * colWidth.value;
  if (totalW < 128) return false;
  return blockPxHeight(b) >= 26 && (b.endMin - b.startMin >= 30 || b.showDuration);
}

function showSpanTime(b: DesktopSpanTimedBlock): boolean {
  const totalW = b.span * colWidth.value;
  if (totalW < 82) return false;
  return blockPxHeight(b) >= 40;
}

function blockPxHeight(b: DesktopRenderBlock): number {
  const minH = b.kind === 'cluster' && b.clusterStyle === 'capsule' ? 28 : 20;
  return Math.max(minH, ((b.endMin - b.startMin) / 60) * hourHeight.value - 3);
}

function blockStyle(b: DesktopRenderBlock): Record<string, string> {
  const h = hourHeight.value;
  const topPx = (b.startMin / 60) * h + 1.5;
  const heightPx = blockPxHeight(b);
  const gap = colWidth.value < 120 ? 2 : 4;
  const leftExpr =
    b.colCount <= 1
      ? 'calc(0% + 2px)'
      : `calc(${(b.col / b.colCount) * 100}% + ${((b.col * gap) / b.colCount + 2).toFixed(2)}px)`;
  const widthExpr =
    b.colCount <= 1
      ? 'calc(100% - 4px)'
      : `calc(${100 / b.colCount}% - ${(((b.colCount - 1) * gap) / b.colCount + 4).toFixed(2)}px)`;
  return {
    top: `${topPx.toFixed(1)}px`,
    height: `${heightPx.toFixed(1)}px`,
    left: leftExpr,
    width: widthExpr,
    '--ev-bar': b.color,
    '--ev-accent': b.color,
  };
}

function titleClampClass(b: DesktopRenderBlock): string {
  const px = blockPxHeight(b);
  if (px >= 56) return 'clamp-3';
  if (px >= 34) return 'clamp-2';
  return 'clamp-1';
}

function showBlockDuration(b: DesktopRenderBlock): boolean {
  const laneW = colWidth.value / Math.max(1, b.colCount);
  if (laneW < 128) return false;
  return blockPxHeight(b) >= 26 && (b.endMin - b.startMin >= 30 || b.showDuration);
}

function showBlockTime(b: DesktopRenderBlock): boolean {
  const laneW = colWidth.value / Math.max(1, b.colCount);
  if (laneW < 82) return false;
  return blockPxHeight(b) >= 40;
}

const pillState = computed(() => {
  const d = drag.value;
  if (!d) return null;
  const min = clampMinutes(d.pillMin, 0, DAY_MINUTES);
  return {
    y: (min / 60) * hourHeight.value,
    label: formatMinToHHMM(min),
  };
});

function isHourOccluded(h: number): boolean {
  if (hourLabelStep.value === 2 && h % 2 === 1) return true;
  const y = h * hourHeight.value;
  if (pillState.value && Math.abs(y - pillState.value.y) < 20) return true;
  if (visibleDates.value.includes(now.value)) {
    const nowY = (nowMin.value / 60) * hourHeight.value;
    if (Math.abs(y - nowY) < 15) return true;
  }
  return false;
}

// ---------------------------------------------------------------- Cluster Inspection Popover

interface ActiveClusterPopover {
  date: ISODate;
  block: DesktopRenderBlock;
  x: number;
  y: number;
}
const activeCluster = ref<ActiveClusterPopover | null>(null);

function openClusterPopover(date: ISODate, b: DesktopRenderBlock, e: PointerEvent) {
  const rootRect = rootRef.value?.getBoundingClientRect();
  if (!rootRect) return;
  const popW = 286;
  const popH = Math.min(320, 88 + b.members.length * 48);
  const rawX = e.clientX - rootRect.left + 12;
  const rawY = e.clientY - rootRect.top - 18;
  const x = clamp(rawX + popW > rootRect.width - 12 ? rawX - popW - 24 : rawX, 12, Math.max(12, rootRect.width - popW - 12));
  const y = clamp(rawY, 56, Math.max(56, rootRect.height - popH - 12));
  activeCluster.value = { date, block: b, x, y };
}

function zoomIntoActiveCluster() {
  const cur = activeCluster.value;
  if (!cur) return;
  const midMin = (cur.block.startMin + cur.block.endMin) / 2;
  const targetDate = cur.date;
  activeCluster.value = null;

  const desiredDays = Math.min(3, Math.max(1, targetDays.value > 3 ? 3 : 1));
  viewportStartDate.value = initialStartFor(targetDate, desiredDays);
  internalUiSync = true;
  ui.selected = targetDate;
  ui.cursor = startOfMonth(targetDate);
  void nextTick(() => {
    internalUiSync = false;
  });

  targetDays.value = desiredDays;
  targetHourHeight.value = Math.max(68, targetHourHeight.value);

  const sc = scrollRef.value;
  if (sc) {
    zoomAnchorMin = midMin;
    zoomAnchorViewportY = Math.round(sc.clientHeight * 0.42);
  }
  if (reduceMotion.value) {
    continuousDays.value = desiredDays;
    hourHeight.value = targetHourHeight.value;
    panOffsetPx.value = 0;
    if (sc) sc.scrollTop = Math.max(0, (midMin / 60) * hourHeight.value - sc.clientHeight * 0.42);
  } else {
    isTransforming.value = true;
    startPhysicsLoop();
  }
}

function toggleClusterMemberDone(occ: Occurrence) {
  if (storeState.readOnly) return;
  void setOccurrenceDone(occ.task, occ.date, !occ.done);
  void nextTick(() => {
    if (!activeCluster.value) return;
    const latest = (blocksByDate.value.get(activeCluster.value.date) ?? []).find(
      (x) => x.kind === 'cluster' && x.id === activeCluster.value?.block.id,
    );
    if (latest) {
      activeCluster.value = { ...activeCluster.value, block: latest };
    }
  });
}

function openClusterMember(occ: Occurrence) {
  activeCluster.value = null;
  openEditor({ mode: 'edit', taskId: occ.task.id, date: occ.date });
}

// ---------------------------------------------------------------- Unified rAF Physics Engine (0% Idle CPU)

const activeInteraction = ref<'none' | 'pan' | 'h-pinch' | 'v-pinch' | 'scrub-days' | 'scrub-density'>('none');
const isTransforming = ref(false);
const spacePanHeld = ref(false);

let physicsRaf = 0;
let lastPhysicsTs = 0;
let inertiaVelY = 0;
let zoomAnchorMin: number | null = null;
let zoomAnchorViewportY = 0;
let wheelHorizontalSnapTimer: ReturnType<typeof setTimeout> | undefined;
let wheelVerticalIdleTimer: ReturnType<typeof setTimeout> | undefined;

function stopPhysicsLoop() {
  if (physicsRaf) {
    cancelAnimationFrame(physicsRaf);
    physicsRaf = 0;
  }
  lastPhysicsTs = 0;
  inertiaVelY = 0;
}

function startPhysicsLoop() {
  if (physicsRaf) return;
  lastPhysicsTs = performance.now();
  physicsRaf = requestAnimationFrame(stepPhysics);
}

function stepPhysics(ts: number) {
  physicsRaf = 0;
  const dt = Math.min(0.05, Math.max(0.001, (ts - lastPhysicsTs) / 1000));
  lastPhysicsTs = ts;

  if (activeInteraction.value !== 'none') {
    return;
  }

  let keepRunning = false;

  // 1. Horizontal continuousDays spring
  const dDiff = targetDays.value - continuousDays.value;
  if (Math.abs(dDiff) > 0.006) {
    continuousDays.value = expApproach(continuousDays.value, targetDays.value, 16, dt);
    keepRunning = true;
  } else if (continuousDays.value !== targetDays.value) {
    continuousDays.value = targetDays.value;
  }

  // 2. Vertical hourHeight spring (preserving cursor/focal minute anchor!)
  const hDiff = targetHourHeight.value - hourHeight.value;
  if (Math.abs(hDiff) > 0.12) {
    const oldH = hourHeight.value;
    const nextH = expApproach(oldH, targetHourHeight.value, 17, dt);
    hourHeight.value = nextH;
    const sc = scrollRef.value;
    if (sc && zoomAnchorMin !== null) {
      const maxS = Math.max(0, 24 * nextH - sc.clientHeight + 70);
      sc.scrollTop = clamp((zoomAnchorMin / 60) * nextH - zoomAnchorViewportY, 0, maxS);
    }
    keepRunning = true;
  } else if (hourHeight.value !== targetHourHeight.value) {
    const nextH = targetHourHeight.value;
    hourHeight.value = nextH;
    const sc = scrollRef.value;
    if (sc && zoomAnchorMin !== null) {
      const maxS = Math.max(0, 24 * nextH - sc.clientHeight + 70);
      sc.scrollTop = clamp((zoomAnchorMin / 60) * nextH - zoomAnchorViewportY, 0, maxS);
    }
    zoomAnchorMin = null;
  } else {
    zoomAnchorMin = null;
  }

  // 3. Horizontal pan snap spring
  const pDiff = snapPanTargetPx.value - panOffsetPx.value;
  if (Math.abs(pDiff) > 0.5) {
    panOffsetPx.value = expApproach(panOffsetPx.value, snapPanTargetPx.value, 18, dt);
    keepRunning = true;
  } else if (panOffsetPx.value !== 0 || pendingDayShift.value !== 0 || snapPanTargetPx.value !== 0) {
    const shift = pendingDayShift.value;
    pendingDayShift.value = 0;
    snapPanTargetPx.value = 0;
    panOffsetPx.value = 0;
    if (shift !== 0) {
      shiftViewportStart(shift);
    }
  }

  // 4. Vertical free-pan coasting inertia
  if (Math.abs(inertiaVelY) > 18 && scrollRef.value) {
    const sc = scrollRef.value;
    const maxS = Math.max(0, sc.scrollHeight - sc.clientHeight);
    const prev = sc.scrollTop;
    const next = clamp(prev + inertiaVelY * dt, 0, maxS);
    sc.scrollTop = next;
    inertiaVelY *= Math.exp(-9.5 * dt);
    if (Math.abs(next - prev) < 0.05) {
      inertiaVelY = 0;
    } else {
      keepRunning = true;
    }
  } else {
    inertiaVelY = 0;
  }

  if (keepRunning) {
    physicsRaf = requestAnimationFrame(stepPhysics);
  } else {
    isTransforming.value = false;
  }
}

// ---------------------------------------------------------------- Smooth Programmatic Zoom & Page Helpers

function animateToDayCount(nextDays: number, reanchorToSelected = false) {
  const clamped = snapDesktopDays(nextDays);
  if (wheelHorizontalSnapTimer) clearTimeout(wheelHorizontalSnapTimer);
  stopPhysicsLoop();

  if (pendingDayShift.value !== 0) {
    shiftViewportStart(pendingDayShift.value);
    pendingDayShift.value = 0;
  }
  panOffsetPx.value = 0;
  snapPanTargetPx.value = 0;

  if (reanchorToSelected) {
    viewportStartDate.value = initialStartFor(ui.selected || now.value, clamped);
  }
  targetDays.value = clamped;

  if (reduceMotion.value) {
    continuousDays.value = clamped;
    isTransforming.value = false;
  } else {
    isTransforming.value = true;
    startPhysicsLoop();
  }
}

function animateToHourHeight(nextH: number, anchorViewportY?: number) {
  const clamped = clamp(nextH, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H);
  const sc = scrollRef.value;
  if (sc) {
    const py = anchorViewportY ?? sc.clientHeight * 0.42;
    zoomAnchorMin = clamp(((sc.scrollTop + py) / hourHeight.value) * 60, 0, DAY_MINUTES);
    zoomAnchorViewportY = py;
  }
  targetHourHeight.value = clamped;

  if (reduceMotion.value) {
    hourHeight.value = clamped;
    if (sc && zoomAnchorMin !== null) {
      const maxS = Math.max(0, 24 * clamped - sc.clientHeight + 70);
      sc.scrollTop = clamp((zoomAnchorMin / 60) * clamped - zoomAnchorViewportY, 0, maxS);
    }
    zoomAnchorMin = null;
    isTransforming.value = false;
  } else {
    isTransforming.value = true;
    startPhysicsLoop();
  }
}

function stepDayCount(delta: -1 | 1) {
  animateToDayCount(targetDays.value + delta, false);
}

function stepDensity(delta: -1 | 1) {
  const step = delta > 0 ? 14 : -14;
  animateToHourHeight(targetHourHeight.value + step);
}

function resetZoom() {
  animateToHourHeight(DESKTOP_DEFAULT_HOUR_H);
  animateToDayCount(props.calView === 'day' ? 1 : DESKTOP_DEFAULT_DAYS, false);
}

function stepPage(delta: number) {
  if (!delta) return;
  const stepDays = delta * Math.max(1, targetDays.value);
  if (reduceMotion.value) {
    shiftViewportStart(stepDays);
    return;
  }
  stopPhysicsLoop();
  const cw = colWidth.value;
  if (Math.abs(stepDays) <= 4) {
    pendingDayShift.value = stepDays;
    snapPanTargetPx.value = -stepDays * cw;
    isTransforming.value = true;
    startPhysicsLoop();
  } else {
    shiftViewportStart(stepDays);
  }
}

function jumpToday() {
  goToday();
  viewportStartDate.value = initialStartFor(now.value, targetDays.value);
  panOffsetPx.value = 0;
  snapPanTargetPx.value = 0;
  pendingDayShift.value = 0;
  const min = nowStatus.value.occ?.task.time ? parseTimeMin(nowStatus.value.occ.task.time) : nowMin.value;
  void nextTick(() => scrollToMinute(min, true));
}

defineExpose({ stepPage, jumpToday });

// ---------------------------------------------------------------- Middle-Mouse (and Space+Drag) 2D Free Panning

let panPointerId: number | null = null;
let panLastX = 0;
let panLastY = 0;
let panLastTs = 0;
let panVelX = 0;
let panVelY = 0;
let cleanupPanListeners: (() => void) | null = null;

function onRootMouseDown(e: MouseEvent) {
  // Suppress Windows/Chromium middle-click autoscroll compass icon cleanly
  if (e.button === 1) {
    e.preventDefault();
  }
}

function onRootAuxClick(e: MouseEvent) {
  if (e.button === 1) {
    e.preventDefault();
  }
}

function startFreePan(e: PointerEvent) {
  if (drag.value) return;
  e.preventDefault();
  e.stopPropagation();

  openPopover.value = 'none';
  activeCluster.value = null;
  stopPhysicsLoop();
  if (wheelHorizontalSnapTimer) clearTimeout(wheelHorizontalSnapTimer);

  if (pendingDayShift.value !== 0) {
    shiftViewportStart(pendingDayShift.value);
    pendingDayShift.value = 0;
  }
  snapPanTargetPx.value = 0;

  panPointerId = e.pointerId;
  panLastX = e.clientX;
  panLastY = e.clientY;
  panLastTs = performance.now();
  panVelX = 0;
  panVelY = 0;
  activeInteraction.value = 'pan';
  isTransforming.value = true;

  const captureEl = e.currentTarget as HTMLElement | null;
  try {
    captureEl?.setPointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== panPointerId) return;
    const nowTs = performance.now();
    const dtSec = Math.max(0.004, (nowTs - panLastTs) / 1000);
    const dx = ev.clientX - panLastX;
    const dy = ev.clientY - panLastY;

    panVelX = panVelX * 0.55 + (dx / dtSec) * 0.45;
    panVelY = panVelY * 0.55 + (dy / dtSec) * 0.45;
    panLastX = ev.clientX;
    panLastY = ev.clientY;
    panLastTs = nowTs;

    // 1. Vertical 1:1 free pan
    const sc = scrollRef.value;
    if (sc && dy !== 0) {
      const maxS = Math.max(0, sc.scrollHeight - sc.clientHeight);
      sc.scrollTop = clamp(sc.scrollTop - dy, 0, maxS);
    }

    // 2. Horizontal 1:1 infinite pan across buffered day columns
    if (dx !== 0) {
      const { dayDelta, remainderPx } = consumeDayPanShift(panOffsetPx.value + dx, colWidth.value);
      if (dayDelta !== 0) {
        shiftViewportStart(dayDelta);
      }
      panOffsetPx.value = remainderPx;
    }
  };

  const finish = (cancelled: boolean) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    try {
      if (panPointerId !== null) captureEl?.releasePointerCapture(panPointerId);
    } catch {
      /* ignore */
    }
    cleanupPanListeners = null;
    panPointerId = null;
    activeInteraction.value = 'none';

    const cw = colWidth.value;
    const snapShift = cancelled
      ? Math.round(-panOffsetPx.value / Math.max(16, cw))
      : computeReleaseDaySnap(panOffsetPx.value, panVelX, cw);

    if (reduceMotion.value) {
      panOffsetPx.value = 0;
      snapPanTargetPx.value = 0;
      pendingDayShift.value = 0;
      inertiaVelY = 0;
      isTransforming.value = false;
      if (snapShift !== 0) shiftViewportStart(snapShift);
    } else {
      pendingDayShift.value = snapShift;
      snapPanTargetPx.value = -snapShift * cw;
      inertiaVelY = cancelled ? 0 : clamp(-panVelY, -2400, 2400);
      startPhysicsLoop();
    }
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== panPointerId) return;
    finish(false);
  };

  const onCancel = (ev: PointerEvent) => {
    if (ev.pointerId !== panPointerId) return;
    finish(true);
  };

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      finish(true);
    }
  };

  cleanupPanListeners?.();
  cleanupPanListeners = () => finish(true);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey, true);
}

function onSurfacePointerDown(e: PointerEvent) {
  if (e.button === 1 || (spacePanHeld.value && e.button === 0)) {
    startFreePan(e);
  }
}

// ---------------------------------------------------------------- Wheel & Trackpad Unified 2-Axis Zoom + Pan

function scheduleHorizontalSettle(delayMs = 170) {
  if (wheelHorizontalSnapTimer) clearTimeout(wheelHorizontalSnapTimer);
  wheelHorizontalSnapTimer = setTimeout(() => {
    const snapped = snapDesktopDays(continuousDays.value);
    targetDays.value = snapped;
    const nextColW = Math.max(38, trackWidth.value / snapped);
    const snapShift = Math.round(-panOffsetPx.value / nextColW);

    if (reduceMotion.value) {
      continuousDays.value = snapped;
      panOffsetPx.value = 0;
      snapPanTargetPx.value = 0;
      pendingDayShift.value = 0;
      if (snapShift !== 0) shiftViewportStart(snapShift);
      isTransforming.value = false;
    } else {
      pendingDayShift.value = snapShift;
      snapPanTargetPx.value = -snapShift * nextColW;
      startPhysicsLoop();
    }
  }, delayMs);
}

function applyHorizontalZoomDelta(rawDelta: number, deltaMode: number, clientX: number) {
  stopPhysicsLoop();
  if (pendingDayShift.value !== 0) {
    shiftViewportStart(pendingDayShift.value);
    pendingDayShift.value = 0;
  }
  snapPanTargetPx.value = 0;

  const oldDays = continuousDays.value;
  const newDays = computeWheelDays(oldDays, rawDelta, deltaMode, true);
  const vpRect = colsViewportRef.value?.getBoundingClientRect();
  const pointerX = vpRect ? clamp(clientX - vpRect.left, 0, vpRect.width) : trackWidth.value * 0.5;

  const { dayDelta, nextPanOffsetPx } = computeAnchoredHorizontalZoom({
    trackWidth: trackWidth.value,
    oldDays,
    newDays,
    panOffsetPx: panOffsetPx.value,
    pointerX,
  });

  if (dayDelta !== 0) {
    shiftViewportStart(dayDelta);
  }
  continuousDays.value = newDays;
  panOffsetPx.value = nextPanOffsetPx;
  isTransforming.value = true;
  scheduleHorizontalSettle(175);
}

function applyVerticalZoomDelta(deltaY: number, deltaMode: number, clientY: number) {
  const sc = scrollRef.value;
  if (!sc) return;
  const rect = sc.getBoundingClientRect();
  const pointerY = clamp(clientY - rect.top, 0, rect.height);
  const nextH = computeWheelHourHeight(targetHourHeight.value, deltaY, deltaMode, false);

  if (reduceMotion.value) {
    const oldH = hourHeight.value;
    hourHeight.value = nextH;
    targetHourHeight.value = nextH;
    sc.scrollTop = computeAnchoredScrollTop({
      scrollTop: sc.scrollTop,
      pointerY,
      oldHourH: oldH,
      newHourH: nextH,
      viewportHeight: sc.clientHeight,
    });
  } else {
    zoomAnchorMin = clamp(((sc.scrollTop + pointerY) / hourHeight.value) * 60, 0, DAY_MINUTES);
    zoomAnchorViewportY = pointerY;
    targetHourHeight.value = nextH;
    isTransforming.value = true;
    startPhysicsLoop();
  }

  if (wheelVerticalIdleTimer) clearTimeout(wheelVerticalIdleTimer);
  wheelVerticalIdleTimer = setTimeout(() => {
    if (!physicsRaf && activeInteraction.value === 'none') {
      isTransforming.value = false;
    }
  }, 260);
}

function onCalendarWheel(e: WheelEvent, zone: 'head' | 'body' | 'axis') {
  inertiaVelY = 0;
  const ctrl = e.ctrlKey || e.metaKey;

  // 1. Horizontal Zoom (adjust visible days 1..14)
  const isHorizZoom =
    e.altKey ||
    (ctrl && e.shiftKey) ||
    (ctrl && zone === 'head') ||
    (ctrl && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.2 && Math.abs(e.deltaX) > 1);

  if (isHorizZoom) {
    e.preventDefault();
    const rawDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    applyHorizontalZoomDelta(rawDelta, e.deltaMode, e.clientX);
    return;
  }

  // 2. Vertical Zoom (adjust timeline hour density 22..128px/hr)
  if (ctrl) {
    e.preventDefault();
    applyVerticalZoomDelta(e.deltaY, e.deltaMode, e.clientY);
    return;
  }

  // 3. Smooth Horizontal Pan (Shift+Wheel or Trackpad horizontal swipe)
  const isHorizPan =
    !ctrl &&
    !e.altKey &&
    (e.shiftKey || (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.15 && Math.abs(e.deltaX) > 1));

  if (isHorizPan) {
    e.preventDefault();
    stopPhysicsLoop();
    if (pendingDayShift.value !== 0) {
      shiftViewportStart(pendingDayShift.value);
      pendingDayShift.value = 0;
    }
    snapPanTargetPx.value = 0;

    const raw = e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    const px = normalizeWheelDelta(raw, e.deltaMode) * 0.85;
    const { dayDelta, remainderPx } = consumeDayPanShift(panOffsetPx.value - px, colWidth.value);
    if (dayDelta !== 0) {
      shiftViewportStart(dayDelta);
    }
    panOffsetPx.value = remainderPx;
    isTransforming.value = true;
    scheduleHorizontalSettle(150);
  }
}

// ---------------------------------------------------------------- Touchscreen 2-Finger Pinch & 1-Finger Swipe (Mobile Parity)

let pinchAxis: PinchAxis | null = null;
let pinchStartDx = 0;
let pinchStartDy = 0;
let pinchStartDays = 5;
let pinchStartHourH = DESKTOP_DEFAULT_HOUR_H;
let pinchAnchorMin = 9 * 60;
let pinchAnchorOffsetY = 120;
let pinchMidClientX = 480;
let touch1StartX = 0;
let touch1StartY = 0;
let touch1LastX = 0;
let touch1LastTs = 0;
let touchVelX = 0;
let touchHorizontalPanning = false;

function onTouchStart(e: TouchEvent) {
  if (e.touches.length >= 2) {
    stopPhysicsLoop();
    if (wheelHorizontalSnapTimer) clearTimeout(wheelHorizontalSnapTimer);
    if (pendingDayShift.value !== 0) {
      shiftViewportStart(pendingDayShift.value);
      pendingDayShift.value = 0;
    }
    snapPanTargetPx.value = 0;

    const t0 = e.touches[0];
    const t1 = e.touches[1];
    pinchAxis = null;
    pinchStartDx = Math.abs(t1.clientX - t0.clientX);
    pinchStartDy = Math.abs(t1.clientY - t0.clientY);
    pinchStartDays = continuousDays.value;
    pinchStartHourH = hourHeight.value;
    pinchMidClientX = (t0.clientX + t1.clientX) / 2;

    const sc = scrollRef.value;
    if (sc) {
      const rect = sc.getBoundingClientRect();
      const midY = (t0.clientY + t1.clientY) / 2;
      pinchAnchorOffsetY = clamp(midY - rect.top, 0, rect.height);
      pinchAnchorMin = clamp(((sc.scrollTop + pinchAnchorOffsetY) / hourHeight.value) * 60, 0, DAY_MINUTES);
    }
    return;
  }

  if (e.touches.length === 1) {
    stopPhysicsLoop();
    const t = e.touches[0];
    touch1StartX = t.clientX;
    touch1StartY = t.clientY;
    touch1LastX = t.clientX;
    touch1LastTs = performance.now();
    touchVelX = 0;
    touchHorizontalPanning = false;
  }
}

function onTouchMove(e: TouchEvent) {
  if (e.touches.length >= 2) {
    e.preventDefault();
    const t0 = e.touches[0];
    const t1 = e.touches[1];
    const curDx = Math.abs(t1.clientX - t0.clientX);
    const curDy = Math.abs(t1.clientY - t0.clientY);

    if (!pinchAxis) {
      pinchAxis = classifyPinchAxis(pinchStartDx, pinchStartDy, curDx, curDy);
      if (!pinchAxis) return;
      activeInteraction.value = pinchAxis === 'horizontal' ? 'h-pinch' : 'v-pinch';
      isTransforming.value = true;
    }

    if (pinchAxis === 'horizontal') {
      const oldDays = continuousDays.value;
      const nextDays = computeDesktopPinchedDays(pinchStartDays, pinchStartDx, curDx);
      const vpRect = colsViewportRef.value?.getBoundingClientRect();
      const pointerX = vpRect ? clamp(pinchMidClientX - vpRect.left, 0, vpRect.width) : trackWidth.value * 0.5;
      const { dayDelta, nextPanOffsetPx } = computeAnchoredHorizontalZoom({
        trackWidth: trackWidth.value,
        oldDays,
        newDays: nextDays,
        panOffsetPx: panOffsetPx.value,
        pointerX,
      });
      if (dayDelta !== 0) shiftViewportStart(dayDelta);
      continuousDays.value = nextDays;
      panOffsetPx.value = nextPanOffsetPx;
    } else {
      const nextH = computeDesktopPinchedHourHeight(pinchStartHourH, pinchStartDy, curDy);
      hourHeight.value = nextH;
      targetHourHeight.value = clamp(nextH, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H);
      const sc = scrollRef.value;
      if (sc) {
        const maxS = Math.max(0, 24 * nextH - sc.clientHeight + 70);
        sc.scrollTop = clamp((pinchAnchorMin / 60) * nextH - pinchAnchorOffsetY, 0, maxS);
      }
    }
    return;
  }

  if (e.touches.length === 1 && activeInteraction.value !== 'h-pinch' && activeInteraction.value !== 'v-pinch') {
    const t = e.touches[0];
    const dx = t.clientX - touch1StartX;
    const dy = t.clientY - touch1StartY;
    if (!touchHorizontalPanning) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        touchHorizontalPanning = true;
        activeInteraction.value = 'pan';
        isTransforming.value = true;
      } else {
        return;
      }
    }
    if (touchHorizontalPanning) {
      e.preventDefault();
      const nowTs = performance.now();
      const dtSec = Math.max(0.004, (nowTs - touch1LastTs) / 1000);
      const stepDx = t.clientX - touch1LastX;
      touchVelX = touchVelX * 0.55 + (stepDx / dtSec) * 0.45;
      touch1LastX = t.clientX;
      touch1LastTs = nowTs;

      const { dayDelta, remainderPx } = consumeDayPanShift(panOffsetPx.value + stepDx, colWidth.value);
      if (dayDelta !== 0) shiftViewportStart(dayDelta);
      panOffsetPx.value = remainderPx;
    }
  }
}

function onTouchEnd(e: TouchEvent) {
  if ((activeInteraction.value === 'h-pinch' || activeInteraction.value === 'v-pinch') && e.touches.length < 2) {
    const prev = activeInteraction.value;
    activeInteraction.value = 'none';
    pinchAxis = null;

    if (prev === 'h-pinch') {
      const snapped = snapDesktopDays(continuousDays.value);
      targetDays.value = snapped;
      const nextColW = Math.max(38, trackWidth.value / snapped);
      const snapShift = Math.round(-panOffsetPx.value / nextColW);
      if (reduceMotion.value) {
        continuousDays.value = snapped;
        panOffsetPx.value = 0;
        if (snapShift !== 0) shiftViewportStart(snapShift);
        isTransforming.value = false;
      } else {
        pendingDayShift.value = snapShift;
        snapPanTargetPx.value = -snapShift * nextColW;
        startPhysicsLoop();
      }
    } else {
      targetHourHeight.value = clamp(hourHeight.value, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H);
      zoomAnchorMin = pinchAnchorMin;
      zoomAnchorViewportY = pinchAnchorOffsetY;
      if (reduceMotion.value) {
        hourHeight.value = targetHourHeight.value;
        isTransforming.value = false;
      } else {
        startPhysicsLoop();
      }
    }
    return;
  }

  if (touchHorizontalPanning && e.touches.length === 0) {
    touchHorizontalPanning = false;
    activeInteraction.value = 'none';
    const cw = colWidth.value;
    const snapShift = computeReleaseDaySnap(panOffsetPx.value, touchVelX, cw);
    if (reduceMotion.value) {
      panOffsetPx.value = 0;
      if (snapShift !== 0) shiftViewportStart(snapShift);
      isTransforming.value = false;
    } else {
      pendingDayShift.value = snapShift;
      snapPanTargetPx.value = -snapShift * cw;
      startPhysicsLoop();
    }
  }
}

// ---------------------------------------------------------------- Subbar Direct Scrub Pills (Wheel + Drag + Click)

function onDaysPillWheel(e: WheelEvent) {
  e.preventDefault();
  e.stopPropagation();
  const step = e.deltaY > 0 ? 1 : -1;
  animateToDayCount(targetDays.value + step, false);
}

function onDensityPillWheel(e: WheelEvent) {
  e.preventDefault();
  e.stopPropagation();
  const sc = scrollRef.value;
  applyVerticalZoomDelta(e.deltaY, e.deltaMode, sc ? sc.getBoundingClientRect().top + sc.clientHeight * 0.42 : e.clientY);
}

function onDaysPillPointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  const startX = e.clientX;
  const startDays = continuousDays.value;
  const pointerId = e.pointerId;
  let moved = false;

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    const dx = ev.clientX - startX;
    if (!moved && Math.abs(dx) < 5) return;
    if (!moved) {
      moved = true;
      openPopover.value = 'none';
      stopPhysicsLoop();
      activeInteraction.value = 'scrub-days';
      isTransforming.value = true;
    }
    const next = clamp(startDays + dx / 22, DESKTOP_MIN_DAYS, DESKTOP_MAX_DAYS);
    continuousDays.value = next;
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
    if (!moved) {
      togglePopover('days');
      return;
    }
    activeInteraction.value = 'none';
    animateToDayCount(snapDesktopDays(continuousDays.value), false);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function onDensityPillPointerDown(e: PointerEvent) {
  if (e.button !== 0) return;
  const startX = e.clientX;
  const startY = e.clientY;
  const startH = hourHeight.value;
  const pointerId = e.pointerId;
  const sc = scrollRef.value;
  const anchorY = sc ? sc.clientHeight * 0.42 : 240;
  const anchorMin = sc ? clamp(((sc.scrollTop + anchorY) / startH) * 60, 0, DAY_MINUTES) : 9 * 60;
  let moved = false;

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    const delta = (ev.clientX - startX) - (ev.clientY - startY);
    if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
    if (!moved) {
      moved = true;
      openPopover.value = 'none';
      stopPhysicsLoop();
      activeInteraction.value = 'scrub-density';
      isTransforming.value = true;
    }
    const nextH = clamp(startH + delta * 0.45, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H);
    hourHeight.value = nextH;
    targetHourHeight.value = nextH;
    if (sc) {
      const maxS = Math.max(0, 24 * nextH - sc.clientHeight + 70);
      sc.scrollTop = clamp((anchorMin / 60) * nextH - anchorY, 0, maxS);
    }
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
    if (!moved) {
      togglePopover('density');
      return;
    }
    activeInteraction.value = 'none';
    isTransforming.value = false;
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

// ---------------------------------------------------------------- Event Coordinate & Editing Handlers

function isInSpanDraft(d: ISODate): boolean {
  const s = spanDraft.value;
  return Boolean(s && d >= s.startDate && d <= s.endDate);
}

const spanDraftSummary = computed(() => {
  const s = spanDraft.value;
  if (!s) return '';
  const days = diffDays(s.startDate, s.endDate) + 1;
  return s.startDate === s.endDate
    ? `${formatMD(s.startDate)} · 全天`
    : `${formatMD(s.startDate)} – ${formatMD(s.endDate)} · 共 ${days} 天`;
});

function canEdit(): boolean {
  return !storeState.readOnly;
}

function minFromGrid(clientY: number): number {
  const vp = colsViewportRef.value;
  if (vp) {
    return ((clientY - vp.getBoundingClientRect().top) / hourHeight.value) * 60;
  }
  const sc = scrollRef.value;
  if (!sc) return 9 * 60;
  const rect = sc.getBoundingClientRect();
  return ((sc.scrollTop + (clientY - rect.top) - 14) / hourHeight.value) * 60;
}

function dateAtClientX(clientX: number, fallback: ISODate): ISODate {
  const vp = colsViewportRef.value;
  if (!vp) return fallback;
  const rect = vp.getBoundingClientRect();
  const offsetDays = Math.floor((clientX - rect.left - panOffsetPx.value) / colWidth.value);
  return addDays(viewportStartDate.value, offsetDays);
}

function onBlockPointerDown(date: ISODate, b: DesktopRenderBlock, e: PointerEvent) {
  if (e.button === 1 || (spacePanHeld.value && e.button === 0)) {
    startFreePan(e);
    return;
  }
  if (e.button !== 0 || (b.isDraft && !b.isPendingDraft)) return;
  if ((e.target as HTMLElement).closest('button, .resize-handle')) return;
  e.stopPropagation();

  if (b.kind === 'cluster') {
    openClusterPopover(date, b, e);
    return;
  }

  const occ = b.occ;
  if (!occ && !b.isPendingDraft) return;
  selectedKey.value = b.id;
  activeCluster.value = null;

  if (storeState.readOnly) {
    if (occ) openEditor({ mode: 'edit', taskId: occ.task.id, date: occ.date });
    return;
  }
  if (!canEdit()) return;
  if (e.pointerType !== 'touch') e.preventDefault();

  const cardRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const grabOffsetY = e.clientY - cardRect.top;
  const origStartMin = b.startMin;
  const origEndMin = b.endMin;
  const dur = Math.max(MIN_DURATION, origEndMin - origStartMin);
  const origStartDate = b.isPendingDraft && ui.pendingDraft
    ? ui.pendingDraft.date
    : occ
      ? occ.start
      : date;
  const origEndDate = b.isPendingDraft && ui.pendingDraft
    ? (ui.pendingDraft.endDate && ui.pendingDraft.endDate >= ui.pendingDraft.date ? ui.pendingDraft.endDate : ui.pendingDraft.date)
    : occ
      ? occ.end
      : date;
  const spanDays = Math.max(0, diffDays(origStartDate, origEndDate));
  const grabDate = dateAtClientX(e.clientX, origStartDate);
  const grabDayOffset = diffDays(origStartDate, grabDate);
  const startX = e.clientX;
  const startY = e.clientY;
  const pointerId = e.pointerId;
  const isTouch = e.pointerType === 'touch';
  const allowCrossDay = b.isPendingDraft || !occ?.task.repeat;
  let lastClientX = e.clientX;
  let lastClientY = e.clientY;
  let started = false;

  const applyMove = () => {
    const sc = scrollRef.value;
    if (!sc) return;
    const rect = sc.getBoundingClientRect();
    const rawMin = ((sc.scrollTop + (lastClientY - rect.top) - 14 - grabOffsetY - 1.5) / hourHeight.value) * 60;
    const s = clampMinutes(snapMinutes(rawMin), 0, DAY_MINUTES - dur);
    const curGrabDate = allowCrossDay ? dateAtClientX(lastClientX, grabDate) : grabDate;
    const targetDate = allowCrossDay ? addDays(curGrabDate, -grabDayOffset) : origStartDate;
    const targetEndDate = addDays(targetDate, spanDays);
    if (!drag.value) {
      pinnedRightId.value = b.id;
      drag.value = {
        kind: 'move',
        key: b.id,
        origDate: origStartDate,
        targetDate,
        startDate: targetDate,
        endDate: targetEndDate,
        title: occ ? occ.task.title : b.title,
        startMin: s,
        endMin: s + dur,
        pillMin: s,
        color: b.color,
        occ,
      };
    } else if (drag.value.startMin !== s || drag.value.endMin !== s + dur || drag.value.targetDate !== targetDate) {
      drag.value.startMin = s;
      drag.value.endMin = s + dur;
      drag.value.pillMin = s;
      drag.value.targetDate = targetDate;
      drag.value.startDate = targetDate;
      drag.value.endDate = targetEndDate;
    }
  };

  onScrollRecompute = () => {
    if (started) applyMove();
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    stopAutoScroll();
    onScrollRecompute = null;
    cleanupActiveDrag = null;
    drag.value = null;
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    lastClientX = ev.clientX;
    lastClientY = ev.clientY;
    if (!started) {
      const thresh = isTouch ? 10 : 4;
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < thresh) return;
      started = true;
    }
    applyMove();
    updateAutoScroll(ev.clientY);
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    const finalStart = drag.value?.startMin ?? origStartMin;
    const finalDate = drag.value?.startDate ?? origStartDate;
    const finalEndDate = drag.value?.endDate ?? origEndDate;
    const committed = started && (finalStart !== origStartMin || finalDate !== origStartDate);
    if (committed && b.isPendingDraft) {
      updatePendingDraftFromTimeline({
        date: finalDate,
        endDate: finalEndDate > finalDate ? finalEndDate : undefined,
        startMin: finalStart,
        endMin: finalStart + dur,
      });
    }
    cleanup();
    if (committed && occ && !b.isPendingDraft) {
      const timeStr = formatMinToHHMM(finalStart);
      if (allowCrossDay && finalDate !== origStartDate) {
        selectedKey.value = `${occ.task.id}@${finalDate}`;
        pinnedRightId.value = selectedKey.value;
        void saveTask({
          ...occ.task,
          start: finalDate,
          end: finalEndDate,
          time: timeStr,
          duration: dur,
        });
      } else {
        void saveTask({ ...occ.task, time: timeStr, duration: dur });
      }
    }
  };

  const onCancel = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
  };

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      ev.preventDefault();
      cleanup();
    }
  };

  cleanupActiveDrag?.();
  cleanupActiveDrag = cleanup;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey, true);
}

function onResizePointerDown(date: ISODate, b: DesktopRenderBlock, edge: 'top' | 'bottom', e: PointerEvent) {
  if (e.button !== 0 || b.kind !== 'single' || (!b.occ && !b.isPendingDraft) || !canEdit()) return;
  e.stopPropagation();
  e.preventDefault();

  const occ = b.occ;
  selectedKey.value = b.id;
  const origStartMin = b.startMin;
  const origEndMin = b.endMin;
  const startY = e.clientY;
  const pointerId = e.pointerId;
  let lastClientY = e.clientY;
  let started = false;

  const applyResize = () => {
    const snapped = snapMinutes(minFromGrid(lastClientY));
    let s = origStartMin;
    let end = origEndMin;
    if (edge === 'bottom') end = clampMinutes(snapped, origStartMin + MIN_DURATION, DAY_MINUTES);
    else s = clampMinutes(snapped, 0, origEndMin - MIN_DURATION);
    const pillMin = edge === 'bottom' ? end : s;

    if (!drag.value) {
      const pStart = b.isPendingDraft && ui.pendingDraft ? ui.pendingDraft.date : occ ? occ.start : date;
      const pEnd = b.isPendingDraft && ui.pendingDraft?.endDate
        ? ui.pendingDraft.endDate
        : occ
          ? occ.end
          : date;
      pinnedRightId.value = b.id;
      drag.value = {
        kind: edge === 'top' ? 'resize-top' : 'resize-bottom',
        key: b.id,
        origDate: pStart,
        targetDate: pStart,
        startDate: pStart,
        endDate: pEnd,
        title: occ ? occ.task.title : b.title,
        startMin: s,
        endMin: end,
        pillMin,
        color: b.color,
        occ,
      };
    } else if (drag.value.startMin !== s || drag.value.endMin !== end || drag.value.pillMin !== pillMin) {
      drag.value.startMin = s;
      drag.value.endMin = end;
      drag.value.pillMin = pillMin;
    }
  };

  onScrollRecompute = () => {
    if (started) applyResize();
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    stopAutoScroll();
    onScrollRecompute = null;
    cleanupActiveDrag = null;
    drag.value = null;
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    lastClientY = ev.clientY;
    if (!started) {
      if (Math.abs(ev.clientY - startY) < 2) return;
      started = true;
    }
    applyResize();
    updateAutoScroll(ev.clientY);
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    const s = drag.value?.startMin ?? origStartMin;
    const end = drag.value?.endMin ?? origEndMin;
    const pStart = drag.value?.startDate ?? (b.isPendingDraft && ui.pendingDraft ? ui.pendingDraft.date : date);
    const pEnd = drag.value?.endDate ?? (b.isPendingDraft && ui.pendingDraft?.endDate ? ui.pendingDraft.endDate : pStart);
    const committed = started && (s !== origStartMin || end !== origEndMin);
    if (committed && b.isPendingDraft) {
      updatePendingDraftFromTimeline({
        date: pStart,
        endDate: pEnd > pStart ? pEnd : undefined,
        startMin: s,
        endMin: end,
      });
    }
    cleanup();
    if (committed && occ && !b.isPendingDraft) {
      void saveTask({ ...occ.task, time: formatMinToHHMM(s), duration: end - s });
    }
  };

  const onCancel = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
  };

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      ev.preventDefault();
      cleanup();
    }
  };

  cleanupActiveDrag?.();
  cleanupActiveDrag = cleanup;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey, true);
}

function onColPointerDown(date: ISODate, e: PointerEvent) {
  if (e.button === 1 || (spacePanHeld.value && e.button === 0)) {
    startFreePan(e);
    return;
  }
  if (e.button !== 0) return;
  if ((e.target as HTMLElement).closest('.dt-event')) return;
  selectedKey.value = '';
  pinnedRightId.value = '';
  activeCluster.value = null;
  openPopover.value = 'none';
  if (!canEdit() || e.pointerType === 'touch') return;
  e.preventDefault();

  const anchorMin = clampMinutes(floorMinutes(minFromGrid(e.clientY)), 0, DAY_MINUTES - MIN_DURATION);
  const startX = e.clientX;
  const startY = e.clientY;
  const pointerId = e.pointerId;
  const captureEl = e.currentTarget as HTMLElement | null;
  let lastClientX = e.clientX;
  let lastClientY = e.clientY;
  let mode: 'none' | 'timed' | 'span' = 'none';

  const applyTimedCreate = () => {
    const rawCur = minFromGrid(lastClientY);
    const { startMin: s, endMin: end, pillMin: pill } = computeCreateRange(anchorMin, rawCur);
    const curDate = dateAtClientX(lastClientX, date);
    const startDate = date <= curDate ? date : curDate;
    const endDate = date <= curDate ? curDate : date;
    if (!drag.value) {
      pinnedRightId.value = '__draft__';
      drag.value = {
        kind: 'create',
        key: '__draft__',
        origDate: date,
        targetDate: curDate,
        startDate,
        endDate,
        title: '新建事项',
        startMin: s,
        endMin: end,
        pillMin: pill,
        color: '#ee632c',
        occ: null,
      };
    } else if (
      drag.value.startMin !== s ||
      drag.value.endMin !== end ||
      drag.value.pillMin !== pill ||
      drag.value.startDate !== startDate ||
      drag.value.endDate !== endDate
    ) {
      drag.value.startMin = s;
      drag.value.endMin = end;
      drag.value.pillMin = pill;
      drag.value.targetDate = curDate;
      drag.value.startDate = startDate;
      drag.value.endDate = endDate;
    }
  };

  const applySpanCreate = () => {
    const curDate = dateAtClientX(lastClientX, date);
    const startDate = date <= curDate ? date : curDate;
    const endDate = date <= curDate ? curDate : date;
    spanDraft.value = { startDate, endDate };
  };

  onScrollRecompute = () => {
    if (mode === 'timed') applyTimedCreate();
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    try {
      captureEl?.releasePointerCapture?.(pointerId);
    } catch {
      /* ignore */
    }
    stopAutoScroll();
    onScrollRecompute = null;
    cleanupActiveDrag = null;
    drag.value = null;
    spanDraft.value = null;
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    lastClientX = ev.clientX;
    lastClientY = ev.clientY;
    const dx = Math.abs(ev.clientX - startX);
    const dy = Math.abs(ev.clientY - startY);
    if (mode === 'none') {
      const curDate = dateAtClientX(ev.clientX, date);
      if (dy >= 4) {
        mode = 'timed';
      } else if (curDate !== date && dx >= 10) {
        mode = 'span';
      } else {
        return;
      }
      try {
        captureEl?.setPointerCapture?.(pointerId);
      } catch {
        /* ignore */
      }
    } else if (mode === 'span' && dy >= 14) {
      // Seamlessly upgrade horizontal span drag into 2D cross-day timed creation when pulled vertically
      mode = 'timed';
      spanDraft.value = null;
    }
    if (mode === 'span') {
      applySpanCreate();
    } else {
      applyTimedCreate();
      updateAutoScroll(ev.clientY);
    }
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (mode === 'span' && spanDraft.value) {
      const { startDate, endDate } = spanDraft.value;
      cleanup();
      openEditor({
        mode: 'new',
        start: startDate,
        end: endDate,
      });
      return;
    }
    const startDate = drag.value?.startDate ?? date;
    const endDate = drag.value?.endDate ?? date;
    const s = drag.value?.startMin ?? anchorMin;
    const end = drag.value?.endMin ?? Math.min(DAY_MINUTES, anchorMin + DEFAULT_DURATION);
    const dur = Math.max(MIN_DURATION, end - s);
    const ok = mode === 'timed';
    if (ok) {
      setPendingDraft({
        date: startDate,
        endDate,
        startMin: s,
        endMin: Math.min(DAY_MINUTES, s + dur),
        title: '新建事项',
        source: 'timeline',
      });
    }
    cleanup();
    if (ok) {
      openEditor({
        mode: 'new',
        start: startDate,
        end: endDate,
        time: formatMinToHHMM(s),
        duration: dur,
      });
    }
  };

  const onCancel = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    cleanup();
  };

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      ev.preventDefault();
      cleanup();
    }
  };

  cleanupActiveDrag?.();
  cleanupActiveDrag = cleanup;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey, true);
}

function onAllDayColPointerDown(date: ISODate, e: PointerEvent) {
  if (e.button === 1 || (spacePanHeld.value && e.button === 0)) {
    startFreePan(e);
    return;
  }
  if (e.button !== 0 || !canEdit() || e.pointerType === 'touch') return;
  if ((e.target as HTMLElement).closest('button')) return;
  e.preventDefault();

  const startX = e.clientX;
  const pointerId = e.pointerId;
  let started = false;

  const update = (clientX: number) => {
    const curDate = dateAtClientX(clientX, date);
    spanDraft.value = {
      startDate: date <= curDate ? date : curDate,
      endDate: date <= curDate ? curDate : date,
    };
  };

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', cleanup);
    spanDraft.value = null;
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (!started) {
      if (Math.abs(ev.clientX - startX) < 8) return;
      started = true;
    }
    update(ev.clientX);
  };

  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    const range = started ? spanDraft.value : null;
    cleanup();
    if (range) {
      openEditor({ mode: 'new', start: range.startDate, end: range.endDate });
    }
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', cleanup);
}

// ---------------------------------------------------------------- Blank-Area Custom Context Menus

function buildZoomMenuItems(): MenuItem[] {
  return [
    {
      key: 'zoom-days',
      label: `显示天数（${targetDays.value}天）`,
      icon: 'calendar',
      children: DESKTOP_DAY_PRESETS.map((n) => ({
        key: `days:${n}`,
        label: `${n} 天`,
        radio: true,
        checked: targetDays.value === n,
        action: () => animateToDayCount(n, false),
      })),
    },
    {
      key: 'zoom-density',
      label: `时间轴密度（${densityPct.value}%）`,
      icon: 'sliders',
      children: DESKTOP_DENSITY_PRESETS.map((p) => ({
        key: `dens:${p.id}`,
        label: p.label,
        radio: true,
        checked: Math.abs(targetHourHeight.value - p.hourHeight) <= 7,
        action: () => animateToHourHeight(p.hourHeight),
      })),
    },
    {
      key: 'zoom-reset',
      label: '重置缩放',
      shortcut: '0',
      action: () => resetZoom(),
    },
  ];
}

function openSlotContextMenu(date: ISODate, e: MouseEvent, includeTimed: boolean) {
  if ((e.target as HTMLElement | null)?.closest('.dt-event, .dt-allday-bar')) return;
  e.preventDefault();
  e.stopPropagation();
  openPopover.value = 'none';
  activeCluster.value = null;

  const snappedMin = includeTimed
    ? clampMinutes(floorMinutes(minFromGrid(e.clientY)), 0, DAY_MINUTES - DEFAULT_DURATION)
    : 9 * 60;
  const timeStr = formatMinToHHMM(snappedMin);
  const mark = doc.dayMarks[date];

  const items: (MenuItem | false)[] = [
    !storeState.readOnly && includeTimed && {
      key: 'new-timed',
      label: `在此新建日程（${formatMD(date)} ${timeStr}）`,
      icon: 'add',
      action: () => {
        setPendingDraft({
          date,
          startMin: snappedMin,
          endMin: Math.min(DAY_MINUTES, snappedMin + DEFAULT_DURATION),
          title: '新建事项',
          source: 'timeline',
        });
        openEditor({ mode: 'new', start: date, end: date, time: timeStr, duration: DEFAULT_DURATION });
      },
    },
    !storeState.readOnly && {
      key: 'new-allday',
      label: `新建全天日程（${formatMD(date)}）`,
      icon: 'edit',
      action: () => openEditor({ mode: 'new', start: date, end: date }),
    },
    !includeTimed && targetDays.value > 1 && {
      key: 'zoom-1d',
      label: `聚焦查看这一天（${formatMD(date)}）`,
      icon: 'zoomIn',
      action: () => zoomToSingleDay(date),
    },
    !storeState.readOnly && { separator: true },
    !storeState.readOnly && { label: '标记日期颜色', icon: 'color', disabled: true },
    !storeState.readOnly && {
      swatches: colorSwatches(mark?.color, false),
      onSwatch: (k: string) => void setDayMark(date, k),
    },
    !storeState.readOnly && !!mark && {
      key: 'clear-mark',
      label: '清除日期颜色',
      icon: 'close',
      action: () => void setDayMark(date, null),
    },
    { separator: true },
    ...buildZoomMenuItems(),
    { separator: true },
    { key: 'today', label: '回到今天', icon: 'today', action: jumpToday },
  ];

  void showMenu(items.filter(Boolean) as MenuItem[], { x: e.clientX, y: e.clientY });
}

function onRootBlankContextMenu(e: MouseEvent) {
  const el = e.target as HTMLElement | null;
  if (el?.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (e.defaultPrevented) return;
  e.preventDefault();
  e.stopPropagation();

  const items: (MenuItem | false)[] = [
    !storeState.readOnly && {
      key: 'new-selected',
      label: `新建日程（${formatMD(ui.selected)}）`,
      icon: 'add',
      action: () => openEditor({ mode: 'new', start: ui.selected, end: ui.selected, time: '09:00', duration: 60 }),
    },
    !storeState.readOnly && { separator: true },
    ...buildZoomMenuItems(),
    { separator: true },
    { key: 'today', label: '回到今天', icon: 'today', action: jumpToday },
  ];
  void showMenu(items.filter(Boolean) as MenuItem[], { x: e.clientX, y: e.clientY });
}

function onColDblClick(date: ISODate, e: MouseEvent) {
  if (!canEdit()) return;
  if ((e.target as HTMLElement).closest('.dt-event')) return;
  const s = clampMinutes(floorMinutes(minFromGrid(e.clientY)), 0, DAY_MINUTES - DEFAULT_DURATION);
  setPendingDraft({
    date,
    startMin: s,
    endMin: Math.min(DAY_MINUTES, s + DEFAULT_DURATION),
    title: '新建事项',
    source: 'timeline',
  });
  openEditor({
    mode: 'new',
    start: date,
    end: date,
    time: formatMinToHHMM(s),
    duration: DEFAULT_DURATION,
  });
}

function selectHeaderDay(d: ISODate) {
  internalUiSync = true;
  ui.selected = d;
  ui.cursor = startOfMonth(d);
  void nextTick(() => {
    internalUiSync = false;
  });
}

function zoomToSingleDay(d: ISODate) {
  selectHeaderDay(d);
  viewportStartDate.value = d;
  animateToDayCount(1, false);
}

function onEditBlock(b: DesktopRenderBlock) {
  if (b.occ) openEditor({ mode: 'edit', taskId: b.occ.task.id, date: b.occ.date });
}

function onMenuBlock(b: DesktopRenderBlock, e: MouseEvent) {
  if (!b.occ) return;
  selectedKey.value = b.id;
  void chipMenu(b.occ, { x: e.clientX, y: e.clientY });
}

function onToggleDone(occ: Occurrence) {
  if (storeState.readOnly) return;
  void setOccurrenceDone(occ.task, occ.date, !occ.done);
}

// ---------------------------------------------------------------- External HTML5 Drag & Drop (from Inbox Rail)

const extDropCol = ref<{ date: ISODate; min: number } | null>(null);
const extDropHeadDate = ref<ISODate | ''>('');

function onColExtDragOver(date: ISODate, e: DragEvent) {
  if (!canEdit() || !hasTaskDragPayload(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  const raw = minFromGrid(e.clientY);
  const snapped = clampMinutes(snapMinutes(raw), 0, DAY_MINUTES - DEFAULT_DURATION);
  extDropCol.value = { date, min: snapped };
}

function onColExtDragLeave(date: ISODate, e: DragEvent) {
  const cur = e.currentTarget as HTMLElement | null;
  if (cur && e.relatedTarget instanceof Node && cur.contains(e.relatedTarget)) return;
  if (extDropCol.value?.date === date) extDropCol.value = null;
}

function onColExtDrop(date: ISODate, e: DragEvent) {
  const hit = extDropCol.value;
  extDropCol.value = null;
  if (!canEdit()) return;
  const taskId = getDraggedTaskId(e);
  if (!taskId) return;
  e.preventDefault();
  const s = hit && hit.date === date
    ? hit.min
    : clampMinutes(snapMinutes(minFromGrid(e.clientY)), 0, DAY_MINUTES - DEFAULT_DURATION);
  void dropTaskToDate(taskId, date, formatMinToHHMM(s), DEFAULT_DURATION);
}

function onDayHeadExtDragOver(date: ISODate, e: DragEvent) {
  if (!canEdit() || !hasTaskDragPayload(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  extDropHeadDate.value = date;
}

function onDayHeadExtDrop(date: ISODate, e: DragEvent) {
  extDropHeadDate.value = '';
  if (!canEdit()) return;
  const taskId = getDraggedTaskId(e);
  if (!taskId) return;
  e.preventDefault();
  void dropTaskToDate(taskId, date);
}

// ---------------------------------------------------------------- Keyboard Shortcuts & Space-Pan

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el?.closest?.('input, textarea, select, [contenteditable="true"]'));
}

function onWindowKeyDown(e: KeyboardEvent) {
  if (isTypingTarget(e.target)) return;
  if (e.code === 'Space' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
    // Only engage space-pan when pointer/focus is inside calendar and no selected event is toggling
    if (!selectedKey.value && rootRef.value?.matches(':hover')) {
      spacePanHeld.value = true;
      e.preventDefault();
    }
  }
}

function onWindowKeyUp(e: KeyboardEvent) {
  if (e.code === 'Space') {
    spacePanHeld.value = false;
  }
}

function onWindowBlur() {
  spacePanHeld.value = false;
}

function onViewKeyDown(e: KeyboardEvent) {
  if (isTypingTarget(e.target)) return;
  if (e.key === 'Escape') {
    if (activeCluster.value) {
      activeCluster.value = null;
      return;
    }
    if (openPopover.value !== 'none') {
      openPopover.value = 'none';
      return;
    }
    if (selectedKey.value && !drag.value) {
      selectedKey.value = '';
      return;
    }
  }

  if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      stepPage(e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (e.key === '[') {
      e.preventDefault();
      stepDayCount(-1);
      return;
    }
    if (e.key === ']') {
      e.preventDefault();
      stepDayCount(1);
      return;
    }
    if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      stepDensity(-1);
      return;
    }
    if (e.key === '=' || e.key === '+') {
      e.preventDefault();
      stepDensity(1);
      return;
    }
    if (e.key === '0') {
      e.preventDefault();
      resetZoom();
      return;
    }
  }

  if (!selectedKey.value) return;
  const allLists: DesktopRenderBlock[][] = [spanningTimedBlocks.value, ...blocksByDate.value.values()];
  for (const list of allLists) {
    const hit = list.find((x) => x.id === selectedKey.value);
    if (!hit?.occ) continue;
    if (e.key === 'Enter') {
      e.preventDefault();
      openEditor({ mode: 'edit', taskId: hit.occ.task.id, date: hit.occ.date });
    } else if (e.key === ' ' && !storeState.readOnly) {
      e.preventDefault();
      onToggleDone(hit.occ);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && canEdit()) {
      e.preventDefault();
      const occ = hit.occ;
      selectedKey.value = '';
      void removeTask(occ.task, occ.date);
    }
    return;
  }
}

// ---------------------------------------------------------------- Live Now Status & Initial Scroll

const todayAllOccurrences = computed(() => {
  const t = now.value;
  return shownTasks.value.flatMap((task) => occurrences(task, t, t));
});
const nowStatus = computed(() => findNowOrNext(todayAllOccurrences.value, nowMin.value));

function scrollToMinute(min: number, smooth = false) {
  const el = scrollRef.value;
  if (!el) return;
  const targetMin = Math.max(0, min - 90);
  el.scrollTo({
    top: (targetMin / 60) * hourHeight.value,
    behavior: smooth && !reduceMotion.value ? 'smooth' : 'auto',
  });
}

function scrollInitial() {
  let earliest = 8 * 60;
  let found = false;
  for (const d of visibleDates.value) {
    for (const o of cachedOccurrences.value.timed.get(d) ?? []) {
      if (o.task.time) {
        const m = parseTimeMin(o.task.time);
        if (!found || m < earliest) {
          earliest = m;
          found = true;
        }
      }
    }
  }
  const target = found ? Math.min(8 * 60, earliest) : 7.5 * 60;
  scrollToMinute(target, false);
}

// ---------------------------------------------------------------- ResizeObserver & Lifecycle

let ro: ResizeObserver | undefined;
function measureViewport() {
  const sc = scrollRef.value;
  if (!sc) return;
  const gap = Math.max(0, sc.offsetWidth - sc.clientWidth);
  scrollbarGapPx.value = gap;
  const w = sc.clientWidth - GUTTER_PX - RIGHT_PAD_PX;
  if (w > 120) trackWidth.value = w;
}

function onGlobalPointerDown(e: PointerEvent) {
  const target = e.target as HTMLElement | null;
  if (openPopover.value !== 'none' && !target?.closest('.dt-ctrl-wrap')) {
    openPopover.value = 'none';
  }
  if (activeCluster.value && !target?.closest('.dt-cluster-pop, .dt-event.cluster')) {
    activeCluster.value = null;
  }
}

onMounted(() => {
  measureViewport();
  if (typeof ResizeObserver !== 'undefined' && scrollRef.value) {
    ro = new ResizeObserver(measureViewport);
    ro.observe(scrollRef.value);
  }
  nowTimer = setInterval(() => {
    nowMin.value = currentMinuteOfDay();
  }, 30_000);
  window.addEventListener('keydown', onWindowKeyDown);
  window.addEventListener('keyup', onWindowKeyUp);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('pointerdown', onGlobalPointerDown);
  void nextTick(scrollInitial);
});

watch([() => ui.flashTask, () => ui.locateRevision], () => {
  if (!ui.flashTask) return;
  for (const list of blocksByDate.value.values()) {
    const hit = list.find((x) => x.occ?.task.id === ui.flashTask);
    if (hit) {
      selectedKey.value = hit.id;
      void nextTick(() => scrollToMinute(hit.startMin, true));
      return;
    }
  }
});

onBeforeUnmount(() => {
  ro?.disconnect();
  stopPhysicsLoop();
  cleanupActiveDrag?.();
  cleanupPanListeners?.();
  stopAutoScroll();
  if (wheelHorizontalSnapTimer) clearTimeout(wheelHorizontalSnapTimer);
  if (wheelVerticalIdleTimer) clearTimeout(wheelVerticalIdleTimer);
  if (nowTimer) clearInterval(nowTimer);
  window.removeEventListener('keydown', onWindowKeyDown);
  window.removeEventListener('keyup', onWindowKeyUp);
  window.removeEventListener('blur', onWindowBlur);
  window.removeEventListener('pointerdown', onGlobalPointerDown);
});
</script>

<template>
  <div
    ref="rootRef"
    class="dt-root"
    :class="{
      dark: isDark,
      'reduce-motion': reduceMotion,
      'is-transforming': isTransforming || activeInteraction !== 'none',
      'is-panning': activeInteraction === 'pan',
      'space-pan-ready': spacePanHeld && activeInteraction === 'none',
      'is-scrub-days': activeInteraction === 'scrub-days',
      'is-scrub-density': activeInteraction === 'scrub-density',
      dragging: !!drag,
      'dragging-move': drag?.kind === 'move',
      'dragging-resize': drag?.kind === 'resize-top' || drag?.kind === 'resize-bottom',
      'dragging-create': drag?.kind === 'create',
      'dragging-span': !!spanDraft,
    }"
    :data-days="displayDaysInt"
    :data-hour-h="Math.round(hourHeight)"
    :data-start-date="viewportStartDate"
    tabindex="-1"
    @mousedown="onRootMouseDown"
    @auxclick="onRootAuxClick"
    @contextmenu="onRootBlankContextMenu"
    @keydown="onViewKeyDown"
  >
    <!-- Unified Subbar: Range Summary + Dual-Axis Zoom Controls (Days 1..14 + Density 22..128px/h) -->
    <div class="dt-subbar">
      <div class="dt-range-group">
        <span class="dt-range">{{ rangeSummary }}</span>
      </div>

      <div class="dt-controls">
        <!-- Horizontal Zoom Capsule: Days (1..14天) -->
        <div class="dt-ctrl-wrap">
          <div class="dt-zoom-capsule" role="group" aria-label="横向缩放：显示天数">
            <button
              type="button"
              class="dt-cap-step"
              :disabled="targetDays <= DESKTOP_MIN_DAYS"
              title="减少显示天数（放大单日列宽，快捷键 [）"
              aria-label="减少显示天数"
              @click="stepDayCount(-1)"
            >
              −
            </button>
            <button
              type="button"
              class="dt-cap-readout is-days"
              :class="{ open: openPopover === 'days' }"
              title="左右拖拽或滚轮自由调整 1–14 天；点击选预设；Alt+滚轮也可横向缩放"
              :aria-expanded="openPopover === 'days'"
              @pointerdown="onDaysPillPointerDown"
              @wheel="onDaysPillWheel"
            >
              <span class="dt-cap-axis" aria-hidden="true">↔</span>
              <span class="dt-cap-val">{{ displayDaysInt }}天</span>
            </button>
            <button
              type="button"
              class="dt-cap-step"
              :disabled="targetDays >= DESKTOP_MAX_DAYS"
              title="增加显示天数（缩小视野，快捷键 ]）"
              aria-label="增加显示天数"
              @click="stepDayCount(1)"
            >
              +
            </button>
          </div>

          <Transition name="dt-pop">
            <div v-if="openPopover === 'days'" class="dt-popover dt-days-pop" role="dialog" aria-label="快速选择显示天数">
              <div class="dt-pop-head">
                <span>显示天数</span>
                <span class="dt-pop-hint">Alt + 滚轮</span>
              </div>
              <div class="dt-preset-grid">
                <button
                  v-for="n in DESKTOP_DAY_PRESETS"
                  :key="n"
                  type="button"
                  class="dt-preset-btn"
                  :class="{ active: targetDays === n }"
                  @click="animateToDayCount(n, false); openPopover = 'none'"
                >
                  {{ n }}天
                </button>
              </div>
              <div class="dt-pop-slider-row">
                <span class="dt-slider-bound">1</span>
                <input
                  type="range"
                  class="dt-range-slider"
                  :min="DESKTOP_MIN_DAYS"
                  :max="DESKTOP_MAX_DAYS"
                  step="1"
                  :value="targetDays"
                  aria-label="拖动调整显示天数"
                  @input="animateToDayCount(Number(($event.target as HTMLInputElement).value), false)"
                />
                <span class="dt-slider-bound">14</span>
              </div>
            </div>
          </Transition>
        </div>

        <!-- Vertical Zoom Capsule: Time Axis Density -->
        <div class="dt-ctrl-wrap">
          <div class="dt-zoom-capsule" role="group" aria-label="纵向缩放：时间轴密度">
            <button
              type="button"
              class="dt-cap-step"
              :disabled="targetHourHeight <= DESKTOP_MIN_HOUR_H + 0.5"
              title="压缩时间轴密度（快捷键 -）"
              aria-label="压缩时间轴密度"
              @click="stepDensity(-1)"
            >
              −
            </button>
            <button
              type="button"
              class="dt-cap-readout is-density"
              :class="{ open: openPopover === 'density' }"
              title="拖拽或滚轮自由调整时间轴密度；点击选预设；Ctrl+滚轮也可纵向缩放"
              :aria-expanded="openPopover === 'density'"
              @pointerdown="onDensityPillPointerDown"
              @wheel="onDensityPillWheel"
            >
              <span class="dt-cap-axis" aria-hidden="true">↕</span>
              <span class="dt-cap-val">{{ densityPct }}%</span>
            </button>
            <button
              type="button"
              class="dt-cap-step"
              :disabled="targetHourHeight >= DESKTOP_MAX_HOUR_H - 0.5"
              title="放大时间轴密度（快捷键 =）"
              aria-label="放大时间轴密度"
              @click="stepDensity(1)"
            >
              +
            </button>
          </div>

          <Transition name="dt-pop">
            <div v-if="openPopover === 'density'" class="dt-popover dt-density-pop" role="dialog" aria-label="选择时间轴密度">
              <div class="dt-pop-head">
                <span>时间轴密度</span>
                <span class="dt-pop-hint">Ctrl + 滚轮</span>
              </div>
              <div class="dt-density-list">
                <button
                  v-for="p in DESKTOP_DENSITY_PRESETS"
                  :key="p.id"
                  type="button"
                  class="dt-preset-btn"
                  :class="{ active: Math.abs(targetHourHeight - p.hourHeight) <= 7 }"
                  @click="animateToHourHeight(p.hourHeight); openPopover = 'none'"
                >
                  {{ p.label }}
                </button>
              </div>
              <div class="dt-pop-slider-row">
                <span class="dt-slider-bound">密</span>
                <input
                  type="range"
                  class="dt-range-slider"
                  :min="DESKTOP_MIN_HOUR_H"
                  :max="DESKTOP_MAX_HOUR_H"
                  step="2"
                  :value="Math.round(targetHourHeight)"
                  aria-label="拖动调整时间轴密度"
                  @input="animateToHourHeight(Number(($event.target as HTMLInputElement).value))"
                />
                <span class="dt-slider-bound">疏</span>
              </div>
            </div>
          </Transition>
        </div>

        <!-- Compact Gesture Guide Popover -->
        <div class="dt-ctrl-wrap">
          <button
            type="button"
            class="dt-icon-btn"
            :class="{ active: openPopover === 'help' }"
            title="缩放与平移手势指南"
            aria-label="缩放与平移手势指南"
            :aria-expanded="openPopover === 'help'"
            @click="togglePopover('help')"
          >
            <span class="dt-help-glyph" aria-hidden="true">?</span>
          </button>

          <Transition name="dt-pop">
            <div v-if="openPopover === 'help'" class="dt-popover dt-help-pop" role="dialog" aria-label="缩放与平移操作指南">
              <div class="dt-pop-head">
                <span>缩放与平移手势</span>
                <button type="button" class="dt-reset-link" @click="resetZoom(); openPopover = 'none'">重置</button>
              </div>
              <div class="dt-help-rows">
                <div class="dt-help-row">
                  <span class="dt-help-lbl">横向调天数 (1–14天)</span>
                  <kbd class="dt-kbd">Alt + 滚轮</kbd>
                </div>
                <div class="dt-help-row">
                  <span class="dt-help-lbl">表头双指 / 快捷缩放</span>
                  <kbd class="dt-kbd">Ctrl + Shift + 滚轮</kbd>
                </div>
                <div class="dt-help-row">
                  <span class="dt-help-lbl">纵向调时间轴密度</span>
                  <kbd class="dt-kbd">Ctrl + 滚轮</kbd>
                </div>
                <div class="dt-help-row">
                  <span class="dt-help-lbl">自由平移日历 (2D)</span>
                  <kbd class="dt-kbd">中键拖拽</kbd>
                </div>
                <div class="dt-help-row">
                  <span class="dt-help-lbl">触控板 / 键盘平移</span>
                  <kbd class="dt-kbd">空格 + 左键</kbd>
                </div>
              </div>
            </div>
          </Transition>
        </div>

        <button
          v-if="!storeState.readOnly"
          type="button"
          class="dt-icon-btn dt-add-btn"
          title="在所选日期新建日程"
          aria-label="新建日程"
          @click="openEditor({ mode: 'new', start: ui.selected, end: ui.selected, time: '09:00', duration: 60 })"
        >
          <FIcon name="add" :size="12" />
        </button>
      </div>
    </div>

    <!-- Sticky Sliding Day Headers + Synchronized All-Day Strip -->
    <div
      class="dt-head"
      :style="{ paddingRight: `${RIGHT_PAD_PX + scrollbarGapPx}px` }"
      @pointerdown="onSurfacePointerDown"
      @wheel="onCalendarWheel($event, 'head')"
      @touchstart="onTouchStart"
      @touchmove="onTouchMove"
      @touchend="onTouchEnd"
      @touchcancel="onTouchEnd"
    >
      <div class="dt-head-row">
        <div class="dt-axis-cap">全天</div>
        <div class="dt-strip-viewport">
          <div class="dt-days-strip" :style="{ transform: stripTransform }">
            <div
              v-for="d in bufferDates"
              :key="`hd-${d}`"
              class="dt-day-head-slot"
              :style="{ width: `${colWidth.toFixed(2)}px` }"
            >
              <button
                type="button"
                class="dt-day-head"
                :class="[
                  `tier-${headerTier}`,
                  {
                    today: d === now,
                    selected: d === ui.selected,
                    rest: headerMeta(d).isRest,
                    'ext-drop': extDropHeadDate === d,
                  },
                ]"
                title="单击选中，双击缩放到单日视图"
                @click="selectHeaderDay(d)"
                @dblclick="zoomToSingleDay(d)"
                @contextmenu="openSlotContextMenu(d, $event, false)"
                @dragover="onDayHeadExtDragOver(d, $event)"
                @dragleave="extDropHeadDate === d && (extDropHeadDate = '')"
                @drop="onDayHeadExtDrop(d, $event)"
              >
                <template v-if="headerTier === 'wide'">
                  <span class="hd-wide-date">{{ headerMeta(d).month }}月{{ headerMeta(d).num }}日</span>
                  <span class="hd-wd">周{{ headerMeta(d).wd }}</span>
                  <span v-if="headerMeta(d).tag" class="hd-tag">{{ headerMeta(d).tag }}</span>
                  <span v-if="headerMeta(d).count > 0" class="hd-count">{{ headerMeta(d).count }}项</span>
                </template>
                <template v-else-if="headerTier === 'medium'">
                  <span class="hd-wd">周{{ headerMeta(d).wd }}</span>
                  <span class="hd-num">{{ headerMeta(d).num }}</span>
                  <span v-if="headerMeta(d).tag" class="hd-tag">{{ headerMeta(d).tag }}</span>
                </template>
                <template v-else>
                  <span class="hd-sq-wd">{{ headerMeta(d).wd }}</span>
                  <span class="hd-sq-num">{{ headerMeta(d).num }}</span>
                </template>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-if="hasAnyAllDay" class="dt-allday-row">
        <div class="dt-axis-spacer" aria-hidden="true" />
        <div class="dt-strip-viewport dt-allday-viewport">
          <div
            class="dt-allday-strip"
            :style="{ transform: stripTransform, height: `${allDayTrackHeight}px` }"
          >
            <!-- Background day column tracks for alignment, span highlight & drag-create -->
            <div class="dt-allday-cols-bg">
              <div
                v-for="d in bufferDates"
                :key="`adbg-${d}`"
                class="dt-allday-col"
                :class="{ 'span-draft-col': isInSpanDraft(d) }"
                :style="{ width: `${colWidth.toFixed(2)}px` }"
                @pointerdown="onAllDayColPointerDown(d, $event)"
                @contextmenu="openSlotContextMenu(d, $event, false)"
              />
            </div>

            <!-- Continuous Spanning All-Day Bars (unified with Desktop Pinned Widget WeekRow) -->
            <div class="dt-allday-bars">
              <div
                v-for="bar in allDayLayout.bars"
                :key="bar.key"
                class="dt-allday-bar"
                :class="{
                  'is-multi': bar.multiDay,
                  'cont-l': bar.contLeft,
                  'cont-r': bar.contRight,
                  done: bar.occ.done,
                  'sf-dimmed': spotlightStateOf(bar.occ.task) === 'dimmed',
                  'sf-dissolved': spotlightStateOf(bar.occ.task) === 'dissolved',
                }"
                :style="allDayBarStyle(bar)"
                role="button"
                tabindex="0"
                @click="openEditor({ mode: 'edit', taskId: bar.occ.task.id, date: bar.occ.date })"
                @keydown.enter.prevent="openEditor({ mode: 'edit', taskId: bar.occ.task.id, date: bar.occ.date })"
                @contextmenu.prevent.stop="chipMenu(bar.occ, { x: $event.clientX, y: $event.clientY })"
              >
                <span
                  v-if="allDayBarMeta(bar).fill > 0"
                  class="ad-fill"
                  :style="{ width: `${allDayBarMeta(bar).fill * 100}%` }"
                  aria-hidden="true"
                />
                <button
                  v-if="!storeState.readOnly"
                  type="button"
                  class="ad-check"
                  :class="{ checked: bar.occ.done }"
                  :title="bar.occ.done ? '标记为未完成' : '标记为完成'"
                  :aria-label="bar.occ.done ? '标记为未完成' : '标记为完成'"
                  @pointerdown.stop
                  @click.stop="onToggleDone(bar.occ)"
                >
                  <svg v-if="bar.occ.done" viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M2.6 6.2 5 8.5l4.4-4.9" />
                  </svg>
                </button>
                <span class="ad-title">{{ bar.occ.task.title }}</span>
                <span v-if="allDayBarMeta(bar).text" class="ad-meta">{{ allDayBarMeta(bar).text }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Main 24-Hour Scrollable Viewport with Sliding Multi-Day Strip -->
    <div class="dt-viewport">
      <!-- Multi-Day Horizontal Span Create Pill -->
      <Transition name="dt-hud">
        <div v-if="spanDraftSummary" class="dt-span-pill" role="status" aria-live="polite">
          {{ spanDraftSummary }}
        </div>
      </Transition>

      <div
        ref="scrollRef"
        class="dt-scroll"
        @pointerdown="onSurfacePointerDown"
        @wheel="onCalendarWheel($event, 'body')"
        @touchstart="onTouchStart"
        @touchmove="onTouchMove"
        @touchend="onTouchEnd"
        @touchcancel="onTouchEnd"
      >
        <div class="dt-canvas">
          <!-- Left Sticky Time Axis Gutter -->
          <div
            class="dt-axis"
            :style="{ height: `${timelineHeight}px` }"
            aria-hidden="true"
            @wheel.stop="onCalendarWheel($event, 'axis')"
          >
            <div
              v-for="h in HOURS"
              :key="`hr-${h}`"
              class="dt-hour"
              :class="{ occluded: isHourOccluded(h) }"
              :style="{ top: `${(h * hourHeight).toFixed(1)}px` }"
            >
              {{ String(h).padStart(2, '0') }}:00
            </div>
            <template v-if="showFineTicks">
              <div
                v-for="h in HOURS"
                :key="`hr30-${h}`"
                class="dt-hour half-label"
                :style="{ top: `${((h + 0.5) * hourHeight).toFixed(1)}px` }"
              >
                {{ String(h).padStart(2, '0') }}:30
              </div>
            </template>
            <div
              class="dt-hour end-label"
              :class="{ occluded: isHourOccluded(24) }"
              :style="{ top: `${timelineHeight}px` }"
            >
              24:00
            </div>

            <div
              v-if="visibleDates.includes(now)"
              class="dt-now-axis-pill"
              :style="{ top: `${((nowMin / 60) * hourHeight).toFixed(1)}px` }"
            >
              {{ formatMinToHHMM(nowMin) }}
            </div>

            <Transition name="axis-pill">
              <div v-if="pillState" class="dt-drag-pill" :style="{ top: `${pillState.y.toFixed(1)}px` }">
                {{ pillState.label }}
              </div>
            </Transition>
          </div>

          <!-- Horizontal Clipped Sliding Multi-Day Grid -->
          <div
            ref="colsViewportRef"
            class="dt-cols-viewport"
            :style="{ height: `${timelineHeight}px` }"
          >
            <!-- Full-Width Horizontal Hour / Half-Hour / Quarter-Hour Gridlines -->
            <div class="dt-grid-lines" aria-hidden="true">
              <div
                v-for="h in HOURS"
                :key="`hl-${h}`"
                class="dt-hline"
                :style="{ top: `${(h * hourHeight).toFixed(1)}px` }"
              />
              <div class="dt-hline" :style="{ top: `${timelineHeight}px` }" />

              <div
                v-for="h in HOURS"
                :key="`hh-${h}`"
                class="dt-half-line"
                :class="{ visible: showFineTicks || !!drag }"
                :style="{ top: `${((h + 0.5) * hourHeight).toFixed(1)}px` }"
              />

              <template v-if="showFineTicks">
                <div
                  v-for="h in HOURS"
                  :key="`hq1-${h}`"
                  class="dt-quarter-line"
                  :style="{ top: `${((h + 0.25) * hourHeight).toFixed(1)}px` }"
                />
                <div
                  v-for="h in HOURS"
                  :key="`hq3-${h}`"
                  class="dt-quarter-line"
                  :style="{ top: `${((h + 0.75) * hourHeight).toFixed(1)}px` }"
                />
              </template>

              <div
                v-if="visibleDates.includes(now)"
                class="dt-now-hairline"
                :style="{ top: `${((nowMin / 60) * hourHeight).toFixed(1)}px` }"
              />

              <Transition name="guide-fade">
                <div v-if="pillState" class="dt-snap-guide" :style="{ top: `${pillState.y.toFixed(1)}px` }" />
              </Transition>
            </div>

            <!-- GPU-Accelerated Pre-Rendered Day Columns Strip -->
            <div class="dt-cols-strip" :style="{ transform: stripTransform }">
              <div
                v-for="d in bufferDates"
                :key="`col-${d}`"
                :data-date="d"
                class="dt-day-col"
                :class="{
                  today: d === now,
                  selected: d === ui.selected,
                  'drop-target': (drag?.kind === 'move' && drag.targetDate === d) || extDropCol?.date === d,
                  'span-draft-col': isInSpanDraft(d),
                }"
                :style="{ width: `${colWidth.toFixed(2)}px` }"
                @pointerdown="onColPointerDown(d, $event)"
                @dblclick="onColDblClick(d, $event)"
                @contextmenu="openSlotContextMenu(d, $event, true)"
                @dragover="onColExtDragOver(d, $event)"
                @dragleave="onColExtDragLeave(d, $event)"
                @drop="onColExtDrop(d, $event)"
              >
                <div
                  v-if="extDropCol && extDropCol.date === d"
                  class="dt-ext-drop-ghost"
                  :style="{
                    top: `${((extDropCol.min / 60) * hourHeight).toFixed(1)}px`,
                    height: `${((DEFAULT_DURATION / 60) * hourHeight).toFixed(1)}px`,
                    '--ghost-color': workspaceDrag.color || '#3b82f6',
                  }"
                  aria-hidden="true"
                >
                  <span class="edg-title">{{ workspaceDrag.title || '松手安排到此时间' }}</span>
                  <span class="edg-time">{{ formatRangeLabel(extDropCol.min, Math.min(DAY_MINUTES, extDropCol.min + DEFAULT_DURATION), false) }}</span>
                </div>

                <div
                  v-if="d === now"
                  class="dt-now-today-line"
                  :style="{ top: `${((nowMin / 60) * hourHeight).toFixed(1)}px` }"
                  aria-hidden="true"
                >
                  <span class="dt-now-dot" />
                </div>

                <!-- Event Cards & Calico Dynamic Clusters -->
                <div
                  v-for="b in blocksByDate.get(d) ?? []"
                  :key="b.id"
                  class="md-event dt-event"
                  :class="[
                    b.kind,
                    b.kind === 'cluster' ? `cluster-${b.clusterStyle}` : '',
                    {
                      selected: b.isSelected,
                      moving: b.isMoving,
                      resizing: b.isResizing,
                      draft: b.isDraft,
                      'pending-draft': b.isPendingDraft,
                      done: b.done,
                      dense: isClustered || colWidth / Math.max(1, b.colCount) < 115,
                      'sf-dimmed': b.spotlight === 'dimmed' && !b.isMoving && !b.isResizing && !b.isDraft,
                      'sf-dissolved': b.spotlight === 'dissolved' && !b.isMoving && !b.isResizing && !b.isDraft,
                    },
                  ]"
                  :style="blockStyle(b)"
                  @pointerdown="onBlockPointerDown(d, b, $event)"
                  @dblclick.stop="onEditBlock(b)"
                  @contextmenu.prevent.stop="onMenuBlock(b, $event)"
                >
                  <div
                    v-if="b.kind === 'single' && (!b.isDraft || b.isPendingDraft) && !isClustered && !storeState.readOnly"
                    class="resize-handle top"
                    @pointerdown.stop="onResizePointerDown(d, b, 'top', $event)"
                  />

                  <!-- Slim Capsule Cluster (narrow columns / 9-14d) -->
                  <template v-if="b.kind === 'cluster' && b.clusterStyle === 'capsule'">
                    <span class="dt-cap-badge">{{ b.count }}</span>
                    <span v-if="blockPxHeight(b) >= 52" class="dt-cap-dots" aria-hidden="true">
                      <i v-for="(c, ci) in b.colors" :key="ci" :style="{ background: c }" />
                    </span>
                  </template>

                  <!-- Standard Card or Horizontal Cluster Card -->
                  <template v-else>
                    <div class="blk-top">
                      <span v-if="b.kind === 'cluster'" class="blk-title-wrap">
                        <span class="cluster-pips" aria-hidden="true">
                          <i v-for="(c, ci) in b.colors" :key="ci" :style="{ background: c }" />
                        </span>
                        <span class="blk-title">{{ b.title }}</span>
                      </span>
                      <span v-else class="blk-title" :class="titleClampClass(b)">{{ b.title }}</span>

                      <span v-if="showBlockDuration(b)" class="blk-dur">
                        {{ formatDurationLabel(b.endMin - b.startMin) }}
                      </span>
                    </div>

                    <div v-if="showBlockTime(b)" class="blk-time">
                      <span>{{ formatRangeLabel(b.startMin, b.endMin, false) }}</span><span v-if="b.showDuration"> · {{ formatDurationLabel(b.endMin - b.startMin) }}</span><span v-if="b.isDraft && b.spanDaysCount > 1 && b.isSpanHead" class="blk-span-tag"> · 共 {{ b.spanDaysCount }} 天</span>
                    </div>

                    <button
                      v-if="b.kind === 'single' && b.occ && !b.isDraft && !storeState.readOnly && blockPxHeight(b) >= 28 && colWidth / Math.max(1, b.colCount) >= 115"
                      type="button"
                      class="ev-check"
                      :class="{ checked: b.done }"
                      :title="b.done ? '标记为未完成' : '标记为完成'"
                      @pointerdown.stop
                      @click.stop="onToggleDone(b.occ)"
                    >
                      <FIcon :name="b.done ? 'checkMark' : 'completed'" :size="10" />
                    </button>
                  </template>

                  <div
                    v-if="b.kind === 'single' && (!b.isDraft || b.isPendingDraft) && !isClustered && !storeState.readOnly"
                    class="resize-handle bottom"
                    @pointerdown.stop="onResizePointerDown(d, b, 'bottom', $event)"
                  />
                </div>
              </div>

              <!-- Continuous Multi-Day Same-Time-Slot Spanning Layer (GPU-locked with day columns) -->
              <div v-if="spanningTimedBlocks.length" class="dt-span-events-layer">
                <div
                  v-for="sb in spanningTimedBlocks"
                  :key="`span-${sb.id}`"
                  class="md-event dt-event single dt-span-event"
                  :class="{
                    'cont-l': sb.contLeft,
                    'cont-r': sb.contRight,
                    selected: sb.isSelected,
                    moving: sb.isMoving,
                    resizing: sb.isResizing,
                    draft: sb.isDraft,
                    'pending-draft': sb.isPendingDraft,
                    done: sb.done,
                    dense: blockPxHeight(sb) < 34,
                    'sf-dimmed': sb.spotlight === 'dimmed' && !sb.isMoving && !sb.isResizing && !sb.isDraft,
                    'sf-dissolved': sb.spotlight === 'dissolved' && !sb.isMoving && !sb.isResizing && !sb.isDraft,
                  }"
                  :style="spanBlockStyle(sb)"
                  @pointerdown="onBlockPointerDown(sb.date, sb, $event)"
                  @dblclick.stop="onEditBlock(sb)"
                  @contextmenu.prevent.stop="onMenuBlock(sb, $event)"
                >
                  <div
                    v-if="(!sb.isDraft || sb.isPendingDraft) && !storeState.readOnly"
                    class="resize-handle top"
                    @pointerdown.stop="onResizePointerDown(sb.date, sb, 'top', $event)"
                  />

                  <div class="blk-top">
                    <span class="blk-title" :class="titleClampClass(sb)">{{ sb.title }}</span>
                    <span v-if="showSpanDuration(sb)" class="blk-dur">
                      {{ formatDurationLabel(sb.endMin - sb.startMin) }}
                    </span>
                  </div>

                  <div v-if="showSpanTime(sb)" class="blk-time">
                    <span>{{ formatRangeLabel(sb.startMin, sb.endMin, false) }}</span>
                    <span class="blk-span-tag"> · 共 {{ sb.spanDaysCount }} 天</span>
                  </div>

                  <button
                    v-if="sb.occ && !sb.isDraft && !storeState.readOnly && blockPxHeight(sb) >= 28"
                    type="button"
                    class="ev-check"
                    :class="{ checked: sb.done }"
                    :title="sb.done ? '标记为未完成' : '标记为完成'"
                    @pointerdown.stop
                    @click.stop="onToggleDone(sb.occ)"
                  >
                    <FIcon :name="sb.done ? 'checkMark' : 'completed'" :size="10" />
                  </button>

                  <div
                    v-if="(!sb.isDraft || sb.isPendingDraft) && !storeState.readOnly"
                    class="resize-handle bottom"
                    @pointerdown.stop="onResizePointerDown(sb.date, sb, 'bottom', $event)"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Floating Now / Next Status Pill -->
      <button type="button" class="dt-now-float" title="定位到今日当前时段" @click="jumpToday">
        <span class="now-dot" :class="nowStatus.state" aria-hidden="true" />
        <span class="now-text">
          <strong>{{ nowStatus.prefix }}</strong>
          <template v-if="nowStatus.title">：{{ nowStatus.title }}</template>
        </span>
        <span v-if="nowStatus.timeHint" class="now-hint">{{ nowStatus.timeHint }}</span>
      </button>

      <!-- Anchored Desktop Cluster Inspection Popover (Mobile Sheet Parity) -->
      <Transition name="dt-pop">
        <div
          v-if="activeCluster"
          class="dt-cluster-pop"
          role="dialog"
          aria-label="合并时段日程详情"
          :style="{ left: `${activeCluster.x}px`, top: `${activeCluster.y}px` }"
        >
          <header class="dt-cp-head">
            <div class="dt-cp-meta">
              <div class="dt-cp-title">
                {{ formatMD(activeCluster.date) }} · {{ activeCluster.block.count }} 项日程
              </div>
              <div class="dt-cp-sub">
                {{ formatRangeLabel(activeCluster.block.startMin, activeCluster.block.endMin, false) }}
                · {{ formatCalicoDuration(activeCluster.block.endMin - activeCluster.block.startMin) }}
              </div>
            </div>
            <button type="button" class="dt-cp-zoom" @click="zoomIntoActiveCluster">
              <FIcon name="zoomIn" :size="12" />
              <span>放大</span>
            </button>
          </header>
          <div class="dt-cp-list">
            <div
              v-for="occ in activeCluster.block.members"
              :key="occKey(occ)"
              class="dt-cp-item"
              :class="{ done: occ.done }"
              :style="{ '--ev-accent': accentHexOf(occ.task) }"
              @click="openClusterMember(occ)"
            >
              <span class="dt-cp-bar" aria-hidden="true" />
              <div class="dt-cp-item-main">
                <div class="dt-cp-item-title">{{ occ.task.title }}</div>
                <div class="dt-cp-item-time">
                  {{ formatRangeLabel(parseTimeMin(occ.task.time), Math.min(DAY_MINUTES, parseTimeMin(occ.task.time) + durationOf(occ.task)), false) }}
                </div>
              </div>
              <TaskCheckButton
                :checked="occ.done"
                :accent-color="accentHexOf(occ.task)"
                :size="18"
                @toggle="toggleClusterMemberDone(occ)"
              />
            </div>
          </div>
        </div>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.dt-root {
  --dt-surface: #fffdf9;
  --dt-ink: var(--calendar-text, #1d1b1a);
  --dt-muted: rgba(43, 40, 37, 0.48);
  --dt-line: rgba(43, 40, 37, 0.065);
  --dt-half-line: rgba(43, 40, 37, 0.048);
  --dt-quarter-line: rgba(43, 40, 37, 0.028);
  --dt-col-sep: rgba(43, 40, 37, 0.058);
  --dt-pill-bg: rgba(43, 40, 37, 0.055);
  --dt-pill-hover: rgba(43, 40, 37, 0.1);
  --dt-coral: #ee632c;
  --dt-now-red: #e8453c;
  --dt-active-top: #222225;
  --dt-active: #171719;
  --dt-active-ink: #ffffff;
  --dt-active-muted: rgba(255, 255, 255, 0.68);
  --dt-cluster-bg: #eef0f3;
  --dt-cluster-bar: #8d8e98;
  --dt-cluster-border: rgba(43, 40, 37, 0.09);
  --dt-float-bg: rgba(255, 253, 249, 0.94);
  --dt-float-border: rgba(43, 40, 37, 0.09);

  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  outline: none;
  text-shadow: none;
  --text-glow: none;
  user-select: none;
  overflow: hidden;
}

.dt-root.is-panning,
.dt-root.is-panning * {
  cursor: grabbing !important;
}

.dt-root.space-pan-ready,
.dt-root.space-pan-ready * {
  cursor: grab !important;
}

.dt-root.is-scrub-days,
.dt-root.is-scrub-days * {
  cursor: ew-resize !important;
}

.dt-root.is-scrub-density,
.dt-root.is-scrub-density * {
  cursor: ns-resize !important;
}

.dt-root.dragging-move,
.dt-root.dragging-move * {
  cursor: grabbing !important;
}

.dt-root.dragging-resize,
.dt-root.dragging-resize * {
  cursor: ns-resize !important;
}

.dt-root.dragging-create,
.dt-root.dragging-create * {
  cursor: crosshair !important;
}

.dt-root.dragging-span,
.dt-root.dragging-span * {
  cursor: ew-resize !important;
}

/* ---------------------------------------------------------------- Subbar & Dual-Axis Zoom Controls */

.dt-subbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 14px 6px 64px;
  position: relative;
  z-index: 24;
}

.dt-range-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dt-range {
  font-size: 12.5px;
  font-weight: 560;
  color: var(--dt-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dt-controls {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: none;
}

.dt-ctrl-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.dt-zoom-capsule {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 2px;
  border-radius: 999px;
  background: var(--dt-pill-bg);
  border: 1px solid transparent;
  gap: 1px;
}

.dt-cap-step {
  width: 21px;
  height: 21px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--dt-muted);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}

.dt-cap-step:hover:not(:disabled) {
  background: var(--dt-surface);
  color: var(--dt-ink);
}

.dt-cap-step:disabled {
  opacity: 0.34;
  cursor: default;
}

.dt-cap-readout {
  height: 21px;
  padding: 0 8px;
  border: 0;
  border-radius: 999px;
  background: var(--dt-surface);
  color: var(--dt-ink);
  box-shadow: 0 1px 2.5px rgba(20, 18, 16, 0.08);
  font: inherit;
  font-size: 11px;
  font-weight: 640;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: background-color 140ms ease, box-shadow 140ms ease;
}

.dt-cap-readout.is-days {
  cursor: ew-resize;
  min-width: 50px;
  justify-content: center;
}

.dt-cap-readout.is-density {
  cursor: ns-resize;
  min-width: 56px;
  justify-content: center;
}

.dt-cap-readout.open {
  box-shadow: 0 0 0 1.5px var(--dt-coral);
}

.dt-cap-axis {
  font-size: 10px;
  color: var(--dt-muted);
}

.dt-icon-btn {
  width: 26px;
  height: 26px;
  border-radius: 999px;
  border: 1px solid var(--dt-line);
  background: transparent;
  color: var(--dt-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font: inherit;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

.dt-icon-btn:hover,
.dt-icon-btn.active {
  background: var(--dt-pill-bg);
  color: var(--dt-ink);
}

.dt-help-glyph {
  font-size: 11.5px;
  font-weight: 700;
}

/* Inline Zoom & Help Popovers */
.dt-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 60;
  width: 224px;
  padding: 10px 11px;
  border-radius: 13px;
  background: var(--dt-float-bg);
  backdrop-filter: blur(18px);
  border: 1px solid var(--dt-float-border);
  box-shadow:
    0 12px 30px rgba(20, 18, 16, 0.14),
    0 2px 6px rgba(20, 18, 16, 0.06);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.dt-help-pop {
  width: 248px;
}

.dt-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  font-weight: 650;
  color: var(--dt-ink);
}

.dt-pop-hint {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--dt-muted);
}

.dt-reset-link {
  border: 0;
  background: transparent;
  color: var(--dt-coral);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  padding: 1px 4px;
  border-radius: 5px;
}

.dt-reset-link:hover {
  background: rgba(238, 99, 44, 0.1);
}

.dt-preset-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
}

.dt-density-list {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 3px;
}

.dt-preset-btn {
  height: 25px;
  padding: 0 4px;
  border: 1px solid var(--dt-line);
  border-radius: 7px;
  background: transparent;
  color: var(--dt-muted);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background-color 130ms ease, color 130ms ease, border-color 130ms ease;
}

.dt-preset-btn:hover:not(.active) {
  background: var(--dt-pill-bg);
  color: var(--dt-ink);
}

.dt-preset-btn.active {
  background: var(--dt-active);
  border-color: transparent;
  color: var(--dt-active-ink);
}

.dt-pop-slider-row {
  display: flex;
  align-items: center;
  gap: 7px;
}

.dt-slider-bound {
  font-size: 10px;
  font-weight: 600;
  color: var(--dt-muted);
  font-variant-numeric: tabular-nums;
}

.dt-range-slider {
  flex: 1;
  accent-color: var(--dt-coral);
  height: 4px;
  cursor: pointer;
}

.dt-help-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dt-help-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}

.dt-help-lbl {
  color: var(--dt-muted);
}

.dt-kbd {
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--dt-pill-bg);
  border: 1px solid var(--dt-line);
  color: var(--dt-ink);
  font-family: inherit;
  font-size: 10px;
  font-weight: 620;
  white-space: nowrap;
}

.dt-pop-enter-active,
.dt-pop-leave-active {
  transition: opacity 140ms ease;
}
@media (prefers-reduced-motion: no-preference) {
  .dt-pop-enter-active,
  .dt-pop-leave-active {
    transition: opacity 150ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .dt-pop-enter-from,
  .dt-pop-leave-to {
    transform: translateY(-4px) scale(0.96);
  }
}
.dt-pop-enter-from,
.dt-pop-leave-to {
  opacity: 0;
}

/* ---------------------------------------------------------------- Sticky Day Headers & All-Day Row */

.dt-head {
  flex: none;
  border-bottom: 1px solid var(--dt-line);
  padding: 2px 12px 6px 0;
  position: relative;
  z-index: 18;
}

.dt-head-row,
.dt-allday-row {
  display: flex;
  align-items: stretch;
}

.dt-axis-cap {
  width: 64px;
  flex: none;
  padding-right: 12px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  font-size: 10.5px;
  color: var(--dt-muted);
}

.dt-axis-spacer {
  width: 64px;
  flex: none;
}

.dt-strip-viewport {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  position: relative;
}

.dt-days-strip,
.dt-allday-strip {
  display: flex;
  align-items: stretch;
  will-change: transform;
}

.dt-day-head-slot {
  flex: none;
  box-sizing: border-box;
  padding: 0 2px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.dt-day-head {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 4px 6px;
  border-radius: 9px;
  font: inherit;
  color: var(--dt-ink);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color 140ms ease;
  min-width: 0;
}

.dt-day-head:hover {
  background: var(--dt-pill-bg);
}

.dt-day-head.ext-drop {
  background: rgba(238, 99, 44, 0.14);
}

.dt-day-head.tier-wide {
  padding: 5px 10px;
}

.dt-day-head.tier-compact {
  flex-direction: column;
  gap: 2px;
  padding: 3px 2px;
}

.hd-wide-date {
  font-size: 13.5px;
  font-weight: 660;
  letter-spacing: -0.015em;
  font-variant-numeric: tabular-nums;
}

.dt-day-head.today .hd-wide-date {
  color: var(--dt-coral);
}

.hd-wd {
  font-size: 11px;
  color: var(--dt-muted);
  white-space: nowrap;
}

.dt-day-head.rest .hd-wd,
.dt-day-head.rest .hd-sq-wd {
  color: var(--dt-coral);
  opacity: 0.85;
}

.hd-num {
  min-width: 24px;
  height: 22px;
  padding: 0 5px;
  border-radius: 7px;
  font-size: 12.5px;
  font-weight: 620;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dt-day-head.selected:not(.today) .hd-num {
  background: var(--dt-pill-bg);
}

.dt-day-head.today .hd-num {
  background: var(--dt-coral);
  color: #ffffff;
  box-shadow: 0 2px 6px rgba(238, 99, 44, 0.28);
}

.hd-sq-wd {
  font-size: 10px;
  font-weight: 560;
  color: var(--dt-muted);
  line-height: 1.1;
}

.hd-sq-num {
  width: 24px;
  height: 22px;
  border-radius: 7px;
  font-size: 12px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dt-day-head.selected:not(.today) .hd-sq-num {
  background: var(--dt-pill-bg);
}

.dt-day-head.today .hd-sq-num {
  background: var(--dt-coral);
  color: #ffffff;
}

.hd-tag {
  font-size: 10px;
  color: var(--dt-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 64px;
}

.hd-count {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--dt-pill-bg);
  font-size: 10px;
  font-weight: 600;
  color: var(--dt-muted);
  font-variant-numeric: tabular-nums;
}

.dt-allday-row {
  margin-top: 4px;
}

.dt-allday-viewport {
  max-height: 98px;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: none;
}

.dt-allday-viewport::-webkit-scrollbar {
  display: none;
}

.dt-allday-strip {
  position: relative;
  will-change: transform;
}

.dt-allday-cols-bg {
  position: absolute;
  inset: 0;
  display: flex;
}

.dt-allday-col {
  flex: none;
  box-sizing: border-box;
  height: 100%;
  border-left: 1px solid var(--dt-col-sep);
}

.dt-allday-bars {
  position: relative;
  height: 100%;
  pointer-events: none;
}

.dt-allday-bar {
  position: absolute;
  box-sizing: border-box;
  z-index: 2;
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px 0 4px;
  border-radius: 4px;
  font-size: 11.5px;
  font-weight: 580;
  line-height: 1;
  overflow: hidden;
  white-space: nowrap;
  cursor: pointer;
  background: color-mix(in srgb, var(--ev-bar, #64748b) 22%, var(--ws-card-bg, #ffffff));
  border: 1px solid color-mix(in srgb, var(--ev-bar, #64748b) 34%, transparent);
  color: color-mix(in srgb, var(--ev-bar, #334155) 74%, #111111);
  transition:
    background-color 140ms ease,
    border-color 140ms ease,
    filter 200ms ease,
    opacity 200ms ease;
}

.dt-allday-bar:hover {
  background: color-mix(in srgb, var(--ev-bar, #64748b) 30%, var(--ws-card-bg, #ffffff));
}

.dt-allday-bar.is-multi {
  background: var(--ev-bar, #64748b);
  border: 0;
  color: var(--on-bar, #ffffff);
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.06);
}

.dt-allday-bar.is-multi:hover {
  filter: brightness(0.94);
}

.dt-allday-bar.cont-l {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}

.dt-allday-bar.cont-r {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.dt-allday-bar.done {
  opacity: 0.56;
}

.dt-allday-bar.done .ad-title {
  text-decoration: line-through;
}

.ad-fill {
  position: absolute;
  z-index: -1;
  left: 0;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--ev-bar, #64748b) 78%, #000000);
  pointer-events: none;
}

.ad-check {
  flex: none;
  width: 12px;
  height: 12px;
  padding: 0;
  border-radius: 50%;
  border: 1.2px solid color-mix(in srgb, var(--ev-bar, #64748b) 72%, currentColor);
  background: transparent;
  display: inline-grid;
  place-items: center;
  cursor: pointer;
}

.dt-allday-bar.is-multi .ad-check {
  border-color: color-mix(in srgb, var(--on-bar, #ffffff) 86%, transparent);
}

.ad-check.checked {
  background: currentColor;
  border-color: currentColor;
}

.ad-check svg {
  width: 10px;
  height: 10px;
  fill: none;
  stroke: var(--ws-card-bg, #ffffff);
  stroke-width: 1.8;
}

.dt-allday-bar.is-multi .ad-check.checked {
  background: rgba(255, 255, 255, 0.25);
  border-color: var(--on-bar, #ffffff);
}

.dt-allday-bar.is-multi .ad-check svg {
  stroke: var(--on-bar, #ffffff);
}

.ad-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.ad-meta {
  font-size: 10.5px;
  opacity: 0.88;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.dt-allday-bar.sf-dimmed {
  filter: grayscale(1) saturate(0.08);
  opacity: 0.55;
}

.dt-allday-bar.sf-dissolved {
  filter: grayscale(1) blur(6px);
  opacity: 0;
  pointer-events: none;
}

/* ---------------------------------------------------------------- Viewport, HUD & Timeline Grid */

.dt-viewport {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}

.dt-hud-enter-active,
.dt-hud-leave-active {
  transition: opacity 140ms ease;
}
@media (prefers-reduced-motion: no-preference) {
  .dt-hud-enter-active,
  .dt-hud-leave-active {
    transition: opacity 150ms ease, transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .dt-hud-enter-from,
  .dt-hud-leave-to {
    transform: translateY(-4px) scale(0.93);
  }
}
.dt-hud-enter-from,
.dt-hud-leave-to {
  opacity: 0;
}

.dt-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  touch-action: pan-y;
}

.dt-canvas {
  display: flex;
  align-items: flex-start;
  padding: 14px 12px 56px 0;
  position: relative;
}

.dt-axis {
  width: 64px;
  flex: none;
  position: relative;
}

.dt-hour {
  position: absolute;
  left: 0;
  right: 0;
  padding-right: 12px;
  transform: translateY(-50%);
  text-align: right;
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--dt-muted);
  line-height: 1;
  pointer-events: none;
  transition: opacity 120ms ease;
}

.dt-hour.half-label {
  font-size: 9.5px;
  opacity: 0.52;
}

.dt-hour.end-label {
  opacity: 0.5;
}

.dt-hour.occluded {
  opacity: 0;
}

.dt-now-axis-pill {
  position: absolute;
  right: 8px;
  transform: translateY(-50%);
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dt-now-red);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  z-index: 16;
  pointer-events: none;
}

.dt-drag-pill {
  position: absolute;
  right: 8px;
  transform: translateY(-50%);
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--dt-active);
  color: var(--dt-active-ink);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 3px 10px rgba(18, 16, 15, 0.22);
  z-index: 22;
  pointer-events: none;
}

.dt-cols-viewport {
  flex: 1;
  min-width: 0;
  position: relative;
  overflow: hidden;
}

.dt-grid-lines {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.dt-hline {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: var(--dt-line);
}

.dt-half-line {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  border-top: 1px dashed var(--dt-half-line);
  opacity: 0;
  transition: opacity 150ms ease;
}

.dt-half-line.visible {
  opacity: 1;
}

.dt-quarter-line {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  border-top: 1px dotted var(--dt-quarter-line);
}

.dt-now-hairline {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: rgba(232, 69, 60, 0.22);
  z-index: 8;
}

.dt-snap-guide {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: rgba(24, 24, 27, 0.16);
  z-index: 9;
}

.dt-cols-strip {
  position: relative;
  height: 100%;
  display: flex;
  will-change: transform;
}

.dt-day-col {
  flex: none;
  box-sizing: border-box;
  position: relative;
  height: 100%;
  border-left: 1px solid var(--dt-col-sep);
  transition: background-color 140ms ease;
}

.dt-day-col.today {
  background: rgba(238, 99, 44, 0.025);
}

.dt-span-pill {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 24;
  height: 26px;
  padding: 0 12px;
  border-radius: 999px;
  background: var(--dt-float-bg);
  backdrop-filter: blur(14px);
  border: 1px solid color-mix(in srgb, var(--dt-coral) 38%, transparent);
  color: var(--dt-ink);
  box-shadow: 0 4px 14px rgba(20, 18, 16, 0.12);
  display: inline-flex;
  align-items: center;
  font-size: 11.5px;
  font-weight: 620;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.dt-day-col.span-draft-col,
.dt-allday-col.span-draft-col {
  background: color-mix(in srgb, var(--dt-coral) 10%, transparent);
}

.dt-day-col.drop-target {
  background: rgba(238, 99, 44, 0.07);
}

.dt-now-today-line {
  position: absolute;
  left: 0;
  right: 0;
  height: 1.5px;
  background: var(--dt-now-red);
  z-index: 12;
  pointer-events: none;
}

.dt-now-dot {
  position: absolute;
  left: -3.5px;
  top: -3px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dt-now-red);
}

.dt-ext-drop-ghost {
  position: absolute;
  left: 3px;
  right: 3px;
  border-radius: 4px;
  padding: 5px 9px;
  background: color-mix(in srgb, var(--ghost-color) 18%, var(--dt-surface));
  border: 1.5px dashed var(--ghost-color);
  z-index: 18;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.edg-title {
  font-size: 11.5px;
  font-weight: 650;
  color: var(--dt-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.edg-time {
  font-size: 10px;
  color: var(--dt-muted);
  font-variant-numeric: tabular-nums;
}

/* ---------------------------------------------------------------- Event Cards & Dynamic Clusters */

.dt-event {
  position: absolute;
  box-sizing: border-box;
  border-radius: 4px;
  padding: 5px 8px 5px 10px;
  overflow: hidden;
  cursor: grab;
  z-index: 12;
  transition:
    left 260ms cubic-bezier(0.22, 1, 0.36, 1),
    width 260ms cubic-bezier(0.22, 1, 0.36, 1),
    top 180ms cubic-bezier(0.22, 1, 0.36, 1),
    height 180ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 150ms ease,
    border-color 150ms ease,
    box-shadow 160ms ease,
    opacity 200ms ease,
    filter 200ms ease;
}

.dt-span-events-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.dt-span-event {
  pointer-events: auto;
  z-index: 11;
}

.dt-span-event:hover {
  z-index: 16;
}

.dt-span-event.cont-l {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  border-left: none;
}

.dt-span-event.cont-r {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
  border-right: none;
}

/* Lockstep 60/120fps: disable layout property transitions while zooming, panning, or drag-creating! */
.dt-root.is-transforming .dt-event,
.dt-root.dragging-create .dt-event.draft {
  transition: background-color 150ms ease, opacity 180ms ease;
}

.dt-event.single.selected:not(.draft) {
  background: linear-gradient(180deg, var(--dt-active-top) 0%, var(--dt-active) 100%);
  border-color: transparent;
  color: var(--dt-active-ink);
  box-shadow: 0 4px 12px rgba(15, 14, 13, 0.18);
  z-index: 17;
}

.dt-event.single.selected:not(.draft) .blk-time,
.dt-event.single.selected:not(.draft) .blk-dur,
.dt-event.single.selected:not(.draft) .blk-span-tag {
  color: var(--dt-active-muted);
}

.dt-event.moving,
.dt-event.resizing {
  box-shadow:
    0 16px 32px -6px rgba(15, 14, 13, 0.28),
    0 4px 10px -2px rgba(15, 14, 13, 0.16);
  z-index: 26;
}

.dt-event.cluster {
  background: var(--dt-cluster-bg);
  border: 1px solid var(--dt-cluster-border);
  box-shadow:
    0 2px 0 -1px rgba(43, 40, 37, 0.08),
    0 4px 0 -2px rgba(43, 40, 37, 0.04);
  color: var(--dt-ink);
  cursor: pointer;
}

.dt-event.cluster:hover {
  filter: brightness(0.97);
}

.dt-event.cluster.cluster-capsule {
  padding: 5px 4px;
  border-radius: 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 5px;
}

.dt-cap-badge {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #ffffff;
  color: #18181a;
  font-size: 11px;
  font-weight: 720;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
  flex: none;
}

.dt-cap-dots {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}

.dt-cap-dots i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  display: block;
}

.dt-event.sf-dimmed,
.dt-allday-bar.sf-dimmed {
  filter: grayscale(1) saturate(0.08);
  opacity: 0.6;
  background: #eae9e6 !important;
  color: rgba(28, 25, 23, 0.5) !important;
}

.dt-event.sf-dissolved,
.dt-allday-bar.sf-dissolved {
  filter: grayscale(1) blur(6px);
  opacity: 0;
  transform: scale(0.955);
  pointer-events: none;
}

.dt-event.draft {
  pointer-events: none;
  background: color-mix(in srgb, var(--ev-bar, #ee632c) 20%, var(--dt-surface));
  border: 1.5px solid var(--ev-bar, #ee632c);
  color: var(--dt-ink);
  z-index: 26;
}

.dt-event.draft .blk-time,
.dt-event.draft .blk-dur,
.dt-event.draft .blk-span-tag {
  color: color-mix(in srgb, var(--ev-bar, #ee632c) 68%, var(--dt-ink));
}

.dt-event.draft.pending-draft {
  pointer-events: auto;
  cursor: grab;
  border-style: dashed;
  z-index: 22;
}

.dt-event.done {
  opacity: 0.58;
}

.dt-event.done .blk-title {
  text-decoration: line-through;
}

.dt-event.dense {
  padding: 2px 5px 2px 7px;
  border-radius: 4px;
}

.dt-span-event.draft:not(.pending-draft) {
  pointer-events: none;
}

.blk-span-tag {
  font-weight: 600;
  opacity: 0.9;
}

.blk-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
  padding-right: 12px;
}

.dt-event.dense .blk-top {
  padding-right: 0;
}

.blk-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.cluster-pips {
  display: inline-flex;
  align-items: center;
  gap: 2.5px;
  flex: none;
}

.cluster-pips i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  display: block;
}

.blk-title {
  font-size: 12px;
  font-weight: 620;
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.dt-event.dense .blk-title {
  font-size: 11px;
}

.blk-title.clamp-1 {
  white-space: nowrap;
}

.blk-title.clamp-2,
.blk-title.clamp-3 {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  white-space: normal;
  word-break: break-word;
}

.blk-title.clamp-2 {
  -webkit-line-clamp: 2;
}

.blk-title.clamp-3 {
  -webkit-line-clamp: 3;
}

.blk-dur {
  flex: none;
  font-size: 10px;
  font-weight: 560;
  font-variant-numeric: tabular-nums;
  opacity: 0.74;
}

.blk-time {
  margin-top: 2px;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ev-check {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: inherit;
  opacity: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: opacity 130ms ease, background-color 130ms ease;
}

.dt-event:hover .ev-check,
.ev-check.checked {
  opacity: 0.72;
}

.ev-check:hover {
  opacity: 1 !important;
  background: rgba(128, 128, 128, 0.18);
}

.resize-handle {
  position: absolute;
  left: 8px;
  right: 8px;
  height: 7px;
  cursor: ns-resize;
  touch-action: none;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
}

.resize-handle.top {
  top: 0;
}

.resize-handle.bottom {
  bottom: 0;
}

.resize-handle::after {
  content: '';
  width: 22px;
  height: 2.5px;
  border-radius: 999px;
  background: currentColor;
  opacity: 0;
  transition: opacity 130ms ease;
}

.resize-handle:hover::after,
.dt-event.resizing .resize-handle::after {
  opacity: 0.42;
}

/* ---------------------------------------------------------------- Floating Now Pill & Cluster Popover */

.dt-now-float {
  position: absolute;
  right: 18px;
  bottom: 12px;
  z-index: 22;
  height: 32px;
  max-width: min(300px, calc(100% - 88px));
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--dt-float-border);
  background: var(--dt-float-bg);
  backdrop-filter: blur(18px);
  box-shadow: 0 6px 20px rgba(20, 18, 16, 0.12);
  color: var(--dt-ink);
  font: inherit;
  font-size: 11.5px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
  transition: transform 160ms ease, box-shadow 160ms ease;
}

.dt-now-float:hover {
  transform: translateY(-1px);
  box-shadow: 0 8px 24px rgba(20, 18, 16, 0.16);
}

.now-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--dt-muted);
}

.now-dot.now {
  background: var(--dt-coral);
  box-shadow: 0 0 0 3px rgba(238, 99, 44, 0.22);
}

.now-dot.next {
  background: #2f9e44;
}

.now-dot.allday {
  background: #3b82f6;
}

.now-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.now-hint {
  flex: none;
  font-size: 10.5px;
  color: var(--dt-muted);
  font-variant-numeric: tabular-nums;
}

.dt-cluster-pop {
  position: absolute;
  z-index: 28;
  width: 286px;
  max-height: 320px;
  border-radius: 14px;
  background: var(--dt-float-bg);
  backdrop-filter: blur(20px);
  border: 1px solid var(--dt-float-border);
  box-shadow:
    0 16px 36px rgba(15, 18, 24, 0.16),
    0 2px 6px rgba(15, 18, 24, 0.06);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.dt-cp-head {
  padding: 10px 12px;
  border-bottom: 1px solid var(--dt-line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dt-cp-meta {
  min-width: 0;
}

.dt-cp-title {
  font-size: 12.5px;
  font-weight: 680;
  color: var(--dt-ink);
}

.dt-cp-sub {
  font-size: 10.5px;
  color: var(--dt-muted);
  font-variant-numeric: tabular-nums;
  margin-top: 1px;
}

.dt-cp-zoom {
  height: 25px;
  padding: 0 9px;
  border-radius: 999px;
  border: 0;
  background: var(--dt-active);
  color: var(--dt-active-ink);
  font: inherit;
  font-size: 11px;
  font-weight: 620;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  flex: none;
}

.dt-cp-list {
  padding: 6px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dt-cp-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border-radius: 9px;
  cursor: pointer;
  transition: background-color 130ms ease;
}

.dt-cp-item:hover {
  background: var(--dt-pill-bg);
}

.dt-cp-item.done {
  opacity: 0.56;
}

.dt-cp-item.done .dt-cp-item-title {
  text-decoration: line-through;
}

.dt-cp-bar {
  width: 3px;
  height: 24px;
  border-radius: 999px;
  background: var(--ev-accent, #64748b);
  flex: none;
}

.dt-cp-item-main {
  flex: 1;
  min-width: 0;
}

.dt-cp-item-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--dt-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dt-cp-item-time {
  font-size: 10.5px;
  color: var(--dt-muted);
  font-variant-numeric: tabular-nums;
}

.axis-pill-enter-active,
.axis-pill-leave-active {
  transition: opacity 130ms ease;
}
.axis-pill-enter-from,
.axis-pill-leave-to {
  opacity: 0;
}
.guide-fade-enter-active,
.guide-fade-leave-active {
  transition: opacity 120ms ease;
}
.guide-fade-enter-from,
.guide-fade-leave-to {
  opacity: 0;
}
</style>

<style>
/* Unscoped Dark-Mode Tokens for DesktopCalendarTimeline (Vite 8 + LightningCSS safe) */
html[data-ws-theme='dark'] .dt-root {
  --dt-surface: #1b1d23;
  --dt-ink: #f2f0eb;
  --dt-muted: rgba(242, 240, 235, 0.52);
  --dt-line: rgba(255, 255, 255, 0.075);
  --dt-half-line: rgba(255, 255, 255, 0.05);
  --dt-quarter-line: rgba(255, 255, 255, 0.032);
  --dt-col-sep: rgba(255, 255, 255, 0.06);
  --dt-pill-bg: rgba(255, 255, 255, 0.08);
  --dt-pill-hover: rgba(255, 255, 255, 0.14);
  --dt-active-top: #f7f5f0;
  --dt-active: #e9e6de;
  --dt-active-ink: #141518;
  --dt-active-muted: rgba(20, 21, 24, 0.65);
  --dt-cluster-bg: rgba(255, 255, 255, 0.11);
  --dt-cluster-bar: rgba(255, 255, 255, 0.44);
  --dt-cluster-border: rgba(255, 255, 255, 0.12);
  --dt-float-bg: rgba(24, 26, 32, 0.94);
  --dt-float-border: rgba(255, 255, 255, 0.11);
}

html[data-ws-theme='dark'] .dt-root .dt-event.cluster .dt-cap-badge {
  background: #141518;
  color: #f2f0eb;
}

html[data-ws-theme='dark'] .dt-root .dt-snap-guide {
  background: rgba(255, 250, 240, 0.2);
}

html[data-ws-theme='dark'] .dt-root .dt-event.sf-dimmed,
html[data-ws-theme='dark'] .dt-root .dt-allday-bar.sf-dimmed {
  background: #22242b !important;
  color: rgba(242, 240, 235, 0.44) !important;
}

html[data-ws-theme='dark'] .dt-root .dt-allday-bar:not(.is-multi) {
  background: color-mix(in srgb, var(--ev-bar, #64748b) 28%, #181a20);
  border-color: color-mix(in srgb, var(--ev-bar, #64748b) 44%, transparent);
  color: color-mix(in srgb, var(--ev-bar, #cbd5e1) 32%, #ffffff);
}
</style>
