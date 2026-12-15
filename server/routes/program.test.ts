import axios from 'axios';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const state = vi.hoisted(() => ({
  configs: [] as Record<string, unknown>[],
  saves: 0,
}));

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    plex: {
      get collectionConfigs() {
        return state.configs;
      },
      set collectionConfigs(v: Record<string, unknown>[]) {
        state.configs = v;
      },
    },
    save: () => {
      state.saves++;
    },
  }),
}));

import programRoutes from './program';

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/program', programRoutes);
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/program`;
});
afterAll(() => server.close());

beforeEach(() => {
  state.saves = 0;
  state.configs = [
    { id: 'a', name: 'Movie night', type: 'letterboxd', subtype: 'random' },
    {
      id: 'b',
      name: 'Shows',
      type: 'mdblist',
      subtype: 'random',
      randomTheme: 'crime',
    },
    { id: 'c', name: 'Fixed', type: 'letterboxd', subtype: 'custom' },
  ];
});

const http = axios.create({ validateStatus: () => true });

describe('program API', () => {
  it('lists only random Letterboxd/MDBList collections with a timeline', async () => {
    const res = await http.get(`${base}?days=10`);
    expect(res.status).toBe(200);
    expect(res.data.collections.map((c: { id: string }) => c.id)).toEqual([
      'a',
      'b',
    ]);
    const shows = res.data.collections[1];
    expect(shows.timeline).toHaveLength(1);
    expect(shows.timeline[0]).toMatchObject({
      theme: 'crime',
      source: 'default',
    });
  });

  it('saves a valid program', async () => {
    const res = await http.put(`${base}/a`, {
      randomTheme: 'cozy',
      program: {
        rotation: { themes: ['drama', ' ', 'thriller'], everyDays: 7 },
        events: [
          { name: 'Xmas', start: 'advent1', end: '26-12', theme: 'christmas' },
        ],
      },
    });
    expect(res.status).toBe(200);
    expect(state.saves).toBe(1);
    expect(state.configs[0]).toMatchObject({
      randomTheme: 'cozy',
      program: { rotation: { themes: ['drama', 'thriller'], everyDays: 7 } },
    });
  });

  it('rejects bad days and non-random collections without saving', async () => {
    const bad = await http.put(`${base}/a`, {
      program: {
        events: [{ name: 'X', start: 'someday', end: '01-01', theme: 'x' }],
      },
    });
    expect(bad.status).toBe(400);
    const fixed = await http.put(`${base}/c`, { randomTheme: 'x' });
    expect(fixed.status).toBe(400);
    expect(state.saves).toBe(0);
  });

  it('bulk update is all or nothing', async () => {
    const res = await http.put(base, {
      collections: [
        { id: 'a', randomTheme: 'noir' },
        { id: 'c', randomTheme: 'x' },
      ],
    });
    expect(res.status).toBe(400);
    expect(state.configs[0].randomTheme).toBeUndefined();
    expect(state.saves).toBe(0);
  });
});

describe('row settings from the program page', () => {
  it('sets title and weekdays, and clears them again', async () => {
    const days = [true, false, false, false, false, true, true];
    const res = await axios.put(`${base}/a`, {
      title: 'Genre: {theme}',
      weekdays: days,
    });
    expect(res.data.title).toBe('Genre: {theme}');
    expect(res.data.weekdays).toEqual(days);
    expect(state.configs[0].template).toBe('Genre: {theme}');

    const cleared = await axios.put(`${base}/a`, { title: '', weekdays: null });
    expect(cleared.data.title).toBe('');
    expect(cleared.data.weekdays).toBeNull();
    expect(state.configs[0].template).toBe('DYNAMIC_RANDOM_TITLE');
  });

  it('sets hours with or without days, and lifts them again', async () => {
    const hours = { start: '23:00', end: '05:00' };
    const res = await axios.put(`${base}/a`, { weekdays: null, hours });
    expect(res.data.hours).toEqual(hours);
    expect(
      (state.configs[0].timeRestriction as { alwaysActive?: boolean })
        ?.alwaysActive
    ).toBe(false);

    const days = [false, false, false, false, false, true, true];
    const both = await axios.put(`${base}/a`, { weekdays: days, hours });
    expect(both.data.weekdays).toEqual(days);
    expect(both.data.hours).toEqual(hours);

    const off = await axios.put(`${base}/a`, { weekdays: null, hours: null });
    expect(off.data.hours).toBeNull();
    expect(off.data.weekdays).toBeNull();
    expect(
      (state.configs[0].timeRestriction as { alwaysActive?: boolean })
        ?.alwaysActive
    ).toBe(true);
    await expect(
      axios.put(`${base}/a`, { hours: { start: '25:00', end: '05:00' } })
    ).rejects.toMatchObject({ response: { status: 400 } });
  });

  it('rejects malformed weekdays', async () => {
    await expect(
      axios.put(`${base}/a`, { weekdays: [true] })
    ).rejects.toMatchObject({ response: { status: 400 } });
  });
});

describe('own and blocked lists', () => {
  it('stores own lists with tags and blocked lists', async () => {
    const res = await axios.put(`${base}/a`, {
      ownLists: [
        { url: 'https://letterboxd.com/me/list/odd/', tags: ['kurios', ' '] },
      ],
      ownListsOnly: true,
      blockedLists: ['https://letterboxd.com/x/list/top-250/'],
    });
    expect(res.data.ownLists).toEqual([
      { url: 'https://letterboxd.com/me/list/odd/', tags: ['kurios'] },
    ]);
    expect(res.data.ownListsOnly).toBe(true);
    expect(res.data.blockedLists).toHaveLength(1);
  });

  it('rejects other URLs', async () => {
    await expect(
      axios.put(`${base}/a`, { ownLists: [{ url: 'https://example.com/x' }] })
    ).rejects.toMatchObject({ response: { status: 400 } });
  });
});

describe('row history and problems', () => {
  it('shows past lists newest first with their titles', async () => {
    state.configs[0] = {
      ...state.configs[0],
      randomListHistory: [
        { url: 'https://x/old', usedAt: '2026-12-01T00:00:00Z' },
        {
          url: 'https://x/new',
          usedAt: '2026-12-10T00:00:00Z',
          title: 'Rainy day films',
        },
      ],
    };
    const res = await http.get(`${base}/a`);
    expect(res.data.history).toEqual([
      {
        url: 'https://x/new',
        title: 'Rainy day films',
        at: '2026-12-10T00:00:00Z',
      },
      { url: 'https://x/old', title: '', at: '2026-12-01T00:00:00Z' },
    ]);
    expect(res.data.problem).toBeNull();
  });

  it('flags a failed sync and a stale Plex title', async () => {
    state.configs[0] = { ...state.configs[0], lastSyncError: 'Plex 503' };
    state.configs[1] = { ...state.configs[1], hubTitleStale: 'Crime: Noir' };
    expect((await http.get(`${base}/a`)).data.problem).toContain('Plex 503');
    expect((await http.get(`${base}/b`)).data.problem).toContain('Crime: Noir');
  });
});

describe('like a list', () => {
  it('keeps it with the theme the row plays now and can take it back', async () => {
    const url = 'https://mdblist.com/lists/a/crime-gems';
    let res = await http.put(`${base}/b`, { like: url, title: 'Crime gems' });
    expect(res.status).toBe(200);
    expect(res.data.likedLists).toEqual([
      { url, title: 'Crime gems', tags: ['crime'] },
    ]);
    res = await http.put(`${base}/b`, { unlike: `${url}/` });
    expect(res.data.likedLists).toEqual([]);
  });
});
