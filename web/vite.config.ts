import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
/** The page wears the logo of the app, from the same file. On Windows its window has no other icon than this one.
 *  The empty margin that a Mac wants around it is cut off, since every pixel counts at this size. */
const icon: Plugin = { name: 'icon', transformIndexHtml: () => {
  const svg = readFileSync(join(import.meta.dirname, '../assets/icon.svg'), 'utf8').trim().replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"');
  return [{ tag: 'link', attrs: { rel: 'icon', type: 'image/svg+xml', sizes: 'any', href: `data:image/svg+xml,${encodeURIComponent(svg)}` }, injectTo: 'head' }];
} };
export default defineConfig({ root: import.meta.dirname, plugins: [react(), icon], build: { outDir: 'dist', emptyOutDir: true } });
