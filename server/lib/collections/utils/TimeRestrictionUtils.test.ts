import { TimeRestrictionUtils } from '@server/lib/collections/utils/TimeRestrictionUtils';
import { describe, expect, it } from 'vitest';

// Wednesday 15 July 2026, noon local time
const WED_15_JUL = new Date(2026, 6, 15, 12, 0, 0);

const days = (on: string[]) => ({
  monday: on.includes('monday'),
  tuesday: on.includes('tuesday'),
  wednesday: on.includes('wednesday'),
  thursday: on.includes('thursday'),
  friday: on.includes('friday'),
  saturday: on.includes('saturday'),
  sunday: on.includes('sunday'),
});

const evaluate = (
  restriction: Parameters<
    typeof TimeRestrictionUtils.evaluateTimeRestriction
  >[0]
) =>
  TimeRestrictionUtils.evaluateTimeRestriction(restriction, WED_15_JUL)
    .isActive;

describe('TimeRestrictionUtils.evaluateTimeRestriction', () => {
  it('is active with Always Active ticked', () => {
    expect(evaluate({ alwaysActive: true })).toBe(true);
  });

  it('is active when Always Active is unticked but no dates or days were saved', () => {
    expect(evaluate({ alwaysActive: false })).toBe(true);
    expect(evaluate({ alwaysActive: false, dateRanges: [] })).toBe(true);
  });

  it('follows the days alone', () => {
    expect(
      evaluate({ alwaysActive: false, weeklySchedule: days(['wednesday']) })
    ).toBe(true);
    expect(
      evaluate({ alwaysActive: false, weeklySchedule: days(['monday']) })
    ).toBe(false);
  });

  it('follows the date ranges alone', () => {
    expect(
      evaluate({
        alwaysActive: false,
        dateRanges: [{ startDate: '01-07', endDate: '31-07' }],
      })
    ).toBe(true);
    expect(
      evaluate({
        alwaysActive: false,
        dateRanges: [{ startDate: '01-12', endDate: '31-12' }],
      })
    ).toBe(false);
  });

  it('needs both to match when both are set', () => {
    const july = [{ startDate: '01-07', endDate: '31-07' }];
    expect(
      evaluate({
        alwaysActive: false,
        dateRanges: july,
        weeklySchedule: days(['wednesday']),
      })
    ).toBe(true);
    expect(
      evaluate({
        alwaysActive: false,
        dateRanges: july,
        weeklySchedule: days(['monday']),
      })
    ).toBe(false);
  });

  it('stays inactive when every day is unticked', () => {
    expect(evaluate({ alwaysActive: false, weeklySchedule: days([]) })).toBe(
      false
    );
  });
});

describe('time window', () => {
  // Fri + Sat 23:00-05:00: Fri night, Sat night, until Sunday 05:00
  const weekendNights = {
    alwaysActive: false,
    weeklySchedule: days(['friday', 'saturday']),
    timeWindow: { start: '23:00', end: '05:00' },
  };
  // 18 Dec 2026 is a Friday
  const at = (day: number, h: number, m = 0) =>
    TimeRestrictionUtils.evaluateTimeRestriction(
      weekendNights,
      new Date(2026, 11, day, h, m)
    ).isActive;

  it('runs past midnight on the days it starts', () => {
    expect(at(18, 22, 59)).toBe(false);
    expect(at(18, 23)).toBe(true);
    expect(at(19, 2)).toBe(true); // Sat 02:00, started Fri
    expect(at(19, 5)).toBe(false);
    expect(at(19, 12)).toBe(false);
    expect(at(19, 23, 30)).toBe(true);
    expect(at(20, 4, 59)).toBe(true); // Sun early, started Sat
    expect(at(20, 23)).toBe(false); // Sunday is off
    expect(at(18, 3)).toBe(false); // Fri early, Thu is off
  });

  it('works with hours only and same-day windows', () => {
    const r = (start: string, end: string, h: number) =>
      TimeRestrictionUtils.evaluateTimeRestriction(
        { alwaysActive: false, timeWindow: { start, end } },
        new Date(2026, 11, 16, h)
      ).isActive;
    expect(r('03:00', '08:00', 2)).toBe(false);
    expect(r('03:00', '08:00', 3)).toBe(true);
    expect(r('03:00', '08:00', 8)).toBe(false);
    expect(r('20:00', '02:00', 1)).toBe(true);
  });

  it('keeps hours across the DST change', () => {
    // 28 Mar 2027 03:30 local (clocks jump 02:00 -> 03:00 in Germany)
    const r = TimeRestrictionUtils.evaluateTimeRestriction(
      { alwaysActive: false, timeWindow: { start: '23:00', end: '05:00' } },
      new Date(2027, 2, 28, 3, 30)
    );
    expect(r.isActive).toBe(true);
  });
});
