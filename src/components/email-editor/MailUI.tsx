import { useEffect, useId, useRef, type ReactNode } from 'react';
import { label, type Language } from './catalog';
import ui from './email.module.css';

// Both portals use this small set of outline icons, independent of their UI libraries.
const paths = {
  plus: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M6 18 18 6',
  check: 'm5 12 4 4L19 6',
  next: 'm9 5 7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7',
  up: 'M12 20V4m-7 7 7-7 7 7',
  down: 'M12 4v16m-7-7 7 7 7-7',
  undo: 'M9 5 4 10l5 5M5 10h9a6 6 0 0 1 6 6v3',
  redo: 'm15 5 5 5-5 5m4-5h-9a6 6 0 0 0-6 6v3',
  mail: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 7l9 6 9-6',
  send: 'm3 10 18-7-7 18-3-8-8-3Zm8 3L21 3',
  models: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v5H3zM14 15h7v5h-7z',
  swap: 'M3 7h17l-4-4M21 17H4l4 4',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3q-8 9 0 18 8-9 0-18Z',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 15v2',
  shield: 'M12 3 4 6v5q0 7 8 11 8-4 8-11V6ZM9 12l2 2 4-4',
  edit: 'm4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1ZM14 6l4 4',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  trash: 'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7m4-7v7',
  desktop: 'M3 4h18v13H3zM8 21h8m-4-4v4',
  phone: 'M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2ZM11 18h2',
  text: 'M4 5h16M4 10h13M4 15h16M4 20h9',
  title: 'M4 8V4h16v4m-8-4v16m-4 0h8',
  image: 'M3 4h18v16H3ZM3 16l5-5 5 5 4-4 4 4M15 8a1 1 0 1 0 .1 0',
  logo: 'm12 3 9 9-9 9-9-9ZM12 9l3 3-3 3-3-3Z',
  button: 'M9 17H3V5h18v8M12 11l3 10 2-4 5-2Z',
  signature: 'M3 18C11 13 15 3 11 3S4 22 10 18l5-5-1 5 4-3 3 2',
  divider: 'M3 12h18M7 7h10M7 17h10',
  receipt: 'M5 21V3l4 2 3-2 3 2 4-2v18l-4-2-3 2-3-2ZM9 10h6m-6 4h4',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0',
  variable: 'M9 4H7Q5 4 5 6v4l-2 2 2 2v4q0 2 2 2h2M15 4h2q2 0 2 2v4l2 2-2 2v4q0 2-2 2h-2',
  grip: 'M9 5v.5m0 6v.5m0 6v.5M15 5v.5m0 6v.5m0 6v.5',
  server: 'M3 4h18v6H3zM3 14h18v6H3zM7 7h1m-1 10h1',
};
export type IconName = keyof typeof paths;
export function Icon({ name, size = 17 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className={['next', 'back', 'undo', 'redo'].includes(name) ? ui.direction : undefined}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'grip' ? 3 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function Dialog({
  title,
  locale,
  onClose,
  children,
  busy = false,
}: {
  title: string;
  locale: Language;
  onClose: () => void;
  children: ReactNode;
  busy?: boolean;
}) {
  const heading = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={ui.dialog}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className={ui.line}>
        <h2 id={heading}>{title}</h2>
        <button
          className={ui.quiet}
          type="button"
          aria-label={label(locale, 'close')}
          disabled={busy}
          onClick={onClose}
        >
          <Icon name="close" size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
