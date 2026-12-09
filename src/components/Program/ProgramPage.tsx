import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import PageTitle from '@app/components/Common/PageTitle';
import AddEventModal from '@app/components/Program/AddEventModal';
import CalendarView from '@app/components/Program/CalendarView';
import EditRowModal from '@app/components/Program/EditRowModal';
import NewRowModal from '@app/components/Program/NewRowModal';
import type {
  ProgramCollection,
  ProgramResponse,
  Segment,
} from '@app/components/Program/types';
import { DAY_MS, isOff } from '@app/components/Program/types';
import {
  ArrowDownTrayIcon,
  ArrowUpTrayIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import axios from 'axios';
import { useRef, useState } from 'react';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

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

/**
 * Short rotations (a new theme every few days) would turn into confetti:
 * merge them into one calm block and keep only events in colour.
 */
const displaySegments = (collection: ProgramCollection): Segment[] => {
  const rotation = collection.program.rotation;
  const calm =
    !!rotation && (rotation.shuffle || (rotation.everyDays ?? 7) < 7);
  if (!calm) return collection.timeline.filter((s) => s.theme);
  const every = rotation?.everyDays ?? 7;
  const label = `${rotation?.shuffle ? 'Shuffle' : 'Rotate'} · ${
    rotation?.themes.length ?? 0
  } themes · ${every === 1 ? 'daily' : `every ${every} days`}`;
  const merged: Segment[] = [];
  for (const s of collection.timeline) {
    if (!s.theme) continue;
    const last = merged[merged.length - 1];
    if (s.source === 'rotation') {
      if (last && last.source === 'rotation') last.to = s.to;
      else merged.push({ ...s, theme: label });
    } else {
      merged.push(s);
    }
  }
  return merged;
};

const Timeline = ({
  collection,
  from,
  days,
}: {
  collection: ProgramCollection;
  from: string;
  days: number;
}) => {
  const themes = collection.program.rotation?.themes ?? [];
  return (
    <div className="relative h-9 overflow-hidden rounded-md bg-stone-800">
      {displaySegments(collection).map((s) => {
        const start = dayIndex(s.from, from);
        const length = dayIndex(s.to, from) - start + 1;
        const label = s.eventName || s.theme || '';
        const merged = s.source === 'rotation' && label.includes(' · ');
        return (
          <div
            key={s.from}
            title={
              merged
                ? `${s.from} – ${s.to}: ${themes.join(', ')}`
                : `${s.from} – ${s.to}: ${label}${
                    s.eventName ? ` (${s.theme})` : ''
                  }`
            }
            className="absolute top-0 flex h-full items-center overflow-hidden whitespace-nowrap border-r border-stone-900 px-1 text-xs text-white"
            style={{
              left: `${(start / days) * 100}%`,
              width: `${(length / days) * 100}%`,
              background: merged
                ? 'hsl(25 10% 22%)'
                : themeColor(s.theme ?? '', s.source),
            }}
          >
            {length / days > 0.04 ? label : ''}
          </div>
        );
      })}
    </div>
  );
};

const ProgramPage = () => {
  const { addToast } = useToasts();
  const fileInput = useRef<HTMLInputElement>(null);
  const [newRowOpen, setNewRowOpen] = useState(false);
  const [view, setView] = useState<'month' | 'year'>('month');
  const [editing, setEditing] = useState<ProgramCollection | null>(null);
  const [eventDay, setEventDay] = useState<string | null>(null);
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

      {editing && (
        <EditRowModal
          collection={editing}
          onClose={() => setEditing(null)}
          onSaved={() => mutate()}
        />
      )}

      {eventDay && data && (
        <AddEventModal
          day={eventDay}
          collections={data.collections.filter((c) => !isOff(c))}
          onClose={() => setEventDay(null)}
          onSaved={() => mutate()}
        />
      )}

      {error && !data && (
        <Alert type="error" title="Could not load the program." />
      )}

      {data && data.collections.length === 0 && (
        <p className="description">Nothing planned yet.</p>
      )}

      {data && data.collections.length > 0 && (
        <div className="mb-6 inline-flex rounded-md bg-stone-800 p-0.5">
          {(['month', 'year'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`rounded px-4 py-1.5 text-sm ${
                view === v
                  ? 'bg-stone-600 font-semibold text-white'
                  : 'text-gray-400 hover:text-white'
              }`}
            >
              {v === 'month' ? 'Month' : 'Year'}
            </button>
          ))}
        </div>
      )}

      {data && data.collections.length > 0 && view === 'month' && (
        <CalendarView
          from={data.from}
          days={data.days}
          collections={data.collections}
          onDay={setEventDay}
          onRow={setEditing}
        />
      )}

      {data && data.collections.length > 0 && view === 'year' && (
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
                <button
                  type="button"
                  onClick={() => setEditing(c)}
                  className="w-56 shrink-0 pr-3 text-left"
                >
                  <div className="truncate text-sm font-semibold text-white hover:underline">
                    {c.displayName ?? c.name}
                  </div>
                  <div className="truncate text-xs text-gray-400">
                    {isOff(c)
                      ? 'Off'
                      : today?.theme
                      ? `Today: ${today.eventName ?? today.theme}`
                      : c.eventOnly
                      ? 'Off air'
                      : 'Any list'}
                  </div>
                </button>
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
