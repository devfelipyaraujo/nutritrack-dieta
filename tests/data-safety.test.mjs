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
    URL,
    URLSearchParams,
    crypto: globalThis.crypto,
    localStorage,
    CustomEvent,
    navigator: { onLine: true },
    location: { origin: 'https://devfelipyaraujo.github.io', hash: '', pathname: '/', search: '' },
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

test('3.1 Importação aborta sem tocar no estado se gravar o pré-backup falhar, e recusa itens internos inválidos', () => {
  const map = new Map();
  let failPreBackup = true;
  const storage = {
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    removeItem: (k) => map.delete(k),
    setItem(k, v) {
      if (k === 'nutritrack_pre_import_backup_v1' && failPreBackup) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(String(k), String(v));
    }
  };
  const { Store } = loadAppModules({}, { localStorage: storage });
  Store.init();
  Store.state.profile.name = 'Intacto';
  Store.save();

  const validBackup = JSON.stringify({ profile: { name: 'Novo' }, meals: [{ id: 'm1' }] });
  assert.throws(() => Store.importJSON(validBackup), /Importação cancelada/);
  assert.equal(Store.state.profile.name, 'Intacto', 'Estado atual não pode ser substituído sem pré-backup confirmado');

  failPreBackup = false;
  // Itens internos inválidos em coleção e satelliteData inválido devem ser rejeitados
  assert.throws(
    () => Store.importJSON(JSON.stringify({ profile: { name: 'Bad' }, meals: ['nao-e-objeto'] })),
    /Item #1 da coleção "meals"/
  );
  assert.throws(
    () => Store.importJSON(JSON.stringify({ profile: { name: 'Bad' }, satelliteData: { calisthenics: 'corrompido' } })),
    /dado satélite "calisthenics"/
  );
  assert.equal(Store.state.profile.name, 'Intacto');
});

test('3.2 Dispensar aviso de quarentena NÃO libera pushToCloud; apenas resolver a corrupção libera', async () => {
  const { Store, Cloud } = loadAppModules({
    [DB_KEY]: '{"broken": true'
  });
  Store.init();
  assert.equal(Store.hasUnresolvedCorruption(), true);

  Cloud._store = Store;
  Cloud.user = { id: 'u1', email: 'u1@example.com' };
  let cloudCalls = 0;
  Cloud.client = {
    from() {
      cloudCalls++;
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: null, error: null }; },
        async upsert() { return { error: null }; }
      };
    }
  };

  // Minimizar / dispensar aviso mantém bloqueio de envio
  Store.dismissCorruptionBanner();
  assert.equal(Store.corruptionBannerDismissed, true);
  assert.equal(Store.hasUnresolvedCorruption(), true);
  const pushedWhileDismissed = await Cloud.pushToCloud();
  assert.equal(pushedWhileDismissed, false);
  assert.equal(cloudCalls, 0);

  // Somente ao resolver explicitamente (ou restaurar/importar) o bloqueio cai
  Store.resolveCorruptionAndStartFresh();
  assert.equal(Store.hasUnresolvedCorruption(), false);
  const pushedAfterResolve = await Cloud.pushToCloud();
  assert.equal(pushedAfterResolve, true);
  assert.ok(cloudCalls >= 1);
});

