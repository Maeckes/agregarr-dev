import Button from '@app/components/Common/Button';
import TagPicker, {
  draggedTag,
  endTagDrag,
  startTagDrag,
  tagLabel,
  takeTagDrag,
} from '@app/components/Program/TagPicker';
import type { FoundList, OwnList } from '@app/components/Program/types';
import { listNameFromUrl } from '@app/components/Program/types';
import {
  ArrowTopRightOnSquareIcon,
  PlayIcon,
  PlusIcon,
  StarIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { StarIcon as StarSolidIcon } from '@heroicons/react/24/solid';
import {
  listInSeason,
  listSeasons,
  parseListWhen,
  seasonFromTitle,
} from '@server/lib/collections/program/schedule';
import axios from 'axios';
import { useRef, useState } from 'react';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

export const fieldClass =
  'rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white';

export const splitTags = (text: string) =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

export const errorText = (e: unknown) =>
  axios.isAxiosError(e)
    ? (e.response?.data as { message?: string })?.message ?? e.message
    : String(e);

const LIST_URL =
  /^https:\/\/(www\.)?(letterboxd\.com|mdblist\.com|themoviedb\.org\/list)\/\S+$/i;

interface LibraryEntry {
  url: string;
  title?: string;
  tags?: string[];
  blocked?: boolean;
  when?: string;
}

const sameList = (a: string, b: string) =>
  a.toLowerCase().replace(/\/+$/, '') === b.toLowerCase().replace(/\/+$/, '');

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Autumn", "01-09..30-11" or nothing */
const whenLabel = (when?: string) =>
  !when || when === 'any'
    ? ''
    : listSeasons()[when]
    ? capital(when)
    : when.replace('..', '–');

/** When a list may be drawn: season presets or an own range */
const WhenPicker = ({
  value,
  guess,
  onChange,
}: {
  value: string;
  guess?: string;
  onChange: (when: string) => void;
}) => {
  const preset = value === '' || value === 'any' || !!listSeasons()[value];
  const [custom, setCustom] = useState(!preset);
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-gray-400">When</span>
      <select
        className={`${fieldClass} py-1`}
        value={custom ? 'custom' : value}
        onChange={(e) => {
          const v = e.target.value;
          setCustom(v === 'custom');
          onChange(v === 'custom' ? '01-09..30-11' : v);
        }}
      >
        <option value="">
          {guess ? `${capital(guess)} (from title)` : 'All year'}
        </option>
        {guess && <option value="any">All year</option>}
        {Object.keys(listSeasons()).map((s) => (
          <option key={s} value={s}>
            {capital(s)}
          </option>
        ))}
        <option value="custom">Dates…</option>
      </select>
      {custom && (
        <input
          className={`${fieldClass} w-36 py-1`}
          value={value}
          placeholder="01-09..30-11"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
};

export const ListLink = ({ url, title }: { url: string; title: string }) => (
  <a
    href={url}
    target="_blank"
    rel="noreferrer"
    className="flex min-w-0 items-center gap-1 text-sm text-gray-200 hover:text-white hover:underline"
  >
    <span className="truncate">{title}</span>
    <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0 text-gray-500" />
  </a>
);

/** Comma separated tags, applied when the field loses focus */
export const TagsInput = ({
  tags,
  onChange,
  className,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  className?: string;
}) => {
  const [text, setText] = useState(tags.join(', '));
  return (
    <input
      className={className}
      placeholder="Tags"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onChange(splitTags(text))}
      onKeyDown={(e) => e.key === 'Enter' && onChange(splitTags(text))}
    />
  );
};

const rowClass =
  'flex items-center gap-2 rounded px-2 py-1 hover:bg-stone-700/60';

/** A found list: name, its tags (click to change), block */
export const FoundRow = ({
  list,
  badge,
  blockTitle = 'Never show this list',
  onRetag,
  onBlock,
  onShowNow,
}: {
  list: FoundList;
  badge?: string;
  blockTitle?: string;
  onRetag: (tags: string[]) => void;
  onBlock: () => void;
  /** Show this list in the row now (until the next change) */
  onShowNow?: () => void;
}) => {
  const [editing, setEditing] = useState<string[] | null>(null);
  const [over, setOver] = useState(false);
  const { addToast } = useToasts();
  const tags = list.tags?.length ? list.tags : list.tag ? [list.tag] : [];
  // The season lives in the list library, shared by all rows
  const { data: library, mutate: refreshLibrary } = useSWR<{
    lists: LibraryEntry[];
  }>('/api/v1/program/lists');
  const saved = library?.lists.find((l) => sameList(l.url, list.url));
  const savedWhen = saved?.when ?? '';
  // Kept lists (tags saved) stay in their tags' pools for good
  const kept = !!saved?.tags?.length;
  const keepable = badge !== 'Custom' && tags.length > 0;
  const toggleKeep = async () => {
    try {
      await axios.put('/api/v1/program/lists', {
        url: list.url,
        title: list.title,
        tags: kept ? [] : tags,
      });
      await refreshLibrary();
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };
  const [when, setWhen] = useState<string | null>(null);
  const guess = seasonFromTitle(list.title);
  const season = whenLabel(savedWhen || guess);
  const offSeason = !listInSeason(savedWhen || undefined, list.title);

  const save = async () => {
    if (editing && editing.join(',') !== tags.join(',')) onRetag(editing);
    if (when !== null && when !== savedWhen) {
      if (when.trim() && !parseListWhen(when)) {
        addToast('Dates look like 01-09..30-11', {
          appearance: 'error',
          autoDismiss: true,
        });
        return;
      }
      try {
        await axios.put('/api/v1/program/lists', {
          url: list.url,
          title: list.title,
          when,
        });
        await refreshLibrary();
      } catch (e) {
        addToast(errorText(e), { appearance: 'error', autoDismiss: true });
        return;
      }
    }
    setEditing(null);
    setWhen(null);
  };

  return (
    <div className={editing ? 'rounded bg-stone-800 pb-2' : ''}>
      <div
        className={`${rowClass} ${over ? 'ring-1 ring-orange-500' : ''}`}
        onDragOver={(e) => {
          const tag = draggedTag();
          if (!tag || tags.includes(tag)) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          const d = takeTagDrag();
          if (!d || d.from === list || tags.includes(d.tag)) return;
          e.preventDefault();
          onRetag([...tags, d.tag]);
          // Alt / Option moves the tag instead of copying it
          if (e.altKey) d.remove();
        }}
      >
        <div className="min-w-0 max-w-[60%]">
          <ListLink url={list.url} title={list.title} />
        </div>
        {badge && (
          <span className="shrink-0 text-xs text-gray-500">{badge}</span>
        )}
        {season && (
          <span
            title={offSeason ? 'Out of season, not drawn now' : 'In season'}
            className={`shrink-0 text-xs ${
              offSeason ? 'text-gray-600 line-through' : 'text-orange-400'
            }`}
          >
            {season}
          </span>
        )}
        <button
          type="button"
          title="Change tags"
          onClick={() => setEditing(editing ? null : tags)}
          className="flex shrink-0 gap-1"
        >
          {tags.map((t) => (
            <span
              key={t}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', t);
                startTagDrag(list, t, () =>
                  onRetag(tags.filter((x) => x !== t))
                );
              }}
              onDragEnd={endTagDrag}
              className="cursor-grab rounded bg-stone-700 px-1.5 text-xs text-gray-300 hover:bg-stone-600 hover:text-white"
            >
              {tagLabel(t)}
            </span>
          ))}
          {tags.length === 0 && (
            <span className="rounded border border-dashed border-stone-600 px-1.5 text-xs text-gray-500 hover:text-white">
              + tags
            </span>
          )}
        </button>
        {onShowNow && (
          <button
            type="button"
            aria-label="Show now"
            title="Show now"
            onClick={onShowNow}
            className="shrink-0 rounded p-0.5 text-gray-500 hover:bg-stone-600 hover:text-white"
          >
            <PlayIcon className="h-4 w-4" />
          </button>
        )}
        {keepable && (
          <button
            type="button"
            aria-label={kept ? 'Kept' : 'Keep'}
            title={kept ? 'Kept for good' : 'Keep this list'}
            onClick={toggleKeep}
            className={`shrink-0 rounded p-0.5 hover:bg-stone-600 ${
              kept ? 'text-orange-400' : 'text-gray-500 hover:text-white'
            }`}
          >
            {kept ? (
              <StarSolidIcon className="h-4 w-4" />
            ) : (
              <StarIcon className="h-4 w-4" />
            )}
          </button>
        )}
        <button
          type="button"
          aria-label={blockTitle}
          title={blockTitle}
          onClick={onBlock}
          className="shrink-0 rounded p-0.5 text-gray-500 hover:bg-stone-600 hover:text-white"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
      {editing && (
        <div className="space-y-2 px-2 pt-1">
          <TagPicker tags={editing} onChange={setEditing} />
          <WhenPicker
            value={when ?? savedWhen}
            guess={guess}
            onChange={setWhen}
          />
          <div className="flex gap-2">
            <Button buttonType="primary" buttonSize="sm" onClick={save}>
              Save
            </Button>
            <Button
              buttonType="default"
              buttonSize="sm"
              onClick={() => {
                setEditing(null);
                setWhen(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

interface ListsPanelProps {
  /** Rows whose source and media type the lists are for */
  rowIds: string[];
  /** Theme tags to look up; default: each row's own tags */
  tags?: string;
  showFound: boolean;
  /** Lists already in "My lists" */
  exclude?: string[];
  onAdd: (list: { url: string; title?: string }) => void | Promise<void>;
  /** The row's own lists, shown first in the same list */
  own?: OwnList[];
  onOwnChange?: (own: OwnList[]) => void;
  onShowNow?: (url: string, title?: string) => void;
  /** Older per-row blocks */
  rowBlocked?: string[];
  onAllowRow?: (url: string) => void;
}

const ListsPanel = ({
  rowIds,
  tags,
  showFound,
  exclude = [],
  onAdd,
  rowBlocked = [],
  onAllowRow,
  own = [],
  onOwnChange,
  onShowNow,
}: ListsPanelProps) => {
  const { addToast } = useToasts();
  const ownRef = useRef(own);
  ownRef.current = own;
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<
    { url: string; title: string }[] | null
  >(null);
  const [showBlocked, setShowBlocked] = useState(false);

  const query_ = tags !== undefined ? `?tags=${encodeURIComponent(tags)}` : '';
  const { data: found, mutate: refreshFound } = useSWR<FoundList[]>(
    showFound && rowIds.length > 0
      ? `found:${rowIds.join(',')}${query_}`
      : null,
    async () => {
      const all = await Promise.all(
        rowIds.map((id) =>
          axios
            .get<{ lists: FoundList[] }>(`/api/v1/program/${id}/found${query_}`)
            .then((r) => r.data.lists)
        )
      );
      const seen = new Set<string>();
      return all.flat().filter((l) => !seen.has(l.url) && !!seen.add(l.url));
    }
  );
  const { data: library, mutate: refreshLibrary } = useSWR<{
    lists: LibraryEntry[];
  }>('/api/v1/program/lists');

  const blocked = [
    ...(library?.lists ?? [])
      .filter((l) => l.blocked)
      .map((l) => ({ url: l.url, title: l.title, row: false })),
    ...rowBlocked.map((url) => ({ url, title: undefined, row: true })),
  ];
  const blockedUrls = new Set(blocked.map((b) => b.url));
  const foundLists = (found ?? []).filter(
    (l) => !blockedUrls.has(l.url) && !exclude.includes(l.url)
  );

  const updateLibrary = async (body: Record<string, unknown>) => {
    await axios.put('/api/v1/program/lists', body);
    await Promise.all([refreshLibrary(), refreshFound()]);
  };

  const block = async (l: { url: string; title: string }) => {
    try {
      await updateLibrary({ url: l.url, title: l.title, blocked: true });
      setResults(results?.filter((r) => r.url !== l.url) ?? null);
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };

  const retag = async (l: FoundList, next: string[]) => {
    try {
      await updateLibrary({ url: l.url, title: l.title, tags: next });
      addToast(
        next.length
          ? `Tagged ${next.join(', ')}. Used from the next draw.`
          : 'Tags reset.',
        { appearance: 'success', autoDismiss: true }
      );
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };

  const allow = async (b: { url: string; row: boolean }) => {
    if (b.row) {
      onAllowRow?.(b.url);
      return;
    }
    try {
      await updateLibrary({ url: b.url, blocked: false });
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };

  const isUrl = LIST_URL.test(query.trim());

  const go = async () => {
    const q = query.trim();
    if (!q) return;
    if (isUrl) {
      const title = await axios
        .get<{ title: string | null }>('/api/v1/program/list-title', {
          params: { url: q },
        })
        .then((r) => r.data.title ?? undefined)
        .catch(() => undefined);
      await onAdd({ url: q, title });
      setQuery('');
      return;
    }
    setSearching(true);
    try {
      const all = await Promise.all(
        rowIds.map((id) =>
          axios
            .get<{ lists: { url: string; title: string }[] }>(
              `/api/v1/program/${id}/search`,
              { params: { q } }
            )
            .then((r) => r.data.lists)
        )
      );
      const seen = new Set<string>();
      setResults(
        all.flat().filter((l) => !seen.has(l.url) && !!seen.add(l.url))
      );
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    } finally {
      setSearching(false);
    }
  };

  const visibleResults = (results ?? []).filter(
    (r) => !exclude.includes(r.url) && !blockedUrls.has(r.url)
  );

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-2">
          <input
            className={`${fieldClass} min-w-0 flex-1`}
            placeholder="Search lists or paste a link"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && go()}
          />
          <Button
            buttonType="default"
            buttonSize="sm"
            disabled={!query.trim() || searching || rowIds.length === 0}
            onClick={go}
          >
            {searching ? 'Searching…' : isUrl ? 'Add' : 'Search'}
          </Button>
        </div>
        {results && (
          <div className="mt-2 rounded-md bg-stone-800 p-1">
            <div className="flex items-center justify-between px-2 py-1 text-xs text-gray-400">
              <span>{visibleResults.length} results</span>
              <button
                type="button"
                className="hover:text-white"
                onClick={() => setResults(null)}
              >
                Close
              </button>
            </div>
            <div className="max-h-60 overflow-y-auto">
              {visibleResults.map((r) => (
                <div key={r.url} className={rowClass}>
                  <div className="min-w-0 max-w-[75%]">
                    <ListLink url={r.url} title={r.title} />
                  </div>
                  <button
                    type="button"
                    title="Add"
                    onClick={() => onAdd(r)}
                    className="shrink-0 rounded p-0.5 text-gray-400 hover:bg-stone-600 hover:text-white"
                  >
                    <PlusIcon className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {(showFound || own.length > 0) && (
        <div>
          <div className="flex items-baseline justify-between">
            <div className="text-label">
              {showFound ? 'Lists' : 'Custom lists'}
            </div>
            {blocked.length > 0 && (
              <button
                type="button"
                onClick={() => setShowBlocked(!showBlocked)}
                className="text-xs text-gray-400 hover:text-white"
              >
                Blocked ({blocked.length})
              </button>
            )}
          </div>
          {showBlocked && (
            <div className="mt-2 max-h-48 overflow-y-auto rounded-md bg-stone-800 p-1">
              {blocked.map((b) => (
                <div key={b.url} className={rowClass}>
                  <div className="min-w-0 max-w-[75%] opacity-60">
                    <ListLink
                      url={b.url}
                      title={b.title || listNameFromUrl(b.url)}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => allow(b)}
                    className="shrink-0 text-xs text-gray-400 hover:text-white"
                  >
                    Allow
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="mt-1 max-h-96 overflow-y-auto">
            {own.map((l, i) => (
              <FoundRow
                key={l.url}
                list={{
                  url: l.url,
                  title: l.title || listNameFromUrl(l.url),
                  tag: '',
                  tags: l.tags ?? [],
                }}
                badge="Custom"
                blockTitle="Remove from custom lists"
                onRetag={(next) => {
                  // A ref, so a tag move between two custom lists keeps both
                  const updated = ownRef.current.map((o, j) =>
                    j === i ? { ...o, tags: next } : o
                  );
                  ownRef.current = updated;
                  onOwnChange?.(updated);
                }}
                onBlock={() => onOwnChange?.(own.filter((_, j) => j !== i))}
                onShowNow={onShowNow && (() => onShowNow(l.url, l.title))}
              />
            ))}
            {showFound && !found && (
              <div className="px-2 text-sm text-gray-500">Loading…</div>
            )}
            {showFound && found && foundLists.length === 0 && (
              <div className="px-2 text-sm text-gray-500">
                Nothing found yet. Lists appear after the next draw.
              </div>
            )}
            {(showFound ? foundLists : []).map((l) => (
              <FoundRow
                key={l.url}
                list={l}
                onRetag={(next) => retag(l, next)}
                onBlock={() => block(l)}
                onShowNow={onShowNow && (() => onShowNow(l.url, l.title))}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default ListsPanel;
