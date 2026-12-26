import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const pkgPath = path.join(ROOT, 'package.json');
const swPath = path.join(ROOT, 'sw.js');
const htmlPath = path.join(ROOT, 'index.html');
const manifestPath = path.join(ROOT, 'manifest.json');

const arg = process.argv[2];
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const currentPatch = Number(String(pkg.version || '1.0.0').split('.').pop());

let targetNum;
if (!arg || arg === '--check') {
  targetNum = currentPatch;
} else if (arg === '--next') {
  targetNum = currentPatch + 1;
} else {
  const cleaned = String(arg).replace(/^v/i, '').trim();
  targetNum = Number(cleaned);
}

if (!Number.isInteger(targetNum) || targetNum < 1) {
  console.error('Uso: node scripts/bump-version.mjs [<numero> | --next | --check]');
  process.exit(1);
}

const targetSemver = `1.0.${targetNum}`;

if (arg === '--check') {
  const sw = fs.readFileSync(swPath, 'utf8');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const errors = [];

  if (pkg.version !== targetSemver) errors.push(`package.json version=${pkg.version} != ${targetSemver}`);
  if (!sw.includes(`const CACHE_NAME = 'nutritrack-pro-v${targetNum}';`)) {
    errors.push(`sw.js CACHE_NAME não corresponde a nutritrack-pro-v${targetNum}`);
  }
  if (!html.includes(`id="appVersionBadge" title="Versão atual do aplicativo">v${targetNum}</span>`)) {
    errors.push(`index.html #appVersionBadge não corresponde a v${targetNum}`);
  }
  const mismatchedQueries = [...html.matchAll(/\?v=(\d+)/g)]
    .map((m) => Number(m[1]))
    .filter((n) => n !== targetNum);
  if (mismatchedQueries.length > 0) {
    errors.push(`index.html possui ?v= desalinhados: ${[...new Set(mismatchedQueries)].join(', ')} (esperado ${targetNum})`);
  }
  if (fs.existsSync(manifestPath)) {
    const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
    const mismatchedManifest = [...manifestRaw.matchAll(/\?v=(\d+)/g)]
      .map((m) => Number(m[1]))
      .filter((n) => n !== targetNum);
    if (mismatchedManifest.length > 0) {
      errors.push(`manifest.json possui ?v= desalinhados: ${[...new Set(mismatchedManifest)].join(', ')} (esperado ${targetNum})`);
    }
  }

  if (errors.length > 0) {
    console.error('Falha de alinhamento de versão:\n- ' + errors.join('\n- '));
    process.exit(1);
  }
  console.log(`Versão alinhada com sucesso: v${targetNum} (${targetSemver})`);
  process.exit(0);
}

// Atualiza package.json
pkg.version = targetSemver;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

// Atualiza sw.js
let sw = fs.readFileSync(swPath, 'utf8');
sw = sw.replace(/const CACHE_NAME = 'nutritrack-pro-v\d+';/, `const CACHE_NAME = 'nutritrack-pro-v${targetNum}';`);
fs.writeFileSync(swPath, sw, 'utf8');

// Atualiza index.html (badge + todos os ?v=N)
let html = fs.readFileSync(htmlPath, 'utf8');
html = html.replace(
  /(id="appVersionBadge"[^>]*>)v\d+(<\/span>)/,
  `$1v${targetNum}$2`
);
html = html.replace(/\?v=\d+/g, `?v=${targetNum}`);
fs.writeFileSync(htmlPath, html, 'utf8');

if (fs.existsSync(manifestPath)) {
  let manifestRaw = fs.readFileSync(manifestPath, 'utf8');
  manifestRaw = manifestRaw.replace(/\?v=\d+/g, `?v=${targetNum}`);
  fs.writeFileSync(manifestPath, manifestRaw, 'utf8');
}

console.log(`Versão atualizada para v${targetNum} (${targetSemver}) em package.json, sw.js, index.html e manifest.json.`);