test('3.3 Quarentena honesta quando gravação falha + JSON sintaticamente válido com coleção de tipo errado entra em quarentena', () => {
  // Parte A: JSON válido mas meals é string em vez de lista -> deve entrar em quarentena no load()
  const wrongTypesRaw = JSON.stringify({ profile: { name: 'Felipe' }, meals: 'corrompido' });
  const envA = loadAppModules({ [DB_KEY]: wrongTypesRaw });
  envA.Store.init();
  assert.equal(envA.Store.hasUnresolvedCorruption(), true);
  assert.equal(envA.Store.lastCorruptionEvent.saved, true);
  assert.equal(envA.Store.getQuarantineRaw(envA.Store.lastCorruptionEvent.key), wrongTypesRaw);

  // Parte B: quarentena falha ao gravar (storage cheio) -> saved === false, mas bruto segue recuperável em memória
  const fullBacking = new Map([[DB_KEY, '{json-quebrado-cheio']]);
  const fullStorage = {
    get length() { return fullBacking.size; },
    key: (i) => Array.from(fullBacking.keys())[i] ?? null,
    getItem: (k) => (fullBacking.has(k) ? fullBacking.get(k) : null),
    removeItem: (k) => fullBacking.delete(k),
    setItem() {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
  };
  const envB = loadAppModules({}, { localStorage: fullStorage });
  envB.Store.init();
  assert.equal(envB.Store.hasUnresolvedCorruption(), true);
  assert.equal(envB.Store.lastCorruptionEvent.saved, false, 'Não pode afirmar que salvou em disco quando setItem falhou');
  assert.equal(envB.Store.getQuarantineRaw(envB.Store.lastCorruptionEvent.key), '{json-quebrado-cheio');
});

test('3.4 & 3.5 Merge inteligente de Calistenia e limpeza unificada de todas as chaves no logout/exclusão', () => {
  const sessionMap = new Map([['nutritrack_ai_chat_v1', '[{"role":"user","text":"oi"}]']]);
  const storage = createMockStorage({
    nutritrack_calisthenics_v1: JSON.stringify({ level: 3, history: [{ id: 'c1', date: '2026-12-20' }], updatedAt: '2026-12-20T10:00:00Z' }),
    nutritrack_gps_settings_v1: JSON.stringify({ autoPause: true }),
    nutritrack_taco_override_v1: JSON.stringify({ version: '1.12.0' }),
    nutritrack_local_secrets_v1: JSON.stringify({ usdaApiKey: 'SECRET' }),
    nutritrack_active_workout_v1: '{"startedAt":123}',
    nutritrack_active_gps_run_v1: '{"running":true}',
    nutritrack_med_alert_state_v1: '{"today":true}',
    nutritrack_water_rem_last_ms_v1: '1700000000',
    nutritrack_dismissed_dash_alerts_v1: '{"cal":1}',
    nutritrack_api_cache_v1: '{"k":{}}',
    nutritrack_quarantine_2026: '{"corrupt":1}'
  });

  const env = loadAppModules({}, { localStorage: storage });
  env.window.sessionStorage = {
    getItem: (k) => sessionMap.get(k) ?? null,
    removeItem: (k) => sessionMap.delete(k)
  };
  env.Store.init();

  // Merge de calistenia faz união de sessões distintas sem perder histórico local mesmo quando remoto tem mesmo tamanho
  const mergedCal = env.Store.mergeCalisthenicsSnapshots(
    { level: 3, xp: 120, history: [{ id: 'c1', date: '2026-12-20' }], updatedAt: '2026-12-20T10:00:00Z' },
    { level: 2, xp: 150, history: [{ id: 'c2', date: '2026-12-22' }], updatedAt: '2026-12-22T10:00:00Z' }
  );
  assert.equal(mergedCal.history.length, 2);
  assert.equal(mergedCal.level, 3);
  assert.equal(mergedCal.xp, 150);

  // Logout (includeQuarantines: false) limpa dados/segredos/transitórios mas mantém quarentena
  env.Store.clearAllUserLocalData({ includeQuarantines: false });
  assert.equal(storage.getItem('nutritrack_calisthenics_v1'), null);
  assert.equal(storage.getItem('nutritrack_local_secrets_v1'), null);
  assert.equal(storage.getItem('nutritrack_active_gps_run_v1'), null);
  assert.equal(sessionMap.has('nutritrack_ai_chat_v1'), false);
  assert.equal(storage.getItem('nutritrack_quarantine_2026'), '{"corrupt":1}');

  // Exclusão definitiva (includeQuarantines: true) limpa até quarentenas
  env.Store.clearAllUserLocalData({ includeQuarantines: true });
  assert.equal(storage.getItem('nutritrack_quarantine_2026'), null);
});

test('v130 Item 1 [Bloqueante]: Troca de conta (Alice -> Bob) NUNCA funde nem envia dados locais de Alice para a conta de Bob', async () => {
  // Cenário A: Bob já possui dados remotos na nuvem
  const envA = loadAppModules({
    nutritrack_calisthenics_v1: JSON.stringify({ level: 4, history: [{ id: 'cal_alice', date: '2026-12-20' }] })
  });
  envA.Store.init();
  envA.Store.state.onboardingCompleted = true;
  envA.Store.state.profile.name = 'Alice';
  envA.Store.state.profile.email = 'alice@teste.com';
  envA.Store.state.meals = [{ id: 'meal_alice_1', date: '2026-12-25', items: [{ name: 'Frango Alice', calories: 400 }] }];
  envA.Store.state.medications = [{ id: 'med_alice_1', name: 'Medicação Secreta Alice', dosage: '50mg', active: true }];
  envA.Store.state.cardioSessions = [{ id: 'run_alice_1', title: 'Corrida Alice', date: '2026-12-25', distanceKm: 5 }];
  envA.Store.save();

  const upsertedPayloadsA = [];
  const bobRemoteRow = {
    user_id: 'uid-bob',
    onboarding_completed: true,
    profile: { name: 'Bob', email: 'bob@teste.com', caloriesGoal: 2400 },
    foods: [],
    meals: [{ id: 'meal_bob_1', date: '2026-12-26', items: [{ name: 'Arroz Bob', calories: 300 }] }],
    hydration: {},
    weights: [],
    workouts: {},
    assessments: [],
    applications: [],
    medications: [{ id: 'med_bob_1', name: 'Vitamina D Bob', dosage: '2000UI', active: true }],
    medication_logs: {},
    daily_weights: {},
    cardio_sessions: [],
    workout_templates: [],
    strength_sessions: [],
    settings: { theme: 'dark' },
    client_updated_at: '2026-12-26T10:00:00Z'
  };

  envA.Cloud._store = envA.Store;
  envA.Cloud.user = { id: 'uid-bob', email: 'bob@teste.com' };
  envA.Cloud.client = {
    from(table) {
      assert.equal(table, 'user_app_state');
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: bobRemoteRow, error: null }; },
        async upsert(payload) {
          upsertedPayloadsA.push(payload);
          return { error: null };
        }
      };
    }
  };

  const resA = await envA.Cloud.syncWithCloud();
  assert.equal(resA.action, 'pulled', 'Troca de conta com dados remotos deve puxar Bob e substituir Alice');
  assert.equal(upsertedPayloadsA.length, 0, 'Nenhum upsert para a conta de Bob pode ocorrer ao trocar de Alice para Bob');
  assert.equal(envA.Store.state.profile.email, 'bob@teste.com');
  assert.equal(envA.Store.state.profile.name, 'Bob');
  assert.deepEqual(envA.Store.state.meals.map((m) => m.id), ['meal_bob_1']);
  assert.deepEqual(envA.Store.state.medications.map((m) => m.id), ['med_bob_1']);
  assert.equal(envA.Store.state.cardioSessions.length, 0);
  assert.equal(envA.localStorage.getItem('nutritrack_calisthenics_v1'), null, 'Satélite de calistenia de Alice deve ser limpo');

  // Cenário B: Bob acabou de criar uma conta nova/vazia (row === null na nuvem)
  const envB = loadAppModules();
  envB.Store.init();
  envB.Store.state.onboardingCompleted = true;
  envB.Store.state.profile.name = 'Alice';
  envB.Store.state.profile.email = 'alice@teste.com';
  envB.Store.state.meals = [{ id: 'meal_alice_2', date: '2026-12-25', items: [] }];
  envB.Store.save();

  const upsertedPayloadsB = [];
  envB.Cloud._store = envB.Store;
  envB.Cloud.user = { id: 'uid-bob-new', email: 'bob.novo@teste.com' };
  envB.Cloud.client = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: null, error: null }; },
        async upsert(payload) {
          upsertedPayloadsB.push(payload);
          return { error: null };
        }
      };
    }
  };

  const resB = await envB.Cloud.syncWithCloud();
  assert.equal(resB.action, 'new_account', 'Conta nova de Bob não pode herdar nem migrar dados locais de Alice');
  assert.equal(upsertedPayloadsB.length, 0, 'Dados locais de Alice nunca devem ser enviados para conta nova de Bob');
  assert.equal(envB.Store.state.profile.email, 'bob.novo@teste.com');
  assert.equal(envB.Store.state.profile.name, '');
  assert.equal(envB.Store.state.meals.length, 0);
});

