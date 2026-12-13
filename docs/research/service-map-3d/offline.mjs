// Distribution for a private design review. Never load assets from a CDN.
// This self-contained file duplicates the app shell and never goes in APM.
import { readFileSync, writeFileSync } from 'node:fs';
const src = readFileSync('dist/index.html', 'utf8');
const inline = src
  .replace(
    '<head>',
    `<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; connect-src 'none'">`,
  )
  .replace(
    /<script type="module" crossorigin src="([^"]+)"><\/script>/,
    (_, name) =>
      '<script type="module">' +
      readFileSync('dist/' + name, 'utf8').replace(/<\/script/gi, '<\\/script') +
      '</script>',
  )
  .replace(
    /<link rel="stylesheet" crossorigin href="([^"]+)">/,
    (_, name) => '<style>' + readFileSync('dist/' + name, 'utf8') + '</style>',
  );
if (!inline.includes('<script type="module">') || !inline.includes('<style>'))
  throw new Error('Unexpected Vite HTML');
writeFileSync('dist/review.html', inline);
console.log('Open dist/review.html in a WebGL 2 browser.');
