import Button from '@app/components/Common/Button';
import EventEditor from '@app/components/Program/EventEditor';
import type { ProgramCollection } from '@app/components/Program/types';
import { rowColor, rowName } from '@app/components/Program/types';
import type { CollectionProgramConfig } from '@app/types/collections';
import { PlusIcon } from '@heroicons/react/24/outline';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

type ProgramEvent = NonNullable<CollectionProgramConfig['events']>[number];

export interface GroupedEvent {
  event: ProgramEvent;
  rowIds: string[];
}

const key = (e: ProgramEvent) =>
  [e.name, e.start, e.end, e.theme]
    .map((v) => v.trim().toLowerCase())
    .join('|');

/** The same event set on several rows is shown once */
export const groupEvents = (collections: ProgramCollection[]) => {
  const groups = new Map<string, GroupedEvent>();
  for (const c of collections) {
    for (const e of c.program.events ?? []) {
      const k = key(e);
      const g = groups.get(k) ?? { event: e, rowIds: [] };
      g.rowIds.push(c.id);
      groups.set(k, g);
    }
  }
  return Array.from(groups.values());
};

/** Program updates that drop one event (by its key) from its rows */
export const withoutEvent = (
  collections: ProgramCollection[],
  event: ProgramEvent
) =>
  collections
    .filter((c) => (c.program.events ?? []).some((e) => key(e) === key(event)))
    .map((c) => ({
      id: c.id,
      randomTheme: c.randomTheme,
      program: {
        ...c.program,
        events: (c.program.events ?? []).filter((e) => key(e) !== key(event)),
      },
    }));

interface EventsViewProps {
  collections: ProgramCollection[];
  onNew: () => void;
  onChanged: () => void;
}

const EventsView = ({ collections, onNew, onChanged }: EventsViewProps) => {
  const { addToast } = useToasts();
  const [open, setOpen] = useState<string | null>(null);
  const groups = groupEvents(collections);

  const remove = async (g: GroupedEvent) => {
    try {
      await axios.put('/api/v1/program', {
        collections: withoutEvent(collections, g.event),
      });
      addToast('Event removed.', { appearance: 'success', autoDismiss: true });
      onChanged();
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : String(e);
      addToast(message, { appearance: 'error', autoDismiss: true });
    }
  };

  return (
    <div className="space-y-3">
      <Button buttonType="default" onClick={onNew}>
        <PlusIcon />
        <span>New event</span>
      </Button>
      {groups.length === 0 && <p className="description">No events yet.</p>}
      <div className="space-y-2">
        {groups.map((g) => (
          <div key={key(g.event)} className="rounded-lg bg-stone-800/60">
            <button
              type="button"
              onClick={() =>
                setOpen(open === key(g.event) ? null : key(g.event))
              }
              className="flex w-full items-center gap-4 rounded-lg px-4 py-3 text-left hover:bg-stone-700/40"
            >
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-white">{g.event.name}</div>
                <div className="text-xs text-gray-400">
                  {g.event.start} – {g.event.end} · {g.event.theme}
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-1.5">
                {g.rowIds.map((id) => {
                  const i = collections.findIndex((c) => c.id === id);
                  const c = collections[i];
                  return (
                    <span
                      key={id}
                      className="flex items-center gap-1 rounded bg-stone-700 px-1.5 py-0.5 text-xs text-gray-200"
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ background: rowColor(i) }}
                      />
                      {c ? rowName(c) : id}
                    </span>
                  );
                })}
              </div>
            </button>
            {open === key(g.event) && (
              <EventEditor
                group={g}
                collections={collections}
                onClose={() => setOpen(null)}
                onSaved={onChanged}
                onRemove={() => {
                  setOpen(null);
                  remove(g);
                }}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default EventsView;
