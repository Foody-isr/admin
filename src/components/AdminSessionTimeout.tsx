'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { adminSessionClock } from '@/lib/api';
import { useIdleTimeout } from '@/lib/use-idle-timeout';

/** Tracks activity throughout the signed-in portal, including restaurant selection. */
export function AdminSessionTimeout() {
  const pathname = usePathname();
  const [session, setSession] = useState<ReturnType<typeof adminSessionClock>>(null);
  useEffect(() => { setSession(pathname === '/login' || pathname === '/courier-route' ? null : adminSessionClock()); }, [pathname]);
  useIdleTimeout(session?.id, session?.endsAt);
  return null;
}
