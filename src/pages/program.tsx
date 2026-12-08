import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import ProgramPage from '@app/components/Program/ProgramPage';
import { useUser } from '@app/hooks/useUser';
import type { NextPage } from 'next';

const Program: NextPage = () => {
  const { user } = useUser();

  if (!user) {
    return <LoadingSpinner />;
  }

  return <ProgramPage />;
};

export default Program;
