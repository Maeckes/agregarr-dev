import type { ProgramCollection } from '@app/components/Program/types';
import { rowName } from '@app/components/Program/types';
import { Bars3Icon, TrashIcon } from '@heroicons/react/24/outline';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

type ConfigType = 'collection' | 'hub' | 'preExisting';

interface HomeItem {
  id: string;
  name: string;
  libraryId: string | string[];
  libraryName?: string;
  sortOrderHome?: number;
  isActive?: boolean;
  visibilityConfig?: { usersHome?: boolean; serverOwnerHome?: boolean };
  timeRestriction?: {
    removeFromPlexWhenInactive?: boolean;
    alwaysActive?: boolean;
    weeklySchedule?: Record<string, boolean>;
  };
  [key: string]: unknown;
}

interface PlexSettingsLike {
  collectionConfigs?: HomeItem[];
  hubConfigs?: HomeItem[];
  preExistingCollectionConfigs?: HomeItem[];
  libraries?: { key: string; name: string; type: string }[];
}

// Monday first, as in the row editor; the API is Sunday first
const DAYS = [
  ['monday', 'M'],
  ['tuesday', 'T'],
  ['wednesday', 'W'],
  ['thursday', 'T'],
  ['friday', 'F'],
  ['saturday', 'S'],
  ['sunday', 'S'],
] as const;

const daysOf = (c: HomeItem): boolean[] => {
  const t = c.timeRestriction;
  if (!t || t.alwaysActive !== false || !t.weeklySchedule) {
    return Array(7).fill(true);
  }
  return DAYS.map(([d]) => t.weeklySchedule?.[d] !== false);
};

type Entry = { item: HomeItem; configType: ConfigType };

const onHome = (c: HomeItem) =>
  !!(c.visibilityConfig?.usersHome || c.visibilityConfig?.serverOwnerHome);

const inLibrary = (c: HomeItem, key: string) =>
  Array.isArray(c.libraryId) ? c.libraryId.includes(key) : c.libraryId === key;

