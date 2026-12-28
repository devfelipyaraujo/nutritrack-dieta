/**
 * NutriTrack Pro — Camada de Dados, Anamnese, Cálculos Metabólicos e Persistência
 * Arquitetura preparada para uso 100% local (localStorage) por qualquer usuário/dispositivo,
 * iniciando em branco com anamnese guiada na primeira visita e pronta para futura nuvem.
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'nutritrack_pro_db_v2';
  const SCHEMA_VERSION = 2;

  // =========================================================================
  // UTILITÁRIOS DE DATA E FORMATAÇÃO (PT-BR)
  // =========================================================================

  function toISODate(date) {
    const d = date instanceof Date ? date : new Date(date);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getTodayISO() {
    return toISODate(new Date());
  }

  function shiftISODate(iso, deltaDays) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    return toISODate(dt);
  }

  function parseISODate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function formatDateBR(iso, withWeekday = false) {
    if (!iso) return '—';
    const dt = parseISODate(iso);
    const opts = withWeekday
      ? { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }
      : { day: '2-digit', month: '2-digit', year: 'numeric' };
    return dt.toLocaleDateString('pt-BR', opts);
  }

  function formatNumber(val, decimals = 1) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
    let num = Number(val);
    if (Math.abs(num) < 0.05 && decimals <= 1) num = 0;
    if (Object.is(num, -0)) num = 0;
    return num.toLocaleString('pt-BR', {
      minimumFractionDigits: decimals === 0 ? 0 : (Number.isInteger(num) ? 0 : Math.min(decimals, 1)),
      maximumFractionDigits: decimals
    });
  }

  function formatInt(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
    return Math.round(Number(val)).toLocaleString('pt-BR');
  }

  function normalizeText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function generateId(prefix = 'id') {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return `${prefix}_${global.crypto.randomUUID().slice(0, 12)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Converte pace em formato "6:30", "6.5" ou "6,5" para minutos decimais por km (ex.: 6.5)
   */
  function parsePaceToMinutes(paceVal) {
    if (paceVal === null || paceVal === undefined || paceVal === '') return null;
    const str = String(paceVal).trim().replace(',', '.');
    if (str.includes(':')) {
      const [mStr, sStr] = str.split(':');
      const m = Number(mStr);
      const s = Number(sStr || 0);
      if (Number.isFinite(m) && Number.isFinite(s) && m >= 1 && m <= 60 && s >= 0 && s < 60) {
        return Number((m + (s / 60)).toFixed(4));
      }
      return null;
    }
    const n = Number(str);
    return Number.isFinite(n) && n >= 1 && n <= 60 ? Number(n.toFixed(4)) : null;
  }

  function formatPaceDisplay(paceVal) {
    const mins = parsePaceToMinutes(paceVal);
    if (mins === null) return '—';
    const m = Math.floor(mins);
    const s = Math.round((mins - m) * 60);
    if (s === 60) return `${m + 1}:00 min/km`;
    return `${m}:${String(s).padStart(2, '0')} min/km`;
  }

  // =========================================================================
  // MOTOR DE CÁLCULO NUTRICIONAL, METABÓLICO E HIDRATAÇÃO
  // =========================================================================

  const Calc = {
    roundPrecision(value, decimals = 4) {
      if (value === null || value === undefined || Number.isNaN(Number(value))) return null;
      const factor = Math.pow(10, decimals);
      return Math.round(Number(value) * factor) / factor;
    },

    calculateItemNutrients(food, quantity) {
      const qty = Number(quantity) || 0;
      const refQty = Number(food.refQty) || 100;
      if (qty <= 0 || refQty <= 0) {
        return { calories: 0, protein: 0, carbs: 0, fat: 0, saturatedFat: null, fiber: null, sodium: null };
      }
      const ratio = qty / refQty;
      // Preserva rigorosamente `null` para dados ausentes, distinguindo-os de `0` real
      const calcField = (v, nullable = true) => {
        if (v === null || v === undefined || v === '') return nullable ? null : 0;
        const n = Number(v);
        if (!Number.isFinite(n)) return nullable ? null : 0;
        return this.roundPrecision(n * ratio, 4);
      };
      return {
        calories: calcField(food.calories, false),
        protein: calcField(food.protein, false),
        carbs: calcField(food.carbs, false),
        fat: calcField(food.fat, false),
        saturatedFat: calcField(food.saturatedFat, true),
        fiber: calcField(food.fiber, true),
        sodium: calcField(food.sodium, true)
      };
    },

    sumNutrients(items) {
      let calories = 0;
      let protein = 0;
      let carbs = 0;
      let fat = 0;
      let saturatedFat = 0;
      let hasSaturatedFat = false;
      let fiber = 0;
      let hasFiber = false;
      let sodium = 0;
      let hasSodium = false;

      for (const item of items) {
        const n = item.nutrients || item;
        calories += Number(n.calories) || 0;
        protein += Number(n.protein) || 0;
        carbs += Number(n.carbs) || 0;
        fat += Number(n.fat) || 0;
        if (n.saturatedFat !== null && n.saturatedFat !== undefined && !Number.isNaN(Number(n.saturatedFat))) {
          saturatedFat += Number(n.saturatedFat);
          hasSaturatedFat = true;
        }
        if (n.fiber !== null && n.fiber !== undefined && !Number.isNaN(Number(n.fiber))) {
          fiber += Number(n.fiber);
          hasFiber = true;
        }
        if (n.sodium !== null && n.sodium !== undefined && !Number.isNaN(Number(n.sodium))) {
          sodium += Number(n.sodium);
          hasSodium = true;
        }
      }

      return {
        calories: this.roundPrecision(calories, 2),
        protein: this.roundPrecision(protein, 2),
        carbs: this.roundPrecision(carbs, 2),
        fat: this.roundPrecision(fat, 2),
        saturatedFat: hasSaturatedFat ? this.roundPrecision(saturatedFat, 2) : null,
        fiber: hasFiber ? this.roundPrecision(fiber, 2) : 0,
        sodium: hasSodium ? this.roundPrecision(sodium, 1) : null
      };
    },

    /**
     * Classificação oficial do IMC (OMS)
     */
    calculateBMI(weightKg, heightCm) {
      const w = Number(weightKg);
      const h = Number(heightCm);
      if (!w || !h || w <= 0 || h <= 0) return { bmi: null, classification: '' };
      const hm = h > 3 ? h / 100 : h;
      const bmi = Number((w / (hm * hm)).toFixed(2));
      let classification = 'Peso normal';
      if (bmi < 18.5) classification = 'Abaixo do peso';
      else if (bmi < 25) classification = 'Peso normal (Eutrofia)';
      else if (bmi < 30) classification = 'Sobrepeso';
      else if (bmi < 35) classification = 'Obesidade grau I';
      else if (bmi < 40) classification = 'Obesidade grau II';
      else classification = 'Obesidade grau III';
      return { bmi, classification };
    },

    /**
     * Equação de Mifflin-St Jeor para Metabolismo Basal (TMB)
     */
    estimateBMR({ sex, weight, height, age }) {
      const w = Number(weight) || 70;
      const h = Number(height) || 170;
      const a = Number(age) || 30;
      const base = (10 * w) + (6.25 * h) - (5 * a);
      return Math.round(sex === 'female' ? base - 161 : base + 5);
    },

    /**
     * Gasto adicional detalhado de musculação (líquido acima do repouso)
     * Baseado em ~4,0 kcal líquidas/kg/hora de musculação moderada-intensa.
     */
    estimateStrengthSessionKcal(profile) {
      const w = Number(profile.weight) || 70;
      const mins = Math.max(0, Number(profile.strengthDurationMin) || 0);
      if (mins <= 0) return 0;
      return Math.round(4.0 * w * (mins / 60));
    },

    /**
     * Gasto adicional detalhado de corrida/cardio (líquido acima do repouso)
     * Usa distância (km), peso (kg) e fator de intensidade ajustado pelo pace (min/km).
     */
    /**
     * Resolve automaticamente o 3º valor da tríade de cardio (Distância km, Ritmo min/km, Tempo s)
     * quando quaisquer 2 campos válidos são informados.
     */
    solveCardioTriad({ distanceKm = 0, pace = '', durationSec = 0, editedOrder = [] } = {}) {
      const dist = Math.max(0, Number(String(distanceKm ?? 0).replace(',', '.')) || 0);
      const paceMin = parsePaceToMinutes(pace);
      const dur = Math.max(0, Math.round(Number(durationSec) || 0));

      const fmtPace = (mins) => {
        if (!Number.isFinite(mins) || mins <= 0) return '';
        const totalSec = Math.max(1, Math.round(mins * 60));
        const pm = Math.floor(totalSec / 60);
        const ps = totalSec % 60;
        return `${pm}:${String(ps).padStart(2, '0')}`;
      };
      const fmtDur = (sec) => {
        const s = Math.max(0, Math.round(sec));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const rem = s % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
        return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
      };

      const order = Array.isArray(editedOrder) ? editedOrder.filter((k) => k === 'dist' || k === 'pace' || k === 'dur') : [];
      const recentTwo = order.slice(-2);
      let target = null;
      if (recentTwo.length >= 2) {
        target = ['dist', 'pace', 'dur'].find((k) => !recentTwo.includes(k)) || null;
      } else {
        const hasDist = dist > 0;
        const hasPace = paceMin !== null && paceMin > 0;
        const hasDur = dur > 0;
        if (hasDist && hasPace && !hasDur) target = 'dur';
        else if (hasDist && hasDur && !hasPace) target = 'pace';
        else if (hasPace && hasDur && !hasDist) target = 'dist';
      }

      if (target === 'dur' && dist > 0 && paceMin !== null && paceMin > 0) {
        const calcDur = Math.max(1, Math.round(dist * paceMin * 60));
        return { computedField: 'dur', distanceKm: dist, pace: fmtPace(paceMin), durationSec: calcDur, durationText: fmtDur(calcDur) };
      }
      if (target === 'pace' && dist > 0 && dur > 0) {
        const calcPaceMin = (dur / 60) / dist;
        if (calcPaceMin >= 1 && calcPaceMin <= 60) {
          return { computedField: 'pace', distanceKm: dist, pace: fmtPace(calcPaceMin), durationSec: dur, durationText: fmtDur(dur) };
        }
      }
      if (target === 'dist' && paceMin !== null && paceMin > 0 && dur > 0) {
        const calcDist = Number(((dur / 60) / paceMin).toFixed(2));
        if (calcDist > 0) {
          return { computedField: 'dist', distanceKm: calcDist, pace: fmtPace(paceMin), durationSec: dur, durationText: fmtDur(dur) };
        }
      }
      return {
        computedField: null,
        distanceKm: dist,
        pace: paceMin !== null ? fmtPace(paceMin) : String(pace || '').trim(),
        durationSec: dur,
        durationText: dur > 0 ? fmtDur(dur) : ''
      };
    },

    estimateTreadmillAcsmKcal({ weightKg, speedKmh, inclinePct = 0, durationMin, activityType = 'caminhada' }) {
      const w = Math.max(20, Number(weightKg) || 75);
      const spd = Math.max(0, Number(speedKmh) || 0);
      const dur = Math.max(0, Number(durationMin) || 0);
      const incPct = Math.min(30, Math.max(0, Number(inclinePct) || 0));
      if (spd <= 0 || dur <= 0) {
        return {
          calories: 0,
          vo2: 0,
          kcalPerMin: 0,
          speedKmh: spd,
          inclinePct: incPct,
          weightKg: Number(w.toFixed(1)),
          method: activityType === 'corrida' ? 'acsm_treadmill_run' : 'acsm_treadmill_walk',
          lowReliability: false,
          reliabilityWarning: null
        };
      }

      const vMetersPerMin = (spd * 1000) / 60;
      const inclineDec = incPct / 100;
      const isRun = activityType === 'corrida';
      const vo2 = isRun
        ? (0.2 * vMetersPerMin) + (0.9 * vMetersPerMin * inclineDec) + 3.5
        : (0.1 * vMetersPerMin) + (1.8 * vMetersPerMin * inclineDec) + 3.5;

      const kcalPerMin = ((vo2 * w) / 1000) * 5;
      const calories = Math.round(kcalPerMin * dur);

      let lowReliability = false;
      let reliabilityWarning = null;
      if (!isRun && (spd < 3.0 || spd > 6.5)) {
        lowReliability = true;
        reliabilityWarning = 'Velocidade fora da faixa ideal da equação ACSM para caminhada (3,0–6,5 km/h) — estimativa de menor confiabilidade.';
      } else if (isRun && spd < 8.0) {
        lowReliability = true;
        reliabilityWarning = 'Velocidade abaixo da faixa ideal da equação ACSM para corrida (≥ 8,0 km/h) — estimativa de menor confiabilidade.';
      }

      return {
        calories,
        vo2: Number(vo2.toFixed(2)),
        kcalPerMin: Number(kcalPerMin.toFixed(2)),
        speedKmh: Number(spd.toFixed(2)),
        inclinePct: Number(incPct.toFixed(1)),
        weightKg: Number(w.toFixed(1)),
        method: isRun ? 'acsm_treadmill_run' : 'acsm_treadmill_walk',
        lowReliability,
        reliabilityWarning
      };
    },

    estimateCardioSessionKcal(profile) {
      const w = Number(profile.weight) || 70;
      const km = Math.max(0, Number(profile.cardioDistanceKm) || 0);
      if (km <= 0) return 0;

      const paceMin = parsePaceToMinutes(profile.cardioPace);
      // Custo energético líquido por kg por km conforme ritmo:
      // Corrida forte (<5:30): ~1.04 | Moderada (5:30-7:30): ~0.98 | Trote/caminhada (>7:30): ~0.85
      let kcalPerKgKm = 0.96;
      if (paceMin !== null) {
        if (paceMin < 5.5) kcalPerKgKm = 1.04;
        else if (paceMin <= 7.5) kcalPerKgKm = 0.98;
        else if (paceMin <= 9.5) kcalPerKgKm = 0.88;
        else kcalPerKgKm = 0.78;
      }
      return Math.round(w * km * kcalPerKgKm);
    },

    /**
     * Estima GET (Gasto Energético Total diário) somando:
     *  - TMB × fator da rotina diária (NEAT)
     *  - Média diária de musculação (frequência × duração × peso)
     *  - Média diária de cardio (frequência × km × pace × peso)
     */
    estimateTDEE(profile) {
      const bmr = this.estimateBMR(profile);
      const baseMultipliers = {
        sedentary: 1.20,      // trabalho sentado
        light: 1.32,          // movimentação leve
        moderate: 1.45,       // rotina moderadamente ativa
        active: 1.58,         // rotina muito ativa
        very_active: 1.72     // trabalho físico intenso
      };
      const mult = baseMultipliers[profile.activityLevel] || 1.20;

      const strengthFreq = Math.max(0, Number(profile.strengthFrequency) || 0);
      const cardioFreq = Math.max(0, Number(profile.cardioFrequency) || 0);

      const strengthSessionKcal = strengthFreq > 0
        ? (Number(profile.strengthDurationMin) > 0 ? this.estimateStrengthSessionKcal(profile) : Math.round((Number(profile.weight) || 70) * 3.8))
        : 0;

      const cardioSessionKcal = cardioFreq > 0
        ? (Number(profile.cardioDistanceKm) > 0 ? this.estimateCardioSessionKcal(profile) : Math.round((Number(profile.weight) || 70) * 4.5))
        : 0;

      const dailyStrengthKcal = (strengthFreq * strengthSessionKcal) / 7;
      const dailyCardioKcal = (cardioFreq * cardioSessionKcal) / 7;

      return {
        bmr,
        baseDailyKcal: Math.round(bmr * mult),
        strengthSessionKcal,
        cardioSessionKcal,
        dailyStrengthKcal: Math.round(dailyStrengthKcal),
        dailyCardioKcal: Math.round(dailyCardioKcal),
        tdee: Math.round((bmr * mult) + dailyStrengthKcal + dailyCardioKcal)
      };
    },

    /**
     * Propõe ingestão diária recomendada de água (Litros) baseada em:
     *  - Peso corporal (35 ml/kg)
     *  - Reposição média diária de suor da musculação (~450 ml/h)
     *  - Reposição média diária de suor do cardio (~100 ml/km ou ajustado pelo tempo/pace)
     *  - Pequeno acréscimo em rotinas fisicamente muito ativas
     */
    estimateWaterGoalLiters(profile) {
      const w = Number(profile.weight) || 70;
      const baseMl = w * 35;

      const strengthFreq = Math.max(0, Number(profile.strengthFrequency) || 0);
      const strengthMin = Math.max(0, Number(profile.strengthDurationMin) || 0);
      const strengthWaterDailyMl = (strengthFreq * (strengthMin / 60) * 450) / 7;

      const cardioFreq = Math.max(0, Number(profile.cardioFrequency) || 0);
      const cardioKm = Math.max(0, Number(profile.cardioDistanceKm) || 0);
      const paceMin = parsePaceToMinutes(profile.cardioPace) || 6.5;
      const cardioHoursPerSession = (cardioKm * paceMin) / 60;
      const cardioWaterDailyMl = (cardioFreq * Math.max(cardioKm * 90, cardioHoursPerSession * 650)) / 7;

      const activityExtraMl = (profile.activityLevel === 'active' || profile.activityLevel === 'very_active') ? 300 : 0;

      const totalLiters = (baseMl + strengthWaterDailyMl + cardioWaterDailyMl + activityExtraMl) / 1000;
      return Number(Math.max(1.8, Math.min(5.5, totalLiters)).toFixed(1));
    },

    /**
     * Sugere estimativas e metas completas a partir da anamnese
     * (evita déficits extremos; nunca sugere meta automática abaixo da TMB).
     */
    suggestGoals(profile) {
      const energy = this.estimateTDEE(profile);
      const { bmr, tdee } = energy;
      const weight = Number(profile.weight) || 70;

      let caloriesGoal = tdee;
      let proteinPerKg = 2.0;

      switch (profile.goal) {
        case 'cut_preserve':
          caloriesGoal = Math.max(bmr, Math.round(tdee - 500));
          proteinPerKg = 2.0;
          break;
        case 'cut':
          caloriesGoal = Math.max(bmr, Math.round(tdee - 450));
          proteinPerKg = 1.9;
          break;
        case 'maintenance':
          caloriesGoal = tdee;
          proteinPerKg = 1.8;
          break;
        case 'bulk':
          caloriesGoal = Math.round(tdee + 300);
          proteinPerKg = 1.9;
          break;
        default:
          caloriesGoal = Math.max(bmr, Math.round(tdee - 500));
          proteinPerKg = 2.0;
      }

      const proteinGoal = Math.round(weight * proteinPerKg);
      const fatGoal = Math.max(45, Math.round((caloriesGoal * 0.27) / 9));
      const remainingKcal = Math.max(160, caloriesGoal - (proteinGoal * 4) - (fatGoal * 9));
      const carbsGoal = Math.round(remainingKcal / 4);
      const fiberGoal = Math.max(25, Math.min(40, Math.round((caloriesGoal / 1000) * 14)));
      const waterGoalLiters = this.estimateWaterGoalLiters(profile);

      return {
        ...energy,
        caloriesGoal,
        proteinGoal,
        fatGoal,
        carbsGoal,
        fiberGoal,
        waterGoalLiters
      };
    }
  };

  // =========================================================================
  // CONSTANTES DE CATEGORIAS E METADADOS
  // =========================================================================

  const MEAL_CATEGORIES = [
    { id: 'cafe_manha', label: 'Café da manhã', defaultTime: '08:00', icon: '☀️' },
    { id: 'lanche_manha', label: 'Lanche da manhã', defaultTime: '10:30', icon: '🍎' },
    { id: 'almoco', label: 'Almoço', defaultTime: '12:30', icon: '🍽️' },
    { id: 'lanche_tarde', label: 'Lanche da tarde', defaultTime: '16:30', icon: '🥤' },
    { id: 'jantar', label: 'Jantar', defaultTime: '19:45', icon: '🌙' },
    { id: 'ceia', label: 'Ceia', defaultTime: '21:30', icon: '🥛' },
    { id: 'outros', label: 'Outros', defaultTime: '15:00', icon: '📌' }
  ];

  const FOOD_CATEGORIES = [
    'Proteínas e Carnes',
    'Ovos e Laticínios',
    'Suplementos',
    'Grãos, Pães e Massas',
    'Leguminosas',
    'Frutas',
    'Verduras e Legumes',
    'Fibras e Sementes',
    'Gorduras Boas',
    'Bebidas',
    'Lanches e Outros'
  ];

  const UNITS = ['g', 'ml', 'unidade', 'fatia', 'colher de sopa', 'colher de chá', 'concha', 'porção', 'copo', 'xícara'];

  const SOURCE_LABELS = {
    taco: 'TACO (NEPA/UNICAMP)',
    reference_taco: 'Referência TACO',
    manual: 'Cadastro Manual',
    api_openfoodfacts: 'Open Food Facts',
    api_usda: 'USDA FoodData'
  };

  const PREPARATION_LABELS = {
    cru: 'Cru / In natura',
    cozido: 'Cozido',
    grelhado: 'Grelhado',
    assado: 'Assado',
    frito: 'Frito',
    refogado: 'Refogado',
    torrado: 'Torrado'
  };

  const MEDICATION_FREQUENCIES = [
    { id: 'daily_24h', label: 'Diário — 24 em 24 horas (1× ao dia)', shortLabel: 'Diário (24/24h)', intervalHours: 24 },
    { id: 'every_12h', label: 'De 12 em 12 horas (2× ao dia)', shortLabel: '12 em 12h', intervalHours: 12 },
    { id: 'every_8h', label: 'De 8 em 8 horas (3× ao dia)', shortLabel: '8 em 8h', intervalHours: 8 },
    { id: 'every_6h', label: 'De 6 em 6 horas (4× ao dia)', shortLabel: '6 em 6h', intervalHours: 6 },
    { id: 'alternate_days', label: 'Um dia sim, um dia não (dias alternados)', shortLabel: 'Dia sim, dia não', intervalHours: 48 }
  ];

  // =========================================================================
  // BANCO UNIVERSAL DE ALIMENTOS BRASILEIROS (REFERÊNCIA TACO / PADRÃO)
  // 100% transparente por fonte e editável pelo usuário.
  // =========================================================================

  const INITIAL_FOODS = [
    {
      id: 'food_frango_grelhado',
      name: 'Peito de frango grelhado',
      category: 'Proteínas e Carnes',
      refQty: 100,
      unit: 'g',
      calories: 165,
      protein: 31,
      carbs: 0,
      fat: 3.6,
      fiber: 0,
      sodium: 65,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO / referência padrão (sem pele, grelhado)'
    },
    {
      id: 'food_frango_desfiado',
      name: 'Peito de frango cozido desfiado',
      category: 'Proteínas e Carnes',
      refQty: 100,
      unit: 'g',
      calories: 163,
      protein: 31.5,
      carbs: 0,
      fat: 3.2,
      fiber: 0,
      sodium: 60,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (peito de frango sem pele cozido)'
    },
    {
      id: 'food_tilapia_grelhada',
      name: 'Filé de tilápia grelhado',
      category: 'Proteínas e Carnes',
      refQty: 100,
      unit: 'g',
      calories: 128,
      protein: 26,
      carbs: 0,
      fat: 2.7,
      fiber: 0,
      sodium: 56,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência padrão (filé de tilápia grelhado sem óleo excessivo)'
    },
    {
      id: 'food_carne_moida',
      name: 'Carne moída (patinho cozido/refogado)',
      category: 'Proteínas e Carnes',
      refQty: 100,
      unit: 'g',
      calories: 219,
      protein: 26,
      carbs: 0,
      fat: 12,
      fiber: 0,
      sodium: 68,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (patinho bovino sem gordura, cozido/refogado)'
    },
    {
      id: 'food_frango_creme_milho',
      name: 'Frango com creme de milho',
      category: 'Proteínas e Carnes',
      refQty: 100,
      unit: 'g',
      calories: 175,
      protein: 17,
      carbs: 11,
      fat: 6.8,
      fiber: 1.2,
      sodium: 290,
      sourceType: 'manual',
      sourceDetail: 'Estimativa caseira aproximada — ajuste conforme sua receita'
    },
    {
      id: 'food_ovo_mexido',
      name: 'Ovo de galinha inteiro (mexido/cozido)',
      category: 'Ovos e Laticínios',
      refQty: 1,
      unit: 'unidade',
      calories: 78,
      protein: 6.3,
      carbs: 0.6,
      fat: 5.3,
      fiber: 0,
      sodium: 70,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência padrão (1 ovo médio ~50 g)'
    },
    {
      id: 'food_clara_ovo',
      name: 'Clara de ovo cozida/pasteurizada',
      category: 'Ovos e Laticínios',
      refQty: 100,
      unit: 'g',
      calories: 52,
      protein: 11,
      carbs: 0.7,
      fat: 0.2,
      fiber: 0,
      sodium: 166,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO / referência padrão'
    },
    {
      id: 'food_iogurte_natural',
      name: 'Iogurte natural integral',
      category: 'Ovos e Laticínios',
      refQty: 100,
      unit: 'g',
      calories: 61,
      protein: 3.5,
      carbs: 4.7,
      fat: 3.3,
      fiber: 0,
      sodium: 46,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (iogurte natural integral sem açúcar)'
    },
    {
      id: 'food_queijo_minas',
      name: 'Queijo minas frescal',
      category: 'Ovos e Laticínios',
      refQty: 100,
      unit: 'g',
      calories: 264,
      protein: 17.4,
      carbs: 3.2,
      fat: 20.2,
      fiber: 0,
      sodium: 31,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_requeijao_light',
      name: 'Requeijão cremoso light',
      category: 'Ovos e Laticínios',
      refQty: 30,
      unit: 'g',
      calories: 54,
      protein: 3.2,
      carbs: 1.5,
      fat: 3.9,
      fiber: 0,
      sodium: 145,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência média (1 colher de sopa ≈ 30 g)'
    },
    {
      id: 'food_parmesao_ralado',
      name: 'Parmesão Ralado',
      category: 'Ovos e Laticínios',
      refQty: 100,
      unit: 'g',
      calories: 433,
      protein: 33,
      carbs: 1,
      fat: 33,
      saturatedFat: 22,
      fiber: 0,
      sodium: 800,
      sourceType: 'manual',
      sourceDetail: 'Rótulo oficial do produto (Porção: 10 g = 1 colher de sopa = 43 kcal)'
    },
    {
      id: 'food_whey_concentrado',
      name: 'Whey Protein (Isolate Protein Fuse)',
      category: 'Suplementos',
      refQty: 40,
      unit: 'g',
      calories: 147,
      protein: 26,
      carbs: 8.5,
      fat: 1,
      saturatedFat: 0.5,
      fiber: 0,
      sodium: 230,
      sourceType: 'manual',
      sourceDetail: 'Rótulo oficial do produto (Porção: 40 g = 1 ½ dosador / ~23 porções por embalagem)'
    },
    {
      id: 'food_pao_frances',
      name: 'Pão francês',
      category: 'Grãos, Pães e Massas',
      refQty: 1,
      unit: 'unidade',
      calories: 150,
      protein: 4.5,
      carbs: 29,
      fat: 1.5,
      fiber: 1.2,
      sodium: 320,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (1 unidade padrão ~50 g)'
    },
    {
      id: 'food_pao_queijo',
      name: 'Pão de queijo médio',
      category: 'Lanches e Outros',
      refQty: 1,
      unit: 'unidade',
      calories: 145,
      protein: 3.2,
      carbs: 15,
      fat: 8,
      fiber: 0.3,
      sodium: 210,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência padrão (1 unidade média ~40 g assada)'
    },
    {
      id: 'food_arroz_branco',
      name: 'Arroz branco cozido',
      category: 'Grãos, Pães e Massas',
      refQty: 100,
      unit: 'g',
      calories: 128,
      protein: 2.5,
      carbs: 28.1,
      fat: 0.2,
      fiber: 1.6,
      sodium: 1,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (arroz tipo 1 cozido)'
    },
    {
      id: 'food_macarrao_pene_sem_molho',
      name: 'Macarrão Pene, sem molho',
      category: 'Grãos, Pães e Massas',
      preparation: 'cozido',
      refQty: 100,
      unit: 'g',
      calories: 151,
      protein: 5.8,
      carbs: 31,
      fat: 0.6,
      saturatedFat: 0,
      fiber: 1.7,
      sodium: 0,
      sourceType: 'manual',
      sourceDetail: 'Rótulo oficial Cristal Sêmola — 100 g pronto para o consumo (cozido, sem molho)'
    },
    {
      id: 'food_feijao_carioca',
      name: 'Feijão carioca cozido',
      category: 'Leguminosas',
      refQty: 100,
      unit: 'g',
      calories: 76,
      protein: 4.8,
      carbs: 13.6,
      fat: 0.5,
      fiber: 8.5,
      sodium: 2,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (feijão carioca cozido com caldo)'
    },
    {
      id: 'food_batata_doce',
      name: 'Batata-doce cozida',
      category: 'Grãos, Pães e Massas',
      refQty: 100,
      unit: 'g',
      calories: 77,
      protein: 0.6,
      carbs: 18.4,
      fat: 0.1,
      fiber: 2.2,
      sodium: 3,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_batata_inglesa',
      name: 'Batata inglesa cozida',
      category: 'Grãos, Pães e Massas',
      refQty: 100,
      unit: 'g',
      calories: 52,
      protein: 1.2,
      carbs: 11.9,
      fat: 0.0,
      fiber: 1.3,
      sodium: 2,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_pure_batata',
      name: 'Purê de batata caseiro',
      category: 'Grãos, Pães e Massas',
      preparation: 'cozido',
      refQty: 100,
      unit: 'g',
      calories: 88,
      protein: 1.9,
      carbs: 14.5,
      fat: 2.6,
      saturatedFat: 1.5,
      fiber: 1.4,
      sodium: 210,
      sourceType: 'manual',
      sourceDetail: 'Receita caseira padrão (batata inglesa, leite e pouca manteiga) — ajuste se sua receita variar'
    },
    {
      id: 'food_tapioca_sem_manteiga',
      name: 'Tapioca sem manteiga (pronta na frigideira)',
      category: 'Grãos, Pães e Massas',
      refQty: 100,
      unit: 'g',
      calories: 288,
      protein: 0.4,
      carbs: 71.9,
      fat: 0.0,
      saturatedFat: 0.0,
      fiber: 0.2,
      sodium: 1,
      sourceType: 'manual',
      sourceDetail: 'Referência nutricional (tapioca simples pronta na frigideira, sem manteiga/recheio)'
    },
    {
      id: 'food_tapioca',
      name: 'Goma de tapioca hidratada (sem manteiga, pesada crua)',
      category: 'Grãos, Pães e Massas',
      refQty: 100,
      unit: 'g',
      calories: 216,
      protein: 0.0,
      carbs: 54.0,
      fat: 0.0,
      saturatedFat: 0.0,
      fiber: 0.0,
      sodium: 0,
      sourceType: 'manual',
      sourceDetail: 'Rótulo oficial do produto (Porção: 69 g = 4 colheres de sopa = 148 kcal | 100 g = 216 kcal)'
    },
    {
      id: 'food_aveia_flocos',
      name: 'Aveia em flocos',
      category: 'Fibras e Sementes',
      refQty: 100,
      unit: 'g',
      calories: 394,
      protein: 13.9,
      carbs: 66.6,
      fat: 8.5,
      fiber: 9.1,
      sodium: 5,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_psyllium',
      name: 'Psyllium em flocos/pó',
      category: 'Fibras e Sementes',
      refQty: 10,
      unit: 'g',
      calories: 20,
      protein: 0.2,
      carbs: 8.5,
      fat: 0,
      fiber: 8.0,
      sodium: 5,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência nutricional padrão (casca de psyllium — 1 colher de sopa ≈ 10 g)'
    },
    {
      id: 'food_chia',
      name: 'Semente de chia',
      category: 'Fibras e Sementes',
      refQty: 15,
      unit: 'g',
      calories: 73,
      protein: 2.5,
      carbs: 6.3,
      fat: 4.6,
      fiber: 5.1,
      sodium: 2,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência padrão (1 colher de sopa ≈ 15 g)'
    },
    {
      id: 'food_banana_prata',
      name: 'Banana prata',
      category: 'Frutas',
      refQty: 1,
      unit: 'unidade',
      calories: 89,
      protein: 1.1,
      carbs: 23,
      fat: 0.3,
      fiber: 2.0,
      sodium: 1,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (1 unidade média ~90 g)'
    },
    {
      id: 'food_kiwi',
      name: 'Kiwi cru',
      category: 'Frutas',
      refQty: 1,
      unit: 'unidade',
      calories: 46,
      protein: 0.9,
      carbs: 11,
      fat: 0.4,
      fiber: 2.3,
      sodium: 2,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (1 unidade média ~75 g)'
    },
    {
      id: 'food_mamao_papaia',
      name: 'Mamão papaia',
      category: 'Frutas',
      refQty: 100,
      unit: 'g',
      calories: 40,
      protein: 0.5,
      carbs: 10.4,
      fat: 0.1,
      fiber: 1.0,
      sodium: 2,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_manga_tommy',
      name: 'Manga Tommy',
      category: 'Frutas',
      refQty: 100,
      unit: 'g',
      calories: 51,
      protein: 0.9,
      carbs: 12.8,
      fat: 0.2,
      fiber: 2.1,
      sodium: 1,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (manga Tommy Atkins crua)'
    },
    {
      id: 'food_maca_fuji',
      name: 'Maçã crua',
      category: 'Frutas',
      refQty: 100,
      unit: 'g',
      calories: 56,
      protein: 0.3,
      carbs: 15.2,
      fat: 0.0,
      fiber: 1.3,
      sodium: 0,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (maçã Fuji com casca crua)'
    },
    {
      id: 'food_morango',
      name: 'Morango cru',
      category: 'Frutas',
      refQty: 100,
      unit: 'g',
      calories: 30,
      protein: 0.9,
      carbs: 6.8,
      fat: 0.3,
      fiber: 1.7,
      sodium: 1,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_melancia',
      name: 'Melancia crua',
      category: 'Frutas',
      refQty: 100,
      unit: 'g',
      calories: 33,
      protein: 0.9,
      carbs: 8.1,
      fat: 0.0,
      fiber: 0.1,
      sodium: 1,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_laranja',
      name: 'Laranja pera',
      category: 'Frutas',
      refQty: 100,
      unit: 'g',
      calories: 37,
      protein: 1.0,
      carbs: 8.9,
      fat: 0.1,
      fiber: 0.8,
      sodium: 0,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_ameixa_seca',
      name: 'Ameixa seca',
      category: 'Frutas',
      refQty: 100,
      unit: 'g',
      calories: 240,
      protein: 2.2,
      carbs: 63.9,
      fat: 0.4,
      fiber: 7.1,
      sodium: 2,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência nutricional padrão (ameixa seca sem caroço)'
    },
    {
      id: 'food_abacate',
      name: 'Abacate',
      category: 'Gorduras Boas',
      refQty: 100,
      unit: 'g',
      calories: 96,
      protein: 1.2,
      carbs: 6.0,
      fat: 8.4,
      fiber: 6.3,
      sodium: 2,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (abacate cru)'
    },
    {
      id: 'food_acai_polpa',
      name: 'Açaí (tigela/creme pronto)',
      category: 'Frutas',
      refQty: 100,
      unit: 'ml',
      calories: 110,
      protein: 1.2,
      carbs: 18,
      fat: 3.5,
      fiber: 2.0,
      sodium: 15,
      sourceType: 'manual',
      sourceDetail: 'Estimativa média para açaí comercial com xarope — ajuste conforme o rótulo'
    },
    {
      id: 'food_abobora_cozida',
      name: 'Abóbora cabotiá cozida',
      category: 'Verduras e Legumes',
      refQty: 100,
      unit: 'g',
      calories: 48,
      protein: 1.4,
      carbs: 10.8,
      fat: 0.7,
      fiber: 2.5,
      sodium: 1,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_tomate_pepino',
      name: 'Salada de tomate com pepino',
      category: 'Verduras e Legumes',
      refQty: 100,
      unit: 'g',
      calories: 15,
      protein: 0.8,
      carbs: 3.0,
      fat: 0.1,
      fiber: 1.1,
      sodium: 3,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (média 50% tomate + 50% pepino cru)'
    },
    {
      id: 'food_cenoura_pepino',
      name: 'Salada de cenoura com pepino',
      category: 'Verduras e Legumes',
      refQty: 100,
      unit: 'g',
      calories: 22,
      protein: 0.9,
      carbs: 4.8,
      fat: 0.1,
      fiber: 2.1,
      sodium: 18,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (média 50% cenoura + 50% pepino cru)'
    },
    {
      id: 'food_brocolis_cozido',
      name: 'Brócolis cozido',
      category: 'Verduras e Legumes',
      refQty: 100,
      unit: 'g',
      calories: 25,
      protein: 2.1,
      carbs: 4.4,
      fat: 0.5,
      fiber: 3.4,
      sodium: 11,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO'
    },
    {
      id: 'food_azeite',
      name: 'Azeite de oliva extra virgem',
      category: 'Gorduras Boas',
      refQty: 10,
      unit: 'ml',
      calories: 88,
      protein: 0,
      carbs: 0,
      fat: 10,
      fiber: 0,
      sodium: 0,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (~1 colher de sopa rasa = 10 ml)'
    },
    {
      id: 'food_pipoca',
      name: 'Pipoca estourada (com pouco óleo)',
      category: 'Lanches e Outros',
      refQty: 50,
      unit: 'g',
      calories: 220,
      protein: 5.5,
      carbs: 34,
      fat: 7.0,
      fiber: 6.5,
      sodium: 250,
      sourceType: 'reference_taco',
      sourceDetail: 'Estimativa aproximada (~1 tigela média = 50 g estourada)'
    },
    {
      id: 'food_cafe_sem_acucar',
      name: 'Café preto sem açúcar',
      category: 'Bebidas',
      refQty: 100,
      unit: 'ml',
      calories: 2,
      protein: 0.1,
      carbs: 0.3,
      fat: 0,
      fiber: 0,
      sodium: 2,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (infusão de café sem açúcar)'
    },
    {
      id: 'food_coca_zero',
      name: 'Coca-Cola Zero (Sem Açúcar)',
      brand: 'Coca-Cola',
      barcode: '7894900701517',
      category: 'Bebidas',
      refQty: 100,
      unit: 'ml',
      servingGrams: 200,
      servingLabel: '1 copo (200 ml)',
      calories: 0,
      protein: 0,
      carbs: 0,
      fat: 0,
      saturatedFat: 0,
      fiber: 0,
      sodium: 14,
      aliases: ['coca zero', 'coca-cola zero', 'coca cola zero', 'coca sem acucar', 'coca-cola sem acucar', 'refrigerante zero'],
      sourceType: 'manual',
      sourceDetail: 'Rótulo oficial Coca-Cola Brasil (0 kcal · 14 mg sódio/100 ml · 1 copo = 200 ml / 28 mg sódio)'
    },
    {
      id: 'food_monster_zero',
      name: 'Monster Zero',
      brand: 'Monster Energy',
      category: 'Bebidas',
      refQty: 100,
      unit: 'ml',
      servingGrams: 473,
      servingLabel: '1 lata (473 ml)',
      calories: 3,
      protein: 0,
      carbs: 1.4,
      fat: 0,
      saturatedFat: 0,
      fiber: 0,
      sodium: 78,
      aliases: ['monster zero', 'monster energy zero', 'monster sem acucar', 'monster zero sugar', 'energetico zero'],
      sourceType: 'manual',
      sourceDetail: 'Rótulo oficial Monster Energy Zero (3 kcal e 1,4 g carb / 100 ml · 0 g açúcares · 78 mg sódio · 30 mg cafeína · 400 mg taurina / 100 ml)'
    },
    {
      id: 'food_pao_hamburguer',
      name: 'Pão de hambúrguer',
      category: 'Grãos, Pães e Massas',
      refQty: 1,
      unit: 'unidade',
      calories: 165,
      protein: 5.2,
      carbs: 30.5,
      fat: 2.4,
      fiber: 1.3,
      sodium: 290,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência padrão (1 unidade ≈ 60 g)'
    },
    {
      id: 'food_hamburguer_patinho',
      name: 'Hambúrguer de patinho grelhado',
      category: 'Proteínas e Carnes',
      refQty: 100,
      unit: 'g',
      calories: 219,
      protein: 35.9,
      carbs: 0,
      fat: 7.3,
      fiber: 0,
      sodium: 60,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (patinho bovino sem gordura grelhado)'
    },
    {
      id: 'food_choripan_costela',
      name: 'Choripan de Costela (com batatas fritas)',
      category: 'Lanches e Outros',
      preparation: 'pronto',
      refQty: 1,
      unit: 'unidade',
      calories: 1090,
      protein: 45,
      carbs: 100,
      fat: 55,
      fiber: 4,
      sodium: 1200,
      aliases: ['choripan', 'choripan de costela', 'choripan costela', 'lanche de costela', 'baguete de costela'],
      sourceType: 'manual',
      sourceDetail: 'Estimativa nutricional (mini baguete na chapa, costela desfiada, creme de cheddar, vinagrete e batatas fritas)'
    },
    {
      id: 'food_acai_padrao',
      name: 'Açaí padrão',
      category: 'Lanches e Outros',
      preparation: 'pronto',
      refQty: 1,
      unit: 'unidade',
      servingGrams: 420,
      servingLabel: '1 tigela (420 g)',
      calories: 957,
      protein: 28,
      carbs: 99,
      fat: 48,
      fiber: 13.5,
      sodium: null,
      aliases: ['acai padrao', 'açaí padrão', 'acai completo', 'tigela de acai', 'refeicao de acai'],
      sourceType: 'manual',
      sourceDetail: 'Açaí 300 g + amendoim 50 g + leite em pó 50 g + ganache 10 g + creme de ninho 10 g (fibras ≈ 12–15 g)'
    },
    {
      id: 'food_pacoquinha',
      name: 'Paçoquinha',
      brand: 'Doce Morelli Fitness',
      category: 'Lanches e Outros',
      preparation: 'pronto',
      refQty: 1,
      unit: 'unidade',
      servingGrams: 18,
      servingLabel: '1 unidade (18 g)',
      calories: 101,
      protein: 2.9,
      carbs: 10,
      fat: 5.3,
      saturatedFat: 0.9,
      fiber: 0.8,
      sodium: 52,
      aliases: ['pacoquinha', 'paçoquinha', 'pacoca', 'paçoca', 'pacoca rolha', 'doce de amendoim'],
      sourceType: 'manual',
      sourceDetail: 'Rótulo oficial Doce Morelli Fitness (1 unidade = 18 g · por 100 g: 503 kcal, 15 g P, 51 g C, 27 g G, 4,7 g sat, 4,1 g F, 260 mg sódio)'
    },
    {
      id: 'food_alface',
      name: 'Alface',
      category: 'Verduras e Legumes',
      refQty: 20,
      unit: 'g',
      calories: 2.2,
      protein: 0.3,
      carbs: 0.3,
      fat: 0,
      fiber: 0.4,
      sodium: 1,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (alface crua — ref. 20 g ≈ 2 folhas)'
    },
    {
      id: 'food_couve_galega',
      name: 'Folha de couve galega (crua)',
      category: 'Verduras e Legumes',
      preparation: 'cru',
      refQty: 30,
      unit: 'g',
      calories: 9,
      protein: 0.9,
      carbs: 1.3,
      fat: 0.2,
      saturatedFat: null,
      fiber: 1.2,
      sodium: null,
      sourceType: 'manual',
      sourceDetail: 'Cadastro manual (1 folha média crua ≈ 30 g · Vit. A 150 µg · Vit. C 36 mg · Vit. K 180 µg · Cálcio 45 mg · Potássio 100 mg)'
    },
    {
      id: 'food_tomate',
      name: 'Tomate',
      category: 'Verduras e Legumes',
      refQty: 30,
      unit: 'g',
      calories: 4.5,
      protein: 0.3,
      carbs: 0.9,
      fat: 0.1,
      fiber: 0.4,
      sodium: 1,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (tomate cru — ref. 30 g ≈ 2 rodelas)'
    },
    {
      id: 'food_maionese_hellmanns',
      name: "Maionese Hellmann's",
      brand: "Hellmann's",
      barcode: '7891150027800',
      category: 'Gorduras Boas',
      refQty: 100,
      unit: 'g',
      calories: 300,
      protein: 0.6,
      carbs: 5.9,
      fat: 30,
      saturatedFat: 4.8,
      fiber: 0,
      sodium: 595,
      sourceType: 'manual',
      sourceDetail: "Rótulo oficial Hellmann's (Porção: 12 g = 1 colher de sopa = 36 kcal)"
    },
    {
      id: 'food_maionese',
      name: 'Maionese tradicional',
      category: 'Gorduras Boas',
      refQty: 100,
      unit: 'g',
      calories: 302,
      protein: 0.6,
      carbs: 7.9,
      fat: 30.5,
      fiber: 0,
      sodium: 787,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (maionese tradicional com ovos)'
    },
    {
      id: 'food_batata_frita',
      name: 'Batata frita',
      category: 'Lanches e Outros',
      refQty: 100,
      unit: 'g',
      calories: 267,
      protein: 5.0,
      carbs: 35.6,
      fat: 13.1,
      fiber: 8.1,
      sodium: 10,
      sourceType: 'reference_taco',
      sourceDetail: 'Tabela TACO (batata inglesa frita)'
    },
    {
      id: 'food_queijo_cheddar',
      name: 'Queijo cheddar',
      category: 'Ovos e Laticínios',
      refQty: 100,
      unit: 'g',
      calories: 350,
      protein: 20.0,
      carbs: 3.5,
      fat: 28.5,
      fiber: 0,
      sodium: 700,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência padrão (queijo cheddar fatiado/cremoso)'
    },
    {
      id: 'food_bacon_frito',
      name: 'Bacon frito',
      category: 'Proteínas e Carnes',
      refQty: 100,
      unit: 'g',
      calories: 541,
      protein: 37.0,
      carbs: 1.4,
      fat: 41.8,
      fiber: 0,
      sodium: 1717,
      sourceType: 'reference_taco',
      sourceDetail: 'Referência padrão (bacon suíno frito/grelhado)'
    },
    {
      id: 'food_combo_hamburguer_patinho',
      name: 'Combo Hambúrguer de Patinho 280g + Batata Frita 250g (Cheddar e Bacon)',
      category: 'Lanches e Outros',
      refQty: 1,
      unit: 'porção',
      calories: 1943.2,
      protein: 147.4,
      carbs: 124.4,
      fat: 95.5,
      fiber: 22.4,
      sodium: 1812,
      sourceType: 'manual',
      sourceDetail: 'Soma exata: 1 pão hambúrguer + 280g patinho + alface + tomate + 15g maionese + 250g batata frita + 50g cheddar + 50g bacon'
    },
    {
      id: 'food_picole',
      name: 'Picolé',
      category: 'Lanches e Outros',
      refQty: 60,
      unit: 'g',
      calories: 105,
      protein: 0.3,
      carbs: 14,
      fat: 5.4,
      saturatedFat: 0.9,
      fiber: 1.3,
      sodium: 5.3,
      sourceType: 'manual',
      sourceDetail: 'Rótulo oficial do produto (Porção: 60 g = 1 unidade = 105 kcal | 100 g = 175 kcal)'
    },
    {
      id: 'food_leite_integral',
      name: 'Leite integral',
      barcode: '7898080640611',
      category: 'Ovos e Laticínios',
      refQty: 100,
      unit: 'ml',
      servingGrams: 200,
      servingLabel: '1 copo (200 ml)',
      calories: 59,
      protein: 3.1,
      carbs: 4.8,
      fat: 3,
      saturatedFat: 2,
      fiber: 0,
      sodium: 55,
      aliases: ['leite integral', 'leite uht integral', 'leite de vaca integral', 'leite caixinha integral'],
      sourceType: 'manual',
      sourceDetail: 'Rótulo oficial (Porção: 200 ml / 1 copo = 117 kcal · 6,2 g P · 9,6 g C · 6 g G · 4 g sat · 0 g trans · 0 g F · 110 mg sódio · 240 mg cálcio · EAN 7898080640611)'
    }
  ];

  // =========================================================================
  // PERFIL EM BRANCO PARA NOVO USUÁRIO / NOVO DISPOSITIVO
  // =========================================================================

  function createBlankProfile() {
    return {
      name: '',
      email: '',
      sex: '',
      age: null,
      weight: null,
      targetWeight: null,
      height: null,
      goal: '',
      activityLevel: '',
      strengthFrequency: 0,
      strengthDurationMin: 0,
      strengthFasted: false,
      cardioFrequency: 0,
      cardioDistanceKm: 0,
      cardioPace: '',
      cardioFasted: false,
      currentWaterIntakeLiters: null,
      bmr: 0,
      tdee: 0,
      caloriesGoal: 2000,
      proteinGoal: 140,
      fatGoal: 60,
      carbsGoal: 220,
      fiberGoal: 28,
      waterGoalLiters: 2.5
    };
  }

  function createInitialState() {
    const foods = INITIAL_FOODS.map((f) => ({ ...f, createdAt: new Date().toISOString() }));
    return {
      schemaVersion: SCHEMA_VERSION,
      appName: 'NutriTrack Pro',
      onboardingCompleted: false,
      updatedAt: new Date().toISOString(),
      profile: createBlankProfile(),
      foods,
      meals: [],
      hydration: {},
      weights: [],
      assessments: [],
      applications: [],
      workouts: {},
      medications: [],
      medicationLogs: {},
      cardioSessions: [],
      workoutTemplates: [],
      strengthSessions: [],
      dailyWeights: {},
      settings: {
        theme: 'dark',
        usdaApiKey: '',
        enableOpenFoodFacts: true
      }
    };
  }

  // =========================================================================
  // ADAPTADOR DE PERSISTÊNCIA (LOCALSTORAGE — PRONTO PARA MIGRAÇÃO FUTURA)
  // =========================================================================

  const QUARANTINE_INDEX_KEY = 'nutritrack_quarantine_index_v1';
  const PRE_IMPORT_BACKUP_KEY = 'nutritrack_pre_import_backup_v1';
  const LOCAL_SECRETS_KEY = 'nutritrack_local_secrets_v1';
  const CALISTHENICS_STORAGE_KEY = 'nutritrack_calisthenics_v1';
  const GPS_SETTINGS_KEY = 'nutritrack_gps_settings_v1';
  const TACO_OVERRIDE_KEY = 'nutritrack_taco_override_v1';

  const STORAGE_INVENTORY = Object.freeze([
    { key: STORAGE_KEY, area: 'localStorage', kind: 'user_data', backup: true, cloud: true, clearOnLogout: true },
    { key: CALISTHENICS_STORAGE_KEY, area: 'localStorage', kind: 'user_data', backup: true, cloud: true, clearOnLogout: true },
    { key: GPS_SETTINGS_KEY, area: 'localStorage', kind: 'user_data', backup: true, cloud: true, clearOnLogout: true },
    { key: TACO_OVERRIDE_KEY, area: 'localStorage', kind: 'user_data', backup: true, cloud: false, clearOnLogout: true },
    { key: LOCAL_SECRETS_KEY, area: 'localStorage', kind: 'local_secret', backup: false, cloud: false, clearOnLogout: true },
    { key: PRE_IMPORT_BACKUP_KEY, area: 'localStorage', kind: 'safety', backup: false, cloud: false, clearOnLogout: true },
    { key: QUARANTINE_INDEX_KEY, area: 'localStorage', kind: 'safety', backup: false, cloud: false, clearOnLogout: true },
    { key: 'nutritrack_active_workout_v1', area: 'localStorage', kind: 'transient', backup: false, cloud: false, clearOnLogout: true },
    { key: 'nutritrack_active_gps_run_v1', area: 'localStorage', kind: 'transient', backup: false, cloud: false, clearOnLogout: true },
    { key: 'nutritrack_med_alert_state_v1', area: 'localStorage', kind: 'transient', backup: false, cloud: false, clearOnLogout: true },
    { key: 'nutritrack_water_rem_last_ms_v1', area: 'localStorage', kind: 'transient', backup: false, cloud: false, clearOnLogout: true },
    { key: 'nutritrack_dismissed_dash_alerts_v1', area: 'localStorage', kind: 'transient', backup: false, cloud: false, clearOnLogout: true },
    { key: 'nutritrack_api_cache_v1', area: 'localStorage', kind: 'cache', backup: false, cloud: false, clearOnLogout: true },
    { key: 'nutritrack_ai_chat_v1', area: 'sessionStorage', kind: 'transient', backup: false, cloud: false, clearOnLogout: true },
    { key: 'nutritrack_native_alarms_v1', area: 'nativeSharedPreferences', kind: 'native_alarms', backup: false, cloud: false, clearOnLogout: true }
  ]);

  const ROOT_ARRAY_FIELDS = ['foods', 'meals', 'weights', 'assessments', 'applications', 'medications', 'cardioSessions', 'workoutTemplates', 'strengthSessions'];
  const ROOT_OBJECT_FIELDS = ['profile', 'hydration', 'workouts', 'medicationLogs', 'dailyWeights', 'settings'];

  function validateStateStructure(parsed, strictItems = false) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Estrutura raiz inválida (esperado objeto JSON).');
    }
    for (const field of ROOT_ARRAY_FIELDS) {
      if (parsed[field] !== undefined) {
        if (!Array.isArray(parsed[field])) {
          throw new Error(`A coleção "${field}" está corrompida (esperado lista).`);
        }
        if (strictItems) {
          for (let i = 0; i < parsed[field].length; i++) {
            const it = parsed[field][i];
            if (!it || typeof it !== 'object' || Array.isArray(it)) {
              throw new Error(`Item #${i + 1} da coleção "${field}" está corrompido (esperado objeto).`);
            }
          }
        }
      }
    }
    for (const field of ROOT_OBJECT_FIELDS) {
      if (parsed[field] !== undefined && (typeof parsed[field] !== 'object' || parsed[field] === null || Array.isArray(parsed[field]))) {
        throw new Error(`A seção "${field}" está corrompida (esperado objeto).`);
      }
    }
    if (parsed.satelliteData !== undefined) {
      if (!parsed.satelliteData || typeof parsed.satelliteData !== 'object' || Array.isArray(parsed.satelliteData)) {
        throw new Error('A seção "satelliteData" está corrompida.');
      }
      for (const satKey of ['calisthenics', 'gpsSettings', 'tacoOverride']) {
        const val = parsed.satelliteData[satKey];
        if (val !== undefined && val !== null && (typeof val !== 'object' || Array.isArray(val))) {
          throw new Error(`O dado satélite "${satKey}" está corrompido.`);
        }
      }
    }
  }

  function readLocalSecrets() {
    try {
      const raw = global.localStorage.getItem(LOCAL_SECRETS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeLocalSecrets(obj) {
    try {
      global.localStorage.setItem(LOCAL_SECRETS_KEY, JSON.stringify(obj || {}));
    } catch { /* ignore */ }
  }

  function sanitizeSettingsForExport(settings) {
    const clean = { ...(settings || {}) };
    delete clean.usdaApiKey;
    return clean;
  }

  function readSatelliteData() {
    const sat = {};
    const pairs = [
      ['calisthenics', CALISTHENICS_STORAGE_KEY],
      ['gpsSettings', GPS_SETTINGS_KEY],
      ['tacoOverride', TACO_OVERRIDE_KEY]
    ];
    for (const [prop, storageKey] of pairs) {
      try {
        const raw = global.localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) sat[prop] = parsed;
        }
      } catch { /* ignore */ }
    }
    return sat;
  }

  function restoreSatelliteData(sat) {
    if (!sat || typeof sat !== 'object') return;
    const pairs = [
      ['calisthenics', CALISTHENICS_STORAGE_KEY],
      ['gpsSettings', GPS_SETTINGS_KEY],
      ['tacoOverride', TACO_OVERRIDE_KEY]
    ];
    for (const [prop, storageKey] of pairs) {
      try {
        if (sat[prop] && typeof sat[prop] === 'object' && !Array.isArray(sat[prop])) {
          global.localStorage.setItem(storageKey, JSON.stringify(sat[prop]));
        }
      } catch { /* ignore */ }
    }
  }

  function purgeDisposableCaches() {
    try {
      const keys = [];
      for (let i = 0; i < global.localStorage.length; i++) {
        const k = global.localStorage.key(i);
        if (k && /^(nutritrack_(?:api|off|usda)_cache|off_cache_|usda_cache_)/i.test(k)) {
          keys.push(k);
        }
      }
      keys.forEach((k) => {
        try { global.localStorage.removeItem(k); } catch { /* ignore */ }
      });
      return keys.length;
    } catch {
      return 0;
    }
  }

  const Store = {
    state: null,
    listeners: new Set(),
    lastCorruptionEvent: null,
    lastCorruptionRaw: null,
    corruptionBannerDismissed: false,

    hasUnresolvedCorruption() {
      return Boolean(this.lastCorruptionEvent);
    },

    dismissCorruptionBanner() {
      this.corruptionBannerDismissed = true;
    },

    resolveCorruptionAndStartFresh() {
      this.lastCorruptionEvent = null;
      this.lastCorruptionRaw = null;
      this.corruptionBannerDismissed = false;
      this.state = createInitialState();
      this.save();
      return this.state;
    },

    mergeCalisthenicsSnapshots(localCal, remoteCal) {
      if (!localCal || typeof localCal !== 'object') return remoteCal || null;
      if (!remoteCal || typeof remoteCal !== 'object') return localCal;

      const localHist = Array.isArray(localCal.history) ? localCal.history : [];
      const remoteHist = Array.isArray(remoteCal.history) ? remoteCal.history : [];
      const byKey = new Map();
      const getHistKey = (it, idx) => String(it?.id || `${it?.date || ''}|${it?.workout || it?.name || idx}`);
      const pickNewer = (a, b) => {
        const ta = Date.parse(a?.updatedAt || a?.completedAt || a?.date || 0) || 0;
        const tb = Date.parse(b?.updatedAt || b?.completedAt || b?.date || 0) || 0;
        return tb >= ta ? b : a;
      };

      localHist.forEach((it, i) => byKey.set(getHistKey(it, i), it));
      remoteHist.forEach((it, i) => {
        const k = getHistKey(it, i);
        byKey.set(k, byKey.has(k) ? pickNewer(byKey.get(k), it) : it);
      });

      const localTs = Date.parse(localCal.updatedAt || 0) || 0;
      const remoteTs = Date.parse(remoteCal.updatedAt || 0) || 0;
      const base = remoteTs >= localTs ? { ...localCal, ...remoteCal } : { ...remoteCal, ...localCal };
      return {
        ...base,
        level: Math.max(Number(localCal.level) || 0, Number(remoteCal.level) || 0) || base.level,
        xp: Math.max(Number(localCal.xp) || 0, Number(remoteCal.xp) || 0) || base.xp,
        history: Array.from(byKey.values()),
        updatedAt: new Date(Math.max(localTs, remoteTs, Date.now())).toISOString()
      };
    },

    cancelAllNativeAlarms(options = {}) {
      const timeoutMs = Math.max(200, Number(options.timeoutMs) || 2500);
      const results = { nativeCleared: false, prefixesCancelled: [], errors: [], timedOut: false };
      const pendingTasks = [];

      const runGuarded = (label, fn) => {
        try {
          const p = Promise.resolve(fn()).catch((err) => {
            const msg = err?.message || String(err);
            results.errors.push(`${label}: ${msg}`);
            console.warn(`[NutriNotify] Falha em ${label}:`, err);
          });
          pendingTasks.push(p);
        } catch (err) {
          const msg = err?.message || String(err);
          results.errors.push(`${label}: ${msg}`);
          console.warn(`[NutriNotify] Erro síncrono em ${label}:`, err);
        }
      };

      try {
        const cap = global.Capacitor;
        const plugin = (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform())
          ? (cap.Plugins?.NutriNotify || null)
          : (cap?.Plugins?.NutriNotify || null);

        if (plugin) {
          if (typeof plugin.clearAll === 'function') {
            results.nativeCleared = true;
            runGuarded('clearAll', () => plugin.clearAll());
          }
          if (typeof plugin.cancelByPrefix === 'function') {
            for (const prefix of ['med_', 'water_', 'rest_']) {
              results.prefixesCancelled.push(prefix);
              runGuarded(`cancelByPrefix(${prefix})`, () => plugin.cancelByPrefix({ prefix }));
            }
          } else if (typeof plugin.syncAlarms === 'function') {
            for (const prefix of ['med_', 'water_', 'rest_']) {
              results.prefixesCancelled.push(prefix);
              runGuarded(`syncAlarms(${prefix})`, () => plugin.syncAlarms({ prefix, alarms: [] }));
            }
          }
        }
      } catch (err) {
        results.errors.push(err?.message || String(err));
        console.warn('[NutriNotify] Erro ao cancelar alarmes nativos:', err);
      }

      // Fecha também eventuais notificações Web entregues pelo Service Worker
      try {
        if (global.navigator?.serviceWorker && typeof global.navigator.serviceWorker.getRegistration === 'function') {
          runGuarded('sw.getNotifications', () =>
            global.navigator.serviceWorker.getRegistration().then((reg) => {
              if (reg && typeof reg.getNotifications === 'function') {
                return reg.getNotifications().then((list) => {
                  (list || []).forEach((n) => { try { n.close(); } catch {} });
                });
              }
            })
          );
        }
      } catch (err) {
        console.warn('[SW] Erro ao acessar notificações Web:', err);
      }

      if (pendingTasks.length === 0) {
        return Promise.resolve(results);
      }

      return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            results.timedOut = true;
            console.warn(`[NutriNotify] Timeout (${timeoutMs}ms) aguardando cancelamento de alarmes nativos.`);
            resolve(results);
          }
        }, timeoutMs);

        Promise.allSettled(pendingTasks).then(() => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(results);
          }
        });
      });
    },

    clearAllUserLocalData(options = {}) {
      const includeQuarantines = options.includeQuarantines !== undefined ? Boolean(options.includeQuarantines) : true;
      const alarmPromise = options.skipAlarmCancel
        ? Promise.resolve({ skipped: true })
        : this.cancelAllNativeAlarms({ timeoutMs: options.timeoutMs });
      for (const entry of STORAGE_INVENTORY) {
        if (entry.area === 'nativeSharedPreferences') continue;
        if (entry.key === QUARANTINE_INDEX_KEY && !includeQuarantines) continue;
        if (!entry.clearOnLogout && !includeQuarantines) continue;
        try {
          if (entry.area === 'sessionStorage') {
            if (global.sessionStorage) global.sessionStorage.removeItem(entry.key);
          } else {
            global.localStorage.removeItem(entry.key);
          }
        } catch { /* ignore */ }
      }
      if (includeQuarantines) {
        try {
          const toRemove = [];
          for (let i = 0; i < global.localStorage.length; i++) {
            const k = global.localStorage.key(i);
            if (k && (k === QUARANTINE_INDEX_KEY || k.startsWith('nutritrack_quarantine_'))) {
              toRemove.push(k);
            }
          }
          toRemove.forEach((k) => { try { global.localStorage.removeItem(k); } catch {} });
        } catch { /* ignore */ }
        this.lastCorruptionEvent = null;
        this.lastCorruptionRaw = null;
        this.corruptionBannerDismissed = false;
      }
      return alarmPromise;
    },

    getUsdaApiKey() {
      const sec = readLocalSecrets();
      return String(sec.usdaApiKey || '').trim();
    },

    setUsdaApiKey(keyValue) {
      const sec = readLocalSecrets();
      const clean = String(keyValue || '').trim();
      if (clean) sec.usdaApiKey = clean;
      else delete sec.usdaApiKey;
      writeLocalSecrets(sec);
      if (this.state?.settings && 'usdaApiKey' in this.state.settings) {
        delete this.state.settings.usdaApiKey;
        this.save();
      }
    },

    _quarantineCorruptRaw(rawString, errorMessage) {
      const ts = new Date().toISOString();
      const safeTs = ts.replace(/[:.]/g, '-');
      const qKey = `nutritrack_quarantine_${safeTs}`;
      const rawStr = String(rawString || '');
      let saved = false;
      try {
        global.localStorage.setItem(qKey, rawStr);
        saved = true;
        let index = [];
        try {
          const idxRaw = global.localStorage.getItem(QUARANTINE_INDEX_KEY);
          index = idxRaw ? JSON.parse(idxRaw) : [];
          if (!Array.isArray(index)) index = [];
        } catch { index = []; }
        index.unshift({ key: qKey, timestamp: ts, rawLength: rawStr.length, error: String(errorMessage || 'JSON inválido') });
        // Mantém no máximo 3 quarentenas preservadas sem sobrescrever a mais recente
        const removed = index.slice(3);
        index = index.slice(0, 3);
        removed.forEach((r) => { try { global.localStorage.removeItem(r.key); } catch {} });
        global.localStorage.setItem(QUARANTINE_INDEX_KEY, JSON.stringify(index));
      } catch (qErr) {
        console.error('Não foi possível gravar quarentena no localStorage:', qErr);
      }
      const ev = {
        key: qKey,
        timestamp: ts,
        rawLength: rawStr.length,
        saved,
        error: String(errorMessage || 'JSON inválido')
      };
      this.lastCorruptionEvent = ev;
      this.lastCorruptionRaw = rawStr;
      this.corruptionBannerDismissed = false;
      return ev;
    },

    getQuarantines() {
      try {
        const raw = global.localStorage.getItem(QUARANTINE_INDEX_KEY);
        const list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    },

    getQuarantineRaw(qKey) {
      try {
        const fromDisk = global.localStorage.getItem(qKey);
        if (fromDisk !== null) return fromDisk;
      } catch { /* ignore */ }
      if (this.lastCorruptionEvent && this.lastCorruptionEvent.key === qKey && this.lastCorruptionRaw !== null) {
        return this.lastCorruptionRaw;
      }
      return null;
    },

    init() {
      this.state = this.load();
      return this.state;
    },

    load() {
      this.lastCorruptionEvent = null;
      this.lastCorruptionRaw = null;
      this.corruptionBannerDismissed = false;
      let raw = null;
      try {
        raw = global.localStorage.getItem(STORAGE_KEY);
        if (!raw) {
          const initial = createInitialState();
          this._write(initial);
          return initial;
        }
        const parsed = JSON.parse(raw);
        // Também trata JSON sintaticamente válido com coleções/seções de tipo errado como corrupção (quarentena!)
        validateStateStructure(parsed, false);
        const migrated = this.migrateIfNeeded(parsed);
        return migrated;
      } catch (err) {
        console.error('Erro ao carregar dados do localStorage — preservando cópia em quarentena:', err);
        if (raw) {
          this._quarantineCorruptRaw(raw, err?.message || String(err));
        }
        // Retorna estado inicial em memória SEM sobrescrever STORAGE_KEY automaticamente até o usuário agir
        return createInitialState();
      }
    },

    migrateIfNeeded(data) {
      if (!data || typeof data !== 'object') {
        return createInitialState();
      }
      const defaults = createInitialState();
      let foods = Array.isArray(data.foods) && data.foods.length > 0 ? [...data.foods] : [...defaults.foods];

      if (Array.isArray(data.foods) && data.foods.length > 0) {
        const existingIds = new Set(foods.map((f) => f.id));
        const existingNames = new Set(foods.map((f) => normalizeText(f.name)));
        for (const defFood of defaults.foods) {
          if (!existingIds.has(defFood.id) && !existingNames.has(normalizeText(defFood.name))) {
            foods.push(defFood);
          }
        }
        // Atualiza automaticamente food_tapioca antiga (240 kcal / 60 g carb) para os valores exatos do rótulo (216 kcal / 54 g carb)
        const defTapioca = defaults.foods.find((f) => f.id === 'food_tapioca');
        if (defTapioca) {
          foods = foods.map((f) => {
            if (f.id === 'food_tapioca' && Number(f.calories) === 240 && Number(f.carbs) === 60) {
              return { ...f, ...defTapioca };
            }
            return f;
          });
        }
        // Atualiza automaticamente food_whey_concentrado antigo (30 g / 120 kcal / 24 g prot) para os valores exatos do rótulo (40 g / 147 kcal / 26 g prot)
        const defWhey = defaults.foods.find((f) => f.id === 'food_whey_concentrado');
        if (defWhey) {
          foods = foods.map((f) => {
            if (f.id === 'food_whey_concentrado' && Number(f.refQty) === 30 && Number(f.calories) === 120 && Number(f.protein) === 24) {
              return { ...f, ...defWhey };
            }
            return f;
          });
        }
        // Atualiza automaticamente food_coca_zero antigo com código de barras, aliases e referência 100 ml do rótulo oficial
        const defCoca = defaults.foods.find((f) => f.id === 'food_coca_zero');
        if (defCoca) {
          foods = foods.map((f) => {
            if (f.id === 'food_coca_zero' && !f.barcode) {
              return { ...f, ...defCoca };
            }
            return f;
          });
        }
        // Atualiza automaticamente food_macarrao_pene_sem_molho da v32 (80 g cru / 279 kcal) para 100 g pronto/cozido (151 kcal / 31 g carb / 5,8 g prot)
        const defMacarrao = defaults.foods.find((f) => f.id === 'food_macarrao_pene_sem_molho');
        if (defMacarrao) {
          foods = foods.map((f) => {
            if (f.id === 'food_macarrao_pene_sem_molho' && Number(f.refQty) === 80 && Number(f.calories) === 279) {
              return { ...f, ...defMacarrao };
            }
            return f;
          });
        }
      }

      const mergedProfile = { ...defaults.profile, ...(data.profile || {}) };
      const hasValidCompleted = typeof data.onboardingCompleted === 'boolean'
        ? data.onboardingCompleted
        : Boolean(mergedProfile.age && mergedProfile.weight && mergedProfile.height);

      // Move qualquer chave pessoal da USDA legada para o cofre local (nunca fica no state exportável/sincronizável)
      const incomingSettings = data.settings && typeof data.settings === 'object' ? { ...data.settings } : {};
      if (incomingSettings.usdaApiKey && String(incomingSettings.usdaApiKey).trim()) {
        const sec = readLocalSecrets();
        if (!sec.usdaApiKey) {
          sec.usdaApiKey = String(incomingSettings.usdaApiKey).trim();
          writeLocalSecrets(sec);
        }
        delete incomingSettings.usdaApiKey;
      }
      const cleanDefaultSettings = sanitizeSettingsForExport(defaults.settings);

      // Preserva campos de topo desconhecidos (evita perda silenciosa de coleções futuras durante migrações)
      const knownKeys = new Set([
        'schemaVersion', 'appName', 'onboardingCompleted', 'updatedAt', 'exportedAt',
        'satelliteData', 'profile', 'foods', 'meals', 'hydration', 'weights',
        'assessments', 'applications', 'workouts', 'medications', 'medicationLogs',
        'cardioSessions', 'workoutTemplates', 'strengthSessions', 'dailyWeights', 'settings'
      ]);
      const preservedUnknown = {};
      Object.keys(data).forEach((k) => {
        if (!knownKeys.has(k)) preservedUnknown[k] = data[k];
      });

      return {
        ...preservedUnknown,
        schemaVersion: SCHEMA_VERSION,
        appName: 'NutriTrack Pro',
        onboardingCompleted: hasValidCompleted,
        updatedAt: data.updatedAt || new Date().toISOString(),
        profile: mergedProfile,
        foods,
        meals: Array.isArray(data.meals) ? data.meals : [],
        hydration: data.hydration && typeof data.hydration === 'object' ? data.hydration : {},
        weights: Array.isArray(data.weights) ? data.weights : [],
        assessments: Array.isArray(data.assessments) ? data.assessments : [],
        applications: Array.isArray(data.applications) ? data.applications : [],
        workouts: data.workouts && typeof data.workouts === 'object' ? data.workouts : {},
        medications: Array.isArray(data.medications) ? data.medications : [],
        medicationLogs: data.medicationLogs && typeof data.medicationLogs === 'object' ? data.medicationLogs : {},
        cardioSessions: Array.isArray(data.cardioSessions) ? data.cardioSessions : [],
        workoutTemplates: Array.isArray(data.workoutTemplates) ? data.workoutTemplates : [],
        strengthSessions: Array.isArray(data.strengthSessions) ? data.strengthSessions : [],
        dailyWeights: data.dailyWeights && typeof data.dailyWeights === 'object' ? data.dailyWeights : {},
        settings: { ...cleanDefaultSettings, ...incomingSettings }
      };
    },

    _write(data, preserveTimestamp = false) {
      if (!preserveTimestamp || !data.updatedAt) {
        data.updatedAt = new Date().toISOString();
      }
      if (data.settings && 'usdaApiKey' in data.settings) {
        delete data.settings.usdaApiKey;
      }
      const serialized = JSON.stringify(data);
      try {
        global.localStorage.setItem(STORAGE_KEY, serialized);
      } catch (err) {
        const isQuota = err && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014 || /quota/i.test(err.message || ''));
        if (isQuota) {
          // Tenta liberar apenas caches descartáveis e gravar novamente
          const freed = purgeDisposableCaches();
          if (freed > 0) {
            try {
              global.localStorage.setItem(STORAGE_KEY, serialized);
              return;
            } catch { /* cai no tratamento gentil abaixo */ }
          }
          if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
            global.dispatchEvent(new global.CustomEvent('nutritrack:storage-quota-error', {
              detail: {
                bytes: serialized.length,
                message: 'Armazenamento local cheio! Exporte um backup JSON agora para proteger seus dados.'
              }
            }));
          }
        }
        throw err;
      }
    },

    _markDeleted(id) {
      if (!id) return;
      if (!this.state.settings || typeof this.state.settings !== 'object') {
        this.state.settings = {};
      }
      if (!Array.isArray(this.state.settings._deletedIds)) {
        this.state.settings._deletedIds = [];
      }
      if (!this.state.settings._deletedIds.includes(id)) {
        this.state.settings._deletedIds.push(id);
        if (this.state.settings._deletedIds.length > 500) {
          this.state.settings._deletedIds = this.state.settings._deletedIds.slice(-500);
        }
      }
    },

    save() {
      try {
        this._write(this.state);
        this.notify();
      } catch (err) {
        console.error('Erro ao salvar no localStorage:', err);
        throw err;
      }
    },

    subscribe(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    },

    notify() {
      this.listeners.forEach((fn) => {
        try { fn(this.state); } catch (e) { console.error(e); }
      });
    },

    // --- ANAMNESE, PERFIL & CONFIGURAÇÕES ---
    completeOnboarding(profileData) {
      this.state.profile = { ...this.state.profile, ...profileData };
      this.state.onboardingCompleted = true;

      // Registra automaticamente o peso inicial informado na anamnese se ainda não houver pesagens
      if (this.state.weights.length === 0 && Number(profileData.weight) > 20) {
        this.state.weights.push({
          id: generateId('wgt'),
          date: getTodayISO(),
          weight: Number(Number(profileData.weight).toFixed(2)),
          bodyFat: null,
          notes: 'Peso inicial registrado na anamnese'
        });
      }
      this.save();
    },

    updateProfile(partial) {
      this.state.profile = { ...this.state.profile, ...partial };
      this.save();
    },

    updateSettings(partial) {
      this.state.settings = { ...this.state.settings, ...partial };
      this.save();
    },

    // --- ALIMENTOS (CATÁLOGO UNIFICADO: TACO OFICIAL 597 + BANCO DO USUÁRIO) ---
    getTacoCatalog() {
      // Permite atualização em cache local caso o usuário execute "Atualizar TACO" no app
      try {
        const cachedRaw = global.localStorage.getItem('nutritrack_taco_override_v1');
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (Array.isArray(parsed.foods) && parsed.foods.length > 0) return parsed.foods;
        }
      } catch (e) { /* ignora cache corrompido */ }
      return (global.NutriTacoDB && Array.isArray(global.NutriTacoDB.foods)) ? global.NutriTacoDB.foods : [];
    },

    getTacoMeta() {
      try {
        const cachedRaw = global.localStorage.getItem('nutritrack_taco_override_v1');
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          if (parsed.meta) return parsed.meta;
        }
      } catch (e) { /* noop */ }
      return (global.NutriTacoDB && global.NutriTacoDB.meta) ? global.NutriTacoDB.meta : { version: 'local', totalFoods: 0 };
    },

    saveTacoOverride(meta, foods) {
      global.localStorage.setItem('nutritrack_taco_override_v1', JSON.stringify({ meta, foods }));
      this.notify();
    },

    /**
     * Retorna catálogo unificado sem duplicidades entre fontes:
     *  1) Alimentos do usuário (manual, API importados, edições locais e porções práticas)
     *  2) Base oficial completa TACO (597 alimentos NEPA/UNICAMP)
     * Evita duplicar itens com mesmo nome normalizado + preparo + unidade ou mesmo código de barras / originalId.
     */
    getAllFoods() {
      const userFoods = Array.isArray(this.state.foods) ? this.state.foods : [];
      const tacoFoods = this.getTacoCatalog();
      const hiddenTacoIds = new Set(Array.isArray(this.state.settings?.hiddenTacoIds) ? this.state.settings.hiddenTacoIds : []);

      const seenKeys = new Set();
      const seenBarcodes = new Set();
      const seenTacoOrig = new Set();
      const unified = [];

      const makeKey = (f) => `${normalizeText(f.name)}|${f.preparation || ''}|${f.unit || 'g'}`;

      // 1. Alimentos do usuário (prioridade máxima — preserva edições e cadastros manuais/API)
      for (const f of userFoods) {
        unified.push(f);
        seenKeys.add(makeKey(f));
        if (f.barcode) seenBarcodes.add(String(f.barcode).trim());
        if (f.originalId && (f.sourceType === 'taco' || f.sourceType === 'reference_taco')) {
          seenTacoOrig.add(String(f.originalId));
        }
      }

      // 2. Base oficial TACO (597 alimentos) sem duplicar itens já editados/substituídos
      for (const tf of tacoFoods) {
        if (hiddenTacoIds.has(tf.id)) continue;
        if (seenTacoOrig.has(String(tf.originalId))) continue;
        const k = makeKey(tf);
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);
        unified.push(tf);
      }

      return unified;
    },

    getFoodById(id) {
      if (!id) return null;
      const inUser = this.state.foods.find((f) => f.id === id);
      if (inUser) return inUser;
      return this.getTacoCatalog().find((f) => f.id === id) || null;
    },

    findDuplicateFood(name, excludeId = null, barcode = null, preparation = null) {
      const norm = normalizeText(name);
      const bc = barcode ? String(barcode).trim() : null;
      const all = this.getAllFoods();
      return all.find((f) => {
        if (f.id === excludeId) return false;
        if (bc && f.barcode && String(f.barcode).trim() === bc) return true;
        if (normalizeText(f.name) === norm) {
          if (!preparation || !f.preparation) return true;
          return f.preparation === preparation;
        }
        return false;
      }) || null;
    },

    addFood(foodData, options = {}) {
      const dup = this.findDuplicateFood(foodData.name, null, foodData.barcode, foodData.preparation);
      if (dup) {
        if (options.returnExistingOnDuplicate) return dup;
        throw new Error(`Já existe um alimento cadastrado equivalente: "${dup.name}" (${SOURCE_LABELS[dup.sourceType] || dup.sourceType}).`);
      }
      const parseNullableNum = (v) => {
        if (v === '' || v === null || v === undefined) return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };
      const food = {
        id: foodData.id || generateId('food'),
        originalId: foodData.originalId || null,
        name: String(foodData.name).trim(),
        brand: foodData.brand ? String(foodData.brand).trim() : null,
        preparation: foodData.preparation || null,
        category: foodData.category || 'Lanches e Outros',
        refQty: Number(foodData.refQty) || 100,
        unit: foodData.unit || 'g',
        calories: parseNullableNum(foodData.calories) ?? 0,
        protein: parseNullableNum(foodData.protein) ?? 0,
        carbs: parseNullableNum(foodData.carbs) ?? 0,
        fat: parseNullableNum(foodData.fat) ?? 0,
        saturatedFat: parseNullableNum(foodData.saturatedFat),
        fiber: parseNullableNum(foodData.fiber),
        sodium: parseNullableNum(foodData.sodium),
        sourceType: foodData.sourceType || 'manual',
        sourceDetail: foodData.sourceDetail || 'Informado manualmente pelo usuário',
        barcode: foodData.barcode ? String(foodData.barcode).trim() : null,
        createdAt: new Date().toISOString()
      };
      this.state.foods.unshift(food);
      this.save();
      return food;
    },

    updateFood(id, foodData) {
      const dup = this.findDuplicateFood(foodData.name, id, foodData.barcode, foodData.preparation);
      if (dup) {
        throw new Error(`Já existe outro alimento equivalente: "${dup.name}".`);
      }
      const parseNullableNum = (v) => {
        if (v === '' || v === null || v === undefined) return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };
      const idx = this.state.foods.findIndex((f) => f.id === id);
      if (idx === -1) {
        // Se o usuário editou um item da base TACO read-only, salva uma cópia editada em `state.foods`
        const tacoOrig = this.getTacoCatalog().find((f) => f.id === id);
        if (!tacoOrig) throw new Error('Alimento não encontrado.');
        const editedCopy = {
          ...tacoOrig,
          name: String(foodData.name).trim(),
          brand: foodData.brand ? String(foodData.brand).trim() : tacoOrig.brand || null,
          preparation: foodData.preparation !== undefined ? (foodData.preparation || null) : tacoOrig.preparation,
          category: foodData.category || tacoOrig.category,
          refQty: Number(foodData.refQty) || 100,
          unit: foodData.unit || tacoOrig.unit,
          calories: parseNullableNum(foodData.calories) ?? 0,
          protein: parseNullableNum(foodData.protein) ?? 0,
          carbs: parseNullableNum(foodData.carbs) ?? 0,
          fat: parseNullableNum(foodData.fat) ?? 0,
          saturatedFat: parseNullableNum(foodData.saturatedFat),
          fiber: parseNullableNum(foodData.fiber),
          sodium: parseNullableNum(foodData.sodium),
          sourceType: 'manual',
          sourceDetail: foodData.sourceDetail || `Editado manualmente (base TACO #${tacoOrig.originalId})`,
          updatedAt: new Date().toISOString()
        };
        this.state.foods.unshift(editedCopy);
        this.save();
        return editedCopy;
      }
      const prev = this.state.foods[idx];
      this.state.foods[idx] = {
        ...prev,
        name: String(foodData.name).trim(),
        brand: foodData.brand !== undefined ? (foodData.brand ? String(foodData.brand).trim() : null) : (prev.brand || null),
        preparation: foodData.preparation !== undefined ? (foodData.preparation || null) : (prev.preparation || null),
        category: foodData.category || prev.category,
        refQty: Number(foodData.refQty) || 100,
        unit: foodData.unit || prev.unit,
        calories: parseNullableNum(foodData.calories) ?? 0,
        protein: parseNullableNum(foodData.protein) ?? 0,
        carbs: parseNullableNum(foodData.carbs) ?? 0,
        fat: parseNullableNum(foodData.fat) ?? 0,
        saturatedFat: parseNullableNum(foodData.saturatedFat),
        fiber: parseNullableNum(foodData.fiber),
        sodium: parseNullableNum(foodData.sodium),
        sourceType: foodData.sourceType || prev.sourceType,
        sourceDetail: foodData.sourceDetail !== undefined ? foodData.sourceDetail : prev.sourceDetail,
        barcode: foodData.barcode !== undefined ? (foodData.barcode ? String(foodData.barcode).trim() : null) : (prev.barcode || null),
        updatedAt: new Date().toISOString()
      };
      this.save();
      return this.state.foods[idx];
    },

    deleteFood(id) {
      const inUser = this.state.foods.some((f) => f.id === id);
      if (inUser) {
        this.state.foods = this.state.foods.filter((f) => f.id !== id);
        this._markDeleted(id);
      } else {
        // Se o usuário ocultar um alimento TACO oficial, guarda o ID na lista de ocultos
        if (!Array.isArray(this.state.settings.hiddenTacoIds)) {
          this.state.settings.hiddenTacoIds = [];
        }
        if (!this.state.settings.hiddenTacoIds.includes(id)) {
          this.state.settings.hiddenTacoIds.push(id);
        }
      }
      this.save();
    },

    // --- REFEIÇÕES ---
    getMealsByDate(isoDate) {
      return this.state.meals
        .filter((m) => m.date === isoDate)
        .sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    },

    getDayTotals(isoDate) {
      const meals = this.getMealsByDate(isoDate);
      const totals = Calc.sumNutrients(meals.map((m) => m.totals));
      return {
        ...totals,
        mealCount: meals.length,
        itemCount: meals.reduce((acc, m) => acc + (m.items ? m.items.length : 0), 0)
      };
    },

    addMeal({ date, category, time, notes, items }) {
      if (!date) throw new Error('Selecione uma data.');
      if (!items || items.length === 0) throw new Error('Adicione ao menos um alimento à refeição.');
      const meal = {
        id: generateId('meal'),
        date,
        category: category || 'outros',
        time: time || '12:00',
        notes: (notes || '').trim(),
        items: items.map((it) => ({ ...it })),
        totals: Calc.sumNutrients(items),
        createdAt: new Date().toISOString()
      };
      this.state.meals.push(meal);
      this.save();
      return meal;
    },

    updateMeal(id, { date, category, time, notes, items }) {
      const idx = this.state.meals.findIndex((m) => m.id === id);
      if (idx === -1) throw new Error('Refeição não encontrada.');
      if (!items || items.length === 0) throw new Error('A refeição deve conter ao menos um alimento.');
      this.state.meals[idx] = {
        ...this.state.meals[idx],
        date,
        category,
        time,
        notes: (notes || '').trim(),
        items: items.map((it) => ({ ...it })),
        totals: Calc.sumNutrients(items),
        updatedAt: new Date().toISOString()
      };
      this.save();
      return this.state.meals[idx];
    },

    deleteMeal(id) {
      this.state.meals = this.state.meals.filter((m) => m.id !== id);
      this._markDeleted(id);
      this.save();
    },

    // --- HIDRATAÇÃO ---
    getHydrationEntries(isoDate) {
      return Array.isArray(this.state.hydration[isoDate]) ? this.state.hydration[isoDate] : [];
    },

    getHydrationTotalMl(isoDate) {
      return this.getHydrationEntries(isoDate).reduce((sum, e) => sum + (Number(e.ml) || 0), 0);
    },

    addHydration(isoDate, ml, time = null) {
      const amount = Math.round(Number(ml) || 0);
      if (amount <= 0) return;
      if (!Array.isArray(this.state.hydration[isoDate])) {
        this.state.hydration[isoDate] = [];
      }
      const now = new Date();
      const t = time || `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      this.state.hydration[isoDate].push({
        id: generateId('wat'),
        ml: amount,
        time: t
      });
      this.save();
    },

    deleteHydrationEntry(isoDate, entryId) {
      if (!Array.isArray(this.state.hydration[isoDate])) return;
      this.state.hydration[isoDate] = this.state.hydration[isoDate].filter((e) => e.id !== entryId);
      if (this.state.hydration[isoDate].length === 0) {
        delete this.state.hydration[isoDate];
      }
      this._markDeleted(entryId);
      this.save();
    },

    // --- PESO CORPORAL ---
    getWeightsSorted() {
      return [...this.state.weights].sort((a, b) => a.date.localeCompare(b.date));
    },

    getLatestWeight() {
      const sorted = this.getWeightsSorted();
      if (sorted.length > 0) return sorted[sorted.length - 1];
      return { date: null, weight: this.state.profile.weight || 0, bodyFat: null, notes: 'Peso do perfil' };
    },

    saveWeight({ id, date, weight, bodyFat, notes }) {
      const w = Number(weight);
      if (!date || Number.isNaN(w) || w <= 20 || w > 400) {
        throw new Error('Informe uma data válida e um peso realista em kg.');
      }
      const bf = bodyFat === '' || bodyFat === null || bodyFat === undefined ? null : Number(bodyFat);

      if (id) {
        const idx = this.state.weights.findIndex((item) => item.id === id);
        if (idx !== -1) {
          this.state.weights[idx] = {
            ...this.state.weights[idx],
            date,
            weight: Number(w.toFixed(2)),
            bodyFat: bf !== null && !Number.isNaN(bf) ? Number(bf.toFixed(1)) : null,
            notes: (notes || '').trim()
          };
        }
      } else {
        const existingIdx = this.state.weights.findIndex((item) => item.date === date);
        const entry = {
          id: existingIdx !== -1 ? this.state.weights[existingIdx].id : generateId('wgt'),
          date,
          weight: Number(w.toFixed(2)),
          bodyFat: bf !== null && !Number.isNaN(bf) ? Number(bf.toFixed(1)) : null,
          notes: (notes || '').trim()
        };
        if (existingIdx !== -1) {
          this.state.weights[existingIdx] = entry;
        } else {
          this.state.weights.push(entry);
        }
      }

      const latest = this.getLatestWeight();
      if (latest && latest.weight) {
        this.state.profile.weight = latest.weight;
      }
      this.save();
    },

    deleteWeight(id) {
      this.state.weights = this.state.weights.filter((w) => w.id !== id);
      this._markDeleted(id);
      const sorted = this.getWeightsSorted();
      if (sorted.length > 0) {
        this.state.profile.weight = sorted[sorted.length - 1].weight;
      }
      this.save();
    },

    // --- PESO INICIAL x FINAL DO DIA (DASHBOARD) ---
    getDailyWeight(isoDate) {
      const map = this.state.dailyWeights && typeof this.state.dailyWeights === 'object' ? this.state.dailyWeights : {};
      const entry = map[isoDate];
      if (!entry) return { morningKg: null, eveningKg: null };
      return {
        morningKg: entry.morningKg !== undefined && entry.morningKg !== null && entry.morningKg !== '' ? Number(entry.morningKg) : null,
        eveningKg: entry.eveningKg !== undefined && entry.eveningKg !== null && entry.eveningKg !== '' ? Number(entry.eveningKg) : null
      };
    },

    saveDailyWeight(isoDate, { morningKg, eveningKg }) {
      if (!isoDate) return;
      if (!this.state.dailyWeights || typeof this.state.dailyWeights !== 'object') {
        this.state.dailyWeights = {};
      }
      const parseW = (v) => {
        if (v === '' || v === null || v === undefined) return null;
        const n = Number(v);
        if (Number.isNaN(n) || n < 20 || n > 400) {
          throw new Error('Informe um peso válido em kg (entre 20 e 400 kg).');
        }
        return Number(n.toFixed(2));
      };
      const m = parseW(morningKg);
      const e = parseW(eveningKg);

      if (m === null && e === null) {
        delete this.state.dailyWeights[isoDate];
        this.save();
        return { morningKg: null, eveningKg: null };
      }

      this.state.dailyWeights[isoDate] = {
        morningKg: m,
        eveningKg: e,
        updatedAt: new Date().toISOString()
      };

      // Atualiza também o peso diário na Evolução usando preferencialmente o peso inicial (manhã/jejum)
      const refWeight = m !== null ? m : e;
      if (refWeight !== null) {
        this.saveWeight({
          date: isoDate,
          weight: refWeight,
          bodyFat: null,
          notes: m !== null && e !== null
            ? `Peso do dia: inicial ${m.toFixed(1).replace('.', ',')} kg → final ${e.toFixed(1).replace('.', ',')} kg`
            : (m !== null ? 'Peso inicial do dia (manhã)' : 'Peso final do dia (noite)')
        });
      } else {
        this.save();
      }
      return this.state.dailyWeights[isoDate];
    },

    // --- GASTO CALÓRICO REAL DAS ATIVIDADES DO DIA (INDEPENDENTE DA META) ---
    // Usa as calorias reais salvas nas sessões de cardio do dia (respeitando esteira/inclinação ACSM e valor manual/OCR)
    // somadas à musculação registrada no Check-in ou sessões de força, mantendo 100% de paridade com o Check-in de Treino.
    getDayActivityCalories(isoDate) {
      const target = isoDate || getTodayISO();
      const cardioList = (Array.isArray(this.state.cardioSessions) ? this.state.cardioSessions : []).filter((c) => c.date === target);
      const strengthList = (Array.isArray(this.state.strengthSessions) ? this.state.strengthSessions : []).filter((s) => s.date === target);
      const rawWorkout = this.state.workouts && this.state.workouts[target] ? this.state.workouts[target] : null;
      const checkin = this.getWorkout(target);
      const p = this.state.profile || {};

      let cardioKcal = 0;
      if (cardioList.length > 0) {
        cardioKcal = cardioList.reduce((sum, c) => sum + (Number(c.caloriesKcal) || 0), 0);
      } else if (checkin.cardio) {
        const km = Number(checkin.cardioKm) || Number(p.cardioDistanceKm) || 0;
        const pace = checkin.cardioPace || p.cardioPace || '';
        cardioKcal = this.estimateCardioKcal({
          distanceKm: km,
          pace,
          elevationGainM: 0
        });
      }

      let strengthKcal = 0;
      if (checkin.strength) {
        const mins = Number(checkin.strengthMin) || Number(p.strengthDurationMin) || 60;
        strengthKcal = Calc.estimateStrengthSessionKcal({
          weight: p.weight,
          strengthDurationMin: mins
        });
      } else if (!rawWorkout && strengthList.length > 0) {
        strengthKcal = strengthList.reduce((sum, s) => sum + (Number(s.caloriesKcal) || 0), 0);
      }

      const totalKcal = Math.round(cardioKcal + strengthKcal);
      const parts = [];
      if (cardioKcal > 0) parts.push(`Cardio: ${Math.round(cardioKcal)} kcal`);
      if (strengthKcal > 0) parts.push(`Musculação: ${Math.round(strengthKcal)} kcal`);

      return {
        totalKcal,
        cardioKcal: Math.round(cardioKcal),
        strengthKcal: Math.round(strengthKcal),
        cardioCount: cardioList.length > 0 ? cardioList.length : (checkin.cardio ? 1 : 0),
        strengthCount: checkin.strength ? Math.max(1, strengthList.length) : (!rawWorkout ? strengthList.length : 0),
        breakdownText: parts.join(' • ')
      };
    },

    // --- AVALIAÇÕES FÍSICAS ---
    getAssessmentsSorted() {
      const list = Array.isArray(this.state.assessments) ? this.state.assessments : [];
      return [...list].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
    },

    saveAssessment(assessmentData, syncWithProfile = true) {
      if (!Array.isArray(this.state.assessments)) {
        this.state.assessments = [];
      }
      const date = assessmentData.date || getTodayISO();

      // Calcula IMC / classificação automaticamente se faltarem mas peso e altura existirem
      const weight = assessmentData.weight !== '' && assessmentData.weight !== null && assessmentData.weight !== undefined ? Number(assessmentData.weight) : null;
      const height = assessmentData.height !== '' && assessmentData.height !== null && assessmentData.height !== undefined ? Number(assessmentData.height) : null;
      let bmi = assessmentData.bmi !== '' && assessmentData.bmi !== null && assessmentData.bmi !== undefined ? Number(assessmentData.bmi) : null;
      let bmiClassification = (assessmentData.bmiClassification || '').trim();
      if ((bmi === null || !bmiClassification) && weight && height) {
        const calcBmi = Calc.calculateBMI(weight, height);
        if (bmi === null) bmi = calcBmi.bmi;
        if (!bmiClassification) bmiClassification = calcBmi.classification;
      }

      // Soma automática das dobras cutâneas
      const skinfolds = assessmentData.skinfolds || {};
      const skinfoldVals = Object.values(skinfolds).filter((v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))).map(Number);
      const skinfoldsSum = skinfoldVals.length > 0
        ? Number(skinfoldVals.reduce((a, b) => a + b, 0).toFixed(1))
        : (assessmentData.skinfoldsSum || null);

      // RCQ automática se cintura e quadril existirem
      const circ = assessmentData.circumferences || {};
      let rcq = assessmentData.rcq !== '' && assessmentData.rcq !== null && assessmentData.rcq !== undefined ? Number(assessmentData.rcq) : null;
      if (rcq === null && Number(circ.cintura) > 0 && Number(circ.quadril) > 0) {
        rcq = Number((Number(circ.cintura) / Number(circ.quadril)).toFixed(2));
      }

      // Completa massa gorda / massa magra se houver peso + % gordura
      let bodyFatPct = assessmentData.bodyFatPct !== '' && assessmentData.bodyFatPct !== null && assessmentData.bodyFatPct !== undefined ? Number(assessmentData.bodyFatPct) : null;
      let fatMassKg = assessmentData.fatMassKg !== '' && assessmentData.fatMassKg !== null && assessmentData.fatMassKg !== undefined ? Number(assessmentData.fatMassKg) : null;
      let leanMassKg = assessmentData.leanMassKg !== '' && assessmentData.leanMassKg !== null && assessmentData.leanMassKg !== undefined ? Number(assessmentData.leanMassKg) : null;

      if (weight && bodyFatPct !== null) {
        if (fatMassKg === null) fatMassKg = Number(((weight * bodyFatPct) / 100).toFixed(2));
        if (leanMassKg === null) leanMassKg = Number((weight - fatMassKg).toFixed(2));
      } else if (weight && fatMassKg !== null) {
        if (bodyFatPct === null) bodyFatPct = Number(((fatMassKg / weight) * 100).toFixed(1));
        if (leanMassKg === null) leanMassKg = Number((weight - fatMassKg).toFixed(2));
      } else if (weight && leanMassKg !== null) {
        if (fatMassKg === null) fatMassKg = Number((weight - leanMassKg).toFixed(2));
        if (bodyFatPct === null) bodyFatPct = Number(((fatMassKg / weight) * 100).toFixed(1));
      }

      const record = {
        id: assessmentData.id || generateId('eval'),
        date,
        evaluator: (assessmentData.evaluator || '').trim(),
        protocol: (assessmentData.protocol || '').trim(),
        fileName: assessmentData.fileName || '',
        sourceType: assessmentData.sourceType || 'manual',
        notes: (assessmentData.notes || '').trim(),
        weight,
        height,
        bmi,
        bmiClassification,
        bodyFatPct,
        bodyFatClassification: (assessmentData.bodyFatClassification || '').trim(),
        fatMassKg,
        leanMassKg,
        muscleMassKg: assessmentData.muscleMassKg !== '' && assessmentData.muscleMassKg !== null && assessmentData.muscleMassKg !== undefined ? Number(assessmentData.muscleMassKg) : null,
        boneMassKg: assessmentData.boneMassKg !== '' && assessmentData.boneMassKg !== null && assessmentData.boneMassKg !== undefined ? Number(assessmentData.boneMassKg) : null,
        residualMassKg: assessmentData.residualMassKg !== '' && assessmentData.residualMassKg !== null && assessmentData.residualMassKg !== undefined ? Number(assessmentData.residualMassKg) : null,
        visceralFat: assessmentData.visceralFat !== '' && assessmentData.visceralFat !== null && assessmentData.visceralFat !== undefined ? Number(assessmentData.visceralFat) : null,
        bodyDensity: assessmentData.bodyDensity !== '' && assessmentData.bodyDensity !== null && assessmentData.bodyDensity !== undefined ? Number(assessmentData.bodyDensity) : null,
        cmbCm: assessmentData.cmbCm !== '' && assessmentData.cmbCm !== null && assessmentData.cmbCm !== undefined ? Number(assessmentData.cmbCm) : null,
        cmbClassification: (assessmentData.cmbClassification || '').trim(),
        idealWeightKg: assessmentData.idealWeightKg !== '' && assessmentData.idealWeightKg !== null && assessmentData.idealWeightKg !== undefined ? Number(assessmentData.idealWeightKg) : null,
        rcq,
        circumferences: circ,
        skinfolds,
        diameters: assessmentData.diameters || {},
        skinfoldsSum,
        extractedTables: Array.isArray(assessmentData.extractedTables) ? assessmentData.extractedTables : [],
        createdAt: assessmentData.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const existingIdx = this.state.assessments.findIndex((a) => a.id === record.id);
      if (existingIdx !== -1) {
        this.state.assessments[existingIdx] = record;
      } else {
        this.state.assessments.push(record);
      }

      // Sincroniza opcionalmente peso, altura e % de gordura com Perfil Corporal e Evolução
      if (syncWithProfile) {
        if (weight && weight > 20) {
          this.saveWeight({
            date,
            weight,
            bodyFat: bodyFatPct,
            notes: `Avaliação Física${record.fileName ? ` (${record.fileName})` : ''}`
          });
        }
        if (height && height >= 100 && height <= 240) {
          this.state.profile.height = height;
        }
      }

      this.save();
      return record;
    },

    deleteAssessment(id) {
      if (!Array.isArray(this.state.assessments)) return;
      this.state.assessments = this.state.assessments.filter((a) => a.id !== id);
      this._markDeleted(id);
      this.save();
    },

    // --- APLICAÇÕES (DIÁRIO PESSOAL DE ADITIVO) ---
    getApplicationsSorted() {
      const list = Array.isArray(this.state.applications) ? this.state.applications : [];
      return [...list].sort((a, b) =>
        `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`)
      );
    },

    getApplicationsChronological() {
      const list = Array.isArray(this.state.applications) ? this.state.applications : [];
      return [...list].sort((a, b) =>
        `${a.date || ''} ${a.time || ''}`.localeCompare(`${b.date || ''} ${b.time || ''}`)
      );
    },

    saveApplication({ id, date, time, doseMg, weightKg, notes }, syncWeight = false) {
      if (!Array.isArray(this.state.applications)) {
        this.state.applications = [];
      }
      if (!date) throw new Error('Selecione a data da aplicação.');
      const dose = Number(doseMg);
      if (Number.isNaN(dose) || dose <= 0 || dose > 1000) {
        throw new Error('Informe uma quantidade válida em mg (maior que zero).');
      }
      const hasWeight = weightKg !== '' && weightKg !== null && weightKg !== undefined;
      const weight = hasWeight ? Number(weightKg) : null;
      if (hasWeight && (Number.isNaN(weight) || weight <= 20 || weight > 400)) {
        throw new Error('Informe um peso válido em kg (entre 20 e 400 kg) ou deixe em branco.');
      }

      const now = new Date();
      const safeTime = (time || '').trim() || `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const record = {
        id: id || generateId('app'),
        date,
        time: safeTime,
        doseMg: Number(dose.toFixed(2)),
        weightKg: weight !== null ? Number(weight.toFixed(2)) : null,
        notes: (notes || '').trim(),
        updatedAt: new Date().toISOString()
      };

      const existingIdx = id ? this.state.applications.findIndex((item) => item.id === id) : -1;
      if (existingIdx !== -1) {
        record.createdAt = this.state.applications[existingIdx].createdAt || record.updatedAt;
        this.state.applications[existingIdx] = record;
      } else {
        record.createdAt = record.updatedAt;
        this.state.applications.push(record);
      }

      if (syncWeight && weight !== null) {
        this.saveWeight({
          date,
          weight,
          bodyFat: null,
          notes: `Peso na aplicação (${String(record.doseMg).replace('.', ',')} mg)`
        });
      } else {
        this.save();
      }
      return record;
    },

    deleteApplication(id) {
      if (!Array.isArray(this.state.applications)) return;
      this.state.applications = this.state.applications.filter((item) => item.id !== id);
      this._markDeleted(id);
      this.save();
    },

    // --- MEDICAÇÃO (PROJEÇÃO AUTOMÁTICA E CONTROLE DE TOMADAS) ---
    getMedications() {
      return Array.isArray(this.state.medications) ? [...this.state.medications] : [];
    },

    computeMedicationDailyTimes(frequency, startTime) {
      const safeTime = /^\d{2}:\d{2}$/.test(String(startTime || '')) ? startTime : '08:00';
      const [h0, m0] = safeTime.split(':').map(Number);
      const startMins = (h0 * 60) + m0;
      let stepHours = 24;
      if (frequency === 'every_12h') stepHours = 12;
      else if (frequency === 'every_8h') stepHours = 8;
      else if (frequency === 'every_6h') stepHours = 6;

      if (stepHours >= 24) return [safeTime];

      const times = [];
      const count = Math.round(24 / stepHours);
      for (let i = 0; i < count; i++) {
        const mins = (startMins + i * stepHours * 60) % (24 * 60);
        const hh = String(Math.floor(mins / 60)).padStart(2, '0');
        const mm = String(mins % 60).padStart(2, '0');
        const formatted = `${hh}:${mm}`;
        if (!times.includes(formatted)) times.push(formatted);
      }
      return times.sort();
    },

    getMedicationLogKey(isoDate, medId, timeStr) {
      return `${isoDate}|${medId}|${timeStr}`;
    },

    getMedicationsForDate(isoDate) {
      const meds = this.getMedications().filter((m) => m.active !== false);
      const logs = this.state.medicationLogs && typeof this.state.medicationLogs === 'object'
        ? this.state.medicationLogs
        : {};
      const targetDateObj = parseISODate(isoDate);
      if (!targetDateObj) return [];

      const schedule = [];
      for (const med of meds) {
        const startIso = med.startDate || getTodayISO();
        const startObj = parseISODate(startIso);
        if (!startObj) continue;

        const diffDays = Math.round((targetDateObj.getTime() - startObj.getTime()) / (1000 * 60 * 60 * 24));
        if (diffDays < 0) continue;
        if (med.frequency === 'alternate_days' && (diffDays % 2 !== 0)) continue;

        let times = this.computeMedicationDailyTimes(med.frequency, med.startTime);
        // No 1º dia de início, só agenda horários >= startTime (evita marcar doses anteriores do dia como atrasadas)
        if (diffDays === 0) {
          times = times.filter((t) => t >= (med.startTime || '00:00'));
          if (times.length === 0) times = [med.startTime || '08:00'];
        }

        for (const timeStr of times) {
          const logKey = this.getMedicationLogKey(isoDate, med.id, timeStr);
          const logEntry = logs[logKey] || null;
          schedule.push({
            key: logKey,
            date: isoDate,
            time: timeStr,
            medId: med.id,
            name: med.name,
            dosage: med.dosage || '',
            frequency: med.frequency,
            notes: med.notes || '',
            taken: Boolean(logEntry && logEntry.takenAt),
            takenAt: logEntry?.takenAt || null
          });
        }
      }

      return schedule.sort((a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name));
    },

    saveMedication({ id, name, dosage, frequency, startDate, startTime, notes, active = true }) {
      if (!Array.isArray(this.state.medications)) {
        this.state.medications = [];
      }
      const cleanName = String(name || '').trim();
      if (!cleanName) throw new Error('Informe o nome do medicamento.');
      const validFreq = MEDICATION_FREQUENCIES.some((f) => f.id === frequency) ? frequency : 'daily_24h';
      const cleanStart = startDate || getTodayISO();
      const cleanTime = /^\d{2}:\d{2}$/.test(String(startTime || '')) ? startTime : '08:00';

      const record = {
        id: id || generateId('med'),
        name: cleanName,
        dosage: String(dosage || '').trim(),
        frequency: validFreq,
        startDate: cleanStart,
        startTime: cleanTime,
        notes: String(notes || '').trim(),
        active: Boolean(active),
        updatedAt: new Date().toISOString()
      };

      const existingIdx = id ? this.state.medications.findIndex((m) => m.id === id) : -1;
      if (existingIdx !== -1) {
        record.createdAt = this.state.medications[existingIdx].createdAt || record.updatedAt;
        this.state.medications[existingIdx] = record;
      } else {
        record.createdAt = record.updatedAt;
        this.state.medications.push(record);
      }

      this.save();
      return record;
    },

    toggleMedicationActive(id) {
      if (!Array.isArray(this.state.medications)) return;
      const item = this.state.medications.find((m) => m.id === id);
      if (!item) return;
      item.active = item.active === false ? true : false;
      item.updatedAt = new Date().toISOString();
      this.save();
      return item;
    },

    deleteMedication(id) {
      if (!Array.isArray(this.state.medications)) return;
      this.state.medications = this.state.medications.filter((m) => m.id !== id);
      this._markDeleted(id);
      this.save();
    },

    markMedicationDoseTaken(isoDate, medId, timeStr, isTaken = true) {
      if (!this.state.medicationLogs || typeof this.state.medicationLogs !== 'object') {
        this.state.medicationLogs = {};
      }
      const key = this.getMedicationLogKey(isoDate, medId, timeStr);
      if (isTaken) {
        this.state.medicationLogs[key] = { takenAt: new Date().toISOString() };
      } else {
        delete this.state.medicationLogs[key];
      }
      this.save();
      return Boolean(isTaken);
    },

    // --- EXERCÍCIOS: CARDIO (CORRIDA / STRAVA PRINT / MANUAL) ---
    getCardioSessionsSorted() {
      const list = Array.isArray(this.state.cardioSessions) ? this.state.cardioSessions : [];
      return [...list].sort((a, b) =>
        `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`)
      );
    },

    getLatestCalculationWeight() {
      const sorted = this.getWeightsSorted();
      if (sorted.length > 0 && Number(sorted[sorted.length - 1].weight) > 20) {
        return Number(sorted[sorted.length - 1].weight);
      }
      return Number(this.state?.profile?.weight) || 75;
    },

    estimateCardioKcalDetail({ modality = 'corrida_ar_livre', treadmillActivity = 'caminhada', speedKmh = 0, inclinePct = 0, distanceKm = 0, durationSec = 0, pace = '', elevationGainM = 0, weightKg = null }) {
      const w = (weightKg !== null && weightKg !== undefined && Number(weightKg) > 20)
        ? Number(weightKg)
        : this.getLatestCalculationWeight();
      const dist = Math.max(0, Number(distanceKm) || 0);
      const elev = Math.max(0, Number(elevationGainM) || 0);
      let durMin = Math.max(0, Number(durationSec) || 0) / 60;

      if (modality === 'esteira') {
        let spd = Math.max(0, Number(speedKmh) || 0);
        if (spd <= 0 && dist > 0 && durMin > 0) {
          spd = dist / (durMin / 60);
        } else if (spd <= 0 && pace) {
          const paceMin = parsePaceToMinutes(pace);
          if (paceMin > 0) spd = 60 / paceMin;
        }
        if (durMin <= 0 && dist > 0 && spd > 0) {
          durMin = (dist / spd) * 60;
        }
        return Calc.estimateTreadmillAcsmKcal({
          weightKg: w,
          speedKmh: spd,
          inclinePct,
          durationMin: durMin,
          activityType: treadmillActivity === 'corrida' ? 'corrida' : 'caminhada'
        });
      }

      // Demais modalidades: mantém o cálculo padrão existente intacto
      let calories = 0;
      if (dist > 0) {
        const base = Calc.estimateCardioSessionKcal({ weight: w, cardioDistanceKm: dist, cardioPace: pace });
        const climbBonus = Math.round((elev / 10) * 1.4 * (w / 70));
        calories = Math.max(10, base + climbBonus);
      } else if (durMin > 0) {
        calories = Math.round(6.5 * w * (durMin / 60));
      }
      return {
        calories,
        weightKg: Number(w.toFixed(1)),
        method: 'standard_cardio',
        lowReliability: false,
        reliabilityWarning: null
      };
    },

    estimateCardioKcal(params) {
      return this.estimateCardioKcalDetail(params || {}).calories;
    },

    saveCardioSession(entry, options = {}) {
      if (!Array.isArray(this.state.cardioSessions)) this.state.cardioSessions = [];
      const date = entry.date || getTodayISO();
      const time = (entry.time || '').trim() || '07:00';
      const modality = entry.modality || 'corrida_ar_livre';
      const isTreadmill = modality === 'esteira';
      const treadmillActivity = isTreadmill ? (entry.treadmillActivity === 'corrida' ? 'corrida' : 'caminhada') : null;

      let inclinePct = null;
      if (isTreadmill) {
        const rawInc = entry.incline_percentage ?? entry.inclinePct ?? 0;
        const parsedInc = Number(String(rawInc).replace(',', '.'));
        if (Number.isNaN(parsedInc) || parsedInc < 0 || parsedInc > 30) {
          throw new Error('A inclinação da esteira deve estar entre 0% e 30%.');
        }
        inclinePct = Number(parsedInc.toFixed(1));
      }

      let distanceKm = Number(String(entry.distanceKm ?? 0).replace(',', '.')) || 0;
      let durationSec = Math.max(0, Math.round(Number(entry.durationSec) || 0));
      let speedKmh = Math.max(0, Number(String(entry.speedKmh || 0).replace(',', '.')) || 0);
      let pace = (entry.pace || '').trim();
      const paceMin = parsePaceToMinutes(pace);

      // Completa automaticamente o 3º campo da tríade (Distância, Ritmo, Tempo)
      if (distanceKm > 0 && paceMin > 0 && durationSec <= 0) {
        durationSec = Math.max(1, Math.round(distanceKm * paceMin * 60));
      } else if (durationSec > 0 && paceMin > 0 && distanceKm <= 0) {
        distanceKm = (durationSec / 60) / paceMin;
      }

      if (isTreadmill) {
        if (distanceKm <= 0 && speedKmh > 0 && durationSec > 0) {
          distanceKm = speedKmh * (durationSec / 3600);
        } else if (speedKmh <= 0 && distanceKm > 0 && durationSec > 0) {
          speedKmh = distanceKm / (durationSec / 3600);
        } else if (speedKmh <= 0 && paceMin > 0) {
          speedKmh = 60 / paceMin;
        } else if (durationSec <= 0 && distanceKm > 0 && speedKmh > 0) {
          durationSec = Math.round((distanceKm / speedKmh) * 3600);
        }
      }

      if (distanceKm <= 0 && durationSec <= 0) {
        throw new Error('Informe ao menos a distância (km) ou o tempo decorrido.');
      }
      if (isTreadmill && speedKmh <= 0 && !pace) {
        throw new Error('Para esteira, informe ao menos dois campos entre distância, ritmo e tempo.');
      }

      if (!pace && distanceKm > 0 && durationSec > 0) {
        const secPerKm = Math.round(durationSec / distanceKm);
        const pm = Math.floor(secPerKm / 60);
        const ps = secPerKm % 60;
        pace = `${pm}:${String(ps).padStart(2, '0')}`;
      } else if (!pace && speedKmh > 0) {
        const secPerKm = Math.round(3600 / speedKmh);
        pace = `${Math.floor(secPerKm / 60)}:${String(secPerKm % 60).padStart(2, '0')}`;
      } else if (pace && paceMin > 0 && !pace.includes(':')) {
        const secPerKm = Math.round(paceMin * 60);
        pace = `${Math.floor(secPerKm / 60)}:${String(secPerKm % 60).padStart(2, '0')}`;
      }

      const elevationGainM = entry.elevationGainM !== '' && entry.elevationGainM !== null && entry.elevationGainM !== undefined
        ? Math.max(0, Number(entry.elevationGainM) || 0)
        : 0;

      const calcWeight = (entry.calculation_weight !== undefined && entry.calculation_weight !== null && Number(entry.calculation_weight) > 20)
        ? Number(entry.calculation_weight)
        : this.getLatestCalculationWeight();

      const estDetail = this.estimateCardioKcalDetail({
        modality,
        treadmillActivity: treadmillActivity || 'caminhada',
        speedKmh,
        inclinePct: inclinePct || 0,
        distanceKm,
        durationSec,
        pace,
        elevationGainM,
        weightKg: calcWeight
      });

      const caloriesKcal = Number(entry.caloriesKcal) > 0
        ? Math.round(Number(entry.caloriesKcal))
        : estDetail.calories;

      const existingRec = entry.id ? this.state.cardioSessions.find((c) => c.id === entry.id) : null;
      const routePoints = Array.isArray(entry.routePoints)
        ? entry.routePoints
        : (Array.isArray(existingRec?.routePoints) ? existingRec.routePoints : []);
      const splits = Array.isArray(entry.splits)
        ? entry.splits
        : (Array.isArray(existingRec?.splits) ? existingRec.splits : []);

      const record = {
        id: entry.id || generateId('crd'),
        date,
        time,
        title: String(entry.title || (isTreadmill ? `Esteira (${treadmillActivity === 'corrida' ? 'Corrida' : 'Caminhada'})` : 'Corrida / Cardio')).trim(),
        modality,
        treadmillActivity,
        speedKmh: speedKmh > 0 ? Number(speedKmh.toFixed(2)) : null,
        incline_percentage: inclinePct,
        calculation_method: estDetail.method || 'standard_cardio',
        calculation_weight: Number(calcWeight.toFixed(1)),
        distanceKm: Number(distanceKm.toFixed(2)),
        durationSec,
        elapsedTotalSec: Math.max(durationSec, Math.round(Number(entry.elapsedTotalSec ?? existingRec?.elapsedTotalSec ?? durationSec) || durationSec)),
        durationText: entry.durationText || '',
        pace,
        elevationGainM: Math.round(elevationGainM),
        maxElevationM: Number.isFinite(Number(entry.maxElevationM)) ? Math.round(Number(entry.maxElevationM)) : (existingRec?.maxElevationM ?? null),
        caloriesKcal,
        routePoints,
        splits,
        source: entry.source || 'manual', // strava_ocr | strava_api | manual | gps_live | gpx_import
        stravaId: entry.stravaId ? String(entry.stravaId) : (existingRec?.stravaId || null),
        notes: String(entry.notes || '').trim(),
        description: String(entry.description ?? existingRec?.description ?? '').trim(),
        privateNotes: String(entry.privateNotes ?? existingRec?.privateNotes ?? '').trim(),
        activityTag: String(entry.activityTag ?? existingRec?.activityTag ?? '').trim(),
        rpe: (entry.rpe !== undefined && entry.rpe !== null && entry.rpe !== '') ? Math.min(10, Math.max(1, Number(entry.rpe) || 5)) : (existingRec?.rpe ?? null),
        mapStyle: String(entry.mapStyle ?? existingRec?.mapStyle ?? 'standard'),
        gearId: entry.gearId ?? existingRec?.gearId ?? null,
        visibility: String(entry.visibility ?? existingRec?.visibility ?? 'everyone'),
        hideStartEnd: Boolean(entry.hideStartEnd ?? existingRec?.hideStartEnd ?? false),
        muteFeed: Boolean(entry.muteFeed ?? existingRec?.muteFeed ?? false),
        photoDataUrl: entry.photoDataUrl !== undefined ? (entry.photoDataUrl || null) : (existingRec?.photoDataUrl ?? null),
        locationName: String(entry.locationName ?? existingRec?.locationName ?? '').trim(),
        weatherTempC: Number.isFinite(Number(entry.weatherTempC)) ? Math.round(Number(entry.weatherTempC)) : (existingRec?.weatherTempC ?? null),
        updatedAt: new Date().toISOString()
      };

      const idx = entry.id ? this.state.cardioSessions.findIndex((c) => c.id === entry.id) : -1;
      if (idx !== -1) {
        record.createdAt = this.state.cardioSessions[idx].createdAt || record.updatedAt;
        this.state.cardioSessions[idx] = record;
      } else {
        record.createdAt = record.updatedAt;
        this.state.cardioSessions.push(record);
      }

      // Sincroniza automaticamente o Check-in de Cardio no Dashboard para essa data
      const daySessions = this.state.cardioSessions.filter((c) => c.date === date);
      const totalDayKm = Number(daySessions.reduce((s, c) => s + (Number(c.distanceKm) || 0), 0).toFixed(2));
      if (options && options.skipSave) {
        if (!this.state.workouts || typeof this.state.workouts !== 'object') this.state.workouts = {};
        const prevW = this.state.workouts[date] || {};
        this.state.workouts[date] = {
          ...prevW,
          cardio: true,
          cardioKm: totalDayKm || record.distanceKm,
          cardioPace: record.pace || '',
          updatedAt: new Date().toISOString()
        };
      } else {
        this.saveWorkout(date, {
          cardio: true,
          cardioKm: totalDayKm || record.distanceKm,
          cardioPace: record.pace || ''
        });
      }
      return record;
    },

    saveCardioSessionsBatch(entries) {
      if (!Array.isArray(entries) || entries.length === 0) return [];
      const saved = [];
      for (const item of entries) {
        saved.push(this.saveCardioSession(item, { skipSave: true }));
      }
      this.save();
      return saved;
    },

    deleteCardioSession(id) {
      if (!Array.isArray(this.state.cardioSessions)) return;
      const target = this.state.cardioSessions.find((c) => c.id === id);
      this.state.cardioSessions = this.state.cardioSessions.filter((c) => c.id !== id);
      this._markDeleted(id);
      if (target && target.date) {
        const remaining = this.state.cardioSessions.filter((c) => c.date === target.date);
        if (remaining.length === 0) {
          this.saveWorkout(target.date, { cardio: false, cardioKm: null, cardioPace: '' });
          return;
        }
        const totalKm = Number(remaining.reduce((s, c) => s + (Number(c.distanceKm) || 0), 0).toFixed(2));
        this.saveWorkout(target.date, { cardio: true, cardioKm: totalKm, cardioPace: remaining[0].pace || '' });
        return;
      }
      this.save();
    },

    getRunningGear() {
      const gear = Array.isArray(this.state.settings?.runningGear) ? this.state.settings.runningGear : [];
      const sessions = Array.isArray(this.state.cardioSessions) ? this.state.cardioSessions : [];
      return gear.map((g) => {
        const loggedKm = sessions
          .filter((s) => s.gearId === g.id)
          .reduce((sum, s) => sum + (Number(s.distanceKm) || 0), 0);
        const totalKm = Number(((Number(g.initialKm) || 0) + loggedKm).toFixed(1));
        return { ...g, totalKm };
      });
    },

    saveRunningGear({ id, name, brand = '', maxKm = 600, initialKm = 0 }) {
      const cleanName = String(name || '').trim();
      if (!cleanName) throw new Error('Informe o nome do tênis/equipamento.');
      if (!this.state.settings) this.state.settings = {};
      if (!Array.isArray(this.state.settings.runningGear)) this.state.settings.runningGear = [];
      const rec = {
        id: id || generateId('gear'),
        name: cleanName,
        brand: String(brand || '').trim(),
        maxKm: Math.max(100, Number(maxKm) || 600),
        initialKm: Math.max(0, Number(initialKm) || 0),
        updatedAt: new Date().toISOString()
      };
      const idx = this.state.settings.runningGear.findIndex((g) => g.id === rec.id);
      if (idx !== -1) this.state.settings.runningGear[idx] = rec;
      else this.state.settings.runningGear.push(rec);
      this.save();
      return rec;
    },

    deleteRunningGear(id) {
      if (!Array.isArray(this.state.settings?.runningGear)) return;
      this.state.settings.runningGear = this.state.settings.runningGear.filter((g) => g.id !== id);
      this.save();
    },

    getCardioYearSummary(year = new Date().getFullYear()) {
      const prefix = `${year}-`;
      const sessions = (Array.isArray(this.state.cardioSessions) ? this.state.cardioSessions : [])
        .filter((s) => String(s.date || '').startsWith(prefix));
      const totalKm = Number(sessions.reduce((sum, s) => sum + (Number(s.distanceKm) || 0), 0).toFixed(2));
      const totalSec = sessions.reduce((sum, s) => sum + (Number(s.durationSec) || 0), 0);
      const totalElevM = sessions.reduce((sum, s) => sum + (Number(s.elevationGainM) || 0), 0);
      const totalKcal = sessions.reduce((sum, s) => sum + (Number(s.caloriesKcal) || 0), 0);
      return { year, count: sessions.length, totalKm, totalSec, totalElevM, totalKcal };
    },

    getCardioPersonalRecords() {
      const sessions = Array.isArray(this.state.cardioSessions) ? this.state.cardioSessions : [];
      const targets = [1, 3, 5, 10];
      const bestByKm = { 1: null, 3: null, 5: null, 10: null };
      let longest = null;

      for (const s of sessions) {
        const dist = Number(s.distanceKm) || 0;
        const dur = Number(s.durationSec) || 0;
        if (dist > 0 && (!longest || dist > longest.distanceKm)) {
          longest = { id: s.id, distanceKm: dist, date: s.date, title: s.title, pace: s.pace || '—' };
        }
        // Usa splits reais de 1 km para melhor 1 km / 3 km / 5 km / 10 km consecutivos quando disponíveis
        const splits = Array.isArray(s.splits) ? s.splits : [];
        for (const k of targets) {
          if (splits.length >= k) {
            for (let i = 0; i <= splits.length - k; i++) {
              let sumSec = 0;
              for (let j = i; j < i + k; j++) sumSec += Number(splits[j].splitSec) || 0;
              if (sumSec > 30 && (!bestByKm[k] || sumSec < bestByKm[k].seconds)) {
                bestByKm[k] = { id: s.id, seconds: sumSec, paceSec: sumSec / k, date: s.date, title: s.title };
              }
            }
          } else if (dist >= k && dur > 30) {
            // Estima tempo proporcional na sessão inteira quando a sessão atingiu >= k km sem splits
            const estSec = Math.round((dur / dist) * k);
            if (!bestByKm[k] || estSec < bestByKm[k].seconds) {
              bestByKm[k] = { id: s.id, seconds: estSec, paceSec: estSec / k, date: s.date, title: s.title };
            }
          }
        }
      }
      return { bestByKm, longest };
    },

    // --- EXERCÍCIOS: TREINOS PERSONALIZADOS (TEMPLATES) ---
    getWorkoutTemplates() {
      return Array.isArray(this.state.workoutTemplates) ? [...this.state.workoutTemplates] : [];
    },

    saveWorkoutTemplate(tpl) {
      if (!Array.isArray(this.state.workoutTemplates)) this.state.workoutTemplates = [];
      const name = String(tpl.name || '').trim();
      if (!name) throw new Error('Informe um nome para o treino (ex.: Treino A — Peito e Tríceps).');
      const exercises = Array.isArray(tpl.exercises) ? tpl.exercises.map((ex) => ({
        exerciseId: ex.exerciseId,
        namePt: ex.namePt || ex.name || '',
        group: ex.group || '',
        targetSets: Math.max(1, Math.min(20, Number(ex.targetSets) || 3)),
        targetReps: String(ex.targetReps || '10-12').trim(),
        restSec: Math.max(15, Math.min(600, Number(ex.restSec) || 90))
      })) : [];
      if (exercises.length === 0) throw new Error('Adicione ao menos 1 exercício ao treino.');

      const record = {
        id: tpl.id || generateId('tpl'),
        name,
        description: String(tpl.description || '').trim(),
        defaultRestSec: Math.max(15, Math.min(600, Number(tpl.defaultRestSec) || 90)),
        exercises,
        updatedAt: new Date().toISOString()
      };

      const idx = tpl.id ? this.state.workoutTemplates.findIndex((t) => t.id === tpl.id) : -1;
      if (idx !== -1) {
        record.createdAt = this.state.workoutTemplates[idx].createdAt || record.updatedAt;
        this.state.workoutTemplates[idx] = record;
      } else {
        record.createdAt = record.updatedAt;
        this.state.workoutTemplates.push(record);
      }

      this.save();
      return record;
    },

    deleteWorkoutTemplate(id) {
      if (!Array.isArray(this.state.workoutTemplates)) return;
      this.state.workoutTemplates = this.state.workoutTemplates.filter((t) => t.id !== id);
      this._markDeleted(id);
      this.save();
    },

    // --- EXERCÍCIOS: SESSÕES DE MUSCULAÇÃO E HISTÓRICO DE CARGAS ---
    getStrengthSessionsSorted() {
      const list = Array.isArray(this.state.strengthSessions) ? this.state.strengthSessions : [];
      return [...list].sort((a, b) =>
        `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`)
      );
    },

    saveStrengthSession(session) {
      if (!Array.isArray(this.state.strengthSessions)) this.state.strengthSessions = [];
      const date = session.date || getTodayISO();
      const now = new Date();
      const time = (session.time || '').trim() || `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const exercises = Array.isArray(session.exercises)
        ? session.exercises
          .map((ex) => ({
            exerciseId: ex.exerciseId,
            namePt: ex.namePt || '',
            group: ex.group || '',
            sets: (Array.isArray(ex.sets) ? ex.sets : [])
              .filter((s) => (Number(s.reps) > 0 || Number(s.weightKg) > 0))
              .map((s) => ({
                weightKg: Math.max(0, Number(s.weightKg) || 0),
                reps: Math.max(0, Math.round(Number(s.reps) || 0)),
                done: s.done !== false
              }))
          }))
          .filter((ex) => ex.sets.length > 0)
        : [];

      if (exercises.length === 0) {
        throw new Error('Registre ao menos uma série com carga ou repetições antes de salvar.');
      }

      let totalVolumeKg = 0;
      let totalSets = 0;
      for (const ex of exercises) {
        for (const s of ex.sets) {
          totalSets++;
          totalVolumeKg += (Number(s.weightKg) || 0) * (Number(s.reps) || 0);
        }
      }

      const durationSec = Math.max(60, Math.round(Number(session.durationSec) || (totalSets * 150)));
      const durationMin = Math.max(1, Math.round(durationSec / 60));
      const w = Number(this.state?.profile?.weight) || 75;
      const caloriesKcal = Number(session.caloriesKcal) > 0
        ? Math.round(Number(session.caloriesKcal))
        : Calc.estimateStrengthSessionKcal({ weight: w, strengthDurationMin: durationMin });

      const record = {
        id: session.id || generateId('str'),
        date,
        time,
        templateId: session.templateId || null,
        templateName: String(session.templateName || 'Treino de Musculação').trim(),
        durationSec,
        caloriesKcal,
        totalVolumeKg: Math.round(totalVolumeKg),
        totalSets,
        exercises,
        notes: String(session.notes || '').trim(),
        createdAt: session.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const idx = session.id ? this.state.strengthSessions.findIndex((s) => s.id === session.id) : -1;
      if (idx !== -1) {
        this.state.strengthSessions[idx] = record;
      } else {
        this.state.strengthSessions.push(record);
      }

      // Sincroniza Check-in de Musculação no Dashboard sem sobrescrever duração já informada pelo usuário
      const existingW = this.state.workouts && this.state.workouts[date] ? this.state.workouts[date] : null;
      const keepMin = existingW && Number(existingW.strengthMin) > 0
        ? Number(existingW.strengthMin)
        : (durationMin >= 10 ? durationMin : (Number(this.state?.profile?.strengthDurationMin) || 60));
      this.saveWorkout(date, {
        strength: true,
        strengthMin: keepMin
      });
      return record;
    },

    logQuickExerciseLoad({ date, exerciseId, namePt, group, sets, notes }) {
      const targetDate = date || getTodayISO();
      // Se já existe uma sessão avulsa do mesmo dia ("Registro Avulso"), agrega nela
      if (!Array.isArray(this.state.strengthSessions)) this.state.strengthSessions = [];
      const existing = this.state.strengthSessions.find((s) => s.date === targetDate && !s.templateId && s.templateName === 'Registro de Cargas do Dia');
      if (existing) {
        const exIdx = existing.exercises.findIndex((e) => e.exerciseId === exerciseId);
        if (exIdx !== -1) {
          existing.exercises[exIdx].sets = [...existing.exercises[exIdx].sets, ...sets];
        } else {
          existing.exercises.push({ exerciseId, namePt, group, sets });
        }
        return this.saveStrengthSession({ ...existing, notes: notes || existing.notes });
      }
      return this.saveStrengthSession({
        date: targetDate,
        templateId: null,
        templateName: 'Registro de Cargas do Dia',
        exercises: [{ exerciseId, namePt, group, sets }],
        notes: notes || ''
      });
    },

    deleteStrengthSession(id) {
      if (!Array.isArray(this.state.strengthSessions)) return;
      this.state.strengthSessions = this.state.strengthSessions.filter((s) => s.id !== id);
      this._markDeleted(id);
      this.save();
    },

    getExerciseLoadHistory(exerciseId) {
      const sessions = Array.isArray(this.state.strengthSessions) ? this.state.strengthSessions : [];
      const chrono = [...sessions].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
      const history = [];
      let prWeightKg = 0;

      for (const s of chrono) {
        const matched = (s.exercises || []).filter((e) => e.exerciseId === exerciseId);
        if (matched.length === 0) continue;
        const allSets = matched.flatMap((m) => m.sets || []);
        if (allSets.length === 0) continue;

        let maxWeight = 0;
        let bestSet = allSets[0];
        let volume = 0;
        for (const st of allSets) {
          const wk = Number(st.weightKg) || 0;
          const rp = Number(st.reps) || 0;
          volume += wk * rp;
          if (wk > maxWeight || (wk === maxWeight && rp > (Number(bestSet.reps) || 0))) {
            maxWeight = wk;
            bestSet = st;
          }
        }
        if (maxWeight > prWeightKg) prWeightKg = maxWeight;
        history.push({
          sessionId: s.id,
          date: s.date,
          time: s.time,
          maxWeightKg: maxWeight,
          bestSet,
          totalVolumeKg: Math.round(volume),
          sets: allSets
        });
      }

      return {
        history,
        prWeightKg,
        lastEntry: history.length > 0 ? history[history.length - 1] : null
      };
    },

    // --- CHECK-IN DE TREINO DIÁRIO ---
    getWorkout(isoDate) {
      const map = this.state.workouts && typeof this.state.workouts === 'object' ? this.state.workouts : {};
      const entry = map[isoDate];
      if (!entry) {
        return {
          strength: false,
          strengthMin: this.state.profile.strengthDurationMin || null,
          cardio: false,
          cardioKm: this.state.profile.cardioDistanceKm || null,
          cardioPace: this.state.profile.cardioPace || ''
        };
      }
      return {
        strength: Boolean(entry.strength),
        strengthMin: entry.strengthMin ?? (this.state.profile.strengthDurationMin || null),
        cardio: Boolean(entry.cardio),
        cardioKm: entry.cardioKm ?? (this.state.profile.cardioDistanceKm || null),
        cardioPace: entry.cardioPace ?? (this.state.profile.cardioPace || '')
      };
    },

    saveWorkout(isoDate, patch) {
      if (!isoDate) return;
      if (!this.state.workouts || typeof this.state.workouts !== 'object') {
        this.state.workouts = {};
      }
      const prev = this.getWorkout(isoDate);
      const next = {
        strength: patch.strength !== undefined ? Boolean(patch.strength) : prev.strength,
        strengthMin: patch.strengthMin !== undefined
          ? (patch.strengthMin === '' || patch.strengthMin === null ? null : Number(patch.strengthMin))
          : prev.strengthMin,
        cardio: patch.cardio !== undefined ? Boolean(patch.cardio) : prev.cardio,
        cardioKm: patch.cardioKm !== undefined
          ? (patch.cardioKm === '' || patch.cardioKm === null ? null : Number(patch.cardioKm))
          : prev.cardioKm,
        cardioPace: patch.cardioPace !== undefined ? String(patch.cardioPace || '').trim() : prev.cardioPace,
        updatedAt: new Date().toISOString()
      };
      if (!next.strength && !next.cardio) {
        delete this.state.workouts[isoDate];
      } else {
        this.state.workouts[isoDate] = next;
      }
      this.save();
      return next;
    },

    getWeeklyWorkoutsSummary(anchorIsoDate) {
      const anchorIso = anchorIsoDate || getTodayISO();
      const d = parseISODate(anchorIso);
      // Semana segunda-feira -> domingo
      const dow = d.getDay(); // 0=Dom..6=Sab
      const diffToMon = dow === 0 ? -6 : (1 - dow);
      const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() + diffToMon);
      const days = [];
      let strengthCount = 0;
      let cardioCount = 0;
      let totalCardioKm = 0;
      const allCardio = Array.isArray(this.state.cardioSessions) ? this.state.cardioSessions : [];

      for (let i = 0; i < 7; i++) {
        const cur = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
        const iso = toISODate(cur);
        const w = (this.state.workouts && this.state.workouts[iso]) || null;
        const dayCardio = allCardio.filter((c) => c.date === iso);
        const hasStr = Boolean(w && w.strength);
        const hasCar = dayCardio.length > 0;
        if (hasStr) strengthCount++;
        if (hasCar) {
          cardioCount++;
          totalCardioKm += dayCardio.reduce((sum, c) => sum + (Number(c.distanceKm) || 0), 0);
        }
        days.push({ date: iso, strength: hasStr, cardio: hasCar });
      }

      const todayCardioSessions = allCardio.filter((c) => c.date === anchorIso);
      const todayCardioKm = Number(todayCardioSessions.reduce((s, c) => s + (Number(c.distanceKm) || 0), 0).toFixed(2));
      const todayCardioKcal = Math.round(todayCardioSessions.reduce((s, c) => s + (Number(c.caloriesKcal) || 0), 0));
      const baseWorkout = this.getWorkout(anchorIso);
      const todayWorkout = {
        ...baseWorkout,
        cardio: todayCardioSessions.length > 0,
        cardioKm: todayCardioSessions.length > 0 ? todayCardioKm : null,
        cardioPace: todayCardioSessions[0]?.pace || '',
        cardioKcal: todayCardioKcal,
        cardioSessionsCount: todayCardioSessions.length
      };

      const p = this.state.profile;
      const strengthKcalToday = todayWorkout.strength
        ? Calc.estimateStrengthSessionKcal({ weight: p.weight, strengthDurationMin: todayWorkout.strengthMin || p.strengthDurationMin || 60 })
        : 0;
      const cardioKcalToday = todayCardioKcal;

      return {
        days,
        strengthCount,
        strengthGoal: Number(p.strengthFrequency) || 0,
        cardioCount,
        cardioGoal: Number(p.cardioFrequency) || 0,
        totalCardioKm: Number(totalCardioKm.toFixed(1)),
        todayWorkout,
        todayEstimatedKcal: strengthKcalToday + cardioKcalToday
      };
    },

    // --- BALANÇO CALÓRICO SEMANAL (JANELA DE 7 DIAS) ---
    getWeeklyCalorieBalance(anchorIsoDate) {
      const anchor = anchorIsoDate || getTodayISO();
      const goal = Math.max(1, Number(this.state.profile.caloriesGoal) || 2000);
      const days = [];
      let loggedDays = 0;
      let totalConsumed = 0;
      let totalLoggedGoal = 0;

      for (let offset = -6; offset <= 0; offset++) {
        const iso = shiftISODate(anchor, offset);
        const totals = this.getDayTotals(iso);
        const hasMeals = totals.mealCount > 0;
        if (hasMeals) {
          loggedDays++;
          totalConsumed += totals.calories;
          totalLoggedGoal += goal;
        }
        const dObj = parseISODate(iso);
        const wd = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][dObj.getDay()];
        days.push({
          date: iso,
          weekday: wd,
          consumed: Math.round(totals.calories),
          goal: Math.round(goal),
          diff: hasMeals ? Math.round(totals.calories - goal) : null,
          hasMeals
        });
      }

      const balanceVsGoal = Math.round(totalConsumed - totalLoggedGoal); // negativo = folga/abaixo da meta, positivo = acima
      const avgConsumed = loggedDays > 0 ? Math.round(totalConsumed / loggedDays) : 0;

      return {
        days,
        loggedDays,
        dailyGoal: Math.round(goal),
        totalConsumed: Math.round(totalConsumed),
        totalLoggedGoal: Math.round(totalLoggedGoal),
        balanceVsGoal,
        avgConsumed
      };
    },

    // --- METAS SEMANAIS DE MACROS & FIBRAS (COMPENSAÇÃO SEG–DOM) ---
    getWeeklyMacrosBudget(anchorIsoDate) {
      const anchor = anchorIsoDate || getTodayISO();
      const anchorDate = parseISODate(anchor);
      // Semana segunda (0) a domingo (6)
      const jsDay = anchorDate.getDay(); // 0=Dom..6=Sáb
      const mondayOffset = jsDay === 0 ? -6 : 1 - jsDay;
      const mondayIso = shiftISODate(anchor, mondayOffset);
      const sundayIso = shiftISODate(mondayIso, 6);
      const dayOfWeekIndex = Math.abs(mondayOffset) + 1; // 1=Seg..7=Dom
      const remainingDaysAfterAnchor = Math.max(0, 7 - dayOfWeekIndex);

      const p = this.state.profile || {};
      const defs = [
        { key: 'protein', label: 'Proteínas', unit: 'g', dailyGoal: Math.max(1, Number(p.proteinGoal) || 150), color: '#A3E635' },
        { key: 'carbs', label: 'Carboidratos', unit: 'g', dailyGoal: Math.max(1, Number(p.carbsGoal) || 220), color: '#22D3EE' },
        { key: 'fat', label: 'Gorduras', unit: 'g', dailyGoal: Math.max(1, Number(p.fatGoal) || 65), color: '#FB7185' },
        { key: 'fiber', label: 'Fibras', unit: 'g', dailyGoal: Math.max(1, Number(p.fiberGoal) || 30), color: '#A78BFA' }
      ];

      const totals = { protein: 0, carbs: 0, fat: 0, fiber: 0, calories: 0 };
      let loggedDays = 0;
      const dailyBreakdown = [];
      const wdNames = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

      for (let i = 0; i < 7; i++) {
        const iso = shiftISODate(mondayIso, i);
        const dt = this.getDayTotals(iso);
        const hasMeals = dt.mealCount > 0;
        if (hasMeals) loggedDays++;
        totals.protein += Number(dt.protein) || 0;
        totals.carbs += Number(dt.carbs) || 0;
        totals.fat += Number(dt.fat) || 0;
        totals.fiber += Number(dt.fiber) || 0;
        totals.calories += Number(dt.calories) || 0;
        dailyBreakdown.push({
          date: iso,
          weekday: wdNames[i],
          hasMeals,
          protein: dt.protein,
          carbs: dt.carbs,
          fat: dt.fat,
          fiber: dt.fiber
        });
      }

      const items = defs.map((d) => {
        const weeklyGoal = Number((d.dailyGoal * 7).toFixed(1));
        const consumed = Number(totals[d.key].toFixed(1));
        const remaining = Number(Math.max(0, weeklyGoal - consumed).toFixed(1));
        const excess = Number(Math.max(0, consumed - weeklyGoal).toFixed(1));
        const pct = Number(((consumed / Math.max(1, weeklyGoal)) * 100).toFixed(1));
        const perRemainingDay = remainingDaysAfterAnchor > 0
          ? Number((remaining / remainingDaysAfterAnchor).toFixed(1))
          : remaining;
        const deltaPerDay = remainingDaysAfterAnchor > 0
          ? Number((perRemainingDay - d.dailyGoal).toFixed(1))
          : Number((remaining - d.dailyGoal).toFixed(1));
        return {
          ...d,
          weeklyGoal,
          consumed,
          remaining,
          excess,
          pct,
          perRemainingDay,
          deltaPerDay
        };
      });

      return {
        mondayIso,
        sundayIso,
        anchorIso: anchor,
        dayOfWeekIndex,
        remainingDaysAfterAnchor,
        loggedDays,
        dailyBreakdown,
        items
      };
    },

    // --- SEQUÊNCIA DE CONSISTÊNCIA (STREAKS) ---
    getConsistencyStreaks(anchorIsoDate) {
      const anchor = anchorIsoDate || getTodayISO();
      const p = this.state.profile;
      const protTarget = Math.max(1, Number(p.proteinGoal) || 140) * 0.90;
      const waterTargetMl = Math.max(500, (Number(p.waterGoalLiters) || 2.5) * 1000) * 0.90;

      const evalDay = (iso) => {
        const totals = this.getDayTotals(iso);
        const waterMl = this.getHydrationTotalMl(iso);
        return {
          hasMeals: totals.mealCount > 0,
          hitProtein: totals.protein >= protTarget,
          hitWater: waterMl >= waterTargetMl
        };
      };

      const computeStreak = (predicateKey) => {
        let streak = 0;
        const todayEval = evalDay(anchor);
        // Se hoje ainda não bateu, começa contando a partir de ontem (para não zerar logo de manhã)
        let cursorOffset = todayEval[predicateKey] ? 0 : -1;
        for (let step = 0; step < 365; step++) {
          const iso = shiftISODate(anchor, cursorOffset - step);
          const res = evalDay(iso);
          if (res[predicateKey]) {
            streak++;
          } else {
            break;
          }
        }
        return streak;
      };

      const last7Days = [];
      for (let offset = -6; offset <= 0; offset++) {
        const iso = shiftISODate(anchor, offset);
        const dObj = parseISODate(iso);
        const wd = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'][dObj.getDay()];
        const res = evalDay(iso);
        last7Days.push({ date: iso, shortDay: wd, ...res });
      }

      return {
        loggingStreak: computeStreak('hasMeals'),
        proteinStreak: computeStreak('hitProtein'),
        waterStreak: computeStreak('hitWater'),
        last7Days
      };
    },

    // --- META DE PESO & MÉDIA MÓVEL DE 7 DIAS ---
    getWeightGoalProgress() {
      const sorted = this.getWeightsSorted();
      const targetWeight = this.state.profile.targetWeight ? Number(this.state.profile.targetWeight) : null;
      const startWeight = sorted.length > 0 ? sorted[0].weight : (Number(this.state.profile.weight) || null);
      const latestWeight = sorted.length > 0 ? sorted[sorted.length - 1].weight : (Number(this.state.profile.weight) || null);

      // Média móvel dos últimos 7 dias a partir do registro mais recente
      let movingAvg7d = null;
      let movingAvgCount = 0;
      if (sorted.length > 0) {
        const latestIso = sorted[sorted.length - 1].date;
        const cutoffIso = shiftISODate(latestIso, -6);
        const windowEntries = sorted.filter((w) => w.date >= cutoffIso && w.date <= latestIso);
        movingAvgCount = windowEntries.length;
        if (windowEntries.length >= 2) {
          movingAvg7d = Number((windowEntries.reduce((s, w) => s + w.weight, 0) / windowEntries.length).toFixed(2));
        }
      }

      const effectiveCurrent = movingAvg7d !== null ? movingAvg7d : latestWeight;
      let pct = 0;
      let remainingKg = null;
      let achievedKg = null;
      let direction = 'loss'; // loss | gain | maintain

      if (targetWeight && startWeight && effectiveCurrent) {
        const totalDelta = targetWeight - startWeight;
        if (Math.abs(totalDelta) < 0.1) {
          direction = 'maintain';
          remainingKg = Number((effectiveCurrent - targetWeight).toFixed(1));
          pct = Math.abs(remainingKg) <= 0.5 ? 100 : Math.max(0, Math.round(100 - Math.abs(remainingKg) * 15));
        } else if (totalDelta < 0) {
          // Emagrecimento (meta menor que peso inicial)
          direction = 'loss';
          achievedKg = Number((startWeight - effectiveCurrent).toFixed(2));
          remainingKg = Number(Math.max(0, effectiveCurrent - targetWeight).toFixed(2));
          pct = Math.max(0, Math.min(100, Math.round((achievedKg / (startWeight - targetWeight)) * 100)));
        } else {
          // Ganho de peso (meta maior que peso inicial)
          direction = 'gain';
          achievedKg = Number((effectiveCurrent - startWeight).toFixed(2));
          remainingKg = Number(Math.max(0, targetWeight - effectiveCurrent).toFixed(2));
          pct = Math.max(0, Math.min(100, Math.round((achievedKg / (targetWeight - startWeight)) * 100)));
        }
      }

      return {
        startWeight,
        latestWeight,
        movingAvg7d,
        movingAvgCount,
        effectiveCurrent,
        targetWeight,
        achievedKg,
        remainingKg,
        pct,
        direction
      };
    },

    // --- BACKUP, IMPORTAÇÃO E EXPORTAÇÃO ---
    exportJSON() {
      const cleanState = {
        ...this.state,
        settings: sanitizeSettingsForExport(this.state?.settings)
      };
      const satelliteData = readSatelliteData();
      return JSON.stringify(
        {
          ...cleanState,
          satelliteData,
          exportedAt: new Date().toISOString()
        },
        null,
        2
      );
    },

    inspectBackupJSON(rawJson) {
      let parsed;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        throw new Error('Arquivo JSON inválido ou corrompido. Verifique o arquivo selecionado.');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Estrutura de backup inválida (o arquivo não contém um objeto NutriTrack).');
      }
      const hasRecognizedRoot = Boolean(
        parsed.profile ||
        Array.isArray(parsed.foods) ||
        Array.isArray(parsed.meals) ||
        Array.isArray(parsed.weights) ||
        Array.isArray(parsed.medications)
      );
      if (!hasRecognizedRoot) {
        throw new Error('Estrutura de backup não reconhecida como backup do NutriTrack Pro.');
      }
      try {
        validateStateStructure(parsed, true);
      } catch (structErr) {
        throw new Error(`Backup inválido: ${structErr.message}`);
      }

      const calHistory = Array.isArray(parsed.satelliteData?.calisthenics?.history)
        ? parsed.satelliteData.calisthenics.history.length
        : 0;

      return {
        parsed,
        schemaVersion: parsed.schemaVersion || 1,
        exportedAt: parsed.exportedAt || parsed.updatedAt || null,
        ownerName: parsed.profile?.name || '',
        counts: {
          meals: Array.isArray(parsed.meals) ? parsed.meals.length : 0,
          foods: Array.isArray(parsed.foods) ? parsed.foods.length : 0,
          weights: Array.isArray(parsed.weights) ? parsed.weights.length : 0,
          cardio: Array.isArray(parsed.cardioSessions) ? parsed.cardioSessions.length : 0,
          strength: Array.isArray(parsed.strengthSessions) ? parsed.strengthSessions.length : 0,
          medications: Array.isArray(parsed.medications) ? parsed.medications.length : 0,
          applications: Array.isArray(parsed.applications) ? parsed.applications.length : 0,
          assessments: Array.isArray(parsed.assessments) ? parsed.assessments.length : 0,
          calisthenicsSessions: calHistory
        }
      };
    },

    hasPreImportBackup() {
      try {
        return Boolean(global.localStorage.getItem(PRE_IMPORT_BACKUP_KEY));
      } catch {
        return false;
      }
    },

    getPreImportBackupInfo() {
      try {
        const raw = global.localStorage.getItem(PRE_IMPORT_BACKUP_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return {
          savedAt: parsed.savedAt || null,
          mealsCount: Array.isArray(parsed.state?.meals) ? parsed.state.meals.length : 0
        };
      } catch {
        return null;
      }
    },

    undoLastImport() {
      const raw = global.localStorage.getItem(PRE_IMPORT_BACKUP_KEY);
      if (!raw) {
        throw new Error('Nenhum backup pré-importação disponível para desfazer.');
      }
      const snap = JSON.parse(raw);
      if (!snap || !snap.state) {
        throw new Error('Backup pré-importação inválido.');
      }
      this.state = this.migrateIfNeeded(snap.state);
      restoreSatelliteData(snap.satelliteData);
      this.save();
      try { global.localStorage.removeItem(PRE_IMPORT_BACKUP_KEY); } catch { /* ignore */ }
      return this.state;
    },

    importJSON(rawJson) {
      const inspection = this.inspectBackupJSON(rawJson);
      const parsed = inspection.parsed;

      // Salva cópia automática do estado atual ANTES de substituir — se falhar, ABORTA a importação!
      if (this.state) {
        const preBackupPayload = JSON.stringify({
          savedAt: new Date().toISOString(),
          state: this.state,
          satelliteData: readSatelliteData()
        });
        try {
          global.localStorage.setItem(PRE_IMPORT_BACKUP_KEY, preBackupPayload);
        } catch (bkErr) {
          purgeDisposableCaches();
          try {
            global.localStorage.setItem(PRE_IMPORT_BACKUP_KEY, preBackupPayload);
          } catch {
            throw new Error('Importação cancelada: não foi possível gravar a cópia de segurança do estado atual (armazenamento cheio). Exporte um backup manual primeiro.');
          }
        }
      }

      // Nunca planta usdaApiKey vinda de arquivo de backup externo no cofre local
      const sanitizedParsed = {
        ...parsed,
        settings: parsed.settings && typeof parsed.settings === 'object'
          ? sanitizeSettingsForExport(parsed.settings)
          : parsed.settings
      };
      this.state = this.migrateIfNeeded(sanitizedParsed);
      this.state.onboardingCompleted = true;
      this.lastCorruptionEvent = null;
      this.lastCorruptionRaw = null;
      this.corruptionBannerDismissed = false;
      if (parsed.satelliteData) {
        restoreSatelliteData(parsed.satelliteData);
      }
      this.save();
      return this.state;
    },

    exportCSV() {
      const sep = ';';
      const esc = (v) => `"${String(v === null || v === undefined ? '' : v).replace(/"/g, '""')}"`;
      const lines = [];

      lines.push(['DATA', 'CALORIAS_KCAL', 'PROTEINAS_G', 'CARBOIDRATOS_G', 'GORDURAS_G', 'FIBRAS_G', 'AGUA_ML', 'REFEICOES', 'META_KCAL', 'META_PROT_G'].join(sep));
      const allDates = new Set([
        ...this.state.meals.map((m) => m.date),
        ...Object.keys(this.state.hydration)
      ]);
      const sortedDates = Array.from(allDates).sort();
      const p = this.state.profile;

      for (const d of sortedDates) {
        const t = this.getDayTotals(d);
        const w = this.getHydrationTotalMl(d);
        lines.push([
          d,
          t.calories.toFixed(1).replace('.', ','),
          t.protein.toFixed(1).replace('.', ','),
          t.carbs.toFixed(1).replace('.', ','),
          t.fat.toFixed(1).replace('.', ','),
          t.fiber.toFixed(1).replace('.', ','),
          w,
          t.mealCount,
          p.caloriesGoal,
          p.proteinGoal
        ].map(esc).join(sep));
      }

      lines.push('');
      lines.push(['DATA', 'HORARIO', 'REFEICAO', 'ALIMENTO', 'QUANTIDADE', 'UNIDADE', 'CALORIAS_KCAL', 'PROTEINAS_G', 'CARBOIDRATOS_G', 'GORDURAS_G', 'FIBRAS_G', 'FONTE'].join(sep));
      const sortedMeals = [...this.state.meals].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
      for (const m of sortedMeals) {
        const catObj = MEAL_CATEGORIES.find((c) => c.id === m.category);
        const catLabel = catObj ? catObj.label : m.category;
        for (const it of m.items) {
          lines.push([
            m.date,
            m.time || '',
            catLabel,
            it.name,
            String(it.quantity).replace('.', ','),
            it.unit,
            (it.nutrients.calories || 0).toFixed(1).replace('.', ','),
            (it.nutrients.protein || 0).toFixed(1).replace('.', ','),
            (it.nutrients.carbs || 0).toFixed(1).replace('.', ','),
            (it.nutrients.fat || 0).toFixed(1).replace('.', ','),
            (it.nutrients.fiber || 0).toFixed(1).replace('.', ','),
            SOURCE_LABELS[it.sourceType] || it.sourceType || ''
          ].map(esc).join(sep));
        }
      }

      const sortedApps = this.getApplicationsChronological();
      if (sortedApps.length > 0) {
        lines.push('');
        lines.push(['DATA_APLICACAO', 'HORA', 'DOSE_MG', 'PESO_KG', 'OBSERVACOES'].join(sep));
        for (const a of sortedApps) {
          lines.push([
            a.date,
            a.time || '',
            String(a.doseMg).replace('.', ','),
            a.weightKg !== null && a.weightKg !== undefined ? String(a.weightKg).replace('.', ',') : '',
            a.notes || ''
          ].map(esc).join(sep));
        }
      }

      return '\uFEFF' + lines.join('\r\n');
    },

    clearLogsOnly() {
      this.state.meals = [];
      this.state.hydration = {};
      this.state.weights = [];
      this.state.assessments = [];
      this.state.applications = [];
      this.state.workouts = {};
      this.state.medicationLogs = {};
      this.state.cardioSessions = [];
      this.state.strengthSessions = [];
      this.state.dailyWeights = {};
      this.save();
    },

    resetAllToFreshStart(options = {}) {
      // Decisão consciente declarada (v131 Item 2): preserva apenas a preferência visual de tema (dark/light),
      // limpando 100% dos satélites (calistenia, GPS, TACO override), cofre local de segredos, quarentenas,
      // estados transitórios, caches e alarmes nativos.
      const prevTheme = this.state?.settings?.theme || 'dark';
      let alarmPromise = Promise.resolve({ skipped: true });
      if (!options.skipStorageClear) {
        alarmPromise = this.clearAllUserLocalData({
          includeQuarantines: true,
          skipAlarmCancel: Boolean(options.skipAlarmCancel),
          timeoutMs: options.timeoutMs
        });
      } else if (!options.skipAlarmCancel) {
        alarmPromise = this.cancelAllNativeAlarms({ timeoutMs: options.timeoutMs });
      }
      this.state = createInitialState();
      this.state.settings.theme = prevTheme;
      this.save();
      return alarmPromise;
    }
  };

  const FutureIntegrations = {
    barcodeScanner: { supported: false, note: 'Estrutura preparada: campo `barcode` já existe no schema de alimentos.' },
    photoFoodAI: { supported: false, note: 'Estrutura preparada para estimativa multimodal por imagem.' },
    healthSync: { supported: false, providers: ['Apple Health', 'Google Fit'] },
    cloudSync: { supported: false, note: 'Substituir métodos do objeto Store por adaptador REST/Supabase/Firebase mantendo o mesmo contrato.' }
  };

  global.NutriData = {
    STORAGE_KEY,
    STORAGE_INVENTORY,
    SCHEMA_VERSION,
    MEAL_CATEGORIES,
    FOOD_CATEGORIES,
    UNITS,
    SOURCE_LABELS,
    PREPARATION_LABELS,
    MEDICATION_FREQUENCIES,
    Calc,
    Store,
    FutureIntegrations,
    toISODate,
    getTodayISO,
    shiftISODate,
    parseISODate,
    formatDateBR,
    formatNumber,
    formatInt,
    normalizeText,
    generateId,
    parsePaceToMinutes,
    formatPaceDisplay
  };
})(window);
