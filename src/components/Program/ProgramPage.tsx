import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import PageTitle from '@app/components/Common/PageTitle';
import NewRowModal from '@app/components/Program/NewRowModal';
import type { CollectionProgramConfig } from '@app/types/collections';
import {
  ArrowDownTrayIcon,
  ArrowUpTrayIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import axios from 'axios';
import { useRef, useState } from 'react';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

interface Segment {
  from: string;
  to: string;
  theme: string | null;
  source: 'event' | 'rotation' | 'default' | null;
  eventName?: string;
}

interface ProgramCollection {
  id: string;
  name: string;
  type: string;
  randomTheme: string;
  program: CollectionProgramConfig;
  eventOnly: boolean;
  timeline: Segment[];
}

interface ProgramResponse {
  from: string;
  days: number;
  collections: ProgramCollection[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

const themeColor = (theme: string, source: Segment['source']) => {
  let hash = 0;
  for (const c of theme) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  const hue = Math.abs(hash) % 360;
  const light = source === 'event' ? 42 : source === 'rotation' ? 32 : 24;
  return `hsl(${hue} 55% ${light}%)`;
};

const dayIndex = (iso: string, from: string) =>
  Math.round((Date.parse(iso) - Date.parse(from)) / DAY_MS);

const Timeline = ({
  collection,
  from,
  days,
}: {
  collection: ProgramCollection;
  from: string;
  days: number;
}) => (
  <div className="relative h-9 overflow-hidden rounded-md bg-stone-800">
    {collection.timeline
      .filter((s) => s.theme)
      .map((s) => {
        const start = dayIndex(s.from, from);
        const length = dayIndex(s.to, from) - start + 1;
        const label = s.eventName || s.theme || '';
        return (
          <div
            key={s.from}
            title={`${s.from} – ${s.to}: ${label}${
              s.eventName ? ` (${s.theme})` : ''
            }`}
            className="absolute top-0 flex h-full items-center overflow-hidden whitespace-nowrap border-r border-stone-900 px-1 text-xs text-white"
            style={{
              left: `${(start / days) * 100}%`,
              width: `${(length / days) * 100}%`,
              background: themeColor(s.theme ?? '', s.source),
            }}
          >
            {length / days > 0.04 ? label : ''}
          </div>
        );
      })}
  </div>
);

const ProgramPage = () => {
  const { addToast } = useToasts();
  const fileInput = useRef<HTMLInputElement>(null);
  const [newRowOpen, setNewRowOpen] = useState(false);
  const { data, error, mutate } = useSWR<ProgramResponse>(
    '/api/v1/program?days=365'
  );

  const exportJson = () => {
    if (!data) return;
    const payload = {
      collections: data.collections.map(
        ({ id, name, randomTheme, program }) => ({
          id,
          name,
          randomTheme,
          program,
        })
      ),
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

  const months = (() => {
    if (!data) return [];
    const start = new Date(`${data.from}T00:00:00Z`);
    const result: { label: string; left: number }[] = [];
    for (let i = 0; i < 13; i++) {
      const d = new Date(
        Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1)
      );
      const index = dayIndex(d.toISOString().slice(0, 10), data.from);
      if (index >= 0 && index < data.days) {
        result.push({
          label: MONTHS[d.getUTCMonth()],
          left: (index / data.days) * 100,
        });
      }
    }
    return result;
  })();

  return (
    <>
      <PageTitle title="Program" />
      <div className="mb-8 flex items-start justify-between gap-4">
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

      {error && !data && (
        <Alert type="error" title="Could not load the program." />
      )}

      {data && data.collections.length === 0 && (
        <p className="description">Nothing planned yet.</p>
      )}

      {data && data.collections.length > 0 && (
        <div className="space-y-5">
          <div className="relative ml-0 h-5 text-xs text-gray-400 sm:ml-56">
            {months.map((m) => (
              <span
                key={`${m.label}-${m.left}`}
                className="absolute"
                style={{ left: `${m.left}%` }}
              >
                {m.label}
              </span>
            ))}
          </div>
          {data.collections.map((c) => {
            const today = c.timeline[0];
            return (
              <div
                key={c.id}
                className="flex flex-col gap-1 sm:flex-row sm:items-center"
              >
                <div className="w-56 shrink-0 pr-3">
                  <div className="truncate text-sm font-semibold text-white">
                    {c.name}
                  </div>
                  <div className="truncate text-xs text-gray-400">
                    {today?.theme ?? (c.eventOnly ? 'Off air' : 'Any list')}
                  </div>
                </div>
                <div className="flex-1">
                  <Timeline collection={c} from={data.from} days={data.days} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};

export default ProgramPage;
