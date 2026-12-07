import type { ISODate } from '@/types';
import type { Occurrence } from '@/lib/recur';
import { diffDays } from '@/lib/date';
import { clamp, rubberBand } from '@/lib/calicoTimeline';

export const DESKTOP_MIN_DAYS = 1;
export const DESKTOP_MAX_DAYS = 14;
export const DESKTOP_DEFAULT_DAYS = 5;
export const DESKTOP_DAY_PRESETS = [1, 2, 3, 4, 5, 7, 10, 14] as const;

export const DESKTOP_MIN_HOUR_H = 22;
export const DESKTOP_MAX_HOUR_H = 128;
export const DESKTOP_DEFAULT_HOUR_H = 60;

export const DESKTOP_DENSITY_PRESETS = [
  { id: 'overview', label: '全览', hourHeight: 28 },
  { id: 'compact', label: '紧凑', hourHeight: 38 },
  { id: 'standard', label: '标准', hourHeight: 60 },
  { id: 'spacious', label: '宽松', hourHeight: 84 },
  { id: 'detail', label: '详尽', hourHeight: 112 },
] as const;

export type DesktopHeaderTier = 'wide' | 'medium' | 'compact';

/**
 * Normalizes WheelEvent delta across pixel (mode 0), line (mode 1), and page (mode 2)
 * so notched mice and precision trackpads produce consistent zoom/pan magnitudes.
 */
export function normalizeWheelDelta(delta: number, deltaMode = 0): number {
  if (!Number.isFinite(delta) || delta === 0) return 0;
  let px = delta;
  if (deltaMode === 1) px *= 32;
  else if (deltaMode === 2) px *= 320;
  return clamp(px, -240, 240);
}

/**
 * Smooth exponential vertical zoom (hour height in px/hr).
 * Negative deltaY (scroll up / trackpad spread) zooms IN (larger hourHeight).
 * Positive deltaY (scroll down / trackpad pinch) zooms OUT (smaller hourHeight).
 */
export function computeWheelHourHeight(
  currentH: number,
  deltaY: number,
  deltaMode = 0,
  allowRubberBand = false,
): number {
  const norm = normalizeWheelDelta(deltaY, deltaMode);
  if (norm === 0) return clamp(currentH, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H);
  const factor = Math.exp(-norm * 0.0024);
  const raw = currentH * factor;
  if (allowRubberBand) {
    return clamp(rubberBand(raw, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H, 0.22), 18, 138);
  }
  return clamp(raw, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H);
}

/**
 * Smooth exponential horizontal zoom (continuous visible days).
 * Negative delta (scroll up / spread) zooms IN to FEWER days (wider columns).
 * Positive delta (scroll down / pinch) zooms OUT to MORE days (wider horizon).
 */
export function computeWheelDays(
  currentDays: number,
  delta: number,
  deltaMode = 0,
  allowRubberBand = true,
): number {
  const norm = normalizeWheelDelta(delta, deltaMode);
  if (norm === 0) return clamp(currentDays, DESKTOP_MIN_DAYS, DESKTOP_MAX_DAYS);
  const factor = Math.exp(norm * 0.0022);
  const raw = currentDays * factor;
  if (allowRubberBand) {
    return clamp(rubberBand(raw, DESKTOP_MIN_DAYS, DESKTOP_MAX_DAYS, 0.24), 0.78, 15.2);
  }
  return clamp(raw, DESKTOP_MIN_DAYS, DESKTOP_MAX_DAYS);
}

/**
 * Maps a 2-finger horizontal pinch ratio on touchscreens to continuous desktop days (1..14)
 * with rubber-band resistance at both bounds.
 */
export function computeDesktopPinchedDays(startDays: number, startDx: number, curDx: number): number {
  const safeStart = Math.max(32, startDx);
  const safeCur = Math.max(18, curDx);
  const raw = startDays * (safeStart / safeCur);
  return clamp(rubberBand(raw, DESKTOP_MIN_DAYS, DESKTOP_MAX_DAYS, 0.22), 0.78, 15.2);
}

/**
 * Maps a 2-finger vertical pinch ratio on touchscreens to continuous desktop hourHeight (22..128).
 */
export function computeDesktopPinchedHourHeight(startHourH: number, startDy: number, curDy: number): number {
  const safeStart = Math.max(32, startDy);
  const safeCur = Math.max(16, curDy);
  const raw = startHourH * (safeCur / safeStart);
  return clamp(rubberBand(raw, DESKTOP_MIN_HOUR_H, DESKTOP_MAX_HOUR_H, 0.2), 18, 138);
}