test('v130 Item 2 [Bloqueante]: Alarmes nativos (nutritrack_native_alarms_v1) são cancelados em logout, exclusão de conta e reset em branco', async () => {
  function createNativeAlarmTracker() {
    const calls = { clearAll: 0, prefixes: [] };
    const capacitorMock = {
      isNativePlatform: () => true,
      Plugins: {
        NutriNotify: {
          async clearAll() {
            calls.clearAll++;
            return { cleared: true };
          },
          async cancelByPrefix({ prefix }) {
            calls.prefixes.push(prefix);
            return { cancelled: 1 };
          }
        }
      }
    };
    return { calls, capacitorMock };
  }

  // Confere presença no inventário oficial de chaves
  const invEnv = loadAppModules();
  const invKeys = invEnv.window.NutriData.STORAGE_INVENTORY.map((i) => i.key);
  assert.ok(invKeys.includes('nutritrack_native_alarms_v1'), 'nutritrack_native_alarms_v1 deve constar em STORAGE_INVENTORY');

  // 1) Caminho de Logout voluntário (Cloud.signOut(true)) — também limpa quarentenas em aparelho compartilhado
  const envLogout = loadAppModules({ nutritrack_quarantine_2026: '{"raw":1}' });
  const tracker1 = createNativeAlarmTracker();
  envLogout.window.Capacitor = tracker1.capacitorMock;
  envLogout.Store.init();
  envLogout.Cloud._store = envLogout.Store;
  envLogout.Cloud.user = { id: 'u1', email: 'u1@teste.com' };
  envLogout.Cloud.client = { auth: { async signOut() { return {}; } } };
  await envLogout.Cloud.signOut(true);

  assert.equal(tracker1.calls.clearAll, 1, 'signOut deve chamar NutriNotify.clearAll()');
  assert.deepEqual(tracker1.calls.prefixes, ['med_', 'water_', 'rest_'], 'signOut deve cancelar med_, water_ e rest_');
  assert.equal(envLogout.localStorage.getItem('nutritrack_quarantine_2026'), null, 'signOut voluntário deve limpar quarentenas locais');

  // 2) Caminho de Exclusão de Conta (Cloud.deleteAccountAndData())
  const envDelete = loadAppModules({ nutritrack_quarantine_2026: '{"raw":1}' });
  const tracker2 = createNativeAlarmTracker();
  envDelete.window.Capacitor = tracker2.capacitorMock;
  envDelete.window.fetch = async () => ({
    ok: true,
    status: 200,
    async json() { return { deleted: true }; }
  });
  envDelete.Store.init();
  envDelete.Cloud._store = envDelete.Store;
  envDelete.Cloud.user = { id: 'u1', email: 'u1@teste.com' };
  envDelete.Cloud.client = {
    auth: {
      async getSession() { return { data: { session: { access_token: 'tok-123' } } }; },
      async signOut() { return {}; }
    }
  };
  await envDelete.Cloud.deleteAccountAndData();

  assert.equal(tracker2.calls.clearAll, 1, 'deleteAccountAndData deve chamar NutriNotify.clearAll()');
  assert.deepEqual(tracker2.calls.prefixes, ['med_', 'water_', 'rest_'], 'deleteAccountAndData deve cancelar med_, water_ e rest_');
  assert.equal(envDelete.localStorage.getItem('nutritrack_quarantine_2026'), null);

  // 3) Caminho de Reiniciar em Branco (Store.resetAllToFreshStart())
  const envReset = loadAppModules();
  const tracker3 = createNativeAlarmTracker();
  envReset.window.Capacitor = tracker3.capacitorMock;
  envReset.Store.init();
  envReset.Store.resetAllToFreshStart();

  assert.equal(tracker3.calls.clearAll, 1, 'resetAllToFreshStart deve chamar NutriNotify.clearAll()');
  assert.deepEqual(tracker3.calls.prefixes, ['med_', 'water_', 'rest_'], 'resetAllToFreshStart deve cancelar med_, water_ e rest_');
});

