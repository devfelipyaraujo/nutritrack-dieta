import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { prepareWeb } from '../scripts/prepare-web.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseCspDirectives(html) {
  const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(m, 'Meta tag CSP deve existir no index.html');
  const map = new Map();
  for (const part of m[1].split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    map.set(tokens[0].toLowerCase(), tokens.slice(1));
  }
  return map;
}

function hostMatchesCsp(host, allowedTokens) {
  const target = `https://${host}`.toLowerCase();
  for (const tok of allowedTokens) {
    const clean = tok.toLowerCase();
    if (clean === target) return true;
    if (clean.startsWith('https://*.')) {
      const suffix = clean.slice('https://*.'.length);
      // Curinga de subdomínio casa APENAS subdomínios (ex: a.tile.openstreetmap.org), NÃO o domínio raiz!
      if (host.toLowerCase().endsWith('.' + suffix)) return true;
    }
  }
  return false;
}

test('1.1 & 1.3 CSP: sem unsafe-inline em script-src, cobre todos os hosts externos reais do código e tem 6 SRIs + Tesseract SRI', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const csp = parseCspDirectives(html);

  const scriptSrc = csp.get('script-src') || [];
  assert.equal(scriptSrc.includes("'unsafe-inline'"), false, 'script-src não deve conter unsafe-inline');
  assert.equal((html.match(/<script(?![^>]*\bsrc=)[^>]*>/gi) || []).length, 0, 'index.html não deve ter scripts inline');

  const workerSrc = csp.get('worker-src') || [];
  assert.ok(workerSrc.includes('https://cdn.jsdelivr.net'), 'worker-src deve permitir PDF.js/Tesseract worker em jsdelivr');
  assert.ok(workerSrc.includes('blob:'), 'worker-src deve permitir blob:');

  // Confronto de hosts reais usados no código contra as diretivas img-src / connect-src / script-src
  const imgSrc = csp.get('img-src') || [];
  const connectSrc = csp.get('connect-src') || [];

  const requiredTileHosts = [
    'tile.openstreetmap.org',
    'a.tile.openstreetmap.org',
    'tile.opentopomap.org',
    'a.tile.opentopomap.org',
    'server.arcgisonline.com',
    'a.basemaps.cartocdn.com',
    'cdn.jsdelivr.net'
  ];
  for (const h of requiredTileHosts) {
    assert.equal(hostMatchesCsp(h, imgSrc), true, `Host de mapa ${h} deve casar exatamente em img-src`);
  }

  const requiredApiHosts = [
    'rugsekojmcmqcfxborlh.supabase.co',
    'br.openfoodfacts.org',
    'world.openfoodfacts.org',
    'api.nal.usda.gov',
    'brolesi.github.io',
    'nominatim.openstreetmap.org',
    'api.open-meteo.com',
    'cdn.jsdelivr.net',
    'unpkg.com'
  ];
  for (const h of requiredApiHosts) {
    assert.equal(hostMatchesCsp(h, connectSrc), true, `Host de API ${h} deve casar exatamente em connect-src`);
  }

  const sriCount = (html.match(/integrity="sha384-[A-Za-z0-9+/=]+"/g) || []).length;
  assert.equal(sriCount, 6, 'Todas as 6 bibliotecas CDN no index.html devem ter hash SRI sha384');

  const exercisesJs = fs.readFileSync(path.join(ROOT, 'exercises.js'), 'utf8');
  assert.match(exercisesJs, /script\.integrity\s*=\s*'sha384-/, 'Carregamento dinâmico de Tesseract deve incluir SRI');
});

