import ProgramSection from '@app/components/Collections/FormSections/ProgramSection';
import Button from '@app/components/Common/Button';
import ListsPanel, {
  errorText,
  fieldClass,
  ListLink,
  splitTags,
} from '@app/components/Program/ListsPanel';
import TagPicker from '@app/components/Program/TagPicker';
import type { OwnList, ProgramCollection } from '@app/components/Program/types';
import { listNameFromUrl } from '@app/components/Program/types';
import type { CollectionFormConfig } from '@app/types/collections';
import { XMarkIcon } from '@heroicons/react/24/outline';
import axios from 'axios';
import { Formik } from 'formik';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

const DAY_LABELS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

const inputClass = `w-full ${fieldClass}`;

interface RowEditorProps {
  collection: ProgramCollection;
  onClose: () => void;
  onSaved: () => void;
}

const RowEditor = ({ collection, onClose, onSaved }: RowEditorProps) => {
  const { addToast } = useToasts();
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(collection.title ?? '');
  const [label, setLabel] = useState(collection.label ?? '');
  // A row that only shows during its event
  const isEvent = collection.eventOnly;
  const firstEvent = collection.program.events?.[0];
  const [start, setStart] = useState(firstEvent?.start ?? '');
  const [end, setEnd] = useState(firstEvent?.end ?? '');
  const [eventTags, setEventTags] = useState(firstEvent?.theme ?? '');
  // Monday first in the UI, Sunday first in the API
  const [days, setDays] = useState<boolean[]>(() => {
    const api = collection.weekdays ?? Array(7).fill(true);
    return [...api.slice(1), api[0]];
  });
  const [ownOnly, setOwnOnly] = useState(!!collection.ownListsOnly);
  const [own, setOwn] = useState<OwnList[]>(collection.ownLists ?? []);
  const [blocked, setBlocked] = useState<string[]>(
    collection.blockedLists ?? []
  );
  const [confirmDelete, setConfirmDelete] = useState(false);

  const addOwn = ({ url, title }: { url: string; title?: string }) => {
    if (own.some((l) => l.url === url)) return;
    setOwn([...own, { url, title, tags: [] }]);
    setBlocked(blocked.filter((b) => b !== url));
  };

  const remove = async () => {
    setSaving(true);
    try {
      await axios.delete(`/api/v1/collections/${collection.id}`);
      addToast('Row deleted.', { appearance: 'success', autoDismiss: true });
      onSaved();
      onClose();
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
      setSaving(false);
    }
  };

  return (
    <Formik
      initialValues={
        {
          randomTheme: collection.randomTheme ?? '',
          program: collection.program ?? {},
        } as unknown as CollectionFormConfig
      }
      onSubmit={async (values) => {
        setSaving(true);
        try {
          const apiDays = [days[6], ...days.slice(0, 6)];
          await axios.put(`/api/v1/program/${collection.id}`, {
            randomTheme: isEvent ? '' : values.randomTheme ?? '',
            program: isEvent
              ? {
                  events: [
                    {
                      name: label.trim() || title.trim() || eventTags.trim(),
                      start: start.trim(),
                      end: end.trim(),
                      theme: eventTags.trim(),
                    },
                  ],
                }
              : {
                  ...(values.program ?? {}),
                  events: collection.program.events ?? [],
                },
            title,
            label,
            weekdays: isEvent || apiDays.every(Boolean) ? null : apiDays,
            ownLists: own,
            ownListsOnly: ownOnly,
            blockedLists: blocked,
          });
          // Draw a list that fits the new settings right away
          axios.post(`/api/v1/collections/${collection.id}/sync`).catch(() => {
            /* a full sync may be running; it picks the change up */
          });
          addToast('Saved. Drawing a new list…', {
            appearance: 'success',
            autoDismiss: true,
          });
          onSaved();
          onClose();
        } catch (e) {
          addToast(errorText(e), { appearance: 'error', autoDismiss: true });
        } finally {
          setSaving(false);
        }
      }}
    >
      {({ values, setFieldValue, handleChange, submitForm }) => (
        <div className="space-y-6 border-t border-stone-700 px-4 pb-4 pt-4">
          <div className="flex flex-wrap items-end gap-4">
            <div className="min-w-[10rem] flex-1">
              <label htmlFor={`label-${collection.id}`} className="text-label">
                Name
              </label>
              <input
                id={`label-${collection.id}`}
                className={`${inputClass} mt-1`}
                placeholder="Horror, Kurios…"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div className="min-w-[14rem] flex-1">
              <label htmlFor={`title-${collection.id}`} className="text-label">
                Title in Plex
              </label>
              <input
                id={`title-${collection.id}`}
                className={`${inputClass} mt-1`}
                placeholder="Name of the list · or e.g. Genre: {theme}"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            {isEvent ? (
              <>
                <div className="w-28">
                  <label className="text-label">
                    From
                    <input
                      className={`${inputClass} mt-1`}
                      value={start}
                      onChange={(e) => setStart(e.target.value)}
                    />
                  </label>
                </div>
                <div className="w-28">
                  <label className="text-label">
                    To
                    <input
                      className={`${inputClass} mt-1`}
                      value={end}
                      onChange={(e) => setEnd(e.target.value)}
                    />
                  </label>
                </div>
              </>
            ) : (
              <div>
                <div className="text-label">Days</div>
                <div className="mt-1 flex gap-1">
                  {DAY_LABELS.map((label, i) => (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={days[i]}
                      onClick={() =>
                        setDays(days.map((d, j) => (j === i ? !d : d)))
                      }
                      className={`h-9 w-9 rounded-md text-xs font-semibold ${
                        days[i]
                          ? 'bg-orange-600 text-white'
                          : 'bg-gray-700 text-gray-400'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div>
            <div className="text-label">Lists</div>
            <div className="mt-1 inline-flex rounded-md bg-stone-800 p-0.5">
              {[
                { value: false, label: 'Found by tags + mine' },
                { value: true, label: 'Only my lists' },
              ].map((o) => (
                <button
                  key={o.label}
                  type="button"
                  onClick={() => setOwnOnly(o.value)}
                  className={`rounded px-3 py-1.5 text-sm ${
                    ownOnly === o.value
                      ? 'bg-stone-600 font-semibold text-white'
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>

          {isEvent ? (
            <div>
              <div className="text-label">Tags</div>
              <div className="mt-1">
                <TagPicker
                  tags={splitTags(eventTags)}
                  onChange={(tags) => setEventTags(tags.join(', '))}
                />
              </div>
            </div>
          ) : (
            <ProgramSection
              hideEvents
              tagPicker
              values={values}
              setFieldValue={setFieldValue}
              handleChange={handleChange}
            />
          )}

          <div>
            <div className="text-label">My lists</div>
            <div className="mt-2 space-y-2">
              {own.map((l, i) => (
                <div key={l.url} className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <ListLink
                      url={l.url}
                      title={l.title || listNameFromUrl(l.url)}
                    />
                  </div>
                  <div className="w-80 shrink-0">
                    <TagPicker
                      tags={l.tags ?? []}
                      max={6}
                      onChange={(tags) =>
                        setOwn(
                          own.map((o, j) => (j === i ? { ...o, tags } : o))
                        )
                      }
                    />
                  </div>
                  <button
                    type="button"
                    aria-label="Remove"
                    onClick={() => setOwn(own.filter((_, j) => j !== i))}
                    className="rounded p-1 text-gray-400 hover:bg-stone-700 hover:text-white"
                  >
                    <XMarkIcon className="h-4 w-4" />
                  </button>
                </div>
              ))}
              {own.length === 0 && (
                <div className="text-sm text-gray-500">
                  None yet. Search or paste a link below.
                </div>
              )}
            </div>
          </div>

          <ListsPanel
            rowIds={[collection.id]}
            showFound={!ownOnly}
            exclude={own.map((l) => l.url)}
            onAdd={addOwn}
            rowBlocked={blocked}
            onAllowRow={(url) => setBlocked(blocked.filter((b) => b !== url))}
          />

          <div className="flex items-center justify-between border-t border-stone-700 pt-4">
            <Button
              buttonType="danger"
              buttonSize="sm"
              disabled={saving}
              onClick={() =>
                confirmDelete ? remove() : setConfirmDelete(true)
              }
            >
              {confirmDelete ? 'Really delete?' : 'Delete'}
            </Button>
            <div className="flex gap-2">
              <Button buttonType="default" onClick={onClose}>
                Cancel
              </Button>
              <Button
                buttonType="primary"
                disabled={saving}
                onClick={() => submitForm()}
              >
                Save
              </Button>
            </div>
          </div>
        </div>
      )}
    </Formik>
  );
};

export default RowEditor;