test('v130 Item 3 & 4.8: saveCardioSessionsBatch grava uma única vez e importJSON nunca planta usdaApiKey externa no cofre local', () => {
  let dbWriteCount = 0;
  const backing = new Map();
  const trackedStorage = {
    get length() { return backing.size; },
    key: (i) => Array.from(backing.keys())[i] ?? null,
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    removeItem: (k) => backing.delete(k),
    setItem(k, v) {
      if (k === DB_KEY) dbWriteCount++;
      backing.set(String(k), String(v));
    }
  };

  const { Store } = loadAppModules({}, { localStorage: trackedStorage });
  Store.init();
  dbWriteCount = 0;

  const saved = Store.saveCardioSessionsBatch([
    { stravaId: '101', title: 'Corrida 1', date: '2026-12-20', time: '07:00', distanceKm: 5, durationSec: 1500, source: 'strava_api' },
    { stravaId: '102', title: 'Corrida 2', date: '2026-12-21', time: '07:00', distanceKm: 10, durationSec: 3100, source: 'strava_api' },
    { stravaId: '103', title: 'Corrida 3', date: '2026-12-22', time: '07:00', distanceKm: 6, durationSec: 1800, source: 'strava_api' }
  ]);

  assert.equal(saved.length, 3);
  assert.equal(dbWriteCount, 1, 'saveCardioSessionsBatch deve persistir todas as atividades em um único save()');
  assert.equal(Store.getWorkout('2026-12-21').cardio, true);

  // Importar backup legado contendo settings.usdaApiKey NÃO deve gravar chave alheia no cofre local
  const maliciousBackup = JSON.stringify({
    schemaVersion: 2,
    profile: { name: 'Importado Limpo' },
    settings: { theme: 'dark', usdaApiKey: 'CHAVE_EXTERNA_PLANTADA' },
    meals: []
  });
  Store.importJSON(maliciousBackup);
  assert.equal(Store.getUsdaApiKey(), '', 'importJSON não pode plantar usdaApiKey de arquivo externo no cofre local');
  assert.equal('usdaApiKey' in Store.state.settings, false);
});

