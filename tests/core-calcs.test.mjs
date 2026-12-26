import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function loadCalcAndParser() {
  const dataJs = fs.readFileSync(path.join(ROOT, 'data.js'), 'utf8');
  const parserJs = fs.readFileSync(path.join(ROOT, 'parser.js'), 'utf8');
  const map = new Map();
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
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    crypto: globalThis.crypto,
    localStorage: {
      get length() { return map.size; },
      key: (i) => Array.from(map.keys())[i] ?? null,
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(String(k), String(v)),
      removeItem: (k) => map.delete(String(k))
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(dataJs, ctx, { filename: 'data.js' });
  vm.runInContext(parserJs, ctx, { filename: 'parser.js' });
  return {
    Calc: ctx.NutriData.Calc,
    Store: ctx.NutriData.Store,
    Parser: ctx.NutriParser
  };
}

test('Versão unificada: package.json, sw.js e index.html estão 100% alinhados', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const verNum = Number(String(pkg.version).split('.').pop());
  assert.ok(Number.isInteger(verNum) && verNum >= 80, 'Versão em package.json deve ser válida');

  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(sw.includes(`const CACHE_NAME = 'nutritrack-pro-v${verNum}';`), `sw.js deve usar nutritrack-pro-v${verNum}`);

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes(`>v${verNum}</span>`), `index.html badge deve exibir v${verNum}`);

  const allQueryVersions = [...html.matchAll(/\?v=(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(allQueryVersions.length >= 14, 'index.html deve ter cache-busting nos assets');
  for (const qv of allQueryVersions) {
    assert.equal(qv, verNum, `Asset com ?v=${qv} desalinhado da versão v${verNum}`);
  }
});

test('ACSM Esteira: inclinação aumenta gasto calórico e sinaliza faixa de confiabilidade', () => {
  const { Calc } = loadCalcAndParser();

  const walkFlat = Calc.estimateTreadmillAcsmKcal({
    weightKg: 80,
    speedKmh: 5.0,
    inclinePct: 0,
    durationMin: 30,
    activityType: 'caminhada'
  });
  const walkIncline = Calc.estimateTreadmillAcsmKcal({
    weightKg: 80,
    speedKmh: 5.0,
    inclinePct: 10,
    durationMin: 30,
    activityType: 'caminhada'
  });
  const runFast = Calc.estimateTreadmillAcsmKcal({
    weightKg: 80,
    speedKmh: 10.0,
    inclinePct: 2,
    durationMin: 30,
    activityType: 'corrida'
  });
  const runTooSlow = Calc.estimateTreadmillAcsmKcal({
    weightKg: 80,
    speedKmh: 6.0,
    inclinePct: 0,
    durationMin: 30,
    activityType: 'corrida'
  });

  assert.equal(walkFlat.lowReliability, false);
  assert.equal(walkIncline.lowReliability, false);
  assert.ok(walkIncline.calories > walkFlat.calories * 1.8, '10% de inclinação deve elevar significativamente as calorias');
  assert.equal(runFast.method, 'acsm_treadmill_run');
  assert.equal(runFast.lowReliability, false);
  assert.equal(runTooSlow.lowReliability, true, 'Corrida abaixo de 8 km/h deve alertar menor confiabilidade');
});

test('Nutrientes: preserva rigorosamente null (dado ausente) diferente de 0 real', () => {
  const { Calc } = loadCalcAndParser();

  const res = Calc.calculateItemNutrients(
    { refQty: 100, calories: 200, protein: 20, carbs: 10, fat: 5, saturatedFat: null, fiber: 0, sodium: null },
    150
  );

  assert.equal(res.calories, 300);
  assert.equal(res.protein, 30);
  assert.equal(res.fiber, 0);
  assert.equal(res.saturatedFat, null);
  assert.equal(res.sodium, null);
});

test('Parser de voz PT-BR: converte números por extenso e frações corretamente', () => {
  const { Parser } = loadCalcAndParser();

  const out1 = Parser.normalizeSpokenPtNumbers('cento e vinte gramas de arroz e dois ovos');
  assert.match(out1, /\b120\s*g/i);
  assert.match(out1, /\b2\s+ovos/i);

  const out2 = Parser.normalizeSpokenPtNumbers('duzentos e cinquenta ml de leite e meio quilo de frango');
  assert.match(out2, /\b250\s*ml/i);
  assert.match(out2, /\b500\s*g/i);
});

test('Alertas de água: pausa automaticamente ao atingir/superar meta diária no JS e no Android nativo', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const patchJs = fs.readFileSync(path.join(ROOT, 'scripts', 'patch-android-manifest.mjs'), 'utf8');

  // JS: checa meta >= goalMl, envia waterGoalMetDate ao plugin nativo e ressincroniza em Cloud/Perfil/Texto
  assert.match(appJs, /function getTodayWaterGoalStatus\(\)/);
  assert.match(appJs, /met:\s*goalMl\s*>\s*0\s*&&\s*waterMl\s*>=\s*goalMl/);
  assert.match(appJs, /waterGoalMetDate:\s*status\.met\s*\?\s*status\.todayIso\s*:\s*''|const waterGoalMetDate = status\.met \? status\.todayIso : ''/);
  assert.match(appJs, /snap\?\.eventType === 'remote_applied'[\s\S]{0,400}syncAllNativeAlarms\(\)/);

  // Android nativo: trava no BroadcastReceiver e no showNow + limpeza de notificações já entregues
  assert.match(patchJs, /if \("water"\.equals\(channel\) && NutriNotifyPlugin\.isWaterGoalMetToday\(context\)\)/);
  assert.match(patchJs, /cancelDeliveredWaterNotifications\(ctx\)/);
  assert.match(patchJs, /KEY_WATER_GOAL_MET_DATE/);
});

test('Cardio manual: cálculo bidirecional automático entre distância, ritmo e tempo (3 vias)', () => {
  const { Calc } = loadCalcAndParser();

  // 1) Distância (5 km) + Ritmo (7 min/km) -> Tempo (35:00)
  const r1 = Calc.solveCardioTriad({ distanceKm: 5, pace: '7', durationSec: 0, editedOrder: ['dist', 'pace'] });
  assert.equal(r1.computedField, 'dur');
  assert.equal(r1.durationSec, 2100);
  assert.equal(r1.durationText, '35:00');

  // 2) Distância (5 km) + Tempo (35 min = 2100s) -> Ritmo (7:00)
  const r2 = Calc.solveCardioTriad({ distanceKm: 5, pace: '', durationSec: 2100, editedOrder: ['dist', 'dur'] });
  assert.equal(r2.computedField, 'pace');
  assert.equal(r2.pace, '7:00');

  // 3) Ritmo (7 min/km) + Tempo (35 min = 2100s) -> Distância (5.00 km)
  const r3 = Calc.solveCardioTriad({ distanceKm: 0, pace: '7', durationSec: 2100, editedOrder: ['pace', 'dur'] });
  assert.equal(r3.computedField, 'dist');
  assert.equal(r3.distanceKm, 5);
});

test('Navegação de abas: .dash-pa-view não sobrescreve .view { display: none } quando inativa', () => {
  const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  assert.doesNotMatch(css, /\.dash-pa-view\s*\{[^}]*display\s*:/, '.dash-pa-view sem .active não pode definir display');
  assert.match(css, /\.dash-pa-view\.active\s*\{[^}]*display\s*:\s*flex/, '.dash-pa-view.active deve aplicar display: flex');
});

test('Botão Voltar Android/PWA & Layout Mobile Exercícios: intercepta histórico sem fechar app no 1º toque', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const patchJs = fs.readFileSync(path.join(ROOT, 'scripts', 'patch-android-manifest.mjs'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');

  assert.match(appJs, /global\.__nutriHandleBackButton\s*=\s*function/);
  assert.match(appJs, /Pressione Voltar novamente para sair do aplicativo/);
  assert.match(patchJs, /OnBackPressedCallback\(true\)/);
  assert.match(patchJs, /window\.__nutriHandleBackButton/);
  assert.match(appJs, /exercises:\s*\{\s*title:\s*'Exercícios',\s*subtitle:\s*''\s*\}/);
  assert.match(css, /#exerciseSubTabs\s+\[data-ex-tab="catalog"\]\s*\{\s*order:\s*2;\s*\}/);
});
