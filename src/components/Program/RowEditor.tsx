import ProgramSection from '@app/components/Collections/FormSections/ProgramSection';
import Button from '@app/components/Common/Button';
import type {
  FoundList,
  OwnList,
  ProgramCollection,
} from '@app/components/Program/types';
import { listNameFromUrl } from '@app/components/Program/types';
import type { CollectionFormConfig } from '@app/types/collections';
import {
  ArrowTopRightOnSquareIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import axios from 'axios';
import { Formik } from 'formik';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

const DAY_LABELS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

const fieldClass =
  'rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white';
const inputClass = `w-full ${fieldClass}`;

const splitTags = (text: string) =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

const errorText = (e: unknown) =>
  axios.isAxiosError(e)
    ? (e.response?.data as { message?: string })?.message ?? e.message
    : String(e);

interface RowEditorProps {
  collection: ProgramCollection;
  onClose: () => void;
  onSaved: () => void;
}

const ListLink = ({ url, title }: { url: string; title: string }) => (
  <a
    href={url}
    target="_blank"
    rel="noreferrer"
    className="flex min-w-0 items-center gap-1 truncate text-sm text-gray-200 hover:text-white hover:underline"
  >
    <span className="truncate">{title}</span>
    <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0 text-gray-500" />
  </a>
);

const RowEditor = ({ collection, onClose, onSaved }: RowEditorProps) => {
  const { addToast } = useToasts();
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(collection.title ?? '');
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
  const [newUrl, setNewUrl] = useState('');
  const [newTags, setNewTags] = useState('');
  const [showBlocked, setShowBlocked] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { data: found } = useSWR<{ lists: FoundList[] }>(
    `/api/v1/program/${collection.id}/found`
  );

  const host = collection.type === 'mdblist' ? 'mdblist.com' : 'letterboxd.com';
  const urlOk = /^https:\/\/(www\.)?(letterboxd\.com|mdblist\.com)\/\S+$/i.test(
    newUrl.trim()
  );

  const addOwn = () => {
    if (!urlOk) return;
    const url = newUrl.trim();
    if (own.some((l) => l.url === url)) return;
    setOwn([...own, { url, tags: splitTags(newTags) }]);
    setBlocked(blocked.filter((b) => b !== url));
    setNewUrl('');
    setNewTags('');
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

  const foundLists = (found?.lists ?? []).filter(
    (l) => !blocked.includes(l.url) && !own.some((o) => o.url === l.url)
  );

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
            randomTheme: values.randomTheme ?? '',
            program: {
              ...(values.program ?? {}),
              events: collection.program.events ?? [],
            },
            title,
            weekdays: apiDays.every(Boolean) ? null : apiDays,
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
            <div className="min-w-[14rem] flex-1">
              <label htmlFor={`title-${collection.id}`} className="text-label">
                Title
              </label>
              <input
                id={`title-${collection.id}`}
                className={`${inputClass} mt-1`}
                placeholder="Name of the list · or e.g. Genre: {theme}"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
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

          <ProgramSection
            hideEvents
            values={values}
            setFieldValue={setFieldValue}
            handleChange={handleChange}
          />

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
                  <input
                    className={`${fieldClass} w-56 shrink-0`}
                    placeholder="Tags"
                    value={(l.tags ?? []).join(', ')}
                    onChange={(e) =>
                      setOwn(
                        own.map((o, j) =>
                          j === i
                            ? { ...o, tags: splitTags(e.target.value) }
                            : o
                        )
                      )
                    }
                  />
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
              <div className="flex items-center gap-3">
                <input
                  className={`${fieldClass} min-w-0 flex-1`}
                  placeholder={`https://${host}/…`}
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && addOwn()}
                />
                <input
                  className={`${fieldClass} w-56 shrink-0`}
                  placeholder="Tags"
                  value={newTags}
                  onChange={(e) => setNewTags(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && addOwn()}
                />
                <Button
                  buttonType="default"
                  buttonSize="sm"
                  disabled={!urlOk}
                  onClick={addOwn}
                >
                  Add
                </Button>
              </div>
            </div>
          </div>

          {!ownOnly && (
            <div>
              <div className="flex items-baseline justify-between">
                <div className="text-label">Found by tags</div>
                {blocked.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowBlocked(!showBlocked)}
                    className="text-xs text-gray-400 hover:text-white"
                  >
                    Blocked ({blocked.length})
                  </button>
                )}
              </div>
              {showBlocked && (
                <div className="mt-2 space-y-1 rounded-md bg-stone-800 p-2">
                  {blocked.map((url) => (
                    <div key={url} className="flex items-center gap-3">
                      <div className="min-w-0 flex-1 opacity-60">
                        <ListLink url={url} title={listNameFromUrl(url)} />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setBlocked(blocked.filter((b) => b !== url))
                        }
                        className="text-xs text-gray-400 hover:text-white"
                      >
                        Allow
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-2 max-h-72 space-y-1 overflow-y-auto pr-1">
                {!found && (
                  <div className="text-sm text-gray-500">Loading…</div>
                )}
                {found && foundLists.length === 0 && (
                  <div className="text-sm text-gray-500">
                    Nothing found yet. Lists appear after the next draw.
                  </div>
                )}
                {foundLists.map((l) => (
                  <div key={l.url} className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <ListLink url={l.url} title={l.title} />
                    </div>
                    <span className="shrink-0 rounded bg-stone-700 px-1.5 text-xs text-gray-300">
                      {l.tag}
                    </span>
                    <button
                      type="button"
                      aria-label="Block"
                      title="Never show this list"
                      onClick={() => setBlocked([...blocked, l.url])}
                      className="rounded p-1 text-gray-400 hover:bg-stone-700 hover:text-white"
                    >
                      <XMarkIcon className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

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