test('v131 Item 2: resetAllToFreshStart limpa 100% dos satélites, cofre local, quarentenas e sessionStorage (preservando apenas o tema)', async () => {
  const sessionMap = new Map([
    ['nutritrack_ai_chat_v1', '[{"role":"user","text":"oi"}]']
  ]);
  const storage = createMockStorage({
    nutritrack_calisthenics_v1: JSON.stringify({ level: 5, history: [{ id: 'cal_1', date: '2026-12-24' }] }),
    nutritrack_gps_settings_v1: JSON.stringify({ autoPause: true, voiceSplits: false }),
    nutritrack_taco_override_v1: JSON.stringify({ version: '1.12.0' }),
    nutritrack_local_secrets_v1: JSON.stringify({ usdaApiKey: 'SEGREDO_ANTIGO' }),
    nutritrack_pre_import_backup_v1: JSON.stringify({ savedAt: '2026-12-24' }),
    nutritrack_quarantine_index_v1: JSON.stringify([{ key: 'nutritrack_quarantine_999' }]),
    nutritrack_quarantine_999: '{"corrompido":1}',
    nutritrack_active_workout_v1: '{"started":1}',
    nutritrack_active_gps_run_v1: '{"active":1}',
    nutritrack_api_cache_v1: '{"k":1}'
  });

  const env = loadAppModules({}, { localStorage: storage });
  env.window.sessionStorage = {
    getItem: (k) => sessionMap.get(k) ?? null,
    removeItem: (k) => sessionMap.delete(k)
  };
  let clearAllCalled = 0;
  env.window.Capacitor = {
    isNativePlatform: () => true,
    Plugins: {
      NutriNotify: {
        async clearAll() { clearAllCalled++; return { cleared: true }; },
        async cancelByPrefix() { return { cancelled: 1 }; }
      }
    }
  };

  env.Store.init();
  env.Store.state.profile.name = 'Usuário Antes do Reset';
  env.Store.state.settings.theme = 'light';
  env.Store.save();

  await env.Store.resetAllToFreshStart();

  assert.equal(clearAllCalled, 1, 'resetAllToFreshStart deve cancelar alarmes nativos');
  assert.equal(storage.getItem('nutritrack_calisthenics_v1'), null, 'calistenia deve ser apagada');
  assert.equal(storage.getItem('nutritrack_gps_settings_v1'), null, 'gpsSettings deve ser apagado');
  assert.equal(storage.getItem('nutritrack_taco_override_v1'), null, 'tacoOverride deve ser apagado');
  assert.equal(storage.getItem('nutritrack_local_secrets_v1'), null, 'cofre local de segredos deve ser apagado');
  assert.equal(storage.getItem('nutritrack_pre_import_backup_v1'), null, 'pré-backup deve ser apagado');
  assert.equal(storage.getItem('nutritrack_quarantine_index_v1'), null, 'índice de quarentena deve ser apagado');
  assert.equal(storage.getItem('nutritrack_quarantine_999'), null, 'item em quarentena deve ser apagado');
  assert.equal(storage.getItem('nutritrack_active_workout_v1'), null);
  assert.equal(storage.getItem('nutritrack_active_gps_run_v1'), null);
  assert.equal(storage.getItem('nutritrack_api_cache_v1'), null);
  assert.equal(sessionMap.size, 0, 'chaves transitórias de sessionStorage devem ser apagadas');
  assert.equal(env.Store.state.profile.name, '');
  assert.equal(env.Store.state.settings.theme, 'light', 'apenas o tema visual deve ser preservado');
});

