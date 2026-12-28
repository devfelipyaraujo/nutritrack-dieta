/**
 * NutriTrack Pro — Assistente IA (via Supabase Edge Function)
 * - Ajuda inteligente sobre todas as funcionalidades do app
 * - Cálculo personalizado de quantidades de alimentos para bater os macros restantes do dia
 * - Entrada por texto ou voz (pt-BR) + botão de 1 clique para lançar refeição sugerida
 */
(function (global) {
  'use strict';

  const EDGE_URL = 'https://rugsekojmcmqcfxborlh.supabase.co/functions/v1/gemini-assistant';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_R3tq-YMGNdqBwmMQr5MDrg_KXpp6CTM';
  const CHAT_STORAGE_KEY = 'nutritrack_ai_chat_v1';

  const STOPWORDS = new Set([
    'a', 'o', 'as', 'os', 'um', 'uma', 'uns', 'umas', 'de', 'da', 'do', 'das', 'dos',
    'em', 'no', 'na', 'nos', 'nas', 'para', 'pra', 'por', 'com', 'sem', 'que', 'qual',
    'quais', 'quanto', 'quantos', 'quanta', 'quantas', 'como', 'onde', 'quando', 'porque',
    'eu', 'meu', 'minha', 'meus', 'minhas', 'voce', 'vc', 'ele', 'ela', 'nos', 'aqui',
    'ali', 'la', 'hoje', 'agora', 'dia', 'noite', 'tarde', 'manha', 'refeicao', 'ultima',
    'tenho', 'tem', 'comer', 'ingerir', 'tomar', 'fazer', 'bater', 'fechar', 'atingir',
    'falta', 'faltam', 'faltando', 'restante', 'restantes', 'meta', 'metas', 'macro',
    'macros', 'macronutrientes', 'proteina', 'proteinas', 'carboidrato', 'carboidratos',
    'carbo', 'carbos', 'gordura', 'gorduras', 'fibra', 'fibras', 'caloria', 'calorias',
    'kcal', 'alimento', 'alimentos', 'casa', 'geladeira', 'opcoes', 'opcao', 'sugira',
    'sugere', 'sugestao', 'monte', 'montar', 'quero', 'preciso', 'posso', 'devo', 'seria',
    'tudo', 'todo', 'todos', 'isso', 'esse', 'essa', 'estou', 'esta', 'sao', 'mais', 'menos',
    'muito', 'pouco', 'bem', 'so', 'apenas', 'tambem', 'ainda', 'ja', 'se', 'ou', 'e', 'mas',
    'cafe', 'almoco', 'lanche', 'jantar', 'ceia', 'treino', 'app', 'aplicativo', 'cadastrar',
    'registrar', 'usar', 'ajuda', 'duvida', 'analisar', 'analise', 'resumo', 'gramas'
  ]);

  let deps = {
    Store: null,
    Parser: null,
    getActiveDate: () => (global.NutriData ? global.NutriData.getTodayISO() : new Date().toISOString().slice(0, 10)),
    onApplySuggestedMeal: null,
    showToast: null
  };

  let messages = [];
  let isOpen = false;
  let isSending = false;
  let recognition = null;
  let isListening = false;
  let manualInputHeight = null;

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatInt(n) {
    return Math.round(Number(n) || 0).toLocaleString('pt-BR');
  }

  function formatDec(n, dec = 1) {
    return (Number(n) || 0).toLocaleString('pt-BR', {
      minimumFractionDigits: 0,
      maximumFractionDigits: dec
    });
  }

  function loadHistory() {
    try {
      const raw = sessionStorage.getItem(CHAT_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.slice(-24) : [];
    } catch {
      return [];
    }
  }

  function saveHistory() {
    try {
      sessionStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(messages.slice(-24)));
    } catch {
      // Ignore storage quota errors
    }
  }

  function parseSuggestedMealBlock(rawReply) {
    const text = String(rawReply || '');
    const regex = /\[REFEICAO_SUGERIDA\]\s*([\s\S]*?)\s*\[\/REFEICAO_SUGERIDA\]/i;
    const match = text.match(regex);
    if (!match) {
      return { cleanText: text.trim(), suggestion: null };
    }
    const cleanText = text.replace(regex, '').trim();
    let suggestion = null;
    try {
      const jsonStr = match[1].replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(jsonStr);
      if (parsed && Array.isArray(parsed.itens) && parsed.itens.length > 0) {
        const cleanItems = parsed.itens
          .filter((it) => it && it.nome && Number(it.quantidade) > 0)
          .map((it) => ({
            nome: String(it.nome).trim(),
            quantidade: Number(it.quantidade),
            unidade: String(it.unidade || 'g').trim()
          }));
        if (cleanItems.length > 0) {
          suggestion = {
            categoria: String(parsed.categoria || 'Jantar').trim(),
            itens: cleanItems
          };
        }
      }
    } catch {
      suggestion = null;
    }
    return { cleanText, suggestion };
  }

  function renderSimpleMarkdown(text) {
    const escaped = escapeHtml(text || '');
    const lines = escaped.split(/\r?\n/);
    const htmlParts = [];
    let inList = false;

    const inlineFormat = (line) =>
      line
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
        .replace(/`([^`]+)`/g, '<code>$1</code>');

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        if (inList) {
          htmlParts.push('</ul>');
          inList = false;
        }
        continue;
      }
      if (/^#{1,4}\s+/.test(line)) {
        if (inList) {
          htmlParts.push('</ul>');
          inList = false;
        }
        const headingText = line.replace(/^#{1,4}\s+/, '');
        htmlParts.push(`<div class="ai-md-heading">${inlineFormat(headingText)}</div>`);
        continue;
      }
      if (/^[-*•]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
        if (!inList) {
          htmlParts.push('<ul class="ai-md-list">');
          inList = true;
        }
        const itemText = line.replace(/^([-*•]|\d+\.)\s+/, '');
        htmlParts.push(`<li>${inlineFormat(itemText)}</li>`);
        continue;
      }
      if (inList) {
        htmlParts.push('</ul>');
        inList = false;
      }
      htmlParts.push(`<p>${inlineFormat(line)}</p>`);
    }
    if (inList) htmlParts.push('</ul>');
    return htmlParts.join('');
  }

  function getDaySnapshot() {
    const Store = deps.Store;
    if (!Store || !Store.state) return null;
    const date = deps.getActiveDate();
    const profile = Store.state.profile || {};
    const totals = Store.getDayTotals ? Store.getDayTotals(date) : { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
    const meals = Store.getMealsByDate ? Store.getMealsByDate(date) : [];
    const waterMl = Store.getHydrationTotalMl ? Store.getHydrationTotalMl(date) : 0;
    const waterGoalMl = Math.round((Number(profile.waterGoalLiters) || 3) * 1000);
    const activity = Store.getDayActivityCalories ? Store.getDayActivityCalories(date) : { totalKcal: 0 };

    const kcalGoal = Number(profile.caloriesGoal) || 2200;
    const protGoal = Number(profile.proteinGoal) || 180;
    const carbGoal = Number(profile.carbsGoal) || 212;
    const fatGoal = Number(profile.fatGoal) || 70;
    const fiberGoal = Number(profile.fiberGoal) || 30;

    return {
      date,
      dateBR: global.NutriData?.formatDateBR ? global.NutriData.formatDateBR(date) : date,
      userName: profile.name || 'Usuário',
      goalType: profile.goal || 'emagrecimento',
      weight: profile.weight || null,
      goals: { calories: kcalGoal, protein: protGoal, carbs: carbGoal, fat: fatGoal, fiber: fiberGoal, waterMl: waterGoalMl },
      consumed: {
        calories: Number(totals.calories) || 0,
        protein: Number(totals.protein) || 0,
        carbs: Number(totals.carbs) || 0,
        fat: Number(totals.fat) || 0,
        fiber: Number(totals.fiber) || 0,
        waterMl: Number(waterMl) || 0
      },
      remaining: {
        calories: Math.max(0, kcalGoal - (Number(totals.calories) || 0)),
        protein: Math.max(0, protGoal - (Number(totals.protein) || 0)),
        carbs: Math.max(0, carbGoal - (Number(totals.carbs) || 0)),
        fat: Math.max(0, fatGoal - (Number(totals.fat) || 0)),
        fiber: Math.max(0, fiberGoal - (Number(totals.fiber) || 0)),
        waterMl: Math.max(0, waterGoalMl - (Number(waterMl) || 0))
      },
      mealsCount: meals.length,
      mealsSummary: meals.map((m) => `${m.category}${m.time ? ' (' + m.time + ')' : ''}: ${formatInt(m.totals?.calories || 0)} kcal, ${formatDec(m.totals?.protein || 0)}g P`),
      activityKcal: Number(activity?.totalKcal) || 0
    };
  }

  function extractMatchedFoodsContext(userMessage) {
    const Store = deps.Store;
    const Parser = deps.Parser;
    if (!Store || !Parser || !Store.getAllFoods) return '';

    const normalize = global.NutriData?.normalizeText || ((s) => String(s || '').toLowerCase());
    const allFoods = Store.getAllFoods();
    const normMsg = normalize(userMessage);
    const rawTokens = normMsg
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOPWORDS.has(t));

    if (rawTokens.length === 0) return '';

    // Build candidate queries (bigrams + single tokens)
    const queries = [];
    for (let i = 0; i < rawTokens.length - 1; i++) {
      queries.push(`${rawTokens[i]} ${rawTokens[i + 1]}`);
    }
    for (const tok of rawTokens) {
      queries.push(tok);
    }

    const picked = [];
    const seenIds = new Set();

    const tryPushFood = (food) => {
      if (!food || seenIds.has(food.id)) return;
      seenIds.add(food.id);
      picked.push(food);
    };

    for (const q of queries) {
      if (picked.length >= 16) break;
      if (typeof Parser.searchFoodCatalog === 'function') {
        const hits = Parser.searchFoodCatalog(q, allFoods, { limit: 3 }) || [];
        // Prefer cooked/ready foods over raw when user doesn't specify "cru"
        const prefersRaw = normMsg.includes('cru') || normMsg.includes('crua');
        const sorted = [...hits].sort((a, b) => {
          const aRaw = a.preparation === 'cru' || /\bcru[ao]?\b/.test(normalize(a.name));
          const bRaw = b.preparation === 'cru' || /\bcru[ao]?\b/.test(normalize(b.name));
          if (!prefersRaw && aRaw !== bRaw) return aRaw ? 1 : -1;
          return 0;
        });
        for (const h of sorted.slice(0, 2)) {
          if (picked.length < 16) tryPushFood(h);
        }
      }
    }

    if (picked.length === 0) return '';

    return picked
      .map((f) => {
        const fib = f.fiber === null || f.fiber === undefined ? 'N/D' : `${formatDec(f.fiber)}g F`;
        return `- ${f.name} (ref ${f.refQty} ${f.unit}): ${formatDec(f.calories)} kcal | ${formatDec(f.protein)}g P | ${formatDec(f.carbs)}g C | ${formatDec(f.fat)}g G | ${fib}`;
      })
      .join('\n');
  }

  function buildAppDataContext() {
    const Store = deps.Store;
    if (!Store || !Store.state) return '';
    const st = Store.state;
    const sections = [];

    // 1. Fichas de treino personalizadas (Meus Treinos)
    const templates = Array.isArray(st.workoutTemplates) ? st.workoutTemplates : [];
    if (templates.length > 0) {
      const tplLines = templates.slice(0, 12).map((tpl) => {
        const exList = (tpl.exercises || [])
          .map((ex) => {
            const grp = ex.group ? ` [${ex.group}]` : '';
            const sets = ex.targetSets || 3;
            const reps = ex.targetReps || '10-12';
            const rest = ex.restSec ? ` (${ex.restSec}s desc.)` : '';
            return `${ex.namePt || ex.name || 'Exercício'}${grp} ${sets}x${reps}${rest}`;
          })
          .join('; ');
        return `- ${tpl.name}${tpl.description ? ` (${tpl.description})` : ''}: ${exList || 'sem exercícios'}`;
      });
      sections.push(`TREINOS PERSONALIZADOS CADASTRADOS (aba Exercícios -> Meus Treinos):\n${tplLines.join('\n')}`);
    } else {
      sections.push('TREINOS PERSONALIZADOS CADASTRADOS: nenhum treino personalizado criado ainda.');
    }

    // 2. Últimas sessões de musculação e cargas
    const strength = Array.isArray(st.strengthSessions) ? [...st.strengthSessions] : [];
    if (strength.length > 0) {
      strength.sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`));
      const sLines = strength.slice(0, 5).map((s) => {
        const exSummary = (s.exercises || []).map((ex) => {
          const sets = ex.sets || [];
          const maxKg = sets.reduce((m, set) => Math.max(m, Number(set.weightKg) || 0), 0);
          return `${ex.namePt || ex.name} (${sets.length} séries, máx ${formatDec(maxKg)} kg)`;
        }).join('; ');
        return `- ${s.date || ''} ${s.templateName || 'Musculação'}${s.durationMin ? ` (${s.durationMin} min)` : ''}: ${exSummary}`;
      });
      sections.push(`ÚLTIMAS SESSÕES DE MUSCULAÇÃO E CARGAS:\n${sLines.join('\n')}`);
    }

    // 3. Últimas sessões de cardio / corrida
    const cardio = Array.isArray(st.cardioSessions) ? [...st.cardioSessions] : [];
    if (cardio.length > 0) {
      cardio.sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`));
      const cLines = cardio.slice(0, 5).map((c) =>
        `- ${c.date || ''} ${c.title || 'Cardio'}: ${formatDec(c.distanceKm, 2)} km${c.pace ? `, pace ${c.pace}/km` : ''}${c.durationText ? `, tempo ${c.durationText}` : ''}${c.caloriesKcal ? `, ${formatInt(c.caloriesKcal)} kcal` : ''}`
      );
      sections.push(`ÚLTIMAS SESSÕES DE CARDIO / CORRIDA:\n${cLines.join('\n')}`);
    }

    // 4. Meta de peso e última avaliação física
    const p = st.profile || {};
    const bodyExtras = [];
    if (p.targetWeight) bodyExtras.push(`Meta de peso: ${formatDec(p.targetWeight)} kg`);
    if (p.strengthDaysPerWeek) bodyExtras.push(`Rotina planejada: musculação ${p.strengthDaysPerWeek}x/sem${p.strengthDurationMin ? ` (${p.strengthDurationMin} min)` : ''}, cardio ${p.cardioDaysPerWeek || 0}x/sem`);
    const assessments = Array.isArray(st.assessments) ? [...st.assessments] : [];
    if (assessments.length > 0) {
      assessments.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      const latest = assessments[0];
      const parts = [
        latest.date ? `data ${latest.date}` : null,
        latest.weight ? `peso ${formatDec(latest.weight)} kg` : null,
        latest.bmi ? `IMC ${formatDec(latest.bmi)}` : null,
        latest.bodyFatPct ? `% gordura ${formatDec(latest.bodyFatPct)}%` : null,
        latest.leanMassKg ? `massa magra ${formatDec(latest.leanMassKg)} kg` : null,
        latest.fatMassKg ? `massa gorda ${formatDec(latest.fatMassKg)} kg` : null
      ].filter(Boolean);
      if (parts.length > 0) bodyExtras.push(`Última avaliação física: ${parts.join(', ')}`);
    }
    if (bodyExtras.length > 0) {
      sections.push(`PERFIL CORPORAL E AVALIAÇÃO:\n- ${bodyExtras.join('\n- ')}`);
    }

    return sections.join('\n\n').slice(0, 4500);
  }

  function buildContextPayload(userMessage) {
    const snap = getDaySnapshot();
    if (!snap) return { summaryText: '', matchedFoodsText: '', appDataText: '' };

    const lines = [
      `Usuário: ${snap.userName} | Objetivo: ${snap.goalType}${snap.weight ? ` | Peso perfil: ${snap.weight} kg` : ''}`,
      `Data selecionada: ${snap.dateBR}`,
      `Metas do dia: ${formatInt(snap.goals.calories)} kcal | Prot ${formatDec(snap.goals.protein)}g | Carb ${formatDec(snap.goals.carbs)}g | Gord ${formatDec(snap.goals.fat)}g | Fibras ${formatDec(snap.goals.fiber)}g | Água ${formatDec(snap.goals.waterMl / 1000, 2)}L`,
      `Já consumido hoje (${snap.mealsCount} refeições): ${formatInt(snap.consumed.calories)} kcal | Prot ${formatDec(snap.consumed.protein)}g | Carb ${formatDec(snap.consumed.carbs)}g | Gord ${formatDec(snap.consumed.fat)}g | Fibras ${formatDec(snap.consumed.fiber)}g | Água ${formatInt(snap.consumed.waterMl)} ml`,
      `FALTANDO PARA BATER AS METAS DE HOJE: ${formatInt(snap.remaining.calories)} kcal | Prot ${formatDec(snap.remaining.protein)}g | Carb ${formatDec(snap.remaining.carbs)}g | Gord ${formatDec(snap.remaining.fat)}g | Fibras ${formatDec(snap.remaining.fiber)}g | Água ${formatInt(snap.remaining.waterMl)} ml`,
      snap.activityKcal > 0 ? `Gasto real das atividades marcadas hoje: ${formatInt(snap.activityKcal)} kcal (indicador separado, não somar à meta)` : null,
      snap.mealsSummary.length > 0 ? `Refeições já registradas hoje: ${snap.mealsSummary.join(' ; ')}` : 'Nenhuma refeição registrada ainda neste dia.'
    ].filter(Boolean);

    return {
      summaryText: lines.join('\n'),
      matchedFoodsText: extractMatchedFoodsContext(userMessage),
      appDataText: buildAppDataContext()
    };
  }

  function renderBalanceStrip() {
    const strip = $('aiBalanceStrip');
    if (!strip) return;
    const snap = getDaySnapshot();
    if (!snap) {
      strip.innerHTML = '';
      return;
    }
    const r = snap.remaining;
    strip.innerHTML = `
      <div class="ai-balance-header">
        <span>Saldo restante (${escapeHtml(snap.dateBR)})</span>
        <strong>${formatInt(r.calories)} kcal</strong>
      </div>
      <div class="ai-balance-pills">
        <span class="ai-macro-pill prot">P: ${formatDec(r.protein)}g</span>
        <span class="ai-macro-pill carb">C: ${formatDec(r.carbs)}g</span>
        <span class="ai-macro-pill fat">G: ${formatDec(r.fat)}g</span>
        <span class="ai-macro-pill fiber">F: ${formatDec(r.fiber)}g</span>
      </div>
    `;
  }

  function renderMessages() {
    const body = $('aiChatMessages');
    if (!body) return;

    if (messages.length === 0) {
      const snap = getDaySnapshot();
      const firstName = snap?.userName && snap.userName !== 'Usuário' ? `, ${snap.userName.split(' ')[0]}` : '';
      body.innerHTML = `
        <div class="ai-welcome-box">
          <div class="ai-welcome-icon">✨</div>
          <h4>Olá${escapeHtml(firstName)}! Sou a IA do NutriTrack Pro</h4>
          <p class="muted small">
            Já estou vendo seu saldo nutricional de hoje em tempo real. Posso montar sua próxima refeição com os alimentos que você tem em casa ou tirar qualquer dúvida sobre como usar o app.
          </p>
        </div>
      `;
      return;
    }

    body.innerHTML = messages
      .map((msg, idx) => {
        if (msg.role === 'user') {
          return `
            <div class="ai-msg ai-msg-user">
              <div class="ai-bubble">${escapeHtml(msg.text).replace(/\n/g, '<br>')}</div>
            </div>
          `;
        }
        const suggestionHtml = msg.suggestion
          ? `
            <div class="ai-suggestion-card">
              <div class="ai-suggestion-head">
                <span>🍽️ Sugestão para <strong>${escapeHtml(msg.suggestion.categoria)}</strong></span>
              </div>
              <ul class="ai-suggestion-items">
                ${msg.suggestion.itens
                  .map(
                    (it) =>
                      `<li><strong>${formatDec(it.quantidade)} ${escapeHtml(it.unidade)}</strong> de ${escapeHtml(it.nome)}</li>`
                  )
                  .join('')}
              </ul>
              <button type="button" class="btn btn-primary btn-sm btn-full ai-apply-meal-btn" data-ai-msg-idx="${idx}">
                ✨ Preencher no Registro de Refeição
              </button>
            </div>
          `
          : '';
        return `
          <div class="ai-msg ai-msg-assistant">
            <div class="ai-avatar">✨</div>
            <div class="ai-bubble">
              <div class="ai-md-content">${renderSimpleMarkdown(msg.text)}</div>
              ${suggestionHtml}
            </div>
          </div>
        `;
      })
      .join('');

    if (isSending) {
      body.innerHTML += `
        <div class="ai-msg ai-msg-assistant ai-msg-loading">
          <div class="ai-avatar">✨</div>
          <div class="ai-bubble">
            <div class="ai-typing-dots"><span></span><span></span><span></span></div>
            <span class="small muted">Analisando seus dados...</span>
          </div>
        </div>
      `;
    }

    body.scrollTop = body.scrollHeight;
  }

  async function getAuthAccessToken() {
    try {
      if (global.NutriCloud && typeof global.NutriCloud.getAccessToken === 'function') {
        return await global.NutriCloud.getAccessToken();
      }
    } catch { /* ignore */ }
    return null;
  }

  async function sendMessage(rawText) {
    const text = String(rawText || '').trim();
    if (!text || isSending) return;

    const accessToken = await getAuthAccessToken();
    if (!accessToken) {
      messages.push({
        role: 'assistant',
        text: '🔒 **Login necessário:** faça login na sua conta do NutriTrack Pro (em **Perfil Corporal → Sincronização na Nuvem** ou clicando em **Entrar** na barra lateral) para conversar com o Assistente IA.'
      });
      saveHistory();
      renderMessages();
      if (typeof deps.showToast === 'function') {
        deps.showToast('Entre na sua conta para usar o Assistente IA.', 'warn');
      }
      return;
    }

    const input = $('aiChatInput');
    if (input) {
      input.value = '';
      autoResizeInput(input);
    }

    const historyToSend = messages.slice(-8).map((m) => ({
      role: m.role,
      text: m.text
    }));

    messages.push({ role: 'user', text });
    saveHistory();
    isSending = true;
    renderMessages();
    updateSendButtonState();

    try {
      const context = buildContextPayload(text);
      const resp = await fetch(EDGE_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          message: text,
          history: historyToSend,
          context
        })
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.reply) {
        const errMsg = data.error || `Erro ao conectar com a IA (HTTP ${resp.status}).`;
        messages.push({
          role: 'assistant',
          text: `⚠️ ${errMsg}`
        });
      } else {
        const parsed = parseSuggestedMealBlock(data.reply);
        messages.push({
          role: 'assistant',
          text: parsed.cleanText,
          suggestion: parsed.suggestion || null
        });
      }
    } catch (err) {
      messages.push({
        role: 'assistant',
        text: '⚠️ Não consegui conectar ao servidor da IA. Verifique sua conexão com a internet e tente novamente.'
      });
    } finally {
      isSending = false;
      saveHistory();
      renderBalanceStrip();
      renderMessages();
      updateSendButtonState();
    }
  }

  function updateSendButtonState() {
    const sendBtn = $('aiChatSendBtn');
    const input = $('aiChatInput');
    if (!sendBtn) return;
    sendBtn.disabled = isSending || !(input && input.value.trim());
  }

  function autoResizeInput(el) {
    if (!el) return;
    if (manualInputHeight !== null) {
      el.style.height = manualInputHeight + 'px';
      el.style.overflowY = el.scrollHeight > manualInputHeight ? 'auto' : 'hidden';
      return;
    }
    if (!el.value) {
      el.style.height = '42px';
      el.style.overflowY = 'hidden';
      return;
    }
    el.style.height = '42px';
    const nextH = Math.min(Math.max(el.scrollHeight, 42), 140);
    el.style.height = nextH + 'px';
    el.style.overflowY = el.scrollHeight > 140 ? 'auto' : 'hidden';
  }

  function setupInputResizer() {
    const resizer = $('aiInputResizer');
    const input = $('aiChatInput');
    if (!resizer || !input) return;

    let dragging = false;
    let startY = 0;
    let startH = 42;

    const onPointerMove = (e) => {
      if (!dragging) return;
      const clientY = e.clientY ?? (e.touches && e.touches[0] ? e.touches[0].clientY : startY);
      const deltaY = startY - clientY; // arrastar para cima aumenta a caixa
      const nextH = Math.round(Math.min(280, Math.max(42, startH + deltaY)));
      manualInputHeight = nextH;
      input.style.height = nextH + 'px';
      input.style.overflowY = input.scrollHeight > nextH ? 'auto' : 'hidden';
    };

    const onPointerUp = () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove('dragging');
      document.body.style.userSelect = '';
    };

    resizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      startY = e.clientY;
      startH = input.getBoundingClientRect().height || 42;
      resizer.classList.add('dragging');
      document.body.style.userSelect = 'none';
      if (resizer.setPointerCapture) {
        try { resizer.setPointerCapture(e.pointerId); } catch {}
      }
    });

    resizer.addEventListener('pointermove', onPointerMove);
    resizer.addEventListener('pointerup', onPointerUp);
    resizer.addEventListener('pointercancel', onPointerUp);

    // Duplo clique volta para o tamanho automático padrão
    resizer.addEventListener('dblclick', () => {
      manualInputHeight = null;
      autoResizeInput(input);
    });
  }

  function syncDrawerViewportForKeyboard() {
    const backdrop = $('aiAssistantModal');
    if (!backdrop || !isOpen) return;
    const vv = global.visualViewport;
    if (vv && vv.height > 0) {
      backdrop.style.top = `${Math.max(0, Math.round(vv.offsetTop))}px`;
      backdrop.style.height = `${Math.round(vv.height)}px`;
      backdrop.style.bottom = 'auto';
      const kbOpen = (global.innerHeight - vv.height > 90) || (vv.height < 520 && global.innerWidth <= 640);
      backdrop.classList.toggle('ai-keyboard-open', kbOpen);
    } else {
      const kbOpen = global.innerHeight < 520 && global.innerWidth <= 640;
      backdrop.classList.toggle('ai-keyboard-open', kbOpen);
    }
    const msgs = $('aiChatMessages');
    if (msgs) msgs.scrollTop = msgs.scrollHeight;
  }

  function resetDrawerViewport() {
    const backdrop = $('aiAssistantModal');
    if (!backdrop) return;
    backdrop.style.top = '';
    backdrop.style.height = '';
    backdrop.style.bottom = '';
    backdrop.classList.remove('ai-keyboard-open');
  }

  function openDrawer(prefillPrompt) {
    const drawer = $('aiAssistantModal');
    if (!drawer) return;
    isOpen = true;
    drawer.classList.remove('hidden');
    syncDrawerViewportForKeyboard();
    renderBalanceStrip();
    renderMessages();
    const input = $('aiChatInput');
    if (input) {
      if (typeof prefillPrompt === 'string' && prefillPrompt) {
        input.value = prefillPrompt;
        autoResizeInput(input);
      }
      updateSendButtonState();
      setTimeout(() => {
        input.focus();
        syncDrawerViewportForKeyboard();
      }, 80);
    }
  }

  function closeDrawer() {
    const drawer = $('aiAssistantModal');
    if (!drawer) return;
    isOpen = false;
    drawer.classList.add('hidden');
    resetDrawerViewport();
    stopVoiceInput();
  }

  function clearChat() {
    messages = [];
    saveHistory();
    renderMessages();
  }

  let usingNativeSpeech = false;
  let nativeSpeechListenersBound = false;
  let nativeBaseText = '';

  function getNativeSpeechPlugin() {
    return (
      global.Capacitor &&
      typeof global.Capacitor.isNativePlatform === 'function' &&
      global.Capacitor.isNativePlatform() &&
      global.Capacitor.Plugins?.NutriSpeech
    ) ? global.Capacitor.Plugins.NutriSpeech : null;
  }

  function bindNativeSpeechListenersOnce(nativeSpeech) {
    if (nativeSpeechListenersBound || !nativeSpeech || typeof nativeSpeech.addListener !== 'function') return;
    nativeSpeechListenersBound = true;

    const applySpokenText = (txt) => {
      const input = $('aiChatInput');
      if (!input || !txt) return;
      input.value = (nativeBaseText ? nativeBaseText + ' ' : '') + txt.trim();
      autoResizeInput(input);
      updateSendButtonState();
    };

    nativeSpeech.addListener('speechPartial', (ev) => {
      if (!isListening || !usingNativeSpeech || ev?.sessionId !== 'assistant') return;
      applySpokenText(ev?.text || '');
    });

    nativeSpeech.addListener('speechResult', (ev) => {
      if (!isListening || !usingNativeSpeech || ev?.sessionId !== 'assistant') return;
      applySpokenText(ev?.text || '');
      stopVoiceInput();
    });

    nativeSpeech.addListener('speechError', (ev) => {
      if (!isListening || !usingNativeSpeech || ev?.sessionId !== 'assistant') return;
      const code = String(ev?.code || '');
      if (code === 'not-allowed' && deps.showToast) {
        deps.showToast('Permissão do microfone negada. Libere o microfone nas configurações do app.', 'error');
      } else if (code === 'network' && deps.showToast) {
        deps.showToast('Sem conexão para o reconhecimento de voz.', 'error');
      }
      stopVoiceInput();
    });
  }

  function stopVoiceInput() {
    if (usingNativeSpeech && isListening) {
      const nativeSpeech = getNativeSpeechPlugin();
      try { nativeSpeech?.stopListening?.(); } catch { /* ignore */ }
    } else if (recognition && isListening) {
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    }
    isListening = false;
    usingNativeSpeech = false;
    const btn = $('aiChatVoiceBtn');
    if (btn) btn.classList.remove('listening');
  }

  async function toggleVoiceInput() {
    if (isListening) {
      stopVoiceInput();
      return;
    }

    const input = $('aiChatInput');
    const btn = $('aiChatVoiceBtn');
    const nativeSpeech = getNativeSpeechPlugin();
    if (nativeSpeech && typeof nativeSpeech.startListening === 'function') {
      bindNativeSpeechListenersOnce(nativeSpeech);
      nativeBaseText = input ? input.value.trim() : '';
      isListening = true;
      usingNativeSpeech = true;
      if (btn) btn.classList.add('listening');
      try {
        await nativeSpeech.startListening({
          lang: 'pt-BR',
          sessionId: 'assistant',
          prompt: 'Faça sua pergunta ao Assistente IA...'
        });
      } catch (err) {
        if (deps.showToast) {
          deps.showToast(err?.message || 'Não foi possível iniciar o microfone agora.', 'error');
        }
        if (err?.code === 'PERMISSION_DENIED_PERMANENT') {
          nativeSpeech.openAppSettings?.().catch(() => {});
        }
        stopVoiceInput();
      }
      return;
    }

    const SpeechRec = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SpeechRec) {
      if (deps.showToast) deps.showToast('Reconhecimento de voz não suportado neste navegador.', 'warn');
      return;
    }
    recognition = new SpeechRec();
    recognition.lang = 'pt-BR';
    recognition.interimResults = true;
    recognition.continuous = false;

    const baseText = input ? input.value.trim() : '';
    isListening = true;
    usingNativeSpeech = false;
    if (btn) btn.classList.add('listening');

    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      if (input) {
        input.value = (baseText ? baseText + ' ' : '') + transcript.trim();
        autoResizeInput(input);
        updateSendButtonState();
      }
    };

    recognition.onerror = () => {
      stopVoiceInput();
    };

    recognition.onend = () => {
      stopVoiceInput();
    };

    try {
      recognition.start();
    } catch {
      stopVoiceInput();
    }
  }

  function bindEvents() {
    $('topbarAiBtn')?.addEventListener('click', () => openDrawer());
    $('aiCloseBtn')?.addEventListener('click', closeDrawer);
    $('aiClearBtn')?.addEventListener('click', clearChat);

    $('aiAssistantModal')?.addEventListener('click', (e) => {
      if (e.target === $('aiAssistantModal')) closeDrawer();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen) closeDrawer();
    });

    const input = $('aiChatInput');
    if (input) {
      input.addEventListener('input', () => {
        autoResizeInput(input);
        updateSendButtonState();
      });
      input.addEventListener('focus', () => {
        setTimeout(syncDrawerViewportForKeyboard, 120);
        setTimeout(syncDrawerViewportForKeyboard, 350);
      });
      input.addEventListener('blur', () => {
        setTimeout(syncDrawerViewportForKeyboard, 150);
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendMessage(input.value);
        }
      });
    }

    if (global.visualViewport) {
      global.visualViewport.addEventListener('resize', syncDrawerViewportForKeyboard);
      global.visualViewport.addEventListener('scroll', syncDrawerViewportForKeyboard);
    }
    global.addEventListener('resize', syncDrawerViewportForKeyboard);

    $('aiChatSendBtn')?.addEventListener('click', () => {
      sendMessage($('aiChatInput')?.value || '');
    });

    $('aiChatVoiceBtn')?.addEventListener('click', toggleVoiceInput);
    setupInputResizer();

    // Quick starter chips
    $('aiQuickChips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-ai-prompt]');
      if (!chip) return;
      const mode = chip.dataset.aiMode || 'send';
      const prompt = chip.dataset.aiPrompt || '';
      if (mode === 'prefill') {
        const inp = $('aiChatInput');
        if (inp) {
          inp.value = prompt;
          autoResizeInput(inp);
          updateSendButtonState();
          inp.focus();
        }
      } else {
        sendMessage(prompt);
      }
    });

    // Apply suggested meal button inside chat
    $('aiChatMessages')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.ai-apply-meal-btn');
      if (!btn) return;
      const idx = Number(btn.dataset.aiMsgIdx);
      const msg = messages[idx];
      if (!msg || !msg.suggestion) return;
      if (typeof deps.onApplySuggestedMeal === 'function') {
        closeDrawer();
        deps.onApplySuggestedMeal(msg.suggestion);
      }
    });
  }

  function init(options) {
    deps = { ...deps, ...(options || {}) };
    messages = loadHistory();
    bindEvents();
  }

  async function interpretVoiceMeal(transcript, currentTime = '') {
    const cleanTranscript = String(transcript || '').trim();
    if (!cleanTranscript) return null;

    const accessToken = await getAuthAccessToken();
    if (!accessToken) {
      // Sem login ativo: retorna null para o app usar o conversor local offline sem quebrar o ditado
      return null;
    }

    const catalogHint = extractMatchedFoodsContext(cleanTranscript);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 11000) : null;

    try {
      const resp = await fetch(EDGE_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          mode: 'voice_meal_parse',
          message: cleanTranscript.slice(0, 2000),
          context: {
            catalogHint,
            currentTime: String(currentTime || '').slice(0, 10)
          }
        }),
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
      if (timer) clearTimeout(timer);
      if (!resp.ok) return null;

      const data = await resp.json().catch(() => ({}));
      const rawReply = String(data?.reply || '').trim();
      if (!rawReply) return null;

      // Extrai JSON mesmo se vier cercado por crases markdown
      const stripped = rawReply.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
      const firstBrace = stripped.indexOf('{');
      const lastBrace = stripped.lastIndexOf('}');
      const jsonStr = (firstBrace !== -1 && lastBrace > firstBrace)
        ? stripped.slice(firstBrace, lastBrace + 1)
        : stripped;

      const parsed = JSON.parse(jsonStr);
      const linhas = Array.isArray(parsed?.linhas)
        ? parsed.linhas.map((l) => String(l || '').trim()).filter(Boolean)
        : [];
      if (linhas.length === 0) return null;

      const horario = typeof parsed?.horario === 'string' && /^\d{1,2}:\d{2}$/.test(parsed.horario.trim())
        ? parsed.horario.trim()
        : '';

      const formattedLines = horario ? [horario, ...linhas] : linhas;
      return {
        horario,
        linhas,
        formattedText: formattedLines.join('\n')
      };
    } catch {
      if (timer) clearTimeout(timer);
      return null;
    }
  }

  function refreshContext() {
    if (isOpen) renderBalanceStrip();
  }

  global.NutriAssistant = {
    init,
    open: openDrawer,
    close: closeDrawer,
    refreshContext,
    parseSuggestedMealBlock,
    interpretVoiceMeal
  };
})(window);
