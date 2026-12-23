import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('3.x Configs de segurança e Play Store estão aplicadas corretamente', () => {
  const cap = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'));
  assert.equal(cap.android.allowMixedContent, false, 'allowMixedContent deve ser false');

  const manifestScript = fs.readFileSync(path.join(ROOT, 'scripts/patch-android-manifest.mjs'), 'utf8');
  assert.equal(manifestScript.includes('USE_EXACT_ALARM'), false, 'USE_EXACT_ALARM deve ser removido para Play Store');
  assert.equal(manifestScript.includes('SCHEDULE_EXACT_ALARM'), true, 'SCHEDULE_EXACT_ALARM deve permanecer');

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /http-equiv="Content-Security-Policy"/, 'CSP meta deve estar presente');
  const sriCount = (html.match(/integrity="sha384-[A-Za-z0-9+/=]+"/g) || []).length;
  assert.equal(sriCount, 6, 'Todas as 6 bibliotecas CDN devem ter hash SRI sha384');
  assert.match(html, /id="deleteAccountBtn"/, 'Botão de exclusão de conta deve existir no Perfil');
  assert.match(html, /href="privacy\.html"/, 'Link para Política de Privacidade deve existir');

  assert.equal(fs.existsSync(path.join(ROOT, 'privacy.html')), true, 'privacy.html deve existir');
  const prep = fs.readFileSync(path.join(ROOT, 'scripts/prepare-web.mjs'), 'utf8');
  assert.match(prep, /'privacy\.html'/, 'privacy.html deve entrar no bundle www/');

  const netlify = fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
  assert.match(netlify, /publish = "www"/, 'netlify.toml deve publicar www/');
  assert.match(netlify, /X-Content-Type-Options = "nosniff"/);
  assert.match(netlify, /X-Frame-Options = "DENY"/);

  // Migrations e Edge Functions versionadas no repositório
  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/migrations/20261223_harden_security_rpcs_ratelimit_and_account_delete.sql')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/functions/gemini-assistant/index.ts')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/functions/usda-search/index.ts')), true);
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

  // Sem login e sem chave pessoal -> rejeita sem chamar servidor
  await assert.rejects(() => ctx.NutriAPI.searchUSDA('chicken'), /Faça login/);
  assert.equal(calls.length, 0);

  // Com login -> envia Authorization: Bearer <jwt>
  sandbox.NutriCloud.getAccessToken = async () => 'fake-jwt-token-123';
  const res = await ctx.NutriAPI.searchUSDA('chicken');
  assert.deepEqual(res.items, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer fake-jwt-token-123');
  assert.ok(calls[0].opts.headers.apikey);
});
