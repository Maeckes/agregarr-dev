import Button from '@app/components/Common/Button';
import {
  errorText,
  fieldClass,
  FoundRow,
  ListLink,
} from '@app/components/Program/ListsPanel';
import { tagLabel } from '@app/components/Program/TagPicker';
import type {
  FoundList,
  ProgramCollection,
} from '@app/components/Program/types';
import {
  listNameFromUrl,
  rowColor,
  rowName,
  rowTags,
} from '@app/components/Program/types';
import { PlusIcon } from '@heroicons/react/24/outline';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

interface TagList extends FoundList {
  source: 'letterboxd' | 'mdblist';
  mediatype?: 'movie' | 'show';
}

/** Letterboxd lists are always movies */
const listMedia = (l: { url: string; mediatype?: string }) =>
  l.mediatype ?? (l.url.includes('letterboxd.com') ? 'movie' : undefined);

const LIST_URL = /^https:\/\/(www\.)?(letterboxd\.com|mdblist\.com)\/\S+$/i;

const part = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** Same form as the server's tags: "Comedy + Crime" -> "comedy+crime" */
const slug = (text: string) =>
  Array.from(new Set(text.split('+').map(part).filter(Boolean)))
    .sort()
    .join('+');

const sourceBadge = (l: { source?: string; url: string; mediatype?: string }) =>
  `${l.url.includes('mdblist.com') ? 'MDBList' : 'Letterboxd'}${
    l.mediatype === 'show'
      ? ' · TV'
      : l.mediatype === 'movie'
      ? ' · Movies'
      : ''
  }`;

interface TagsViewProps {
  collections: ProgramCollection[];
  onRow: (c: ProgramCollection) => void;
  initialTag?: string;
}

