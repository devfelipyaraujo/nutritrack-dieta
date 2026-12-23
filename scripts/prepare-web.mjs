import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const WEB_FILES = [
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
  'app.js',
  'media/canetinha-guia.mp4'
];

export function extractLocalHtmlAssetRefs(htmlContent) {
  const refs = new Set();
  const attrRegex = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = attrRegex.exec(htmlContent)) !== null) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith('#') || /^(?:https?:|data:|blob:|mailto:|tel:|javascript:)/i.test(raw)) {
      continue;
    }
    const clean = raw.split(/[?#]/)[0].replace(/^\.\//, '');
    if (clean) refs.add(clean);
  }
  return [...refs];
}

export function prepareWeb(rootDir = process.cwd(), webFiles = WEB_FILES) {
  const wwwDir = path.join(rootDir, 'www');
  fs.rmSync(wwwDir, { recursive: true, force: true });
  fs.mkdirSync(wwwDir, { recursive: true });

  const missingListed = [];
  for (const relFile of webFiles) {
    const src = path.join(rootDir, relFile);
    if (!fs.existsSync(src)) {
      missingListed.push(relFile);
      continue;
    }
    const dest = path.join(wwwDir, relFile);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }

  if (missingListed.length > 0) {
    throw new Error(`Build abortado: arquivo(s) obrigatórios ausentes na raiz: ${missingListed.join(', ')}`);
  }

  const iconsSrc = path.join(rootDir, 'icons');
  if (!fs.existsSync(iconsSrc)) {
    throw new Error('Build abortado: diretório obrigatório "icons/" ausente na raiz.');
  }
  fs.cpSync(iconsSrc, path.join(wwwDir, 'icons'), { recursive: true });

  // Verifica rigorosamente que todo asset local referenciado em index.html foi copiado para www/
  const indexHtmlPath = path.join(wwwDir, 'index.html');
  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  const localRefs = extractLocalHtmlAssetRefs(html);
  const missingReferenced = localRefs.filter((ref) => !fs.existsSync(path.join(wwwDir, ref)));
  if (missingReferenced.length > 0) {
    throw new Error(
      `Build abortado: asset(s) local(is) referenciado(s) no index.html não foram copiados para www/: ${missingReferenced.join(', ')}`
    );
  }

  return {
    wwwDir,
    copiedCount: webFiles.length + 1,
    verifiedRefs: localRefs.length
  };
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isCli) {
  try {
    const res = prepareWeb(process.cwd());
    console.log(`www/ preparado com ${res.copiedCount} entradas (${res.verifiedRefs} referências locais verificadas no index.html).`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
