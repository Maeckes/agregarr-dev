import Modal from '@app/components/Common/Modal';
import { errorText } from '@app/components/Program/ListsPanel';
import { CheckIcon } from '@heroicons/react/24/outline';
import axios from 'axios';
import { useEffect, useMemo, useState } from 'react';
import { useToasts } from 'react-toast-notifications';

interface MissingItem {
  tmdbId: number;
  imdbId?: string;
  title: string;
  year?: number;
  position: number;
  poster?: string;
  imdbRating?: number | null;
  imdbVotes?: number | null;
  letterboxdRating?: number | null;
  tmdbRating?: number | null;
  letterboxdUrl?: string;
  inArr: boolean;
}

interface MissingResult {
  url: string;
  arr: 'radarr' | 'sonarr';
  arrMissing: boolean;
  via?: 'seerr' | 'radarr' | 'sonarr';
  total: number;
  inLibrary: number;
  items: MissingItem[];
}

type SortKey = 'list' | 'imdb' | 'letterboxd' | 'tmdb';

interface ArrPickerModalProps {
  rowId: string;
  list: { url: string; title?: string };
  onClose: () => void;
}

const votes = (n?: number | null) =>
  !n ? '' : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);

/** Pick titles of a list that are missing in Plex and add them to Radarr/Sonarr */
const ArrPickerModal = ({ rowId, list, onClose }: ArrPickerModalProps) => {
  const { addToast } = useToasts();
  const [data, setData] = useState<MissingResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortKey>('imdb');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    axios
      .get<MissingResult>(`/api/v1/program/${rowId}/missing`, {
        params: { url: list.url },
        timeout: 10 * 60 * 1000,
      })
      .then((r) => {
        if (!live) return;
        setData(r.data);
        if (r.data.items.some((i) => i.letterboxdRating != null)) {
          setSort('letterboxd');
        }
      })
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [rowId, list.url]);

  const arrName = data?.arr === 'sonarr' ? 'Sonarr' : 'Radarr';
  const hasLetterboxd = !!data?.items.some((i) => i.letterboxdRating != null);

  const items = useMemo(() => {
    const all = [...(data?.items ?? [])];
    const value = (i: MissingItem) =>
      sort === 'imdb'
        ? i.imdbRating
        : sort === 'letterboxd'
        ? i.letterboxdRating
        : sort === 'tmdb'
        ? i.tmdbRating
        : null;
    if (sort === 'list') return all.sort((a, b) => a.position - b.position);
    return all.sort(
      (a, b) =>
        (value(b) ?? -1) - (value(a) ?? -1) ||
        (b.imdbVotes ?? 0) - (a.imdbVotes ?? 0) ||
        a.position - b.position
    );
  }, [data, sort]);

  const toggle = (id: number) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const add = async () => {
    if (!data || picked.size === 0) return;
    setAdding(true);
    setAddError(null);
    try {
      const r = await axios.post<{
        added: number;
        already: number;
        failed: string[];
        via: 'seerr' | 'radarr' | 'sonarr';
      }>(`/api/v1/program/${rowId}/missing`, {
        url: data.url,
        tmdbIds: Array.from(picked),
      });
      const { added, failed, via } = r.data;
      addToast(
        (via === 'seerr'
          ? `${added} requested in Seerr`
          : `${added} added to ${arrName}`) +
          (failed.length ? ` · failed: ${failed.join(', ')}` : ''),
        {
          appearance: failed.length ? 'warning' : 'success',
          autoDismiss: true,
        }
      );
      if (!failed.length) onClose();
      else {
        setAddError(
          `${via === 'seerr' ? 'Seerr' : arrName} refused: ${failed.join(', ')}`
        );
        setData({
          ...data,
          items: data.items.map((i) =>
            picked.has(i.tmdbId) && !failed.includes(i.title)
              ? { ...i, inArr: true }
              : i
          ),
        });
        setPicked(new Set());
      }
    } catch (e) {
      // Keep the picks: nothing was added
      setAddError(errorText(e));
    } finally {
      setAdding(false);
    }
  };

  const sorts: { key: SortKey; label: string }[] = [
    { key: 'imdb', label: 'IMDb' },
    ...(hasLetterboxd
      ? [{ key: 'letterboxd' as SortKey, label: 'Letterboxd' }]
      : []),
    { key: 'tmdb', label: 'TMDB' },
    { key: 'list', label: 'List order' },
  ];

  return (
    <Modal
      title={list.title || 'Missing titles'}
      subTitle={
        data
          ? `${data.items.length} of ${data.total} not in your library`
          : undefined
      }
      onCancel={onClose}
      onOk={add}
      okText={
        adding
          ? 'Adding…'
          : !data
          ? 'Loading…'
          : picked.size === 0
          ? 'Select titles'
          : data.via === 'seerr'
          ? `Request ${picked.size} in Seerr`
          : `Add ${picked.size} to ${arrName}`
      }
      okDisabled={
        adding ||
        picked.size === 0 ||
        (!!data?.arrMissing && data?.via !== 'seerr')
      }
      customMaxWidth="sm:max-w-3xl"
    >
      {error ? (
        <div className="text-sm text-red-400">{error}</div>
      ) : !data ? (
        <div className="py-8 text-center text-sm text-gray-400">
          Reading the list and ratings…
        </div>
      ) : data.arrMissing && data.via !== 'seerr' ? (
        <div className="text-sm text-gray-400">
          No {arrName} server is set up in Settings.
        </div>
      ) : data.items.length === 0 ? (
        <div className="text-sm text-gray-400">
          Everything on this list is in your library.
        </div>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="mr-1 text-gray-400">Sort</span>
            {sorts.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => setSort(s.key)}
                className={`rounded px-2 py-1 ${
                  sort === s.key
                    ? 'bg-orange-600 text-white'
                    : 'bg-stone-700 text-gray-300 hover:text-white'
                }`}
              >
                {s.label}
              </button>
            ))}
            {picked.size > 0 && (
              <button
                type="button"
                onClick={() => setPicked(new Set())}
                className="ml-auto rounded px-2 py-1 text-gray-400 hover:text-white"
              >
                Clear
              </button>
            )}
          </div>
          {addError && (
            <div className="mb-3 rounded bg-red-900/40 px-3 py-2 text-sm text-red-300">
              {addError}
            </div>
          )}
          <div className="max-h-[60vh] space-y-1 overflow-y-auto pr-1">
            {items.map((i) => {
              const on = picked.has(i.tmdbId);
              return (
                <button
                  key={i.tmdbId}
                  type="button"
                  disabled={i.inArr}
                  onClick={() => toggle(i.tmdbId)}
                  className={`flex w-full items-center gap-3 rounded px-2 py-1.5 text-left ${
                    i.inArr
                      ? 'opacity-50'
                      : on
                      ? 'bg-orange-900/40 ring-1 ring-orange-600'
                      : 'hover:bg-stone-700'
                  }`}
                >
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                      on || i.inArr
                        ? 'border-orange-500 bg-orange-600'
                        : 'border-gray-500'
                    }`}
                  >
                    {(on || i.inArr) && (
                      <CheckIcon className="h-3 w-3 text-white" />
                    )}
                  </span>
                  {i.poster ? (
                    <img
                      src={`https://image.tmdb.org/t/p/w92${i.poster}`}
                      alt=""
                      className="h-12 w-8 shrink-0 rounded object-cover"
                    />
                  ) : (
                    <span className="h-12 w-8 shrink-0 rounded bg-stone-700" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-white">
                      {i.title}
                      {i.year ? (
                        <span className="text-gray-400"> ({i.year})</span>
                      ) : null}
                    </span>
                    <span className="text-xs text-gray-500">
                      #{i.position}
                      {i.inArr ? ` · in ${arrName}` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 gap-3 text-right text-xs tabular-nums">
                    <span
                      className={`w-16 ${
                        sort === 'imdb' ? 'text-white' : 'text-gray-400'
                      }`}
                      title="IMDb"
                    >
                      {i.imdbRating != null ? i.imdbRating.toFixed(1) : '–'}
                      <span className="block text-[10px] text-gray-500">
                        IMDb {votes(i.imdbVotes)}
                      </span>
                    </span>
                    {hasLetterboxd && (
                      <span
                        className={`w-14 ${
                          sort === 'letterboxd' ? 'text-white' : 'text-gray-400'
                        }`}
                        title="Letterboxd"
                      >
                        {i.letterboxdRating != null
                          ? i.letterboxdRating.toFixed(2)
                          : '–'}
                        <span className="block text-[10px] text-gray-500">
                          Letterboxd
                        </span>
                      </span>
                    )}
                    <span
                      className={`w-10 ${
                        sort === 'tmdb' ? 'text-white' : 'text-gray-400'
                      }`}
                      title="TMDB"
                    >
                      {i.tmdbRating != null ? i.tmdbRating.toFixed(1) : '–'}
                      <span className="block text-[10px] text-gray-500">
                        TMDB
                      </span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </Modal>
  );
};

export default ArrPickerModal;
