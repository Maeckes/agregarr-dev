import type PlexAPI from '@server/api/plexapi';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import PlexHubManager from './PlexHubManager';

function setup(hubTitle: string, titleAfterPromote = hubTitle) {
  const hub = {
    identifier: 'custom.collection.3.26632',
    title: hubTitle,
    promotedToRecommended: true,
    promotedToOwnHome: true,
    promotedToSharedHome: false,
  };
  const calls: string[] = [];
  const plexApi = {
    plexClient: {
      query: vi.fn(async () => ({ MediaContainer: { size: 1, Hub: [hub] } })),
    },
    safeDeleteQuery: vi.fn(async (url: string) => calls.push(`DELETE ${url}`)),
    safePostQuery: vi.fn(async (url: string) => {
      hub.title = titleAfterPromote;
      return calls.push(`POST ${url}`);
    }),
    safePutQuery: vi.fn(async (url: string) => calls.push(`PUT ${url}`)),
    recordWrite: vi.fn(),
    shouldSkipUnchangedWrites: () => false,
  };
  const manager = new PlexHubManager(plexApi as unknown as PlexAPI);
  return { manager, calls };
}

describe('refreshStaleHubTitle', () => {
  it('re-promotes a hub that still has the old title', async () => {
    const { manager, calls } = setup('The Letterboxd Top 250', 'Sundance 2024');
    const refreshed = await manager.refreshStaleHubTitle(
      '3',
      '26632',
      'Sundance 2024'
    );
    expect(refreshed).toBe(true);
    expect(calls[0]).toBe(
      'DELETE /hubs/sections/3/manage/custom.collection.3.26632'
    );
    expect(calls[1]).toBe('POST /hubs/sections/3/manage?metadataItemId=26632');
    expect(calls.some((c) => c.startsWith('PUT'))).toBe(true);
  });

  it('leaves a hub with the current title alone (ignoring LRM marks)', async () => {
    const { manager, calls } = setup('‎Sundance 2024');
    expect(
      await manager.refreshStaleHubTitle('3', '26632', 'Sundance 2024')
    ).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe('refreshStaleHubTitle when Plex keeps the old title', () => {
  it('throws after its retries so the row can be marked', async () => {
    vi.useFakeTimers();
    const { manager } = setup('Old title', 'Old title');
    const result = manager
      .refreshStaleHubTitle('3', '26632', 'New title')
      .catch((e: Error) => e);
    await vi.runAllTimersAsync();
    const error = await result;
    vi.useRealTimers();
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain('New title');
  });
});
