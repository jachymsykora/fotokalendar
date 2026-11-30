import { defineConfig } from 'vite';

// Option D: the web app lives in app/, shares src/ (calendar data + renderer) with option B.
export default defineConfig({
  root: 'app',
  base: './', // works under any GitHub Pages path
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022' },
  server: { port: 5173 },
  preview: { port: 4173 },
});
