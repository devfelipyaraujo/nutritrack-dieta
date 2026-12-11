/**
 * NutriTrack Pro — Importador e Parser de Avaliação Física
 * Suporta leitura 100% local no navegador de:
 *  - PDF (via PDF.js com reconstrução geométrica exata por `width`/X/Y, preservando
 *    acentos fragmentados de PDFs gerados pelo Chrome/WebDiet/Dietbox/Avaesporte)
 *  - DOCX (via Mammoth.js, extraindo texto + todas as tabelas HTML)
 *  - TXT, CSV, MD, HTML, JSON ou texto colado
 */
(function (global) {
  'use strict';

  const { Calc, normalizeText, getTodayISO } = global.NutriData;

  const CIRCUMFERENCE_FIELDS = [
    { key: 'pescoco', label: 'Pescoço', group: 'Tronco' },
    { key: 'ombro', label: 'Ombro', group: 'Tronco' },
    { key: 'torax', label: 'Tórax / Peitoral', group: 'Tronco' },
    { key: 'cintura', label: 'Cintura', group: 'Tronco' },
    { key: 'abdomen', label: 'Abdômen', group: 'Tronco' },
    { key: 'quadril', label: 'Quadril', group: 'Tronco' },
    { key: 'bracoDireito', label: 'Braço Direito (relax.)', group: 'Membros Superiores' },
    { key: 'bracoEsquerdo', label: 'Braço Esquerdo (relax.)', group: 'Membros Superiores' },
    { key: 'bracoDireitoContraido', label: 'Braço Direito (contr.)', group: 'Membros Superiores' },
    { key: 'bracoEsquerdoContraido', label: 'Braço Esquerdo (contr.)', group: 'Membros Superiores' },
    { key: 'antebracoDireito', label: 'Antebraço Direito', group: 'Membros Superiores' },
    { key: 'antebracoEsquerdo', label: 'Antebraço Esquerdo', group: 'Membros Superiores' },
    { key: 'coxaDireita', label: 'Coxa Direita', group: 'Membros Inferiores' },
    { key: 'coxaEsquerda', label: 'Coxa Esquerda', group: 'Membros Inferiores' },
    { key: 'panturrilhaDireita', label: 'Panturrilha Direita', group: 'Membros Inferiores' },
    { key: 'panturrilhaEsquerda', label: 'Panturrilha Esquerda', group: 'Membros Inferiores' }
  ];

  const SKINFOLD_FIELDS = [
    { key: 'triceps', label: 'Tríceps (Tricipital)' },
    { key: 'biceps', label: 'Bíceps (Bicipital)' },
    { key: 'subescapular', label: 'Subescapular' },
    { key: 'peitoral', label: 'Peitoral / Torácica' },
    { key: 'axilarMedia', label: 'Axilar Média' },
    { key: 'supraIliaca', label: 'Supra-ilíaca' },
    { key: 'supraEspinhal', label: 'Supra-espinhal' },
    { key: 'abdominal', label: 'Abdominal' },
    { key: 'coxa', label: 'Coxa' },
    { key: 'panturrilha', label: 'Panturrilha Medial' }
  ];

  const DIAMETER_FIELDS = [
    { key: 'umero', label: 'Diâmetro do Úmero' },
    { key: 'punho', label: 'Diâmetro do Punho' },
    { key: 'femur', label: 'Diâmetro do Fêmur' }
  ];

  // =========================================================================
  // EXTRATORES DE ARQUIVO (PDF, DOCX, HTML, CSV, TXT, JSON)
  // =========================================================================

  /**
   * Remove colunas vazias ou preenchidas apenas com "-" (comum em relatórios WebDiet de 5 colunas)
   */
  function cleanTableRows(rawRows) {
    const cleaned = rawRows
      .map((r) => r.map((c) => String(c || '').trim()))
      .filter((r) => r.some((c) => c && c !== '-' && c !== '—'));

    if (cleaned.length === 0) return { headers: [], rows: [] };

    const maxCols = Math.max(...cleaned.map((r) => r.length));
    const keepColIdx = [];
    for (let col = 0; col < maxCols; col++) {
      const hasData = cleaned.some((r) => {
        const v = (r[col] || '').trim();
        return v !== '' && v !== '-' && v !== '—';
      });
      if (hasData) keepColIdx.push(col);
    }

    const pruned = cleaned.map((r) => keepColIdx.map((idx) => r[idx] || ''));
    let headers = [];
    if (pruned.length > 1 && /^(par[aâ]metro|medida|regi[aã]o|dobra|item)/i.test(pruned[0][0] || '')) {
      headers = pruned.shift();
    }
    return { headers, rows: pruned };
  }

  async function extractFromPDF(arrayBuffer) {
    const pdfjsLib = global.pdfjsLib;
    if (!pdfjsLib) {
      throw new Error('Biblioteca PDF.js não carregou (verifique sua conexão) — você também pode copiar e colar o texto do PDF na opção "Colar texto".');
    }

    if (pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
    }

    let pdf;
    try {
      pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    } catch (workerErr) {
      pdf = await pdfjsLib.getDocument({ data: arrayBuffer, disableWorker: true }).promise;
    }

    const pageTexts = [];
    const tables = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const rawItems = (textContent.items || []).filter((it) => typeof it.str === 'string' && it.str.length > 0);

      // Agrupa itens por linha (tolerância de 4.5 pt para suportar sobrescritos como Kg/m² e alinhamento de <td>)
      const rows = [];
      for (const it of rawItems) {
        if (!it.str.trim()) continue;
        const x = it.transform ? it.transform[4] : 0;
        const y = it.transform ? it.transform[5] : 0;
        const fontSize = it.transform ? Math.hypot(it.transform[0], it.transform[1]) : 10;
        const width = typeof it.width === 'number' && it.width > 0 ? it.width : (it.str.length * fontSize * 0.5);

        let targetRow = rows.find((r) => Math.abs(r.y - y) <= 4.5);
        if (!targetRow) {
          targetRow = { y, cells: [] };
          rows.push(targetRow);
        }
        targetRow.cells.push({ x, y, width, fontSize, text: it.str });
      }

      // Ordena de cima para baixo (Y decrescente) e esquerda para direita (X crescente)
      rows.sort((a, b) => b.y - a.y);

      const pageLines = [];
      const pageTableRows = [];

      for (const row of rows) {
        row.cells.sort((a, b) => a.x - b.x);

        const columns = [];
        let curCol = '';
        let prevRight = null;
        let prevFontSize = 10;

        for (const c of row.cells) {
          const piece = c.text;
          if (prevRight === null) {
            curCol = piece;
          } else {
            const gap = c.x - prevRight;
            const colThreshold = Math.max(14, prevFontSize * 1.6);
            const spaceThreshold = Math.max(1.5, prevFontSize * 0.16);

            if (gap > colThreshold && curCol.trim()) {
              columns.push(curCol.trim());
              curCol = piece;
            } else if (gap > spaceThreshold) {
              curCol = `${curCol.replace(/\s+$/, '')} ${piece.replace(/^\s+/, '')}`;
            } else {
              // Gap mínimo (ex.: glifos acentuados quebrados pelo Chrome: "Suprail" + "í" + "aca")
              curCol += piece;
            }
          }
          prevRight = c.x + c.width;
          prevFontSize = c.fontSize || prevFontSize;
        }
        if (curCol.trim()) columns.push(curCol.trim());

        // Limpa colunas contendo apenas "-" para facilitar o parser e a tabela final
        const nonDashCols = columns.filter((col) => col !== '-' && col !== '—');
        if (nonDashCols.length === 0) continue;

        pageLines.push(nonDashCols.join(' | '));
        if (nonDashCols.length >= 2) {
          pageTableRows.push(nonDashCols);
        }
      }

      pageTexts.push(pageLines.join('\n'));
      if (pageTableRows.length > 0) {
        const cleaned = cleanTableRows(pageTableRows);
        if (cleaned.rows.length > 0) {
          tables.push({
            title: pdf.numPages > 1 ? `Tabela da Avaliação (Página ${pageNum})` : 'Tabela Extraída do PDF',
            headers: cleaned.headers,
            rows: cleaned.rows
          });
        }
      }
    }

    const fullText = pageTexts.join('\n\n').trim();
    if (!fullText) {
      throw new Error('Este PDF parece ser uma imagem escaneada sem texto selecionável. Use a opção "Colar texto" ou "Lançar Manualmente".');
    }

    return { text: fullText, tables };
  }

  function extractTablesFromHTML(htmlStr) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlStr, 'text/html');
    const tables = [];
    const tableEls = doc.querySelectorAll('table');

    tableEls.forEach((tbl, idx) => {
      const rawRows = [];
      tbl.querySelectorAll('tr').forEach((tr) => {
        const cells = Array.from(tr.querySelectorAll('th, td')).map((td) => td.textContent.replace(/\s+/g, ' ').trim());
        if (cells.some((c) => c && c !== '-' && c !== '—')) rawRows.push(cells);
      });
      const cleaned = cleanTableRows(rawRows);
      if (cleaned.headers.length > 0 || cleaned.rows.length > 0) {
        if (cleaned.headers.length === 0 && cleaned.rows.length > 1 && cleaned.rows[0].every((c) => !/\d/.test(c))) {
          cleaned.headers = cleaned.rows.shift();
        }
        let title = `Tabela ${idx + 1}`;
        const prev = tbl.previousElementSibling;
        if (prev && /^H[1-6]|P|STRONG$/i.test(prev.tagName) && prev.textContent.trim().length > 2 && prev.textContent.trim().length < 70) {
          title = prev.textContent.trim();
        }
        tables.push({ title, headers: cleaned.headers, rows: cleaned.rows });
      }
    });

    const plainText = (doc.body ? doc.body.innerText || doc.body.textContent : '') || '';
    return { tables, plainText };
  }

  async function extractFromDOCX(arrayBuffer) {
    const mammoth = global.mammoth;
    if (!mammoth) {
      throw new Error('Biblioteca Mammoth (DOCX) não carregou (verifique sua conexão) — você pode colar o conteúdo na opção "Colar texto".');
    }

    const [htmlRes, rawRes] = await Promise.all([
      mammoth.convertToHtml({ arrayBuffer }),
      mammoth.extractRawText({ arrayBuffer })
    ]);

    const { tables } = extractTablesFromHTML(htmlRes.value || '');
    const tableLines = [];
    for (const t of tables) {
      if (t.title) tableLines.push(t.title);
      if (t.headers.length) tableLines.push(t.headers.join(' | '));
      for (const r of t.rows) tableLines.push(r.join(' | '));
    }

    const combinedText = [rawRes.value || '', tableLines.join('\n')].filter(Boolean).join('\n\n');
    return { text: combinedText, tables };
  }

  function extractFromCSV(csvText) {
    const lines = String(csvText || '').split(/\r?\n/).filter((l) => l.trim());
    if (lines.length === 0) return { text: '', tables: [] };
    const sep = lines[0].includes(';') ? ';' : ',';
    const rawRows = lines.map((l) => l.split(sep).map((c) => c.replace(/^"|"$/g, '').trim()));
    const cleaned = cleanTableRows(rawRows);
    const text = cleaned.rows.map((r) => r.join(' | ')).join('\n');
    return {
      text,
      tables: [{ title: 'Tabela Importada (CSV)', headers: cleaned.headers, rows: cleaned.rows }]
    };
  }

  async function extractFromFile(file) {
    const name = file.name || 'avaliacao';
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';

    if (ext === 'pdf' || file.type === 'application/pdf') {
      const buf = await file.arrayBuffer();
      const res = await extractFromPDF(buf);
      return { ...res, sourceType: 'pdf', fileName: name };
    }

    if (ext === 'docx' || file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const buf = await file.arrayBuffer();
      const res = await extractFromDOCX(buf);
      return { ...res, sourceType: 'docx', fileName: name };
    }

    const textContent = await file.text();

    if (ext === 'html' || ext === 'htm' || file.type === 'text/html') {
      const { tables, plainText } = extractTablesFromHTML(textContent);
      const tableText = tables.map((t) => t.rows.map((r) => r.join(' | ')).join('\n')).join('\n');
      return { text: `${plainText}\n${tableText}`, tables, sourceType: 'file', fileName: name };
    }

    if (ext === 'csv') {
      const res = extractFromCSV(textContent);
      return { ...res, sourceType: 'file', fileName: name };
    }

    if (ext === 'json') {
      try {
        const obj = JSON.parse(textContent);
        const flatLines = [];
        const walk = (o, prefix = '') => {
          if (o && typeof o === 'object' && !Array.isArray(o)) {
            Object.entries(o).forEach(([k, v]) => walk(v, prefix ? `${prefix} ${k}` : k));
          } else if (o !== null && o !== undefined) {
            flatLines.push(`${prefix}: ${o}`);
          }
        };
        walk(obj);
        return { text: flatLines.join('\n'), tables: [], sourceType: 'file', fileName: name };
      } catch (e) {
        return { text: textContent, tables: [], sourceType: 'file', fileName: name };
      }
    }

    return { text: textContent, tables: [], sourceType: 'file', fileName: name };
  }

  // =========================================================================
  // PARSER INTELIGENTE DE AVALIAÇÃO FÍSICA (PT-BR — WEBDIET, DIETBOX, INBODY)
  // =========================================================================

  function extractAllNumbers(str) {
    // Remove expoentes de unidades como kg/m2, kg/m², cm2 para não confundir "2" com medição
    const cleaned = String(str || '').replace(/\b(?:kg\/m2|kg\/m²|m2|m²|cm2|cm²)\b/gi, ' ');
    const matches = cleaned.match(/\d+(?:[.,]\d+)?/g) || [];
    return matches.map((m) => Number(m.replace(',', '.'))).filter((n) => Number.isFinite(n));
  }

  /**
   * Extrai a data mais recente encontrada (suporta tabela WebDiet com múltiplas datas no cabeçalho)
   */
  function extractDateFromText(text) {
    // 1. Cabeçalho "Parâmetro | 08/12/2026 | 15/01/2027" -> pega a última data válida (mais recente)
    const headerMatch = text.match(/par[aâ]metro[^\n]*/i);
    if (headerMatch) {
      const dates = [...headerMatch[0].matchAll(/(\d{1,2})\/(\d{1,2})\/(20\d{2})/g)];
      if (dates.length > 0) {
        const last = dates[dates.length - 1];
        return `${last[3]}-${String(last[2]).padStart(2, '0')}-${String(last[1]).padStart(2, '0')}`;
      }
    }
    // 2. Rótulo explícito
    const ctxMatch = text.match(/(?:data(?:\s+da\s+avalia[cç][aã]o)?|realizada\s+em|emiss[aã]o)[:\s|\-]*(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/i);
    if (ctxMatch) {
      let y = Number(ctxMatch[3]);
      if (y < 100) y += 2000;
      return `${y}-${String(ctxMatch[2]).padStart(2, '0')}-${String(ctxMatch[1]).padStart(2, '0')}`;
    }
    const anyBr = text.match(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/);
    if (anyBr) {
      return `${anyBr[3]}-${String(anyBr[2]).padStart(2, '0')}-${String(anyBr[1]).padStart(2, '0')}`;
    }
    const anyIso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
    if (anyIso) return `${anyIso[1]}-${anyIso[2]}-${anyIso[3]}`;
    return getTodayISO();
  }

  function extractTextAfterLabel(lines, regex) {
    for (const line of lines) {
      const m = line.match(regex);
      if (m && m[1]) {
        const cols = m[1].replace(/^[:|\-\s]+/, '').split('|').map((c) => c.trim()).filter((c) => c && c !== '-' && c !== '—');
        if (cols.length > 0) {
          // Em tabelas multi-coluna (ex.: WebDiet), pega o valor da coluna mais recente (última preenchida)
          const val = cols[cols.length - 1];
          if (val.length >= 2) return val;
        }
      }
    }
    return '';
  }

  function extractKeyValueTablesFromText(lines) {
    const kvRows = [];
    for (const line of lines) {
      if (line.includes('|')) {
        const cols = line.split('|').map((c) => c.trim()).filter((c) => c && c !== '-' && c !== '—');
        if (cols.length >= 2) kvRows.push(cols);
        continue;
      }
      const colonMatch = line.match(/^([^:]{2,45}):\s*(.+)$/);
      if (colonMatch) {
        kvRows.push([colonMatch[1].trim(), colonMatch[2].trim()]);
      }
    }
    if (kvRows.length === 0) return [];
    const cleaned = cleanTableRows(kvRows);
    return [{
      title: 'Resumo Extraído do Documento',
      headers: cleaned.headers.length ? cleaned.headers : ['Parâmetro', 'Valor'],
      rows: cleaned.rows
    }];
  }

  function parseAssessmentContent(rawText, existingTables = [], meta = {}) {
    const lines = String(rawText || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    // Detecta se há múltiplas datas no cabeçalho (relatórios evolutivos como WebDiet)
    // Quando há várias datas na mesma linha, o último número da linha corresponde à avaliação mais recente.
    const headerLine = lines.find((l) => /par[aâ]metro/i.test(l)) || '';
    const multiDateMode = (headerLine.match(/\d{1,2}\/\d{1,2}\/20\d{2}/g) || []).length >= 2;

    const result = {
      date: extractDateFromText(rawText),
      evaluator: extractTextAfterLabel(lines, /(?:avaliador|profissional|nutricionista|cl[ií]nica|academia)[:\s|]+(.+)/i),
      protocol: extractTextAfterLabel(lines, /(?:protocolo|m[eé]todo|equipamento)[:\s|]+(.+)/i),
      fileName: meta.fileName || '',
      sourceType: meta.sourceType || 'manual',
      notes: '',
      weight: null,
      height: null,
      bmi: null,
      bmiClassification: '',
      bodyFatPct: null,
      bodyFatClassification: '',
      fatMassKg: null,
      leanMassKg: null,
      muscleMassKg: null,
      boneMassKg: null,
      residualMassKg: null,
      visceralFat: null,
      bodyDensity: null,
      cmbCm: null,
      cmbClassification: '',
      idealWeightKg: null,
      rcq: null,
      circumferences: {},
      skinfolds: {},
      diameters: {},
      skinfoldsSum: null,
      extractedTables: Array.isArray(existingTables) && existingTables.length > 0
        ? existingTables
        : extractKeyValueTablesFromText(lines)
    };

    let section = 'general';

    const pickValueFromLine = (line, labelRegex, minVal, maxVal) => {
      const m = line.match(labelRegex);
      if (!m) return null;
      const after = line.slice(m.index + m[0].length);
      const valid = extractAllNumbers(after).filter((n) => n >= minVal && n <= maxVal);
      if (valid.length === 0) return null;
      return multiDateMode ? valid[valid.length - 1] : valid[0];
    };

    const pickRightLeftFromLine = (line, labelRegex, minVal, maxVal) => {
      const m = line.match(labelRegex);
      if (!m) return null;
      const after = line.slice(m.index + m[0].length);
      const nums = extractAllNumbers(after).filter((n) => n >= minVal && n <= maxVal);
      if (nums.length >= 2 && !multiDateMode) return { right: nums[0], left: nums[1] };
      if (nums.length >= 1) return { single: multiDateMode ? nums[nums.length - 1] : nums[0] };
      return null;
    };

    // Expande linhas multi-coluna com vários pares "Rótulo: valor | Rótulo2: valor2"
    const parseLines = [];
    for (const l of lines) {
      if (l.includes('|')) {
        const parts = l.split('|').map((p) => p.trim()).filter(Boolean);
        const allKeyVal = parts.length >= 2 && parts.every((p) => /:/.test(p));
        if (allKeyVal) {
          parts.forEach((p) => parseLines.push(p));
          continue;
        }
      }
      parseLines.push(l);
    }

    // Regexes de lateralidade (incluindo "dir.", "esq.", "(d)", "(e)", "direito", "esquerdo")
    const RX_RIGHT = /\b(?:direit[oa]s?|dir\.?|d)\b|\(d\)/;
    const RX_LEFT = /\b(?:esquerd[oa]s?|esq\.?|e)\b|\(e\)/;

    for (const rawLine of parseLines) {
      const norm = normalizeText(rawLine);

      // Mudança de seção contextual
      if (/(dobras?\s+cutaneas?|pregas?\s+cutaneas?|adipometria|pollock|faulkner|guedes)/.test(norm) && !/\d/.test(norm)) {
        section = 'skinfolds';
      } else if (/(perimetria|circunferencias?|perimetros?)/.test(norm) && !/\d/.test(norm)) {
        section = 'circumferences';
      } else if (/(composicao\s+corporal|bioimpedancia|resumo\s+antropometrico)/.test(norm) && !/\d/.test(norm)) {
        section = 'general';
      }

      // --- ANAMNESE & COMPOSIÇÃO CORPORAL ---
      if (result.weight === null && /(^|\|\s*)(peso(?:\s+atual|\s+corporal)?|massa\s+corporal\s+total)\b/.test(norm) && !/ideal|alvo|meta|gord|magr|ossea|musc/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:peso(?:\s+atual|\s+corporal)?|massa\s+corporal\s+total)\b/, 25, 350);
        if (v !== null) result.weight = v;
      }

      if (result.idealWeightKg === null && /peso\s+(?:ideal|alvo|desejavel|meta)\b/.test(norm)) {
        const v = pickValueFromLine(norm, /peso\s+(?:ideal|alvo|desejavel|meta)\b/, 25, 300);
        if (v !== null) result.idealWeightKg = v;
      }

      if (result.height === null && /(^|\|\s*)(altura(?:\s+atual)?|estatura)\b/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:altura(?:\s+atual)?|estatura)\b/, 1.0, 250);
        if (v !== null) {
          result.height = v < 3 ? Math.round(v * 100) : Math.round(v);
        }
      }

      if (result.bmi === null && /(^|\|\s*)(imc|indice\s+de\s+massa\s+corporal)\b/.test(norm) && !/classific/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:imc|indice\s+de\s+massa\s+corporal)\b/, 10, 80);
        if (v !== null) result.bmi = v;
        const clsInline = rawLine.match(/(abaixo\s+do\s+peso|peso\s+normal|eutrofia|sobrepeso|pr[eé][\-\s]?obesidade|obesidade(?:\s+grau\s*[i1-3]+)?)/i);
        if (clsInline && !result.bmiClassification) {
          result.bmiClassification = clsInline[1].trim();
        }
      }

      if (!result.bmiClassification && /classific(?:acao|\.?)\s*(?:do\s+)?imc/.test(norm)) {
        const val = extractTextAfterLabel([rawLine], /classific(?:a[cç][aã]o|\.?)\s*(?:do\s+)?imc[:\s|\-]+(.+)/i);
        if (val) result.bmiClassification = val;
      }

      // CMB (Circunferência Muscular do Braço — não confundir com Braço Relaxado!)
      const isCmbLine = /\bcmb\b|circ\.?\s*musc\.?\s*(?:do\s+)?braco/.test(norm);
      if (isCmbLine) {
        if (/classific/.test(norm)) {
          const val = extractTextAfterLabel([rawLine], /classific(?:a[cç][aã]o|\.?)\s*(?:da\s+)?cmb[:\s|\-]+(.+)/i);
          if (val) result.cmbClassification = val;
        } else if (result.cmbCm === null) {
          const v = pickValueFromLine(norm, /(?:cmb|circ\.?\s*musc\.?\s*(?:do\s+)?braco)[^0-9]*/, 10, 70);
          if (v !== null) result.cmbCm = v;
        }
        continue;
      }

      if (!result.bodyFatClassification && /classif(?:icacao|\.?)\s*(?:do\s+)?(?:%\s*(?:de\s+)?gordura|percentual\s+de\s+gordura)/.test(norm)) {
        const val = extractTextAfterLabel([rawLine], /classif(?:ica[cç][aã]o|\.?)\s*(?:do\s+)?(?:%\s*(?:de\s+)?gordura|percentual\s+de\s+gordura)[:\s|\-]+(.+)/i);
        if (val) result.bodyFatClassification = val;
        continue;
      }

      if (result.bodyFatPct === null && /(percentual\s+de\s+gordura|%\s*(?:de\s+)?gordura|gordura\s+corporal\s*\(%\)|pgc|bf\s*\(?%\)?)/.test(norm) && !/classif/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:percentual\s+de\s+gordura|%\s*(?:de\s+)?gordura|gordura\s+corporal\s*\(%\)|pgc|bf\s*\(?%\)?)/, 2, 70);
        if (v !== null) result.bodyFatPct = v;
      }

      if (result.fatMassKg === null && /(massa\s+(?:de\s+)?gordura|massa\s+gorda|massa\s+gordurosa|peso\s+(?:de\s+)?gordura|peso\s+gordo)/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:massa\s+(?:de\s+)?gordura|massa\s+gorda|massa\s+gordurosa|peso\s+(?:de\s+)?gordura|peso\s+gordo)/, 1, 200);
        if (v !== null) result.fatMassKg = v;
      }

      if (result.leanMassKg === null && /(massa\s+magra|massa\s+livre\s+de\s+gordura|peso\s+magro|mlg)/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:massa\s+magra|massa\s+livre\s+de\s+gordura|peso\s+magro|mlg)/, 15, 200);
        if (v !== null) result.leanMassKg = v;
      }

      if (result.muscleMassKg === null && /(massa\s+muscular(?:\s+esqueletica)?|mme)\b/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:massa\s+muscular(?:\s+esqueletica)?|mme)\b/, 10, 150);
        if (v !== null) result.muscleMassKg = v;
      }

      if (result.boneMassKg === null && /(massa\s+ossea|peso\s+osseo)/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:massa\s+ossea|peso\s+osseo)/, 1, 30);
        if (v !== null) result.boneMassKg = v;
      }

      if (result.residualMassKg === null && /(massa\s+residual|peso\s+residual)/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:massa\s+residual|peso\s+residual)/, 2, 50);
        if (v !== null) result.residualMassKg = v;
      }

      if (result.visceralFat === null && /gordura\s+visceral/.test(norm)) {
        const v = pickValueFromLine(norm, /gordura\s+visceral/, 1, 40);
        if (v !== null) result.visceralFat = v;
      }

      if (result.bodyDensity === null && /densidade\s+corporal/.test(norm)) {
        const v = pickValueFromLine(norm, /densidade\s+corporal/, 0.8, 1.3);
        if (v !== null) result.bodyDensity = v;
      }

      if (result.rcq === null && /(rcq|relacao\s+cintura[\s\-\/]+quadril)/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:rcq|relacao\s+cintura[\s\-\/]+quadril)/, 0.4, 1.6);
        if (v !== null) result.rcq = v;
      }

      if (result.skinfoldsSum === null && /(soma(?:torio)?\s+(?:das?\s+)?(?:dobras|pregas)|total\s+(?:das?\s+)?dobras)/.test(norm)) {
        const v = pickValueFromLine(norm, /(?:soma(?:torio)?\s+(?:das?\s+)?(?:dobras|pregas)|total\s+(?:das?\s+)?dobras)/, 10, 600);
        if (v !== null) result.skinfoldsSum = v;
        continue;
      }

      // --- DIÂMETROS ÓSSEOS (cm) ---
      if (/diametro/.test(norm)) {
        if (/umero/.test(norm)) {
          const v = pickValueFromLine(norm, /umero/, 2, 20);
          if (v !== null) result.diameters.umero = v;
        }
        if (/punho|biestiloide/.test(norm)) {
          const v = pickValueFromLine(norm, /punho|biestiloide/, 2, 15);
          if (v !== null) result.diameters.punho = v;
        }
        if (/femur/.test(norm)) {
          const v = pickValueFromLine(norm, /femur/, 3, 25);
          if (v !== null) result.diameters.femur = v;
        }
        continue;
      }

      // --- DOBRAS CUTÂNEAS (mm) ---
      // Qualquer linha contendo "dobra" / "prega" OU "(mm)" OU seção skinfolds entra aqui!
      const hasDobraWord = /\b(?:dobra|prega)\b/.test(norm);
      const hasMmUnit = /\bmm\b/.test(norm);
      const hasCmUnit = /\bcm\b/.test(norm);
      const isSkinfoldLine = hasDobraWord || hasMmUnit || (section === 'skinfolds' && !hasCmUnit);

      if (isSkinfoldLine || /tricipital|bicipital|subescapular|axilar\s+media|supra[\s\-]?iliaca|supra[\s\-]?espinhal/.test(norm)) {
        const trySf = (key, rx) => {
          if (result.skinfolds[key] !== undefined) return;
          const v = pickValueFromLine(norm, rx, 1, 95);
          if (v !== null) result.skinfolds[key] = v;
        };
        trySf('triceps', /\b(?:dobra\s+(?:da\s+|do\s+)?)?(?:tricipital|triceps)\b/);
        trySf('biceps', /\b(?:dobra\s+(?:da\s+|do\s+)?)?(?:bicipital|biceps)\b/);
        trySf('subescapular', /\b(?:dobra\s+(?:da\s+|do\s+)?)?subescapular\b/);
        trySf('axilarMedia', /\b(?:dobra\s+(?:da\s+|do\s+)?)?axilar\s+media\b/);
        trySf('supraIliaca', /\b(?:dobra\s+(?:da\s+|do\s+)?)?supra[\s\-]?iliaca\b/);
        trySf('supraEspinhal', /\b(?:dobra\s+(?:da\s+|do\s+)?)?supra[\s\-]?espinhal\b/);
        if (isSkinfoldLine) {
          trySf('peitoral', /\b(?:dobra\s+(?:da\s+|do\s+)?)?(?:peitoral|toracica)\b/);
          trySf('abdominal', /\b(?:dobra\s+(?:da\s+|do\s+)?)?(?:abdominal|abdomen)\b/);
          trySf('coxa', /\b(?:dobra\s+(?:da\s+|do\s+)?)?coxa(?:\s+medial|\s+anterior)?\b/);
          trySf('panturrilha', /\b(?:dobra\s+(?:da\s+|do\s+)?)?panturrilha(?:\s+medial)?\b/);
        }
        // Se a linha é explicitamente uma dobra, não deixa vazar para circunferências!
        if (hasDobraWord || hasMmUnit) continue;
      }

      // --- CIRCUNFERÊNCIAS MUSCULARES (cm) ---
      const isCircLine = /\bcircunf(?:erencia)?\.?\b/.test(norm) || hasCmUnit || (section !== 'skinfolds' && !hasMmUnit);
      if (isCircLine) {
        const tryCirc = (key, rx, min = 10, max = 200) => {
          if (result.circumferences[key] !== undefined) return;
          const v = pickValueFromLine(norm, rx, min, max);
          if (v !== null) result.circumferences[key] = v;
        };

        tryCirc('pescoco', /\bpescoco\b/, 20, 70);
        tryCirc('ombro', /\bombros?\b/, 60, 180);
        tryCirc('torax', /\b(?:torax|peitoral)\b/, 50, 180);
        tryCirc('cintura', /\bcintura\b/, 40, 180);
        tryCirc('abdomen', /\b(?:abdomen|abdominal)\b/, 45, 190);
        tryCirc('quadril', /\bquadril\b/, 50, 190);

        const hasD = RX_RIGHT.test(norm);
        const hasE = RX_LEFT.test(norm);

        // Braços contraídos
        if (/braco/.test(norm) && /contra/.test(norm)) {
          if (hasD) tryCirc('bracoDireitoContraido', /braco[^|]*?(?:direit[oa]|dir\.?|\(d\)|\bd\b)/, 15, 75);
          if (hasE) tryCirc('bracoEsquerdoContraido', /braco[^|]*?(?:esquerd[oa]|esq\.?|\(e\)|\be\b)/, 15, 75);
          if (!hasD && !hasE) {
            const rl = pickRightLeftFromLine(norm, /braco[^\d]*/, 15, 75);
            if (rl && rl.right) { result.circumferences.bracoDireitoContraido = rl.right; result.circumferences.bracoEsquerdoContraido = rl.left; }
            else if (rl && rl.single) result.circumferences.bracoDireitoContraido = rl.single;
          }
        } else if (/\bbraco\b/.test(norm) && !/antebraco/.test(norm)) {
          if (hasD) tryCirc('bracoDireito', /braco[^|]*?(?:direit[oa]|dir\.?|\(d\)|\bd\b)/, 15, 75);
          if (hasE) tryCirc('bracoEsquerdo', /braco[^|]*?(?:esquerd[oa]|esq\.?|\(e\)|\be\b)/, 15, 75);
          if (!hasD && !hasE) {
            const rl = pickRightLeftFromLine(norm, /braco[^\d]*/, 15, 75);
            if (rl && rl.right) { result.circumferences.bracoDireito = rl.right; result.circumferences.bracoEsquerdo = rl.left; }
            else if (rl && rl.single) result.circumferences.bracoDireito = rl.single;
          }
        }

        // Antebraços
        if (/antebraco/.test(norm)) {
          if (hasD) tryCirc('antebracoDireito', /antebraco[^|]*?(?:direit[oa]|dir\.?|\(d\)|\bd\b)/, 12, 55);
          if (hasE) tryCirc('antebracoEsquerdo', /antebraco[^|]*?(?:esquerd[oa]|esq\.?|\(e\)|\be\b)/, 12, 55);
          if (!hasD && !hasE) {
            const rl = pickRightLeftFromLine(norm, /antebraco[^\d]*/, 12, 55);
            if (rl && rl.right) { result.circumferences.antebracoDireito = rl.right; result.circumferences.antebracoEsquerdo = rl.left; }
            else if (rl && rl.single) result.circumferences.antebracoDireito = rl.single;
          }
        }

        // Coxas (suporta "Circunf. Medial da Coxa Esq. (cm)" e "Coxa Direita")
        if (/\bcoxa\b/.test(norm)) {
          if (hasD) tryCirc('coxaDireita', /coxa[^|]*?(?:direit[oa]|dir\.?|\(d\)|\bd\b)/, 30, 100);
          if (hasE) tryCirc('coxaEsquerda', /coxa[^|]*?(?:esquerd[oa]|esq\.?|\(e\)|\be\b)/, 30, 100);
          if (!hasD && !hasE) {
            const rl = pickRightLeftFromLine(norm, /coxa[^\d]*/, 30, 100);
            if (rl && rl.right) { result.circumferences.coxaDireita = rl.right; result.circumferences.coxaEsquerda = rl.left; }
            else if (rl && rl.single) result.circumferences.coxaDireita = rl.single;
          }
        }

        // Panturrilhas
        if (/panturrilha/.test(norm)) {
          if (hasD) tryCirc('panturrilhaDireita', /panturrilha[^|]*?(?:direit[oa]|dir\.?|\(d\)|\bd\b)/, 20, 70);
          if (hasE) tryCirc('panturrilhaEsquerda', /panturrilha[^|]*?(?:esquerd[oa]|esq\.?|\(e\)|\be\b)/, 20, 70);
          if (!hasD && !hasE) {
            const rl = pickRightLeftFromLine(norm, /panturrilha[^\d]*/, 20, 70);
            if (rl && rl.right) { result.circumferences.panturrilhaDireita = rl.right; result.circumferences.panturrilhaEsquerda = rl.left; }
            else if (rl && rl.single) result.circumferences.panturrilhaDireita = rl.single;
          }
        }
      }
    }

    // Completa cálculos derivados automaticamente
    if (result.weight && result.height) {
      const calcBmi = Calc.calculateBMI(result.weight, result.height);
      if (result.bmi === null) result.bmi = calcBmi.bmi;
      if (!result.bmiClassification) result.bmiClassification = calcBmi.classification;
    }

    if (result.weight && result.bodyFatPct !== null) {
      if (result.fatMassKg === null) result.fatMassKg = Number(((result.weight * result.bodyFatPct) / 100).toFixed(2));
      if (result.leanMassKg === null) result.leanMassKg = Number((result.weight - result.fatMassKg).toFixed(2));
    }

    const sfValues = Object.values(result.skinfolds).filter((v) => Number.isFinite(Number(v)));
    if (sfValues.length > 0) {
      result.skinfoldsSum = Number(sfValues.reduce((a, b) => a + Number(b), 0).toFixed(1));
    }

    if (result.rcq === null && result.circumferences.cintura && result.circumferences.quadril) {
      result.rcq = Number((result.circumferences.cintura / result.circumferences.quadril).toFixed(2));
    }

    return result;
  }

  async function importAssessmentFile(file) {
    const extracted = await extractFromFile(file);
    return parseAssessmentContent(extracted.text, extracted.tables, {
      fileName: extracted.fileName,
      sourceType: extracted.sourceType
    });
  }

  global.NutriAssessment = {
    CIRCUMFERENCE_FIELDS,
    SKINFOLD_FIELDS,
    DIAMETER_FIELDS,
    importAssessmentFile,
    parseAssessmentContent
  };
})(window);