/** Snaps a continuous floating day count to any integer day between 1 and 14. */
export function snapDesktopDays(continuousDays: number): number {
  return Math.round(clamp(continuousDays, DESKTOP_MIN_DAYS, DESKTOP_MAX_DAYS));
}

/**
 * Consumes whole-column horizontal pan offsets into integer day shifts so panning
 * stays seamlessly inside the pre-rendered buffer regardless of drag distance.
 */
export function consumeDayPanShift(
  panOffsetPx: number,
  colWidth: number,
): { dayDelta: number; remainderPx: number } {
  const safeW = Math.max(16, colWidth);
  if (panOffsetPx <= -safeW) {
    const dayDelta = Math.floor(-panOffsetPx / safeW);
    return {
      dayDelta,
      remainderPx: panOffsetPx + dayDelta * safeW,
    };
  }
  if (panOffsetPx >= safeW) {
    const dayDelta = -Math.floor(panOffsetPx / safeW);
    return {
      dayDelta,
      remainderPx: panOffsetPx + dayDelta * safeW,
    };
  }
  return { dayDelta: 0, remainderPx: panOffsetPx };
}

/**
 * Computes the horizontal pan offset & integer day shift required to keep the exact
 * date/time-column position under `pointerX` stationary while zooming from `oldDays` to `newDays`.
 */
export function computeAnchoredHorizontalZoom(params: {
  trackWidth: number;
  oldDays: number;
  newDays: number;
  panOffsetPx: number;
  pointerX: number;
}): { dayDelta: number; nextPanOffsetPx: number } {
  const safeTrack = Math.max(120, params.trackWidth);
  const oldColW = safeTrack / Math.max(0.75, params.oldDays);
  const newColW = safeTrack / Math.max(0.75, params.newDays);
  const focalX = clamp(params.pointerX, 0, safeTrack);
  const focalDayOffset = (focalX - params.panOffsetPx) / oldColW;
  const rawNextPan = focalX - focalDayOffset * newColW;
  const { dayDelta, remainderPx } = consumeDayPanShift(rawNextPan, newColW);
  return {
    dayDelta,
    nextPanOffsetPx: remainderPx,
  };
}

/**
 * Computes the vertical scrollTop required to keep the minute under `pointerY`
 * anchored in place while changing `hourHeight` from `oldHourH` to `newHourH`.
 */
export function computeAnchoredScrollTop(params: {
  scrollTop: number;
  pointerY: number;
  oldHourH: number;
  newHourH: number;
  viewportHeight: number;
}): number {
  const anchorHour = (params.scrollTop + params.pointerY) / Math.max(1, params.oldHourH);
  const maxScroll = Math.max(0, 24 * params.newHourH - params.viewportHeight + 70);
  return clamp(anchorHour * params.newHourH - params.pointerY, 0, maxScroll);
}

/**
 * Projects horizontal release velocity to decide how many columns to snap by on pan end.
 */
export function computeReleaseDaySnap(
  panOffsetPx: number,
  velocityPxPerSec: number,
  colWidth: number,
): number {
  const safeW = Math.max(16, colWidth);
  const projected = panOffsetPx + velocityPxPerSec * 0.14;
  if (Math.abs(panOffsetPx) < safeW * 0.14 && Math.abs(velocityPxPerSec) < 220) {
    return 0;
  }
  const rawCols = Math.round(-projected / safeW);
  if (rawCols !== 0) return clamp(rawCols, -4, 4);
  if (Math.abs(velocityPxPerSec) > 360) {
    return velocityPxPerSec < 0 ? 1 : -1;
  }
  return 0;
}

/** Adaptive day-header tier driven by measured column width in pixels. */
export function desktopHeaderTier(colWidthPx: number): DesktopHeaderTier {
  if (colWidthPx >= 220) return 'wide';
  if (colWidthPx >= 104) return 'medium';
  return 'compact';
}

/** Show every 2nd hour label when ultra-compact; every hour otherwise. */
export function desktopHourLabelStep(hourHeight: number): 1 | 2 {
  return hourHeight < 30 ? 2 : 1;
}

/** Show :30 half-hour labels and quarter-hour subtle ticks when deeply zoomed in. */
export function showDesktopFineTicks(hourHeight: number): boolean {
  return hourHeight >= 92;
}