test('v131 Item 3: deleteAccountAndData e syncWithCloud (troca de conta) aguardam efetivamente a resolução assíncrona de NutriNotify.clearAll', async () => {
  const env = loadAppModules();
  let clearAllFinished = false;
  env.window.Capacitor = {
    isNativePlatform: () => true,
    Plugins: {
      NutriNotify: {
        clearAll() {
          return new Promise((resolve) => {
            setTimeout(() => {
              clearAllFinished = true;
              resolve({ cleared: true });
            }, 60);
          });
        },
        cancelByPrefix() {
          return new Promise((resolve) => setTimeout(() => resolve({ cancelled: 1 }), 40));
        }
      }
    }
  };
  env.window.fetch = async () => ({
    ok: true,
    status: 200,
    async json() { return { deleted: true }; }
  });

  env.Store.init();
  env.Cloud._store = env.Store;
  env.Cloud.user = { id: 'u-del', email: 'del@teste.com' };
  env.Cloud.client = {
    auth: {
      async getSession() { return { data: { session: { access_token: 'tok-del' } } }; },
      async signOut() { return {}; }
    }
  };

  const deletePromise = env.Cloud.deleteAccountAndData();
  assert.equal(clearAllFinished, false, 'Antes do await concluir, clearAll atrasado ainda está em andamento');
  await deletePromise;
  assert.equal(clearAllFinished, true, 'deleteAccountAndData só pode concluir DEPOIS que clearAll nativo terminou');
});

test('v131 Item 4: signOut não descarta alterações locais não sincronizadas em silêncio (bloqueia com UNSYNCED_LOCAL_CHANGES offline, sincroniza se online, ou permite com confirmação explícita)', async () => {
  const env = loadAppModules();
  env.Store.init();
  env.Store.state.onboardingCompleted = true;
  env.Store.state.profile.name = 'Felipe Offline';
  env.Store.state.meals = [{ id: 'm_offline', date: '2026-12-26', items: [{ name: 'Aveia', calories: 200 }] }];
  env.Store.save();

  let authSignedOut = 0;
  env.window.navigator.onLine = false;
  env.Cloud._store = env.Store;
  env.Cloud.user = { id: 'u1', email: 'felipe@teste.com' };
  env.Cloud.pendingPush = true;
  env.Cloud.client = {
    auth: {
      async signOut() { authSignedOut++; return {}; }
    }
  };

  // 1) Sem confirmação explícita e offline com pendingPush: recusa apagar dados locais!
  await assert.rejects(
    () => env.Cloud.signOut(true),
    (err) => err && err.code === 'UNSYNCED_LOCAL_CHANGES'
  );
  assert.equal(authSignedOut, 0, 'Não deve deslogar nem apagar refeições offline sem confirmação explícita');
  assert.equal(env.Store.state.meals.length, 1, 'Refeição offline permanece preservada');

  // 2) Se voltar a ficar online antes do signOut: sincroniza automaticamente e conclui logout limpo!
  let pushedPayloads = 0;
  env.window.navigator.onLine = true;
  env.Cloud.client.from = () => ({
    select() { return this; },
    eq() { return this; },
    async maybeSingle() { return { data: null, error: null }; },
    async upsert() { pushedPayloads++; return { error: null }; }
  });
  await env.Cloud.signOut(true);
  assert.equal(pushedPayloads, 1, 'Quando online, signOut envia alterações pendentes antes de limpar');
  assert.equal(authSignedOut, 1);
  assert.equal(env.Store.state.meals.length, 0);

  // 3) Com forceDiscardUnsynced: true (usuário confirmou explicitamente o descarte offline): sai e limpa
  env.Store.state.onboardingCompleted = true;
  env.Store.state.meals = [{ id: 'm_offline_2', date: '2026-12-26', items: [] }];
  env.Store.save();
  env.window.navigator.onLine = false;
  env.Cloud.user = { id: 'u1', email: 'felipe@teste.com' };
  env.Cloud.pendingPush = true;
  await env.Cloud.signOut(true, { forceDiscardUnsynced: true });
  assert.equal(authSignedOut, 2);
  assert.equal(env.Store.state.meals.length, 0);
});

