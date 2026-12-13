import { defineConfig } from 'vite';
import postcss from '../../../.postcssrc.ts';

// This study runs as a standalone subproject with the repository's React
// and Capra dependencies. It is outside the app entry graph and archive.
export default defineConfig({
  base: './',
  css: { postcss },
  build: {
    assetsInlineLimit: 1000000,
    modulePreload: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
  server: { host: '127.0.0.1' },
});