/** Home order of every row of a library, the same order Collections edits */
const OrderView = ({ collections }: { collections: ProgramCollection[] }) => {
  const { addToast } = useToasts();
  const { data, mutate } = useSWR<PlexSettingsLike>('/api/v1/settings/plex');
  const { data: libraryList } = useSWR<
    { key: string; name: string; type: string }[]
  >('/api/v1/settings/plex/libraries');
  const [dragging, setDragging] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const errorText = (e: unknown) =>
    axios.isAxiosError(e)
      ? (e.response?.data as { message?: string })?.message ?? e.message
      : String(e);

  const setDays = async (item: HomeItem, days: boolean[]) => {
    try {
      await axios.put(`/api/v1/program/${item.id}/days`, {
        weekdays: days.every(Boolean) ? null : [days[6], ...days.slice(0, 6)],
      });
      await mutate();
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };

  const remove = async (item: HomeItem) => {
    if (confirmDelete !== item.id) {
      setConfirmDelete(item.id);
      return;
    }
    setConfirmDelete(null);
    try {
      await axios.delete(`/api/v1/collections/${item.id}`);
      await mutate();
      addToast(`Deleted ${item.name}.`, {
        appearance: 'success',
        autoDismiss: true,
      });
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };

  if (!data) return <div className="text-sm text-gray-400">Loading…</div>;

  const program = new Map(collections.map((c) => [c.id, c]));
  const libraries = (libraryList ?? data.libraries ?? []).filter((l) =>
    ['movie', 'show'].includes(l.type)
  );

  const entriesFor = (key: string): Entry[] =>
    [
      ...(data.collectionConfigs ?? []).map((item) => ({
        item,
        configType: 'collection' as const,
      })),
      ...(data.hubConfigs ?? []).map((item) => ({
        item,
        configType: 'hub' as const,
      })),
      ...(data.preExistingCollectionConfigs ?? []).map((item) => ({
        item,
        configType: 'preExisting' as const,
      })),
    ]
      .filter(({ item }) => inLibrary(item, key) && onHome(item))
      .sort(
        (a, b) =>
          (a.item.sortOrderHome || 9999) - (b.item.sortOrderHome || 9999)
      );

  const move = async (key: string, fromId: string, toId: string) => {
    const entries = entriesFor(key);
    const from = entries.findIndex((e) => e.item.id === fromId);
    const to = entries.findIndex((e) => e.item.id === toId);
    if (from < 0 || to < 0 || from === to) return;
    const [moved] = entries.splice(from, 1);
    entries.splice(to, 0, moved);
    setSaving(key);
    try {
      await axios.post('/api/v1/reorder', {
        libraryId: key,
        context: 'home',
        mixedItems: entries.map((e, position) => ({
          ...e.item,
          configType: e.configType,
          position,
          ...(e.item.id === fromId && { wasDragged: true }),
        })),
      });
      await mutate();
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="space-y-6">
      {libraries.map((lib) => {
        const entries = entriesFor(lib.key);
        if (entries.length === 0) return null;
        return (
          <div key={lib.key}>
            <div className="mb-2 text-lg font-semibold text-white">
              {lib.name}
              {saving === lib.key && (
                <span className="ml-2 text-xs font-normal text-orange-400">
                  Saving…
                </span>
              )}
            </div>
            <div className="divide-y divide-stone-700 rounded-lg bg-stone-800">
              {entries.map(({ item, configType }) => {
                const row = program.get(item.id);
                const fixed = !row && configType === 'collection';
                const days = daysOf(item);
                const problem =
                  row?.problem ??
                  (item.lastSyncError
                    ? `Last sync failed: ${String(item.lastSyncError)}`
                    : item.hubTitleStale
                    ? `Plex still shows an old title instead of "${String(
                        item.hubTitleStale
                      )}"`
                    : null);
                const off =
                  item.isActive === false &&
                  item.timeRestriction?.removeFromPlexWhenInactive;
                return (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', item.id);
                      setDragging(item.id);
                    }}
                    onDragEnd={() => setDragging(null)}
                    onDragOver={(e) => dragging && e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragging) move(lib.key, dragging, item.id);
                      setDragging(null);
                    }}
                    className={`flex cursor-grab items-center gap-3 px-3 py-2 text-sm ${
                      dragging === item.id ? 'opacity-40' : ''
                    }`}
                  >
                    <Bars3Icon className="h-4 w-4 shrink-0 text-gray-500" />
                    <span className={off ? 'text-gray-500' : 'text-white'}>
                      {row ? rowName(row) : item.name}
                    </span>
                    {problem && (
                      <span
                        title={problem}
                        aria-label={problem}
                        className="h-2 w-2 shrink-0 rounded-full bg-red-500"
                      />
                    )}
                    {row && (
                      <span className="text-xs text-orange-400">Program</span>
                    )}
                    {off && (
                      <span className="text-xs text-gray-500">off now</span>
                    )}
                    {fixed && (
                      <div className="ml-auto flex items-center gap-2">
                        <div
                          className="flex gap-0.5"
                          title="Days on Home (all off = hidden)"
                        >
                          {DAYS.map(([d, label], i) => (
                            <button
                              key={d}
                              type="button"
                              aria-label={d}
                              onClick={() =>
                                setDays(
                                  item,
                                  days.map((v, j) => (j === i ? !v : v))
                                )
                              }
                              className={`h-6 w-6 rounded text-xs ${
                                days[i]
                                  ? 'bg-orange-600 text-white'
                                  : 'bg-stone-700 text-gray-500 hover:text-white'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          title={
                            confirmDelete === item.id
                              ? 'Click again to delete'
                              : 'Delete'
                          }
                          onClick={() => remove(item)}
                          onMouseLeave={() =>
                            confirmDelete === item.id && setConfirmDelete(null)
                          }
                          className={`rounded p-1 ${
                            confirmDelete === item.id
                              ? 'bg-red-600 text-white'
                              : 'text-gray-500 hover:bg-stone-700 hover:text-white'
                          }`}
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default OrderView;
