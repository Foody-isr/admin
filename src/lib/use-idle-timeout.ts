'use client';

import { useEffect, useRef, useState } from 'react';
import { adminSessionClock, adminSessionRemaining, logout } from './api';

const minute = 60_000;
const sendInterval = 15_000;
const interactions = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart'] as const;

/** Warns in the final minute and closes expired sessions, including after device sleep. */
export function useIdleTimeout(id: string | undefined, endsAt: number | undefined) {
  const [countdown, setCountdown] = useState<number | null>(null);
  const extend = useRef<() => void>(() => {});

  useEffect(() => {
    setCountdown(null);
    if (!id || !endsAt) return;
    const absolute = endsAt;
    let active = true;
    let deadline = 0;
    let lastInput = 0;
    let lastSend = 0;
    let sentInput = 0;
    let verifying = false;
    let clockTimer: ReturnType<typeof setTimeout>;
    let inputTimer: ReturnType<typeof setTimeout> | undefined;
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('foody-admin-clock-' + id);

    function signOut() {
      if (!active || adminSessionClock()?.id !== id) return;
      active = false;
      channel?.postMessage('expired');
      // logout clears local storage synchronously and uses a keepalive request.
      void logout()?.catch(() => {});
      window.location.replace('/login');
    }
    function display() {
      clearTimeout(clockTimer);
      if (!active || !deadline) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) { void sync(true); return; }
      setCountdown(remaining <= minute ? Math.ceil(remaining / 1000) : null);
      clockTimer = setTimeout(display, remaining > minute ? remaining - minute : Math.min(remaining, 1000));
    }
    async function sync(atDeadline = false) {
      if (!active || verifying) return;
      verifying = true;
      try {
        const started = Date.now();
        const remaining = await adminSessionRemaining();
        if (!active) return;
        if (remaining === null || remaining <= 0 || Date.now() >= absolute) { signOut(); return; }
        deadline = Math.min(absolute, started + remaining);
      } catch {
        if (!deadline || atDeadline || Date.now() >= deadline) { signOut(); return; }
      } finally { verifying = false; }
      if (active && deadline <= Date.now()) { signOut(); return; }
      display();
    }
    async function sendActivity() {
      inputTimer = undefined;
      if (!active || !lastInput || lastInput <= sentInput) return;
      const started = Date.now();
      lastSend = started;
      const interaction = lastInput;
      sentInput = interaction;
      try {
        const remaining = await adminSessionRemaining(Math.min(30 * minute, Math.max(0, started - interaction)));
        if (!active) return;
        if (remaining === null) { signOut(); return; }
        deadline = Math.min(absolute, Math.max(deadline, started + remaining));
        channel?.postMessage(deadline);
        display();
      } catch { if (Date.now() >= deadline) void sync(true); }
    }
    function onInteraction() {
      if (!active || !deadline || document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now >= deadline) { void sync(true); return; }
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
      if (active && adminSessionClock()?.id !== id) { active = false; window.location.replace('/login'); }
    }
    if (channel) channel.onmessage = ({ data }) => {
      if (data === 'expired') { onStorage(); if (active) void sync(); }
      else if (typeof data === 'number' && data > deadline) { void sync(); }
    };
    extend.current = onInteraction;
    function handleInput() { if (!document.querySelector('[data-idle-modal]')) onInteraction(); }
    for (const event of interactions) window.addEventListener(event, handleInput, { passive: true });
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('storage', onStorage);
    void sync();
    return () => {
      active = false; clearTimeout(clockTimer); clearTimeout(inputTimer);
      for (const event of interactions) window.removeEventListener(event, handleInput);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('storage', onStorage);
      channel?.close();
    };
  }, [id, endsAt]);
  return { countdown, dismiss: () => extend.current() };
}
