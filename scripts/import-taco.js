/**
 * Rotina de Importação e Atualização da Tabela TACO (NEPA/UNICAMP)
 * Fonte aberta: https://brolesi.github.io/taco/ (4ª edição, MIT)
 *
 * Uso: node scripts/import-taco.js
 * Baixa o pacote oficial estático (taco-api-estatica.zip) ou endpoints JSON,
 * normaliza os 597 alimentos para 100 g / 100 ml preservando valores originais
 * e distinguindo `null` (dado ausente/NA) de `0` (zero real), gerando `taco-db.js`.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const BASE_URL = 'https://brolesi.github.io/taco';
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT_DIR, 'taco-db.js');

function cleanNum(val, decimals = 2) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  // Na distribuição brolesi/taco, 0.00001 representa "Tr" (traço) — mantemos 0 apenas se <= 0.00001?
  // Para preservar fidelidade com os valores originais sem inventar zeros, arredondamos com precisão adequada:
  if (n === 0) return 0;
  if (n > 0 && n <= 0.00005) return 0; // Traço (Tr) < 0.0001 g
  const f = Math.pow(10, decimals);
  return Math.round(n * f) / f;
}

function inferUnit(item) {
  const cat = String(item.category || '').toLowerCase();
  const desc = String(item.description || '').toLowerCase();
  if (cat.includes('bebida') && !/em p[oó]|sol[uú]vel|folha|erva/.test(desc)) {
    return 'ml';
  }
  return 'g';
}

function inferPreparation(item) {
  if (item.preparation) return String(item.preparation).toLowerCase().trim();
  const desc = String(item.description || '').toLowerCase();
  if (/\bcru[ao]?s?\b/.test(desc)) return 'cru';
  if (/\bcozid[ao]s?\b/.test(desc)) return 'cozido';
  if (/\bgrelhad[ao]s?\b/.test(desc)) return 'grelhado';
  if (/\bassad[ao]s?\b/.test(desc)) return 'assado';
  if (/\bfrit[ao]s?\b/.test(desc)) return 'frito';
  if (/\brefogad[ao]s?\b/.test(desc)) return 'refogado';
  if (/\btorrad[ao]s?\b/.test(desc)) return 'torrado';
  return null;
}

async function main() {
  console.log('Baixando índice oficial TACO de', BASE_URL);
  const idx = await (await fetch(`${BASE_URL}/index.json`)).json();
  const foodsIdx = await (await fetch(`${BASE_URL}/foods.json`)).json();
  const list = foodsIdx.foods || [];
  console.log(`Encontrados ${list.length} alimentos (versão ${idx.version}). Baixando detalhes...`);

  // Baixa em lotes paralelos de 25 para ser rápido e respeitoso
  const BATCH = 25;
  const detailed = [];
  for (let i = 0; i < list.length; i += BATCH) {
    const slice = list.slice(i, i + BATCH);
    const results = await Promise.all(
      slice.map(async (f) => {
        const res = await fetch(`${BASE_URL}/foods/${f.id}.json`);
        if (!res.ok) throw new Error(`Falha ao baixar alimento #${f.id}: HTTP ${res.status}`);
        return res.json();
      })
    );
    detailed.push(...results);
    process.stdout.write(`\rProgresso: ${detailed.length}/${list.length}`);
  }
  console.log('\nNormalizando registros...');

  const normalized = detailed
    .sort((a, b) => a.id - b.id)
    .map((raw) => ({
      id: `taco_${raw.id}`,
      originalId: raw.id,
      name: String(raw.description || '').trim(),
      baseName: raw.base_name ? String(raw.base_name).trim() : null,
      qualifiers: raw.qualifiers ? String(raw.qualifiers).trim() : null,
      preparation: inferPreparation(raw),
      category: String(raw.category || 'Outros').trim(),
      refQty: 100,
      unit: inferUnit(raw),
      calories: cleanNum(raw.energy_kcal, 1),
      protein: cleanNum(raw.protein_g, 2),
      carbs: cleanNum(raw.carbohydrate_g, 2),
      fat: cleanNum(raw.lipids_g, 2),
      saturatedFat: cleanNum(raw.fatty_acids ? raw.fatty_acids.saturated_g : null, 2),
      fiber: cleanNum(raw.dietary_fiber_g, 2),
      sodium: cleanNum(raw.sodium_mg, 1),
      sourceType: 'taco',
      sourceDetail: `TACO 4ª ed. (NEPA/UNICAMP) • ID #${raw.id}`
    }));

  const meta = {
    sourceName: 'TACO — Tabela Brasileira de Composição de Alimentos (4ª ed., NEPA/UNICAMP)',
    distribution: 'https://brolesi.github.io/taco/',
    license: 'MIT (distribuição JSON) / Domínio público acadêmico NEPA-UNICAMP',
    version: idx.version || '1.12.0',
    importedAt: new Date().toISOString(),
    totalFoods: normalized.length
  };

  const output = `/**
 * Base Integrada Oficial TACO (NEPA/UNICAMP — 4ª Edição)
 * Gerada automaticamente por scripts/import-taco.js a partir de ${meta.distribution}
 * Versão: ${meta.version} | Total: ${meta.totalFoods} alimentos | Referência: 100 g / 100 ml
 * Valores ausentes preservados estritamente como \`null\` (nunca substituídos por 0).
 */
(function (global) {
  'use strict';
  global.NutriTacoDB = {
    meta: ${JSON.stringify(meta, null, 2)},
    foods: ${JSON.stringify(normalized)}
  };
})(window);
`;

  fs.writeFileSync(OUT_FILE, output, 'utf8');
  const kb = (Buffer.byteLength(output, 'utf8') / 1024).toFixed(1);
  console.log(`Concluído! ${OUT_FILE} gerado (${kb} KB, ${normalized.length} alimentos).`);
}

main().catch((err) => {
  console.error('Erro na importação TACO:', err);
  process.exit(1);
});
