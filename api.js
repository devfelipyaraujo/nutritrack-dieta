/**
 * NutriTrack Pro — Integração com APIs Nutricionais Externas + Cache Local + Atualização TACO
 * Fontes integradas respeitando integralmente suas licenças:
 *  1) TACO — NEPA/UNICAMP 4ª Ed. via https://brolesi.github.io/taco/ (MIT)
 *  2) Open Food Facts — Produtos industrializados & Código de Barras (ODbL, sem chave)
 *  3) USDA FoodData Central — Fonte complementar (CC0 Public Domain, chave opcional)
 *
 * Regras de integridade:
 *  - Nunca inventa nutrientes ausentes: campos indisponíveis permanecem `null` (jamais 0 artificial).
 *  - Cache local persistente (TTL 7 dias) para evitar consultas repetidas e suportar uso offline.
 */
(function (global) {
  'use strict';

  const API_CACHE_KEY = 'nutritrack_api_cache_v1';
  const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 dias
  const MAX_CACHE_ENTRIES = 80;
  const USDA_EDGE_PROXY_URL = 'https://rugsekojmcmqcfxborlh.supabase.co/functions/v1/usda-search';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_R3tq-YMGNdqBwmMQr5MDrg_KXpp6CTM';

  function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
  }

  // =========================================================================
  // CACHE PERSISTENTE DE PESQUISAS EXTERNAS (LOCALSTORAGE)
  // =========================================================================

  function loadCache() {
    try {
      const raw = global.localStorage.getItem(API_CACHE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveCache(cache) {
    try {
      const entries = Object.entries(cache);
      if (entries.length > MAX_CACHE_ENTRIES) {
        entries.sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0));
        const trimmed = Object.fromEntries(entries.slice(0, MAX_CACHE_ENTRIES));
        global.localStorage.setItem(API_CACHE_KEY, JSON.stringify(trimmed));
      } else {
        global.localStorage.setItem(API_CACHE_KEY, JSON.stringify(cache));
      }
    } catch (e) {
      // Silencia erro de cota sem quebrar o app
    }
  }

  function getCached(cacheKey) {
    const cache = loadCache();
    const entry = cache[cacheKey];
    if (!entry) return null;
    if (Date.now() - (entry.ts || 0) > CACHE_TTL_MS) return null;
    return entry.data;
  }

  function setCached(cacheKey, data) {
    const cache = loadCache();
    cache[cacheKey] = { ts: Date.now(), data };
    saveCache(cache);
  }

  // =========================================================================
  // NORMALIZADOR OPEN FOOD FACTS (BUSCA POR NOME/MARCA E CÓDIGO DE BARRAS)
  // =========================================================================

  function mapOffProduct(p) {
    const n = p.nutriments || {};
    const rawName = (p.product_name_pt || p.product_name || '').trim();
    const brand = (p.brands || '').split(',')[0].trim();
    if (!rawName) return null;

    const kcal = numOrNull(n['energy-kcal_100g'] ?? n['energy-kcal']);
    if (kcal === null) return null;

    const displayName = brand && !rawName.toLowerCase().includes(brand.toLowerCase())
      ? `${rawName} (${brand})`
      : rawName;

    let sodiumMg = null;
    if (n.sodium_100g !== undefined && n.sodium_100g !== null && Number.isFinite(Number(n.sodium_100g))) {
      sodiumMg = Math.round(Number(n.sodium_100g) * 1000);
    } else if (n.salt_100g !== undefined && n.salt_100g !== null && Number.isFinite(Number(n.salt_100g))) {
      sodiumMg = Math.round(Number(n.salt_100g) * 400);
    }

    const qtyStr = String(p.quantity || p.serving_size || '').toLowerCase();
    const unit = /\b\d+\s*(ml|l|cl)\b/.test(qtyStr) && !/\b\d+\s*g\b/.test(qtyStr) ? 'ml' : 'g';

    return {
      externalId: p.code || '',
      originalId: p.code || null,
      barcode: p.code ? String(p.code).trim() : null,
      name: displayName,
      brand: brand || null,
      preparation: null,
      category: 'Industrializados',
      refQty: 100,
      unit,
      calories: kcal,
      protein: numOrNull(n.proteins_100g ?? n.proteins),
      carbs: numOrNull(n.carbohydrates_100g ?? n.carbohydrates),
      fat: numOrNull(n.fat_100g ?? n.fat),
      saturatedFat: numOrNull(n['saturated-fat_100g'] ?? n['saturated-fat']),
      fiber: numOrNull(n.fiber_100g ?? n.fiber),
      sodium: sodiumMg,
      sourceType: 'api_openfoodfacts',
      sourceDetail: `Open Food Facts (ODbL) • por 100 ${unit}${brand ? ` • Marca: ${brand}` : ''}${p.code ? ` • EAN ${p.code}` : ''}`
    };
  }

  /**
   * Pesquisa alimentos industrializados por nome ou marca no Open Food Facts (com cache)
   */
  async function searchOpenFoodFacts(query) {
    const q = String(query || '').trim();
    if (!q) return { items: [], fromCache: false };

    const cacheKey = `off_search:${q.toLowerCase()}`;
    const cached = getCached(cacheKey);
    if (cached) return { items: cached, fromCache: true };

    const params = new URLSearchParams({
      search_terms: q,
      search_simple: '1',
      action: 'process',
      json: '1',
      page_size: '15',
      fields: 'code,product_name,product_name_pt,brands,nutriments,quantity,serving_size'
    });

    const url = `https://br.openfoodfacts.org/cgi/search.pl?${params.toString()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    try {
      const resp = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: { 'Accept': 'application/json' }
      });
      if (!resp.ok) {
        throw new Error(`Open Food Facts respondeu com status ${resp.status}.`);
      }
      const data = await resp.json();
      const products = Array.isArray(data.products) ? data.products : [];
      const items = products.map(mapOffProduct).filter(Boolean);
      setCached(cacheKey, items);
      return { items, fromCache: false };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Consulta direta por código de barras (EAN-8 / EAN-13 / UPC) no Open Food Facts (com cache)
   */
  async function lookupBarcodeOpenFoodFacts(rawBarcode) {
    const barcode = String(rawBarcode || '').replace(/\D/g, '').trim();
    if (barcode.length < 8 || barcode.length > 14) {
      throw new Error('Informe um código de barras válido (8 a 14 dígitos).');
    }

    const cacheKey = `off_barcode:${barcode}`;
    const cached = getCached(cacheKey);
    if (cached) return { item: cached, fromCache: true };

    const url = `https://world.openfoodfacts.org/api/v2/product/${barcode}.json?fields=code,product_name,product_name_pt,brands,nutriments,quantity,serving_size`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    try {
      const resp = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: { 'Accept': 'application/json' }
      });
      if (!resp.ok) {
        throw new Error(`Consulta por código de barras retornou status ${resp.status}.`);
      }
      const data = await resp.json();
      if (data.status !== 1 || !data.product) {
        return { item: null, fromCache: false };
      }
      const item = mapOffProduct({ ...data.product, code: data.code || barcode });
      if (item) setCached(cacheKey, item);
      return { item, fromCache: false };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Pesquisa alimentos na USDA FoodData Central (ativa para todos via Edge Function segura do Supabase,
   * com suporte opcional a chave pessoal nas configurações e cache local de 7 dias).
   */
  async function searchUSDA(query, apiKey) {
    const q = String(query || '').trim();
    const customKey = String(apiKey || '').trim();
    if (!q) return { items: [], fromCache: false };

    const cacheKey = `usda_search:${q.toLowerCase()}`;
    const cached = getCached(cacheKey);
    if (cached) return { items: cached, fromCache: true };

    let url;
    const reqHeaders = { 'Accept': 'application/json' };
    if (customKey) {
      const params = new URLSearchParams({
        api_key: customKey,
        query: q,
        pageSize: '15'
      });
      url = `https://api.nal.usda.gov/fdc/v1/foods/search?${params.toString()}`;
    } else {
      let token = null;
      try {
        if (global.NutriCloud && typeof global.NutriCloud.getAccessToken === 'function') {
          token = await global.NutriCloud.getAccessToken();
        }
      } catch { /* ignore */ }
      if (!token) {
        throw new Error('Faça login na sua conta (ou informe uma chave pessoal USDA nas configurações) para pesquisar na base USDA.');
      }
      reqHeaders.apikey = SUPABASE_PUBLISHABLE_KEY;
      reqHeaders.Authorization = `Bearer ${token}`;
      const params = new URLSearchParams({
        query: q,
        pageSize: '15'
      });
      url = `${USDA_EDGE_PROXY_URL}?${params.toString()}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);

    try {
      const resp = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: reqHeaders
      });
      if (!resp.ok) {
        if (resp.status === 401) {
          throw new Error('Sessão necessária ou expirada para pesquisar na base USDA. Faça login novamente.');
        }
        if (resp.status === 403) {
          throw new Error('Chave da API USDA inválida ou sem permissão.');
        }
        if (resp.status === 429) {
          throw new Error('Limite temporário de pesquisas USDA atingido. Aguarde um pouco e tente novamente.');
        }
        throw new Error(`USDA FoodData respondeu com status ${resp.status}.`);
      }
      const data = await resp.json();
      const foods = Array.isArray(data.foods) ? data.foods : [];

      const findNutrient = (list, ids, names) => {
        if (!Array.isArray(list)) return null;
        const found = list.find((nu) =>
          ids.includes(nu.nutrientId) ||
          names.some((nm) => String(nu.nutrientName || '').toLowerCase().includes(nm))
        );
        return found ? numOrNull(found.value) : null;
      };

      const items = foods.map((f) => {
        const nl = f.foodNutrients || [];
        const kcal = findNutrient(nl, [1008, 2047, 2048], ['energy']);
        const protein = findNutrient(nl, [1003], ['protein']);
        const carbs = findNutrient(nl, [1005], ['carbohydrate']);
        const fat = findNutrient(nl, [1004], ['total lipid']);
        const satFat = findNutrient(nl, [1258], ['fatty acids, total saturated']);
        const fiber = findNutrient(nl, [1079], ['fiber, total dietary']);
        const sodium = findNutrient(nl, [1093], ['sodium']);

        const brand = f.brandOwner || f.brandName || '';
        const name = brand ? `${f.description} (${brand})` : f.description;

        return {
          externalId: String(f.fdcId || ''),
          originalId: String(f.fdcId || ''),
          barcode: f.gtinUpc || null,
          name: String(name || '').trim(),
          brand: brand || null,
          preparation: null,
          category: f.foodCategory || 'USDA FoodData',
          refQty: 100,
          unit: 'g',
          calories: kcal,
          protein,
          carbs,
          fat,
          saturatedFat: satFat,
          fiber,
          sodium: sodium !== null ? Math.round(sodium) : null,
          sourceType: 'api_usda',
          sourceDetail: `USDA FoodData Central (CC0) • por 100 g • FDC #${f.fdcId || 'N/A'}`
        };
      }).filter((item) => item.name && item.calories !== null);

      setCached(cacheKey, items);
      return { items, fromCache: false };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Rotina de verificação/atualização da base TACO direto no navegador
   * Fonte aberta: https://brolesi.github.io/taco/ (MIT)
   */
  async function syncTacoFromRemote(onProgress = null) {
    const BASE = 'https://brolesi.github.io/taco';
    const idxResp = await fetch(`${BASE}/index.json`);
    if (!idxResp.ok) throw new Error(`Falha ao consultar índice TACO (HTTP ${idxResp.status}).`);
    const idx = await idxResp.json();

    const foodsResp = await fetch(`${BASE}/foods.json`);
    if (!foodsResp.ok) throw new Error(`Falha ao consultar lista TACO (HTTP ${foodsResp.status}).`);
    const foodsJson = await foodsResp.json();
    const list = foodsJson.foods || [];

    const cleanNum = (val, dec = 2) => {
      if (val === null || val === undefined || val === '') return null;
      const n = Number(val);
      if (!Number.isFinite(n)) return null;
      if (n === 0 || (n > 0 && n <= 0.00005)) return 0;
      const f = Math.pow(10, dec);
      return Math.round(n * f) / f;
    };

    const BATCH = 25;
    const detailed = [];
    for (let i = 0; i < list.length; i += BATCH) {
      const slice = list.slice(i, i + BATCH);
      const res = await Promise.all(slice.map((f) => fetch(`${BASE}/foods/${f.id}.json`).then((r) => r.json())));
      detailed.push(...res);
      if (typeof onProgress === 'function') onProgress(detailed.length, list.length);
    }

    const normalized = detailed.sort((a, b) => a.id - b.id).map((raw) => {
      const cat = String(raw.category || 'Outros').trim();
      const desc = String(raw.description || '').trim();
      const isLiquid = cat.toLowerCase().includes('bebida') && !/em p[oó]|sol[uú]vel|folha|erva/i.test(desc);
      return {
        id: `taco_${raw.id}`,
        originalId: raw.id,
        name: desc,
        baseName: raw.base_name || null,
        qualifiers: raw.qualifiers || null,
        preparation: raw.preparation ? String(raw.preparation).toLowerCase().trim() : null,
        category: cat,
        refQty: 100,
        unit: isLiquid ? 'ml' : 'g',
        calories: cleanNum(raw.energy_kcal, 1),
        protein: cleanNum(raw.protein_g, 2),
        carbs: cleanNum(raw.carbohydrate_g, 2),
        fat: cleanNum(raw.lipids_g, 2),
        saturatedFat: cleanNum(raw.fatty_acids ? raw.fatty_acids.saturated_g : null, 2),
        fiber: cleanNum(raw.dietary_fiber_g, 2),
        sodium: cleanNum(raw.sodium_mg, 1),
        sourceType: 'taco',
        sourceDetail: `TACO 4ª ed. (NEPA/UNICAMP) • ID #${raw.id}`
      };
    });

    const meta = {
      sourceName: 'TACO — Tabela Brasileira de Composição de Alimentos (4ª ed., NEPA/UNICAMP)',
      distribution: `${BASE}/`,
      license: 'MIT (distribuição JSON)',
      version: idx.version || '1.12.0',
      importedAt: new Date().toISOString(),
      totalFoods: normalized.length
    };

    return { meta, foods: normalized };
  }

  global.NutriAPI = {
    searchOpenFoodFacts,
    lookupBarcodeOpenFoodFacts,
    searchUSDA,
    syncTacoFromRemote
  };
})(window);
