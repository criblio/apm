import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { readFileSync, statSync } from 'node:fs';

// Incremental size experiment, not a production archive. Don't double-count
// React, Capra, the health function or the host APIs already packaged by APM.
const raw = statSync('../../../build/apm-0.19.9.tgz', { throwIfNoEntry: false })?.size;
if (raw) console.log('APM 0.19.9 tgz', raw, 'bytes');
for (const entry of ['camera.js', 'review.jsx']) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    bundle: true,
    minify: true,
    legalComments: 'none',
    external: ['@capra/*', 'react', 'react-dom/*', '../../../src/*', '*.css'],
  });
  const js = outputFiles[0].contents;
  const gz = gzipSync(js).length;
  console.log(entry, js.length, 'bytes minified,', gz, 'gzip');
  if (entry === 'review.jsx') {
    const css = gzipSync(readFileSync('study.css')).length;
    console.log('CSS gzip', css, 'bytes. Study estimate including UI and fixture', gz + css, 'bytes gzip');
  }
}
