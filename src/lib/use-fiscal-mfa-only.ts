'use client';

import { useEffect, useState } from 'react';
import { getStaffAuthPolicy } from './api';

/** Loads the server's sign-in policy, defaulting the UI to the standard policy. */
export function useFiscalMFAOnly(): boolean {
  const [fiscalOnly, setFiscalOnly] = useState(false);
  useEffect(() => {
    let active = true;
    getStaffAuthPolicy().then(policy => {
      if (active) setFiscalOnly(policy.fiscal_mfa_only === true);
    }).catch(() => { /* Only the server decides whether a factor is required. */ });
    return () => { active = false; };
  }, []);
  return fiscalOnly;
}
