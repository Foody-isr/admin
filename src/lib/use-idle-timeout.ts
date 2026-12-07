'use client';

import { useEffect } from 'react';
import { adminBrowserSession, adminSessionStatus, logout } from './api';

const minute = 60_000;
const sendInterval = 15_000;
const maxTimerDelay = 2_147_483_647;
const interactions = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart'] as const;

/** Records interaction and closes expired sessions, including after device sleep. */
export function useIdleTimeout(id: string | undefined, persistent: boolean) {
  useEffect(() => {
    if (!id) return;
    let active = true;
    let deadline = 0;
    let tracksActivity = false;
    let lastInput = 0;
    let lastSend = 0;
    let sentInput = 0;
    let verifying = false;
    let clockTimer: ReturnType<typeof setTimeout>;
    let inputTimer: ReturnType<typeof setTimeout> | undefined;
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('foody-admin-clock-' + id);

    function signOut() {
      if (!active || adminBrowserSession()?.id !== id) return;
      active = false;
      channel?.postMessage('expired');
      // logout clears local storage synchronously and uses a keepalive request.
      void logout()?.catch(() => {});
      window.location.replace('/login');
    }
    function scheduleExpiry() {
      clearTimeout(clockTimer);
      if (!active || !deadline) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) { void sync(); return; }
      clockTimer = setTimeout(() => void sync(), Math.min(remaining, maxTimerDelay));
    }
    async function sync() {
      if (!active || verifying) return;
      verifying = true;
      try {
        const started = Date.now();
        const status = await adminSessionStatus();
        if (!active) return;
        if (!status || status.remainingMs <= 0) { signOut(); return; }
        tracksActivity = status.tracksActivity;
        deadline = started + status.remainingMs;
      } catch {
        if (!active) return;
        if (deadline ? Date.now() >= deadline : !persistent) { signOut(); return; }
        clearTimeout(clockTimer);
        clockTimer = setTimeout(() => void sync(), sendInterval);
        return;
      } finally { verifying = false; }
      if (active && deadline <= Date.now()) { signOut(); return; }
      scheduleExpiry();
    }
    async function sendActivity() {
      inputTimer = undefined;
      if (!active || !lastInput || lastInput <= sentInput) return;
      const started = Date.now();
      lastSend = started;
      const interaction = lastInput;
      sentInput = interaction;
      try {
        const status = await adminSessionStatus(Math.min(30 * minute, Math.max(0, started - interaction)));
        if (!active) return;
        if (!status || status.remainingMs <= 0) { signOut(); return; }
        deadline = Math.max(deadline, started + status.remainingMs);
        channel?.postMessage(deadline);
        scheduleExpiry();
      } catch { if (Date.now() >= deadline) void sync(); }
    }
    function onInteraction() {
      if (!active || !tracksActivity || !deadline || document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now >= deadline) { void sync(); return; }
      lastInput = now;
      if (inputTimer !== undefined) return;
      const delay = Math.max(0, lastSend + sendInterval - now);
      if (delay === 0 || deadline - now < minute) void sendActivity();
      else inputTimer = setTimeout(() => void sendActivity(), delay);
    }
    function onVisible() {
      if (document.visibilityState === 'visible') void sync();
      else if (inputTimer !== undefined) { clearTimeout(inputTimer); void sendActivity(); }
    }
    function onStorage() {
      if (active && adminBrowserSession()?.id !== id) { active = false; window.location.replace('/login'); }
    }
    if (channel) channel.onmessage = ({ data }) => {
      if (data === 'expired') { onStorage(); if (active) void sync(); }
      else if (typeof data === 'number' && data > deadline) { void sync(); }
    };
    for (const event of interactions) window.addEventListener(event, onInteraction, { passive: true });
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('storage', onStorage);
    void sync();
    return () => {
      active = false; clearTimeout(clockTimer); clearTimeout(inputTimer);
      for (const event of interactions) window.removeEventListener(event, onInteraction);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('storage', onStorage);
      channel?.close();
    };
  }, [id, persistent]);
}
