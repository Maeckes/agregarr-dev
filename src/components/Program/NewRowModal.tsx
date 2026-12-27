import ProgramSection, {
  PRESETS,
} from '@app/components/Collections/FormSections/ProgramSection';
import Modal from '@app/components/Common/Modal';
import TagPicker from '@app/components/Program/TagPicker';
import type { CollectionFormConfig } from '@app/types/collections';
import axios from 'axios';
import { Formik } from 'formik';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

interface Library {
  key: string;
  name: string;
  type: string;
}

interface NewRowModalProps {
  /** A row that only shows during its dates; with the clicked day */
  event?: { day?: string };
  onClose: () => void;
  onCreated: () => void;
}

const toSpec = (iso?: string) =>
  iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}` : '';

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white';

const NewRowModal = ({ event, onClose, onCreated }: NewRowModalProps) => {
  const [start, setStart] = useState(toSpec(event?.day));
  const [end, setEnd] = useState(toSpec(event?.day));
  const { addToast } = useToasts();
  const [saving, setSaving] = useState(false);
  const { data: libraries = [] } = useSWR<Library[]>(
    '/api/v1/settings/plex/libraries'
  );
  const usable = libraries.filter(
    (l) => l.type === 'movie' || l.type === 'show'
  );

  return (
    <Formik
      initialValues={
        {
          libraryId: '',
          type: 'letterboxd',
          subtype: 'random',
          title: '',
          label: '',
          randomTheme: '',
          program: {},
        } as unknown as CollectionFormConfig & { title: string; label: string }
      }
      onSubmit={async (values) => {
        const v = values as unknown as CollectionFormConfig & {
          title: string;
          label: string;
        };
        const library = usable.find((l) => l.key === v.libraryId);
        if (!library) return;
        setSaving(true);
        try {
          const title = v.title.trim();
          await axios.post('/api/v1/collections/create', {
            // Required by the API; the server assigns the real id
            id: '',
            type: library.type === 'show' ? 'mdblist' : v.type,
            subtype: 'random',
            libraryId: library.key,
            template: title || 'DYNAMIC_RANDOM_TITLE',
            name: title || 'Random list',
            maxItems: 100,
            // Collection covers only show under Library > Collections
            autoPoster: false,
            visibilityConfig: {
              usersHome: true,
              serverOwnerHome: true,
              libraryRecommended: true,
            },
            programLabel: v.label.trim() || undefined,
            randomTheme: event ? '' : v.randomTheme ?? '',
            program: event
              ? {
                  events: [
                    {
                      name: v.label.trim() || title || v.randomTheme,
                      start: start.trim(),
                      end: end.trim(),
                      theme: v.randomTheme ?? '',
                    },
                  ],
                }
              : v.program ?? {},
          });
          addToast(event ? 'Event added.' : 'Row added.', {
            appearance: 'success',
            autoDismiss: true,
          });
          onCreated();
          onClose();
        } catch (e) {
          const message = axios.isAxiosError(e)
            ? (e.response?.data as { message?: string })?.message ?? e.message
            : String(e);
          addToast(message, { appearance: 'error', autoDismiss: true });
        } finally {
          setSaving(false);
        }
      }}
    >
      {({ values, setFieldValue, handleChange, submitForm }) => {
        const v = values as unknown as CollectionFormConfig & {
          title: string;
          label: string;
        };
        const library = usable.find((l) => l.key === v.libraryId);
        const isShow = library?.type === 'show';
        return (
          <Modal
            title={event ? 'New event' : 'New row'}
            okText="Add"
            okButtonType="primary"
            okDisabled={
              !library ||
              saving ||
              (!!event &&
                (!start.trim() || !end.trim() || !v.randomTheme?.trim()))
            }
            loading={saving}
            cancelText="Cancel"
            onOk={() => submitForm()}
            onCancel={onClose}
            customMaxWidth="sm:max-w-2xl"
          >
            <div className="space-y-4">
              <div className="flex flex-wrap gap-3">
                <div className="min-w-[12rem] flex-1">
                  <label htmlFor="libraryId" className="text-label">
                    Library
                  </label>
                  <select
                    id="libraryId"
                    className="mt-1 w-full rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white"
                    value={v.libraryId ?? ''}
                    onChange={(e) => setFieldValue('libraryId', e.target.value)}
                  >
                    <option value="">Select…</option>
                    {usable.map((l) => (
                      <option key={l.key} value={l.key}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-[10rem]">
                  <label htmlFor="source" className="text-label">
                    Lists from
                  </label>
                  <select
                    id="source"
                    className="mt-1 w-full rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white"
                    value={isShow ? 'mdblist' : v.type}
                    disabled={isShow}
                    onChange={(e) => setFieldValue('type', e.target.value)}
                  >
                    <option value="letterboxd">Letterboxd</option>
                    <option value="mdblist">MDBList</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="label" className="text-label">
                  Name
                </label>
                <input
                  id="label"
                  className="mt-1 w-full rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white"
                  placeholder="Horror, Kurios…"
                  value={v.label}
                  onChange={(e) => setFieldValue('label', e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="title" className="text-label">
                  Title in Plex
                </label>
                <input
                  id="title"
                  className="mt-1 w-full rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white"
                  placeholder="Empty: name of the list"
                  value={v.title}
                  onChange={(e) => setFieldValue('title', e.target.value)}
                />
              </div>
              {event ? (
                <>
                  <div className="flex flex-wrap gap-3">
                    <div className="min-w-[12rem] flex-1">
                      <label className="text-label">
                        Template
                        <select
                          className={fieldClass}
                          value=""
                          onChange={(e) => {
                            const p = PRESETS.find(
                              (x) => x.name === e.target.value
                            );
                            if (!p) return;
                            setFieldValue('label', p.name);
                            setFieldValue('randomTheme', p.theme);
                            setStart(p.start);
                            setEnd(p.end);
                          }}
                        >
                          <option value="">Choose…</option>
                          {PRESETS.map((p) => (
                            <option key={p.name} value={p.name}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="w-28">
                      <label className="text-label">
                        From
                        <input
                          className={fieldClass}
                          placeholder="20-12"
                          value={start}
                          onChange={(e) => setStart(e.target.value)}
                        />
                      </label>
                    </div>
                    <div className="w-28">
                      <label className="text-label">
                        To
                        <input
                          className={fieldClass}
                          placeholder="26-12"
                          value={end}
                          onChange={(e) => setEnd(e.target.value)}
                        />
                      </label>
                    </div>
                  </div>
                  <div>
                    <div className="text-label">Tags</div>
                    <div className="mt-1">
                      <TagPicker
                        tags={(v.randomTheme ?? '')
                          .split(',')
                          .map((t) => t.trim())
                          .filter(Boolean)}
                        onChange={(tags) =>
                          setFieldValue('randomTheme', tags.join(', '))
                        }
                      />
                    </div>
                    <div className="label-tip">
                      Days: 24-12, easter, pentecost, advent1, thanksgiving,
                      with +N or -N.
                    </div>
                  </div>
                </>
              ) : (
                <ProgramSection
                  tagPicker
                  values={v}
                  setFieldValue={setFieldValue}
                  handleChange={handleChange}
                />
              )}
            </div>
          </Modal>
        );
      }}
    </Formik>
  );
};

export default NewRowModal;