test('v139 Login com Google (Gmail): Web vs Android Custom Tabs (deep link PKCE, deduplicação e tratamento de erros)', async () => {
  // 1) Web/PWA: redireciona na mesma origem com prompt select_account e skipBrowserRedirect: false
  const envWeb = loadAppModules();
  envWeb.window.location.origin = 'https://devfelipyaraujo.github.io';
  envWeb.window.location.pathname = '/nutritrack-dieta/';
  envWeb.Store.init();
  envWeb.Cloud._store = envWeb.Store;

  const oauthCallsWeb = [];
  envWeb.Cloud.client = {
    auth: {
      async signInWithOAuth(args) {
        oauthCallsWeb.push(args);
        return { data: { url: 'https://accounts.google.com/o/oauth2/auth?x=1' }, error: null };
      }
    }
  };

  const webRes = await envWeb.Cloud.signInWithGoogle();
  assert.equal(webRes.started, true);
  assert.equal(webRes.isNative, false);
  assert.equal(oauthCallsWeb.length, 1);
  assert.equal(oauthCallsWeb[0].provider, 'google');
  assert.equal(oauthCallsWeb[0].options.redirectTo, 'https://devfelipyaraujo.github.io/nutritrack-dieta/');
  assert.equal(oauthCallsWeb[0].options.skipBrowserRedirect, false);
  assert.equal(oauthCallsWeb[0].options.queryParams.prompt, 'select_account');

  // 2) Android nativo (Capacitor): usa deep link com.nutritrack.pro://auth-callback + skipBrowserRedirect: true + NutriAuthBrowser.open
  const envNative = loadAppModules();
  envNative.Store.init();
  envNative.Cloud._store = envNative.Store;

  const openedUrls = [];
  const oauthCallsNative = [];
  const exchangedCodes = [];
  const setSessionPayloads = [];

  envNative.window.Capacitor = {
    isNativePlatform: () => true,
    Plugins: {
      NutriAuthBrowser: {
        async open({ url }) {
          openedUrls.push(url);
          return { opened: true };
        }
      }
    }
  };

  envNative.Cloud.client = {
    auth: {
      async signInWithOAuth(args) {
        oauthCallsNative.push(args);
        return { data: { url: 'https://rugsekojmcmqcfxborlh.supabase.co/auth/v1/authorize?provider=google' }, error: null };
      },
      async exchangeCodeForSession(code) {
        exchangedCodes.push(code);
        return { data: { session: { user: { id: 'uid-google-1', email: 'usuario@gmail.com' } } }, error: null };
      },
      async setSession(tokens) {
        setSessionPayloads.push(tokens);
        return { data: { session: { user: { id: 'uid-google-2', email: 'hash@gmail.com' } } }, error: null };
      }
    },
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() { return { data: null, error: null }; },
        async upsert() { return { error: null }; }
      };
    }
  };

  const nativeRes = await envNative.Cloud.signInWithGoogle();
  assert.equal(nativeRes.started, true);
  assert.equal(nativeRes.isNative, true);
  assert.equal(oauthCallsNative[0].options.redirectTo, 'com.nutritrack.pro://auth-callback');
  assert.equal(oauthCallsNative[0].options.skipBrowserRedirect, true);
  assert.deepEqual(openedUrls, ['https://rugsekojmcmqcfxborlh.supabase.co/auth/v1/authorize?provider=google']);

  // 3) Retorno PKCE via deep link troca o código uma única vez (ignora duplicata do mesmo URL)
  const cbUrl = 'com.nutritrack.pro://auth-callback?code=pkce-code-xyz';
  const cbRes1 = await envNative.Cloud.handleNativeOAuthCallback(cbUrl);
  const cbRes2 = await envNative.Cloud.handleNativeOAuthCallback(cbUrl);
  assert.equal(cbRes1.ok, true);
  assert.equal(cbRes1.user.email, 'usuario@gmail.com');
  assert.equal(cbRes2.duplicate, true, 'Callback PKCE duplicado não pode reenviar código de uso único');
  assert.deepEqual(exchangedCodes, ['pkce-code-xyz']);

  // 4) Fallback por hash (#access_token=...&refresh_token=...)
  const hashRes = await envNative.Cloud.handleNativeOAuthCallback(
    'com.nutritrack.pro://auth-callback#access_token=acc123&refresh_token=ref456'
  );
  assert.equal(hashRes.ok, true);
  assert.equal(hashRes.user.email, 'hash@gmail.com');
  assert.equal(setSessionPayloads.length, 1);
  assert.equal(setSessionPayloads[0].access_token, 'acc123');
  assert.equal(setSessionPayloads[0].refresh_token, 'ref456');

  // 5) Callback com erro explícito rejeita com mensagem clara
  await assert.rejects(
    () => envNative.Cloud.handleNativeOAuthCallback('com.nutritrack.pro://auth-callback?error_description=access_denied'),
    /access_denied/
  );
});

