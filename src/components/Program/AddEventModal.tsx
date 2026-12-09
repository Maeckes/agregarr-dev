import Modal from '@app/components/Common/Modal';
import type { ProgramCollection } from '@app/components/Program/types';
import { rowColor } from '@app/components/Program/types';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

interface AddEventModalProps {
  /** ISO date that was clicked */
  day: string;
  collections: ProgramCollection[];
  onClose: () => void;
  onSaved: () => void;
}

const toSpec = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}`;

const inputClass =
  'mt-1 w-full rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white';

const AddEventModal = ({
  day,
  collections,
  onClose,
  onSaved,
}: AddEventModalProps) => {
  const { addToast } = useToasts();
  const [name, setName] = useState('');
  const [theme, setTheme] = useState('');
  const [start, setStart] = useState(toSpec(day));
  const [end, setEnd] = useState(toSpec(day));
  const [rows, setRows] = useState<string[]>([]);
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
      await axios.put('/api/v1/program', {
        collections: collections
          .filter((c) => rows.includes(c.id))
          .map((c) => ({
            id: c.id,
            randomTheme: c.randomTheme,
            program: {
              ...c.program,
              events: [...(c.program.events ?? []), event],
            },
          })),
      });
      addToast('Event added.', { appearance: 'success', autoDismiss: true });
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
      title="New event"
      okText="Add"
      okButtonType="primary"
      okDisabled={!ready || saving}
      loading={saving}
      cancelText="Cancel"
      onOk={save}
      onCancel={onClose}
      customMaxWidth="sm:max-w-xl"
    >
      <div className="space-y-4">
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
                <span className="truncate">{c.displayName ?? c.name}</span>
                <span className="text-xs text-gray-500">{c.libraryName}</span>
              </label>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default AddEventModal;
