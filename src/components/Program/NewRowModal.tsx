import ProgramSection from '@app/components/Collections/FormSections/ProgramSection';
import Modal from '@app/components/Common/Modal';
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
  onClose: () => void;
  onCreated: () => void;
}

const NewRowModal = ({ onClose, onCreated }: NewRowModalProps) => {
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
          randomTheme: '',
          program: {},
        } as unknown as CollectionFormConfig & { title: string }
      }
      onSubmit={async (values) => {
        const v = values as unknown as CollectionFormConfig & { title: string };
        const library = usable.find((l) => l.key === v.libraryId);
        if (!library) return;
        setSaving(true);
        try {
          const title = v.title.trim();
          await axios.post('/api/v1/collections/create', {
            type: library.type === 'show' ? 'mdblist' : v.type,
            subtype: 'random',
            libraryId: library.key,
            template: title || 'DYNAMIC_RANDOM_TITLE',
            name: title || 'Random list',
            maxItems: 50,
            visibilityConfig: {
              usersHome: true,
              serverOwnerHome: true,
              libraryRecommended: true,
            },
            randomTheme: v.randomTheme ?? '',
            program: v.program ?? {},
          });
          addToast('Row added.', { appearance: 'success', autoDismiss: true });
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
        const v = values as unknown as CollectionFormConfig & { title: string };
        const library = usable.find((l) => l.key === v.libraryId);
        const isShow = library?.type === 'show';
        return (
          <Modal
            title="New row"
            okText="Add"
            okButtonType="primary"
            okDisabled={!library || saving}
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
                <label htmlFor="title" className="text-label">
                  Title
                </label>
                <input
                  id="title"
                  className="mt-1 w-full rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white"
                  placeholder="List title"
                  value={v.title}
                  onChange={(e) => setFieldValue('title', e.target.value)}
                />
              </div>
              <ProgramSection
                values={v}
                setFieldValue={setFieldValue}
                handleChange={handleChange}
              />
            </div>
          </Modal>
        );
      }}
    </Formik>
  );
};

export default NewRowModal;
