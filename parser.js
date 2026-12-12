/**
 * NutriTrack Pro — Parser Inteligente de Refeições por Texto
 * Interpreta anotações livres (ex.: copiadas do WhatsApp / notas), classifica
 * automaticamente a refeição pelo horário e faz matching tolerante a erros de digitação
 * com o banco de alimentos do usuário.
 *
 * Regras de classificação por horário:
 *  - Até 11:00           -> Café da manhã (cafe_manha)
 *  - 11:01 até 13:00     -> Almoço (almoco)
 *  - 13:01 até 17:00     -> Lanche da tarde (lanche_tarde)
 *  - Após 17:00          -> Jantar (jantar)
 */
(function (global) {
  'use strict';

  const { Calc, normalizeText, generateId } = global.NutriData;

  const STOPWORDS = new Set([
    'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'nos', 'nas',
    'a', 'o', 'as', 'os', 'e', 'com', 'sem', 'para', 'por', 'ao', 'um', 'uma'
  ]);

  // Sinônimos e correções frequentes de digitação em português
  const TOKEN_ALIASES = {
    wey: 'whey',
    whei: 'whey',
    abobra: 'abobora',
    abobora: 'abobora',
    gralhado: 'grelhado',
    gralhada: 'grelhado',
    grelhada: 'grelhado',
    desfiada: 'desfiado',
    cozido: 'cozido',
    cozida: 'cozido',
    mexidos: 'mexido',
    ovos: 'ovo',
    paes: 'pao',
    carmo: 'carne',
    carne: 'carne',
    moida: 'moida',
    tilapia: 'tilapia',
    psilium: 'psyllium',
    psylium: 'psyllium',
    psylliun: 'psyllium',
    iogurt: 'iogurte',
    yogurte: 'iogurte',
    acai: 'acai',
    frances: 'frances',
    franceses: 'frances',
    maca: 'maca',
    bananas: 'banana',
    kiwis: 'kiwi',
    tomates: 'tomate',
    pepinos: 'pepino',
    cenouras: 'cenoura',
    ameixas: 'ameixa'
  };

  const NUMBER_WORDS = {
    meio: 0.5,
    meia: 0.5,
    um: 1,
    uma: 1,
    dois: 2,
    duas: 2,
    tres: 3,
    quatro: 4,
    cinco: 5,
    seis: 6,
    sete: 7,
    oito: 8,
    nove: 9,
    dez: 10
  };

  // =========================================================================
  // CLASSIFICAÇÃO POR HORÁRIO
  // =========================================================================

  function classifyCategoryByTime(timeStr) {
    if (!timeStr || !/^\d{1,2}:\d{2}$/.test(timeStr)) return 'outros';
    const [h, m] = timeStr.split(':').map(Number);
    const totalMinutes = (h * 60) + m;

    if (totalMinutes <= 11 * 60) return 'cafe_manha';     // até 11:00
    if (totalMinutes <= 13 * 60) return 'almoco';         // 11:01 até 13:00
    if (totalMinutes <= 17 * 60) return 'lanche_tarde';   // 13:01 até 17:00
    return 'jantar';                                      // após 17:00
  }

  // =========================================================================
  // PARSERS DE LINHA (DATA, HORÁRIO, ÁGUA, ALIMENTO)
  // =========================================================================

  function parseDateLine(line, fallbackYear) {
    const clean = normalizeText(line);
    // Ex.: "dia 11/12", "11/12", "dia 11/12/2026", "11-12-2026"
    const brMatch = clean.match(/^(?:dia\s+)?(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?$/);
    if (brMatch) {
      const day = Number(brMatch[1]);
      const month = Number(brMatch[2]);
      let year = brMatch[3] ? Number(brMatch[3]) : fallbackYear;
      if (year < 100) year += 2000;
      if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
        return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }

    // Ex.: "2026-12-11"
    const isoMatch = clean.match(/^(?:dia\s+)?(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
      return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    }

    return null;
  }

  function parseTimeLine(line) {
    const trimmed = String(line || '').trim();
    // Ex.: "8:30hr", "8:30h", "08:30", "11:40 hr", "13:15", "8hr", "8h", "14h45", "20h00"
    const match = trimmed.match(/^(\d{1,2})(?:[:hH](\d{2})?)?\s*(?:hrs?|h|horas?)?\.?$/i);
    if (!match) return null;

    // Evita confundir um número isolado sem "h"/":" (ex.: "100") com horário
    const hasMarker = /[:hH]|hr|hora/i.test(trimmed);
    if (!hasMarker) return null;

    const hour = Number(match[1]);
    const min = match[2] !== undefined ? Number(match[2]) : 0;
    if (hour < 0 || hour > 23 || min < 0 || min > 59) return null;

    return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  function parseWaterLine(line) {
    const clean = normalizeText(line);
    // Ex.: "3l agua", "3.5 l agua", "3,5 litros de agua", "agua 3l", "500ml de agua"
    const m1 = clean.match(/^(\d+(?:[.,]\d+)?)\s*(l|lt|lts|litro|litros|ml)\s*(?:de\s+)?agua$/);
    const m2 = clean.match(/^agua[:\s\-]+(\d+(?:[.,]\d+)?)\s*(l|lt|lts|litro|litros|ml)$/);
    const m = m1 || m2;
    if (!m) return null;

    const val = Number(m[1].replace(',', '.'));
    const unit = m[2];
    if (!Number.isFinite(val) || val <= 0) return null;
    return unit === 'ml' ? Math.round(val) : Math.round(val * 1000);
  }

  function isSeparatorLine(line) {
    const t = String(line || '').trim();
    if (!t) return true;
    return /^[-=_*xX\s]{4,}$/.test(t);
  }

  /**
   * Divide linhas compostas quando há outro item com quantidade explícita após " e " ou " com "
   * Ex.: "1 pao frances com 80g de frango desfiado e 2 ovos mexidos"
   * Mantém intacto: "100g de frango com creme de milho", "100g de tomate com pepino"
   */
  function splitCompoundFoodLine(line) {
    const cleaned = String(line || '').replace(/^[-•*]\s*/, '').trim();
    if (!cleaned) return [];
    const parts = cleaned.split(/\s+(?:com|e)\s+(?=(?:\d+(?:[.,]\d+)?|um|uma|dois|duas|tres|três|meio|meia)\b)/i);
    return parts.map((p) => p.trim()).filter(Boolean);
  }

  function mapUnitToken(rawUnit) {
    const u = normalizeText(rawUnit || '');
    if (!u) return null;
    if (['g', 'gr', 'grs', 'grama', 'gramas'].includes(u)) return 'g';
    if (['kg', 'quilo', 'quilos'].includes(u)) return 'kg';
    if (['ml', 'mls', 'mililitro', 'mililitros'].includes(u)) return 'ml';
    if (['l', 'lt', 'litro', 'litros'].includes(u)) return 'l';
    if (['un', 'und', 'unid', 'unidade', 'unidades'].includes(u)) return 'unidade';
    if (['fatia', 'fatias'].includes(u)) return 'fatia';
    if (['colher', 'colheres', 'cs', 'colher de sopa', 'colheres de sopa'].includes(u)) return 'colher de sopa';
    if (['colher de cha', 'colheres de cha', 'cc'].includes(u)) return 'colher de chá';
    if (['concha', 'conchas'].includes(u)) return 'concha';
    if (['copo', 'copos'].includes(u)) return 'copo';
    if (['xicara', 'xicaras'].includes(u)) return 'xícara';
    if (['porcao', 'porcoes', 'scoop', 'scoops'].includes(u)) return 'porção';
    return null;
  }

  function parseFoodSegment(segment) {
    let text = String(segment || '').trim();
    if (!text) return null;

    let qty = null;
    let unit = null;
    let name = text;

    // 1. Tenta número inicial (ex.: "150g de frango", "80 g frango", "1 pao frances", "2 colheres de sopa de aveia")
    const numRegex = /^(\d+(?:[.,]\d+)?)\s*(?:(colheres?\s+de\s+(?:sopa|ch[aá])|gramas?|grs?|g|kg|quilos?|mls?|ml|litros?|lts?|l|unidades?|unids?|und|un|fatias?|conchas?|copos?|x[ií]caras?|por[cç][oõ]es|por[cç][aã]o|scoops?)\b)?\s*(?:de\s+|da\s+|do\s+)?(.+)$/i;
    const mNum = text.match(numRegex);

    if (mNum) {
      qty = Number(mNum[1].replace(',', '.'));
      unit = mapUnitToken(mNum[2]);
      name = mNum[3].trim();
    } else {
      // 1b. Tenta número + unidade no FINAL da linha (ex.: "Hambúrguer de patinho 280g")
      const trailRegex = /^(.+?)\s+(\d+(?:[.,]\d+)?)\s*(gramas?|grs?|g|kg|quilos?|mls?|ml|litros?|lts?|l|unidades?|unids?|und|un|fatias?|conchas?|copos?|x[ií]caras?|por[cç][oõ]es|por[cç][aã]o)$/i;
      const mTrail = text.match(trailRegex);
      if (mTrail) {
        name = mTrail[1].trim();
        qty = Number(mTrail[2].replace(',', '.'));
        unit = mapUnitToken(mTrail[3]);
      } else {
        // 2. Tenta numeral por extenso no início (ex.: "Um pão francês", "Duas bananas")
        const wordMatch = text.match(/^([a-zA-ZÀ-ÿ]+)\s+(.*)$/);
        if (wordMatch) {
          const wNorm = normalizeText(wordMatch[1]);
          if (NUMBER_WORDS[wNorm] !== undefined) {
            qty = NUMBER_WORDS[wNorm];
            const rest = wordMatch[2].trim();
            const unitRest = rest.match(/^(colheres?\s+de\s+(?:sopa|ch[aá])|gramas?|grs?|g|ml|unidades?|fatias?|conchas?|copos?|x[ií]caras?|por[cç][aã]o)\b\s*(?:de\s+)?(.+)$/i);
            if (unitRest) {
              unit = mapUnitToken(unitRest[1]);
              name = unitRest[2].trim();
            } else {
              unit = 'unidade';
              name = rest;
            }
          }
        }
      }
    }

    // Conversões diretas kg -> g e l -> ml
    if (unit === 'kg' && qty !== null) {
      qty = qty * 1000;
      unit = 'g';
    } else if (unit === 'l' && qty !== null) {
      qty = qty * 1000;
      unit = 'ml';
    }

    // Se o usuário digitou "1 pao frances" (sem unidade explícita), assume unidade
    if (qty !== null && !unit) {
      unit = 'unidade';
    }

    // Se nenhuma quantidade foi informada, assume 1 porção / referência
    if (qty === null) {
      qty = 1;
      unit = null;
    }

    // Limpa preposições soltas no início do nome
    name = name.replace(/^(?:de|da|do|das|dos)\s+/i, '').trim();
    if (!name) return null;

    return {
      rawText: segment,
      quantity: qty,
      parsedUnit: unit,
      queryName: name
    };
  }

  // =========================================================================
  // FUZZY MATCHING COM BANCO DE ALIMENTOS (TOLERANTE A ERROS DE DIGITAÇÃO)
  // =========================================================================

  function levenshtein(a, b) {
    if (a === b) return 0;
    const al = a.length;
    const bl = b.length;
    if (al === 0) return bl;
    if (bl === 0) return al;

    const dp = Array.from({ length: al + 1 }, () => new Array(bl + 1).fill(0));
    for (let i = 0; i <= al; i++) dp[i][0] = i;
    for (let j = 0; j <= bl; j++) dp[0][j] = j;

    for (let i = 1; i <= al; i++) {
      for (let j = 1; j <= bl; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + cost
        );
      }
    }
    return dp[al][bl];
  }

  function tokenizeFoodName(str) {
    const norm = normalizeText(str).replace(/[^a-z0-9\s]/g, ' ');
    return norm
      .split(/\s+/)
      .filter((t) => t.length > 0 && !STOPWORDS.has(t))
      .map((t) => TOKEN_ALIASES[t] || t);
  }

  function tokenSimilarity(qt, ct) {
    if (qt === ct) return 1.0;
    if (qt.length >= 3 && ct.startsWith(qt)) return 0.9;
    if (ct.length >= 3 && qt.startsWith(ct)) return 0.88;

    const dist = levenshtein(qt, ct);
    const maxLen = Math.max(qt.length, ct.length);
    if (maxLen <= 3) return dist === 0 ? 1.0 : 0;
    if (dist === 1 && maxLen >= 4) return 0.86;
    if (dist === 2 && maxLen >= 7) return 0.78;
    const ratio = 1 - (dist / maxLen);
    return ratio >= 0.72 ? ratio * 0.85 : 0;
  }

  function detectRequestedPreparation(qTokens) {
    const set = new Set(qTokens);
    if (set.has('cru') || set.has('crua') || set.has('crus') || set.has('cruas')) return 'cru';
    if (set.has('cozido') || set.has('cozida')) return 'cozido';
    if (set.has('grelhado') || set.has('grelhada')) return 'grelhado';
    if (set.has('assado') || set.has('assada')) return 'assado';
    if (set.has('frito') || set.has('frita')) return 'frito';
    if (set.has('refogado') || set.has('refogada')) return 'refogado';
    if (set.has('torrado') || set.has('torrada')) return 'torrado';
    return null;
  }

  /**
   * Motor de pesquisa inteligente para o catálogo unificado (597 TACO + Manuais + API):
   * - Aceita variações de escrita, ordem invertida ("peito de frango grelhado" vs "Frango, peito, grelhado") e erros leves.
   * - Separa alimentos crus de alimentos preparados (nunca mistura cru com preparo pronto!).
   * - Suporta filtro por preparo/fonte: 'all' | 'prepared' | 'raw' | 'packaged' | 'manual'.
   */
  function searchFoodCatalog(query, foods, options = {}) {
    const rawQ = String(query || '').trim();
    const filterMode = options.filter || 'all';
    const limit = options.limit || 25;

    const passesFilter = (f) => {
      if (filterMode === 'raw') return f.preparation === 'cru';
      if (filterMode === 'prepared') return Boolean(f.preparation && f.preparation !== 'cru');
      if (filterMode === 'packaged') return f.sourceType === 'api_openfoodfacts' || f.sourceType === 'api_usda' || Boolean(f.barcode);
      if (filterMode === 'manual') return f.sourceType === 'manual';
      return true;
    };

    const pool = foods.filter(passesFilter);
    if (!rawQ) {
      // Sem consulta: mostra primeiro manuais/API do usuário e principais preparados
      return pool.slice(0, limit);
    }

    // Busca exata por código de barras se a consulta for numérica (8-14 dígitos)
    const digitsOnly = rawQ.replace(/\D/g, '');
    if (digitsOnly.length >= 8 && digitsOnly.length <= 14 && /^\d+$/.test(rawQ.replace(/\s+/g, ''))) {
      const bcMatches = pool.filter((f) => f.barcode && String(f.barcode).trim() === digitsOnly);
      if (bcMatches.length > 0) return bcMatches;
    }

    const qNorm = normalizeText(rawQ);
    const qTokens = tokenizeFoodName(rawQ);
    if (qTokens.length === 0) return pool.slice(0, limit);

    const requestedPrep = detectRequestedPreparation(qTokens);
    const scored = [];

    for (const food of pool) {
      const fNorm = normalizeText(food.name);
      const brandNorm = food.brand ? normalizeText(food.brand) : '';
      const fTokens = tokenizeFoodName(`${food.name} ${food.brand || ''}`);
      if (fTokens.length === 0) continue;

      let score = 0;
      if (fNorm === qNorm) {
        score = 1.25;
      } else {
        let qScoreSum = 0;
        let matchedCount = 0;
        for (const qt of qTokens) {
          let bestTok = 0;
          for (const ft of fTokens) {
            const sim = tokenSimilarity(qt, ft);
            if (sim > bestTok) bestTok = sim;
          }
          qScoreSum += bestTok;
          if (bestTok >= 0.72) matchedCount++;
        }

        if (matchedCount === 0) continue;
        // Para consultas com 2+ palavras, exige cobertura razoável
        if (qTokens.length >= 2 && matchedCount < Math.ceil(qTokens.length * 0.6)) continue;

        const coverage = qScoreSum / qTokens.length;
        const precision = matchedCount / Math.max(1, fTokens.length);
        score = (coverage * 0.76) + (precision * 0.24);

        if (fNorm.includes(qNorm) || (brandNorm && brandNorm.includes(qNorm))) {
          score += 0.14;
        }
      }

      // Separação rigorosa entre alimentos crus e preparados:
      if (requestedPrep) {
        if (food.preparation === requestedPrep) {
          score += 0.22;
        } else if (requestedPrep === 'cru' && food.preparation && food.preparation !== 'cru') {
          score -= 0.45; // usuário pediu cru -> derruba preparados
        } else if (requestedPrep !== 'cru' && food.preparation === 'cru') {
          score -= 0.45; // usuário pediu cozido/grelhado/assado/frito -> derruba crus!
        }
      } else {
        // Sem especificação de preparo: alimentos preparados prontos para consumo sobem acima de crus
        if (food.preparation && food.preparation !== 'cru') score += 0.08;
        if (food.preparation === 'cru') score -= 0.12;
      }

      // Pequena preferência por itens cadastrados/usados pelo próprio usuário em caso de empate
      if (food.sourceType === 'manual' || food.sourceType === 'api_openfoodfacts') {
        score += 0.04;
      }

      if (score >= 0.48) {
        scored.push({ food, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.food);
  }

  function matchFoodInBank(queryName, parsedUnit, foods) {
    const qNorm = normalizeText(queryName);
    const qTokens = tokenizeFoodName(queryName);
    if (qTokens.length === 0) return { food: null, score: 0, unitWarning: false };

    const requestedPrep = detectRequestedPreparation(qTokens);
    let bestFood = null;
    let bestScore = 0;

    for (const food of foods) {
      const fNorm = normalizeText(food.name);
      if (fNorm === qNorm) {
        return {
          food,
          score: 1.0,
          unitWarning: Boolean(parsedUnit && parsedUnit !== food.unit)
        };
      }

      const fTokens = tokenizeFoodName(food.name);
      if (fTokens.length === 0) continue;

      let qScoreSum = 0;
      let matchedTokensCount = 0;
      for (const qt of qTokens) {
        let bestTok = 0;
        for (const ft of fTokens) {
          const sim = tokenSimilarity(qt, ft);
          if (sim > bestTok) bestTok = sim;
        }
        qScoreSum += bestTok;
        if (bestTok >= 0.7) matchedTokensCount++;
      }

      if (matchedTokensCount === 0) continue;
      if (qTokens.length >= 2 && matchedTokensCount < Math.ceil(qTokens.length * 0.5)) continue;

      const queryCoverage = qScoreSum / qTokens.length;
      const candidatePrecision = matchedTokensCount / fTokens.length;

      let unitBonus = 0;
      if (parsedUnit && parsedUnit === food.unit) unitBonus = 0.06;
      else if (parsedUnit && parsedUnit !== food.unit) unitBonus = -0.04;

      // Não mistura cru com preparado no parser automático
      let prepAdjust = 0;
      if (requestedPrep) {
        if (food.preparation === requestedPrep) prepAdjust = 0.14;
        else if (requestedPrep !== 'cru' && food.preparation === 'cru') prepAdjust = -0.35;
        else if (requestedPrep === 'cru' && food.preparation && food.preparation !== 'cru') prepAdjust = -0.35;
      } else {
        if (food.preparation && food.preparation !== 'cru') prepAdjust = 0.04;
        if (food.preparation === 'cru') prepAdjust = -0.08;
      }

      const score = (queryCoverage * 0.78) + (candidatePrecision * 0.22) + unitBonus + prepAdjust;

      if (score > bestScore) {
        bestScore = score;
        bestFood = food;
      }
    }

    if (bestFood && bestScore >= 0.58) {
      return {
        food: bestFood,
        score: Number(bestScore.toFixed(3)),
        unitWarning: Boolean(parsedUnit && parsedUnit !== bestFood.unit)
      };
    }

    return { food: null, score: bestScore, unitWarning: false };
  }

  // =========================================================================
  // PARSER PRINCIPAL DE BLOCO DE TEXTO
  // =========================================================================

  function parseMealText(rawText, options = {}) {
    const defaultDate = options.defaultDate || global.NutriData.getTodayISO();
    const defaultYear = Number(defaultDate.slice(0, 4)) || new Date().getFullYear();
    const foods = Array.isArray(options.foods) ? options.foods : [];

    const lines = String(rawText || '').split(/\r?\n/);

    let currentDate = defaultDate;
    let currentMeal = null;
    const meals = [];
    const waterEntries = [];

    const ensureMeal = (time = '12:00') => {
      const category = classifyCategoryByTime(time);
      const meal = {
        tempId: generateId('pmeal'),
        date: currentDate,
        time,
        category,
        items: []
      };
      meals.push(meal);
      currentMeal = meal;
      return meal;
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (isSeparatorLine(line)) continue;

      // 1. Data? (ex.: DIA 11/12)
      const parsedDate = parseDateLine(line, defaultYear);
      if (parsedDate) {
        currentDate = parsedDate;
        currentMeal = null;
        continue;
      }

      // 2. Água? (ex.: 3L ÁGUA)
      const waterMl = parseWaterLine(line);
      if (waterMl !== null) {
        waterEntries.push({
          tempId: generateId('pwat'),
          date: currentDate,
          ml: waterMl
        });
        continue;
      }

      // 3. Horário? (ex.: 8:30hr, 11:40hr, 13:15)
      const parsedTime = parseTimeLine(line);
      if (parsedTime) {
        ensureMeal(parsedTime);
        continue;
      }

      // 4. Itens alimentares
      if (!currentMeal) {
        const now = new Date();
        const fallbackTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        ensureMeal(fallbackTime);
      }

      const segments = splitCompoundFoodLine(line);
      for (const seg of segments) {
        const parsed = parseFoodSegment(seg);
        if (!parsed) continue;

        const match = matchFoodInBank(parsed.queryName, parsed.parsedUnit, foods);
        const food = match.food;

        // Se a quantidade não veio explícita e casou com um alimento, usa a porção de referência dele
        const finalQty = parsed.parsedUnit === null && food ? food.refQty : parsed.quantity;
        const nutrients = food
          ? Calc.calculateItemNutrients(food, finalQty)
          : { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sodium: null };

        currentMeal.items.push({
          tempId: generateId('pitem'),
          rawText: parsed.rawText,
          queryName: parsed.queryName,
          quantity: finalQty,
          parsedUnit: parsed.parsedUnit || (food ? food.unit : 'g'),
          foodId: food ? food.id : null,
          matchedFood: food || null,
          matchScore: match.score,
          unitWarning: match.unitWarning,
          nutrients
        });
      }
    }

    // Remove blocos de horário vazios
    const validMeals = meals.filter((m) => m.items.length > 0);
    validMeals.forEach((m) => {
      m.totals = Calc.sumNutrients(m.items);
    });

    const allItems = validMeals.flatMap((m) => m.items);
    const unmatchedCount = allItems.filter((it) => !it.matchedFood).length;
    const unitWarningCount = allItems.filter((it) => it.matchedFood && it.unitWarning).length;
    const grandTotals = Calc.sumNutrients(validMeals.map((m) => m.totals));

    return {
      meals: validMeals,
      waterEntries,
      unmatchedCount,
      unitWarningCount,
      grandTotals
    };
  }

  global.NutriParser = {
    classifyCategoryByTime,
    parseMealText,
    matchFoodInBank,
    searchFoodCatalog
  };
})(window);