test('v140 Login obrigatório na inicialização: Cloud.init emite auth_ready sem sessão (trava no login), libera usuário recorrente offline em cache e carrega nuvem antes de liberar novo dispositivo', async () => {
  // 1) Novo usuário sem sessão (Web ou Android): authReady=true com user=null -> tela de login obrigatória
  const envGuest = loadAppModules();
  envGuest.Store.init();
  const eventsGuest = [];
  envGuest.Cloud.subscribe((snap) => eventsGuest.push(snap));
  envGuest.window.supabase = {
    createClient() {
      return {
        auth: {
          onAuthStateChange() {},
          async getSession() { return { data: { session: null } }; }
        }
      };
    }
  };
  await envGuest.Cloud.init(envGuest.Store);
  assert.equal(envGuest.Cloud.authReady, true);
  assert.equal(envGuest.Cloud.user, null);
  assert.ok(eventsGuest.some((e) => e.eventType === 'auth_ready' && e.user === null));

  // 2) Sem CDN Supabase offline + sem sessão em cache: permanece deslogado (user=null) com authReady=true
  const envOfflineNoSession = loadAppModules();
  envOfflineNoSession.window.navigator.onLine = false;
  envOfflineNoSession.Store.init();
  await envOfflineNoSession.Cloud.init(envOfflineNoSession.Store);
  assert.equal(envOfflineNoSession.Cloud.authReady, true);
  assert.equal(envOfflineNoSession.Cloud.user, null);

  // 3) Sem CDN Supabase offline + sessão já autenticada em cache (sb-*-auth-token): permite continuar offline
  const envOfflineReturning = loadAppModules({
    'sb-rugsekojmcmqcfxborlh-auth-token': JSON.stringify({
      access_token: 'tok',
      user: { id: 'uid-offline', email: 'felipe@gmail.com' }
    })
  });
  envOfflineReturning.window.navigator.onLine = false;
  envOfflineReturning.Store.init();
  await envOfflineReturning.Cloud.init(envOfflineReturning.Store);
  assert.equal(envOfflineReturning.Cloud.authReady, true);
  assert.equal(envOfflineReturning.Cloud.user?.email, 'felipe@gmail.com');

  // 4) Usuário existente entrando em novo dispositivo: sincroniza da nuvem ANTES de emitir auth_ready (evita abrir anamnese)
  const envNewDevice = loadAppModules();
  envNewDevice.Store.init();
  let onboardingAtAuthReady = null;
  envNewDevice.Cloud.subscribe((snap) => {
    if (snap.eventType === 'auth_ready') {
      onboardingAtAuthReady = envNewDevice.Store.state.onboardingCompleted;
    }
  });
  envNewDevice.window.supabase = {
    createClient() {
      return {
        auth: {
          onAuthStateChange() {},
          async getSession() {
            return { data: { session: { user: { id: 'uid-ret', email: 'ret@gmail.com' } } } };
          }
        },
        from() {
          return {
            select() { return this; },
            eq() { return this; },
            async maybeSingle() {
              return {
                data: {
                  user_id: 'uid-ret',
                  onboarding_completed: true,
                  profile: { name: 'Felipe', email: 'ret@gmail.com', caloriesGoal: 2200 },
                  meals: [],
                  settings: { theme: 'dark' },
                  client_updated_at: '2026-12-27T18:00:00Z'
                },
                error: null
              };
            }
          };
        }
      };
    }
  };
  await envNewDevice.Cloud.init(envNewDevice.Store);
  assert.equal(envNewDevice.Cloud.authReady, true);
  assert.equal(onboardingAtAuthReady, true, 'onboardingCompleted da nuvem deve estar aplicado antes de auth_ready liberar a UI');
});
