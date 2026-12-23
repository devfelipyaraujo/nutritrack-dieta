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
    ameixas: 'ameixa',
    picoles: 'picole'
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
    const cleaned = String(line || '')
      .replace(/^[-•*]\s*/, '')
      .replace(/[.!?]+$/, '')
      .trim();
    if (!cleaned) return [];
    // Divide por vírgula/ponto-e-vírgula (preservando decimais como "2,5") e depois por "e / com / mais" antes de quantidades
    const commaChunks = cleaned.split(/(?:,\s+|;\s*)/);
    const result = [];
    for (const chunk of commaChunks) {
      const subParts = chunk.split(/\s+(?:com|e|mais)\s+(?=(?:\d+(?:[.,]\d+)?|um|uma|dois|duas|tres|três|quatro|cinco|seis|sete|oito|nove|dez|meio|meia)\b)/i);
      for (const p of subParts) {
        const trimmed = p.replace(/^(?:e|com|mais)\s+/i, '').trim();
        if (trimmed) result.push(trimmed);
      }
    }
    return result;
  }

  /**
   * Detecta frases naturais faladas por voz (ex.: "almocei 180g de frango...", "jantei 2 ovos...")
   * Retorna { category, time, remainder } ou null se não houver prefixo de refeição.
   */
  function parseSpokenMealPrefix(line) {
    const original = String(line || '').trim();
    if (!original) return null;
    const norm = normalizeText(original);

    const patterns = [
      { re: /^(?:hoje\s+)?(?:eu\s+)?(?:tomei\s+)?(?:no\s+)?cafe\s+da\s+manha(?:\s+(?:com|foi|comi|tomei))?(?:\s*[:\-]\s*|\s+|$)/i, category: 'cafe_manha', time: '08:30' },
      { re: /^(?:hoje\s+)?(?:eu\s+)?(?:no\s+)?lanche\s+da\s+manha(?:\s+(?:com|foi|comi|tomei))?(?:\s*[:\-]\s*|\s+|$)/i, category: 'lanche_manha', time: '10:00' },
      { re: /^(?:hoje\s+)?(?:eu\s+)?(?:almoc(?:ei|o)|no\s+almoco)(?:\s+(?:foi|com|comi|tomei))?(?:\s*[:\-]\s*|\s+|$)/i, category: 'almoco', time: '12:30' },
      { re: /^(?:hoje\s+)?(?:eu\s+)?(?:lanch(?:ei|e)|no\s+lanche(?:\s+da\s+tarde)?|lanche\s+da\s+tarde)(?:\s+(?:foi|com|comi|tomei))?(?:\s*[:\-]\s*|\s+|$)/i, category: 'lanche_tarde', time: '15:30' },
      { re: /^(?:hoje\s+)?(?:eu\s+)?(?:jant(?:ei|ar|a)|no\s+jantar|na\s+janta)(?:\s+(?:foi|com|comi|tomei))?(?:\s*[:\-]\s*|\s+|$)/i, category: 'jantar', time: '19:30' },
      { re: /^(?:hoje\s+)?(?:eu\s+)?(?:ce(?:ei|ia)|na\s+ceia)(?:\s+(?:foi|com|comi|tomei))?(?:\s*[:\-]\s*|\s+|$)/i, category: 'ceia', time: '22:00' }
    ];

    for (const p of patterns) {
      const m = norm.match(p.re);
      if (m) {
        // Remove o mesmo comprimento aproximado do início (usando regex equivalente acento-tolerante no texto original)
        const tokenCount = m[0].trim().split(/\s+/).filter(Boolean).length;
        const origWords = original.split(/\s+/);
        const remainder = origWords.slice(tokenCount).join(' ').replace(/^[:\-,\s]+/, '').trim();
        return { category: p.category, time: p.time, remainder };
      }
    }

    // Remove verbos genéricos falados ("comi ...", "tomei ...", "bebi ...") mantendo o horário atual
    const genericVerb = norm.match(/^(?:hoje\s+)?(?:eu\s+)?(?:comi|tomei|bebi|consumi)\s+/i);
    if (genericVerb) {
      const tokenCount = genericVerb[0].trim().split(/\s+/).filter(Boolean).length;
      const remainder = original.split(/\s+/).slice(tokenCount).join(' ').trim();
      if (remainder) {
        return { category: null, time: null, remainder };
      }
    }

    return null;
  }

  function mapUnitToken(rawUnit) {
    const u = normalizeText(rawUnit || '');
    if (!u) return null;
    if (['g', 'gr', 'grs', 'grama', 'gramas'].includes(u)) return 'g';
    if (['kg', 'quilo', 'quilos'].includes(u)) return 'kg';
    if (['ml', 'mls', 'mililitro', 'mililitros'].includes(u)) return 'ml';
    if (['l', 'lt', 'litro', 'litros'].includes(u)) return 'l';
    if (['un', 'und', 'unid', 'unidade', 'unidades'].includes(u)) return 'unidade';
    if (['folha', 'folhas'].includes(u)) return 'folha';
    if (['fatia', 'fatias'].includes(u)) return 'fatia';
    if (['colher', 'colheres', 'cs', 'colher de sopa', 'colheres de sopa'].includes(u)) return 'colher de sopa';
    if (['colher de sobremesa', 'colheres de sobremesa'].includes(u)) return 'colher de sobremesa';
    if (['colher de cha', 'colheres de cha', 'cc'].includes(u)) return 'colher de chá';
    if (['concha', 'conchas', 'concha media', 'conchas medias'].includes(u)) return 'concha';
    if (['copo', 'copos'].includes(u)) return 'copo';
    if (['xicara', 'xicaras'].includes(u)) return 'xícara';
    if (['porcao', 'porcoes'].includes(u)) return 'porção';
    if (['scoop', 'scoops', 'dosador', 'dosadores'].includes(u)) return 'scoop';
    if (['file', 'files'].includes(u)) return 'filé';
    return null;
  }

  // =========================================================================
  // CONVERSOR DE MEDIDAS CASEIRAS BRASILEIRAS -> GRAMAS / ML POR ALIMENTO
  // =========================================================================

  /**
   * Retorna lista de medidas caseiras apropriadas para o alimento selecionado
   * (sempre começando pela unidade base do alimento, ex.: g, ml ou unidade).
   */
  function getHouseholdMeasuresForFood(food) {
    if (!food) return [];
    const baseUnit = food.unit || 'g';
    const measures = [{ id: baseUnit, label: baseUnit, unitType: baseUnit, factorToBase: 1 }];

    if (baseUnit !== 'g' && baseUnit !== 'ml') {
      // Alimentos já cadastrados em unidade/porção: oferece também opção de gramas se útil? Mantém base clara
      return measures;
    }

    const name = normalizeText(`${food.name} ${food.category || ''}`);
    const isLiquid = baseUnit === 'ml';

    const add = (unitType, label, gramsOrMl) => {
      if (!measures.some((m) => m.unitType === unitType)) {
        measures.push({ id: unitType, label: `${label} (${gramsOrMl} ${baseUnit})`, unitType, factorToBase: gramsOrMl });
      }
    };

    if (isLiquid) {
      if (/azeite|oleo/.test(name)) {
        add('colher de sopa', 'Colher de sopa', 10);
        add('colher de chá', 'Colher de chá', 4);
      } else {
        add('copo', 'Copo americano', 200);
        add('xícara', 'Xícara', 200);
        add('colher de sopa', 'Colher de sopa', 15);
      }
      return measures;
    }

    // Azeite e óleos (mesmo quando cadastrados em g na TACO)
    if (/azeite|oleo/.test(name)) {
      add('colher de sopa', 'Colher de sopa', 10);
      add('colher de chá', 'Colher de chá', 4);
      return measures;
    }

    // Parmesão ralado / queijo ralado (rótulo oficial: 1 colher de sopa = 10 g)
    if (/parmesao.*ralado|queijo.*ralado/.test(name)) {
      add('colher de sopa', 'Colher de sopa (rótulo)', 10);
      add('colher de chá', 'Colher de chá', 4);
      add('porção', 'Pacote (50 g)', 50);
    } else if (/\bpicole\b/.test(name)) {
      add('unidade', 'Unidade (rótulo)', 60);
    } else if (/requeijao|cream cheese|creme de ricota|ricota|cottage/.test(name)) {
      add('colher de sopa', 'Colher de sopa', 30);
      add('colher de sobremesa', 'Colher de sobremesa', 18);
      add('colher de chá', 'Colher de chá', 10);
    } else if (/tapioca|beiju/.test(name)) {
      add('colher de sopa', 'Colher de sopa (rótulo)', 17.25);
      add('unidade', 'Porção / Unidade (4 colheres)', 69);
    } else if (/maionese/.test(name)) {
      add('colher de sopa', 'Colher de sopa (rótulo)', 12);
      add('colher de chá', 'Colher de chá', 4);
    } else if (/manteiga|margarina|pasta de amendoim|mel|geleia|doce de leite|leite condensado|achocolatado|nescau|toddy/.test(name)) {
      add('colher de sopa', 'Colher de sopa', 15);
      add('colher de chá', 'Colher de chá', 5);
    } else if (/arroz/.test(name)) {
      add('colher de sopa', 'Colher de sopa', 25);
      add('concha', 'Concha média', 85);
      add('xícara', 'Xícara', 160);
    } else if (/feijao|lentilha|grao de bico|ervilha/.test(name)) {
      add('concha', 'Concha média', 80);
      add('colher de sopa', 'Colher de sopa', 20);
    } else if (/pure|abobora|batata|mandioca|inhame|cuscuz|polenta/.test(name)) {
      add('colher de sopa', 'Colher de sopa', 35);
      add('concha', 'Concha média', 100);
      add('unidade', 'Unidade média', 120);
    } else if (/aveia|chia|linhaca|granola|farinha|tapioca/.test(name)) {
      add('colher de sopa', 'Colher de sopa', 15);
      add('colher de chá', 'Colher de chá', 5);
      add('xícara', 'Xícara', 90);
    } else if (/psyllium/.test(name)) {
      add('colher de sopa', 'Colher de sopa', 10);
      add('colher de chá', 'Colher de chá', 5);
    } else if (/whey|proteina|creatina|colageno|suplemento/.test(name)) {
      if (food.id === 'food_whey_concentrado' && Number(food.refQty) === 40) {
        add('porção', 'Porção (1,5 dosador — rótulo)', 40);
        add('scoop', 'Dosador / Scoop', 26.67);
      } else {
        add('porção', 'Porção', food.refQty || 30);
        add('scoop', 'Scoop / Dosador', food.refQty || 30);
      }
      add('colher de sopa', 'Colher de sopa', 15);
    } else if (/iogurte/.test(name)) {
      add('copo', 'Pote / Copo', 170);
      add('colher de sopa', 'Colher de sopa', 25);
    } else if (/frango|peixe|tilapia|salmao|carne|patinho|bife|alcatra|file|lombo|bacon/.test(name)) {
      add('filé', 'Filé / Bife médio', 120);
      add('colher de sopa', 'Colher de sopa (desfiado/moído)', 25);
      add('fatia', 'Fatia', 20);
    } else if (/queijo|cheddar|mussarela|minas|prato|parmesao/.test(name)) {
      add('fatia', 'Fatia média', 25);
      add('colher de sopa', 'Colher de sopa', 20);
    } else if (/pao|torrada|bolo/.test(name)) {
      add('fatia', 'Fatia', 25);
      add('unidade', 'Unidade', 50);
    } else if (/ovo/.test(name)) {
      add('unidade', 'Unidade média', 50);
    } else if (/banana/.test(name)) {
      add('unidade', 'Unidade média', 90);
    } else if (/maca/.test(name)) {
      add('unidade', 'Unidade média', 130);
    } else if (/laranja|pera/.test(name)) {
      add('unidade', 'Unidade média', 140);
    } else if (/kiwi/.test(name)) {
      add('unidade', 'Unidade média', 75);
    } else if (/manga/.test(name)) {
      add('unidade', 'Unidade média', 200);
      add('colher de sopa', 'Colher de sopa (picada)', 25);
    } else if (/mamao|melancia|melao|abacaxi/.test(name)) {
      add('fatia', 'Fatia média', 120);
    } else if (/abacate/.test(name)) {
      add('colher de sopa', 'Colher de sopa', 30);
      add('unidade', 'Meio abacate', 100);
    } else if (/couve.*galega|\bcouve\b/.test(name)) {
      add('folha', 'Folha média', 30);
      add('unidade', 'Folha média', 30);
      add('colher de sopa', 'Colher de sopa (picada)', 15);
    } else if (/tomate|pepino|cenoura|alface|brocolis|salada/.test(name)) {
      add('colher de sopa', 'Colher de sopa', 20);
      add('unidade', 'Unidade média', 80);
    } else {
      // Padrão genérico para qualquer alimento sólido em g
      add('colher de sopa', 'Colher de sopa', 25);
      add('colher de chá', 'Colher de chá', 8);
      add('concha', 'Concha média', 80);
      add('xícara', 'Xícara', 120);
      add('fatia', 'Fatia', 30);
      add('unidade', 'Unidade', 50);
    }

    return measures;
  }

  /**
   * Converte uma quantidade + medida caseira para a unidade do alimento (g ou ml).
   * Retorna { convertedQty, converted, measureLabel } se houve conversão válida.
   */
  function convertMeasureToFoodUnit(food, qty, parsedUnit) {
    if (!food || !parsedUnit || parsedUnit === food.unit) {
      return { convertedQty: qty, converted: false, measureLabel: null };
    }
    const measures = getHouseholdMeasuresForFood(food);
    let found = measures.find((m) => m.unitType === parsedUnit);

    // Fallback padrão universal caso a medida informada não esteja nos atalhos específicos daquele alimento
    if (!found && (food.unit === 'g' || food.unit === 'ml')) {
      const genericFactors = {
        'colher de sopa': food.unit === 'ml' ? 15 : 25,
        'colher de sobremesa': food.unit === 'ml' ? 10 : 15,
        'colher de chá': food.unit === 'ml' ? 5 : 8,
        'concha': 80,
        'copo': 200,
        'xícara': food.unit === 'ml' ? 200 : 120,
        'fatia': 30,
        'filé': 120,
        'folha': 20,
        'scoop': food.refQty || 30,
        'porção': food.refQty || 100
      };
      if (genericFactors[parsedUnit]) {
        found = {
          unitType: parsedUnit,
          label: `${parsedUnit} (${genericFactors[parsedUnit]} ${food.unit})`,
          factorToBase: genericFactors[parsedUnit]
        };
      }
    }

    if (found && found.factorToBase) {
      const convertedQty = Number((qty * found.factorToBase).toFixed(1));
      return {
        convertedQty,
        converted: true,
        measureLabel: `${qty} ${parsedUnit} ≈ ${convertedQty} ${food.unit}`,
        matchedMeasure: found
      };
    }

    return { convertedQty: qty, converted: false, measureLabel: null };
  }

  function parseFoodSegment(segment) {
    let text = String(segment || '').trim();
    if (!text) return null;

    let qty = null;
    let unit = null;
    let name = text;

    // 1. Tenta número inicial (ex.: "150g de frango", "1 colher de requeijão", "2 colheres de sopa de arroz")
    const numRegex = /^(\d+(?:[.,]\d+)?)\s*(?:(colher(?:es)?\s+de\s+(?:sopa|sobremesa|ch[aá])|colher(?:es)?|gramas?|grs?|g|kg|quilos?|mls?|ml|litros?|lts?|l|unidades?|unids?|und|un|folhas?|fatias?|conchas?(?:\s+m[eé]dias?)?|copos?|x[ií]caras?|por[cç][oõ]es|por[cç][aã]o|scoops?|dosador(?:es)?|fil[eé]s?)\b)?\s*(?:de\s+|da\s+|do\s+)?(.+)$/i;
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
        // 2. Tenta numeral por extenso no início (ex.: "uma colher de requeijao", "duas colheres de arroz", "um pão francês")
        const wordMatch = text.match(/^([a-zA-ZÀ-ÿ]+)\s+(.*)$/);
        if (wordMatch) {
          const wNorm = normalizeText(wordMatch[1]);
          if (NUMBER_WORDS[wNorm] !== undefined) {
            qty = NUMBER_WORDS[wNorm];
            const rest = wordMatch[2].trim();
            const unitRest = rest.match(/^(colher(?:es)?\s+de\s+(?:sopa|sobremesa|ch[aá])|colher(?:es)?|gramas?|grs?|g|ml|unidades?|folhas?|fatias?|conchas?(?:\s+m[eé]dias?)?|copos?|x[ií]caras?|por[cç][oõ]es|por[cç][aã]o|scoops?|dosador(?:es)?|fil[eé]s?)\b\s*(?:de\s+|da\s+|do\s+)?(.+)$/i);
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

  /**
   * Extrai quantidade + medida opcional de uma consulta de pesquisa livre
   * Ex.: "uma colher de requeijao" -> { hasExplicitQty: true, quantity: 1, parsedUnit: 'colher de sopa', queryName: 'requeijao' }
   * Ex.: "requeijao" -> { hasExplicitQty: false, quantity: null, parsedUnit: null, queryName: 'requeijao' }
   */
  function extractQueryQuantity(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return { hasExplicitQty: false, quantity: null, parsedUnit: null, queryName: '' };
    // Ignora códigos de barras puros (8-14 dígitos)
    if (/^\d{8,14}$/.test(trimmed.replace(/\s+/g, ''))) {
      return { hasExplicitQty: false, quantity: null, parsedUnit: null, queryName: trimmed };
    }

    const startsWithQty = /^(?:\d+(?:[.,]\d+)?\s*(?:colher|g|gr|kg|ml|l|un|folha|fatia|concha|copo|x[ií]cara|por[cç]|scoop|dosador|fil[eé]|\s)|(?:um|uma|dois|duas|tr[eê]s|tres|quatro|cinco|meio|meia)\s+)/i.test(trimmed);
    const endsWithQty = /\s+\d+(?:[.,]\d+)?\s*(?:gramas?|grs?|g|kg|mls?|ml|l|unidades?|un|fatias?)$/i.test(trimmed);

    if (!startsWithQty && !endsWithQty) {
      return { hasExplicitQty: false, quantity: null, parsedUnit: null, queryName: trimmed };
    }

    const parsed = parseFoodSegment(trimmed);
    if (!parsed || !parsed.queryName) {
      return { hasExplicitQty: false, quantity: null, parsedUnit: null, queryName: trimmed };
    }

    return {
      hasExplicitQty: true,
      quantity: parsed.quantity,
      parsedUnit: parsed.parsedUnit,
      queryName: parsed.queryName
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
      const foodPrep = food.preparation || detectRequestedPreparation(fTokens);
      if (requestedPrep) {
        if (foodPrep === requestedPrep) {
          score += 0.22;
        } else if (requestedPrep === 'cru' && foodPrep && foodPrep !== 'cru') {
          score -= 0.45; // usuário pediu cru -> derruba preparados
        } else if (requestedPrep !== 'cru' && foodPrep === 'cru') {
          score -= 0.45; // usuário pediu cozido/grelhado/assado/frito -> derruba crus!
        }
      } else {
        // Sem especificação de preparo: alimentos preparados prontos para consumo sobem acima de crus
        if (foodPrep && foodPrep !== 'cru') score += 0.08;
        if (foodPrep === 'cru') score -= 0.12;
      }

      // Respeita explicitamente "sem <ingrediente>" vs "com <ingrediente>" (ex.: "tapioca sem manteiga" vs "Tapioca, com manteiga")
      const semMatch = qNorm.match(/\bsem\s+([a-z0-9]+)/);
      if (semMatch) {
        const excluded = semMatch[1];
        if (fNorm.includes(`sem ${excluded}`)) score += 0.25;
        else if (fNorm.includes(`com ${excluded}`)) score -= 0.45;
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
      const foodPrep = food.preparation || detectRequestedPreparation(fTokens);
      let prepAdjust = 0;
      if (requestedPrep) {
        if (foodPrep === requestedPrep) prepAdjust = 0.14;
        else if (requestedPrep !== 'cru' && foodPrep === 'cru') prepAdjust = -0.35;
        else if (requestedPrep === 'cru' && foodPrep && foodPrep !== 'cru') prepAdjust = -0.35;
      } else {
        if (foodPrep && foodPrep !== 'cru') prepAdjust = 0.04;
        if (foodPrep === 'cru') prepAdjust = -0.08;
      }

      // Desempate inteligente para cortes comuns do dia a dia (ex.: "frango grelhado" -> Peito de frango grelhado, "arroz" -> Arroz branco cozido)
      let stapleAdjust = 0;
      if (fNorm.includes(qNorm)) stapleAdjust += 0.08;
      const offalWords = ['coracao', 'figado', 'moela', 'miudos', 'pescoco', 'asa'];
      if (offalWords.some((w) => fTokens.includes(w) && !qTokens.includes(w))) {
        stapleAdjust -= 0.14;
      }
      if (qTokens.includes('arroz') && !qTokens.includes('integral') && fTokens.includes('branco')) {
        stapleAdjust += 0.04;
      }

      // Respeita explicitamente "sem <ingrediente>" vs "com <ingrediente>"
      const semMatch = qNorm.match(/\bsem\s+([a-z0-9]+)/);
      if (semMatch) {
        const excluded = semMatch[1];
        if (fNorm.includes(`sem ${excluded}`)) stapleAdjust += 0.25;
        else if (fNorm.includes(`com ${excluded}`)) stapleAdjust -= 0.45;
      }

      const score = (queryCoverage * 0.78) + (candidatePrecision * 0.22) + unitBonus + prepAdjust + stapleAdjust;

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

  const PT_HUNDREDS = {
    cem: 100, cento: 100, duzentos: 200, duzentas: 200, trezentos: 300, trezentas: 300,
    quatrocentos: 400, quatrocentas: 400, quinhentos: 500, quinhentas: 500,
    seiscentos: 600, seiscentas: 600, setecentos: 700, setecentas: 700,
    oitocentos: 800, oitocentas: 800, novecentos: 900, novecentas: 900
  };
  const PT_TENS = {
    dez: 10, onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14, quinze: 15,
    dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19,
    vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60,
    setenta: 70, oitenta: 80, noventa: 90
  };
  const PT_UNITS = {
    um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5,
    seis: 6, sete: 7, oito: 8, nove: 9
  };

  // Converte números por extenso em português ("cento e vinte gramas" -> "120g", "meio quilo" -> "500g")
  function normalizeSpokenPtNumbers(rawText) {
    let text = String(rawText || '');
    if (!text.trim()) return text;

    // Casos compostos frequentes
    text = text.replace(/\bmeio\s+(?:quilo|kilo|kg)\b/gi, '500g');
    text = text.replace(/\bmeio\s+litro\b/gi, '500ml');
    text = text.replace(/\bum\s+(?:quilo|kilo)\b/gi, '1000g');
    text = text.replace(/\bum\s+litro\b/gi, '1L');

    // Converte sequências numéricas por extenso (até 999) seguidas de unidade ou alimento
    const stripAccents = (w) => w.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const numWordRe = /\b(?:cem|cento|duzent[oa]s|trezent[oa]s|quatrocent[oa]s|quinhent[oa]s|seiscent[oa]s|setecent[oa]s|oitocent[oa]s|novecent[oa]s|dez|onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove)(?:\s+e\s+(?:dez|onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|mei[oa]))*\b/gi;

    text = text.replace(numWordRe, (match) => {
      const parts = match.split(/\s+e\s+/i).map(stripAccents);
      // Evita converter artigo "um"/"uma" isolado se não vier seguido de unidade conhecida (ex.: deixa "um ovo" virar "1 ovo" apenas no contexto certo)
      let total = 0;
      let valid = true;
      for (const p of parts) {
        if (PT_HUNDREDS[p] !== undefined) total += PT_HUNDREDS[p];
        else if (PT_TENS[p] !== undefined) total += PT_TENS[p];
        else if (PT_UNITS[p] !== undefined) total += PT_UNITS[p];
        else if (p === 'meio' || p === 'meia') total += 0.5;
        else { valid = false; break; }
      }
      if (!valid || total <= 0) return match;
      return String(total).replace('.', ',');
    });

    // Compacta "120 gramas" -> "120g" e "350 ml" -> "350ml"
    text = text.replace(/(\d+(?:[.,]\d+)?)\s*(?:gramas?|grs?)\b/gi, '$1g');
    text = text.replace(/(\d+(?:[.,]\d+)?)\s*(?:mililitros?|mls?)\b/gi, '$1ml');
    return text;
  }

  function parseMealText(rawText, options = {}) {
    const defaultDate = options.defaultDate || global.NutriData.getTodayISO();
    const defaultYear = Number(defaultDate.slice(0, 4)) || new Date().getFullYear();
    const foods = Array.isArray(options.foods) ? options.foods : [];

    const normalizedRaw = normalizeSpokenPtNumbers(rawText);
    const lines = String(normalizedRaw || '').split(/\r?\n/);

    let currentDate = defaultDate;
    let currentMeal = null;
    const meals = [];
    const waterEntries = [];

    const ensureMeal = (time = '12:00', explicitCategory = null) => {
      const category = explicitCategory || classifyCategoryByTime(time);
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
      let line = rawLine.trim();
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

      // 3B. Frase falada com nome da refeição? (ex.: "almocei 180g de frango, 100g de arroz e uma colher de requeijão")
      const spokenPrefix = parseSpokenMealPrefix(line);
      if (spokenPrefix) {
        if (spokenPrefix.category) {
          ensureMeal(spokenPrefix.time, spokenPrefix.category);
        }
        line = spokenPrefix.remainder;
        if (!line) continue;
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
        let finalQty = parsed.parsedUnit === null && food ? food.refQty : parsed.quantity;
        let finalUnit = parsed.parsedUnit || (food ? food.unit : 'g');
        let unitWarning = match.unitWarning;
        let conversionNote = null;

        // Converte automaticamente medidas caseiras (ex.: "1 colher de requeijao" -> 30 g)
        if (food && parsed.parsedUnit && parsed.parsedUnit !== food.unit) {
          const conv = convertMeasureToFoodUnit(food, parsed.quantity, parsed.parsedUnit);
          if (conv.converted) {
            finalQty = conv.convertedQty;
            finalUnit = food.unit;
            unitWarning = false;
            conversionNote = conv.measureLabel;
          }
        }

        const nutrients = food
          ? Calc.calculateItemNutrients(food, finalQty)
          : { calories: 0, protein: 0, carbs: 0, fat: 0, saturatedFat: null, fiber: null, sodium: null };

        currentMeal.items.push({
          tempId: generateId('pitem'),
          rawText: parsed.rawText,
          queryName: parsed.queryName,
          quantity: finalQty,
          parsedUnit: finalUnit,
          conversionNote,
          foodId: food ? food.id : null,
          matchedFood: food || null,
          matchScore: match.score,
          unitWarning,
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
    normalizeSpokenPtNumbers,
    parseMealText,
    matchFoodInBank,
    searchFoodCatalog,
    getHouseholdMeasuresForFood,
    convertMeasureToFoodUnit,
    extractQueryQuantity
  };
})(window);
