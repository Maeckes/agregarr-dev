import { describe, expect, it, vi } from 'vitest';
import Settings from './settings';

const makeSettings = (configs: { id: string; autoPoster?: boolean }[]) => {
  const settings = new Settings();
  const save = vi
    .spyOn(settings, 'save')
    .mockImplementation(() => undefined as never);
  const data = (
    settings as unknown as {
      data: {
        plex: { collectionConfigs: { id: string; autoPoster?: boolean }[] };
        completedMigrations?: string[];
      };
    }
  ).data;
  data.plex.collectionConfigs = configs;
  return { settings, save, data };
};

describe('migrateDisableAutoPosters', () => {
  it('turns auto posters off for every collection once', () => {
    const { settings, data, save } = makeSettings([
      { id: '1' },
      { id: '2', autoPoster: true },
      { id: '3', autoPoster: false },
    ]);

    settings.migrateDisableAutoPosters();

    expect(data.plex.collectionConfigs.map((c) => c.autoPoster)).toEqual([
      false,
      false,
      false,
    ]);
    expect(data.completedMigrations).toContain('disable-auto-posters');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('leaves collections alone after it has run', () => {
    const { settings, data } = makeSettings([{ id: '1' }]);
    settings.migrateDisableAutoPosters();
    data.plex.collectionConfigs = [{ id: '1', autoPoster: true }];

    settings.migrateDisableAutoPosters();

    expect(data.plex.collectionConfigs[0].autoPoster).toBe(true);
  });
});