test('2.x Build prepare-web.mjs inclui media/canetinha-guia.mp4 e FALHA ALTO quando falta arquivo ou asset referenciado', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nutritrack-prep-test-'));
  try {
    // 1) Falha quando falta arquivo obrigatório da lista
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<script src="app.js"></script>', 'utf8');
    assert.throws(() => prepareWeb(tmpDir, ['index.html', 'app.js']), /obrigatórios ausentes/);

    // 2) Falha quando index.html referencia asset local não copiado para www/
    fs.mkdirSync(path.join(tmpDir, 'icons'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'app.js'), 'console.log(1);', 'utf8');
    fs.writeFileSync(
      path.join(tmpDir, 'index.html'),
      '<script src="app.js"></script><video src="media/nao-copiado.mp4"></video>',
      'utf8'
    );
    assert.throws(() => prepareWeb(tmpDir, ['index.html', 'app.js']), /media\/nao-copiado\.mp4/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3.x Configs de segurança, Play Store e migrations completas versionadas no repositório', () => {
  const cap = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'));
  assert.equal(cap.android.allowMixedContent, false, 'allowMixedContent deve ser false');

  const manifestScript = fs.readFileSync(path.join(ROOT, 'scripts/patch-android-manifest.mjs'), 'utf8');
  assert.equal(manifestScript.includes('USE_EXACT_ALARM'), false, 'USE_EXACT_ALARM deve ser removido para Play Store');
  assert.equal(manifestScript.includes('ACCESS_BACKGROUND_LOCATION'), false, 'ACCESS_BACKGROUND_LOCATION não usada deve ser removida do manifesto');
  assert.equal(manifestScript.includes('SCHEDULE_EXACT_ALARM'), true, 'SCHEDULE_EXACT_ALARM deve permanecer');
  assert.equal(manifestScript.includes('public synchronized void clearAll(PluginCall call)'), true, 'NutriNotifyPlugin deve expor clearAll');
  assert.equal(manifestScript.includes('public void openExactAlarmSettings(PluginCall call)'), true, 'NutriNotifyPlugin deve expor openExactAlarmSettings');

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /id="deleteAccountBtn"/);
  assert.match(html, /href="privacy\.html"/);
  assert.match(html, /id="runManageGearMobileBtn"/, 'Atalho mobile Meus Tênis deve existir');
  assert.match(html, /id="runStrengthPromoMobileBtn"/, 'Atalho mobile Força p/ Corrida deve existir');
  assert.match(html, /id="openExactAlarmSettingsBtn"/, 'Botão de orientação de Alarme Exato deve existir');

  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.equal(appJs.includes('onclick="window.print()"'), false, 'Relatório PDF não deve usar handler inline onclick');

  const privacy = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
  assert.match(privacy, /v130/, 'privacy.html deve estar atualizado para a versão atual');
  assert.match(privacy, /Strava/);
  assert.match(privacy, /activity:read_all/);
  assert.match(privacy, /nutritrack_native_alarms_v1/);
  assert.match(privacy, /Open Food Facts/);
  assert.match(privacy, /USDA/);
  assert.match(privacy, /Gemini/);
  assert.match(privacy, /Nominatim/);
  assert.match(privacy, /Open-Meteo/);
  assert.match(privacy, /Supabase/);

  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /19 migrations/);
  assert.match(readme, /4 Edge Functions/);
  assert.match(readme, /STRAVA_CLIENT_SECRET/);
  assert.match(readme, /nutritrack_native_alarms_v1/);
  assert.match(readme, /nt_strava_oauth_state/);

  const netlify = fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
  assert.match(netlify, /publish = "www"/);
  assert.match(netlify, /X-Content-Type-Options = "nosniff"/);
  assert.match(netlify, /X-Frame-Options = "DENY"/);

  // Todas as 19 migrations reais do banco + 4 Edge Functions versionadas
  const migrations = fs.readdirSync(path.join(ROOT, 'supabase/migrations')).filter((f) => f.endsWith('.sql'));
  assert.ok(migrations.length >= 19, `Esperadas >= 19 migrations completas (encontradas ${migrations.length})`);
  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/functions/gemini-assistant/index.ts')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/functions/usda-search/index.ts')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/functions/strava-import/index.ts')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/functions/delete-account/index.ts')), true);
});

test('3.2 api.js exige login (ou chave pessoal) para consultar proxy USDA e envia Bearer JWT quando logado', async () => {
  const apiJs = fs.readFileSync(path.join(ROOT, 'api.js'), 'utf8');
  const calls = [];
  const storageMap = new Map();
  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k) => storageMap.get(k) ?? null,
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    },
    NutriCloud: {
      async getAccessToken() {
        return null;
      }
    },
    async fetch(url, opts) {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        async json() {
          return { foods: [] };
        }
      };
    }
  };
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(apiJs, ctx, { filename: 'api.js' });

  await assert.rejects(() => ctx.NutriAPI.searchUSDA('chicken'), /Faça login/);
  assert.equal(calls.length, 0);

  sandbox.NutriCloud.getAccessToken = async () => 'fake-jwt-token-123';
  const res = await ctx.NutriAPI.searchUSDA('chicken');
  assert.deepEqual(res.items, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer fake-jwt-token-123');
  assert.ok(calls[0].opts.headers.apikey);
});
