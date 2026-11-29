'use client';

import { useParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import PlatformSupport from '@/components/PlatformSupport';
import { redirect } from 'next/navigation';

/** Device and role diagnostics for the operator's current restaurant. */
export default function RestaurantSupportPage() {
  const { restaurantId } = useParams();
  const { user } = useAuth();
  if (user?.role !== 'superadmin') redirect(`/${restaurantId}/dashboard`);
  return <PlatformSupport detailsFor={Number(restaurantId)} />;
}
