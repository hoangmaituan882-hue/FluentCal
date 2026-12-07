import { describe, expect, it } from 'vitest';
import type { Task } from '@/types';
import type { Occurrence } from '@/lib/recur';
import {
  DESKTOP_DEFAULT_HOUR_H,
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
  formatDensityLabel,
  layoutAllDayStrip,
  normalizeWheelDelta,
  shouldClusterDesktop,
  showDesktopFineTicks,
  snapDesktopDays,
} from './desktopTimelineZoom';

describe('desktopTimelineZoom physics & anchoring', () => {
  it('normalizes wheel deltas across pixel, line, and page modes', () => {
    expect(normalizeWheelDelta(100, 0)).toBe(100);
    expect(normalizeWheelDelta(3, 1)).toBe(96);
    expect(normalizeWheelDelta(1, 2)).toBe(240);
    expect(normalizeWheelDelta(-999, 0)).toBe(-240);
    expect(normalizeWheelDelta(0, 0)).toBe(0);
  });

  it('zooms vertical hourHeight smoothly with expected scroll polarity and bounds', () => {
    // Scroll up (deltaY < 0) zooms IN -> larger hourHeight
    const zoomedIn = computeWheelHourHeight(DESKTOP_DEFAULT_HOUR_H, -120, 0);
    expect(zoomedIn).toBeGreaterThan(DESKTOP_DEFAULT_HOUR_H);
    // Scroll down (deltaY > 0) zooms OUT -> smaller hourHeight
    const zoomedOut = computeWheelHourHeight(DESKTOP_DEFAULT_HOUR_H, 120, 0);
    expect(zoomedOut).toBeLessThan(DESKTOP_DEFAULT_HOUR_H);

    // Clamps tightly when rubber-band disabled
    expect(computeWheelHourHeight(DESKTOP_MIN_HOUR_H, 240, 0, false)).toBe(DESKTOP_MIN_HOUR_H);
    expect(computeWheelHourHeight(DESKTOP_MAX_HOUR_H, -240, 0, false)).toBe(DESKTOP_MAX_HOUR_H);
  });

  it('zooms horizontal days smoothly between 1 and 14 with integer snapping', () => {
    // Scroll down (deltaY > 0) zooms OUT -> more days
    const moreDays = computeWheelDays(5, 120, 0, false);
    expect(moreDays).toBeGreaterThan(5);
    // Scroll up (deltaY < 0) zooms IN -> fewer days
    const fewerDays = computeWheelDays(5, -120, 0, false);
    expect(fewerDays).toBeLessThan(5);

    expect(snapDesktopDays(0.8)).toBe(DESKTOP_MIN_DAYS);
    expect(snapDesktopDays(5.6)).toBe(6);
    expect(snapDesktopDays(11.4)).toBe(11);
    expect(snapDesktopDays(15.2)).toBe(DESKTOP_MAX_DAYS);

    expect(computeDesktopPinchedDays(4, 200, 100)).toBeCloseTo(8, 1);
    expect(computeDesktopPinchedHourHeight(60, 160, 80)).toBeCloseTo(30, 1);
  });

  it('keeps the exact column under the mouse cursor stationary during horizontal zoom', () => {
    // 5 days across 1000px -> colWidth = 200px. Cursor at 700px -> day offset 3.5 (midpoint of day index 3).
    const res = computeAnchoredHorizontalZoom({
      trackWidth: 1000,
      oldDays: 5,
      newDays: 3,
      panOffsetPx: 0,
      pointerX: 700,
    });
    const newColW = 1000 / 3;
    // Day index 3 in old frame is now day index (3 - res.dayDelta); its midpoint screen X must equal 700px.
    const midpointX = (3.5 - res.dayDelta) * newColW + res.nextPanOffsetPx;
    expect(midpointX).toBeCloseTo(700, 4);
    expect(Math.abs(res.nextPanOffsetPx)).toBeLessThan(newColW);
  });

  it('keeps the exact timeline minute under the cursor stationary during vertical zoom', () => {
    // At 60px/hr, scrollTop=480 (8:00 at top), pointerY=180 -> 11:00 under cursor.
    const nextTop = computeAnchoredScrollTop({
      scrollTop: 480,
      pointerY: 180,
      oldHourH: 60,
      newHourH: 90,
      viewportHeight: 600,
    });
    // At 90px/hr, 11:00 is at 990px; minus pointerY 180px -> scrollTop = 810px.
    expect(nextTop).toBeCloseTo(810, 4);
  });

  it('recycles infinite horizontal pan offsets into exact integer day shifts', () => {
    // Dragged left 450px across 200px columns -> +2 days forward, -50px remainder
    expect(consumeDayPanShift(-450, 200)).toEqual({ dayDelta: 2, remainderPx: -50 });
    // Dragged right 450px across 200px columns -> -2 days backward, +50px remainder
    expect(consumeDayPanShift(450, 200)).toEqual({ dayDelta: -2, remainderPx: 50 });
    // Sub-column drag -> zero shift
    expect(consumeDayPanShift(-120, 200)).toEqual({ dayDelta: 0, remainderPx: -120 });
  });

  it('computes velocity-aware day snap on pan release', () => {
    expect(computeReleaseDaySnap(-15, 0, 200)).toBe(0);
    expect(computeReleaseDaySnap(-120, -100, 200)).toBe(1);
    expect(computeReleaseDaySnap(130, 120, 200)).toBe(-1);
    expect(computeReleaseDaySnap(-40, -900, 200)).toBe(1);
  });

  it('selects adaptive desktop headers, ticks, clustering, and density labels', () => {
    expect(desktopHeaderTier(280)).toBe('wide');
    expect(desktopHeaderTier(150)).toBe('medium');
    expect(desktopHeaderTier(80)).toBe('compact');

    expect(desktopHourLabelStep(26)).toBe(2);
    expect(desktopHourLabelStep(42)).toBe(1);
    expect(showDesktopFineTicks(96)).toBe(true);
    expect(showDesktopFineTicks(60)).toBe(false);

    expect(shouldClusterDesktop(30, 160)).toBe(true);
    expect(shouldClusterDesktop(60, 74)).toBe(true);
    expect(shouldClusterDesktop(60, 160)).toBe(false);

    expect(formatDensityLabel(60)).toBe('100% · 标准');
    expect(formatDensityLabel(28)).toContain('全览');
    expect(formatDensityLabel(114)).toContain('详尽');
  });

  it('packs multi-day all-day occurrences into continuous unified bars with clean lane packing', () => {
    const dates = ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15'] as const;
    const makeAllDay = (id: string, title: string, start: string, end: string, order = 0): Occurrence => {
      const task: Task = {
        id,
        title,
        start,
        end,
        done: false,
        progress: 0,
        order,
        createdAt: 0,
        updatedAt: 0,
      };
      return { task, date: start, start, end, done: false };
    };

    const { bars, laneCount } = layoutAllDayStrip(dates, [
      makeAllDay('a', '测试验收', '2026-12-11', '2026-12-15', 0),
      makeAllDay('b', '周四单日', '2026-12-10', '2026-12-10', 1),
      makeAllDay('c', '重叠跨日', '2026-12-12', '2026-12-14', 2),
      makeAllDay('d', '越界延续', '2026-12-08', '2026-12-11', 3),
    ]);

    expect(bars).toHaveLength(4);
    const main = bars.find((b) => b.occ.task.id === 'a')!;
    expect(main).toMatchObject({ col: 1, span: 5, multiDay: true, contLeft: false, contRight: false });

    const edge = bars.find((b) => b.occ.task.id === 'd')!;
    expect(edge).toMatchObject({ col: 0, span: 2, multiDay: true, contLeft: true, contRight: false });

    const overlap = bars.find((b) => b.occ.task.id === 'c')!;
    expect(overlap.lane).not.toBe(main.lane);
    expect(laneCount).toBe(2);
  });
});
