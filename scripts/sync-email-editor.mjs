// The portals build in separate repositories. Keep a deterministic vendored copy in Backoffice.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
const here = fileURLToPath(new URL('../src/components/email-editor/', import.meta.url));
const target = resolve(process.argv[2] || '../foodybackoffice', 'src/components/email-editor');
if (!process.argv.includes('--check')) mkdirSync(target, { recursive: true });
for (const file of ['Editor.tsx', 'Library.tsx', 'MailUI.tsx', 'catalog.ts', 'email.module.css']) {
  const body = readFileSync(join(here, file));
  if (process.argv.includes('--check')) {
    if (!readFileSync(join(target, file)).equals(body)) throw new Error('Editor mismatch in ' + file);
  } else writeFileSync(join(target, file), body);
}
