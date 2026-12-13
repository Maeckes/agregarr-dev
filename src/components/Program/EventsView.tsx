import RowsView from '@app/components/Program/RowsView';
import type { ProgramCollection } from '@app/components/Program/types';
import { rowColor, rowName } from '@app/components/Program/types';
import type { CollectionProgramConfig } from '@app/types/collections';
import { TrashIcon } from '@heroicons/react/24/outline';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

type ProgramEvent = NonNullable<CollectionProgramConfig['events']>[number];

interface GroupedEvent {
  event: ProgramEvent;
  rowIds: string[];
}

const key = (e: ProgramEvent) =>
  [e.name, e.start, e.end, e.theme]
    .map((v) => v.trim().toLowerCase())
    .join('|');

/** Events set inside normal rows (older setup), the same event once */
const groupEvents = (collections: ProgramCollection[]) => {
  const groups = new Map<string, GroupedEvent>();
  for (const c of collections) {
    if (c.eventOnly) continue;
    for (const e of c.program.events ?? []) {
      const k = key(e);
      const g = groups.get(k) ?? { event: e, rowIds: [] };
      g.rowIds.push(c.id);
      groups.set(k, g);
    }
  }
  return Array.from(groups.values());
};

/** Program updates that drop one event from the normal rows */
const withoutEvent = (collections: ProgramCollection[], event: ProgramEvent) =>
  collections
    .filter(
      (c) =>
        !c.eventOnly &&
        (c.program.events ?? []).some((e) => key(e) === key(event))
    )
    .map((c) => ({
      id: c.id,
      randomTheme: c.randomTheme,
      program: {
        ...c.program,
        events: (c.program.events ?? []).filter((e) => key(e) !== key(event)),
      },
    }));

const errorText = (e: unknown) =>
  axios.isAxiosError(e)
    ? (e.response?.data as { message?: string })?.message ?? e.message
    : String(e);

interface EventsViewProps {
  from: string;
  seasons: 'meteorological' | 'astronomical';
  collections: ProgramCollection[];
  openId: string | null;
  onOpen: (id: string | null) => void;
  onChanged: () => void;
}

const EventsView = ({
  from,
  seasons,
  collections,
  openId,
  onOpen,
  onChanged,
}: EventsViewProps) => {
  const { addToast } = useToasts();
  const [busy, setBusy] = useState<string | null>(null);
  const legacy = groupEvents(collections);
  const hasEventRows = collections.some((c) => c.eventOnly);

  const remove = async (g: GroupedEvent) => {
    setBusy(key(g.event));
    try {
      await axios.put('/api/v1/program', {
        collections: withoutEvent(collections, g.event),
      });
      onChanged();
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    } finally {
      setBusy(null);
    }
  };

  // One event row per library, then the event leaves the normal rows
  const makeOwnRow = async (g: GroupedEvent) => {
    setBusy(key(g.event));
    try {
      const rows = collections.filter((c) => g.rowIds.includes(c.id));
      const byLibrary = new Map<string, ProgramCollection>();
      for (const c of rows) {
        const lib = String(
          Array.isArray(c.libraryId) ? c.libraryId[0] : c.libraryId ?? ''
        );
        if (lib && !byLibrary.has(lib)) byLibrary.set(lib, c);
      }
      for (const [libraryId, c] of Array.from(byLibrary)) {
        await axios.post('/api/v1/collections/create', {
          // Required by the API; the server assigns the real id
          id: '',
          type: c.type,
          subtype: 'random',
          libraryId,
          template: g.event.name,
          name: g.event.name,
          programLabel: g.event.name,
          maxItems: 100,
          visibilityConfig: {
            usersHome: true,
            serverOwnerHome: true,
            libraryRecommended: true,
          },
          randomTheme: '',
          program: { events: [g.event] },
        });
      }
      await axios.put('/api/v1/program', {
        collections: withoutEvent(collections, g.event),
      });
      addToast(`${g.event.name} is now its own row.`, {
        appearance: 'success',
        autoDismiss: true,
      });
      onChanged();
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    } finally {
      setBusy(null);
    }
  };

  const setSeasons = async (mode: string) => {
    try {
      await axios.put('/api/v1/program/seasons', { seasons: mode });
      onChanged();
    } catch {
      addToast('Could not save seasons.', {
        appearance: 'error',
        autoDismiss: true,
      });
    }
  };

  return (
    <div className="space-y-8">
      <label className="flex items-center gap-2 text-sm text-gray-400">
        Seasons
        <select
          className="rounded-md border border-gray-600 bg-gray-700 py-1 text-sm text-white"
          value={seasons}
          onChange={(e) => setSeasons(e.target.value)}
        >
          <option value="meteorological">By month (winter from 1 Dec)</option>
          <option value="astronomical">
            Astronomical (winter from 21 Dec)
          </option>
        </select>
      </label>
      {hasEventRows ? (
        <RowsView
          from={from}
          collections={collections}
          openId={openId}
          onOpen={onOpen}
          onChanged={onChanged}
          only={(c) => c.eventOnly}
        />
      ) : (
        <p className="description">
          No events yet. An event is a row that only shows during its dates.
        </p>
      )}

      {legacy.length > 0 && (
        <div className="space-y-2">
          <div className="text-sm font-semibold text-gray-400">
            Inside other rows
          </div>
          {legacy.map((g) => (
            <div
              key={key(g.event)}
              className="flex items-center gap-4 rounded-lg bg-stone-800/60 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-white">{g.event.name}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-gray-400">
                  <span>
                    {g.event.start} – {g.event.end} · {g.event.theme} · takes
                    over
                  </span>
                  {g.rowIds.map((id) => {
                    const i = collections.findIndex((c) => c.id === id);
                    const c = collections[i];
                    return (
                      <span
                        key={id}
                        className="flex items-center gap-1 rounded bg-stone-700 px-1.5 py-0.5 text-gray-200"
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ background: rowColor(i) }}
                        />
                        {c ? rowName(c) : id}
                      </span>
                    );
                  })}
                </div>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => makeOwnRow(g)}
                className="rounded-md bg-stone-700 px-3 py-1.5 text-sm text-white hover:bg-stone-600 disabled:opacity-50"
              >
                Make own row
              </button>
              <button
                type="button"
                title="Remove"
                disabled={busy !== null}
                onClick={() => remove(g)}
                className="rounded p-2 text-gray-400 hover:bg-stone-700 hover:text-white"
              >
                <TrashIcon className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default EventsView;
