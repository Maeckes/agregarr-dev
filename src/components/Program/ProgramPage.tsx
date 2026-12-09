import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import PageTitle from '@app/components/Common/PageTitle';
import AddEventModal from '@app/components/Program/AddEventModal';
import CalendarView from '@app/components/Program/CalendarView';
import type { GroupedEvent } from '@app/components/Program/EventsView';
import EventsView from '@app/components/Program/EventsView';
import NewRowModal from '@app/components/Program/NewRowModal';
import RowsView from '@app/components/Program/RowsView';
import type { ProgramResponse } from '@app/components/Program/types';
import { isOff } from '@app/components/Program/types';
import {
  ArrowDownTrayIcon,
  ArrowUpTrayIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import axios from 'axios';
import { useRef, useState } from 'react';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

type View = 'rows' | 'calendar' | 'events';

const VIEWS: { value: View; label: string }[] = [
  { value: 'rows', label: 'Rows' },
  { value: 'calendar', label: 'Calendar' },
  { value: 'events', label: 'Events' },
];

const ProgramPage = () => {
  const { addToast } = useToasts();
  const fileInput = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<View>('rows');
  const [newRowOpen, setNewRowOpen] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [eventModal, setEventModal] = useState<{
    day?: string;
    group?: GroupedEvent;
  } | null>(null);
  const { data, error, mutate } = useSWR<ProgramResponse>(
    '/api/v1/program?days=365'
  );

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
          <Button buttonType="primary" onClick={() => setNewRowOpen(true)}>
            <PlusIcon />
            <span>New row</span>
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

      {newRowOpen && (
        <NewRowModal
          onClose={() => setNewRowOpen(false)}
          onCreated={() => mutate()}
        />
      )}

      {eventModal && data && (
        <AddEventModal
          day={eventModal.day}
          group={eventModal.group}
          collections={collections.filter((c) => !isOff(c))}
          onClose={() => setEventModal(null)}
          onSaved={() => mutate()}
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
            />
          )}

          {view === 'calendar' && (
            <CalendarView
              from={data.from}
              days={data.days}
              collections={collections}
              onDay={(day) => setEventModal({ day })}
              onRow={(c) => {
                setOpenRow(c.id);
                setView('rows');
              }}
            />
          )}

          {view === 'events' && (
            <EventsView
              collections={collections}
              onNew={() => setEventModal({})}
              onEdit={(group) => setEventModal({ group })}
              onChanged={() => mutate()}
            />
          )}
        </>
      )}
    </>
  );
};

export default ProgramPage;
