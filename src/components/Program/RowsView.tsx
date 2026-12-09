import RowEditor from '@app/components/Program/RowEditor';
import type { ProgramCollection } from '@app/components/Program/types';
import {
  daysLabel,
  isOff,
  rowColor,
  rowName,
  segmentOn,
  themeLabel,
} from '@app/components/Program/types';
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  PencilIcon,
} from '@heroicons/react/24/outline';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

interface RowsViewProps {
  from: string;
  collections: ProgramCollection[];
  openId: string | null;
  onOpen: (id: string | null) => void;
  onChanged: () => void;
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
}: RowsViewProps) => {
  const { addToast } = useToasts();
  const [refreshing, setRefreshing] = useState<string | null>(null);

  const refresh = async (c: ProgramCollection) => {
    setRefreshing(c.id);
    try {
      await axios.post(`/api/v1/collections/${c.id}/sync`);
      addToast('Drawing a new list…', {
        appearance: 'success',
        autoDismiss: true,
      });
      // The draw takes a moment; reload the names afterwards
      setTimeout(onChanged, 15000);
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : String(e);
      addToast(message, { appearance: 'error', autoDismiss: true });
    } finally {
      setRefreshing(null);
    }
  };

  return (
    <div className="space-y-2">
      {collections.map((c, i) => {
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
                  className={`truncate font-semibold ${
                    off ? 'text-gray-500 line-through' : 'text-white'
                  }`}
                >
                  {name}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-gray-400">
                  <Badge>{mine ? 'My lists' : 'Tags'}</Badge>
                  <Badge>
                    {c.type === 'mdblist' ? 'MDBList' : 'Letterboxd'}
                  </Badge>
                  {c.libraryName && <span>{c.libraryName}</span>}
                  <span>· {daysLabel(c.weekdays)}</span>
                  {today?.theme && (
                    <span>
                      · Today: {today.eventName ?? themeLabel(today.theme)}
                    </span>
                  )}
                </div>
              </button>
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
              <button
                type="button"
                title="Draw a new list now"
                disabled={refreshing === c.id}
                onClick={() => refresh(c)}
                className="rounded p-2 text-gray-400 hover:bg-stone-700 hover:text-white disabled:animate-spin"
              >
                <ArrowPathIcon className="h-4 w-4" />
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
  );
};

export default RowsView;
