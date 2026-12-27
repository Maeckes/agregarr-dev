import ArrPickerModal from '@app/components/Program/ArrPickerModal';
import RowEditor from '@app/components/Program/RowEditor';
import { tagLabel } from '@app/components/Program/TagPicker';
import type { ProgramCollection } from '@app/components/Program/types';
import {
  daysLabel,
  eventRange,
  isOff,
  plexName,
  rowColor,
  rowName,
  rowTags,
  segmentOn,
} from '@app/components/Program/types';
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  HandThumbUpIcon,
  NoSymbolIcon,
  PencilIcon,
  StarIcon,
} from '@heroicons/react/24/outline';
import {
  HandThumbUpIcon as HandThumbUpSolidIcon,
  StarIcon as StarSolidIcon,
} from '@heroicons/react/24/solid';
import {
  localDay,
  rotationPeriod,
} from '@server/lib/collections/program/schedule';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

interface RowsViewProps {
  from: string;
  collections: ProgramCollection[];
  openId: string | null;
  onOpen: (id: string | null) => void;
  onChanged: () => void;
  /** Which rows to list (colors stay those of the whole program) */
  only?: (c: ProgramCollection) => boolean;
}

const Badge = ({ children }: { children: React.ReactNode }) => (
  <span className="rounded bg-stone-700 px-1.5 py-0.5 text-xs text-gray-300">
    {children}
  </span>
);

