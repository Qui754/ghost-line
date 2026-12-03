// Copies static assets from public/ into dist/public (skips placeholder dotfiles).
import { cpSync, mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'public');
const target = join(root, 'dist', 'public');

mkdirSync(target, { recursive: true });
cpSync(source, target, {
  recursive: true,
  filter: (path) => !basename(path).startsWith('.'),
});
