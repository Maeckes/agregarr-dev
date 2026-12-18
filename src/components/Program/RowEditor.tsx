import ProgramSection from '@app/components/Collections/FormSections/ProgramSection';
import Button from '@app/components/Common/Button';
import HistoryPanel from '@app/components/Program/HistoryPanel';
import ListsPanel, {
  errorText,
  fieldClass,
  splitTags,
} from '@app/components/Program/ListsPanel';
import TagPicker from '@app/components/Program/TagPicker';
import type { OwnList, ProgramCollection } from '@app/components/Program/types';
import type { CollectionFormConfig } from '@app/types/collections';
import axios from 'axios';
import { Formik } from 'formik';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

const DAY_LABELS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

const inputClass = `w-full ${fieldClass}`;

interface Period {
  name: string;
  start: string;
  end: string;
  theme: string;
}

interface RowEditorProps {
  collection: ProgramCollection;
  onClose: () => void;
  onSaved: () => void;
}

/** What the "Marked lists" choice does, in one line */
const shareHint = (only: boolean) =>
  only
    ? 'Draws only from your custom, starred and liked lists.'
    : 'The more lists you mark, the more often one of them comes back (up to 7 in 10 draws). The rest are new lists.';

const RowEditor = ({ collection, onClose, onSaved }: RowEditorProps) => {
  const { addToast } = useToasts();
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(collection.title ?? '');
  const [label, setLabel] = useState(collection.label ?? '');
  // A row that only shows during its event
  const isEvent = collection.eventOnly;
  // Its periods, e.g. one per season; the first running one plays
  const [periods, setPeriods] = useState<Period[]>(() =>
    (collection.program.events?.length
      ? collection.program.events
      : [{ name: '', start: '', end: '', theme: '' }]
    ).map((e) => ({
      name: e.name ?? '',
      start: e.start ?? '',
      end: e.end ?? '',
      theme: e.theme ?? '',
    }))
  );
  const setPeriod = (i: number, change: Partial<Period>) =>
    setPeriods(periods.map((p, j) => (j === i ? { ...p, ...change } : p)));
  // Monday first in the UI, Sunday first in the API
  const [days, setDays] = useState<boolean[]>(() => {
    const api = collection.weekdays ?? Array(7).fill(true);
    return [...api.slice(1), api[0]];
  });
  const [hoursOn, setHoursOn] = useState(!!collection.hours);
  const [from, setFrom] = useState(collection.hours?.start ?? '23:00');
  const [to, setTo] = useState(collection.hours?.end ?? '05:00');
  const [ownOnly, setOwnOnly] = useState(!!collection.ownListsOnly);
  const [inOrder, setInOrder] = useState(!!collection.ownListsInOrder);
  const [every, setEvery] = useState(collection.newListEvery ?? 'sync');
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

  /** Put one list in the row now; the next regular change draws again */
  const showNow = async (url: string, listTitle?: string) => {
    const name = listTitle?.trim() || 'this list';
    try {
      await axios.put(`/api/v1/program/${collection.id}`, {
        showNow: url,
        ...(listTitle?.trim() && { showNowTitle: listTitle.trim() }),
      });
    } catch (e) {
      addToast(errorText(e), { appearance: 'error', autoDismiss: true });
      return;
    }
    addToast(`Up next: ${name}. Syncing the row…`, {
      appearance: 'info',
      autoDismiss: true,
    });
    onSaved();
    // Sync the row while the pick waits; a sync already running (or a full
    // sync) may take it instead. Then report what reached Plex.
    let posted = false;
    for (let i = 0; i < 60; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 15000));
      let data: ProgramCollection;
      try {
        data = (
          await axios.get<ProgramCollection>(`/api/v1/program/${collection.id}`)
        ).data;
      } catch {
        continue;
      }
      if (i > 0) onSaved();
      if (data.next?.url === url && !data.syncing && !posted) {
        try {
          await axios.post(`/api/v1/collections/${collection.id}/sync`);
          posted = true;
        } catch (e) {
          if (!(axios.isAxiosError(e) && e.response?.status === 409)) {
            addToast(errorText(e), { appearance: 'error', autoDismiss: true });
            return;
          }
        }
        continue;
      }
      if (data.next || data.syncing || data.drawing) continue;
      if (data.current?.url === url) {
        addToast(`Now in Plex: ${data.current.title || name}`, {
          appearance: 'success',
          autoDismiss: true,
        });
      } else if (data.problem) {
        addToast(data.problem, { appearance: 'error' });
      } else {
        addToast(
          `Plex got "${
            data.current?.title || 'another list'
          }" instead of ${name}.`,
          { appearance: 'error' }
        );
      }
      return;
    }
    addToast(`${name} is still waiting for the row to sync.`, {
      appearance: 'warning',
      autoDismiss: true,
    });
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
                  events: periods
                    .filter((p) => p.start.trim() && p.theme.trim())
                    .map((p) => ({
                      name:
                        (periods.length > 1 && p.name.trim()) ||
                        label.trim() ||
                        title.trim() ||
                        p.theme.trim(),
                      start: p.start.trim(),
                      end: p.end.trim(),
                      theme: p.theme.trim(),
                    })),
                }
              : {
                  ...(values.program ?? {}),
                  events: collection.program.events ?? [],
                },
            title,
            label,
            weekdays: isEvent || apiDays.every(Boolean) ? null : apiDays,
            hours:
              !isEvent && hoursOn && from && to && from !== to
                ? { start: from, end: to }
                : null,
            ownLists: own,
            ownListsOnly: ownOnly,
            ownListsInOrder: ownOnly && inOrder,
            newListEvery: every,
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
            {isEvent ? null : (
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
                  <button
                    type="button"
                    aria-pressed={hoursOn}
                    onClick={() => setHoursOn(!hoursOn)}
                    className={`h-9 rounded-md px-3 text-xs font-semibold ${
                      hoursOn
                        ? 'bg-orange-600 text-white'
                        : 'bg-gray-700 text-gray-400'
                    }`}
                  >
                    Hours
                  </button>
                  {hoursOn && (
                    <>
                      <input
                        type="time"
                        aria-label="From"
                        className={`${fieldClass} h-9`}
                        value={from}
                        onChange={(e) => setFrom(e.target.value)}
                      />
                      <span className="self-center text-gray-400">–</span>
                      <input
                        type="time"
                        aria-label="To"
                        className={`${fieldClass} h-9`}
                        value={to}
                        onChange={(e) => setTo(e.target.value)}
                      />
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          <div>
            <div className="text-label">New list</div>
            <div className="mt-1 inline-flex rounded-md bg-stone-800 p-0.5">
              {(
                [
                  { value: 'sync', label: 'Every sync' },
                  { value: 'day', label: 'Daily' },
                  { value: 'week', label: 'Weekly' },
                  ...(every === 'custom'
                    ? [{ value: 'custom', label: 'Own schedule' }]
                    : []),
                ] as { value: typeof every; label: string }[]
              ).map((o) => (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => setEvery(o.value)}
                  className={`rounded px-3 py-1.5 text-sm ${
                    every === o.value
                      ? 'bg-stone-600 font-semibold text-white'
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-label">Marked lists</div>
            <div className="mt-1 inline-flex rounded-md bg-stone-800 p-0.5">
              {[
                { only: false, label: 'Mixed' },
                { only: true, label: 'Only' },
              ].map((o) => (
                <button
                  key={o.label}
                  title={shareHint(o.only)}
                  type="button"
                  onClick={() => setOwnOnly(o.only)}
                  className={`rounded px-3 py-1.5 text-sm ${
                    ownOnly === o.only
                      ? 'bg-stone-600 font-semibold text-white'
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {ownOnly && (
              <label
                className="mt-2 flex items-center gap-2 text-sm text-gray-300"
                title="Play the lists one after another, top to bottom"
              >
                <input
                  type="checkbox"
                  className="rounded border-gray-500 bg-gray-700"
                  checked={inOrder}
                  onChange={(e) => setInOrder(e.target.checked)}
                />
                In order
              </label>
            )}
          </div>

          {isEvent ? (
            <div className="space-y-4">
              {periods.map((p, i) => (
                <div key={i} className="space-y-2">
                  <div className="flex flex-wrap items-end gap-4">
                    {periods.length > 1 && (
                      <div className="min-w-[8rem] flex-1">
                        <label className="text-label">
                          Period
                          <input
                            className={`${inputClass} mt-1`}
                            placeholder="Winter"
                            value={p.name}
                            onChange={(e) =>
                              setPeriod(i, { name: e.target.value })
                            }
                          />
                        </label>
                      </div>
                    )}
                    <div className="w-28">
                      <label className="text-label">
                        From
                        <input
                          className={`${inputClass} mt-1`}
                          value={p.start}
                          onChange={(e) =>
                            setPeriod(i, { start: e.target.value })
                          }
                        />
                      </label>
                    </div>
                    <div className="w-28">
                      <label className="text-label">
                        To
                        <input
                          className={`${inputClass} mt-1`}
                          value={p.end}
                          onChange={(e) =>
                            setPeriod(i, { end: e.target.value })
                          }
                        />
                      </label>
                    </div>
                    {periods.length > 1 && (
                      <button
                        type="button"
                        aria-label="Remove period"
                        className="pb-2 text-stone-400 hover:text-red-400"
                        onClick={() =>
                          setPeriods(periods.filter((_, j) => j !== i))
                        }
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  <TagPicker
                    tags={splitTags(p.theme)}
                    onChange={(tags) =>
                      setPeriod(i, { theme: tags.join(', ') })
                    }
                  />
                </div>
              ))}
              <button
                type="button"
                className="text-sm text-stone-400 hover:text-white"
                onClick={() =>
                  setPeriods([
                    ...periods,
                    { name: '', start: '', end: '', theme: '' },
                  ])
                }
              >
                + Period
              </button>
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

          <ListsPanel
            rowIds={[collection.id]}
            showFound={!ownOnly}
            exclude={own.map((l) => l.url)}
            onAdd={addOwn}
            own={own}
            onOwnChange={setOwn}
            rowBlocked={blocked}
            onAllowRow={(url) => setBlocked(blocked.filter((b) => b !== url))}
            onShowNow={showNow}
          />

          <HistoryPanel
            rowId={collection.id}
            history={collection.history ?? []}
            own={own}
            liked={collection.likedLists ?? []}
            onStar={addOwn}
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
