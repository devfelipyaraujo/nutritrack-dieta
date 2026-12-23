import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const WWW = path.join(ROOT, 'www');

const WEB_FILES = [
  'index.html',
  'privacy.html',
  'style.css',
  'manifest.json',
  'sw.js',
  'taco-db.js',
  'exercises-db.js',
  'data.js',
  'api.js',
  'parser.js',
  'assessment.js',
  'exercises.js',
  'gps-tracker.js',
  'run-stickers.js',
  'calisthenics.js',
  'cloud.js',
  'assistant.js',
  'social.js',
  'app.js'
];

fs.rmSync(WWW, { recursive: true, force: true });
fs.mkdirSync(WWW, { recursive: true });

for (const file of WEB_FILES) {
  const src = path.join(ROOT, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(WWW, file));
  }
}

const iconsSrc = path.join(ROOT, 'icons');
if (fs.existsSync(iconsSrc)) {
  fs.cpSync(iconsSrc, path.join(WWW, 'icons'), { recursive: true });
}

console.log('www/ preparado com', fs.readdirSync(WWW).length, 'itens.');
