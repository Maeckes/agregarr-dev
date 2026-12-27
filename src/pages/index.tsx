import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import type { NextPage } from 'next';
import { useRouter } from 'next/router';
import { useEffect } from 'react';

// Program is the start page; the Home collections view lives at /home.
const Index: NextPage = () => {
  const router = useRouter();

  useEffect(() => {
    router.replace('/program');
  }, [router]);

  return <LoadingSpinner />;
};

export default Index;
