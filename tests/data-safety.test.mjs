import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_JS = fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8');
const CLOUD_JS = fs.readFileSync(path.join(ROOT, 'cloud.js'), 'utf8');
const DB_KEY = 'nutritrack_pro_db_v2';

function createMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    _map: map,
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    }
  };
}

function loadAppModules(initialStorage = {}, options = {}) {
  const localStorage = options.localStorage || createMockStorage(initialStorage);
  const dispatchedEvents = [];

  class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    Promise,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    setTimeout,
    clearTimeout,
    URLSearchParams,
    crypto: globalThis.crypto,
    localStorage,
    CustomEvent,
    navigator: { onLine: true },
    location: { hash: '', pathname: '/', search: '' },
    history: { replaceState() {} },
    document: { addEventListener() {}, visibilityState: 'visible' },
    addEventListener() {},
    dispatchEvent(ev) {
      dispatchedEvents.push(ev);
      return true;
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(DATA_JS, ctx, { filename: 'data.js' });
  vm.runInContext(CLOUD_JS, ctx, { filename: 'cloud.js' });

  return {
    window: ctx,
    Store: ctx.NutriData.Store,
    STORAGE_KEY: ctx.NutriData.STORAGE_KEY,
    Cloud: ctx.NutriCloud,
    localStorage,
    dispatchedEvents
  };
}

test('2.1 Quarentena: JSON corrompido é preservado sem sobrescrever STORAGE_KEY no load', () => {
  const corruptRaw = '{"profile":{"name":"Felipe"},"meals":[{"id":"m1"'; // truncado/quebrado
  const { Store, STORAGE_KEY, localStorage } = loadAppModules({
    [DB_KEY]: corruptRaw
  });

  const state = Store.init();

  assert.ok(Store.lastCorruptionEvent, 'lastCorruptionEvent deve ser preenchido');
  assert.match(Store.lastCorruptionEvent.key, /^nutritrack_quarantine_/);
  assert.equal(Store.lastCorruptionEvent.rawLength, corruptRaw.length);

  // O bruto corrompido foi salvo intacto na chave de quarentena
  const quarantinedRaw = Store.getQuarantineRaw(Store.lastCorruptionEvent.key);
  assert.equal(quarantinedRaw, corruptRaw);

  // Listagem de quarentenas contém o registro
  const list = Store.getQuarantines();
  assert.equal(list.length, 1);
  assert.equal(list[0].key, Store.lastCorruptionEvent.key);

  // STORAGE_KEY NÃO foi sobrescrito automaticamente pelo load()
  assert.equal(localStorage.getItem(STORAGE_KEY), corruptRaw);

  // Estado retornado em memória é utilizável
  assert.equal(typeof state.profile, 'object');
  assert.ok(Array.isArray(state.meals));

  // Mesmo salvando novos dados depois, a cópia em quarentena permanece intacta
  Store.save();
  assert.equal(Store.getQuarantineRaw(Store.lastCorruptionEvent.key), corruptRaw);
});

test('2.1 Quarentena: estrutura raiz inválida (array) também aciona quarentena e bloqueia pushToCloud', async () => {
  const corruptRaw = '[1, 2, 3]';
  const { Store, STORAGE_KEY, Cloud } = loadAppModules({
    [DB_KEY]: corruptRaw
  });

  Store.init();
  assert.ok(Store.lastCorruptionEvent, 'raiz array deve acionar quarentena');
  assert.equal(Store.getQuarantineRaw(Store.lastCorruptionEvent.key), corruptRaw);

  // Simula usuário logado na nuvem e garante que pushToCloud recusa subir estado vazio em quarentena
  Cloud._store = Store;
  Cloud.user = { id: 'u-test', email: 'test@example.com' };
  let upsertCalled = false;
  Cloud.client = {
    from() {
      upsertCalled = true;
      return {};
    }
  };
  const pushed = await Cloud.pushToCloud();
  assert.equal(pushed, false);
  assert.equal(upsertCalled, false, 'pushToCloud nunca deve enviar dados enquanto houver quarentena ativa');
});

test('2.2 Importação segura: rejeita JSON quebrado, estrutura desconhecida e coleções com tipo inválido sem alterar estado', () => {
  const { Store } = loadAppModules();
  Store.init();
  Store.state.profile.name = 'Felipe Original';
  Store.save();

  assert.throws(() => Store.importJSON('{json quebrado'), /JSON inválido ou corrompido/);
  assert.throws(() => Store.importJSON('{"hello":"world"}'), /não reconhecida/);
  assert.throws(() => Store.importJSON(JSON.stringify({ profile: {}, meals: 'nao-e-lista' })), /coleção "meals"/);
  assert.throws(() => Store.importJSON(JSON.stringify({ profile: ['invalido'], meals: [] })), /seção "profile"/);

  // Estado original continua intacto
  assert.equal(Store.state.profile.name, 'Felipe Original');
  assert.equal(Store.hasPreImportBackup(), false);
});

test('2.2 Importação segura + pré-backup + desfazer em 1 clique restauram estado e calistenia', () => {
  const calBefore = { level: 3, history: [{ id: 'cal_1', date: '2026-12-20', workout: 'Push' }] };
  const calImported = { level: 5, history: [{ id: 'cal_9', date: '2026-12-23', workout: 'Pull' }] };

  const { Store, localStorage } = loadAppModules({
    nutritrack_calisthenics_v1: JSON.stringify(calBefore)
  });
  Store.init();
  Store.state.profile.name = 'Estado Antes';
  Store.state.meals = [{ id: 'meal_antes', date: '2026-12-23', items: [] }];
  Store.save();

  const backupPayload = JSON.stringify({
    schemaVersion: 2,
    profile: { name: 'Estado Importado' },
    meals: [
      { id: 'meal_imp_1', date: '2026-12-23', items: [] },
      { id: 'meal_imp_2', date: '2026-12-23', items: [] }
    ],
    satelliteData: {
      calisthenics: calImported,
      gpsSettings: { voiceSplits: false }
    }
  });

  const inspection = Store.inspectBackupJSON(backupPayload);
  assert.equal(inspection.counts.meals, 2);
  assert.equal(inspection.counts.calisthenicsSessions, 1);

  Store.importJSON(backupPayload);
  assert.equal(Store.state.profile.name, 'Estado Importado');
  assert.equal(Store.state.meals.length, 2);
  assert.equal(JSON.parse(localStorage.getItem('nutritrack_calisthenics_v1')).level, 5);
  assert.equal(JSON.parse(localStorage.getItem('nutritrack_gps_settings_v1')).voiceSplits, false);
  assert.equal(Store.hasPreImportBackup(), true);
  assert.equal(Store.getPreImportBackupInfo().mealsCount, 1);

  // Desfaz importação em 1 clique
  Store.undoLastImport();
  assert.equal(Store.state.profile.name, 'Estado Antes');
  assert.equal(Store.state.meals.length, 1);
  assert.equal(Store.state.meals[0].id, 'meal_antes');
  assert.equal(JSON.parse(localStorage.getItem('nutritrack_calisthenics_v1')).level, 3);
  assert.equal(Store.hasPreImportBackup(), false);
});

test('2.2 Migração preserva campos de topo desconhecidos (coleções futuras)', () => {
  const { Store } = loadAppModules();
  Store.init();

  const migrated = Store.migrateIfNeeded({
    profile: { name: 'Felipe' },
    futureHabits: [{ id: 'hab_1', title: 'Alongar' }],
    customVersionTag: 'v99-beta'
  });

  assert.deepEqual(migrated.futureHabits, [{ id: 'hab_1', title: 'Alongar' }]);
  assert.equal(migrated.customVersionTag, 'v99-beta');
});

test('2.3 Cofre local de segredos: usdaApiKey nunca entra no exportJSON nem no payload da nuvem', () => {
  const { Store, Cloud, localStorage } = loadAppModules({
    [DB_KEY]: JSON.stringify({
      schemaVersion: 2,
      profile: { name: 'Felipe' },
      settings: { theme: 'dark', usdaApiKey: 'LEGACY_SECRET_123' }
    })
  });

  Store.init();

  // Chave legada foi migrada automaticamente para o cofre local e removida do state
  assert.equal(Store.getUsdaApiKey(), 'LEGACY_SECRET_123');
  assert.equal('usdaApiKey' in Store.state.settings, false);

  // Atualiza chave via cofre
  Store.setUsdaApiKey('NEW_SECRET_456');
  assert.equal(Store.getUsdaApiKey(), 'NEW_SECRET_456');
  assert.ok(localStorage.getItem('nutritrack_local_secrets_v1').includes('NEW_SECRET_456'));

  // exportJSON não vaza segredo
  const exported = Store.exportJSON();
  assert.equal(exported.includes('NEW_SECRET_456'), false);
  assert.equal(exported.includes('LEGACY_SECRET_123'), false);

  // Cloud._buildCloudRowFromState também não vaza segredo mesmo se forçado no state
  Store.state.settings.usdaApiKey = 'FORCED_LEAK';
  Cloud.user = { id: 'u1', email: 'felipe@example.com' };
  const row = Cloud._buildCloudRowFromState(Store.state);
  assert.equal('usdaApiKey' in row.settings, false);
  assert.equal(JSON.stringify(row).includes('FORCED_LEAK'), false);
});

test('2.4 Satélites (Calistenia & GPS): exportJSON inclui e Cloud sincroniza ida e volta', () => {
  const calData = {
    level: 4,
    history: [
      { id: 'c1', date: '2026-12-22', name: 'Full Body' },
      { id: 'c2', date: '2026-12-23', name: 'Core' }
    ]
  };
  const gpsSettings = { autoPause: true, voiceSplits: true };

  const { Store, Cloud, localStorage } = loadAppModules({
    nutritrack_calisthenics_v1: JSON.stringify(calData),
    nutritrack_gps_settings_v1: JSON.stringify(gpsSettings)
  });
  Store.init();

  // Export JSON inclui satelliteData
  const exported = JSON.parse(Store.exportJSON());
  assert.deepEqual(exported.satelliteData.calisthenics, calData);
  assert.deepEqual(exported.satelliteData.gpsSettings, gpsSettings);

  // Cloud upload empacota _calisthenicsSnapshot
  Cloud._store = Store;
  Cloud.user = { id: 'u1', email: 'felipe@example.com' };
  const row = Cloud._buildCloudRowFromState(Store.state);
  assert.deepEqual(row.settings._calisthenicsSnapshot, calData);

  // Simula dispositivo novo sem calistenia local recebendo dados da nuvem
  localStorage.removeItem('nutritrack_calisthenics_v1');
  assert.equal(localStorage.getItem('nutritrack_calisthenics_v1'), null);
  Cloud._applyStateSilently({ ...Store.state, settings: row.settings }, Date.now());
  assert.deepEqual(JSON.parse(localStorage.getItem('nutritrack_calisthenics_v1')), calData);
});

test('2.5 QuotaExceededError: limpa apenas caches descartáveis e consegue salvar; se continuar cheio dispara evento', () => {
  // Parte A: falha na 1ª gravação, purga cache descartável e grava na 2ª tentativa
  const backing = new Map([
    ['nutritrack_api_cache_usda', 'x'.repeat(1000)],
    ['off_cache_items', 'y'.repeat(1000)],
    ['nutritrack_quarantine_2026', '{"kept":true}']
  ]);
  const quotaStorageA = {
    get length() { return backing.size; },
    key(i) { return Array.from(backing.keys())[i] ?? null; },
    getItem(k) { return backing.has(k) ? backing.get(k) : null; },
    removeItem(k) { backing.delete(k); },
    setItem(k, v) {
      if (k === 'nutritrack_pro_db_v2' && (backing.has('nutritrack_api_cache_usda') || backing.has('off_cache_items'))) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      backing.set(String(k), String(v));
    }
  };

  const envA = loadAppModules({}, { localStorage: quotaStorageA });
  envA.Store.init();
  envA.Store.state.profile.name = 'Salvo Após Purga';
  envA.Store.save();

  assert.equal(backing.has('nutritrack_api_cache_usda'), false, 'cache descartável deve ser removido');
  assert.equal(backing.has('off_cache_items'), false, 'cache OFF descartável deve ser removido');
  assert.equal(backing.get('nutritrack_quarantine_2026'), '{"kept":true}', 'quarentena nunca deve ser apagada');
  assert.ok(backing.get('nutritrack_pro_db_v2').includes('Salvo Após Purga'));
  assert.equal(envA.dispatchedEvents.length, 0);

  // Parte B: mesmo sem cache, localStorage segue cheio -> dispara nutritrack:storage-quota-error
  const backingB = new Map();
  const quotaStorageB = {
    get length() { return backingB.size; },
    key(i) { return Array.from(backingB.keys())[i] ?? null; },
    getItem(k) { return backingB.has(k) ? backingB.get(k) : null; },
    removeItem(k) { backingB.delete(k); },
    setItem(k, v) {
      if (k === 'nutritrack_pro_db_v2') {
        const err = new Error('The quota has been exceeded.');
        err.name = 'QuotaExceededError';
        throw err;
      }
      backingB.set(String(k), String(v));
    }
  };

  const envB = loadAppModules({}, { localStorage: quotaStorageB });
  envB.Store.state = envB.Store.migrateIfNeeded({ profile: { name: 'Cheio' } });
  assert.throws(() => envB.Store.save(), /quota/i);
  assert.equal(envB.dispatchedEvents.length, 1);
  assert.equal(envB.dispatchedEvents[0].type, 'nutritrack:storage-quota-error');
  assert.match(envB.dispatchedEvents[0].detail.message, /Armazenamento local cheio/);
});
