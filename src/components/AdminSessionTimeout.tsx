'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { adminBrowserSession } from '@/lib/api';
import { useIdleTimeout } from '@/lib/use-idle-timeout';

/** Tracks activity throughout the signed-in portal, including restaurant selection. */
export function AdminSessionTimeout() {
  const pathname = usePathname();
  const [session, setSession] = useState<ReturnType<typeof adminBrowserSession>>();
  useEffect(() => { setSession(pathname === '/login' || pathname === '/courier-route' ? undefined : adminBrowserSession()); }, [pathname]);
  useIdleTimeout(session?.id, session?.persistent ?? false);
  return null;
}
