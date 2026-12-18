import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import PageTitle from '@app/components/Common/PageTitle';
import CalendarView from '@app/components/Program/CalendarView';
import EventsView from '@app/components/Program/EventsView';
import NewRowModal from '@app/components/Program/NewRowModal';
import OrderView from '@app/components/Program/OrderView';
import RowsView from '@app/components/Program/RowsView';
import TagsView from '@app/components/Program/TagsView';
import {
  segmentOn,
  type ProgramResponse,
} from '@app/components/Program/types';
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowUpTrayIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import { setSeasonMode } from '@server/lib/collections/program/schedule';
import axios from 'axios';
import { useRef, useState } from 'react';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

type View = 'rows' | 'calendar' | 'events' | 'tags' | 'order';

const VIEWS: { value: View; label: string }[] = [
  { value: 'rows', label: 'Rows' },
  { value: 'calendar', label: 'Calendar' },
  { value: 'events', label: 'Events' },
  { value: 'tags', label: 'Tags' },
  { value: 'order', label: 'Order' },
];

const ProgramPage = () => {
  const { addToast } = useToasts();
  const fileInput = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<View>('rows');
  const [newRow, setNewRow] = useState<{
    event?: { day?: string };
  } | null>(null);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const { data: syncStatus, mutate: refreshSync } = useSWR<{
    running: boolean;
    progress?: number;
    lastGlobalSyncAt?: string;
  }>('/api/v1/collections/sync/status', { refreshInterval: 10000 });
  const syncAll = async () => {
    try {
      await axios.post('/api/v1/collections/sync');
      refreshSync();
    } catch (e) {
      addToast(
        axios.isAxiosError(e)
          ? (e.response?.data as { message?: string })?.message ?? e.message
          : String(e),
        { appearance: 'error', autoDismiss: true }
      );
    }
  };
  const { data, error, mutate } = useSWR<ProgramResponse>(
    '/api/v1/program?days=365',
    {
      // Follow draws on their way to Plex
      refreshInterval: (latest) =>
        latest?.collections.some((c) => c.drawing) ? 20000 : 0,
    }
  );
  // Season presets of lists follow the server's choice
  setSeasonMode(data?.seasons);

  const exportJson = () => {
    if (!data) return;
    const payload = {
      collections: data.collections.map((c) => ({
        id: c.id,
        name: c.name,
        randomTheme: c.randomTheme,
        program: c.program,
        ownLists: c.ownLists ?? [],
        ownListsOnly: !!c.ownListsOnly,
        blockedLists: c.blockedLists ?? [],
        label: c.label ?? '',
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'agregarr-program.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const importJson = async (file: File) => {
    try {
      const payload = JSON.parse(await file.text());
      await axios.put('/api/v1/program', payload);
      addToast('Program imported.', {
        appearance: 'success',
        autoDismiss: true,
      });
      mutate();
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : 'Not a valid program file.';
      addToast(message, { appearance: 'error', autoDismiss: true });
    }
  };

  const collections = data?.collections ?? [];

  return (
    <>
      <PageTitle title="Program" />
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <h3 className="heading text-white">Program</h3>
        <div className="flex gap-2">
          <Button
            buttonType="primary"
            onClick={() => setNewRow(view === 'events' ? { event: {} } : {})}
          >
            <PlusIcon />
            <span>{view === 'events' ? 'New event' : 'New row'}</span>
          </Button>
          <Button
            buttonType="default"
            onClick={syncAll}
            disabled={!!syncStatus?.running}
            title={
              syncStatus?.lastGlobalSyncAt
                ? `Last sync ${new Date(
                    syncStatus.lastGlobalSyncAt
                  ).toLocaleString()}`
                : undefined
            }
          >
            <ArrowPathIcon
              className={syncStatus?.running ? 'animate-spin' : undefined}
            />
            <span>
              {syncStatus?.running
                ? `Syncing${
                    syncStatus.progress
                      ? ` ${Math.round(syncStatus.progress)}%`
                      : '…'
                  }`
                : 'Sync all'}
            </span>
          </Button>
          <Button buttonType="default" onClick={exportJson} disabled={!data}>
            <ArrowDownTrayIcon />
            <span>Export</span>
          </Button>
          <Button
            buttonType="default"
            onClick={() => fileInput.current?.click()}
          >
            <ArrowUpTrayIcon />
            <span>Import</span>
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) importJson(file);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {newRow && (
        <NewRowModal
          event={newRow.event}
          onClose={() => setNewRow(null)}
          onCreated={() => mutate()}
        />
      )}

      {error && !data && (
        <Alert type="error" title="Could not load the program." />
      )}

      {data && collections.length === 0 && (
        <p className="description">No random rows yet. Add one with New row.</p>
      )}

      {data && collections.length > 0 && (
        <>
          <div className="mb-6 inline-flex rounded-md bg-stone-800 p-0.5">
            {VIEWS.map((v) => (
              <button
                key={v.value}
                type="button"
                onClick={() => setView(v.value)}
                className={`rounded px-4 py-1.5 text-sm ${
                  view === v.value
                    ? 'bg-stone-600 font-semibold text-white'
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>

          {view === 'rows' && (
            <RowsView
              from={data.from}
              collections={collections}
              openId={openRow}
              onOpen={setOpenRow}
              onChanged={() => mutate()}
              // Events on air today belong to the current lineup too
              only={(c) => !c.eventOnly || !!segmentOn(c, data.from)?.theme}
            />
          )}

          {view === 'calendar' && (
            <CalendarView
              from={data.from}
              days={data.days}
              collections={collections}
              onDay={(day) => setNewRow({ event: { day } })}
              onRow={(c) => {
                setOpenRow(c.id);
                setView(c.eventOnly ? 'events' : 'rows');
              }}
            />
          )}

          {view === 'order' && <OrderView collections={collections} />}

          {view === 'tags' && (
            <TagsView
              collections={collections}
              onRow={(c) => {
                setOpenRow(c.id);
                setView(c.eventOnly ? 'events' : 'rows');
              }}
            />
          )}

          {view === 'events' && (
            <EventsView
              from={data.from}
              seasons={data.seasons ?? 'meteorological'}
              collections={collections}
              openId={openRow}
              onOpen={setOpenRow}
              onChanged={() => mutate()}
            />
          )}
        </>
      )}
    </>
  );
};

export default ProgramPage;