/** True when desktop columns are compact enough to fold dense overlaps into Calico clusters. */
export function shouldClusterDesktop(hourHeight: number, colWidthPx: number): boolean {
  return hourHeight <= 35 || colWidthPx < 82;
}

/** Human-friendly density descriptor for HUD pills and tooltips. */
export function formatDensityLabel(hourHeight: number): string {
  const pct = Math.round((hourHeight / DESKTOP_DEFAULT_HOUR_H) * 100);
  if (hourHeight <= 32) return `${pct}% · 全览`;
  if (hourHeight <= 44) return `${pct}% · 紧凑`;
  if (hourHeight <= 72) return `${pct}% · 标准`;
  if (hourHeight <= 98) return `${pct}% · 宽松`;
  return `${pct}% · 详尽`;
}

export interface AllDayStripBar {
  key: string;
  occ: Occurrence;
  /** 0-based start column inside `bufferDates`. */
  col: number;
  /** Number of consecutive columns spanned inside `bufferDates`. */
  span: number;
  /** 0-based vertical track lane (non-overlapping). */
  lane: number;
  /** First visible date of this bar segment inside `bufferDates`. */
  segStart: ISODate;
  /** True when the occurrence begins before `bufferDates[0]`. */
  contLeft: boolean;
  /** True when the occurrence continues past `bufferDates[bufferDates.length - 1]`. */
  contRight: boolean;
  /** True when `occ.start !== occ.end`. */
  multiDay: boolean;
}

/**
 * Packs all-day occurrences across an arbitrary contiguous `bufferDates` strip into
 * continuous spanning horizontal bars (matching Desk MonthView's WeekRow bar layout).
 * Multi-day spans occupy top lanes first; non-overlapping items share lanes tightly.
 */
export function layoutAllDayStrip(
  bufferDates: readonly ISODate[],
  allDayOccs: readonly Occurrence[],
  completedLast = false,
): { bars: AllDayStripBar[]; laneCount: number } {
  if (!bufferDates.length || !allDayOccs.length) {
    return { bars: [], laneCount: 0 };
  }
  const bufStart = bufferDates[0];
  const bufEnd = bufferDates[bufferDates.length - 1];
  const totalCols = bufferDates.length;

  // Deduplicate occurrences overlapping this buffer window
  const seen = new Set<string>();
  const relevant: Occurrence[] = [];
  for (const o of allDayOccs) {
    if (o.end < bufStart || o.start > bufEnd) continue;
    const key = `${o.task.id}@${o.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    relevant.push(o);
  }

  relevant.sort((a, b) => {
    const am = a.start !== a.end ? 0 : 1;
    const bm = b.start !== b.end ? 0 : 1;
    if (am !== bm) return am - bm;
    if (a.start !== b.start) return a.start < b.start ? -1 : 1;
    const al = diffDays(a.start, a.end);
    const bl = diffDays(b.start, b.end);
    if (al !== bl) return bl - al;
    if (completedLast && a.done !== b.done) return a.done ? 1 : -1;
    return a.task.order - b.task.order || a.task.id.localeCompare(b.task.id);
  });

  const used: boolean[][] = Array.from({ length: totalCols }, () => []);
  const bars: AllDayStripBar[] = [];
  let maxLane = -1;

  for (const occ of relevant) {
    const segStart = occ.start < bufStart ? bufStart : occ.start;
    const segEnd = occ.end > bufEnd ? bufEnd : occ.end;
    const col = clamp(diffDays(bufStart, segStart), 0, totalCols - 1);
    const endCol = clamp(diffDays(bufStart, segEnd), col, totalCols - 1);
    const span = endCol - col + 1;

    let lane = 0;
    while (true) {
      let clash = false;
      for (let c = col; c < col + span; c++) {
        if (used[c][lane]) {
          clash = true;
          break;
        }
      }
      if (!clash) break;
      lane++;
    }
    for (let c = col; c < col + span; c++) used[c][lane] = true;
    if (lane > maxLane) maxLane = lane;

    bars.push({
      key: `${occ.task.id}@${occ.date}`,
      occ,
      col,
      span,
      lane,
      segStart,
      contLeft: occ.start < bufStart,
      contRight: occ.end > bufEnd,
      multiDay: occ.start !== occ.end,
    });
  }

  return { bars, laneCount: maxLane + 1 };
}
