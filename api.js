/**
 * NutriTrack Pro — Integração com APIs Nutricionais Externas
 * Suporta:
 *  1) Open Food Facts (Brasil / Global) — gratuita, sem necessidade de API Key
 *  2) USDA FoodData Central — opcional, mediante API Key configurada pelo usuário
 *
 * Regra de transparência: nunca inventa valores ausentes; campos sem dado oficial
 * retornam `null` para o usuário revisar ou preencher antes de salvar.
 */
(function (global) {
  'use strict';

  function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
  }

  /**
   * Pesquisa alimentos no Open Food Facts (priorizando catálogo BR)
   */
  async function searchOpenFoodFacts(query) {
    const q = String(query || '').trim();
    if (!q) return [];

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

      return products
        .filter((p) => {
          const name = p.product_name_pt || p.product_name;
          const n = p.nutriments || {};
          const kcal = n['energy-kcal_100g'] ?? n['energy-kcal'];
          return Boolean(name && kcal !== undefined && kcal !== null);
        })
        .map((p) => {
          const n = p.nutriments || {};
          const rawName = (p.product_name_pt || p.product_name || '').trim();
          const brand = (p.brands || '').split(',')[0].trim();
          const displayName = brand && !rawName.toLowerCase().includes(brand.toLowerCase())
            ? `${rawName} (${brand})`
            : rawName;

          // Sódio no Open Food Facts vem em g/100g; convertemos para mg quando disponível
          let sodiumMg = null;
          if (n.sodium_100g !== undefined && n.sodium_100g !== null && Number.isFinite(Number(n.sodium_100g))) {
            sodiumMg = Math.round(Number(n.sodium_100g) * 1000);
          } else if (n.salt_100g !== undefined && n.salt_100g !== null && Number.isFinite(Number(n.salt_100g))) {
            sodiumMg = Math.round(Number(n.salt_100g) * 400);
          }

          return {
            externalId: p.code || '',
            barcode: p.code || null,
            name: displayName,
            brand: brand || null,
            category: 'Lanches e Outros',
            refQty: 100,
            unit: 'g',
            calories: numOrNull(n['energy-kcal_100g'] ?? n['energy-kcal']),
            protein: numOrNull(n.proteins_100g ?? n.proteins),
            carbs: numOrNull(n.carbohydrates_100g ?? n.carbohydrates),
            fat: numOrNull(n.fat_100g ?? n.fat),
            fiber: numOrNull(n.fiber_100g ?? n.fiber),
            sodium: sodiumMg,
            sourceType: 'api_openfoodfacts',
            sourceDetail: `Open Food Facts (por 100 g${p.code ? ` • EAN ${p.code}` : ''})`
          };
        });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Pesquisa alimentos na USDA FoodData Central (requer API Key configurada)
   */
  async function searchUSDA(query, apiKey) {
    const q = String(query || '').trim();
    const key = String(apiKey || '').trim();
    if (!q) return [];
    if (!key) {
      throw new Error('Configure sua chave da API USDA FoodData Central em Configurações para pesquisar nesta base.');
    }

    const params = new URLSearchParams({
      api_key: key,
      query: q,
      pageSize: '15'
    });

    const url = `https://api.nal.usda.gov/fdc/v1/foods/search?${params.toString()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    try {
      const resp = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: { 'Accept': 'application/json' }
      });
      if (!resp.ok) {
        if (resp.status === 403 || resp.status === 401) {
          throw new Error('Chave da API USDA inválida ou sem permissão.');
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

      return foods.map((f) => {
        const nl = f.foodNutrients || [];
        const kcal = findNutrient(nl, [1008, 2047, 2048], ['energy']);
        const protein = findNutrient(nl, [1003], ['protein']);
        const carbs = findNutrient(nl, [1005], ['carbohydrate']);
        const fat = findNutrient(nl, [1004], ['total lipid']);
        const fiber = findNutrient(nl, [1079], ['fiber, total dietary']);
        const sodium = findNutrient(nl, [1093], ['sodium']);

        const brand = f.brandOwner || f.brandName || '';
        const name = brand ? `${f.description} (${brand})` : f.description;

        return {
          externalId: String(f.fdcId || ''),
          barcode: f.gtinUpc || null,
          name: String(name || '').trim(),
          brand: brand || null,
          category: 'Lanches e Outros',
          refQty: 100,
          unit: 'g',
          calories: kcal,
          protein,
          carbs,
          fat,
          fiber,
          sodium: sodium !== null ? Math.round(sodium) : null,
          sourceType: 'api_usda',
          sourceDetail: `USDA FoodData Central (por 100 g • FDC #${f.fdcId || 'N/A'})`
        };
      }).filter((item) => item.name && item.calories !== null);
    } finally {
      clearTimeout(timer);
    }
  }

  global.NutriAPI = {
    searchOpenFoodFacts,
    searchUSDA
  };
})(window);
