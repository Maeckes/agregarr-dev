import { PRESETS } from '@app/components/Collections/FormSections/ProgramSection';
import Modal from '@app/components/Common/Modal';
import type { GroupedEvent } from '@app/components/Program/EventsView';
import type { ProgramCollection } from '@app/components/Program/types';
import { rowColor, rowName } from '@app/components/Program/types';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

interface AddEventModalProps {
  /** ISO date that was clicked */
  day?: string;
  /** Event being edited */
  group?: GroupedEvent;
  collections: ProgramCollection[];
  onClose: () => void;
  onSaved: () => void;
}

const toSpec = (iso?: string) =>
  iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}` : '';

const same = (
  a: { name: string; start: string; end: string; theme: string },
  b: { name: string; start: string; end: string; theme: string }
) =>
  a.name === b.name &&
  a.start === b.start &&
  a.end === b.end &&
  a.theme === b.theme;

/** Replace an event (or add one) on the chosen rows */
export const saveEvent = (
  collections: ProgramCollection[],
  group: GroupedEvent | undefined,
  event: { name: string; start: string; end: string; theme: string },
  rows: string[]
) =>
  axios.put('/api/v1/program', {
    collections: collections
      .filter(
        (c) => rows.includes(c.id) || (group && group.rowIds.includes(c.id))
      )
      .map((c) => {
        const kept = (c.program.events ?? []).filter(
          (e) => !group || !same(e, group.event)
        );
        return {
          id: c.id,
          randomTheme: c.randomTheme,
          program: {
            ...c.program,
            events: rows.includes(c.id) ? [...kept, event] : kept,
          },
        };
      }),
  });

const inputClass =
  'mt-1 w-full rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white';

const AddEventModal = ({
  day,
  group,
  collections,
  onClose,
  onSaved,
}: AddEventModalProps) => {
  const { addToast } = useToasts();
  const [name, setName] = useState(group?.event.name ?? '');
  const [theme, setTheme] = useState(group?.event.theme ?? '');
  const [start, setStart] = useState(group?.event.start ?? toSpec(day));
  const [end, setEnd] = useState(group?.event.end ?? toSpec(day));
  const [rows, setRows] = useState<string[]>(group?.rowIds ?? []);
  const [saving, setSaving] = useState(false);

  const ready = theme.trim() && start.trim() && end.trim() && rows.length > 0;

  const save = async () => {
    setSaving(true);
    try {
      const event = {
        name: name.trim() || theme.trim(),
        start: start.trim(),
        end: end.trim(),
        theme: theme.trim(),
      };
      await saveEvent(collections, group, event, rows);
      addToast(group ? 'Event saved.' : 'Event added.', {
        appearance: 'success',
        autoDismiss: true,
      });
      onSaved();
      onClose();
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : String(e);
      addToast(message, { appearance: 'error', autoDismiss: true });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={group ? 'Event' : 'New event'}
      okText={group ? 'Save' : 'Add'}
      okButtonType="primary"
      okDisabled={!ready || saving}
      loading={saving}
      cancelText="Cancel"
      onOk={save}
      onCancel={onClose}
      customMaxWidth="sm:max-w-xl"
    >
      <div className="space-y-4">
        {!group && (
          <select
            aria-label="Template"
            className={inputClass}
            value=""
            onChange={(e) => {
              const p = PRESETS.find((x) => x.name === e.target.value);
              if (!p) return;
              setName(p.name);
              setStart(p.start);
              setEnd(p.end);
              setTheme(p.theme);
            }}
          >
            <option value="">Start from a template…</option>
            {PRESETS.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <div className="flex gap-3">
          <div className="flex-1">
            <label htmlFor="eventName" className="text-label">
              Name
            </label>
            <input
              id="eventName"
              className={inputClass}
              placeholder="Movie night"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="w-28">
            <label htmlFor="eventStart" className="text-label">
              From
            </label>
            <input
              id="eventStart"
              className={inputClass}
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </div>
          <div className="w-28">
            <label htmlFor="eventEnd" className="text-label">
              To
            </label>
            <input
              id="eventEnd"
              className={inputClass}
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </div>
        </div>
        <div>
          <label htmlFor="eventTheme" className="text-label">
            Theme
          </label>
          <input
            id="eventTheme"
            className={inputClass}
            placeholder="heist, road movie"
            value={theme}
            onChange={(e) => setTheme(e.target.value)}
          />
        </div>
        <div>
          <div className="text-label">Rows</div>
          <div className="mt-1 space-y-1">
            {collections.map((c, i) => (
              <label
                key={c.id}
                className="flex cursor-pointer items-center gap-2 text-sm text-gray-200"
              >
                <input
                  type="checkbox"
                  className="rounded border-gray-500 bg-gray-700"
                  checked={rows.includes(c.id)}
                  onChange={(e) =>
                    setRows(
                      e.target.checked
                        ? [...rows, c.id]
                        : rows.filter((id) => id !== c.id)
                    )
                  }
                />
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: rowColor(i) }}
                />
                <span className="truncate">{rowName(c)}</span>
                <span className="text-xs text-gray-500">{c.libraryName}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="label-tip">
          Days: 24-12, easter, pentecost, advent1, thanksgiving, with +N or -N.
        </div>
      </div>
    </Modal>
  );
};

export default AddEventModal;