/** Each tag is a pool of lists: see, clean up and fill the pools */
const TagsView = ({ collections, onRow, initialTag }: TagsViewProps) => {
  const { addToast } = useToasts();
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(initialTag ?? null);
  const [fetching, setFetching] = useState(false);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<
    { url: string; title: string; mediatype?: 'movie' | 'show' }[] | null
  >(null);
  const [media, setMedia] = useState<'all' | 'movie' | 'tv'>('all');
  const fitsMedia = (l: { url: string; mediatype?: string }) =>
    media === 'all' || (listMedia(l) === 'show') === (media === 'tv');

  const { data: overview, mutate: refreshOverview } = useSWR<{
    tags: { tag: string; count: number }[];
  }>('/api/v1/program/tags');
  const { data: detail, mutate: refreshDetail } = useSWR<{
    lists: TagList[];
  }>(selected ? `/api/v1/program/tags/${encodeURIComponent(selected)}` : null);

  // Tags the rows use count too, even before any list was found
  const counts = new Map(
    (overview?.tags ?? []).map((t) => [t.tag, t.count] as const)
  );
  for (const c of collections) {
    for (const t of rowTags(c).map(slug))
      if (t && !counts.has(t)) counts.set(t, 0);
    for (const l of c.ownLists ?? []) {
      for (const t of l.tags ?? []) {
        const k = slug(t);
        if (k && !counts.has(k)) counts.set(k, 0);
      }
    }
  }
  const wanted = slug(filter);
  const tags = Array.from(counts.entries())
    .filter(([t]) => !wanted || t.includes(wanted))
    .sort((a, b) => a[0].localeCompare(b[0]));

  const rowsUsing = selected
    ? collections.filter((c) => rowTags(c).map(slug).includes(selected))
    : [];
  const ownLists = selected
    ? collections.flatMap((c) =>
        (c.ownLists ?? [])
          .filter((l) => (l.tags ?? []).map(slug).includes(selected))
          .map((l) => ({ ...l, row: c }))
      )
    : [];

  const refresh = () => Promise.all([refreshOverview(), refreshDetail()]);

  const update = async (body: Record<string, unknown>, done?: string) => {
    try {
      await axios.put('/api/v1/program/lists', body);
      await refresh();
      if (done) {
        addToast(done, { appearance: 'success', autoDismiss: true });
      }
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };

  const findLists = async (tag: string) => {
    setFetching(true);
    try {
      await axios.get(`/api/v1/program/tags/${encodeURIComponent(tag)}`, {
        params: { fetch: '1' },
      });
      await refresh();
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    } finally {
      setFetching(false);
    }
  };

  const select = (tag: string) => {
    setSelected(tag);
    setResults(null);
    setQuery('');
  };

  const add = async (l: { url: string; title?: string }) => {
    if (!selected) return;
    const existing = detail?.lists.find((x) => x.url === l.url);
    const tags = Array.from(new Set([...(existing?.tags ?? []), selected]));
    await update({ url: l.url, title: l.title, tags }, `Added to ${selected}.`);
    setResults(results?.filter((r) => r.url !== l.url) ?? null);
  };

  const go = async (m = media) => {
    const q = query.trim();
    if (!q) return;
    if (LIST_URL.test(q)) {
      const title = await axios
        .get<{ title: string | null }>('/api/v1/program/list-title', {
          params: { url: q },
        })
        .then((r) => r.data.title ?? undefined)
        .catch(() => undefined);
      await add({ url: q, title });
      setQuery('');
      return;
    }
    setSearching(true);
    try {
      const { data } = await axios.get<{
        lists: { url: string; title: string; mediatype?: 'movie' | 'show' }[];
      }>('/api/v1/program/search', {
        params: m === 'all' ? { q } : { q, media: m },
      });
      setResults(data.lists);
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    } finally {
      setSearching(false);
    }
  };

  const inPool = new Set((detail?.lists ?? []).map((l) => l.url));

  return (
    <div className="flex flex-col gap-6 md:flex-row">
      <div className="md:w-64 md:shrink-0">
        <input
          className={`${fieldClass} w-full`}
          placeholder="Find or add a tag"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && wanted) {
              select(wanted);
              if (!counts.has(wanted)) findLists(wanted);
            }
          }}
        />
        <div className="mt-2 max-h-[32rem] space-y-0.5 overflow-y-auto">
          {wanted && !counts.has(wanted) && (
            <button
              type="button"
              onClick={() => {
                select(wanted);
                findLists(wanted);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-orange-300 hover:bg-stone-700/60"
            >
              <PlusIcon className="h-4 w-4" />
              New tag “{wanted}”
            </button>
          )}
          {tags.map(([t, n]) => (
            <button
              key={t}
              type="button"
              onClick={() => select(t)}
              className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm ${
                selected === t
                  ? 'bg-stone-600 text-white'
                  : 'text-gray-300 hover:bg-stone-700/60'
              }`}
            >
              <span className="truncate">{tagLabel(t)}</span>
              <span
                className={`ml-2 text-xs ${
                  n < 3 ? 'text-orange-400' : 'text-gray-500'
                }`}
              >
                {n}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="min-w-0 flex-1">
        {!selected && (
          <p className="description">
            Pick a tag to see the lists in its pool.
          </p>
        )}
        {selected && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xl font-semibold text-white">
                  {selected}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-gray-400">
                  {rowsUsing.length === 0 ? (
                    <span>Not used by a row yet</span>
                  ) : (
                    rowsUsing.map((c) => {
                      const i = collections.indexOf(c);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onRow(c)}
                          className="flex items-center gap-1 rounded bg-stone-700 px-1.5 py-0.5 text-gray-200 hover:bg-stone-600"
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ background: rowColor(i) }}
                          />
                          {rowName(c)}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
              <Button
                buttonType="default"
                buttonSize="sm"
                disabled={fetching}
                onClick={() => findLists(selected)}
              >
                {fetching ? 'Looking…' : 'Find more lists'}
              </Button>
            </div>

            <div>
              <div className="flex items-center gap-2">
                <input
                  className={`${fieldClass} min-w-0 flex-1`}
                  placeholder="Search lists or paste a link"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && go()}
                />
                <div className="flex shrink-0 overflow-hidden rounded-md border border-stone-600 text-xs">
                  {(
                    [
                      ['all', 'All'],
                      ['movie', 'Movies'],
                      ['tv', 'TV'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => {
                        setMedia(value);
                        if (results && query.trim()) go(value);
                      }}
                      className={`px-2 py-1.5 ${
                        media === value
                          ? 'bg-stone-600 text-white'
                          : 'text-gray-400 hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <Button
                  buttonType="default"
                  buttonSize="sm"
                  disabled={!query.trim() || searching}
                  onClick={() => go()}
                >
                  {searching
                    ? 'Searching…'
                    : LIST_URL.test(query.trim())
                    ? 'Add'
                    : 'Search'}
                </Button>
              </div>
              {results && (
                <div className="mt-2 rounded-md bg-stone-800 p-1">
                  <div className="flex items-center justify-between px-2 py-1 text-xs text-gray-400">
                    <span>{results.filter(fitsMedia).length} results</span>
                    <button
                      type="button"
                      className="hover:text-white"
                      onClick={() => setResults(null)}
                    >
                      Close
                    </button>
                  </div>
                  <div className="max-h-60 overflow-y-auto">
                    {results
                      .filter((r) => !inPool.has(r.url) && fitsMedia(r))
                      .map((r) => (
                        <div
                          key={r.url}
                          className="flex items-center gap-2 rounded px-2 py-1 hover:bg-stone-700/60"
                        >
                          <div className="min-w-0 max-w-[70%]">
                            <ListLink url={r.url} title={r.title} />
                          </div>
                          <span className="shrink-0 text-xs text-gray-500">
                            {sourceBadge(r)}
                          </span>
                          <button
                            type="button"
                            title={`Add to ${selected}`}
                            onClick={() => add(r)}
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

            <div>
              <div className="text-label">
                Lists in this pool
                {detail ? ` (${detail.lists.length})` : ''}
              </div>
              <div className="mt-1">
                {!detail && (
                  <div className="px-2 text-sm text-gray-500">Loading…</div>
                )}
                {detail && detail.lists.length === 0 && (
                  <div className="px-2 text-sm text-gray-500">
                    No lists yet. Use Find more lists, search, or paste a link.
                  </div>
                )}
                {detail?.lists.filter(fitsMedia).map((l) => (
                  <FoundRow
                    key={l.url}
                    list={l}
                    badge={sourceBadge(l)}
                    onRetag={(tags) =>
                      update(
                        { url: l.url, title: l.title, tags },
                        tags.length
                          ? `Tagged ${tags.join(', ')}.`
                          : 'Tags reset.'
                      )
                    }
                    onBlock={() =>
                      update({ url: l.url, title: l.title, blocked: true })
                    }
                  />
                ))}
              </div>
            </div>

            {ownLists.length > 0 && (
              <div>
                <div className="text-label">In my row lists</div>
                <div className="mt-1">
                  {ownLists.map((l) => (
                    <div
                      key={`${l.row.id}-${l.url}`}
                      className="flex items-center gap-2 rounded px-2 py-1"
                    >
                      <div className="min-w-0 max-w-[70%]">
                        <ListLink
                          url={l.url}
                          title={l.title || listNameFromUrl(l.url)}
                        />
                      </div>
                      <span className="shrink-0 text-xs text-gray-500">
                        {rowName(l.row)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default TagsView;
