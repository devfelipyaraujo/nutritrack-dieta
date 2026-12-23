/**
 * NutriTrack Pro — Módulo de Exercícios (Cardio OCR Strava + Catálogo RepDB)
 *
 * Recursos:
 *  - Leitura local (100% no navegador, gratuita) de prints do Strava, Garmin,
 *    Nike Run Club, Samsung Health e Apple Fitness usando Tesseract.js com
 *    pré-processamento automático para modo escuro (inversão + alto contraste).
 *  - Extração automática de distância (km), ritmo/pace (min/km), tempo decorrido,
 *    horário, data, ganho de elevação (m) e título da corrida.
 *  - Suporte complementar a arquivos GPX exportados do Strava/relógio.
 *  - Busca bilíngue PT-BR / EN no catálogo oficial RepDB (708 exercícios).
 */
(function (global) {
  'use strict';

  const { getTodayISO, shiftISODate, normalizeText } = global.NutriData;

  const MONTHS_PT = {
    jan: 1, janeiro: 1,
    fev: 2, fevereiro: 2,
    mar: 3, marco: 3,
    abr: 4, abril: 4,
    mai: 5, maio: 5,
    jun: 6, junho: 6,
    jul: 7, julho: 7,
    ago: 8, agosto: 8,
    set: 9, setembro: 9,
    out: 10, outubro: 10,
    nov: 11, novembro: 11,
    dez: 12, dezembro: 12
  };

  let tesseractLoadPromise = null;

  function ensureTesseractLoaded() {
    if (global.Tesseract && typeof global.Tesseract.recognize === 'function') {
      return Promise.resolve(global.Tesseract);
    }
    if (tesseractLoadPromise) return tesseractLoadPromise;

    tesseractLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
      script.integrity = 'sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F';
      script.crossOrigin = 'anonymous';
      script.async = true;
      script.onload = () => {
        if (global.Tesseract) resolve(global.Tesseract);
        else reject(new Error('Tesseract.js não pôde ser inicializado.'));
      };
      script.onerror = () => {
        tesseractLoadPromise = null;
        reject(new Error('Sem conexão para carregar o leitor OCR (Tesseract.js). Preencha manualmente ou tente online.'));
      };
      document.head.appendChild(script);
    });

    return tesseractLoadPromise;
  }

  /**
   * Pré-processa imagem em canvas offscreen:
   *  - Detecta prints em modo escuro (como Strava dark mode) e inverte para texto preto em fundo branco.
   *  - Aplica ampliação controlada e aumento de contraste para leitura precisa de números.
   */
  function preprocessScreenshotForOCR(fileOrBlob) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const objUrl = URL.createObjectURL(fileOrBlob);
      img.onload = () => {
        try {
          URL.revokeObjectURL(objUrl);
          // Recorta apenas os 82% superiores (remove barra inferior do celular e banners promocionais)
          const srcW = img.naturalWidth || img.width;
          const srcH = img.naturalHeight || img.height;
          const cropTop = Math.round(srcH * 0.04); // remove barra de status do topo (hora do relógio do celular!)
          const cropH = Math.round(srcH * 0.78);

          const scale = srcW < 900 ? 2 : 1.35;
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(srcW * scale);
          canvas.height = Math.round(cropH * scale);
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, cropTop, srcW, cropH, 0, 0, canvas.width, canvas.height);

          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const d = imgData.data;

          // Mede luminância média para detectar modo escuro
          let sumLum = 0;
          const step = 16;
          let count = 0;
          for (let i = 0; i < d.length; i += 4 * step) {
            sumLum += (0.299 * d[i]) + (0.587 * d[i + 1]) + (0.114 * d[i + 2]);
            count++;
          }
          const avgLum = count > 0 ? sumLum / count : 128;
          const isDark = avgLum < 125;

          for (let i = 0; i < d.length; i += 4) {
            let g = (0.299 * d[i]) + (0.587 * d[i + 1]) + (0.114 * d[i + 2]);
            if (isDark) g = 255 - g;
            // Aumenta contraste suavemente
            g = (g - 128) * 1.55 + 128;
            if (g < 0) g = 0;
            if (g > 255) g = 255;
            d[i] = d[i + 1] = d[i + 2] = g;
          }

          ctx.putImageData(imgData, 0, 0);
          resolve(canvas);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        reject(new Error('Não foi possível ler a imagem selecionada.'));
      };
      img.src = objUrl;
    });
  }

  function formatDurationSec(totalSec) {
    const s = Math.max(0, Math.round(Number(totalSec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function parseDurationToSeconds(str) {
    const raw = String(str || '').trim();
    if (!raw) return 0;
    // HH:MM:SS ou MM:SS
    const colon = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (colon) {
      if (colon[3] !== undefined) {
        return (Number(colon[1]) * 3600) + (Number(colon[2]) * 60) + Number(colon[3]);
      }
      return (Number(colon[1]) * 60) + Number(colon[2]);
    }
    // 1h 05min 20s / 30m 34s / 30min
    let sec = 0;
    const hm = raw.match(/(\d+)\s*h/i);
    const mm = raw.match(/(\d+)\s*(?:min|m)\b/i);
    const sm = raw.match(/(\d+)\s*s\b/i);
    if (hm) sec += Number(hm[1]) * 3600;
    if (mm) sec += Number(mm[1]) * 60;
    if (sm) sec += Number(sm[1]);
    if (sec > 0) return sec;
    // Número isolado interpretado como minutos (ex.: "30" ou "45,5")
    const plainMin = raw.match(/^(\d+(?:[.,]\d+)?)$/);
    if (plainMin) {
      return Math.round(Number(plainMin[1].replace(',', '.')) * 60);
    }
    return 0;
  }

  /**
   * Extrai distância, ritmo (pace), tempo decorrido, horário, data, elevação e título
   * a partir do texto OCR de prints do Strava / Garmin / Samsung / Apple / NRC.
   */
  function parseCardioOCRText(rawText) {
    const text = String(rawText || '');
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const flat = lines.join('\n');
    const norm = normalizeText(flat);

    const out = {
      title: '',
      date: getTodayISO(),
      time: '',
      distanceKm: null,
      pace: '',
      durationSec: 0,
      durationText: '',
      elevationGainM: null,
      caloriesKcal: null,
      rawText: text
    };

    // 1. Data e Horário (ex.: "Hoje às 06:43", "Ontem às 18:20", "14 de dez. de 2026 às 06:43", "14/12/2026 06:43")
    const hojeTime = norm.match(/\bhoje\s+(?:as|a)\s+(\d{1,2}:\d{2})\b/);
    const ontemTime = norm.match(/\bontem\s+(?:as|a)\s+(\d{1,2}:\d{2})\b/);
    const fullPtDate = norm.match(/(\d{1,2})\s+de\s+([a-z]{3,9})\.?\s+de\s+(\d{4})(?:\s+(?:as|a)\s+(\d{1,2}:\d{2}))?/);
    const brDate = norm.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?:\s+(?:as|a)?\s*(\d{1,2}:\d{2}))?/);

    if (hojeTime) {
      out.date = getTodayISO();
      out.time = hojeTime[1].padStart(5, '0');
    } else if (ontemTime) {
      out.date = shiftISODate(getTodayISO(), -1);
      out.time = ontemTime[1].padStart(5, '0');
    } else if (fullPtDate) {
      const m = MONTHS_PT[fullPtDate[2].replace('.', '')];
      if (m) {
        out.date = `${fullPtDate[3]}-${String(m).padStart(2, '0')}-${String(fullPtDate[1]).padStart(2, '0')}`;
      }
      if (fullPtDate[4]) out.time = fullPtDate[4].padStart(5, '0');
    } else if (brDate) {
      const yr = brDate[3] ? (brDate[3].length === 2 ? `20${brDate[3]}` : brDate[3]) : getTodayISO().slice(0, 4);
      out.date = `${yr}-${String(brDate[2]).padStart(2, '0')}-${String(brDate[1]).padStart(2, '0')}`;
      if (brDate[4]) out.time = brDate[4].padStart(5, '0');
    }

    if (!out.time) {
      const genericAsTime = norm.match(/\b(?:as|at)\s+(\d{1,2}:\d{2})\b/);
      if (genericAsTime) out.time = genericAsTime[1].padStart(5, '0');
    }

    // 2. Distância (ex.: "3,75 km", "5.20 km")
    const distMatch = flat.match(/(\d{1,3}(?:[.,]\d{1,2})?)\s*km\b/i);
    if (distMatch) {
      out.distanceKm = Number(distMatch[1].replace(',', '.'));
    }

    // 3. Ritmo médio / Pace (ex.: "8:08 /km", "5:45/km", "8'08\"/km")
    const paceMatch = flat.match(/(\d{1,2})[:'’](\d{2})\s*(?:"|”)?\s*\/\s*km\b/i)
      || norm.match(/ritmo(?:\s+medio)?[\s\S]{0,25}?(\d{1,2}):(\d{2})/);
    if (paceMatch) {
      out.pace = `${Number(paceMatch[1])}:${paceMatch[2]}`;
    }

    // 4. Tempo decorrido / Tempo de movimentação (evita confundir com horário "às 06:43" ou pace "8:08 /km")
    const timeLabeled = norm.match(/(?:tempo\s+de\s+movimentacao|tempo\s+decorrido|moving\s+time|elapsed\s+time|duracao|tempo)[\s\S]{0,35}?(\d{1,2}:\d{2}(?::\d{2})?|\d+\s*h\s*\d+\s*m|\d+\s*min\s*\d+\s*s?)/);
    if (timeLabeled) {
      out.durationSec = parseDurationToSeconds(timeLabeled[1]);
      out.durationText = formatDurationSec(out.durationSec);
    } else {
      // Procura padrão MM:SS ou HH:MM:SS isolado que não seja o pace nem a hora do dia
      const allClockTokens = [];
      const reClock = /\b(\d{1,2}:\d{2}(?::\d{2})?)\b/g;
      let m;
      while ((m = reClock.exec(flat)) !== null) {
        const tok = m[1];
        const after = flat.slice(m.index + tok.length, m.index + tok.length + 8);
        const before = flat.slice(Math.max(0, m.index - 8), m.index);
        if (/^\s*\/\s*km/i.test(after)) continue;
        if (/(?:às|as|at)\s*$/i.test(before)) continue;
        if (tok.padStart(5, '0') === out.time) continue;
        allClockTokens.push(tok);
      }
      if (allClockTokens.length > 0) {
        out.durationSec = parseDurationToSeconds(allClockTokens[0]);
        out.durationText = formatDurationSec(out.durationSec);
      }
    }

    // 5. Ganho de elevação (ex.: "Ganho de elevação\n7 m" — ignora "Elevação máxima 1.000 m")
    const elevMatch = norm.match(/(?:ganho\s+de\s+elevacao|elevation\s+gain|elevacao\s+ganha)[\s\S]{0,30}?(\d{1,4}(?:[.,]\d)?)\s*m\b/);
    if (elevMatch) {
      out.elevationGainM = Math.round(Number(elevMatch[1].replace('.', '').replace(',', '.')));
    }

    // 6. Calorias se constarem no print (Garmin / Samsung / Apple)
    const kcalMatch = norm.match(/(\d{2,4})\s*(?:kcal|calorias|cal)\b/);
    if (kcalMatch) {
      out.caloriesKcal = Number(kcalMatch[1]);
    }

    // 7. Completa cálculo cruzado se 2 de 3 (distância, tempo, pace) foram lidos
    if (out.distanceKm > 0 && out.durationSec > 0 && !out.pace) {
      const spk = Math.round(out.durationSec / out.distanceKm);
      out.pace = `${Math.floor(spk / 60)}:${String(spk % 60).padStart(2, '0')}`;
    } else if (out.distanceKm > 0 && out.pace && !out.durationSec) {
      const [pm, ps] = out.pace.split(':').map(Number);
      out.durationSec = Math.round(out.distanceKm * ((pm * 60) + ps));
      out.durationText = formatDurationSec(out.durationSec);
    }

    // 8. Título da atividade (no Strava fica logo acima de "Distância")
    const distLineIdx = lines.findIndex((l) => /dist[aâ]ncia|distance/i.test(l));
    if (distLineIdx > 0) {
      for (let i = distLineIdx - 1; i >= Math.max(0, distLineIdx - 3); i--) {
        const cand = lines[i];
        if (!cand || cand.length < 3 || cand.length > 60) continue;
        if (/hoje\s+[àa]s|ontem\s+[àa]s|strava|esportivo|destaques|adicionada|corrida/i.test(cand)) continue;
        out.title = cand;
        break;
      }
    }
    if (!out.title) out.title = 'Corrida (Strava)';

    return out;
  }

  async function extractCardioFromScreenshot(file, onProgress = null) {
    const Tesseract = await ensureTesseractLoaded();
    if (onProgress) onProgress('Preparando imagem para leitura OCR...');
    const processedCanvas = await preprocessScreenshotForOCR(file);
    if (onProgress) onProgress('Lendo distância, ritmo, tempo e horário...');

    const result = await Tesseract.recognize(processedCanvas, 'por+eng', {
      logger: (m) => {
        if (onProgress && m.status === 'recognizing text' && typeof m.progress === 'number') {
          onProgress(`Reconhecendo texto do print... ${Math.round(m.progress * 100)}%`);
        }
      }
    });

    const rawText = result?.data?.text || '';
    return parseCardioOCRText(rawText);
  }

  /**
   * Busca bilíngue (PT-BR / EN / ES) no catálogo oficial RepDB (708 exercícios)
   */
  function getExerciseCatalog() {
    const db = global.NutriExercisesDB;
    return db && Array.isArray(db.exercises) ? db.exercises : [];
  }

  function getExerciseCdnBase() {
    return global.NutriExercisesDB?.meta?.cdnBase || 'https://cdn.jsdelivr.net/gh/RepDB/exercise-dataset@main/';
  }

  function getExerciseImageUrls(ex) {
    const base = getExerciseCdnBase();
    return {
      start: ex && ex.imgStart ? `${base}${ex.imgStart}` : null,
      peak: ex && ex.imgPeak ? `${base}${ex.imgPeak}` : null
    };
  }

  function getExerciseById(id) {
    return getExerciseCatalog().find((e) => e.id === id) || null;
  }

  function searchExercises(query = '', groupFilter = '', equipmentFilter = '') {
    const all = getExerciseCatalog();
    const qNorm = normalizeText(query);
    const qTokens = qNorm ? qNorm.split(/\s+/).filter(Boolean) : [];

    return all.filter((ex) => {
      if (groupFilter && ex.group !== groupFilter) return false;
      if (equipmentFilter && ex.equipment !== equipmentFilter) return false;
      if (qTokens.length === 0) return true;
      const hay = normalizeText(`${ex.namePt} ${ex.nameEn} ${ex.nameEs} ${ex.group} ${ex.equipment} ${(ex.primary || []).join(' ')}`);
      return qTokens.every((t) => hay.includes(t));
    });
  }

  global.NutriExercises = {
    extractCardioFromScreenshot,
    parseCardioOCRText,
    formatDurationSec,
    parseDurationToSeconds,
    getExerciseCatalog,
    getExerciseById,
    getExerciseImageUrls,
    searchExercises
  };
})(window);
