import {
  resolveActiveTheme,
  type CollectionProgram,
} from '@server/lib/collections/program/schedule';
import { TimeRestrictionUtils } from '@server/lib/collections/utils/TimeRestrictionUtils';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';

interface WatchedConfig {
  id: string;
  name?: string;
  subtype?: string;
  randomTheme?: string;
  program?: CollectionProgram;
  customSyncSchedule?: { enabled?: boolean };
  timeRestriction?: Parameters<
    typeof TimeRestrictionUtils.evaluateTimeRestriction
  >[0];
  lastProgramThemeKey?: string;
}

/** What a row should show now: theme and event, '' when off air */
export function programThemeKey(
  config: Pick<WatchedConfig, 'program' | 'randomTheme'>,
  now: Date = new Date()
): string {
  const active = resolveActiveTheme(config.program, config.randomTheme, now);
  return active ? `${active.eventName ?? ''}|${active.theme}` : '';
}

const hasProgram = (c: WatchedConfig) =>
  !!(c.program?.events?.length || c.program?.rotation?.themes?.length);

/**
 * Random rows with their own sync interval only redraw on that interval, so
 * a new genre of the day or an event start would wait for it. Queue a draw
 * for every such row whose theme changed since it last drew.
 */
export async function syncRowsWithNewTheme(now: Date = new Date()) {
  const settings = getSettings();
  const configs = (settings.plex.collectionConfigs ??
    []) as unknown as WatchedConfig[];
  const due = configs.filter(
    (c) =>
      c.subtype === 'random' &&
      c.customSyncSchedule?.enabled &&
      hasProgram(c) &&
      // A row that is off today draws on its first day back
      TimeRestrictionUtils.evaluateTimeRestriction(c.timeRestriction, now)
        .isActive &&
      programThemeKey(c, now) !== (c.lastProgramThemeKey ?? null)
  );
  if (due.length === 0) return 0;

  // First check for a row: remember its theme, it drew for it already
  const changed = due.filter((c) => c.lastProgramThemeKey !== undefined);
  for (const c of due) {
    (c as { lastProgramThemeKey?: string }).lastProgramThemeKey =
      programThemeKey(c, now);
  }
  settings.save();
  if (changed.length === 0) return 0;

  const { IndividualCollectionScheduler } = await import(
    '@server/lib/collections/services/IndividualCollectionScheduler'
  );
  for (const c of changed) {
    logger.info(`Program theme changed, drawing "${c.name}" again`, {
      label: 'Program',
      configId: c.id,
      theme: c.lastProgramThemeKey,
    });
    void IndividualCollectionScheduler.syncNowOnce(c.id);
  }
  return changed.length;
}
