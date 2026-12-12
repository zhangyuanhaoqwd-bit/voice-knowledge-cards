'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = path.join(root, 'public');
const target = path.join(root, 'docs');
const files = [
  'index.html',
  'styles.css',
  'app.js',
  'local-card.js',
  'local-minutes.js',
  'card-formats.js',
  'record-store.js',
  'config.js',
  'setup.html',
  'setup.js',
  'favicon.svg',
  'apple-touch-icon.png',
  '404.html',
  'robots.txt',
];

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });

for (const file of files) {
  fs.copyFileSync(path.join(source, file), path.join(target, file));
}
fs.writeFileSync(path.join(target, '.nojekyll'), '', 'utf8');
console.log(`GitHub Pages build ready: ${target}`);
console.log(`Copied ${files.length} files + .nojekyll`);
