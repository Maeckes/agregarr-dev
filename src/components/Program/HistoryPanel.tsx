import ArrPickerModal from '@app/components/Program/ArrPickerModal';
import { errorText, ListLink } from '@app/components/Program/ListsPanel';
import type { HistoryEntry, OwnList } from '@app/components/Program/types';
import { listNameFromUrl } from '@app/components/Program/types';
import {
  ArrowDownTrayIcon,
  HandThumbUpIcon,
  StarIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  HandThumbUpIcon as HandThumbUpSolidIcon,
  StarIcon as StarSolidIcon,
} from '@heroicons/react/24/solid';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

const norm = (url: string) => url.replace(/\/+$/, '').toLowerCase();

/** "Dec 14" */
const dayLabel = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

interface HistoryPanelProps {
  rowId: string;
  history: HistoryEntry[];
  own: OwnList[];
  liked: OwnList[];
  /** Add the list to the row's custom lists */
  onStar: (list: { url: string; title: string }) => void;
}

/** Lists the row showed before, newest first: keep one, or block it */
const HistoryPanel = ({
  rowId,
  history,
  own,
  liked,
  onStar,
}: HistoryPanelProps) => {
  const { addToast } = useToasts();
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const [picker, setPicker] = useState<{ url: string; title: string } | null>(
    null
  );
  const [likes, setLikes] = useState<Set<string>>(
    () => new Set(liked.map((l) => norm(l.url)))
  );
  if (history.length === 0) return null;

  /** 👍: the list comes back in a later draw (after its cooldown) */
  const toggleLike = async (h: { url: string; title: string }) => {
    const on = likes.has(norm(h.url));
    try {
      await axios.put(
        `/api/v1/program/${rowId}`,
        on ? { unlike: h.url } : { like: h.url, title: h.title }
      );
      setLikes((s) => {
        const next = new Set(s);
        if (on) next.delete(norm(h.url));
        else next.add(norm(h.url));
        return next;
      });
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };

  const block = async (h: { url: string; title: string }) => {
    try {
      await axios.put('/api/v1/program/lists', {
        url: h.url,
        title: h.title,
        blocked: true,
      });
      setBlocked((s) => new Set(s).add(norm(h.url)));
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };

  return (
    <div className="space-y-1">
      {picker && (
        <ArrPickerModal
          rowId={rowId}
          list={picker}
          onClose={() => setPicker(null)}
        />
      )}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="text-sm font-semibold text-gray-300 hover:text-white"
      >
        {open ? '▾' : '▸'} History ({history.length})
      </button>
      {open &&
        history.map((h) => {
          const title = h.title || listNameFromUrl(h.url);
          const starred = own.some((l) => norm(l.url) === norm(h.url));
          const isBlocked = blocked.has(norm(h.url));
          const isLiked = likes.has(norm(h.url));
          return (
            <div
              key={`${h.url}-${h.at}`}
              className={`flex items-center gap-2 rounded px-2 py-1 hover:bg-stone-800 ${
                isBlocked ? 'opacity-40' : ''
              }`}
            >
              <span className="w-12 shrink-0 text-xs text-gray-500">
                {dayLabel(h.at)}
              </span>
              <div className="min-w-0 flex-1">
                <ListLink url={h.url} title={title} />
              </div>
              {!starred && (
                <button
                  type="button"
                  aria-label={isLiked ? 'Liked' : 'Like'}
                  title={
                    isLiked
                      ? 'Liked: comes back later'
                      : 'Like: show this list again later'
                  }
                  disabled={isBlocked}
                  onClick={() => toggleLike({ url: h.url, title })}
                  className={`shrink-0 rounded p-0.5 hover:bg-stone-600 ${
                    isLiked
                      ? 'text-orange-400'
                      : 'text-gray-500 hover:text-white'
                  }`}
                >
                  {isLiked ? (
                    <HandThumbUpSolidIcon className="h-4 w-4" />
                  ) : (
                    <HandThumbUpIcon className="h-4 w-4" />
                  )}
                </button>
              )}
              <button
                type="button"
                aria-label={starred ? 'Custom list' : 'Add to custom lists'}
                title={starred ? 'Custom list' : 'Add to custom lists'}
                disabled={starred || isBlocked}
                onClick={() => onStar({ url: h.url, title })}
                className={`shrink-0 rounded p-0.5 hover:bg-stone-600 ${
                  starred ? 'text-orange-400' : 'text-gray-500 hover:text-white'
                }`}
              >
                {starred ? (
                  <StarSolidIcon className="h-4 w-4" />
                ) : (
                  <StarIcon className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                aria-label="Add missing titles"
                title="Add missing titles to Radarr/Sonarr"
                onClick={() => setPicker({ url: h.url, title })}
                className="shrink-0 rounded p-0.5 text-gray-500 hover:bg-stone-600 hover:text-white"
              >
                <ArrowDownTrayIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Block"
                title={isBlocked ? 'Blocked' : 'Block in every row'}
                disabled={isBlocked}
                onClick={() => block({ url: h.url, title })}
                className="shrink-0 rounded p-0.5 text-gray-500 hover:bg-stone-600 hover:text-white"
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>
          );
        })}
    </div>
  );
};

export default HistoryPanel;
