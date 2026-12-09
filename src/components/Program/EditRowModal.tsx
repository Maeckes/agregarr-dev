import ProgramSection from '@app/components/Collections/FormSections/ProgramSection';
import Modal from '@app/components/Common/Modal';
import type { ProgramCollection } from '@app/components/Program/types';
import type { CollectionFormConfig } from '@app/types/collections';
import axios from 'axios';
import { Formik } from 'formik';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

const DAY_LABELS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

interface EditRowModalProps {
  collection: ProgramCollection;
  onClose: () => void;
  onSaved: () => void;
}

const EditRowModal = ({ collection, onClose, onSaved }: EditRowModalProps) => {
  const { addToast } = useToasts();
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(collection.title ?? '');
  // Monday first in the UI, Sunday first in the API
  const [days, setDays] = useState<boolean[]>(() => {
    const api = collection.weekdays ?? Array(7).fill(true);
    return [...api.slice(1), api[0]];
  });
  const [confirmDelete, setConfirmDelete] = useState(false);

  const remove = async () => {
    setSaving(true);
    try {
      await axios.delete(`/api/v1/collections/${collection.id}`);
      addToast('Row deleted.', { appearance: 'success', autoDismiss: true });
      onSaved();
      onClose();
    } catch (e) {
      const message = axios.isAxiosError(e)
        ? (e.response?.data as { message?: string })?.message ?? e.message
        : String(e);
      addToast(message, { appearance: 'error', autoDismiss: true });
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
            randomTheme: values.randomTheme ?? '',
            program: values.program ?? {},
            title,
            weekdays: apiDays.every(Boolean) ? null : apiDays,
          });
          addToast('Saved.', { appearance: 'success', autoDismiss: true });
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
      }}
    >
      {({ values, setFieldValue, handleChange, submitForm }) => (
        <Modal
          title={collection.displayName ?? collection.name}
          subTitle={collection.libraryName}
          okText="Save"
          okButtonType="primary"
          okDisabled={saving}
          loading={saving}
          cancelText="Cancel"
          onOk={() => submitForm()}
          onCancel={onClose}
          tertiaryText={confirmDelete ? 'Really delete?' : 'Delete'}
          tertiaryButtonType="danger"
          onTertiary={() => (confirmDelete ? remove() : setConfirmDelete(true))}
          customMaxWidth="sm:max-w-2xl"
        >
          <div className="mb-4 flex flex-wrap items-end gap-4">
            <div className="min-w-[14rem] flex-1">
              <label htmlFor="rowTitle" className="text-label">
                Title
              </label>
              <input
                id="rowTitle"
                className="mt-1 w-full rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white"
                placeholder="List name · or e.g. Genre: {theme}"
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
          <ProgramSection
            values={values}
            setFieldValue={setFieldValue}
            handleChange={handleChange}
          />
        </Modal>
      )}
    </Formik>
  );
};

export default EditRowModal;
