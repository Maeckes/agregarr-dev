import ProgramSection from '@app/components/Collections/FormSections/ProgramSection';
import Modal from '@app/components/Common/Modal';
import type { ProgramCollection } from '@app/components/Program/types';
import type { CollectionFormConfig } from '@app/types/collections';
import axios from 'axios';
import { Formik } from 'formik';
import { useState } from 'react';
import { useToasts } from 'react-toast-notifications';

interface EditRowModalProps {
  collection: ProgramCollection;
  onClose: () => void;
  onSaved: () => void;
}

const EditRowModal = ({ collection, onClose, onSaved }: EditRowModalProps) => {
  const { addToast } = useToasts();
  const [saving, setSaving] = useState(false);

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
          await axios.put(`/api/v1/program/${collection.id}`, {
            randomTheme: values.randomTheme ?? '',
            program: values.program ?? {},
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
          customMaxWidth="sm:max-w-2xl"
        >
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