const RowsView = ({
  from,
  collections,
  openId,
  onOpen,
  onChanged,
  only,
}: RowsViewProps) => {
  const { addToast } = useToasts();
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [picker, setPicker] = useState<{
    rowId: string;
    url: string;
    title?: string;
  } | null>(null);

  const tagCounts = new Map<string, number>();
  for (const c of collections.filter((x) => !only || only(x))) {
    for (const t of rowTags(c)) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
  }
  // Tags shared by several rows make useful filters
  const filters = Array.from(tagCounts.entries())
    .filter(([, n]) => n > 1)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t]) => t);
  const shown = collections
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => !only || only(c))
    .filter(({ c }) => !tag || rowTags(c).includes(tag));
  const libraries = Array.from(
    new Set(shown.map(({ c }) => c.libraryName ?? ''))
  );

  /** The rotation theme a tag chip belongs to, if it can be played now */
  const rotationTheme = (c: ProgramCollection, t: string) =>
    c.program?.rotation?.themes.find((th) =>
      rowTags({ ...c, randomTheme: th, program: {} }).includes(t)
    );

  /** Make a rotation theme the current one until the next change */
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const expand = (id: string) => setExpanded((s) => new Set(s).add(id));

  /** Up to 8 tags (all once expanded), the ones playing today first */
  const shownTags = (c: ProgramCollection, theme?: string | null) => {
    const all = rowTags(c);
    const active = theme
      ? rowTags({ ...c, randomTheme: theme, program: {} })
      : [];
    const ordered = [
      ...all.filter((t) => active.includes(t)),
      ...all.filter((t) => !active.includes(t)),
    ];
    return expanded.has(c.id) ? ordered : ordered.slice(0, 8);
  };

  const playTheme = async (c: ProgramCollection, theme: string) => {
    const rotation = c.program?.rotation;
    if (!rotation) return;
    try {
      await axios.put(`/api/v1/program/${c.id}`, {
        randomTheme: c.randomTheme ?? '',
        program: {
          ...c.program,
          rotation: {
            ...rotation,
            current: {
              theme,
              period: rotationPeriod(rotation, localDay(new Date())),
            },
          },
        },
      });
      onChanged();
      refresh(c);
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : String(e);
      addToast(message, { appearance: 'error', autoDismiss: true });
    }
  };

  const norm = (url: string) => url.replace(/\/+$/, '').toLowerCase();
  const isCustom = (c: ProgramCollection, url: string) =>
    !!c.ownLists?.some((l) => norm(l.url) === norm(url));

  /** Keep the list the row shows now as one of its custom lists */
  const starCurrent = async (c: ProgramCollection) => {
    const current = c.current;
    if (!current || isCustom(c, current.url)) return;
    try {
      await axios.put(`/api/v1/program/${c.id}`, {
        ownLists: [
          ...(c.ownLists ?? []),
          { url: current.url, title: current.title, tags: [] },
        ],
      });
      addToast('Added to custom lists.', {
        appearance: 'success',
        autoDismiss: true,
      });
      onChanged();
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : String(e);
      addToast(message, { appearance: 'error', autoDismiss: true });
    }
  };

  const isLiked = (c: ProgramCollection, url: string) =>
    !!c.likedLists?.some((l) => norm(l.url) === norm(url));

  /** 👍 the list the row shows now: it comes back after its cooldown */
  const likeCurrent = async (c: ProgramCollection) => {
    const current = c.current;
    if (!current) return;
    const liked = isLiked(c, current.url);
    try {
      await axios.put(
        `/api/v1/program/${c.id}`,
        liked
          ? { unlike: current.url }
          : { like: current.url, title: current.title }
      );
      if (!liked) {
        addToast('Comes back in a later draw.', {
          appearance: 'success',
          autoDismiss: true,
        });
      }
      onChanged();
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : String(e);
      addToast(message, { appearance: 'error', autoDismiss: true });
    }
  };

  /** Block the list the row shows now everywhere and draw the next one */
  const blockCurrent = async (c: ProgramCollection) => {
    const current = c.current;
    if (!current) return;
    try {
      await axios.put('/api/v1/program/lists', {
        url: current.url,
        title: current.title,
        blocked: true,
      });
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : String(e);
      addToast(message, { appearance: 'error', autoDismiss: true });
      return;
    }
    refresh(c);
  };

  const refresh = async (c: ProgramCollection) => {
    setRefreshing(c.id);
    try {
      await axios.post(`/api/v1/collections/${c.id}/sync`);
      addToast('Drawing a new list. This can take a few minutes.', {
        appearance: 'info',
        autoDismiss: true,
      });
      // Letterboxd draws can take minutes: reload until the list changes
      const before = c.current?.url;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 15000));
        const { data } = await axios.get<{
          current?: { url: string } | null;
          drawing?: boolean;
        }>(`/api/v1/program/${c.id}`);
        if (data.current?.url && data.current.url !== before && !data.drawing) {
          break;
        }
      }
      onChanged();
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : String(e);
      addToast(message, { appearance: 'error', autoDismiss: true });
    } finally {
      setRefreshing(null);
    }
  };

  const chip = (value: string | null, text: string) => (
    <button
      key={text}
      type="button"
      onClick={() => setTag(value)}
      className={`rounded-full px-3 py-1 text-xs ${
        tag === value
          ? 'bg-orange-600 text-white'
          : 'bg-stone-800 text-gray-300 hover:bg-stone-700'
      }`}
    >
      {text}
    </button>
  );

  return (
    <div className="space-y-5">
      {picker && (
        <ArrPickerModal
          rowId={picker.rowId}
          list={{ url: picker.url, title: picker.title }}
          onClose={() => setPicker(null)}
        />
      )}
      {filters.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {chip(null, 'All')}
          {filters.map((t) => chip(t, t))}
        </div>
      )}
      {libraries.map((lib) => (
        <div key={lib} className="space-y-2">
          {libraries.length > 1 && lib && (
            <div className="text-sm font-semibold text-gray-400">{lib}</div>
          )}
          {shown
            .filter(({ c }) => (c.libraryName ?? '') === lib)
            .map(({ c, i }) => {
              const open = openId === c.id;
              const today = segmentOn(c, from);
              const off = isOff(c);
              const mine = c.ownListsOnly;
              const name = rowName(c);
              return (
                <div
                  key={c.id}
                  className={`rounded-lg bg-stone-800/60 ${
                    open ? 'ring-1 ring-stone-600' : ''
                  }`}
                >
                  <div className="flex items-center gap-3 px-4 py-3">
                    <span
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                        off ? 'opacity-30' : ''
                      }`}
                      style={{ background: rowColor(i) }}
                    />
                    <button
                      type="button"
                      onClick={() => onOpen(open ? null : c.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div
                        className={`flex items-center gap-2 font-semibold ${
                          off ? 'text-gray-500 line-through' : 'text-white'
                        }`}
                      >
                        <span className="truncate">{name}</span>
                        {c.problem && (
                          <span
                            title={c.problem}
                            aria-label={c.problem}
                            className="h-2 w-2 shrink-0 rounded-full bg-red-500"
                          />
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-400">
                        {mine && <Badge>Custom lists only</Badge>}
                        {shownTags(c, today?.theme).map((t) => (
                          <span
                            key={t}
                            role={rotationTheme(c, t) ? 'button' : undefined}
                            title={rotationTheme(c, t) ? 'Play now' : undefined}
                            tabIndex={rotationTheme(c, t) ? 0 : undefined}
                            onClick={() => {
                              const th = rotationTheme(c, t);
                              if (th) playTheme(c, th);
                            }}
                            onKeyDown={(e) => {
                              const th = rotationTheme(c, t);
                              if (th && e.key === 'Enter') playTheme(c, th);
                            }}
                            className={`rounded px-1.5 py-0.5 ${
                              rotationTheme(c, t)
                                ? 'cursor-pointer hover:ring-1 hover:ring-orange-400'
                                : ''
                            } ${
                              today?.theme &&
                              rowTags({
                                ...c,
                                randomTheme: today.theme,
                                program: {},
                              }).includes(t)
                                ? 'bg-orange-600 text-white'
                                : 'bg-orange-900/40 text-orange-200'
                            }`}
                          >
                            {tagLabel(t)}
                          </span>
                        ))}
                        {!expanded.has(c.id) && rowTags(c).length > 8 && (
                          <span
                            role="button"
                            tabIndex={0}
                            title="Show all"
                            onClick={(e) => {
                              e.stopPropagation();
                              expand(c.id);
                            }}
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter') return;
                              e.stopPropagation();
                              expand(c.id);
                            }}
                            className="cursor-pointer rounded px-1 hover:bg-stone-700 hover:text-white"
                          >
                            +{rowTags(c).length - 8}
                          </span>
                        )}
                        <span className="ml-1">
                          {c.type === 'mdblist' ? 'MDBList' : 'Letterboxd'}
                          {c.libraryName ? ` → ${c.libraryName}` : ''}
                        </span>
                        <span>
                          ·{' '}
                          {c.eventOnly
                            ? eventRange(c)
                            : daysLabel(c.weekdays) +
                              (c.hours
                                ? ` · ${c.hours.start}–${c.hours.end}`
                                : '')}
                        </span>
                      </div>
                      <div className="mt-1 truncate text-xs text-gray-400">
                        {c.next ? (
                          <span className="text-orange-400">
                            Up next: {c.next.title || c.next.url}
                            {c.syncing ? ' · syncing…' : ' · waiting for sync…'}
                          </span>
                        ) : refreshing === c.id || c.drawing ? (
                          <span className="text-orange-400">
                            Drawing
                            {c.drawing && c.current?.title
                              ? `: ${c.current.title}`
                              : ''}
                            …
                          </span>
                        ) : (
                          <>
                            {!today && !c.eventOnly && c.current?.title ? (
                              <>
                                Off today · Last:{' '}
                                <span className="text-gray-300">
                                  {c.current.title}
                                </span>
                              </>
                            ) : (
                              <>
                                Now:{' '}
                                <span className="text-gray-200">
                                  {c.eventOnly && !today?.theme
                                    ? 'off air'
                                    : c.current?.title || '–'}
                                </span>
                              </>
                            )}
                          </>
                        )}
                        {c.title && (
                          <>
                            {' '}
                            · In Plex:{' '}
                            <span className="text-gray-200">{plexName(c)}</span>
                          </>
                        )}
                      </div>
                    </button>
                    {c.current?.url && !isCustom(c, c.current.url) && (
                      <button
                        type="button"
                        title={
                          isLiked(c, c.current.url)
                            ? 'Liked: comes back later'
                            : 'Like: show this list again later'
                        }
                        onClick={() => likeCurrent(c)}
                        className={`rounded p-2 hover:bg-stone-700 ${
                          isLiked(c, c.current.url)
                            ? 'text-orange-400'
                            : 'text-gray-400 hover:text-white'
                        }`}
                      >
                        {isLiked(c, c.current.url) ? (
                          <HandThumbUpSolidIcon className="h-4 w-4" />
                        ) : (
                          <HandThumbUpIcon className="h-4 w-4" />
                        )}
                      </button>
                    )}
                    {c.current?.url && (
                      <button
                        type="button"
                        title={
                          isCustom(c, c.current.url)
                            ? 'Custom list'
                            : 'Add the current list to custom lists'
                        }
                        disabled={isCustom(c, c.current.url)}
                        onClick={() => starCurrent(c)}
                        className={`rounded p-2 hover:bg-stone-700 ${
                          isCustom(c, c.current.url)
                            ? 'text-orange-400'
                            : 'text-gray-400 hover:text-white'
                        }`}
                      >
                        {isCustom(c, c.current.url) ? (
                          <StarSolidIcon className="h-4 w-4" />
                        ) : (
                          <StarIcon className="h-4 w-4" />
                        )}
                      </button>
                    )}
                    {c.current?.url && (
                      <button
                        type="button"
                        title={`Add missing titles to ${
                          c.media === 'tv' ? 'Sonarr' : 'Radarr'
                        }`}
                        onClick={() =>
                          c.current &&
                          setPicker({
                            rowId: c.id,
                            url: c.current.url,
                            title: c.current.title,
                          })
                        }
                        className="rounded p-2 text-gray-400 hover:bg-stone-700 hover:text-white"
                      >
                        <ArrowDownTrayIcon className="h-4 w-4" />
                      </button>
                    )}
                    {c.current?.url && (
                      <a
                        href={c.current.url}
                        target="_blank"
                        rel="noreferrer"
                        title="Open the list"
                        className="rounded p-2 text-gray-400 hover:bg-stone-700 hover:text-white"
                      >
                        <ArrowTopRightOnSquareIcon className="h-4 w-4" />
                      </a>
                    )}
                    {c.current?.url && !isCustom(c, c.current.url) && (
                      <button
                        type="button"
                        title="Block this list and draw the next one"
                        disabled={refreshing === c.id}
                        onClick={() => blockCurrent(c)}
                        className="rounded p-2 text-gray-400 hover:bg-stone-700 hover:text-white disabled:opacity-40"
                      >
                        <NoSymbolIcon className="h-4 w-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      title="Draw a new list now"
                      disabled={refreshing === c.id}
                      onClick={() => refresh(c)}
                      className="rounded p-2 text-gray-400 hover:bg-stone-700 hover:text-white disabled:text-orange-400"
                    >
                      <ArrowPathIcon
                        className={`h-4 w-4 ${
                          refreshing === c.id ? 'animate-spin' : ''
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      title="Edit"
                      onClick={() => onOpen(open ? null : c.id)}
                      className="rounded p-2 text-gray-400 hover:bg-stone-700 hover:text-white"
                    >
                      <PencilIcon className="h-4 w-4" />
                    </button>
                  </div>
                  {open && (
                    <RowEditor
                      collection={c}
                      onClose={() => onOpen(null)}
                      onSaved={onChanged}
                    />
                  )}
                </div>
              );
            })}
        </div>
      ))}
    </div>
  );
};

export default RowsView;
