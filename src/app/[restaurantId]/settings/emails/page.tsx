'use client';

import { useMemo } from 'react';
import { useParams } from 'next/navigation';
import { FeatureIntro } from '@/components/help/FeatureIntro';
import { useAuth } from '@/lib/auth-context';
import Editor from '@/components/email-editor/Editor';
import Sender from '@/components/email-editor/Sender';
import { restaurantEmailAPI } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

/** Mount one isolated workspace per active restaurant. */
export default function RestaurantEmails() {
  const { user } = useAuth();
  const id = Number(useParams().restaurantId);
  const { locale } = useI18n();
  const call = useMemo(() => restaurantEmailAPI(id), [id]);
  return (
    <>
      <FeatureIntro feature="mailTemplates" />
      <Editor testAddress={user?.email} key={id} workspace="restaurant" senderPanel={Sender} call={call} locale={locale} />
    </>
  );
}
