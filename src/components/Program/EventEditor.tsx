import Button from '@app/components/Common/Button';
import { saveEvent } from '@app/components/Program/AddEventModal';
import type { GroupedEvent } from '@app/components/Program/EventsView';
import ListsPanel, {
  errorText,
  fieldClass,
  splitTags,
} from '@app/components/Program/ListsPanel';
import type { ProgramCollection } from '@app/components/Program/types';
import { rowColor, rowName } from '@app/components/Program/types';
import axios from 'axios';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

interface EventEditorProps {
  group: GroupedEvent;
  collections: ProgramCollection[];
  onClose: () => void;
  onSaved: () => void;
  onRemove: () => void;
}

const inputClass = `mt-1 w-full ${fieldClass}`;

/** An event, edited like a row: dates, tags, rows and the lists it draws */
const EventEditor = ({
  group,
  collections,
  onClose,
  onSaved,
  onRemove,
}: EventEditorProps) => {
  const { addToast } = useToasts();
  const [name, setName] = useState(group.event.name);
  const [start, setStart] = useState(group.event.start);
  const [end, setEnd] = useState(group.event.end);
  const [theme, setTheme] = useState(group.event.theme);
  const [rows, setRows] = useState<string[]>(group.rowIds);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const ready = theme.trim() && start.trim() && end.trim() && rows.length > 0;

  const save = async () => {
    setSaving(true);
    try {
      await saveEvent(
        collections,
        group,
        {
          name: name.trim() || theme.trim(),
          start: start.trim(),
          end: end.trim(),
          theme: theme.trim(),
        },
        rows
      );
      addToast('Event saved.', { appearance: 'success', autoDismiss: true });
      onSaved();
      onClose();
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    } finally {
      setSaving(false);
    }
  };

  // Lists added here get the event's tags, so every row draws them during it
  const addList = async ({ url, title }: { url: string; title?: string }) => {
    try {
      await axios.put('/api/v1/program/lists', {
        url,
        title,
        tags: splitTags(theme),
      });
      addToast(`Added to ${theme}.`, {
        appearance: 'success',
        autoDismiss: true,
      });
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
    }
  };

  return (
    <div className="space-y-6 border-t border-stone-700 px-4 pb-4 pt-4">
      <div className="flex flex-wrap gap-3">
        <div className="min-w-[12rem] flex-1">
          <label htmlFor={`ev-name-${name}`} className="text-label">
            Name
          </label>
          <input
            id={`ev-name-${name}`}
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="w-28">
          <label className="text-label">
            From
            <input
              className={inputClass}
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
        </div>
        <div className="w-28">
          <label className="text-label">
            To
            <input
              className={inputClass}
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
      </div>

      <div>
        <label className="text-label">
          Tags
          <input
            className={inputClass}
            placeholder="christmas, winter"
            value={theme}
            onChange={(e) => setTheme(e.target.value)}
          />
        </label>
      </div>

      <div>
        <div className="text-label">Rows</div>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {collections.map((c, i) => {
            const on = rows.includes(c.id);
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setRows(
                    on ? rows.filter((id) => id !== c.id) : [...rows, c.id]
                  )
                }
                className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-sm ${
                  on
                    ? 'bg-stone-600 text-white'
                    : 'bg-stone-800 text-gray-500 hover:text-gray-300'
                }`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: rowColor(i), opacity: on ? 1 : 0.4 }}
                />
                {rowName(c)}
              </button>
            );
          })}
        </div>
      </div>

      <ListsPanel
        rowIds={rows}
        tags={group.event.theme}
        showFound
        onAdd={addList}
      />

      <div className="label-tip">
        Days: 24-12, easter, pentecost, advent1, thanksgiving, with +N or -N.
      </div>

      <div className="flex items-center justify-between border-t border-stone-700 pt-4">
        <Button
          buttonType="danger"
          buttonSize="sm"
          disabled={saving}
          onClick={() => (confirmDelete ? onRemove() : setConfirmDelete(true))}
        >
          {confirmDelete ? 'Really delete?' : 'Delete'}
        </Button>
        <div className="flex gap-2">
          <Button buttonType="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            buttonType="primary"
            disabled={!ready || saving}
            onClick={save}
          >
            Save
          </Button>
        </div>
      </div>
    </div>
  );
};

export default EventEditor;
