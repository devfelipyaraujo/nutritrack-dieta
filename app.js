/**
 * NutriTrack Pro — Controlador Principal da Aplicação
 * Gerencia navegação, estado da UI, cálculos em tempo real, gráficos (Chart.js),
 * integração com APIs, histórico, hidratação, evolução de peso e backup.
 */
(function (global) {
  'use strict';

  const {
    MEAL_CATEGORIES,
    FOOD_CATEGORIES,
    UNITS,
    SOURCE_LABELS,
    PREPARATION_LABELS,
    MEDICATION_FREQUENCIES,
    Calc,
    Store,
    toISODate,
    getTodayISO,
    shiftISODate,
    parseISODate,
    formatDateBR,
    formatNumber,
    formatInt,
    normalizeText,
    generateId,
    formatPaceDisplay
  } = global.NutriData;

  const API = global.NutriAPI;
  const Parser = global.NutriParser;
  const Assessment = global.NutriAssessment;
  const Exercises = global.NutriExercises;
  const Cloud = global.NutriCloud;

  // =========================================================================
  // ESTADO DA INTERFACE
  // =========================================================================

  const UI = {
    activeView: 'dashboard',
    activeDate: getTodayISO(),
    historySelectedDate: getTodayISO(),
    calendarYear: new Date().getFullYear(),
    calendarMonth: new Date().getMonth(), // 0-11
    weightChartMode: 'daily', // daily | weekly | monthly
    reportDays: '7', // 7 | 14 | 30 | all

    // Histórico de navegação (botão Voltar Android / PWA)
    navHistory: [],
    isRestoringBack: false,
    lastBackExitPromptMs: 0,
    allowNextPopstateExit: false,

    // Construtor de refeição
    activeMealMode: 'manual', // manual (pesquisa inteligente) | text (colar texto)
    mealSearchFilter: 'all', // all | prepared | raw | packaged | manual
    inlineApiResults: [],
    lastParsedQueryQty: null,
    selectedFoodMeasures: [],
    editingMealId: null,
    selectedFood: null,
    draftItems: [],

    // Importação por texto
    parsedPreview: null,
    pendingQuickFoodParseTarget: null, // { mealIdx, itemIdx }

    // Anamnese / Onboarding
    obStep: 1,
    obIsReEdit: false,
    obLastCalc: null,

    // Banco de alimentos
    activeFoodTab: 'bank',
    editingFoodId: null,
    lastApiResults: [],

    // Avaliação Física
    activeAssessmentId: null,
    draftAssessmentTables: [],

    // Aplicações
    activeAppTab: 'records', // records | calc
    editingApplicationId: null,
    reconState: {
      vialMg: 60,
      waterMl: 2,
      doseVal: 3,
      unit: 'mg', // mg | mcg
      cap: 100,   // 30 | 50 | 100
      freq: 'semana:1'
    },

    // Medicação
    editingMedicationId: null,

    // Exercícios (Cardio OCR + Musculação RepDB + Player Ativo)
    activeExerciseTab: 'cardio', // cardio | templates | catalog | history
    editingCardioId: null,
    editingTemplateId: null,
    draftTemplateExercises: [],
    catalogPageSize: 24,
    activeWorkout: null, // { templateId, templateName, startedAtMs, exercises: [{ exerciseId, namePt, group, restSec, sets: [{ weightKg, reps, done }] }] }
    activeWorkoutClockId: null,
    restTimerSecLeft: 0,
    restEndAtMs: null,
    restTimerId: null,
    exAnimFrame: 0,
    exDetailPaused: false,
    exDetailCurrentId: null,

    // Instâncias Chart.js
    charts: {
      weight: null,
      hydration: null,
      evalSkinfolds: null,
      evalCompare: null,
      applications: null,
      exerciseLoad: null,
      repCalories: null,
      repProtein: null,
      repWeekly: null
    }
  };

  const VIEW_META = {
    dashboard: { title: 'Dashboard', subtitle: 'Resumo nutricional e metas do dia' },
    meals: { title: 'Registrar Refeição', subtitle: 'Cole texto ou monte sua refeição com cálculo automático' },
    foods: { title: 'Alimentos', subtitle: 'Banco local, cadastro manual e API nutricional' },
    history: { title: 'Histórico Alimentar', subtitle: 'Consulte refeições e metas por data' },
    evolution: { title: 'Evolução e Hidratação', subtitle: 'Peso corporal, tendências e ingestão de água' },
    exercises: { title: 'Exercícios', subtitle: '' },
    running: { title: 'Corrida', subtitle: '' },
    calisthenics: { title: 'Calistenia', subtitle: 'Rotinas estilo FitLoop, foco em Core/Abdômen, progressões por nível e timers' },
    assessment: { title: 'Avaliação Física', subtitle: 'Importe PDF/DOCX e acompanhe IMC, composição, circunferências e dobras' },
    applications: { title: 'Aplicação', subtitle: 'Controle de datas, horários, doses (mg) e peso na hora da aplicação' },
    medications: { title: 'Medicação', subtitle: 'Projeção automática de horários e lembretes a cada 30 minutos até confirmar' },
    reports: { title: 'Relatórios e Análises', subtitle: 'Médias, aderência às metas e exportação' },
    social: { title: 'Social', subtitle: 'Amigos, evoluções compartilhadas, comparações e desafios' },
    settings: { title: 'Perfil Corporal', subtitle: 'Anamnese, rotina de treinos, metas e backup' }
  };

  // =========================================================================
  // HELPERS DE DOM E UI
  // =========================================================================

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, type = 'success') {
    const container = $('toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 200ms ease';
      setTimeout(() => el.remove(), 220);
    }, 3400);
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function getCategoryInfo(catId) {
    return MEAL_CATEGORIES.find((c) => c.id === catId) || { id: catId, label: 'Outros', icon: '📌', defaultTime: '12:00' };
  }

  function getSourceBadgeClass(sourceType) {
    if (sourceType === 'taco' || sourceType === 'reference_taco') return 'badge-taco';
    if (sourceType === 'manual') return 'badge-manual';
    return 'badge-source';
  }

  function renderPrepBadge(prep) {
    if (!prep) return '';
    const isRaw = prep === 'cru';
    const label = PREPARATION_LABELS[prep] || prep;
    return `<span class="badge ${isRaw ? 'badge-prep-raw' : 'badge-prep-cooked'}">${isRaw ? '🥩 ' : '🍽️ '}${escapeHtml(label)}</span>`;
  }

  function formatNullableMetric(val, unit = 'g', decimals = 1) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return 'N/D';
    return `${formatNumber(val, decimals)} ${unit}`;
  }

  function getThemeChartColors() {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    return {
      text: isLight ? '#475569' : '#94a3b8',
      grid: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)',
      surface: isLight ? '#ffffff' : '#111827'
    };
  }

  function destroyChart(key) {
    if (UI.charts[key]) {
      UI.charts[key].destroy();
      UI.charts[key] = null;
    }
  }

  // =========================================================================
  // TEMA & NAVEGAÇÃO
  // =========================================================================

  function applyTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    $('themeIcon').textContent = t === 'dark' ? '☀️' : '🌙';
    const settingsBtn = $('settingsThemeBtn');
    if (settingsBtn) {
      settingsBtn.textContent = t === 'dark' ? 'Mudar para Claro' : 'Mudar para Escuro';
    }
  }

  function toggleTheme() {
    const current = Store.state.settings.theme || 'dark';
    const next = current === 'dark' ? 'light' : 'dark';
    Store.updateSettings({ theme: next });
    applyTheme(next);
    // Re-renderiza gráficos ativos para atualizar cores dos eixos
    if (UI.activeView === 'evolution') renderEvolution();
    if (UI.activeView === 'assessment') renderAssessmentView();
    if (UI.activeView === 'reports') renderReports();
  }

  function captureCurrentNavSnapshot() {
    return {
      view: UI.activeView || 'dashboard',
      mealMode: UI.activeMealMode || 'manual',
      foodTab: UI.activeFoodTab || 'bank',
      exTab: UI.activeExerciseTab || 'cardio',
      appTab: UI.activeAppTab || 'records'
    };
  }

  function isSameNavSnapshot(a, b) {
    if (!a || !b) return false;
    if (a.view !== b.view) return false;
    if (a.view === 'meals' && a.mealMode !== b.mealMode) return false;
    if (a.view === 'foods' && a.foodTab !== b.foodTab) return false;
    if (a.view === 'exercises' && a.exTab !== b.exTab) return false;
    if (a.view === 'applications' && a.appTab !== b.appTab) return false;
    return true;
  }

  function ensureBackHistorySentinel() {
    try {
      if (!global.history || typeof global.history.pushState !== 'function') return;
      const st = global.history.state;
      if (!st || !st.__nutriGuard) {
        if (!st || !st.__nutriRoot) {
          global.history.replaceState({ ...(st || {}), __nutriRoot: true }, '');
        }
        global.history.pushState({ __nutriGuard: true, ts: Date.now() }, '');
      }
    } catch { /* file:// fallback */ }
  }

  function pushNavHistorySnapshot() {
    if (UI.isRestoringBack) return;
    const snap = captureCurrentNavSnapshot();
    const last = UI.navHistory[UI.navHistory.length - 1];
    if (!isSameNavSnapshot(last, snap)) {
      UI.navHistory.push(snap);
      if (UI.navHistory.length > 40) UI.navHistory.shift();
    }
    UI.lastBackExitPromptMs = 0;
    ensureBackHistorySentinel();
  }

  function navigateTo(viewId) {
    if (!VIEW_META[viewId]) return;
    if (UI.activeView && UI.activeView !== viewId) {
      pushNavHistorySnapshot();
    }
    UI.activeView = viewId;
    document.body.dataset.activeView = viewId;

    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewId}`);
    });
    document.querySelectorAll('.nav-item, .mnav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewId);
    });

    $('pageTitle').textContent = VIEW_META[viewId].title;
    const userName = Store.state?.profile?.name;
    const subText = (viewId === 'dashboard' && userName)
      ? `Olá, ${userName}! Acompanhe suas metas e sua evolução de hoje`
      : VIEW_META[viewId].subtitle;
    $('pageSubtitle').textContent = subText;
    $('pageSubtitle').classList.toggle('hidden', !subText);

    // Fecha drawer mobile se aberto
    closeMobileDrawer();

    renderActiveView();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function setGlobalDate(isoDate) {
    if (!isoDate) return;
    UI.activeDate = isoDate;
    $('globalDateInput').value = isoDate;
    if (!UI.editingMealId) {
      $('mealDate').value = isoDate;
    }
    renderActiveView();
  }

  function openMobileDrawer() {
    $('sidebar').classList.add('open');
    $('drawerBackdrop').classList.remove('hidden');
  }

  function closeMobileDrawer() {
    $('sidebar').classList.remove('open');
    $('drawerBackdrop').classList.add('hidden');
  }

  // =========================================================================
  // RENDERIZAÇÃO GLOBAL & SIDEBAR
  // =========================================================================

  function renderSidebarGoals() {
    const p = Store.state.profile;
    const displayName = p.name ? p.name.trim() : 'Novo perfil';
    const userEl = $('sidebarUserName');
    if (userEl) userEl.textContent = displayName;
    const initEl = $('sidebarUserInitials');
    if (initEl) {
      const parts = displayName.split(/\s+/).filter(Boolean);
      const initials = parts.length >= 2
        ? `${parts[0][0]}${parts[parts.length - 1][0]}`
        : displayName.slice(0, 2);
      initEl.textContent = initials.toUpperCase();
    }
    $('sidebarCalGoal').textContent = formatInt(p.caloriesGoal);
    $('sidebarProtGoal').textContent = `${formatInt(p.proteinGoal)}g`;
    $('sidebarWaterGoal').textContent = `${formatNumber(p.waterGoalLiters, 1)}L`;
    if (UI.activeView === 'dashboard' && p.name) {
      $('pageSubtitle').textContent = `Olá, ${p.name}! Acompanhe suas metas e sua evolução de hoje`;
    }
  }

  function renderActiveView() {
    renderSidebarGoals();
    switch (UI.activeView) {
      case 'dashboard': renderDashboard(); break;
      case 'meals': renderMealsView(); break;
      case 'foods': renderFoodsView(); break;
      case 'history': renderHistoryView(); break;
      case 'evolution': renderEvolution(); break;
      case 'exercises': renderExercisesView(); break;
      case 'running': renderRunningView(); break;
      case 'calisthenics':
        startExerciseAnimationLoop();
        global.NutriCalisthenics?.onViewEnter();
        break;
      case 'assessment': renderAssessmentView(); break;
      case 'applications': renderApplicationsView(); break;
      case 'medications': renderMedicationsView(); break;
      case 'reports': renderReports(); break;
      case 'social': global.NutriSocial?.onViewEnter(); break;
      case 'settings': renderSettingsView(); break;
    }
    global.NutriAssistant?.refreshContext();
  }

  // =========================================================================
  // 1. DASHBOARD
  // =========================================================================

  function renderDashboard() {
    const date = UI.activeDate;
    const p = Store.state.profile;
    const totals = Store.getDayTotals(date);
    const meals = Store.getMealsByDate(date);
    const waterMl = Store.getHydrationTotalMl(date);
    const waterL = waterMl / 1000;
    const waterGoalL = Number(p.waterGoalLiters) || 3.0;

    // Título da data
    const isToday = date === getTodayISO();
    $('dashDateLabel').textContent = isToday
      ? `Hoje • ${formatDateBR(date)}`
      : formatDateBR(date, true);

    // Anel SVG de calorias (circunferência = 2 * pi * 76 ≈ 477.52)
    const CIRC = 2 * Math.PI * 76;
    const calGoal = Math.max(1, Number(p.caloriesGoal) || 2200);
    const calPctRaw = (totals.calories / calGoal) * 100;
    const calPctClamped = Math.min(100, Math.max(0, calPctRaw));
    const ringEl = $('calRingFill');
    ringEl.style.strokeDasharray = CIRC.toFixed(2);
    ringEl.style.strokeDashoffset = (CIRC * (1 - calPctClamped / 100)).toFixed(2);

    if (calPctRaw > 110) {
      ringEl.style.stroke = '#FB7185';
    } else if (totals.mealCount > 0 && calPctRaw < 68) {
      ringEl.style.stroke = '#f59e0b';
    } else {
      ringEl.style.stroke = '#A3E635';
    }

    const calConsumedRounded = Math.round(totals.calories);
    $('dashCalConsumed').textContent = formatInt(calConsumedRounded);
    $('dashCalGoal').textContent = formatInt(calGoal);
    $('dashCalPct').textContent = `${Math.round(calPctRaw)}%`;

    const remaining = Math.round(calGoal) - calConsumedRounded;
    if (remaining >= 0) {
      $('dashCalRemLabel').textContent = 'Restantes para meta';
      $('dashCalRemaining').textContent = `${formatInt(remaining)} kcal`;
    } else {
      $('dashCalRemLabel').textContent = 'Acima da meta';
      $('dashCalRemaining').textContent = `+${formatInt(Math.abs(remaining))} kcal`;
    }

    const estDeficit = (Number(p.tdee) || 2700) - totals.calories;
    $('dashEstimatedDeficit').textContent = totals.calories > 0
      ? (estDeficit >= 0 ? `-${formatInt(estDeficit)} kcal` : `+${formatInt(Math.abs(estDeficit))} kcal`)
      : '—';
    $('dashBmrRef').textContent = `${formatInt(p.bmr)} kcal`;

    // Gasto calórico real das atividades realizadas nesta data (informativo, não somado à meta!)
    const actKcal = Store.getDayActivityCalories(date);
    const actValEl = $('dashRealActivityKcal');
    const actPillEl = $('dashActivityKcalPill');
    if (actValEl) {
      actValEl.textContent = actKcal.totalKcal > 0 ? `${formatInt(actKcal.totalKcal)} kcal` : '0 kcal';
    }
    if (actPillEl) {
      actPillEl.title = actKcal.breakdownText
        ? `Atividades do dia: ${actKcal.breakdownText} (informativo — não somado à meta calórica)`
        : 'Nenhuma atividade registrada nesta data (informativo — não somado à meta calórica)';
    }

    // Quadro compacto: Peso Inicial x Peso Final do Dia
    renderDashboardDailyWeight(date);

    // Macros e Fibras
    const updateMacroBar = (valId, goalId, pctId, barId, val, goal) => {
      const g = Math.max(1, Number(goal) || 1);
      const pct = (val / g) * 100;
      $(valId).textContent = formatNumber(val, 1);
      $(goalId).textContent = formatInt(g);
      $(pctId).textContent = `(${Math.round(pct)}%)`;
      $(barId).style.width = `${Math.min(100, Math.max(0, pct))}%`;
    };

    updateMacroBar('dashProtVal', 'dashProtGoal', 'dashProtPct', 'dashProtBar', totals.protein, p.proteinGoal);
    updateMacroBar('dashCarbsVal', 'dashCarbsGoal', 'dashCarbsPct', 'dashCarbsBar', totals.carbs, p.carbsGoal);
    updateMacroBar('dashFatVal', 'dashFatGoal', 'dashFatPct', 'dashFatBar', totals.fat, p.fatGoal);
    updateMacroBar('dashFiberVal', 'dashFiberGoal', 'dashFiberPct', 'dashFiberBar', totals.fiber, p.fiberGoal || 30);

    // Razão calórica P/C/G
    const macroKcal = (totals.protein * 4) + (totals.carbs * 4) + (totals.fat * 9);
    if (macroKcal > 0) {
      const pPct = Math.round(((totals.protein * 4) / macroKcal) * 100);
      const cPct = Math.round(((totals.carbs * 4) / macroKcal) * 100);
      const fPct = Math.max(0, 100 - pPct - cPct);
      $('dashMacroRatioBadge').textContent = `${pPct}% P · ${cPct}% C · ${fPct}% G`;
    } else {
      $('dashMacroRatioBadge').textContent = 'Sem consumo';
    }

    // Água
    const waterPct = Math.round((waterL / waterGoalL) * 100);
    $('dashWaterVal').textContent = `${waterL.toFixed(2).replace('.', ',')} L`;
    $('dashWaterGoal').textContent = `${formatNumber(waterGoalL, 1)} L`;
    $('dashWaterPct').textContent = `${waterPct}%`;
    $('dashWaterBar').style.width = `${Math.min(100, waterPct)}%`;

    // Refeições no dia
    $('dashMealsCount').textContent = String(totals.mealCount);
    $('dashItemsCount').textContent = `${totals.itemCount} ${totals.itemCount === 1 ? 'item' : 'itens'}`;
    if (totals.mealCount === 0) {
      $('dashMealSummaryHint').textContent = 'Nenhuma refeição lançada nesta data.';
      if ($('dashLastMealTime')) $('dashLastMealTime').textContent = 'Sem registros hoje';
    } else {
      const names = meals.map((m) => getCategoryInfo(m.category).label);
      $('dashMealSummaryHint').textContent = names.join(' · ');
      const lastMeal = meals[meals.length - 1];
      if ($('dashLastMealTime')) {
        $('dashLastMealTime').textContent = lastMeal?.time ? `Último registro às ${lastMeal.time}` : `${totals.mealCount} refeições registradas`;
      }
    }

    // Peso recente
    const weights = Store.getWeightsSorted();
    const latestW = Store.getLatestWeight();
    $('dashLatestWeight').textContent = `${formatNumber(latestW.weight, 1)} kg`;
    if (weights.length >= 2) {
      const diff = latestW.weight - weights[0].weight;
      const sign = diff > 0 ? '+' : '';
      $('dashWeightDelta').textContent = `(${sign}${formatNumber(diff, 1)} kg)`;
      $('dashWeightDate').textContent = `Última pesagem: ${formatDateBR(latestW.date)}`;
    } else if (weights.length === 1) {
      $('dashWeightDelta').textContent = '';
      $('dashWeightDate').textContent = `Registrado em ${formatDateBR(weights[0].date)}`;
    } else {
      $('dashWeightDelta').textContent = '';
      $('dashWeightDate').textContent = 'Peso configurado no perfil';
    }
    const targetWeight = Number(p.targetWeight) || 0;
    if ($('dashWeightGoalFoot')) {
      $('dashWeightGoalFoot').textContent = targetWeight > 0 ? `Meta de peso: ${formatNumber(targetWeight, 1)} kg` : 'Meta de peso: não definida';
    }
    if ($('dashWeightGoalDiff')) {
      if (targetWeight > 0) {
        const diffGoal = Number((latestW.weight - targetWeight).toFixed(1));
        if (Math.abs(diffGoal) < 0.1) {
          $('dashWeightGoalDiff').textContent = 'Meta atingida!';
        } else {
          $('dashWeightGoalDiff').textContent = `Faltam ${formatNumber(Math.abs(diffGoal), 1)} kg`;
        }
      } else {
        $('dashWeightGoalDiff').textContent = '';
      }
    }

    // Alertas inteligentes (Regra 13)
    renderDashboardAlerts(date, totals, waterL, p);

    // Mini Painel de Medicação, Lembrete de Água, Treino, Streak e Balanço Semanal
    syncWaterReminderUI();
    renderDashboardMedicationsMini(date);
    renderDashboardWorkoutCheckin(date);
    renderDashboardStreaks(date);
    renderDashboardWeeklyBalance(date);

    // Lista de refeições do dia (padrão Performance Atlética com ícones Material)
    renderMealsListContainer($('dashMealsList'), meals, { emptyDate: date, variant: 'athletic' });
  }

  function renderDashboardDailyWeight(date) {
    const startInp = $('dashDayStartWeight');
    const endInp = $('dashDayEndWeight');
    const badge = $('dashDailyWeightDiffBadge');
    const summary = $('dashDailyWeightSummary');
    if (!startInp || !endInp || !badge || !summary) return;

    const dw = Store.getDailyWeight(date);
    if (document.activeElement !== startInp) startInp.value = dw.morningKg !== null ? dw.morningKg : '';
    if (document.activeElement !== endInp) endInp.value = dw.eveningKg !== null ? dw.eveningKg : '';

    if (dw.morningKg !== null && dw.eveningKg !== null) {
      const diff = Number((dw.eveningKg - dw.morningKg).toFixed(2));
      const sign = diff > 0 ? '+' : '';
      badge.textContent = `${sign}${formatNumber(diff, 1)} kg`;
      badge.className = `badge ${diff <= 0 ? 'badge-accent' : 'badge-warn'}`;
      summary.innerHTML = `<strong>${formatNumber(dw.morningKg, 1)} kg</strong> (inicial) → <strong>${formatNumber(dw.eveningKg, 1)} kg</strong> (final)<br/>Diferença no dia: <strong style="color:${diff <= 0 ? 'var(--accent)' : 'var(--amber)'};">${sign}${formatNumber(diff, 1)} kg</strong>`;
    } else if (dw.morningKg !== null) {
      badge.textContent = `${formatNumber(dw.morningKg, 1)} kg`;
      badge.className = 'badge badge-neutral';
      summary.innerHTML = `Peso inicial registrado: <strong>${formatNumber(dw.morningKg, 1)} kg</strong>.<br/>Informe o peso final à noite para comparar a variação do dia.`;
    } else if (dw.eveningKg !== null) {
      badge.textContent = `${formatNumber(dw.eveningKg, 1)} kg`;
      badge.className = 'badge badge-neutral';
      summary.innerHTML = `Peso final registrado: <strong>${formatNumber(dw.eveningKg, 1)} kg</strong>.<br/>Informe o peso inicial para comparar a variação do dia.`;
    } else {
      badge.textContent = '—';
      badge.className = 'badge badge-neutral';
      summary.textContent = 'Registre o peso inicial (manhã) e final (noite) para comparar a variação ao longo do dia.';
    }
  }

  function renderDashboardMedicationsMini(date) {
    const listEl = $('dashMedMiniList');
    const badgeEl = $('dashMedCountBadge');
    if (!listEl || !badgeEl) return;

    const doses = Store.getMedicationsForDate(date);
    if (doses.length === 0) {
      badgeEl.textContent = '0 doses';
      badgeEl.className = 'badge badge-neutral';
      listEl.innerHTML = `<p class="muted small" style="grid-column:1/-1;">Nenhuma medicação projetada para ${date === getTodayISO() ? 'hoje' : formatDateBR(date)}. Clique em <strong>Gerenciar →</strong> para cadastrar horários com alerta a cada 30 min.</p>`;
      return;
    }

    const takenCount = doses.filter((d) => d.taken).length;
    const overdueCount = doses.filter(isDoseDueNow).length;
    badgeEl.textContent = `${takenCount} / ${doses.length} tomadas`;
    badgeEl.className = `badge ${overdueCount > 0 ? 'badge-danger' : (takenCount === doses.length ? 'badge-accent' : 'badge-neutral')}`;

    listEl.innerHTML = doses.map((d) => {
      const overdue = isDoseDueNow(d);
      const cls = d.taken ? 'taken' : (overdue ? 'overdue' : 'pending');
      const statusTxt = d.taken ? 'Tomado' : (overdue ? 'Atrasado' : 'Programado');
      const ico = d.taken ? 'check_circle' : (overdue ? 'notifications_active' : 'schedule');
      const dataAttrs = d.taken
        ? `data-undo-med-key="${escapeHtml(d.key)}" data-med-date="${escapeHtml(d.date)}" data-med-id="${escapeHtml(d.medId)}" data-med-time="${escapeHtml(d.time)}"`
        : `data-confirm-med-key="${escapeHtml(d.key)}" data-med-date="${escapeHtml(d.date)}" data-med-id="${escapeHtml(d.medId)}" data-med-time="${escapeHtml(d.time)}"`;
      return `
        <button type="button" class="dash-med-tile-v2 ${cls}" ${dataAttrs} title="${d.taken ? 'Clique para desfazer' : 'Clique para marcar como tomado'}">
          <div class="dash-med-tile-top">
            <span class="dash-med-tile-time">${escapeHtml(d.time)}</span>
            <span class="material-symbols-outlined dash-med-tile-ico" aria-hidden="true">${ico}</span>
          </div>
          <span class="dash-med-tile-name">${escapeHtml(d.name)}</span>
          <span class="dash-med-tile-status">${statusTxt}</span>
        </button>
      `;
    }).join('');
  }

  function renderDashboardWorkoutCheckin(date) {
    const summary = Store.getWeeklyWorkoutsSummary(date);
    const w = summary.todayWorkout;

    const strBtn = $('dashToggleStrengthBtn');
    const carBtn = $('dashToggleCardioBtn');
    if (!strBtn || !carBtn) return;

    strBtn.classList.toggle('active', w.strength);
    $('dashStrengthCheck').textContent = w.strength ? 'check_box' : 'check_box_outline_blank';
    $('dashStrengthSub').textContent = w.strength
      ? `Concluído${w.strengthMin ? ` · ${w.strengthMin} min` : ''}`
      : 'Toque para marcar hoje';

    carBtn.classList.toggle('active', w.cardio);
    $('dashCardioCheck').textContent = w.cardio ? 'check_box' : 'check_box_outline_blank';
    $('dashCardioSub').textContent = w.cardio
      ? `Concluído${w.cardioKm ? ` · ${formatNumber(w.cardioKm, 2)} km` : ''}${w.cardioKcal ? ` (${formatInt(w.cardioKcal)} kcal)` : ''}`
      : 'Registrar em Corrida ou Exercícios';

    const detailsRow = $('dashWorkoutDetailsRow');
    detailsRow?.classList.toggle('hidden', !w.strength);
    $('dashStrengthMinWrap')?.classList.toggle('hidden', !w.strength);

    if ($('dashWorkoutStrengthMin') && document.activeElement !== $('dashWorkoutStrengthMin')) {
      $('dashWorkoutStrengthMin').value = w.strengthMin ?? '';
    }

    const kcalBadge = $('dashWorkoutKcalBadge');
    if (kcalBadge) {
      if (summary.todayEstimatedKcal > 0) {
        kcalBadge.textContent = `~${formatInt(summary.todayEstimatedKcal)} kcal treino`;
        kcalBadge.classList.remove('hidden');
      } else {
        kcalBadge.classList.add('hidden');
      }
    }

    const strGoal = summary.strengthGoal;
    const carGoal = summary.cardioGoal;
    $('dashWeekStrengthText').textContent = strGoal > 0 ? `${summary.strengthCount} / ${strGoal}` : `${summary.strengthCount}x`;
    $('dashWeekStrengthBar').style.width = `${Math.min(100, strGoal > 0 ? (summary.strengthCount / strGoal) * 100 : (summary.strengthCount > 0 ? 100 : 0))}%`;

    const kmTag = summary.totalCardioKm > 0 ? ` (${formatNumber(summary.totalCardioKm, 1)} km)` : '';
    $('dashWeekCardioText').textContent = (carGoal > 0 ? `${summary.cardioCount} / ${carGoal}` : `${summary.cardioCount}x`) + kmTag;
    $('dashWeekCardioBar').style.width = `${Math.min(100, carGoal > 0 ? (summary.cardioCount / carGoal) * 100 : (summary.cardioCount > 0 ? 100 : 0))}%`;
  }

  function renderDashboardStreaks(date) {
    const s = Store.getConsistencyStreaks(date);
    if (!$('streakLoggingCount')) return;

    $('streakLoggingCount').textContent = formatInt(s.loggingStreak);
    $('streakProteinCount').textContent = formatInt(s.proteinStreak);
    $('streakWaterCount').textContent = formatInt(s.waterStreak);

    const best = Math.max(s.loggingStreak, s.proteinStreak, s.waterStreak);
    $('dashStreakBestBadge').innerHTML = best > 0
      ? `<span class="material-symbols-outlined text-coral" aria-hidden="true">local_fire_department</span><span>Melhor: ${best} ${best === 1 ? 'dia' : 'dias'}</span>`
      : 'Comece hoje!';

    const todayIso = getTodayISO();
    $('dashStreak7DayGrid').innerHTML = s.last7Days.map((d) => {
      const tip = `${formatDateBR(d.date)}: ${d.hasMeals ? 'Refeições ✓' : 'Sem refeições'} | ${d.hitProtein ? 'Proteína ✓' : 'Proteína —'} | ${d.hitWater ? 'Água ✓' : 'Água —'}`;
      const tone = (d.hasMeals && d.hitProtein && d.hitWater)
        ? 'volt'
        : (d.hasMeals ? 'cyan' : 'coral');
      return `
        <div class="dash-s7-cell-v2 ${d.date === todayIso ? 'today' : ''}" title="${escapeHtml(tip)}">
          <span class="dash-s7-lbl">${d.shortDay}</span>
          <span class="dash-s7-dot ${tone}"></span>
        </div>
      `;
    }).join('');
  }

  function renderDashboardWeeklyBalance(date) {
    const wb = Store.getWeeklyCalorieBalance(date);
    const summaryEl = $('dashWeeklyBalanceSummary');
    const barsEl = $('dashWeeklyBarsGrid');
    const badgeEl = $('dashWeeklyBalanceBadge');
    if (!summaryEl || !barsEl || !badgeEl) return;

    if (wb.loggedDays === 0) {
      badgeEl.textContent = 'Sem registros nos últimos 7 dias';
      badgeEl.className = 'badge badge-neutral';
      summaryEl.innerHTML = `<p class="muted small">Registre suas refeições para acompanhar o saldo acumulado da semana (ideal para equilibrar dias mais livres).</p>`;
    } else {
      const diff = wb.balanceVsGoal;
      if (diff <= 0) {
        badgeEl.textContent = `${formatInt(Math.abs(diff))} kcal de margem acumulada`;
        badgeEl.className = 'badge badge-accent';
      } else {
        badgeEl.textContent = `+${formatInt(diff)} kcal acima da meta`;
        badgeEl.className = 'badge badge-danger';
      }

      summaryEl.innerHTML = `
        <div class="wb-stat-box">
          <span>Dias registrados (7d)</span>
          <strong>${wb.loggedDays} / 7 dias</strong>
        </div>
        <div class="wb-stat-box">
          <span>Média diária</span>
          <strong>${formatInt(wb.avgConsumed)} kcal</strong>
        </div>
        <div class="wb-stat-box">
          <span>Total consumido</span>
          <strong>${formatInt(wb.totalConsumed)} kcal</strong>
        </div>
        <div class="wb-stat-box">
          <span>Saldo vs Meta (${formatInt(wb.totalLoggedGoal)} kcal)</span>
          <strong style="color:${diff <= 0 ? 'var(--accent)' : 'var(--rose)'};">${diff > 0 ? '+' : ''}${formatInt(diff)} kcal</strong>
        </div>
      `;
    }

    const maxKcal = Math.max(wb.dailyGoal * 1.15, ...wb.days.map((d) => d.consumed), 100);
    const todayIso = getTodayISO();
    barsEl.innerHTML = wb.days.map((d) => {
      const pctH = d.hasMeals ? Math.max(8, Math.min(100, Math.round((d.consumed / maxKcal) * 100))) : 0;
      let cls = 'empty';
      if (d.hasMeals) {
        const ratio = d.consumed / wb.dailyGoal;
        cls = ratio > 1.08 ? 'high' : (ratio < 0.85 ? 'low' : 'ok');
      }
      const title = d.hasMeals
        ? `${formatDateBR(d.date)}: ${formatInt(d.consumed)} / ${formatInt(d.goal)} kcal (${d.diff > 0 ? '+' : ''}${formatInt(d.diff)} kcal)`
        : `${formatDateBR(d.date)}: Sem registros`;
      return `
        <div class="wb-day-col ${d.date === todayIso ? 'today' : ''}" title="${escapeHtml(title)}">
          <span class="wb-day-kcal">${d.hasMeals ? formatInt(d.consumed) : '—'}</span>
          <div class="wb-bar-track">
            <div class="wb-bar-fill ${cls}" style="height:${pctH}%"></div>
          </div>
          <span class="wb-day-wd">${d.weekday}</span>
        </div>
      `;
    }).join('');

    renderWeeklyMacrosBudget(date);
  }

  function renderWeeklyMacrosBudget(date) {
    const cardsEl = $('dashWeeklyMacrosCards');
    const rangeEl = $('dashWeeklyMacrosRange');
    const badgeEl = $('dashWeeklyMacrosBadge');
    const canvas = $('dashWeeklyMacrosChart');
    if (!cardsEl || !canvas) return;

    const wm = Store.getWeeklyMacrosBudget(date);
    const fmtShort = (iso) => {
      const [, m, d] = iso.split('-');
      return `${d}/${m}`;
    };

    if (rangeEl) {
      rangeEl.textContent = `Semana ${fmtShort(wm.mondayIso)} a ${fmtShort(wm.sundayIso)} (Seg–Dom)`;
    }
    if (badgeEl) {
      if (wm.remainingDaysAfterAnchor > 0) {
        badgeEl.textContent = `${wm.remainingDaysAfterAnchor} ${wm.remainingDaysAfterAnchor === 1 ? 'dia restante' : 'dias restantes'} até Dom`;
        badgeEl.className = 'badge badge-accent';
      } else {
        badgeEl.textContent = 'Último dia da semana (Dom)';
        badgeEl.className = 'badge badge-neutral';
      }
    }

    // Cards detalhados por macro (Falta na semana + Compensação sugerida por dia restante)
    const paMacroColors = {
      protein: '#A3E635',
      carbs: '#22D3EE',
      fat: '#FB7185',
      fiber: '#A78BFA'
    };
    cardsEl.innerHTML = wm.items.map((item) => {
      const barPct = Math.min(100, Math.max(0, Math.round(item.pct)));
      const itemColor = paMacroColors[item.key] || item.color;
      let compLine = '';
      if (item.remaining <= 0.1) {
        compLine = `<span class="wm-comp ok">Meta semanal concluída${item.excess >= 1 ? ` (+${formatNumber(item.excess, 0)} g)` : ''}</span>`;
      } else if (wm.remainingDaysAfterAnchor > 0) {
        const deltaSign = item.deltaPerDay > 0 ? '+' : '';
        const deltaBadge = Math.abs(item.deltaPerDay) >= 1
          ? ` (${deltaSign}${formatNumber(item.deltaPerDay, 0)} g/dia vs meta)`
          : ' (na meta diária)';
        compLine = `<span class="wm-comp">Compensação: <strong style="color:${itemColor};">~${formatNumber(item.perRemainingDay, 0)} g/dia</strong> nos ${wm.remainingDaysAfterAnchor}d restantes${deltaBadge}</span>`;
      } else {
        compLine = `<span class="wm-comp">Restam <strong style="color:${itemColor};">${formatNumber(item.remaining, 0)} g</strong> hoje para fechar a semana</span>`;
      }

      return `
        <div class="dash-wm-card-v2">
          <div>
            <div class="dash-wm-card-head">
              <span class="dash-wm-card-lbl">${item.label}</span>
              <span class="dash-wm-card-pct" style="color:${itemColor};">${formatNumber(item.pct, 0)}%</span>
            </div>
            <div class="dash-bar-track-v2 sm dark-track">
              <div class="dash-bar-fill-v2" style="width:${barPct}%;background:${itemColor};"></div>
            </div>
          </div>
          <div class="dash-wm-card-nums">
            <strong>${formatNumber(item.consumed, 0)} g / ${formatNumber(item.weeklyGoal, 0)} g</strong>
            <span>${item.remaining > 0.1 ? `Falta: ${formatNumber(item.remaining, 0)} g` : 'Concluído'}</span>
          </div>
          <div class="dash-wm-card-comp">${compLine}</div>
        </div>
      `;
    }).join('');

    // Gráfico horizontal Chart.js (% da Meta Semanal + barra de referência 100%)
    if (typeof Chart === 'undefined') return;
    if (UI.charts.weeklyMacros) {
      UI.charts.weeklyMacros.destroy();
      UI.charts.weeklyMacros = null;
    }

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const textColor = isLight ? '#334155' : '#F1F5F9';
    const mutedTick = isLight ? '#64748b' : '#94A3B8';
    const gridColor = isLight ? 'rgba(15, 23, 42, 0.08)' : '#263042';
    const remBarColor = isLight ? 'rgba(15, 23, 42, 0.08)' : '#131822';

    const consumedPcts = wm.items.map((it) => Math.min(130, Number(it.pct.toFixed(1))));
    const remainingPcts = wm.items.map((it) => Math.max(0, Number((100 - it.pct).toFixed(1))));

    UI.charts.weeklyMacros = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: wm.items.map((it) => it.label),
        datasets: [
          {
            label: 'Consumido na semana (%)',
            data: consumedPcts,
            backgroundColor: wm.items.map((it) => paMacroColors[it.key] || it.color),
            borderRadius: 4,
            barThickness: 16
          },
          {
            label: 'Restante para 100% (%)',
            data: remainingPcts,
            backgroundColor: remBarColor,
            borderRadius: 4,
            barThickness: 16
          }
        ]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label(ctx) {
                const it = wm.items[ctx.dataIndex];
                if (!it) return '';
                if (ctx.datasetIndex === 0) {
                  return `Consumido: ${formatNumber(it.consumed, 0)} g de ${formatNumber(it.weeklyGoal, 0)} g (${formatNumber(it.pct, 1)}%)`;
                }
                const comp = wm.remainingDaysAfterAnchor > 0 && it.remaining > 0
                  ? ` (~${formatNumber(it.perRemainingDay, 0)} g/dia nos ${wm.remainingDaysAfterAnchor}d restantes)`
                  : '';
                return `Falta na semana: ${formatNumber(it.remaining, 0)} g${comp}`;
              }
            }
          }
        },
        scales: {
          x: {
            stacked: true,
            min: 0,
            max: Math.max(100, ...consumedPcts),
            grid: { color: gridColor },
            ticks: {
              color: mutedTick,
              font: { family: "'JetBrains Mono', monospace", size: 10 },
              callback: (v) => `${v}%`
            }
          },
          y: {
            stacked: true,
            grid: { display: false },
            ticks: { color: textColor, font: { family: "'Inter', sans-serif", size: 11, weight: '600' } }
          }
        }
      }
    });
  }

  const DASH_ALERT_DISMISS_STORAGE_KEY = 'nutritrack_dismissed_dash_alerts_v1';
  const DASH_ALERT_SNOOZE_MS = 60 * 60 * 1000; // 1 hora

  function getDismissedDashboardAlerts() {
    try {
      const raw = localStorage.getItem(DASH_ALERT_DISMISS_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function dismissDashboardAlert(date, alertKey) {
    const map = getDismissedDashboardAlerts();
    const now = Date.now();
    // Limpa entradas já expiradas
    for (const k of Object.keys(map)) {
      if (!map[k] || map[k] <= now) delete map[k];
    }
    map[`${date}:${alertKey}`] = now + DASH_ALERT_SNOOZE_MS;
    try {
      localStorage.setItem(DASH_ALERT_DISMISS_STORAGE_KEY, JSON.stringify(map));
    } catch { /* ignore */ }
  }

  function isDashboardAlertDismissed(date, alertKey) {
    const map = getDismissedDashboardAlerts();
    const until = map[`${date}:${alertKey}`];
    if (!until) return false;
    if (until <= Date.now()) {
      delete map[`${date}:${alertKey}`];
      try {
        localStorage.setItem(DASH_ALERT_DISMISS_STORAGE_KEY, JSON.stringify(map));
      } catch { /* ignore */ }
      return false;
    }
    return true;
  }

  function renderDashboardAlerts(date, totals, waterL, profile) {
    const container = $('dashboardAlerts');
    if (!container) return;
    const alerts = [];
    const isPastDay = date < getTodayISO();

    if (totals.mealCount > 0) {
      const calRatio = totals.calories / Math.max(1, profile.caloriesGoal);
      const protRatio = totals.protein / Math.max(1, profile.proteinGoal);

      if (totals.calories < profile.bmr * 0.82 && (isPastDay || totals.mealCount >= 3)) {
        alerts.push({
          key: 'cal_very_low',
          type: 'danger',
          icon: '⚠️',
          text: `<strong>Ingestão calórica muito baixa (${formatInt(totals.calories)} kcal):</strong> valor bem abaixo do seu metabolismo basal estimado (${formatInt(profile.bmr)} kcal) e da meta (${formatInt(profile.caloriesGoal)} kcal). Déficits excessivos podem comprometer massa muscular, recuperação nos treinos e aporte de micronutrientes.`
        });
      } else if (calRatio < 0.75 && (isPastDay || totals.mealCount >= 3)) {
        alerts.push({
          key: 'cal_low',
          type: 'warn',
          icon: '⚡',
          text: `<strong>Calorias abaixo da meta (${Math.round(calRatio * 100)}%):</strong> faltam cerca de ${formatInt(profile.caloriesGoal - totals.calories)} kcal para atingir sua meta diária. Considere incluir alimentos nutritivos para manter energia e preservar massa magra.`
        });
      } else if (calRatio >= 0.85 && calRatio <= 1.08 && protRatio >= 0.90) {
        alerts.push({
          key: 'cal_balanced',
          type: 'success',
          icon: '✅',
          text: `<strong>Excelente equilíbrio nutricional!</strong> Você está dentro da faixa planejada de calorias (${Math.round(calRatio * 100)}%) e com ótimo aporte proteico (${formatNumber(totals.protein, 1)} g).`
        });
      }

      if ((isPastDay || totals.mealCount >= 3) && protRatio < 0.75) {
        alerts.push({
          key: 'protein_low',
          type: 'warn',
          icon: '🥩',
          text: `<strong>Proteína abaixo do alvo (${formatNumber(totals.protein, 1)} g / ${profile.proteinGoal} g):</strong> priorizar proteínas nas próximas refeições ajuda na saciedade e na preservação muscular.`
        });
      }

      if ((isPastDay || totals.mealCount >= 3) && totals.fiber < (profile.fiberGoal || 30) * 0.5) {
        alerts.push({
          key: 'fiber_low',
          type: 'warn',
          icon: '🌿',
          text: `<strong>Fibras baixas neste dia (${formatNumber(totals.fiber, 1)} g):</strong> incluir feijão, aveia, frutas, legumes ou psyllium (sempre com bastante água) ajuda no funcionamento intestinal.`
        });
      }
    }

    const visibleAlerts = alerts.filter((a) => !isDashboardAlertDismissed(date, a.key));

    container.innerHTML = visibleAlerts.map((a) => `
      <div class="alert-banner ${a.type}" data-alert-key="${a.key}">
        <span class="alert-banner-icon">${a.icon}</span>
        <div class="alert-banner-body">${a.text}</div>
        <button type="button" class="alert-dismiss-btn" data-dismiss-alert="${a.key}" title="Ocultar por 1 hora" aria-label="Fechar aviso por 1 hora">&times;</button>
      </div>
    `).join('');

    container.querySelectorAll('[data-dismiss-alert]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.dismissAlert;
        dismissDashboardAlert(date, key);
        renderDashboardAlerts(date, totals, waterL, profile);
        if (typeof showToast === 'function') {
          showToast('Aviso ocultado por 1 hora.');
        }
      });
    });

    // Reagenda reexibição automática caso o usuário permaneça no Dashboard após 1 hora
    if (UI._dashAlertReappearTimer) {
      clearTimeout(UI._dashAlertReappearTimer);
      UI._dashAlertReappearTimer = null;
    }
    const hiddenAlerts = alerts.filter((a) => isDashboardAlertDismissed(date, a.key));
    if (hiddenAlerts.length > 0) {
      const map = getDismissedDashboardAlerts();
      const soonest = Math.min(...hiddenAlerts.map((a) => map[`${date}:${a.key}`] || Infinity));
      if (Number.isFinite(soonest)) {
        const waitMs = Math.max(1000, soonest - Date.now() + 250);
        UI._dashAlertReappearTimer = setTimeout(() => {
          if (UI.activeView === 'dashboard') {
            renderDashboard();
          }
        }, Math.min(waitMs, DASH_ALERT_SNOOZE_MS + 5000));
      }
    }
  }

  function getMealCategoryAthleticIcon(category) {
    const key = String(category || '').toLowerCase();
    if (key.includes('cafe') || key.includes('manh')) return { icon: 'wb_sunny', cls: 'volt' };
    if (key.includes('almoco') || key.includes('almoço')) return { icon: 'restaurant', cls: 'volt' };
    if (key.includes('jantar') || key.includes('ceia') || key.includes('noite')) return { icon: 'dark_mode', cls: 'violet' };
    if (key.includes('treino')) return { icon: 'fitness_center', cls: 'cyan' };
    return { icon: 'local_cafe', cls: 'cyan' };
  }

  function renderMealsListContainer(container, meals, options = {}) {
    if (options.variant === 'meals-pa') {
      if (!meals || meals.length === 0) {
        container.innerHTML = `
          <div class="meals-pa-empty-list">
            <span class="meals-pa-empty-ico">
              <span class="material-symbols-outlined" aria-hidden="true">restaurant</span>
            </span>
            <p><strong>Nenhuma refeição registrada ${options.emptyDate ? `em ${formatDateBR(options.emptyDate)}` : 'neste dia'}.</strong></p>
            <p>Monte uma refeição ao lado ou use Colar Texto / Ditar por Voz.</p>
          </div>
        `;
        return;
      }

      container.innerHTML = meals.map((meal) => {
        const cat = getCategoryInfo(meal.category);
        const ico = getMealCategoryAthleticIcon(meal.category);
        const icoCls = String(meal.category || '').toLowerCase().includes('almoco') ? 'cyan' : ico.cls;
        const t = meal.totals || Calc.sumNutrients(meal.items || []);
        const itemsHtml = (meal.items || []).map((it) => `
          <div class="meals-pa-entry-item">
            <div class="meals-pa-entry-item-top">
              <span class="meals-pa-entry-item-name">${escapeHtml(it.name)} <span class="meals-pa-entry-item-qty">— ${formatNumber(it.quantity, 1)} ${escapeHtml(it.unit)}</span></span>
              <span class="meals-pa-entry-item-kcal">${formatNumber(it.nutrients.calories, 1)} kcal</span>
            </div>
            <span class="meals-pa-entry-item-macros">P: ${formatNumber(it.nutrients.protein, 1)}g · C: ${formatNumber(it.nutrients.carbs, 1)}g · G: ${formatNumber(it.nutrients.fat, 1)}g${it.nutrients.fiber > 0 ? ` · F: ${formatNumber(it.nutrients.fiber, 1)}g` : ''}</span>
          </div>
        `).join('');

        return `
          <article class="meals-pa-entry">
            <div class="meals-pa-entry-head">
              <div class="meals-pa-entry-top">
                <div class="meals-pa-entry-ident">
                  <span class="meals-pa-entry-ico ${icoCls}">
                    <span class="material-symbols-outlined" aria-hidden="true">${ico.icon}</span>
                  </span>
                  <div class="meals-pa-entry-title-wrap">
                    <h3>${escapeHtml(cat.label)}</h3>
                    <span class="meals-pa-entry-time">${escapeHtml(meal.time || '--:--')}</span>
                  </div>
                </div>
                <div class="meals-pa-entry-actions">
                  <span class="meals-kcal-pill">${formatNumber(t.calories, 1)} kcal</span>
                  <button type="button" class="meals-pa-icon-btn" data-edit-meal="${meal.id}" title="Editar ${escapeHtml(cat.label)}" aria-label="Editar ${escapeHtml(cat.label)}">
                    <span class="material-symbols-outlined" aria-hidden="true">edit</span>
                  </button>
                  <button type="button" class="meals-pa-icon-btn danger" data-delete-meal="${meal.id}" title="Excluir ${escapeHtml(cat.label)}" aria-label="Excluir ${escapeHtml(cat.label)}">
                    <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                  </button>
                </div>
              </div>
              <span class="meals-pa-entry-macros">P: ${formatNumber(t.protein, 1)}g · C: ${formatNumber(t.carbs, 1)}g · G: ${formatNumber(t.fat, 1)}g${t.fiber > 0 ? ` · F: ${formatNumber(t.fiber, 1)}g` : ''}</span>
            </div>
            <div class="meals-pa-entry-items">${itemsHtml}</div>
            ${meal.notes ? `<p class="meals-pa-entry-note">Obs.: ${escapeHtml(meal.notes)}</p>` : ''}
          </article>
        `;
      }).join('');
      return;
    }

    if (!meals || meals.length === 0) {
      if (options.variant === 'athletic') {
        container.innerHTML = `
          <div class="soc-req-empty">
            <span class="soc-req-empty-ico">
              <span class="material-symbols-outlined" aria-hidden="true">restaurant</span>
            </span>
            <p><strong>Nenhuma refeição registrada ${options.emptyDate ? `em ${formatDateBR(options.emptyDate)}` : 'neste dia'}.</strong></p>
            <p>Clique em "Adicionar refeição" para lançar seus alimentos e calcular macros automaticamente.</p>
          </div>
        `;
        return;
      }
      container.innerHTML = `
        <div class="empty-state">
          <span class="empty-state-icon">🍽️</span>
          <p><strong>Nenhuma refeição registrada ${options.emptyDate ? `em ${formatDateBR(options.emptyDate)}` : 'neste dia'}.</strong></p>
          <p class="small muted mt-4">Clique em "Registrar Refeição" para lançar seus alimentos e calcular macros automaticamente.</p>
        </div>
      `;
      return;
    }

    if (options.variant === 'athletic') {
      container.innerHTML = meals.map((meal) => {
        const cat = getCategoryInfo(meal.category);
        const ico = getMealCategoryAthleticIcon(meal.category);
        const icoCls = String(meal.category || '').toLowerCase().includes('almoco') ? 'cyan' : ico.cls;
        const t = meal.totals || Calc.sumNutrients(meal.items || []);
        const itemsHtml = (meal.items || []).map((it) => `
          <div class="hist-meal-item">
            <span class="hist-meal-item-name">${escapeHtml(it.name)} <span class="hist-meal-item-qty">— ${formatNumber(it.quantity, 1)} ${escapeHtml(it.unit)}</span></span>
            <span class="hist-meal-item-macros">${formatNumber(it.nutrients.calories, 1)} kcal · P: ${formatNumber(it.nutrients.protein, 1)}g · C: ${formatNumber(it.nutrients.carbs, 1)}g · G: ${formatNumber(it.nutrients.fat, 1)}g</span>
          </div>
        `).join('');

        return `
          <article class="hist-meal-card">
            <div class="hist-meal-head">
              <div class="hist-meal-title">
                <span class="material-symbols-outlined hist-meal-ico ${ico.cls}" aria-hidden="true">${ico.icon}</span>
                <h3>${escapeHtml(cat.label)}</h3>
                <span class="hist-meal-time">${escapeHtml(meal.time || '--:--')}</span>
              </div>
              <div class="hist-meal-right">
                <span class="hist-meal-kcal-pill">${formatNumber(t.calories, 1)} kcal</span>
                <span class="hist-meal-summary">P: ${formatNumber(t.protein, 1)}g · C: ${formatNumber(t.carbs, 1)}g · G: ${formatNumber(t.fat, 1)}g${t.fiber > 0 ? ` · F: ${formatNumber(t.fiber, 1)}g` : ''}</span>
                <button type="button" class="hist-meal-act" data-edit-meal="${meal.id}" title="Editar refeição" aria-label="Editar refeição">
                  <span class="material-symbols-outlined" aria-hidden="true">edit</span>
                </button>
                <button type="button" class="hist-meal-act danger" data-delete-meal="${meal.id}" title="Excluir refeição" aria-label="Excluir refeição">
                  <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                </button>
              </div>
            </div>
            <div class="hist-meal-items">${itemsHtml}</div>
            ${meal.notes ? `<p class="hist-meal-note">Obs.: ${escapeHtml(meal.notes)}</p>` : ''}
          </article>
        `;
      }).join('');
      return;
    }

    container.innerHTML = meals.map((meal) => {
      const cat = getCategoryInfo(meal.category);
      const t = meal.totals || Calc.sumNutrients(meal.items || []);
      const itemsHtml = (meal.items || []).map((it) => `
        <li>
          <div>
            <strong>${escapeHtml(it.name)}</strong>
            <span class="muted"> — ${formatNumber(it.quantity, 1)} ${escapeHtml(it.unit)}</span>
          </div>
          <span class="meal-item-meta">
            ${formatNumber(it.nutrients.calories, 1)} kcal ·
            P: ${formatNumber(it.nutrients.protein, 1)}g ·
            C: ${formatNumber(it.nutrients.carbs, 1)}g ·
            G: ${formatNumber(it.nutrients.fat, 1)}g
          </span>
        </li>
      `).join('');

      return `
        <article class="meal-card">
          <div class="meal-card-head">
            <div class="meal-card-title">
              <span>${cat.icon}</span>
              <span>${escapeHtml(cat.label)}</span>
              <span class="meal-time-pill">${escapeHtml(meal.time || '--:--')}</span>
            </div>
            <div class="meal-card-totals">
              <span class="badge badge-accent">${formatNumber(t.calories, 1)} kcal</span>
              <span class="muted">P: <strong>${formatNumber(t.protein, 1)}g</strong></span>
              <span class="muted">C: <strong>${formatNumber(t.carbs, 1)}g</strong></span>
              <span class="muted">G: <strong>${formatNumber(t.fat, 1)}g</strong></span>
              ${t.fiber > 0 ? `<span class="muted">F: <strong>${formatNumber(t.fiber, 1)}g</strong></span>` : ''}
              <button class="icon-btn sm" data-edit-meal="${meal.id}" title="Editar refeição">✏️</button>
              <button class="icon-btn sm danger" data-delete-meal="${meal.id}" title="Excluir refeição">🗑️</button>
            </div>
          </div>
          <ul class="meal-items-ul">${itemsHtml}</ul>
          ${meal.notes ? `<p class="meal-note">Obs.: ${escapeHtml(meal.notes)}</p>` : ''}
        </article>
      `;
    }).join('');
  }

  // =========================================================================
  // 2. REGISTRAR REFEIÇÃO (TEXTO AUTOMÁTICO + MANUAL)
  // =========================================================================

  function switchMealMode(mode) {
    const nextMode = mode === 'manual' ? 'manual' : 'text';
    if (UI.activeView === 'meals' && UI.activeMealMode !== nextMode) {
      pushNavHistorySnapshot();
    }
    UI.activeMealMode = nextMode;
    document.querySelectorAll('[data-meal-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mealMode === UI.activeMealMode);
    });
    document.querySelectorAll('.meal-mode-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `meal-mode-${UI.activeMealMode}`);
    });
  }

  function recalcParsedPreview() {
    if (!UI.parsedPreview) return;
    const p = UI.parsedPreview;
    p.meals.forEach((meal) => {
      meal.items.forEach((it) => {
        if (it.matchedFood) {
          it.nutrients = Calc.calculateItemNutrients(it.matchedFood, it.quantity);
          it.unitWarning = Boolean(it.parsedUnit && it.parsedUnit !== it.matchedFood.unit);
        } else {
          it.nutrients = { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sodium: null };
          it.unitWarning = false;
        }
      });
      meal.totals = Calc.sumNutrients(meal.items);
    });
    const allItems = p.meals.flatMap((m) => m.items);
    p.unmatchedCount = allItems.filter((it) => !it.matchedFood).length;
    p.unitWarningCount = allItems.filter((it) => it.matchedFood && it.unitWarning).length;
    p.grandTotals = Calc.sumNutrients(p.meals.map((m) => m.totals));
  }

  function renderParsedPreview() {
    const wrap = $('textParsePreviewWrap');
    const p = UI.parsedPreview;
    if (!p || (p.meals.length === 0 && p.waterEntries.length === 0)) {
      wrap.classList.add('hidden');
      return;
    }

    recalcParsedPreview();
    wrap.classList.remove('hidden');

    const mealCount = p.meals.length;
    $('parsePreviewTitle').textContent = `${mealCount} ${mealCount === 1 ? 'refeição identificada' : 'refeições identificadas'}`;
    $('parseGrandTotalBadge').textContent = `${formatNumber(p.grandTotals.calories, 1)} kcal · ${formatNumber(p.grandTotals.protein, 1)} g prot`;

    // Alertas de itens não encontrados ou unidade divergente
    const alerts = [];
    if (p.unmatchedCount > 0) {
      alerts.push(`
        <div class="alert-banner warn mb-12">
          <span>⚠️</span>
          <div><strong>${p.unmatchedCount} ${p.unmatchedCount === 1 ? 'alimento não encontrado' : 'alimentos não encontrados'} no banco:</strong> selecione um alimento equivalente no menu ou clique em <strong>"+ Cadastrar"</strong> para incluí-lo antes de confirmar.</div>
        </div>
      `);
    }
    if (p.unitWarningCount > 0) {
      alerts.push(`
        <div class="alert-banner warn mb-12">
          <span>📏</span>
          <div><strong>Atenção à unidade de medida:</strong> ${p.unitWarningCount} ${p.unitWarningCount === 1 ? 'item possui' : 'itens possuem'} unidade diferente da cadastrada no banco. Confira a quantidade antes de salvar.</div>
        </div>
      `);
    }
    $('parsePreviewAlerts').innerHTML = alerts.join('');

    const sortedFoods = [...Store.getAllFoods()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    const buildFoodOptions = (selectedId) => {
      const placeholder = `<option value="">-- Selecione o alimento no banco --</option>`;
      return placeholder + sortedFoods.map((f) =>
        `<option value="${f.id}" ${f.id === selectedId ? 'selected' : ''}>${escapeHtml(f.name)} (${formatNumber(f.refQty, 1)} ${escapeHtml(f.unit)} = ${formatNumber(f.calories, 1)} kcal)</option>`
      ).join('');
    };

    const buildCategoryOptions = (selectedCat) => MEAL_CATEGORIES.map((c) =>
      `<option value="${c.id}" ${c.id === selectedCat ? 'selected' : ''}>${c.icon} ${c.label}</option>`
    ).join('');

    let html = p.meals.map((meal, mIdx) => {
      const itemsHtml = meal.items.map((it, iIdx) => {
        const isMatched = Boolean(it.matchedFood);
        const unitLabel = isMatched ? it.matchedFood.unit : (it.parsedUnit || 'g');
        return `
          <div class="parse-item-row ${isMatched ? '' : 'unmatched'}">
            <div class="parse-item-top">
              <div>
                <span class="small muted">Texto: "${escapeHtml(it.rawText)}"</span>
                ${it.conversionNote ? `<span class="badge badge-taco">📏 ${escapeHtml(it.conversionNote)}</span>` : ''}
                ${!isMatched ? `<span class="badge badge-warn">Não encontrado</span>` : ''}
                ${isMatched && it.unitWarning ? `<span class="badge badge-warn">Texto: ${escapeHtml(it.parsedUnit)} → Banco: ${escapeHtml(it.matchedFood.unit)}</span>` : ''}
              </div>
              <div class="small">
                ${isMatched
                  ? `<strong>${formatNumber(it.nutrients.calories, 1)} kcal</strong> · P: ${formatNumber(it.nutrients.protein, 1)}g · C: ${formatNumber(it.nutrients.carbs, 1)}g · G: ${formatNumber(it.nutrients.fat, 1)}g`
                  : `<span class="muted">Aguardando vínculo</span>`
                }
              </div>
            </div>
            <div class="parse-item-controls">
              <select class="input parse-food-select" data-parse-food-m="${mIdx}" data-parse-food-i="${iIdx}" aria-label="Alimento correspondente">
                ${buildFoodOptions(it.foodId)}
              </select>
              <input type="number" class="input input-xs" step="any" min="0.1" value="${it.quantity}" data-parse-qty-m="${mIdx}" data-parse-qty-i="${iIdx}" aria-label="Quantidade" />
              <span class="small muted">${escapeHtml(unitLabel)}</span>
              ${!isMatched ? `<button type="button" class="btn btn-secondary btn-sm" data-parse-create-m="${mIdx}" data-parse-create-i="${iIdx}">+ Cadastrar</button>` : ''}
              <button type="button" class="icon-btn sm danger" data-parse-remove-m="${mIdx}" data-parse-remove-i="${iIdx}" title="Remover linha">✕</button>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="parse-meal-card">
          <div class="parse-meal-head">
            <div class="meal-card-title">
              <select class="input input-xs" style="width:auto;" data-parse-cat-m="${mIdx}" aria-label="Categoria da refeição">
                ${buildCategoryOptions(meal.category)}
              </select>
              <span class="meal-time-pill">${escapeHtml(meal.time)}</span>
              <span class="badge badge-neutral">${formatDateBR(meal.date)}</span>
            </div>
            <div class="small">
              <span class="badge badge-accent">${formatNumber(meal.totals.calories, 1)} kcal</span>
              <span class="muted">P: <strong>${formatNumber(meal.totals.protein, 1)}g</strong></span>
            </div>
          </div>
          ${itemsHtml}
        </div>
      `;
    }).join('');

    if (p.waterEntries.length > 0) {
      const waterSummary = p.waterEntries.map((w) => `${formatNumber(w.ml / 1000, 2)} L (${formatDateBR(w.date)})`).join(' • ');
      html += `
        <div class="parse-water-banner">
          <div>💧 <strong>Água detectada:</strong> ${escapeHtml(waterSummary)}</div>
          <label class="small" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="parseIncludeWaterCheck" checked /> Registrar água também
          </label>
        </div>
      `;
    }

    $('parsePreviewList').innerHTML = html;
  }

  function commitParsedMeals(parsedObj, includeWater = true) {
    if (!parsedObj) return false;
    const validMeals = parsedObj.meals.filter((m) => m.items.length > 0);
    const hasUnmatched = validMeals.some((m) => m.items.some((it) => !it.matchedFood));

    if (hasUnmatched) {
      showToast('Vincule ou cadastre os alimentos em amarelo antes de salvar.', 'warn');
      return false;
    }

    let savedCount = 0;
    let lastDate = UI.activeDate;

    for (const m of validMeals) {
      const mealItems = m.items.map((it) => {
        const f = it.matchedFood;
        return {
          id: generateId('item'),
          foodId: f.id,
          name: f.name,
          unit: f.unit,
          refQty: f.refQty,
          refNutrients: {
            calories: f.calories,
            protein: f.protein,
            carbs: f.carbs,
            fat: f.fat,
            fiber: f.fiber,
            sodium: f.sodium
          },
          sourceType: f.sourceType,
          quantity: it.quantity,
          nutrients: Calc.calculateItemNutrients(f, it.quantity)
        };
      });
      Store.addMeal({
        date: m.date,
        category: m.category,
        time: m.time,
        notes: 'Registrado via texto automático',
        items: mealItems
      });
      savedCount++;
      lastDate = m.date;
    }

    let waterCount = 0;
    if (includeWater && Array.isArray(parsedObj.waterEntries)) {
      for (const w of parsedObj.waterEntries) {
        Store.addHydration(w.date, w.ml);
        waterCount++;
        lastDate = w.date;
      }
      if (waterCount > 0) {
        resetWaterReminderClock();
      }
    }

    UI.parsedPreview = null;
    $('textParsePreviewWrap').classList.add('hidden');
    $('mealPasteInput').value = '';

    UI.activeDate = lastDate;
    $('globalDateInput').value = lastDate;
    $('mealDate').value = lastDate;

    const totalKcal = formatInt(parsedObj.grandTotals.calories);
    const totalProt = formatNumber(parsedObj.grandTotals.protein, 1);
    const waterMsg = waterCount > 0 ? ` + água` : '';
    showToast(`${savedCount} ${savedCount === 1 ? 'refeição registrada' : 'refeições registradas'}${waterMsg} em ${formatDateBR(lastDate)} (${totalKcal} kcal · ${totalProt} g prot)!`);
    renderActiveView();
    return true;
  }

  function handleAnalyzeText(autoSaveIfClean = false) {
    const rawText = $('mealPasteInput').value.trim();
    if (!rawText) {
      showToast('Cole o texto com suas refeições antes de continuar.', 'warn');
      $('mealPasteInput').focus();
      return;
    }

    const parsed = Parser.parseMealText(rawText, {
      defaultDate: $('mealDate').value || UI.activeDate,
      foods: Store.getAllFoods()
    });

    if (parsed.meals.length === 0 && parsed.waterEntries.length === 0) {
      showToast('Não foi possível identificar refeições nesse texto. Verifique o formato.', 'warn');
      return;
    }

    if (autoSaveIfClean && parsed.unmatchedCount === 0 && parsed.unitWarningCount === 0) {
      commitParsedMeals(parsed, true);
      return;
    }

    UI.parsedPreview = parsed;
    renderParsedPreview();
    if (autoSaveIfClean && (parsed.unmatchedCount > 0 || parsed.unitWarningCount > 0)) {
      showToast('Alguns itens precisam de conferência abaixo antes de salvar.', 'warn');
    }
    $('textParsePreviewWrap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  const MEAL_CAT_MOBILE_STYLE = {
    cafe_manha: { icon: 'wb_sunny', cls: 'is-amber' },
    lanche_manha: { icon: 'nutrition', cls: 'is-coral' },
    almoco: { icon: 'restaurant', cls: 'is-slate' },
    lanche_tarde: { icon: 'local_cafe', cls: 'is-cyan' },
    jantar: { icon: 'dark_mode', cls: 'is-amber' },
    ceia: { icon: 'local_drink', cls: 'is-ink' },
    outros: { icon: 'push_pin', cls: 'is-coral' }
  };

  function syncMealCategoryChips() {
    const sel = $('mealCategory');
    const wrap = $('mealCategoryChips');
    if (!sel) return;
    const val = sel.value || 'cafe_manha';
    if (wrap) {
      const isExtra = ['lanche_manha', 'ceia', 'outros'].includes(val);
      wrap.querySelectorAll('[data-meal-cat]').forEach((btn) => {
        const active = btn.dataset.mealCat === val;
        btn.classList.toggle('active', active);
        if (isExtra && btn.classList.contains('meals-cat-extra')) {
          btn.classList.remove('hidden');
        }
      });
    }
    const meta = MEAL_CAT_MOBILE_STYLE[val] || MEAL_CAT_MOBILE_STYLE.outros;
    const catInfo = getCategoryInfo(val);
    if ($('mealCategoryMobileIcon')) {
      $('mealCategoryMobileIcon').textContent = meta.icon;
      $('mealCategoryMobileIcon').className = `material-symbols-outlined meals-cat-ico ${meta.cls}`;
    }
    if ($('mealCategoryMobileLabel')) {
      $('mealCategoryMobileLabel').textContent = catInfo.label;
    }
    const menu = $('mealCategoryMobileMenu');
    if (menu) {
      menu.querySelectorAll('[data-mob-meal-cat]').forEach((item) => {
        const active = item.dataset.mobMealCat === val;
        item.classList.toggle('active', active);
        item.setAttribute('aria-selected', String(active));
      });
    }
  }

  function renderMealsMacroBar(date, dayTotals) {
    const p = Store.state.profile || {};
    const shortDate = date ? formatDateBR(date).slice(0, 5) : '';
    const kcalGoal = Math.max(1, Number(p.caloriesGoal) || 2200);
    const kcalCur = Number(dayTotals.calories) || 0;
    const kcalPct = Math.round((kcalCur / kcalGoal) * 100);
    const remain = Math.round(kcalGoal - kcalCur);

    if ($('mealsBarDateLabel')) {
      $('mealsBarDateLabel').textContent = shortDate ? `SALDO DO DIA · ${shortDate}` : 'SALDO DO DIA';
    }
    if ($('mealsBarKcalValue')) $('mealsBarKcalValue').textContent = formatInt(kcalCur);
    if ($('mealsBarKcalMeta')) $('mealsBarKcalMeta').textContent = `/ ${formatInt(kcalGoal)} kcal (${kcalPct}%)`;
    if ($('mealsBarKcalFill')) $('mealsBarKcalFill').style.width = `${Math.min(100, Math.max(0, kcalPct))}%`;
    ['mealsBarKcalRemain', 'mealsBarKcalRemainMobile'].forEach((id) => {
      const remEl = $(id);
      if (!remEl) return;
      if (remain >= 0) {
        remEl.textContent = `Restam ${formatInt(remain)} kcal`;
        remEl.classList.remove('is-over');
      } else {
        remEl.textContent = `+${formatInt(Math.abs(remain))} kcal acima`;
        remEl.classList.add('is-over');
      }
    });

    const updateTile = (prefix, cur, goal) => {
      const g = Math.max(1, Number(goal) || 1);
      const pct = Math.round(((Number(cur) || 0) / g) * 100);
      const barW = Math.min(100, Math.max(0, pct));
      if ($(`mealsBar${prefix}Pct`)) $(`mealsBar${prefix}Pct`).textContent = `${pct}%`;
      if ($(`mealsBar${prefix}Val`)) $(`mealsBar${prefix}Val`).textContent = `${formatNumber(cur || 0, 1)} / ${formatInt(g)} g`;
      if ($(`mealsBar${prefix}Fill`)) $(`mealsBar${prefix}Fill`).style.width = `${barW}%`;
    };

    updateTile('Prot', dayTotals.protein, p.proteinGoal);
    updateTile('Carbs', dayTotals.carbs, p.carbsGoal);
    updateTile('Fat', dayTotals.fat, p.fatGoal);
    updateTile('Fiber', dayTotals.fiber, p.fiberGoal || 30);
  }

  function renderMealsView() {
    const date = $('mealDate').value || UI.activeDate;
    $('mealDate').value = date;
    const meals = Store.getMealsByDate(date);
    const dayTotals = Store.getDayTotals(date);

    $('mealsDateHeading').textContent = `Refeições · ${formatDateBR(date)}`;
    $('mealsDayTotalBadge').textContent = `${formatInt(dayTotals.calories)} kcal · ${formatNumber(dayTotals.protein, 1)} g prot`;

    renderMealsMacroBar(date, dayTotals);
    syncMealCategoryChips();
    renderDraftMealItems();
    renderMealsListContainer($('mealsViewList'), meals, { emptyDate: date, variant: 'meals-pa' });
  }

  function renderFoodSuggestions(query, extraOnlineHtml = '') {
    const box = $('mealFoodSuggestions');
    const rawInput = String(query || '').trim();
    const extracted = Parser.extractQueryQuantity(rawInput);
    UI.lastParsedQueryQty = extracted.hasExplicitQty ? extracted : null;

    const searchTerm = extracted.hasExplicitQty ? extracted.queryName : rawInput;
    const all = Store.getAllFoods();
    const filtered = Parser.searchFoodCatalog(searchTerm, all, {
      filter: UI.mealSearchFilter,
      limit: 22
    });

    const isBarcodeQuery = /^\d{8,14}$/.test(rawInput.replace(/\s+/g, ''));
    let html = '';

    if (extracted.hasExplicitQty) {
      const unitTxt = extracted.parsedUnit || 'porção';
      html += `<div class="suggestion-section-label">⚡ Quantidade detectada: ${formatNumber(extracted.quantity, 1)} ${escapeHtml(unitTxt)} de "${escapeHtml(searchTerm)}" — selecione o alimento abaixo</div>`;
    }

    if (filtered.length > 0) {
      html += `<div class="suggestion-section-label">Base local offline (${filtered.length}${filtered.length >= 22 ? '+' : ''} resultados)</div>`;
      html += filtered.map((f) => `
        <button type="button" class="suggestion-item" data-pick-food="${f.id}">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${escapeHtml(f.name)}</strong>
              ${renderPrepBadge(f.preparation)}
            </div>
            <div class="small muted" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;">
              <span class="badge ${getSourceBadgeClass(f.sourceType)}" style="font-size:10.5px;padding:1px 7px;">${escapeHtml(SOURCE_LABELS[f.sourceType] || f.sourceType)}</span>
              ${f.brand ? `<span>Marca: ${escapeHtml(f.brand)}</span> • ` : ''}
              <span>${escapeHtml(f.category)}</span> • <span>Ref: ${formatNumber(f.refQty, 1)} ${escapeHtml(f.unit)}</span>
            </div>
          </div>
          <div class="text-right small" style="flex-shrink:0;">
            <strong>${formatNumber(f.calories, 1)} kcal</strong>
            <div class="muted">P:${formatNumber(f.protein, 1)}g C:${formatNumber(f.carbs, 1)}g G:${formatNumber(f.fat, 1)}g</div>
          </div>
        </button>
      `).join('');
    } else if (!extraOnlineHtml) {
      html += `<div class="suggestion-item"><span class="muted">Nenhum alimento encontrado na base local para "<strong>${escapeHtml(searchTerm)}</strong>". Use a busca online ou cadastre manualmente abaixo.</span></div>`;
    }

    if (extraOnlineHtml) {
      html += extraOnlineHtml;
    }

    if (searchTerm.length >= 2) {
      const hasUsda = Boolean(Store.getUsdaApiKey ? Store.getUsdaApiKey() : Store.state.settings?.usdaApiKey);
      html += `
        <div class="suggestion-footer-actions">
          ${isBarcodeQuery
            ? `<button type="button" class="btn btn-secondary btn-sm btn-full" data-inline-barcode="${escapeHtml(rawInput.replace(/\D/g, ''))}">🏷️ Consultar código de barras ${escapeHtml(rawInput)} (Open Food Facts)</button>`
            : `<button type="button" class="btn btn-secondary btn-sm btn-full" data-inline-off="${escapeHtml(searchTerm)}">🌐 Buscar "${escapeHtml(searchTerm)}" em industrializados (Open Food Facts)</button>`
          }
          ${!isBarcodeQuery && hasUsda
            ? `<button type="button" class="btn btn-ghost btn-sm btn-full" data-inline-usda="${escapeHtml(searchTerm)}">🇺🇸 Buscar "${escapeHtml(searchTerm)}" na USDA FoodData Central</button>`
            : ''
          }
          <button type="button" class="btn btn-ghost btn-sm btn-full" data-inline-manual="${escapeHtml(searchTerm)}">➕ Cadastrar "${escapeHtml(searchTerm)}" manualmente</button>
        </div>
      `;
    }

    box.innerHTML = html;
    box.classList.remove('hidden');
  }

  async function runInlineOnlineSearch(provider, query) {
    const q = String(query || '').trim();
    if (!q) return;

    renderFoodSuggestions(q, `<div class="suggestion-section-label">⏳ Consultando ${provider === 'usda' ? 'USDA FoodData' : 'Open Food Facts'}...</div>`);

    try {
      let items = [];
      let fromCache = false;
      if (provider === 'barcode') {
        const res = await API.lookupBarcodeOpenFoodFacts(q);
        fromCache = res.fromCache;
        items = res.item ? [res.item] : [];
      } else if (provider === 'usda') {
        const res = await API.searchUSDA(q, Store.getUsdaApiKey ? Store.getUsdaApiKey() : '');
        fromCache = res.fromCache;
        items = res.items || [];
      } else {
        const res = await API.searchOpenFoodFacts(q);
        fromCache = res.fromCache;
        items = res.items || [];
      }

      UI.inlineApiResults = items;
      if (items.length === 0) {
        renderFoodSuggestions(q, `<div class="suggestion-section-label">Nenhum produto encontrado online para "${escapeHtml(q)}"</div>`);
        return;
      }

      const cacheTag = fromCache ? ' • ⚡ Cache local' : '';
      const onlineHtml = `
        <div class="suggestion-section-label">Resultados Online (${items.length})${cacheTag} — clique para importar e selecionar</div>
        ${items.slice(0, 10).map((item, idx) => `
          <button type="button" class="suggestion-item" data-pick-inline-api="${idx}">
            <div style="min-width:0;">
              <strong>${escapeHtml(item.name)}</strong>
              <div class="small muted">
                <span class="badge badge-source" style="font-size:10.5px;padding:1px 7px;">${escapeHtml(SOURCE_LABELS[item.sourceType] || item.sourceType)}</span>
                ${item.brand ? ` Marca: ${escapeHtml(item.brand)} •` : ''}
                ${item.barcode ? ` EAN ${escapeHtml(item.barcode)} •` : ''}
                Ref: ${item.refQty} ${escapeHtml(item.unit)}
              </div>
            </div>
            <div class="text-right small" style="flex-shrink:0;">
              <strong>${item.calories !== null ? formatNumber(item.calories, 1) : 'N/D'} kcal</strong>
              <div class="muted">P:${item.protein !== null ? formatNumber(item.protein, 1) + 'g' : 'N/D'} C:${item.carbs !== null ? formatNumber(item.carbs, 1) + 'g' : 'N/D'} G:${item.fat !== null ? formatNumber(item.fat, 1) + 'g' : 'N/D'}</div>
            </div>
          </button>
        `).join('')}
      `;
      renderFoodSuggestions(q, onlineHtml);
    } catch (err) {
      renderFoodSuggestions(q, `<div class="suggestion-section-label" style="color:var(--rose);">⚠️ Sem conexão ou erro na API: ${escapeHtml(err.message)}</div>`);
    }
  }

  function getSelectedFoodBaseQuantity() {
    if (!UI.selectedFood) return 0;
    const rawQty = Number($('selFoodQty').value) || 0;
    const selMeasureId = $('selFoodMeasure') ? $('selFoodMeasure').value : UI.selectedFood.unit;
    const measureObj = (UI.selectedFoodMeasures || []).find((m) => m.id === selMeasureId);
    const factor = measureObj ? Number(measureObj.factorToBase) : 1;
    return Number((rawQty * factor).toFixed(2));
  }

  function selectFoodForMeal(food, parsedHint = null) {
    UI.selectedFood = food;
    const hint = parsedHint || UI.lastParsedQueryQty;
    UI.lastParsedQueryQty = null;

    $('mealFoodSuggestions').classList.add('hidden');
    $('mealFoodSearch').value = food.name;
    $('selectedFoodPanel').classList.remove('hidden');
    $('selFoodName').textContent = food.name;

    const prepEl = $('selFoodPrep');
    if (prepEl) {
      if (food.preparation) {
        const isRaw = food.preparation === 'cru';
        prepEl.textContent = `${isRaw ? '🥩 ' : '🍽️ '}${PREPARATION_LABELS[food.preparation] || food.preparation}`;
        prepEl.className = `badge ${isRaw ? 'badge-prep-raw' : 'badge-prep-cooked'}`;
      } else {
        prepEl.className = 'badge hidden';
      }
    }

    $('selFoodSource').textContent = SOURCE_LABELS[food.sourceType] || food.sourceType;
    $('selFoodSource').className = `badge ${getSourceBadgeClass(food.sourceType)}`;
    const brandInfo = food.brand ? `Marca: ${food.brand} • ` : '';
    const refParts = [
      `${brandInfo}Ref.: ${formatNumber(food.refQty, 1)} ${food.unit} = ${formatNumber(food.calories, 1)} kcal`,
      `P: ${formatNumber(food.protein, 1)}g`,
      `C: ${formatNumber(food.carbs, 1)}g`,
      `G: ${formatNumber(food.fat, 1)}g`,
      `Sat.: ${formatNullableMetric(food.saturatedFat, 'g')}`,
      `Fibras: ${formatNullableMetric(food.fiber, 'g')}`,
      `Sódio: ${formatNullableMetric(food.sodium, 'mg', 0)}`
    ];
    $('selFoodRefInfo').textContent = refParts.join(' | ');
    $('selFoodUnit').textContent = food.unit;

    // Popula seletor de medidas caseiras compatíveis com este alimento
    const measures = Parser.getHouseholdMeasuresForFood(food);
    UI.selectedFoodMeasures = measures;
    const measureSel = $('selFoodMeasure');
    if (measureSel) {
      measureSel.innerHTML = measures.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`).join('');
      measureSel.value = food.unit;
    }

    // Se o usuário digitou "uma colher de requeijao" ou "150g de frango" na busca, já preenche medida e quantidade!
    if (hint && hint.hasExplicitQty && hint.quantity > 0) {
      if (hint.parsedUnit === food.unit) {
        if (measureSel) measureSel.value = food.unit;
        $('selFoodQty').value = hint.quantity;
      } else if (hint.parsedUnit) {
        const matchedMeasure = measures.find((m) => m.unitType === hint.parsedUnit);
        if (matchedMeasure && measureSel) {
          measureSel.value = matchedMeasure.id;
          $('selFoodQty').value = hint.quantity;
        } else {
          const conv = Parser.convertMeasureToFoodUnit(food, hint.quantity, hint.parsedUnit);
          if (measureSel) measureSel.value = food.unit;
          $('selFoodQty').value = conv.converted ? conv.convertedQty : food.refQty;
        }
      } else {
        $('selFoodQty').value = food.refQty;
      }
    } else {
      $('selFoodQty').value = food.refQty;
    }

    updateSelectedFoodLivePreview();
    $('selFoodQty').focus();
    $('selFoodQty').select();
  }

  function clearSelectedFood() {
    UI.selectedFood = null;
    UI.lastParsedQueryQty = null;
    UI.selectedFoodMeasures = [];
    $('selectedFoodPanel').classList.add('hidden');
    $('mealFoodSearch').value = '';
  }

  function updateSelectedFoodLivePreview() {
    if (!UI.selectedFood) return;
    const rawQty = Number($('selFoodQty').value) || 0;
    const baseQty = getSelectedFoodBaseQuantity();
    const selMeasureId = $('selFoodMeasure') ? $('selFoodMeasure').value : UI.selectedFood.unit;
    const hintEl = $('selFoodMeasureHint');
    if (hintEl) {
      if (selMeasureId !== UI.selectedFood.unit && rawQty > 0) {
        hintEl.textContent = `📏 ${formatNumber(rawQty, 1)} ${selMeasureId} equivale a ${formatNumber(baseQty, 1)} ${UI.selectedFood.unit} (base de cálculo nutricional)`;
        hintEl.classList.remove('hidden');
      } else {
        hintEl.classList.add('hidden');
      }
    }

    const n = Calc.calculateItemNutrients(UI.selectedFood, baseQty);
    $('prevKcal').textContent = `${formatNumber(n.calories, 1)} kcal`;
    $('prevProt').textContent = `${formatNumber(n.protein, 1)} g`;
    $('prevCarbs').textContent = `${formatNumber(n.carbs, 1)} g`;
    $('prevFat').textContent = `${formatNumber(n.fat, 1)} g`;
    $('prevSatFat').textContent = formatNullableMetric(n.saturatedFat, 'g', 1);
    $('prevFiber').textContent = formatNullableMetric(n.fiber, 'g', 1);
    $('prevSodium').textContent = formatNullableMetric(n.sodium, 'mg', 0);
  }

  function addSelectedFoodToDraft() {
    if (!UI.selectedFood) {
      showToast('Selecione um alimento primeiro.', 'warn');
      return;
    }
    const baseQty = getSelectedFoodBaseQuantity();
    if (!baseQty || baseQty <= 0) {
      showToast('Informe uma quantidade maior que zero.', 'warn');
      return;
    }
    const f = UI.selectedFood;
    const nutrients = Calc.calculateItemNutrients(f, baseQty);
    UI.draftItems.push({
      id: generateId('item'),
      foodId: f.id,
      name: f.name,
      unit: f.unit,
      refQty: f.refQty,
      refNutrients: {
        calories: f.calories,
        protein: f.protein,
        carbs: f.carbs,
        fat: f.fat,
        saturatedFat: f.saturatedFat ?? null,
        fiber: f.fiber ?? null,
        sodium: f.sodium ?? null
      },
      sourceType: f.sourceType,
      quantity: baseQty,
      nutrients
    });

    clearSelectedFood();
    renderDraftMealItems();
    $('mealFoodSearch').focus();
  }

  function renderDraftMealItems() {
    const list = $('draftItemsList');
    const totals = Calc.sumNutrients(UI.draftItems);
    $('draftItemsCount').textContent = String(UI.draftItems.length);
    $('draftTotalSummary').textContent = `${formatNumber(totals.calories, 1)} kcal · P: ${formatNumber(totals.protein, 1)}g · C: ${formatNumber(totals.carbs, 1)}g · G: ${formatNumber(totals.fat, 1)}g`;

    if (UI.draftItems.length === 0) {
      list.innerHTML = `
        <div class="meals-staging-empty">
          <span class="meals-staging-empty-ico">
            <span class="material-symbols-outlined" aria-hidden="true">lunch_dining</span>
          </span>
          <p class="meals-staging-empty-txt">Pesquise e adicione um ou mais alimentos acima para montar a refeição com cálculo automático.</p>
          <div class="meals-quick-suggests">
            <span class="meals-quick-suggests-lbl">Sugestões:</span>
            <button type="button" class="meals-quick-chip" data-quick-suggest="ovo cozido" data-quick-qty="1" data-quick-unit="unidade">+ Ovo cozido (1 un)</button>
            <button type="button" class="meals-quick-chip" data-quick-suggest="whey protein" data-quick-qty="30" data-quick-unit="g">+ Whey Protein (30 g)</button>
            <button type="button" class="meals-quick-chip" data-quick-suggest="banana prata" data-quick-qty="1" data-quick-unit="unidade">+ Banana prata (1 un)</button>
          </div>
        </div>
      `;
      return;
    }

    list.innerHTML = UI.draftItems.map((it, idx) => `
      <div class="draft-item-row">
        <div>
          <strong>${escapeHtml(it.name)}</strong>
          <div class="small muted">
            ${formatNumber(it.nutrients.calories, 1)} kcal ·
            P: ${formatNumber(it.nutrients.protein, 1)}g ·
            C: ${formatNumber(it.nutrients.carbs, 1)}g ·
            G: ${formatNumber(it.nutrients.fat, 1)}g
            ${it.nutrients.fiber > 0 ? ` · F: ${formatNumber(it.nutrients.fiber, 1)}g` : ''}
          </div>
        </div>
        <div class="draft-item-controls">
          <input type="number" class="input input-xs" step="any" min="0.1" value="${it.quantity}" data-draft-qty-idx="${idx}" aria-label="Quantidade de ${escapeHtml(it.name)}" />
          <span class="small muted">${escapeHtml(it.unit)}</span>
          <button type="button" class="icon-btn sm danger" data-remove-draft-idx="${idx}" title="Remover item">✕</button>
        </div>
      </div>
    `).join('');
  }

  function resetMealDraft() {
    UI.editingMealId = null;
    UI.draftItems = [];
    clearSelectedFood();
    $('mealFormEyebrow').textContent = 'Nova Refeição';
    $('mealFormTitle').textContent = 'Montar Refeição';
    if ($('saveMealBtnLabel')) $('saveMealBtnLabel').textContent = 'Salvar Refeição';
    else $('saveMealBtn').textContent = 'Salvar Refeição';
    $('cancelEditMealBtn').classList.add('hidden');
    $('mealNotes').value = '';
    $('mealDate').value = UI.activeDate;
    syncMealCategoryChips();
    renderDraftMealItems();
  }

  function startEditMeal(mealId) {
    const meal = Store.state.meals.find((m) => m.id === mealId);
    if (!meal) return;

    UI.editingMealId = meal.id;
    UI.draftItems = meal.items.map((it) => ({
      ...it,
      refNutrients: { ...it.refNutrients },
      nutrients: { ...it.nutrients }
    }));

    $('mealDate').value = meal.date;
    $('mealCategory').value = meal.category;
    $('mealTime').value = meal.time || '12:00';
    $('mealNotes').value = meal.notes || '';
    $('mealFormEyebrow').textContent = 'Editando Refeição';
    $('mealFormTitle').textContent = `Editar ${getCategoryInfo(meal.category).label}`;
    if ($('saveMealBtnLabel')) $('saveMealBtnLabel').textContent = 'Atualizar Refeição';
    else $('saveMealBtn').textContent = 'Atualizar Refeição';
    $('cancelEditMealBtn').classList.remove('hidden');
    syncMealCategoryChips();

    switchMealMode('manual');
    if (UI.activeView !== 'meals') {
      navigateTo('meals');
    } else {
      renderMealsView();
    }
    setTimeout(() => {
      $('meal-mode-manual')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }

  function saveCurrentMeal() {
    const date = $('mealDate').value;
    const category = $('mealCategory').value;
    const time = $('mealTime').value;
    const notes = $('mealNotes').value;

    if (UI.draftItems.length === 0) {
      showToast('Adicione pelo menos um alimento antes de salvar.', 'warn');
      return;
    }

    try {
      if (UI.editingMealId) {
        Store.updateMeal(UI.editingMealId, { date, category, time, notes, items: UI.draftItems });
        showToast('Refeição atualizada com sucesso!');
      } else {
        Store.addMeal({ date, category, time, notes, items: UI.draftItems });
        showToast('Refeição registrada com sucesso!');
      }
      UI.activeDate = date;
      $('globalDateInput').value = date;
      resetMealDraft();
      renderMealsView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function deleteMealWithConfirm(mealId) {
    if (!confirm('Tem certeza que deseja excluir esta refeição?')) return;
    Store.deleteMeal(mealId);
    if (UI.editingMealId === mealId) resetMealDraft();
    showToast('Refeição excluída.');
    renderActiveView();
  }

  // =========================================================================
  // 3. BANCO DE ALIMENTOS, CADASTRO MANUAL E API EXTERNA
  // =========================================================================

  function switchFoodTab(tabName) {
    if (UI.activeView === 'foods' && UI.activeFoodTab !== tabName) {
      pushNavHistorySnapshot();
    }
    UI.activeFoodTab = tabName;
    document.querySelectorAll('[data-food-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.foodTab === tabName);
    });
    document.querySelectorAll('.food-tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `food-tab-${tabName}`);
    });
  }

  function syncFoodsCategoryChips() {
    const sel = $('bankCategoryFilter');
    const wrap = $('foodsCatChips');
    if (!sel || !wrap) return;
    const val = sel.value || '';
    wrap.querySelectorAll('[data-food-cat]').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.foodCat || '') === val);
    });
  }

  function getFoodSourcePaBadgeClass(sourceType) {
    const s = String(sourceType || '').toLowerCase();
    if (s === 'manual') return 'is-violet';
    if (s.includes('api_') || s.includes('usda') || s.includes('openfood')) return 'is-cyan';
    return 'is-volt';
  }

  function renderFoodsView() {
    const all = Store.getAllFoods();
    $('foodsCountBadge').textContent = String(all.length);

    const tacoMeta = Store.getTacoMeta();
    const tacoTotal = tacoMeta.totalFoods || 0;
    const customTotal = Store.state.foods.length;
    if ($('foodsKpiTotal')) $('foodsKpiTotal').textContent = formatInt(all.length);
    if ($('foodsKpiTacoVersion')) $('foodsKpiTacoVersion').textContent = `Base TACO v${tacoMeta.version || '1.12.0'}`;
    if ($('foodsKpiTacoCount')) $('foodsKpiTacoCount').textContent = formatInt(tacoTotal);
    if ($('foodsKpiCustomCount')) $('foodsKpiCustomCount').textContent = formatInt(customTotal);

    const metaLabel = $('tacoDbMetaLabel');
    if (metaLabel) {
      metaLabel.innerHTML = `Base TACO (v${escapeHtml(tacoMeta.version || '1.12.0')}): ${tacoTotal} oficiais offline + ${customTotal} itens do usuário/API.`;
    }

    // Garante que o filtro de categorias inclui também as categorias oficiais da TACO
    const catSelect = $('bankCategoryFilter');
    const prevCat = catSelect.value;
    const uniqueCats = Array.from(new Set([...FOOD_CATEGORIES, ...all.map((f) => f.category).filter(Boolean)])).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    if (catSelect.options.length - 1 !== uniqueCats.length) {
      catSelect.innerHTML = `<option value="">Todas as categorias</option>` + uniqueCats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
      catSelect.value = prevCat;
    }
    syncFoodsCategoryChips();

    const rawQ = $('bankSearchInput').value.trim();
    const prepFilter = $('bankPrepFilter') ? $('bankPrepFilter').value : '';
    const cat = catSelect.value;
    const src = $('bankSourceFilter').value;

    let filtered = rawQ
      ? Parser.searchFoodCatalog(rawQ, all, { filter: prepFilter || 'all', limit: 200 })
      : all.filter((f) => {
          if (prepFilter === 'raw' && f.preparation !== 'cru') return false;
          if (prepFilter === 'prepared' && (!f.preparation || f.preparation === 'cru')) return false;
          return true;
        });

    filtered = filtered.filter((f) => {
      if (cat && f.category !== cat) return false;
      if (src && f.sourceType !== src) return false;
      return true;
    });

    const tbody = $('foodsTableBody');
    const noteEl = $('foodsShowingNote');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" class="foods-empty-row">Nenhum alimento encontrado com os filtros atuais.</td></tr>`;
      if (noteEl) noteEl.textContent = `Exibindo 0 de ${all.length} alimentos`;
      return;
    }

    const MAX_ROWS = 80;
    const visible = filtered.slice(0, MAX_ROWS);
    if (noteEl) {
      noteEl.textContent = filtered.length > MAX_ROWS
        ? `Exibindo ${MAX_ROWS} de ${filtered.length} alimentos (total: ${all.length})`
        : `Exibindo ${filtered.length} de ${all.length} alimentos`;
    }

    tbody.innerHTML = visible.map((f) => {
      const subParts = [
        escapeHtml(f.category || 'Outros'),
        f.brand ? escapeHtml(f.brand) : '',
        f.barcode ? `EAN ${escapeHtml(f.barcode)}` : '',
        f.sodium !== null && f.sodium !== undefined ? `Sódio: ${formatInt(f.sodium)} mg` : ''
      ].filter(Boolean).join(' · ');

      return `
        <tr>
          <td>
            <div class="foods-name-cell">
              <strong>${escapeHtml(f.name)}</strong>
              ${renderPrepBadge(f.preparation)}
            </div>
            <div class="foods-sub-cell">${subParts}</div>
          </td>
          <td class="foods-mono-muted">${formatNumber(f.refQty, 1)} ${escapeHtml(f.unit)}</td>
          <td class="num foods-kcal-cell">${formatNumber(f.calories, 1)}</td>
          <td class="num foods-prot-cell">${formatNumber(f.protein, 1)}</td>
          <td class="num foods-mono-cell">${formatNumber(f.carbs, 1)}</td>
          <td class="num foods-mono-cell">${formatNumber(f.fat, 1)}</td>
          <td class="num ${f.saturatedFat !== null && f.saturatedFat !== undefined ? 'foods-mono-cell' : 'foods-mono-muted'}">${f.saturatedFat !== null && f.saturatedFat !== undefined ? formatNumber(f.saturatedFat, 1) : 'N/D'}</td>
          <td class="num ${f.fiber !== null && f.fiber !== undefined ? 'foods-mono-cell' : 'foods-mono-muted'}">${f.fiber !== null && f.fiber !== undefined ? formatNumber(f.fiber, 1) : 'N/D'}</td>
          <td>
            <span class="foods-src-pill ${getFoodSourcePaBadgeClass(f.sourceType)}" title="${escapeHtml(f.sourceDetail || '')}">
              ${escapeHtml(SOURCE_LABELS[f.sourceType] || f.sourceType)}
            </span>
          </td>
          <td class="num">
            <div class="foods-row-actions">
              <button type="button" class="foods-act-btn is-add" data-use-food="${f.id}" title="Usar em uma refeição" aria-label="Adicionar ${escapeHtml(f.name)}">
                <span class="material-symbols-outlined" aria-hidden="true">add</span>
              </button>
              <button type="button" class="foods-act-btn" data-edit-food="${f.id}" title="Editar alimento" aria-label="Editar ${escapeHtml(f.name)}">
                <span class="material-symbols-outlined" aria-hidden="true">edit</span>
              </button>
              <button type="button" class="foods-act-btn is-danger" data-delete-food="${f.id}" title="Excluir/ocultar alimento" aria-label="Excluir ${escapeHtml(f.name)}">
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function resetFoodForm() {
    UI.editingFoodId = null;
    $('foodForm').reset();
    $('foodId').value = '';
    $('foodRefQty').value = '100';
    $('foodUnit').value = 'g';
    $('foodPreparation').value = '';
    $('foodBrand').value = '';
    $('foodSatFat').value = '';
    $('foodSourceType').value = 'manual';
    $('foodSourceDetail').value = 'Informado manualmente pelo usuário';
    $('foodBarcode').value = '';
    $('foodFormEyebrow').textContent = 'Cadastro Manual';
    $('foodFormTitle').textContent = 'Novo Alimento';
    if ($('saveFoodBtnIcon')) $('saveFoodBtnIcon').textContent = 'save';
    if ($('saveFoodBtnLabel')) $('saveFoodBtnLabel').textContent = 'Salvar Alimento';
    else $('saveFoodBtn').textContent = 'Salvar Alimento';
    $('cancelEditFoodBtn').classList.add('hidden');
    $('foodApiOriginBanner').classList.add('hidden');
  }

  function startEditFood(foodId) {
    const f = Store.getFoodById(foodId);
    if (!f) return;
    UI.editingFoodId = f.id;
    $('foodId').value = f.id;
    $('foodName').value = f.name;
    $('foodCategory').value = FOOD_CATEGORIES.includes(f.category) ? f.category : FOOD_CATEGORIES[FOOD_CATEGORIES.length - 1];
    $('foodPreparation').value = f.preparation || '';
    $('foodBrand').value = f.brand || '';
    $('foodRefQty').value = f.refQty;
    $('foodUnit').value = UNITS.includes(f.unit) ? f.unit : 'g';
    $('foodCalories').value = f.calories !== null && f.calories !== undefined ? f.calories : '';
    $('foodProtein').value = f.protein !== null && f.protein !== undefined ? f.protein : '';
    $('foodCarbs').value = f.carbs !== null && f.carbs !== undefined ? f.carbs : '';
    $('foodFat').value = f.fat !== null && f.fat !== undefined ? f.fat : '';
    $('foodSatFat').value = f.saturatedFat !== null && f.saturatedFat !== undefined ? f.saturatedFat : '';
    $('foodFiber').value = f.fiber !== null && f.fiber !== undefined ? f.fiber : '';
    $('foodSodium').value = f.sodium !== null && f.sodium !== undefined ? f.sodium : '';
    $('foodSourceType').value = f.sourceType || 'manual';
    $('foodSourceDetail').value = f.sourceDetail || '';
    $('foodSourceNote').value = f.sourceDetail || '';
    $('foodBarcode').value = f.barcode || '';

    $('foodFormEyebrow').textContent = `Editando • ${SOURCE_LABELS[f.sourceType] || 'Manual'}`;
    $('foodFormTitle').textContent = f.name;
    if ($('saveFoodBtnIcon')) $('saveFoodBtnIcon').textContent = 'check_circle';
    if ($('saveFoodBtnLabel')) $('saveFoodBtnLabel').textContent = 'Salvar Alterações';
    else $('saveFoodBtn').textContent = 'Salvar Alterações';
    $('cancelEditFoodBtn').classList.remove('hidden');
    $('foodApiOriginBanner').classList.add('hidden');

    switchFoodTab('manual');
  }

  function loadApiFoodIntoForm(item) {
    resetFoodForm();
    $('foodName').value = item.name || '';
    $('foodCategory').value = FOOD_CATEGORIES.includes(item.category) ? item.category : 'Lanches e Outros';
    $('foodPreparation').value = item.preparation || '';
    $('foodBrand').value = item.brand || '';
    $('foodRefQty').value = item.refQty || 100;
    $('foodUnit').value = UNITS.includes(item.unit) ? item.unit : 'g';
    $('foodCalories').value = item.calories !== null ? item.calories : '';
    $('foodProtein').value = item.protein !== null ? item.protein : '';
    $('foodCarbs').value = item.carbs !== null ? item.carbs : '';
    $('foodFat').value = item.fat !== null ? item.fat : '';
    $('foodSatFat').value = item.saturatedFat !== null && item.saturatedFat !== undefined ? item.saturatedFat : '';
    $('foodFiber').value = item.fiber !== null ? item.fiber : '';
    $('foodSodium').value = item.sodium !== null ? item.sodium : '';
    $('foodSourceType').value = item.sourceType;
    $('foodSourceDetail').value = item.sourceDetail || '';
    $('foodSourceNote').value = item.sourceDetail || '';
    $('foodBarcode').value = item.barcode || '';

    $('foodFormEyebrow').textContent = `Importado de ${SOURCE_LABELS[item.sourceType]}`;
    $('foodFormTitle').textContent = 'Conferir e Salvar Alimento da API';
    const banner = $('foodApiOriginBanner');
    banner.innerHTML = `<span class="material-symbols-outlined inline-ms is-cyan" aria-hidden="true">public</span> <strong>Dados carregados de ${escapeHtml(SOURCE_LABELS[item.sourceType])}:</strong> revise os valores abaixo antes de salvar. Campos em branco não foram fornecidos pela API e permanecem como <code>N/D</code>.`;
    banner.classList.remove('hidden');

    switchFoodTab('manual');
  }

  async function handleApiSearch(e) {
    e.preventDefault();
    const provider = $('apiProviderSelect').value;
    const query = $('apiSearchQuery').value.trim();
    if (!query) return;

    const statusBox = $('apiSearchStatus');
    const resultsBox = $('apiResultsList');
    const btn = $('apiSearchBtn');

    statusBox.classList.remove('hidden');
    statusBox.innerHTML = `<span class="material-symbols-outlined inline-ms is-cyan" aria-hidden="true">hourglass_top</span> Pesquisando "${escapeHtml(query)}" em ${provider === 'usda' ? 'USDA FoodData Central' : 'Open Food Facts'}...`;
    resultsBox.innerHTML = '';
    btn.disabled = true;

    try {
      let items = [];
      let fromCache = false;
      if (provider === 'usda') {
        const res = await API.searchUSDA(query, Store.getUsdaApiKey ? Store.getUsdaApiKey() : '');
        items = res.items || [];
        fromCache = res.fromCache;
      } else if (provider === 'openfoodfacts_barcode') {
        const res = await API.lookupBarcodeOpenFoodFacts(query);
        items = res.item ? [res.item] : [];
        fromCache = res.fromCache;
      } else {
        const res = await API.searchOpenFoodFacts(query);
        items = res.items || [];
        fromCache = res.fromCache;
      }
      UI.lastApiResults = items;

      if (items.length === 0) {
        statusBox.innerHTML = `Nenhum resultado com dados nutricionais encontrado para "<strong>${escapeHtml(query)}</strong>". Tente outro termo ou use o cadastro manual.`;
        return;
      }

      const cacheBadge = fromCache ? ' (<span class="material-symbols-outlined inline-ms is-volt" aria-hidden="true">bolt</span> servido do cache local)' : '';
      statusBox.innerHTML = `<span class="material-symbols-outlined inline-ms is-volt" aria-hidden="true">check_circle</span> Encontrados <strong>${items.length}</strong> resultados via <strong>${provider === 'usda' ? 'USDA FoodData Central' : 'Open Food Facts'}</strong>${cacheBadge} (valores por 100 g/ml). Clique em "Carregar para revisar" para ajustar e salvar no seu banco.`;
      resultsBox.innerHTML = items.map((item, idx) => `
        <div class="api-result-card">
          <div class="selected-food-header">
            <strong>${escapeHtml(item.name)}</strong>
            <span class="badge badge-source">${escapeHtml(SOURCE_LABELS[item.sourceType])}</span>
          </div>
          <div class="api-nutri-row">
            <span><strong>${item.calories !== null ? formatNumber(item.calories, 1) : 'N/D'}</strong> kcal</span>
            <span>P: <strong>${item.protein !== null ? `${formatNumber(item.protein, 1)}g` : 'N/D'}</strong></span>
            <span>C: <strong>${item.carbs !== null ? `${formatNumber(item.carbs, 1)}g` : 'N/D'}</strong></span>
            <span>G: <strong>${item.fat !== null ? `${formatNumber(item.fat, 1)}g` : 'N/D'}</strong></span>
            <span>Sat.: <strong>${item.saturatedFat !== null && item.saturatedFat !== undefined ? `${formatNumber(item.saturatedFat, 1)}g` : 'N/D'}</strong></span>
            <span>F: <strong>${item.fiber !== null ? `${formatNumber(item.fiber, 1)}g` : 'N/D'}</strong></span>
          </div>
          <div class="small muted">${escapeHtml(item.sourceDetail)}</div>
          <button type="button" class="btn btn-secondary btn-sm btn-with-icon" data-import-api-idx="${idx}">
            <span class="material-symbols-outlined" aria-hidden="true">download</span>
            <span>Carregar para revisar e salvar</span>
          </button>
        </div>
      `).join('');
    } catch (err) {
      statusBox.innerHTML = `<span class="material-symbols-outlined inline-ms is-coral" aria-hidden="true">warning</span> <strong>Não foi possível concluir a busca online:</strong> ${escapeHtml(err.message)} Você pode continuar cadastrando normalmente pela aba "Cadastrar / Editar Alimento".`;
    } finally {
      btn.disabled = false;
    }
  }

  // =========================================================================
  // 4. HISTÓRICO ALIMENTAR (CALENDÁRIO)
  // =========================================================================

  function renderHistoryView() {
    const year = UI.calendarYear;
    const month = UI.calendarMonth;
    const p = Store.state.profile;
    const monthDt = new Date(year, month, 1);

    const monthName = monthDt.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    $('calMonthLabel').textContent = monthName.charAt(0).toUpperCase() + monthName.slice(1);

    const firstWeekday = monthDt.getDay(); // 0=Dom
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayIso = getTodayISO();

    let html = '';
    for (let i = 0; i < firstWeekday; i++) {
      html += `<div class="cal-day empty"></div>`;
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const totals = Store.getDayTotals(iso);
      let dotClass = '';
      if (totals.mealCount > 0) {
        const ratio = totals.calories / Math.max(1, p.caloriesGoal);
        if (ratio < 0.85) dotClass = 'low';
        else if (ratio > 1.08) dotClass = 'high';
        else dotClass = 'ok';
      }
      const cls = [
        'cal-day',
        iso === todayIso ? 'today' : '',
        iso === UI.historySelectedDate ? 'selected' : ''
      ].filter(Boolean).join(' ');

      html += `
        <button type="button" class="${cls}" data-cal-date="${iso}" title="${totals.mealCount > 0 ? `${formatInt(totals.calories)} kcal` : 'Sem registros'}">
          <span>${day}</span>
          ${dotClass ? `<span class="cal-dot ${dotClass}"></span>` : ''}
        </button>
      `;
    }

    $('calendarGrid').innerHTML = html;
    renderHistoryDayDetail(UI.historySelectedDate);
  }

  function renderHistoryDayDetail(isoDate) {
    const p = Store.state.profile;
    const totals = Store.getDayTotals(isoDate);
    const meals = Store.getMealsByDate(isoDate);
    const waterL = Store.getHydrationTotalMl(isoDate) / 1000;

    $('histSelectedDateTitle').textContent = formatDateBR(isoDate, true);

    const calPct = Math.round((totals.calories / Math.max(1, p.caloriesGoal)) * 100);
    const protPct = Math.round((totals.protein / Math.max(1, p.proteinGoal)) * 100);

    $('histDaySummary').innerHTML = `
      <div class="hist-kpi-card">
        <span class="hist-kpi-lbl">Calorias</span>
        <div>
          <strong class="hist-kpi-val">${formatInt(totals.calories)} kcal</strong>
          <small class="hist-kpi-sub">${calPct}% de ${formatInt(p.caloriesGoal)}</small>
        </div>
      </div>
      <div class="hist-kpi-card">
        <span class="hist-kpi-lbl">Proteínas</span>
        <div>
          <strong class="hist-kpi-val volt">${formatNumber(totals.protein, 1)} g</strong>
          <small class="hist-kpi-sub">${protPct}% de ${p.proteinGoal} g</small>
        </div>
      </div>
      <div class="hist-kpi-card">
        <span class="hist-kpi-lbl">Carboidratos</span>
        <div>
          <strong class="hist-kpi-val">${formatNumber(totals.carbs, 1)} g</strong>
          <small class="hist-kpi-sub">Meta: ${p.carbsGoal} g</small>
        </div>
      </div>
      <div class="hist-kpi-card">
        <span class="hist-kpi-lbl">Gorduras</span>
        <div>
          <strong class="hist-kpi-val">${formatNumber(totals.fat, 1)} g</strong>
          <small class="hist-kpi-sub">Meta: ${p.fatGoal} g</small>
        </div>
      </div>
      <div class="hist-kpi-card">
        <span class="hist-kpi-lbl">Fibras</span>
        <div>
          <strong class="hist-kpi-val">${formatNumber(totals.fiber, 1)} g</strong>
          <small class="hist-kpi-sub">Meta: ${p.fiberGoal || 30} g</small>
        </div>
      </div>
      <div class="hist-kpi-card">
        <span class="hist-kpi-lbl">Água</span>
        <div>
          <strong class="hist-kpi-val cyan">${waterL.toFixed(2).replace('.', ',')} L</strong>
          <small class="hist-kpi-sub">Meta: ${formatNumber(p.waterGoalLiters, 1)} L</small>
        </div>
      </div>
    `;

    renderMealsListContainer($('histMealsList'), meals, { emptyDate: isoDate, variant: 'athletic' });
  }

  // =========================================================================
  // 5. EVOLUÇÃO DE PESO E HIDRATAÇÃO
  // =========================================================================

  function renderEvolution() {
    const weights = Store.getWeightsSorted();
    const latest = Store.getLatestWeight();
    const p = Store.state.profile;

    if (!$('weightDate').value) {
      $('weightDate').value = UI.activeDate;
    }

    // KPIs de peso
    $('evoCurrentWeight').textContent = `${formatNumber(latest.weight, 1)} kg`;
    $('evoCurrentWeightDate').textContent = latest.date ? `Em ${formatDateBR(latest.date)}` : 'Peso padrão do perfil';

    if (weights.length > 0) {
      const initialW = weights[0].weight;
      const diff = latest.weight - initialW;
      const sign = diff > 0 ? '+' : '';
      $('evoTotalDiff').textContent = `${sign}${formatNumber(diff, 1)} kg`;
      $('evoInitialWeightRef').textContent = `Inicial: ${formatNumber(initialW, 1)} kg (${formatDateBR(weights[0].date)})`;
    } else {
      $('evoTotalDiff').textContent = '0,0 kg';
      $('evoInitialWeightRef').textContent = `Perfil: ${formatNumber(p.weight, 1)} kg`;
    }

    // Média dos últimos 7 dias
    const cutoff7 = shiftISODate(getTodayISO(), -6);
    const last7Weights = weights.filter((w) => w.date >= cutoff7);
    if (last7Weights.length >= 2) {
      const avg7 = last7Weights.reduce((acc, w) => acc + w.weight, 0) / last7Weights.length;
      $('evoAvg7d').textContent = `${formatNumber(avg7, 2)} kg`;
      $('evoAvg7dHint').textContent = `Baseado em ${last7Weights.length} pesagens`;
    } else {
      $('evoAvg7d').textContent = '—';
      $('evoAvg7dHint').textContent = 'Necessário ao menos 2 pesagens em 7 dias';
    }

    const latestBf = [...weights].reverse().find((w) => w.bodyFat !== null && w.bodyFat !== undefined);
    $('evoBodyFat').textContent = latestBf ? `${formatNumber(latestBf.bodyFat, 1)}%` : '—';

    // Lista de pesagens (cards Performance Atlética + pill de contagem)
    const countPill = $('evoWeightCountPill');
    if (countPill) {
      countPill.textContent = `${weights.length} ${weights.length === 1 ? 'pesagem' : 'pesagens'}`;
    }
    const list = $('weightHistoryList');
    if (weights.length === 0) {
      list.innerHTML = `<p class="empty-hint">Nenhuma pesagem registrada ainda.</p>`;
    } else {
      list.innerHTML = [...weights].reverse().map((w) => `
        <div class="evo-weight-row">
          <div class="evo-weight-row-info">
            <div class="evo-weight-row-title">
              <strong>${formatNumber(w.weight, 1)} kg</strong>
              <span class="evo-weight-row-date">· ${formatDateBR(w.date)}</span>
              ${w.bodyFat !== null ? `<span class="badge badge-neutral">${formatNumber(w.bodyFat, 1)}% GC</span>` : ''}
            </div>
            ${w.notes ? `<div class="evo-weight-row-note">${escapeHtml(w.notes)}</div>` : ''}
          </div>
          <div class="evo-weight-row-actions">
            <button type="button" class="evo-icon-sq" data-edit-weight="${w.id}" title="Editar pesagem" aria-label="Editar pesagem">
              <span class="material-symbols-outlined" aria-hidden="true">edit</span>
            </button>
            <button type="button" class="evo-icon-sq danger" data-delete-weight="${w.id}" title="Excluir pesagem" aria-label="Excluir pesagem">
              <span class="material-symbols-outlined" aria-hidden="true">delete</span>
            </button>
          </div>
        </div>
      `).join('');
    }

    renderWeightGoalCard();
    renderWeightChart(weights);
    renderHydrationSection();
  }

  function renderWeightGoalCard() {
    const g = Store.getWeightGoalProgress();
    const input = $('evoTargetWeightInput');
    if (input && document.activeElement !== input) {
      input.value = g.targetWeight ? g.targetWeight : '';
    }
    const emptyEl = $('evoGoalEmptyState');
    const bodyEl = $('evoGoalProgressBody');
    if (!emptyEl || !bodyEl) return;

    if (!g.targetWeight || !g.startWeight || !g.effectiveCurrent) {
      emptyEl.classList.remove('hidden');
      bodyEl.classList.add('hidden');
      return;
    }

    emptyEl.classList.add('hidden');
    bodyEl.classList.remove('hidden');

    $('wgStartVal').textContent = `${formatNumber(g.startWeight, 1)} kg`;
    $('wgCurrentLabel').textContent = g.movingAvg7d !== null
      ? `Média Móvel 7d (${g.movingAvgCount}x)`
      : 'Peso Mais Recente';
    $('wgCurrentVal').textContent = `${formatNumber(g.effectiveCurrent, 2)} kg`;
    $('wgTargetVal').textContent = `${formatNumber(g.targetWeight, 1)} kg`;

    if (g.direction === 'maintain') {
      $('wgRemainingVal').textContent = `${g.remainingKg > 0 ? '+' : ''}${formatNumber(g.remainingKg, 1)} kg`;
      $('wgAchievedText').textContent = Math.abs(g.remainingKg) <= 0.5
        ? '✅ Dentro da faixa de manutenção!'
        : `Diferença atual para manutenção: ${formatNumber(Math.abs(g.remainingKg), 1)} kg`;
    } else if (g.direction === 'loss') {
      $('wgRemainingVal').textContent = g.remainingKg <= 0 ? '🎉 Meta atingida!' : `${formatNumber(g.remainingKg, 1)} kg`;
      const achieved = g.achievedKg || 0;
      $('wgAchievedText').textContent = achieved >= 0
        ? `Eliminados até agora: ${formatNumber(achieved, 1)} kg (base ${g.movingAvg7d !== null ? 'média 7d' : 'peso atual'})`
        : `Variação atual: +${formatNumber(Math.abs(achieved), 1)} kg em relação ao inicial`;
    } else {
      $('wgRemainingVal').textContent = g.remainingKg <= 0 ? '🎉 Meta atingida!' : `${formatNumber(g.remainingKg, 1)} kg`;
      const achieved = g.achievedKg || 0;
      $('wgAchievedText').textContent = achieved >= 0
        ? `Ganho até agora: +${formatNumber(achieved, 1)} kg (base ${g.movingAvg7d !== null ? 'média 7d' : 'peso atual'})`
        : `Variação atual: ${formatNumber(achieved, 1)} kg em relação ao inicial`;
    }

    $('wgPctText').textContent = `${g.pct}%`;
    $('wgProgressFill').style.width = `${g.pct}%`;
  }

  function groupWeightsByPeriod(weights, mode) {
    if (mode === 'daily') {
      return {
        labels: weights.map((w) => formatDateBR(w.date)),
        values: weights.map((w) => w.weight)
      };
    }

    const groups = new Map();
    for (const w of weights) {
      const dt = parseISODate(w.date);
      let key = '';
      if (mode === 'weekly') {
        // Segunda-feira da semana
        const d = new Date(dt);
        const diff = (d.getDay() + 6) % 7;
        d.setDate(d.getDate() - diff);
        key = `Sem ${formatDateBR(toISODate(d)).slice(0, 5)}`;
      } else {
        key = dt.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' });
      }
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(w.weight);
    }

    const labels = [];
    const values = [];
    groups.forEach((arr, label) => {
      labels.push(label);
      const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
      values.push(Number(avg.toFixed(2)));
    });
    return { labels, values };
  }

  function renderWeightChart(weights) {
    destroyChart('weight');
    const canvas = $('weightChartCanvas');
    if (!global.Chart) return;

    const colors = getThemeChartColors();
    const series = groupWeightsByPeriod(weights, UI.weightChartMode);
    const labels = series.labels.length > 0 ? series.labels : ['Sem registros'];
    const values = series.values.length > 0 ? series.values : [Store.state.profile.weight];

    const targetW = Store.state.profile.targetWeight ? Number(Store.state.profile.targetWeight) : null;
    const allY = targetW ? [...values, targetW] : [...values];

    // Atualiza intervalo de datas e legenda customizada
    const rangeEl = $('evoWeightRangeLabel');
    if (rangeEl) {
      rangeEl.textContent = weights.length >= 2
        ? `${formatDateBR(weights[0].date)} — ${formatDateBR(weights[weights.length - 1].date)}`
        : (weights.length === 1 ? formatDateBR(weights[0].date) : 'Sem registros');
    }
    const metaLegendEl = $('evoWeightLegendMeta');
    if (metaLegendEl) {
      if (targetW) {
        metaLegendEl.classList.remove('hidden');
        metaLegendEl.innerHTML = `<span class="evo-legend-dash cyan"></span>Meta (${formatNumber(targetW, 1)} kg)`;
      } else {
        metaLegendEl.classList.add('hidden');
      }
    }

    const ctx2d = canvas.getContext('2d');
    const areaGrad = ctx2d.createLinearGradient(0, 0, 0, 260);
    areaGrad.addColorStop(0, 'rgba(163, 230, 53, 0.24)');
    areaGrad.addColorStop(1, 'rgba(163, 230, 53, 0.02)');

    const datasets = [{
      label: UI.weightChartMode === 'daily' ? 'Peso (kg)' : 'Peso médio (kg)',
      data: values,
      borderColor: '#A3E635',
      backgroundColor: areaGrad,
      borderWidth: 2.5,
      tension: 0.25,
      fill: true,
      pointRadius: 4,
      pointHoverRadius: 6,
      pointBackgroundColor: '#0B0E14',
      pointBorderColor: '#A3E635',
      pointBorderWidth: 2.5
    }];

    if (targetW) {
      datasets.push({
        label: `Meta (${formatNumber(targetW, 1)} kg)`,
        data: labels.map(() => targetW),
        borderColor: '#22D3EE',
        borderDash: [6, 4],
        borderWidth: 2,
        pointRadius: 0,
        fill: false
      });
    }

    UI.charts.weight = new global.Chart(canvas, {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false }
        },
        scales: {
          x: {
            ticks: { color: colors.text, font: { family: 'JetBrains Mono, monospace', size: 11 } },
            grid: { display: false }
          },
          y: {
            ticks: { color: colors.text, font: { family: 'JetBrains Mono, monospace', size: 11 } },
            grid: { color: colors.grid },
            suggestedMin: Math.floor(Math.min(...allY) - 2),
            suggestedMax: Math.ceil(Math.max(...allY) + 2)
          }
        }
      }
    });
  }

  function renderHydrationSection() {
    const date = UI.activeDate;
    const goalL = Number(Store.state.profile.waterGoalLiters) || 3.2;
    const entries = Store.getHydrationEntries(date);
    const totalMl = Store.getHydrationTotalMl(date);
    const totalL = totalMl / 1000;
    const pct = Math.round((totalL / goalL) * 100);

    $('hydroDateLabel').textContent = date === getTodayISO() ? `Hoje (${formatDateBR(date)})` : formatDateBR(date);
    $('hydroQuickGoalInput').value = goalL;
    $('hydroTotalDisplay').textContent = `${totalL.toFixed(2).replace('.', ',')} L`;
    $('hydroGoalDisplay').textContent = `${formatNumber(goalL, 1)} L`;
    $('hydroPctDisplay').textContent = `${pct}%`;
    $('hydroProgressBar').style.width = `${Math.min(100, pct)}%`;

    const list = $('hydroEntriesList');
    if (entries.length === 0) {
      list.innerHTML = `<p class="empty-hint">Nenhum registro de água nesta data.</p>`;
    } else {
      list.innerHTML = [...entries].reverse().map((e) => `
        <div class="evo-hydro-pill">
          <span class="evo-hydro-pill-text">
            <span class="material-symbols-outlined text-cyan" aria-hidden="true">water_drop</span>
            <strong>${formatInt(e.ml)} ml</strong> às ${escapeHtml(e.time || '--:--')}
          </span>
          <button type="button" class="evo-hydro-pill-del" data-delete-water="${e.id}" title="Remover registro" aria-label="Remover ${formatInt(e.ml)} ml">
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </div>
      `).join('');
    }

    const waterLegendMeta = $('evoWaterLegendMeta');
    if (waterLegendMeta) {
      waterLegendMeta.innerHTML = `<span class="evo-legend-dash volt"></span>Meta (${formatNumber(goalL, 1)} L)`;
    }

    // Gráfico de água dos últimos 7 dias (terminando na data ativa)
    destroyChart('hydration');
    const canvas = $('hydrationChartCanvas');
    if (!global.Chart) return;
    const colors = getThemeChartColors();

    const labels = [];
    const values = [];
    for (let i = 6; i >= 0; i--) {
      const d = shiftISODate(date, -i);
      labels.push(formatDateBR(d).slice(0, 5));
      values.push(Number((Store.getHydrationTotalMl(d) / 1000).toFixed(2)));
    }

    UI.charts.hydration = new global.Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Água (L)',
            data: values,
            backgroundColor: values.map((v, idx) => {
              if (v >= goalL) return '#A3E635';
              return idx === values.length - 1 ? 'rgba(34, 211, 238, 0.55)' : 'rgba(34, 211, 238, 0.85)';
            }),
            borderRadius: 6,
            maxBarThickness: 44
          },
          {
            type: 'line',
            label: `Meta (${formatNumber(goalL, 1)} L)`,
            data: labels.map(() => goalL),
            borderColor: '#A3E635',
            borderDash: [6, 4],
            borderWidth: 2,
            pointRadius: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: {
            ticks: { color: colors.text, font: { family: 'JetBrains Mono, monospace', size: 11 } },
            grid: { display: false }
          },
          y: {
            beginAtZero: true,
            ticks: { color: colors.text, font: { family: 'JetBrains Mono, monospace', size: 11 } },
            grid: { color: colors.grid }
          }
        }
      }
    });
  }

  // =========================================================================
  // 5B. AVALIAÇÃO FÍSICA (IMPORTAÇÃO PDF/DOCX, PERIMETRIA, DOBRAS E TABELAS)
  // =========================================================================

  function initAssessmentEditorFields() {
    const circGrid = $('evalCircEditorGrid');
    const sfGrid = $('evalSkinfoldsEditorGrid');
    const diamGrid = $('evalDiametersEditorGrid');
    if (circGrid && circGrid.children.length === 0) {
      circGrid.innerHTML = Assessment.CIRCUMFERENCE_FIELDS.map((f) => `
        <div class="form-group">
          <label for="ev_circ_${f.key}">${escapeHtml(f.label)} (cm)</label>
          <input type="number" id="ev_circ_${f.key}" class="input" step="any" min="5" max="250" data-ev-circ="${f.key}" />
        </div>
      `).join('');
    }
    if (sfGrid && sfGrid.children.length === 0) {
      sfGrid.innerHTML = Assessment.SKINFOLD_FIELDS.map((f) => `
        <div class="form-group">
          <label for="ev_sf_${f.key}">${escapeHtml(f.label)} (mm)</label>
          <input type="number" id="ev_sf_${f.key}" class="input" step="any" min="0" max="120" data-ev-sf="${f.key}" />
        </div>
      `).join('');
    }
    if (diamGrid && diamGrid.children.length === 0) {
      diamGrid.innerHTML = Assessment.DIAMETER_FIELDS.map((f) => `
        <div class="form-group">
          <label for="ev_diam_${f.key}">${escapeHtml(f.label)} (cm)</label>
          <input type="number" id="ev_diam_${f.key}" class="input" step="any" min="1" max="30" data-ev-diam="${f.key}" />
        </div>
      `).join('');
    }
  }

  function renderHtmlTablesBlock(tables) {
    if (!Array.isArray(tables) || tables.length === 0) return '';
    return tables.map((tbl, idx) => {
      const headers = Array.isArray(tbl.headers) ? tbl.headers : [];
      const rows = Array.isArray(tbl.rows) ? tbl.rows : [];
      if (headers.length === 0 && rows.length === 0) return '';
      const thead = headers.length > 0
        ? `<thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>`
        : '';
      const tbody = rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('');
      return `
        <div class="extracted-table-block">
          <h4>${escapeHtml(tbl.title || `Tabela ${idx + 1}`)}</h4>
          <div class="table-responsive">
            <table class="data-table">${thead}<tbody>${tbody}</tbody></table>
          </div>
        </div>
      `;
    }).join('');
  }

  function openAssessmentEditor(data, modeTitle = 'Conferir e Salvar Avaliação Física') {
    initAssessmentEditorFields();
    const d = data || {};
    UI.draftAssessmentTables = Array.isArray(d.extractedTables) ? d.extractedTables : [];

    $('evalEditorEyebrow').textContent = d.fileName ? `Arquivo: ${d.fileName}` : (d.id ? 'Editando Avaliação' : 'Lançamento Manual');
    $('evalEditorTitle').textContent = modeTitle;
    $('evalEditId').value = d.id || '';
    $('evalFileName').value = d.fileName || '';
    $('evalSourceType').value = d.sourceType || 'manual';

    $('evDate').value = d.date || getTodayISO();
    $('evEvaluator').value = d.evaluator || '';
    $('evProtocol').value = d.protocol || '';
    $('evIdealWeight').value = d.idealWeightKg ?? '';
    $('evWeight').value = d.weight ?? '';
    $('evHeight').value = d.height ?? '';
    $('evBmi').value = d.bmi ?? '';
    $('evBmiClass').value = d.bmiClassification || '';
    $('evBodyFat').value = d.bodyFatPct ?? '';
    $('evBodyFatClass').value = d.bodyFatClassification || '';
    $('evFatMass').value = d.fatMassKg ?? '';
    $('evLeanMass').value = d.leanMassKg ?? '';
    $('evMuscleMass').value = d.muscleMassKg ?? '';
    $('evBoneMass').value = d.boneMassKg ?? '';
    $('evResidualMass').value = d.residualMassKg ?? '';
    $('evVisceral').value = d.visceralFat ?? '';
    $('evCmbCm').value = d.cmbCm ?? '';
    $('evCmbClass').value = d.cmbClassification || '';
    $('evBodyDensity').value = d.bodyDensity ?? '';
    $('evRcq').value = d.rcq ?? '';
    $('evNotes').value = d.notes || '';

    const circ = d.circumferences || {};
    Assessment.CIRCUMFERENCE_FIELDS.forEach((f) => {
      const el = $(`ev_circ_${f.key}`);
      if (el) el.value = circ[f.key] ?? '';
    });

    const sf = d.skinfolds || {};
    Assessment.SKINFOLD_FIELDS.forEach((f) => {
      const el = $(`ev_sf_${f.key}`);
      if (el) el.value = sf[f.key] ?? '';
    });

    const diam = d.diameters || {};
    Assessment.DIAMETER_FIELDS.forEach((f) => {
      const el = $(`ev_diam_${f.key}`);
      if (el) el.value = diam[f.key] ?? '';
    });

    const previewBox = $('evalExtractedTablesPreview');
    if (UI.draftAssessmentTables.length > 0) {
      previewBox.innerHTML = `
        <h4 class="eval-group-title">5. Tabelas Adicionais Extraídas do Documento (${UI.draftAssessmentTables.length})</h4>
        <p class="small muted mb-8">Estas tabelas completas serão salvas junto com a avaliação para consulta integral.</p>
        <div class="stack-col">${renderHtmlTablesBlock(UI.draftAssessmentTables)}</div>
      `;
    } else {
      previewBox.innerHTML = '';
    }

    $('evalEditorWrap').classList.remove('hidden');
    $('evalEditorWrap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function closeAssessmentEditor() {
    $('evalEditorWrap').classList.add('hidden');
    $('evalImportStatus').classList.add('hidden');
    UI.draftAssessmentTables = [];
  }

  async function handleAssessmentFileSelected(file) {
    if (!file) return;
    const statusBox = $('evalImportStatus');
    statusBox.classList.remove('hidden');
    statusBox.innerHTML = `⏳ Lendo e extraindo tabelas de <strong>${escapeHtml(file.name)}</strong>...`;

    try {
      const parsed = await Assessment.importAssessmentFile(file);
      const circCount = Object.keys(parsed.circumferences || {}).length;
      const sfCount = Object.keys(parsed.skinfolds || {}).length;
      const tblCount = (parsed.extractedTables || []).length;

      statusBox.innerHTML = `✅ <strong>${escapeHtml(file.name)}</strong> importado! Reconhecidos: ${parsed.weight ? `Peso (${formatNumber(parsed.weight, 1)} kg)` : 'dados gerais'}, <strong>${circCount}</strong> circunferências, <strong>${sfCount}</strong> dobras cutâneas e <strong>${tblCount}</strong> ${tblCount === 1 ? 'tabela' : 'tabelas'}. Confira abaixo e clique em "Salvar Avaliação Física".`;
      openAssessmentEditor(parsed, 'Conferir Dados Extraídos do Arquivo');
    } catch (err) {
      statusBox.innerHTML = `⚠️ <strong>Erro ao ler o arquivo:</strong> ${escapeHtml(err.message)}`;
      showToast(err.message, 'error');
    }
  }

  function buildDeltaBadge(curVal, prevVal, unit = '', invertGood = false) {
    if (curVal === null || curVal === undefined || prevVal === null || prevVal === undefined) return '';
    const diff = Number((Number(curVal) - Number(prevVal)).toFixed(2));
    if (diff === 0) return `<span class="delta-pill delta-flat">0${unit}</span>`;
    const sign = diff > 0 ? '+' : '';
    const cls = diff < 0 ? (invertGood ? 'delta-down' : 'delta-up') : (invertGood ? 'delta-up' : 'delta-down');
    return `<span class="delta-pill ${cls}">${sign}${formatNumber(diff, 1)}${unit}</span>`;
  }

  function renderAssessmentView() {
    initAssessmentEditorFields();
    const list = Store.getAssessmentsSorted();

    if (list.length === 0) {
      $('evalEmptyStateCard').classList.remove('hidden');
      $('evalDashboardWrap').classList.add('hidden');
      destroyChart('evalSkinfolds');
      return;
    }

    $('evalEmptyStateCard').classList.add('hidden');
    $('evalDashboardWrap').classList.remove('hidden');

    if (!UI.activeAssessmentId || !list.some((a) => a.id === UI.activeAssessmentId)) {
      UI.activeAssessmentId = list[0].id;
    }

    const sel = $('evalSelectDropdown');
    sel.innerHTML = list.map((a) => {
      const label = `${formatDateBR(a.date)}${a.weight ? ` — ${formatNumber(a.weight, 1)} kg` : ''}${a.bodyFatPct !== null ? ` (${formatNumber(a.bodyFatPct, 1)}% GC)` : ''}${a.fileName ? ` • ${a.fileName}` : ''}`;
      return `<option value="${a.id}" ${a.id === UI.activeAssessmentId ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');

    const activeIdx = list.findIndex((a) => a.id === UI.activeAssessmentId);
    const active = list[activeIdx];
    const prev = activeIdx < list.length - 1 ? list[activeIdx + 1] : null;

    const metaParts = [];
    if (active.protocol) metaParts.push(active.protocol);
    if (active.evaluator) metaParts.push(active.evaluator);
    if (active.fileName) metaParts.push(active.fileName);
    $('evalActiveMetaBadge').textContent = metaParts.length ? metaParts.join(' · ') : `Fonte: ${active.sourceType.toUpperCase()}`;

    const notesEl = $('evalActiveNotes');
    if (active.notes) {
      notesEl.textContent = `Obs.: ${active.notes}`;
      notesEl.classList.remove('hidden');
    } else {
      notesEl.classList.add('hidden');
    }

    // KPIs principais (Performance Atlética)
    const kpiCards = [
      {
        icon: 'scale',
        iconCls: 'cyan',
        valCls: '',
        label: 'Peso Corporal',
        val: active.weight !== null ? `${formatNumber(active.weight, 1)} kg` : '—',
        delta: buildDeltaBadge(active.weight, prev?.weight, ' kg', true),
        sub: active.idealWeightKg ? `Peso ideal ref.: ${formatNumber(active.idealWeightKg, 1)} kg` : `Data: ${formatDateBR(active.date)}`
      },
      {
        icon: 'straighten',
        iconCls: 'volt',
        valCls: '',
        label: 'Altura & IMC',
        val: active.bmi !== null ? `${formatNumber(active.bmi, 1)} kg/m²` : '—',
        delta: buildDeltaBadge(active.bmi, prev?.bmi, '', true),
        sub: `${active.height ? `${formatInt(active.height)} cm · ` : ''}${active.bmiClassification || 'Classificação não informada'}`
      },
      {
        icon: 'local_fire_department',
        iconCls: 'coral',
        valCls: 'coral',
        label: 'Gordura Corporal',
        val: active.bodyFatPct !== null ? `${formatNumber(active.bodyFatPct, 1)}%` : (active.fatMassKg !== null ? `${formatNumber(active.fatMassKg, 2)} kg` : '—'),
        delta: buildDeltaBadge(active.bodyFatPct, prev?.bodyFatPct, '%', true),
        sub: `${active.fatMassKg !== null ? `Gorda: ${formatNumber(active.fatMassKg, 1)} kg` : 'Massa gorda não informada'}${active.bodyFatClassification ? ` · ${active.bodyFatClassification}` : ''}`
      },
      {
        icon: 'fitness_center',
        iconCls: 'volt',
        valCls: 'volt',
        label: 'Massa Magra',
        val: active.leanMassKg !== null ? `${formatNumber(active.leanMassKg, 1)} kg` : '—',
        delta: buildDeltaBadge(active.leanMassKg, prev?.leanMassKg, ' kg', false),
        sub: active.muscleMassKg !== null ? `Muscular: ${formatNumber(active.muscleMassKg, 1)} kg${active.cmbCm ? ` · CMB: ${formatNumber(active.cmbCm, 1)} cm` : ''}` : (active.visceralFat !== null ? `Gordura visceral: nível ${formatNumber(active.visceralFat, 1)}` : 'Massa livre de gordura')
      }
    ];

    $('evalPrimaryKpis').innerHTML = kpiCards.map((k) => `
      <div class="card eval-kpi-card">
        <span class="eval-kpi-lbl">
          <span class="material-symbols-outlined eval-kpi-ico ${k.iconCls}" aria-hidden="true">${k.icon}</span>
          <span>${k.label}</span>
        </span>
        <div>
          <strong class="eval-kpi-val ${k.valCls}">${k.val}</strong>${k.delta}
          <span class="eval-kpi-sub">${escapeHtml(k.sub)}</span>
        </div>
      </div>
    `).join('');

    // Barra de proporção Massa Magra x Massa de Gordura
    const compCard = $('evalCompBarCard');
    if (active.leanMassKg !== null && active.fatMassKg !== null && (active.leanMassKg + active.fatMassKg) > 0) {
      compCard.classList.remove('hidden');
      const sumMass = active.leanMassKg + active.fatMassKg;
      const leanPct = Number(((active.leanMassKg / sumMass) * 100).toFixed(1));
      const fatPct = Number((100 - leanPct).toFixed(1));
      $('evalCompLeanFill').style.width = `${leanPct}%`;
      $('evalCompFatFill').style.width = `${fatPct}%`;
      $('evalCompLegend').innerHTML = `
        <span class="eval-comp-leg-item"><span class="eval-comp-dot volt"></span><span>Massa Magra: ${formatNumber(active.leanMassKg, 1)} kg (${formatNumber(leanPct, 1)}%)</span></span>
        <span class="eval-comp-leg-item"><span class="eval-comp-dot coral"></span><span>Massa de Gordura: ${formatNumber(active.fatMassKg, 1)} kg (${formatNumber(fatPct, 1)}%)</span></span>
      `;
      const extraMasses = [];
      if (active.muscleMassKg !== null) extraMasses.push(`Muscular: ${formatNumber(active.muscleMassKg, 1)} kg`);
      if (active.boneMassKg !== null) extraMasses.push(`Óssea: ${formatNumber(active.boneMassKg, 1)} kg`);
      if (active.residualMassKg !== null) extraMasses.push(`Residual: ${formatNumber(active.residualMassKg, 1)} kg`);
      if (active.bodyDensity !== null && active.bodyDensity !== undefined) extraMasses.push(`Densidade: ${formatNumber(active.bodyDensity, 3)} g/mL`);
      if (active.cmbCm !== null && active.cmbCm !== undefined) extraMasses.push(`CMB: ${formatNumber(active.cmbCm, 1)} cm${active.cmbClassification ? ` (${active.cmbClassification})` : ''}`);
      if (active.visceralFat !== null) extraMasses.push(`Visceral: ${formatNumber(active.visceralFat, 1)}`);
      $('evalExtraMassesLine').textContent = extraMasses.join(' · ');
    } else {
      compCard.classList.add('hidden');
    }

    // Circunferências Musculares
    $('evalRcqBadge').textContent = active.rcq !== null ? `RCQ: ${formatNumber(active.rcq, 2)}` : 'RCQ: —';
    const circ = active.circumferences || {};
    const prevCirc = prev?.circumferences || {};
    const circRows = Assessment.CIRCUMFERENCE_FIELDS
      .filter((f) => circ[f.key] !== null && circ[f.key] !== undefined && circ[f.key] !== '')
      .map((f) => `
        <tr>
          <td class="eval-tbl-name">${escapeHtml(f.label)} <span class="eval-tbl-group">(${escapeHtml(f.group)})</span></td>
          <td class="eval-tbl-val">${formatNumber(circ[f.key], 1)} cm${buildDeltaBadge(circ[f.key], prevCirc[f.key], ' cm', f.key === 'cintura' || f.key === 'abdomen')}</td>
        </tr>
      `).join('');

    const diam = active.diameters || {};
    const prevDiam = prev?.diameters || {};
    const diamRows = Assessment.DIAMETER_FIELDS
      .filter((f) => diam[f.key] !== null && diam[f.key] !== undefined && diam[f.key] !== '')
      .map((f) => `
        <tr>
          <td class="eval-tbl-name">${escapeHtml(f.label)} <span class="eval-tbl-group">(Diâmetro Ósseo)</span></td>
          <td class="eval-tbl-val">${formatNumber(diam[f.key], 1)} cm${buildDeltaBadge(diam[f.key], prevDiam[f.key], ' cm', false)}</td>
        </tr>
      `).join('');

    const combinedCircRows = circRows + diamRows;
    $('evalCircDisplayTable').innerHTML = combinedCircRows
      ? `<div class="table-responsive"><table class="eval-clean-table"><thead><tr><th>Região</th><th class="text-right">Medida</th></tr></thead><tbody>${combinedCircRows}</tbody></table></div>`
      : `<p class="empty-hint">Nenhuma circunferência registrada nesta avaliação. Clique em "Editar" para informar.</p>`;

    // Dobras Cutâneas + Gráfico
    $('evalSkinfoldSumBadge').textContent = active.skinfoldsSum !== null ? `Soma: ${formatNumber(active.skinfoldsSum, 1)} mm` : 'Soma: —';
    const sf = active.skinfolds || {};
    const prevSf = prev?.skinfolds || {};
    const activeSfItems = Assessment.SKINFOLD_FIELDS
      .filter((f) => sf[f.key] !== null && sf[f.key] !== undefined && sf[f.key] !== '');

    const sfRows = activeSfItems.map((f) => {
      const numVal = Number(sf[f.key]);
      const hiCls = numVal >= 25 ? ' violet' : '';
      return `
        <tr>
          <td class="eval-tbl-name">${escapeHtml(f.label)}</td>
          <td class="eval-tbl-val${hiCls}">${formatNumber(sf[f.key], 1)} mm${buildDeltaBadge(sf[f.key], prevSf[f.key], ' mm', true)}</td>
        </tr>
      `;
    }).join('');

    $('evalSkinfoldDisplayTable').innerHTML = sfRows
      ? `<div class="table-responsive"><table class="eval-clean-table"><thead><tr><th>Dobra Cutânea</th><th class="text-right">Espessura</th></tr></thead><tbody>${sfRows}</tbody></table></div>`
      : `<p class="empty-hint">Nenhuma dobra cutânea registrada nesta avaliação.</p>`;

    destroyChart('evalSkinfolds');
    const sfChartWrap = $('evalSkinfoldChartWrap');
    if (activeSfItems.length > 0 && global.Chart) {
      sfChartWrap.classList.remove('hidden');
      const isDark = document.documentElement.dataset.theme !== 'light';
      const textColor = isDark ? '#94A3B8' : '#475569';
      const gridColor = isDark ? '#263042' : 'rgba(148,163,184,0.22)';
      UI.charts.evalSkinfolds = new global.Chart($('evalSkinfoldChart'), {
        type: 'bar',
        data: {
          labels: activeSfItems.map((f) => f.label.split(' ')[0]),
          datasets: [{
            label: 'Dobra (mm)',
            data: activeSfItems.map((f) => Number(sf[f.key])),
            backgroundColor: '#A78BFA',
            borderRadius: 4,
            barThickness: 16
          }]
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: {
              beginAtZero: true,
              ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 10 } },
              grid: { color: gridColor }
            },
            y: {
              ticks: { color: textColor, font: { family: "'Inter', sans-serif", size: 11 } },
              grid: { display: false }
            }
          }
        }
      });
    } else {
      sfChartWrap.classList.add('hidden');
    }

    // Comparativo Antes x Depois (quando houver 2+ avaliações)
    renderAssessmentComparison();

    // Todas as tabelas extraídas do documento
    const tablesCard = $('evalAllTablesCard');
    const tables = Array.isArray(active.extractedTables) ? active.extractedTables : [];
    if (tables.length > 0) {
      tablesCard.classList.remove('hidden');
      $('evalTablesCountBadge').textContent = `${tables.length} ${tables.length === 1 ? 'tabela' : 'tabelas'}`;
      $('evalAllTablesContainer').innerHTML = renderHtmlTablesBlock(tables);
    } else {
      tablesCard.classList.add('hidden');
    }
  }

  function renderAssessmentComparison() {
    const list = Store.getAssessmentsSorted(); // mais recente primeiro
    const emptyNote = $('evalCompareEmptyNote');
    const bodyEl = $('evalCompareBody');
    const selWrap = $('evalCompareSelectors');
    const beforeSel = $('evalCompareBeforeSel');
    const afterSel = $('evalCompareAfterSel');
    if (!emptyNote || !bodyEl || !selWrap) return;

    if (list.length < 2) {
      emptyNote.classList.remove('hidden');
      bodyEl.classList.add('hidden');
      selWrap.classList.add('hidden');
      destroyChart('evalCompare');
      return;
    }

    emptyNote.classList.add('hidden');
    bodyEl.classList.remove('hidden');
    selWrap.classList.remove('hidden');

    // Ordena cronologicamente para os seletores
    const chrono = [...list].reverse();
    const prevBefore = beforeSel.value;
    const prevAfter = afterSel.value;

    const optsHtml = chrono.map((a, idx) =>
      `<option value="${a.id}">${formatDateBR(a.date)}${a.weight ? ` (${formatNumber(a.weight, 1)} kg)` : ` (#${idx + 1})`}</option>`
    ).join('');
    beforeSel.innerHTML = optsHtml;
    afterSel.innerHTML = optsHtml;

    const ids = new Set(chrono.map((a) => a.id));
    beforeSel.value = ids.has(prevBefore) ? prevBefore : chrono[chrono.length - 2].id;
    afterSel.value = ids.has(prevAfter) ? prevAfter : chrono[chrono.length - 1].id;
    if (beforeSel.value === afterSel.value && chrono.length >= 2) {
      beforeSel.value = chrono[0].id;
      afterSel.value = chrono[chrono.length - 1].id;
    }

    updateAssessmentComparisonView();
  }

  function updateAssessmentComparisonView() {
    const list = Store.getAssessmentsSorted();
    const before = list.find((a) => a.id === $('evalCompareBeforeSel')?.value);
    const after = list.find((a) => a.id === $('evalCompareAfterSel')?.value);
    if (!before || !after) return;

    const getVal = (obj, path) => {
      const parts = path.split('.');
      let cur = obj;
      for (const p of parts) {
        if (!cur || cur[p] === undefined || cur[p] === null || cur[p] === '') return null;
        cur = cur[p];
      }
      const n = Number(cur);
      return Number.isFinite(n) ? n : null;
    };

    const kpiSpecs = [
      { label: 'Peso Corporal', path: 'weight', unit: 'kg', lowerBetter: true },
      { label: '% de Gordura', path: 'bodyFatPct', unit: '%', lowerBetter: true },
      { label: 'Massa de Gordura', path: 'fatMassKg', unit: 'kg', lowerBetter: true },
      { label: 'Massa Magra', path: 'leanMassKg', unit: 'kg', lowerBetter: false },
      { label: 'Cintura', path: 'circumferences.cintura', unit: 'cm', lowerBetter: true },
      { label: 'Soma das Dobras', path: 'skinfoldsSum', unit: 'mm', lowerBetter: true }
    ];

    $('evalCompareKpis').innerHTML = kpiSpecs.map((spec) => {
      const v1 = getVal(before, spec.path);
      const v2 = getVal(after, spec.path);
      let deltaHtml = '<span class="ec-delta neutral">—</span>';
      if (v1 !== null && v2 !== null) {
        const diff = Number((v2 - v1).toFixed(2));
        const sign = diff > 0 ? '+' : '';
        const isGood = Math.abs(diff) < 0.05 ? null : (spec.lowerBetter ? diff < 0 : diff > 0);
        const cls = isGood === null ? 'neutral' : (isGood ? 'good' : 'warn');
        deltaHtml = `<span class="ec-delta ${cls}">${sign}${formatNumber(diff, 1)} ${spec.unit}</span>`;
      }
      return `
        <div class="ec-kpi-box">
          <span class="ec-lbl">${spec.label}</span>
          <span class="ec-vals">${v1 !== null ? formatNumber(v1, 1) : '—'} → <strong>${v2 !== null ? formatNumber(v2, 1) : '—'}</strong> ${spec.unit}</span>
          ${deltaHtml}
        </div>
      `;
    }).join('');

    // Gráfico comparativo Antes x Depois
    destroyChart('evalCompare');
    if (global.Chart && $('evalCompareChart')) {
      const colors = getThemeChartColors();
      const chartSpecs = [
        { label: '% Gordura', path: 'bodyFatPct' },
        { label: 'M. Gorda (kg)', path: 'fatMassKg' },
        { label: 'M. Magra (kg)', path: 'leanMassKg' },
        { label: 'Cintura (cm)', path: 'circumferences.cintura' },
        { label: 'Σ Dobras (mm)', path: 'skinfoldsSum' }
      ].filter((s) => getVal(before, s.path) !== null || getVal(after, s.path) !== null);

      UI.charts.evalCompare = new global.Chart($('evalCompareChart'), {
        type: 'bar',
        data: {
          labels: chartSpecs.map((s) => s.label),
          datasets: [
            {
              label: `Antes (${formatDateBR(before.date)})`,
              data: chartSpecs.map((s) => getVal(before, s.path) ?? 0),
              backgroundColor: 'rgba(148, 163, 184, 0.55)',
              borderColor: '#94a3b8',
              borderWidth: 1,
              borderRadius: 5
            },
            {
              label: `Depois (${formatDateBR(after.date)})`,
              data: chartSpecs.map((s) => getVal(after, s.path) ?? 0),
              backgroundColor: 'rgba(16, 185, 129, 0.78)',
              borderColor: '#10b981',
              borderWidth: 1,
              borderRadius: 5
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: colors.text } } },
          scales: {
            x: { ticks: { color: colors.text }, grid: { display: false } },
            y: { beginAtZero: true, ticks: { color: colors.text }, grid: { color: colors.grid } }
          }
        }
      });
    }

    // Tabela completa de diferenças (Composição, Circunferências e Dobras)
    const tableMetrics = [
      { label: 'Peso (kg)', path: 'weight', lowerBetter: true },
      { label: 'IMC (kg/m²)', path: 'bmi', lowerBetter: true },
      { label: '% de Gordura', path: 'bodyFatPct', lowerBetter: true },
      { label: 'Massa de Gordura (kg)', path: 'fatMassKg', lowerBetter: true },
      { label: 'Massa Magra (kg)', path: 'leanMassKg', lowerBetter: false },
      { label: 'Massa Muscular (kg)', path: 'muscleMassKg', lowerBetter: false },
      { label: 'Cintura (cm)', path: 'circumferences.cintura', lowerBetter: true },
      { label: 'Abdômen (cm)', path: 'circumferences.abdomen', lowerBetter: true },
      { label: 'Quadril (cm)', path: 'circumferences.quadril', lowerBetter: true },
      { label: 'Tórax / Peito (cm)', path: 'circumferences.torax', lowerBetter: false },
      { label: 'Braço Direito (cm)', path: 'circumferences.bracoDireito', lowerBetter: false },
      { label: 'Braço Esquerdo (cm)', path: 'circumferences.bracoEsquerdo', lowerBetter: false },
      { label: 'Coxa Direita (cm)', path: 'circumferences.coxaDireita', lowerBetter: false },
      { label: 'Panturrilha Dir. (cm)', path: 'circumferences.panturrilhaDireita', lowerBetter: false },
      { label: 'Soma das Dobras (mm)', path: 'skinfoldsSum', lowerBetter: true },
      { label: 'Dobra Abdominal (mm)', path: 'skinfolds.abdominal', lowerBetter: true },
      { label: 'Dobra Suprailíaca (mm)', path: 'skinfolds.suprailiaca', lowerBetter: true },
      { label: 'Dobra Subescapular (mm)', path: 'skinfolds.subescapular', lowerBetter: true },
      { label: 'Dobra Peitoral (mm)', path: 'skinfolds.peitoral', lowerBetter: true },
      { label: 'Dobra Tricipital (mm)', path: 'skinfolds.tricipital', lowerBetter: true },
      { label: 'Dobra Coxa (mm)', path: 'skinfolds.coxa', lowerBetter: true }
    ].filter((m) => getVal(before, m.path) !== null || getVal(after, m.path) !== null);

    $('evalCompareTbody').innerHTML = tableMetrics.map((m) => {
      const v1 = getVal(before, m.path);
      const v2 = getVal(after, m.path);
      let deltaCell = '<span class="muted">—</span>';
      if (v1 !== null && v2 !== null) {
        const diff = Number((v2 - v1).toFixed(2));
        const sign = diff > 0 ? '+' : '';
        const isGood = Math.abs(diff) < 0.05 ? null : (m.lowerBetter ? diff < 0 : diff > 0);
        const cls = isGood === null ? 'delta-flat' : (isGood ? 'delta-down' : 'delta-up');
        deltaCell = `<span class="delta-pill ${cls}" style="margin-left:0;">${sign}${formatNumber(diff, 1)}</span>`;
      }
      return `
        <tr>
          <td>${m.label}</td>
          <td>${v1 !== null ? formatNumber(v1, 1) : '—'}</td>
          <td><strong>${v2 !== null ? formatNumber(v2, 1) : '—'}</strong></td>
          <td>${deltaCell}</td>
        </tr>
      `;
    }).join('');
  }

  // =========================================================================
  // 6. RELATÓRIOS E ANÁLISES
  // =========================================================================

  function getReportDateSeries() {
    const today = getTodayISO();
    const allMealDates = Array.from(new Set(Store.state.meals.map((m) => m.date))).sort();

    if (UI.reportDays === 'all') {
      if (allMealDates.length === 0) return [today];
      const start = allMealDates[0];
      const end = allMealDates[allMealDates.length - 1] > today ? allMealDates[allMealDates.length - 1] : today;
      const dates = [];
      let cur = start;
      let guard = 0;
      while (cur <= end && guard < 180) {
        dates.push(cur);
        cur = shiftISODate(cur, 1);
        guard++;
      }
      return dates;
    }

    const n = Number(UI.reportDays) || 7;
    const dates = [];
    for (let i = n - 1; i >= 0; i--) {
      dates.push(shiftISODate(today, -i));
    }
    return dates;
  }

  function renderReports() {
    const p = Store.state.profile;
    const dates = getReportDateSeries();
    const dailyData = dates.map((d) => ({
      date: d,
      label: formatDateBR(d).slice(0, 5),
      totals: Store.getDayTotals(d),
      waterL: Store.getHydrationTotalMl(d) / 1000
    }));

    // Calcula médias considerando dias com registro alimentar (para não distorcer com dias futuros/vazios)
    const loggedDays = dailyData.filter((d) => d.totals.mealCount > 0);
    const count = loggedDays.length;

    const avg = (fn) => count > 0 ? loggedDays.reduce((s, d) => s + fn(d), 0) / count : 0;
    const avgCal = avg((d) => d.totals.calories);
    const avgProt = avg((d) => d.totals.protein);
    const avgCarbs = avg((d) => d.totals.carbs);
    const avgFat = avg((d) => d.totals.fat);
    const avgFiber = avg((d) => d.totals.fiber);

    const waterLogged = dailyData.filter((d) => d.waterL > 0);
    const avgWater = waterLogged.length > 0
      ? waterLogged.reduce((s, d) => s + d.waterL, 0) / waterLogged.length
      : 0;

    const calHitDays = loggedDays.filter((d) => {
      const r = d.totals.calories / Math.max(1, p.caloriesGoal);
      return r >= 0.85 && r <= 1.08;
    }).length;

    const protHitDays = loggedDays.filter((d) => d.totals.protein >= p.proteinGoal * 0.90).length;

    $('repAvgCal').textContent = `${formatInt(avgCal)} kcal`;
    $('repAvgCalSub').textContent = `Meta: ${formatInt(p.caloriesGoal)} kcal (${count} ${count === 1 ? 'dia registrado' : 'dias registrados'})`;
    $('repAvgProt').textContent = `${formatNumber(avgProt, 1)} g`;
    $('repAvgProtSub').textContent = `Meta: ${p.proteinGoal} g`;
    $('repDaysCalHit').textContent = `${calHitDays} / ${count}`;
    $('repDaysProtHit').textContent = `${protHitDays} / ${count}`;

    $('repAvgCarbs').textContent = `${formatNumber(avgCarbs, 1)} g`;
    $('repAvgFat').textContent = `${formatNumber(avgFat, 1)} g`;
    $('repAvgFiber').textContent = `${formatNumber(avgFiber, 1)} g`;
    $('repAvgWater').textContent = `${formatNumber(avgWater, 2)} L`;

    renderReportCharts(dailyData, p);
  }

  function renderReportCharts(dailyData, profile) {
    destroyChart('repCalories');
    destroyChart('repProtein');
    destroyChart('repWeekly');
    if (!global.Chart) return;

    const isDark = document.documentElement.dataset.theme !== 'light';
    const textColor = isDark ? '#94A3B8' : '#475569';
    const legendColor = isDark ? '#F1F5F9' : '#0F172A';
    const gridColor = isDark ? '#263042' : 'rgba(148,163,184,0.22)';
    const labels = dailyData.map((d) => d.label);

    // 1. Calorias diárias vs Meta e TMB (Performance Atlética)
    UI.charts.repCalories = new global.Chart($('reportCaloriesChart'), {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Calorias (kcal)',
            data: dailyData.map((d) => Math.round(d.totals.calories)),
            backgroundColor: dailyData.map((d) => {
              if (d.totals.calories === 0) return 'rgba(148, 163, 184, 0.2)';
              const r = d.totals.calories / Math.max(1, profile.caloriesGoal);
              if (r < 0.85) return '#22D3EE';
              if (r > 1.08) return '#FB7185';
              return '#A3E635';
            }),
            borderRadius: 5,
            maxBarThickness: 52
          },
          {
            type: 'line',
            label: 'Meta diária',
            data: labels.map(() => profile.caloriesGoal),
            borderColor: '#A3E635',
            borderDash: [5, 4],
            borderWidth: 1.8,
            pointRadius: 0
          },
          {
            type: 'line',
            label: 'TMB estimada',
            data: labels.map(() => profile.bmr),
            borderColor: '#FB7185',
            borderDash: [3, 4],
            borderWidth: 1.6,
            pointRadius: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: {
              color: legendColor,
              boxWidth: 16,
              boxHeight: 8,
              padding: 16,
              font: { family: "'Inter', sans-serif", size: 11.5 }
            }
          }
        },
        scales: {
          x: { ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 10 } }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 10 } }, grid: { color: gridColor } }
        }
      }
    });

    // 2. Proteínas diárias vs Meta
    UI.charts.repProtein = new global.Chart($('reportProteinChart'), {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Proteínas (g)',
            data: dailyData.map((d) => Number(d.totals.protein.toFixed(1))),
            backgroundColor: '#22D3EE',
            borderRadius: 5,
            maxBarThickness: 44
          },
          {
            type: 'line',
            label: 'Meta de proteína',
            data: labels.map(() => profile.proteinGoal),
            borderColor: '#A3E635',
            borderDash: [5, 4],
            borderWidth: 1.8,
            pointRadius: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: {
              color: legendColor,
              boxWidth: 16,
              boxHeight: 8,
              padding: 16,
              font: { family: "'Inter', sans-serif", size: 11.5 }
            }
          }
        },
        scales: {
          x: { ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 10 } }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 10 } }, grid: { color: gridColor } }
        }
      }
    });

    // 3. Comparação semanal (agrupa todos os dias com registro por semana)
    const allDates = Array.from(new Set(Store.state.meals.map((m) => m.date))).sort();
    const weekMap = new Map();
    for (const d of allDates) {
      const dt = parseISODate(d);
      const monday = new Date(dt);
      monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
      const key = `Sem ${formatDateBR(toISODate(monday)).slice(0, 5)}`;
      if (!weekMap.has(key)) weekMap.set(key, []);
      weekMap.get(key).push(Store.getDayTotals(d));
    }

    const wLabels = [];
    const wCalAvg = [];
    const wProtAvg = [];
    weekMap.forEach((arr, label) => {
      wLabels.push(label);
      wCalAvg.push(Math.round(arr.reduce((s, x) => s + x.calories, 0) / arr.length));
      wProtAvg.push(Number((arr.reduce((s, x) => s + x.protein, 0) / arr.length).toFixed(1)));
    });

    UI.charts.repWeekly = new global.Chart($('reportWeeklyChart'), {
      type: 'bar',
      data: {
        labels: wLabels.length ? wLabels : ['Sem dados'],
        datasets: [
          {
            label: 'Média Calorias (kcal)',
            data: wCalAvg.length ? wCalAvg : [0],
            backgroundColor: '#A3E635',
            borderRadius: 5,
            maxBarThickness: 72,
            yAxisID: 'y'
          },
          {
            label: 'Média Proteínas (g)',
            data: wProtAvg.length ? wProtAvg : [0],
            backgroundColor: '#22D3EE',
            borderRadius: 5,
            maxBarThickness: 72,
            yAxisID: 'y1'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: {
              color: legendColor,
              boxWidth: 16,
              boxHeight: 8,
              padding: 16,
              font: { family: "'Inter', sans-serif", size: 11.5 }
            }
          }
        },
        scales: {
          x: { ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 11 } }, grid: { display: false } },
          y: {
            type: 'linear',
            position: 'left',
            beginAtZero: true,
            ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 10 } },
            grid: { color: gridColor }
          },
          y1: {
            type: 'linear',
            position: 'right',
            beginAtZero: true,
            ticks: { color: '#22D3EE', font: { family: "'JetBrains Mono', monospace", size: 10 } },
            grid: { drawOnChartArea: false }
          }
        }
      }
    });
  }

  // =========================================================================
  // 7. PERFIL CORPORAL E ANAMNESE GUIADA (ONBOARDING)
  // =========================================================================

  function renderProfileEnergyBreakdown(profileDraft) {
    const box = $('profEnergyBreakdown');
    if (!box) return;
    if (!profileDraft.weight || !profileDraft.height || !profileDraft.age) {
      box.textContent = 'Preencha peso, altura e idade para calcular o gasto detalhado.';
      return;
    }
    const est = Calc.suggestGoals(profileDraft);
    const total = Math.max(1, est.tdee || (est.baseDailyKcal + est.dailyStrengthKcal + est.dailyCardioKcal));
    const basePct = Math.round((est.baseDailyKcal / total) * 100);
    const strPct = Math.round((est.dailyStrengthKcal / total) * 100);
    const carPct = Math.max(0, 100 - basePct - strPct);

    if ($('profGetCompTitle')) $('profGetCompTitle').textContent = `Composição do GET (${formatInt(est.tdee)} kcal/dia)`;
    if ($('profGetBarBase')) $('profGetBarBase').style.width = `${basePct}%`;
    if ($('profGetBarStr')) $('profGetBarStr').style.width = `${strPct}%`;
    if ($('profGetBarCar')) $('profGetBarCar').style.width = `${carPct}%`;

    if ($('profStrengthDailyKcal')) $('profStrengthDailyKcal').textContent = `+${formatInt(est.dailyStrengthKcal)} kcal/dia`;
    if ($('profStrengthSessionAvg')) $('profStrengthSessionAvg').textContent = `Média: ${formatInt(est.strengthSessionKcal)} kcal por treino`;
    if ($('profCardioDailyKcal')) $('profCardioDailyKcal').textContent = `+${formatInt(est.dailyCardioKcal)} kcal/dia`;
    if ($('profCardioSessionAvg')) $('profCardioSessionAvg').textContent = `Média: ${formatInt(est.cardioSessionKcal)} kcal por sessão`;

    box.innerHTML = `
      <span>Base: <strong>${formatInt(est.baseDailyKcal)}</strong></span>
      <span class="volt">Musc: +${formatInt(est.dailyStrengthKcal)}</span>
      <span class="cyan">Cardio: +${formatInt(est.dailyCardioKcal)}</span>
    `;
  }

  function renderSettingsView() {
    const p = Store.state.profile;
    $('profName').value = p.name || '';
    $('profSex').value = p.sex || '';
    $('profAge').value = p.age !== null && p.age !== undefined ? p.age : '';
    $('profHeight').value = p.height !== null && p.height !== undefined ? p.height : '';
    $('profWeight').value = p.weight !== null && p.weight !== undefined ? p.weight : '';
    $('profGoal').value = p.goal || '';
    $('profActivity').value = p.activityLevel || '';

    $('profStrength').value = p.strengthFrequency ?? 0;
    $('profStrengthDuration').value = p.strengthDurationMin || '';
    $('profStrengthFasted').value = String(Boolean(p.strengthFasted));

    $('profCardio').value = p.cardioFrequency ?? 0;
    $('profCardioKm').value = p.cardioDistanceKm || '';
    $('profCardioPace').value = p.cardioPace || '';
    $('profCardioFasted').value = String(Boolean(p.cardioFasted));

    $('profCurrentWater').value = p.currentWaterIntakeLiters !== null && p.currentWaterIntakeLiters !== undefined ? p.currentWaterIntakeLiters : '';

    $('profBmr').value = p.bmr || '';
    $('profTdee').value = p.tdee || '';
    $('profCalGoal').value = p.caloriesGoal || '';
    $('profProtGoal').value = p.proteinGoal || '';
    $('profFatGoal').value = p.fatGoal || '';
    $('profCarbsGoal').value = p.carbsGoal || '';
    $('profFiberGoal').value = p.fiberGoal || 28;
    $('profWaterGoal').value = p.waterGoalLiters || 2.5;

    if ($('usdaApiKeyInput')) {
      $('usdaApiKeyInput').value = (Store.getUsdaApiKey ? Store.getUsdaApiKey() : '') || '';
    }
    renderProfileEnergyBreakdown(p);
    renderProfileHeroStrip(p);
    applyTheme(Store.state.settings.theme || 'dark');
  }

  function renderProfileHeroStrip(p) {
    if (!$('profHeroName')) return;
    const goalLabels = {
      cut_preserve: 'Emagrecimento com preservação de massa muscular',
      cut: 'Emagrecimento moderado',
      maintenance: 'Manutenção de peso',
      bulk: 'Ganho de massa muscular'
    };
    const actLabels = {
      sedentary: 'Rotina sedentária',
      light: 'Rotina levemente ativa',
      moderate: 'Rotina moderadamente ativa',
      active: 'Rotina muito ativa',
      very_active: 'Trabalho físico intenso'
    };
    $('profHeroName').textContent = p.name || 'Seu Perfil';
    const specs = [
      p.age ? `${p.age} anos` : null,
      p.height ? `${p.height} cm` : null,
      p.weight ? `${formatNumber(p.weight, 1)} kg` : null
    ].filter(Boolean).join(' · ');
    if ($('profHeroSpecs')) $('profHeroSpecs').textContent = specs || 'Complete seus dados';
    if ($('profHeroSub')) {
      const gTxt = goalLabels[p.goal] || 'Defina seu objetivo';
      const aTxt = actLabels[p.activityLevel] || '';
      $('profHeroSub').textContent = aTxt ? `Objetivo: ${gTxt} · ${aTxt}` : `Objetivo: ${gTxt}`;
    }
    if ($('profHeroTmb')) $('profHeroTmb').innerHTML = p.bmr ? `${formatInt(p.bmr)} <span>kcal</span>` : '—';
    if ($('profHeroGet')) $('profHeroGet').innerHTML = p.tdee ? `${formatInt(p.tdee)} <span>kcal</span>` : '—';
    if ($('profHeroMeta')) $('profHeroMeta').innerHTML = p.caloriesGoal ? `${formatInt(p.caloriesGoal)} <span>kcal</span>` : '—';
    if ($('profHeroDeficit')) {
      if (p.tdee && p.caloriesGoal) {
        const diff = Math.round(p.caloriesGoal - p.tdee);
        $('profHeroDeficit').textContent = diff < 0
          ? `${formatInt(diff)} kcal déficit`
          : (diff > 0 ? `+${formatInt(diff)} kcal superávit` : 'manutenção');
      } else {
        $('profHeroDeficit').textContent = '';
      }
    }
    if ($('profWaterSugText')) {
      $('profWaterSugText').textContent = p.waterGoalLiters ? `Água sugerida: ${formatNumber(p.waterGoalLiters, 1)} L/dia` : 'Água sugerida: —';
    }

    // Subtítulos dos 5 cards de macros/água
    const calG = Math.max(1, Number(p.caloriesGoal) || 2000);
    const wKg = Math.max(1, Number(p.weight) || 70);
    const pKcal = (Number(p.proteinGoal) || 0) * 4;
    const cKcal = (Number(p.carbsGoal) || 0) * 4;
    const fKcal = (Number(p.fatGoal) || 0) * 9;
    const fib = Number(p.fiberGoal) || 30;
    const wat = Number(p.waterGoalLiters) || 2.5;
    if ($('profGoalHeaderHint')) {
      $('profGoalHeaderHint').textContent = `${formatNumber((Number(p.proteinGoal) || 0) / wKg, 1)} g/kg proteína · ${formatInt(fib)} g fibras`;
    }
    if ($('profProtSub')) $('profProtSub').textContent = `${Math.round((pKcal / calG) * 100)}% · ${formatInt(pKcal)} kcal`;
    if ($('profCarbsSub')) $('profCarbsSub').textContent = `${Math.round((cKcal / calG) * 100)}% · ${formatInt(cKcal)} kcal`;
    if ($('profFatSub')) $('profFatSub').textContent = `${Math.round((fKcal / calG) * 100)}% · ${formatInt(fKcal)} kcal`;
    if ($('profFiberSub')) $('profFiberSub').textContent = `${Math.round((fib / calG) * 1000)} g / 1000 kcal`;
    if ($('profWaterSub')) $('profWaterSub').textContent = `${Math.round((wat * 1000) / wKg)} ml/kg`;
  }

  function readProfileFormDraft() {
    return {
      name: $('profName').value.trim(),
      sex: $('profSex').value,
      age: Number($('profAge').value),
      height: Number($('profHeight').value),
      weight: Number($('profWeight').value),
      goal: $('profGoal').value,
      activityLevel: $('profActivity').value,
      strengthFrequency: Math.max(0, Number($('profStrength').value) || 0),
      strengthDurationMin: Math.max(0, Number($('profStrengthDuration').value) || 0),
      strengthFasted: $('profStrengthFasted').value === 'true',
      cardioFrequency: Math.max(0, Number($('profCardio').value) || 0),
      cardioDistanceKm: Math.max(0, Number($('profCardioKm').value) || 0),
      cardioPace: $('profCardioPace').value.trim(),
      cardioFasted: $('profCardioFasted').value === 'true',
      currentWaterIntakeLiters: $('profCurrentWater').value === '' ? null : Number($('profCurrentWater').value)
    };
  }

  function recalculateProfileEstimates() {
    const draft = readProfileFormDraft();
    if (!draft.sex || !draft.age || !draft.height || !draft.weight) {
      showToast('Preencha sexo, idade, altura e peso antes de recalcular.', 'warn');
      return;
    }
    const est = Calc.suggestGoals(draft);
    $('profBmr').value = est.bmr;
    $('profTdee').value = est.tdee;
    $('profCalGoal').value = est.caloriesGoal;
    $('profProtGoal').value = est.proteinGoal;
    $('profFatGoal').value = est.fatGoal;
    $('profCarbsGoal').value = est.carbsGoal;
    $('profFiberGoal').value = est.fiberGoal;
    $('profWaterGoal').value = est.waterGoalLiters;
    renderProfileEnergyBreakdown(draft);
    showToast(`Recalculado: TMB ${formatInt(est.bmr)} kcal | GET ${formatInt(est.tdee)} kcal | Água ${formatNumber(est.waterGoalLiters, 1)} L. Clique em "Salvar Perfil Corporal".`);
  }

  // --- WIZARD DE BOAS-VINDAS E ANAMNESE ---

  function openOnboarding(isReEdit = false) {
    if (!isUserAuthenticated()) {
      enforceAuthGate({ openOnboardingIfNeeded: false });
      return;
    }
    UI.obIsReEdit = Boolean(isReEdit);
    UI.obStep = 1;
    UI.obLastCalc = null;

    const p = Store.state.profile;
    if (isReEdit) {
      $('obName').value = p.name || '';
      $('obSex').value = p.sex || '';
      $('obAge').value = p.age || '';
      $('obHeight').value = p.height || '';
      $('obWeight').value = p.weight || '';
      $('obGoal').value = p.goal || '';
      $('obActivity').value = p.activityLevel || '';
      $('obStrengthFreq').value = p.strengthFrequency !== null && p.strengthFrequency !== undefined ? p.strengthFrequency : '';
      $('obStrengthMin').value = p.strengthDurationMin || '';
      $('obStrengthFasted').value = String(Boolean(p.strengthFasted));
      $('obCardioFreq').value = p.cardioFrequency !== null && p.cardioFrequency !== undefined ? p.cardioFrequency : '';
      $('obCardioKm').value = p.cardioDistanceKm || '';
      $('obCardioPace').value = p.cardioPace || '';
      $('obCardioFasted').value = String(Boolean(p.cardioFasted));
      $('obCurrentWater').value = p.currentWaterIntakeLiters !== null && p.currentWaterIntakeLiters !== undefined ? p.currentWaterIntakeLiters : '';
      $('obCloseBtn').classList.remove('hidden');
    } else {
      // Novo acesso / novo dispositivo: tudo em branco (pré-preenche apenas o nome do perfil Google se disponível)
      const googleName = String(Cloud?.user?.user_metadata?.full_name || Cloud?.user?.user_metadata?.name || '').trim();
      $('obName').value = googleName;
      $('obSex').value = '';
      $('obAge').value = '';
      $('obHeight').value = '';
      $('obWeight').value = '';
      $('obGoal').value = '';
      $('obActivity').value = '';
      $('obStrengthFreq').value = '';
      $('obStrengthMin').value = '';
      $('obStrengthFasted').value = 'false';
      $('obCardioFreq').value = '';
      $('obCardioKm').value = '';
      $('obCardioPace').value = '';
      $('obCardioFasted').value = 'false';
      $('obCurrentWater').value = '';
      $('obCloseBtn').classList.add('hidden');
    }

    $('obStrengthMin').disabled = false;
    $('obStrengthFasted').disabled = false;
    $('obCardioKm').disabled = false;
    $('obCardioPace').disabled = false;
    $('obCardioFasted').disabled = false;

    $('onboardingOverlay').classList.remove('hidden');
    goToOnboardingStep(1);
  }

  function closeOnboarding() {
    $('onboardingOverlay').classList.add('hidden');
  }

  function goToOnboardingStep(step) {
    UI.obStep = step;
    document.querySelectorAll('[data-ob-step]').forEach((panel) => {
      panel.classList.toggle('active', Number(panel.dataset.obStep) === step);
    });
    document.querySelectorAll('[data-ob-indicator]').forEach((ind) => {
      const n = Number(ind.dataset.obIndicator);
      ind.classList.toggle('active', n === step);
      ind.classList.toggle('done', n < step);
    });

    $('obPrevBtn').classList.toggle('hidden', step <= 1);
    $('obNextBtn').classList.toggle('hidden', step >= 4);
    $('obFinishBtn').classList.toggle('hidden', step < 4);

    if (step === 4) {
      buildOnboardingSummary();
    }
    const overlay = $('onboardingOverlay');
    if (overlay) overlay.scrollTop = 0;
  }

  function readOnboardingDraft() {
    const sFreq = Math.max(0, Number($('obStrengthFreq').value) || 0);
    const cFreq = Math.max(0, Number($('obCardioFreq').value) || 0);
    return {
      name: $('obName').value.trim(),
      sex: $('obSex').value,
      age: Number($('obAge').value),
      height: Number($('obHeight').value),
      weight: Number($('obWeight').value),
      goal: $('obGoal').value,
      activityLevel: $('obActivity').value,
      strengthFrequency: sFreq,
      strengthDurationMin: sFreq > 0 ? Math.max(0, Number($('obStrengthMin').value) || 0) : 0,
      strengthFasted: sFreq > 0 && $('obStrengthFasted').value === 'true',
      cardioFrequency: cFreq,
      cardioDistanceKm: cFreq > 0 ? Math.max(0, Number($('obCardioKm').value) || 0) : 0,
      cardioPace: cFreq > 0 ? $('obCardioPace').value.trim() : '',
      cardioFasted: cFreq > 0 && $('obCardioFasted').value === 'true',
      currentWaterIntakeLiters: $('obCurrentWater').value === '' ? null : Number($('obCurrentWater').value)
    };
  }

  function validateOnboardingStep(step) {
    if (step === 1) {
      const name = $('obName').value.trim();
      const sex = $('obSex').value;
      const age = Number($('obAge').value);
      const height = Number($('obHeight').value);
      const weight = Number($('obWeight').value);
      if (!name) { showToast('Informe seu nome para continuar.', 'warn'); $('obName').focus(); return false; }
      if (!sex) { showToast('Selecione o sexo para o cálculo basal.', 'warn'); $('obSex').focus(); return false; }
      if (!age || age < 14 || age > 110) { showToast('Informe uma idade válida (14 a 110 anos).', 'warn'); $('obAge').focus(); return false; }
      if (!height || height < 100 || height > 240) { showToast('Informe sua altura em cm (ex.: 175).', 'warn'); $('obHeight').focus(); return false; }
      if (!weight || weight < 30 || weight > 300) { showToast('Informe seu peso atual em kg (ex.: 80).', 'warn'); $('obWeight').focus(); return false; }
      return true;
    }
    if (step === 2) {
      if (!$('obGoal').value) { showToast('Selecione o seu objetivo principal.', 'warn'); $('obGoal').focus(); return false; }
      if (!$('obActivity').value) { showToast('Selecione como é a sua rotina diária.', 'warn'); $('obActivity').focus(); return false; }
      return true;
    }
    if (step === 3) {
      if ($('obStrengthFreq').value === '') { showToast('Informe quantas vezes por semana faz musculação (digite 0 se não faz).', 'warn'); $('obStrengthFreq').focus(); return false; }
      const sFreq = Number($('obStrengthFreq').value);
      if (sFreq > 0 && (!Number($('obStrengthMin').value) || Number($('obStrengthMin').value) <= 0)) {
        showToast('Informe o tempo médio por treino de musculação em minutos.', 'warn');
        $('obStrengthMin').focus();
        return false;
      }
      if ($('obCardioFreq').value === '') { showToast('Informe quantas vezes por semana faz cardio (digite 0 se não faz).', 'warn'); $('obCardioFreq').focus(); return false; }
      const cFreq = Number($('obCardioFreq').value);
      if (cFreq > 0 && (!Number($('obCardioKm').value) || Number($('obCardioKm').value) <= 0)) {
        showToast('Informe a distância média percorrida por sessão de cardio (em km).', 'warn');
        $('obCardioKm').focus();
        return false;
      }
      return true;
    }
    return true;
  }

  function buildOnboardingSummary() {
    const draft = readOnboardingDraft();
    const est = Calc.suggestGoals(draft);
    UI.obLastCalc = est;

    $('obResultHeadline').textContent = `Pronto, ${draft.name}! Veja suas estimativas personalizadas`;

    const trainingLines = [];
    trainingLines.push(`Rotina base: ${formatInt(est.baseDailyKcal)} kcal`);
    if (est.dailyStrengthKcal > 0) trainingLines.push(`Musc.: +${formatInt(est.dailyStrengthKcal)} kcal/dia`);
    if (est.dailyCardioKcal > 0) trainingLines.push(`Cardio: +${formatInt(est.dailyCardioKcal)} kcal/dia`);

    let waterNote = `Baseado em ${formatNumber(draft.weight, 1)} kg + volume semanal de treinos`;
    if (draft.currentWaterIntakeLiters !== null && draft.currentWaterIntakeLiters > 0) {
      waterNote = `Você informou ${formatNumber(draft.currentWaterIntakeLiters, 1)} L/dia atualmente`;
    }

    $('obSummaryCards').innerHTML = `
      <div class="ob-metric-card">
        <span>Metabolismo Basal (TMB)</span>
        <strong>${formatInt(est.bmr)} kcal</strong>
        <small>Energia mínima diária estimada em repouso (Mifflin-St Jeor)</small>
      </div>
      <div class="ob-metric-card">
        <span>Gasto Diário Total (GET)</span>
        <strong>${formatInt(est.tdee)} kcal</strong>
        <small>${trainingLines.join(' • ')}</small>
      </div>
      <div class="ob-metric-card">
        <span>Água Diária Proposta</span>
        <strong style="color:var(--c-water);">${formatNumber(est.waterGoalLiters, 1)} L/dia</strong>
        <small>${waterNote}</small>
      </div>
    `;

    // Dicas personalizadas (jejum, hidratação e ritmo de corrida)
    const tips = [];
    if (draft.cardioFasted || draft.strengthFasted) {
      const which = draft.cardioFasted && draft.strengthFasted
        ? 'musculação e cardio em jejum'
        : (draft.cardioFasted ? 'cardio em jejum' : 'musculação em jejum');
      tips.push(`⚡ <strong>Treino em jejum (${which}):</strong> capriche na hidratação logo ao acordar e priorize uma boa fonte de proteína na refeição pós-treino para proteger sua massa muscular.`);
    }
    if (draft.cardioFrequency > 0 && draft.cardioPace) {
      tips.push(`🏃 <strong>Cardio calculado com precisão:</strong> ${draft.cardioFrequency}x/sem de ${formatNumber(draft.cardioDistanceKm, 1)} km no pace ${escapeHtml(formatPaceDisplay(draft.cardioPace))} (≈ ${formatInt(est.cardioSessionKcal)} kcal por sessão).`);
    }
    if (draft.currentWaterIntakeLiters !== null && draft.currentWaterIntakeLiters < est.waterGoalLiters - 0.3) {
      tips.push(`💧 <strong>Hidratação:</strong> seu consumo atual (${formatNumber(draft.currentWaterIntakeLiters, 1)} L) está abaixo do recomendado (${formatNumber(est.waterGoalLiters, 1)} L). Subir gradualmente ajuda no desempenho, na saciedade e no intestino.`);
    }

    $('obPersonalizedTips').innerHTML = tips.length > 0
      ? `<div class="info-banner" style="margin-bottom:0;">${tips.join('<br/>')}</div>`
      : '';

    $('obResCal').value = est.caloriesGoal;
    $('obResProt').value = est.proteinGoal;
    $('obResCarbs').value = est.carbsGoal;
    $('obResFat').value = est.fatGoal;
    $('obResFiber').value = est.fiberGoal;
    $('obResWater').value = est.waterGoalLiters;
  }

  function finishOnboarding() {
    const draft = readOnboardingDraft();
    const est = UI.obLastCalc || Calc.suggestGoals(draft);

    Store.completeOnboarding({
      ...draft,
      bmr: est.bmr,
      tdee: est.tdee,
      caloriesGoal: Number($('obResCal').value) || est.caloriesGoal,
      proteinGoal: Number($('obResProt').value) || est.proteinGoal,
      carbsGoal: Number($('obResCarbs').value) || est.carbsGoal,
      fatGoal: Number($('obResFat').value) || est.fatGoal,
      fiberGoal: Number($('obResFiber').value) || est.fiberGoal,
      waterGoalLiters: Number($('obResWater').value) || est.waterGoalLiters
    });

    closeOnboarding();
    showToast(`Bem-vindo(a), ${draft.name}! Seu Perfil Corporal e suas metas foram salvos.`);
    navigateTo('dashboard');
  }

  // =========================================================================
  // 5C. APLICAÇÃO (DIÁRIO DE DATAS, HORÁRIOS, MG E PESO)
  // =========================================================================

  function getCurrentTimeHHMM() {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }

  function diffDaysBetweenISO(fromIso, toIso) {
    if (!fromIso || !toIso) return null;
    const d1 = parseISODate(fromIso);
    const d2 = parseISODate(toIso);
    if (!d1 || !d2) return null;
    return Math.round((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24));
  }

  function resetApplicationForm(keepDefaults = true) {
    UI.editingApplicationId = null;
    if ($('appEditId')) $('appEditId').value = '';
    if ($('appFormTitle')) $('appFormTitle').textContent = '💉 Registrar Aplicação';
    if ($('saveAppBtn')) $('saveAppBtn').textContent = '💉 Salvar Aplicação';
    $('cancelAppEditBtn')?.classList.add('hidden');
    if (keepDefaults) {
      if ($('appDate')) $('appDate').value = getTodayISO();
      if ($('appTime')) $('appTime').value = getCurrentTimeHHMM();
      if ($('appDoseMg')) $('appDoseMg').value = '';
      const latestW = Store.getLatestWeight();
      if ($('appWeightKg')) $('appWeightKg').value = latestW && latestW.weight > 0 ? latestW.weight : '';
      if ($('appNotes')) $('appNotes').value = '';
      if ($('appSyncWeight')) $('appSyncWeight').checked = true;
    }
  }

  function openEditApplication(id) {
    const item = Store.getApplicationsSorted().find((a) => a.id === id);
    if (!item) return;
    UI.editingApplicationId = item.id;
    $('appEditId').value = item.id;
    $('appDate').value = item.date || getTodayISO();
    $('appTime').value = item.time || getCurrentTimeHHMM();
    $('appDoseMg').value = item.doseMg ?? '';
    $('appWeightKg').value = item.weightKg ?? '';
    $('appNotes').value = item.notes || '';
    $('appFormTitle').textContent = '✏️ Editar Aplicação';
    $('saveAppBtn').textContent = '💾 Atualizar Aplicação';
    $('cancelAppEditBtn').classList.remove('hidden');
    $('appDate').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderApplicationsChart(chronoList) {
    const canvas = $('applicationsChart');
    if (!canvas || typeof Chart === 'undefined') return;
    if (UI.charts.applications) {
      UI.charts.applications.destroy();
      UI.charts.applications = null;
    }

    const isDark = document.documentElement.dataset.theme !== 'light';
    const textColor = isDark ? '#94A3B8' : '#475569';
    const legendColor = isDark ? '#F1F5F9' : '#0F172A';
    const gridColor = isDark ? '#263042' : 'rgba(148,163,184,0.22)';
    const pointBorder = isDark ? '#1A2130' : '#FFFFFF';

    if (!chronoList || chronoList.length === 0) {
      UI.charts.applications = new Chart(canvas, {
        type: 'bar',
        data: { labels: ['Sem registros'], datasets: [{ label: 'Dose (mg)', data: [0], backgroundColor: 'rgba(148,163,184,0.25)' }] },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: textColor }, grid: { display: false } },
            y: { ticks: { color: textColor }, grid: { color: gridColor }, beginAtZero: true }
          }
        }
      });
      return;
    }

    const labels = chronoList.map((a) => `${formatDateBR(a.date).slice(0, 5)} ${a.time || ''}`.trim());
    const doseData = chronoList.map((a) => Number(a.doseMg) || 0);
    const weightData = chronoList.map((a) => (a.weightKg !== null && a.weightKg !== undefined ? Number(a.weightKg) : null));
    const hasWeights = weightData.some((v) => v !== null);

    const datasets = [
      {
        type: 'bar',
        label: 'Dose (mg)',
        data: doseData,
        yAxisID: 'yDose',
        backgroundColor: 'rgba(163, 230, 53, 0.22)',
        borderColor: '#A3E635',
        borderWidth: 1.5,
        borderRadius: 4,
        maxBarThickness: 32,
        order: 2
      }
    ];

    if (hasWeights) {
      datasets.push({
        type: 'line',
        label: 'Peso (kg)',
        data: weightData,
        yAxisID: 'yWeight',
        borderColor: '#22D3EE',
        backgroundColor: 'rgba(34, 211, 238, 0.14)',
        borderWidth: 2.5,
        pointBackgroundColor: '#22D3EE',
        pointBorderColor: pointBorder,
        pointBorderWidth: 2,
        pointRadius: 4.5,
        pointHoverRadius: 6,
        tension: 0.28,
        spanGaps: true,
        order: 1
      });
    }

    UI.charts.applications = new Chart(canvas, {
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            labels: {
              color: legendColor,
              usePointStyle: true,
              padding: 16,
              font: { family: "'Inter', sans-serif", size: 12, weight: '500' }
            }
          },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                if (ctx.dataset.yAxisID === 'yWeight') {
                  return ctx.parsed.y !== null ? `Peso: ${formatNumber(ctx.parsed.y, 1)} kg` : 'Peso: não informado';
                }
                return `Dose: ${formatNumber(ctx.parsed.y, 2)} mg`;
              }
            }
          }
        },
        scales: {
          x: {
            ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 10 } },
            grid: { display: false }
          },
          yDose: {
            type: 'linear',
            position: 'left',
            beginAtZero: true,
            ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 10 } },
            grid: { color: gridColor }
          },
          ...(hasWeights ? {
            yWeight: {
              type: 'linear',
              position: 'right',
              ticks: { color: '#22D3EE', font: { family: "'JetBrains Mono', monospace", size: 10 } },
              grid: { drawOnChartArea: false }
            }
          } : {})
        }
      }
    });
  }

  function renderApplicationsView() {
    if (!UI.editingApplicationId) {
      if ($('appDate') && !$('appDate').value) $('appDate').value = getTodayISO();
      if ($('appTime') && !$('appTime').value) $('appTime').value = getCurrentTimeHHMM();
      if ($('appWeightKg') && !$('appWeightKg').value) {
        const latestW = Store.getLatestWeight();
        if (latestW && latestW.weight > 0) $('appWeightKg').value = latestW.weight;
      }
    }

    const sortedDesc = Store.getApplicationsSorted();
    const chrono = Store.getApplicationsChronological();

    // KPIs
    $('appKpiCount').textContent = formatInt(sortedDesc.length);
    $('appHistoryCountBadge').textContent = `${sortedDesc.length} ${sortedDesc.length === 1 ? 'registro' : 'registros'}`;

    if (sortedDesc.length === 0) {
      $('appKpiFirstDate').textContent = 'Nenhum registro ainda';
      $('appKpiLastDate').textContent = '—';
      $('appKpiLastElapsed').textContent = 'Aguardando 1º registro';
      $('appKpiLastDose').textContent = '—';
      $('appKpiTotalMg').textContent = 'Acumulado: 0 mg';
      $('appKpiLastWeight').textContent = '—';
      $('appKpiWeightDelta').textContent = 'Variação desde a 1ª: —';
    } else {
      const first = chrono[0];
      const latest = chrono[chrono.length - 1];
      const totalMg = chrono.reduce((sum, a) => sum + (Number(a.doseMg) || 0), 0);
      const elapsedDays = diffDaysBetweenISO(latest.date, getTodayISO());

      $('appKpiFirstDate').textContent = `1ª em ${formatDateBR(first.date)}`;
      $('appKpiLastDate').textContent = formatDateBR(latest.date);
      if (elapsedDays === 0) {
        $('appKpiLastElapsed').textContent = `Hoje às ${latest.time || '—'}`;
      } else if (elapsedDays === 1) {
        $('appKpiLastElapsed').textContent = `Ontem às ${latest.time || '—'}`;
      } else if (elapsedDays > 1) {
        $('appKpiLastElapsed').textContent = `Há ${elapsedDays} dias (${latest.time || '—'})`;
      } else {
        $('appKpiLastElapsed').textContent = `Às ${latest.time || '—'}`;
      }

      $('appKpiLastDose').textContent = `${formatNumber(latest.doseMg, 2)} mg`;
      $('appKpiTotalMg').textContent = `Acumulado: ${formatNumber(totalMg, 2)} mg`;

      const withWeights = chrono.filter((a) => a.weightKg !== null && a.weightKg !== undefined);
      if (withWeights.length > 0) {
        const latestW = withWeights[withWeights.length - 1].weightKg;
        const firstW = withWeights[0].weightKg;
        $('appKpiLastWeight').textContent = `${formatNumber(latestW, 1)} kg`;
        if (withWeights.length >= 2) {
          const delta = Number((latestW - firstW).toFixed(2));
          const sign = delta > 0 ? '+' : '';
          $('appKpiWeightDelta').textContent = `Desde a 1ª: ${sign}${formatNumber(delta, 1)} kg`;
        } else {
          $('appKpiWeightDelta').textContent = '1º registro de peso';
        }
      } else {
        $('appKpiLastWeight').textContent = '—';
        $('appKpiWeightDelta').textContent = 'Peso não informado';
      }
    }

    // Tabela cronológica (mais recente primeiro) com intervalo desde a aplicação anterior
    const tbody = $('applicationsHistoryTbody');
    if (sortedDesc.length === 0) {
      tbody.innerHTML = '<tr class="empty-table-row"><td colspan="7" class="muted" style="text-align:center;padding:24px;">Nenhuma aplicação registrada ainda. Preencha o formulário ao lado para começar seu histórico.</td></tr>';
    } else {
      // Mapeia intervalo de dias a partir da lista cronológica crescente
      const intervalById = {};
      for (let i = 0; i < chrono.length; i++) {
        if (i === 0) {
          intervalById[chrono[i].id] = '1ª aplicação';
        } else {
          const d = diffDaysBetweenISO(chrono[i - 1].date, chrono[i].date);
          intervalById[chrono[i].id] = d !== null ? (d === 0 ? 'Mesmo dia' : `+${d} ${d === 1 ? 'dia' : 'dias'}`) : '—';
        }
      }

      tbody.innerHTML = sortedDesc.map((a) => `
        <tr>
          <td data-label="Data" class="app-td-bold">${formatDateBR(a.date)}</td>
          <td data-label="Hora" class="app-td-muted">${escapeHtml(a.time || '—')}</td>
          <td data-label="Dose"><span class="eval-pill-volt">${formatNumber(a.doseMg, 2)} mg</span></td>
          <td data-label="Peso" class="app-td-bold">${a.weightKg !== null && a.weightKg !== undefined ? `${formatNumber(a.weightKg, 1)} kg` : '<span class="app-td-muted">—</span>'}</td>
          <td data-label="Intervalo" class="app-td-muted">${escapeHtml(intervalById[a.id] || '—')}</td>
          <td data-label="Observações" class="app-td-notes">${a.notes ? escapeHtml(a.notes) : '—'}</td>
          <td data-label="Ações" class="text-right mobile-actions-cell" style="white-space:nowrap;">
            <div class="app-td-actions">
              <button type="button" class="hist-meal-act" data-edit-app="${a.id}" title="Editar" aria-label="Editar registro">
                <span class="material-symbols-outlined" aria-hidden="true">edit</span>
              </button>
              <button type="button" class="hist-meal-act danger" data-del-app="${a.id}" title="Excluir" aria-label="Excluir registro">
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </div>
          </td>
        </tr>
      `).join('');
    }

    renderApplicationsChart(chrono);
    renderReconstitutionCalculator();
  }

  // =========================================================================
  // 5C-2. CALCULADORA DE DILUIÇÃO / RECONSTITUIÇÃO (ESCALA U-100)
  // =========================================================================

  function loadReconStateFromSettings() {
    const saved = Store.state?.settings?.reconstitutionCalc;
    if (saved && typeof saved === 'object') {
      UI.reconState = {
        vialMg: Number(saved.vialMg) > 0 ? Number(saved.vialMg) : 60,
        waterMl: Number(saved.waterMl) > 0 ? Number(saved.waterMl) : 2,
        doseVal: Number(saved.doseVal) > 0 ? Number(saved.doseVal) : 3,
        unit: saved.unit === 'mcg' ? 'mcg' : 'mg',
        cap: [30, 50, 100].includes(Number(saved.cap)) ? Number(saved.cap) : 100,
        freq: typeof saved.freq === 'string' ? saved.freq : 'semana:1'
      };
    }
  }

  function persistReconState() {
    Store.updateSettings({ reconstitutionCalc: { ...UI.reconState } });
  }

  function switchApplicationTab(tab = 'records') {
    const nextTab = tab === 'calc' ? 'calc' : 'records';
    if (UI.activeView === 'applications' && UI.activeAppTab !== nextTab) {
      pushNavHistorySnapshot();
    }
    UI.activeAppTab = nextTab;
    $('appSubTabs')?.querySelectorAll('[data-app-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.appTab === UI.activeAppTab);
    });
    $('appTabRecords')?.classList.toggle('hidden', UI.activeAppTab !== 'records');
    $('appTabCalc')?.classList.toggle('hidden', UI.activeAppTab !== 'calc');
    if (UI.activeAppTab === 'calc') {
      renderReconstitutionCalculator();
    }
  }

  function calculateReconstitution(st) {
    const vialMg = Math.max(0.01, Number(st.vialMg) || 0);
    const waterMl = Math.max(0.01, Number(st.waterMl) || 0);
    const unit = st.unit === 'mcg' ? 'mcg' : 'mg';
    const doseVal = Math.max(0.001, Number(st.doseVal) || 0);
    const cap = [30, 50, 100].includes(Number(st.cap)) ? Number(st.cap) : 100;
    const freq = st.freq || 'semana:1';

    const doseMg = unit === 'mcg' ? (doseVal / 1000) : doseVal;
    const doseMcg = doseMg * 1000;
    const concMgPerMl = vialMg / waterMl;
    const concMcgPerMl = concMgPerMl * 1000;
    const mcgPerUnit = concMcgPerMl / 100;
    const volumeMl = doseMg / concMgPerMl;
    const units = volumeMl * 100;
    const dosesPerVial = vialMg / doseMg;

    let durationText = '—';
    const [freqKind, freqNumStr] = freq.split(':');
    const freqNum = Math.max(1, Number(freqNumStr) || 1);
    if (freqKind === 'uso') {
      durationText = 'Sob demanda';
    } else if (freqKind === 'semana') {
      const weeks = dosesPerVial / freqNum;
      durationText = `${formatNumber(weeks, 1)} ${Math.abs(weeks - 1) < 0.05 ? 'semana' : 'semanas'}`;
    } else if (freqKind === 'dia') {
      const days = dosesPerVial / freqNum;
      if (days < 14) {
        durationText = `${formatNumber(days, 0)} ${Math.round(days) === 1 ? 'dia' : 'dias'}`;
      } else {
        durationText = `${formatNumber(days / 7, 1)} semanas (${Math.round(days)} d)`;
      }
    }

    return {
      vialMg,
      waterMl,
      doseVal,
      unit,
      doseMg,
      doseMcg,
      cap,
      concMgPerMl,
      concMcgPerMl,
      mcgPerUnit,
      volumeMl,
      units,
      dosesPerVial,
      durationText
    };
  }

  function buildReconstitutionSyringeSvg(units, cap) {
    const barrelX = 96;
    const barrelW = 350;
    const barrelY = 34;
    const barrelH = 44;
    const zeroX = barrelX + barrelW; // 0 fica próximo à agulha (direita)
    const isOver = units > cap;
    const clampedRatio = Math.max(0, Math.min(1, units / cap));
    const fillW = clampedRatio * barrelW;
    const fillX = zeroX - fillW;
    const plungerHeadX = Math.max(barrelX + 2, fillX - 10);

    const stepMinor = cap === 100 ? 2 : 1;
    const stepMajor = cap === 100 ? 10 : 5;

    let ticksSvg = '';
    for (let u = 0; u <= cap; u += stepMinor) {
      const x = zeroX - (u / cap) * barrelW;
      const isMajor = (u % stepMajor === 0);
      const isMid = !isMajor && (cap === 100 ? false : (u % 5 === 0));
      const tickH = isMajor ? 14 : (isMid ? 10 : 7);
      ticksSvg += `<line x1="${x.toFixed(1)}" y1="${barrelY}" x2="${x.toFixed(1)}" y2="${barrelY + tickH}" stroke="currentColor" stroke-opacity="${isMajor ? '0.85' : '0.35'}" stroke-width="${isMajor ? '1.5' : '1'}" />`;
      if (isMajor) {
        ticksSvg += `<text x="${x.toFixed(1)}" y="${barrelY + barrelH + 16}" text-anchor="middle" font-size="10.5" font-weight="600" fill="currentColor" opacity="0.78">${u}</text>`;
      }
    }

    const fillColor = isOver ? '#f43f5e' : '#10b981';
    const markerX = isOver ? barrelX : fillX;
    const markerLabel = `${formatNumber(units, 1)} un.`;

    return `
      <svg viewBox="0 0 540 108" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Seringa U-100 marcada em ${escapeHtml(markerLabel)}">
        <defs>
          <linearGradient id="reconFillGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="${fillColor}" stop-opacity="0.82"/>
            <stop offset="100%" stop-color="${isOver ? '#fb7185' : '#34d399'}" stop-opacity="0.58"/>
          </linearGradient>
        </defs>

        <!-- Alça e haste do êmbolo (esquerda) -->
        <rect x="14" y="${barrelY + 6}" width="10" height="${barrelH - 12}" rx="3" fill="currentColor" opacity="0.45" />
        <rect x="24" y="${barrelY + 17}" width="${Math.max(10, plungerHeadX - 24).toFixed(1)}" height="10" rx="2" fill="currentColor" opacity="0.28" />

        <!-- Flange do corpo da seringa -->
        <rect x="${barrelX - 7}" y="${barrelY - 10}" width="7" height="${barrelH + 20}" rx="3" fill="currentColor" opacity="0.42" />

        <!-- Corpo graduado (barril) -->
        <rect x="${barrelX}" y="${barrelY}" width="${barrelW}" height="${barrelH}" rx="4" fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.6" />

        <!-- Líquido puxado (de 0 na direita até a marca desejada) -->
        ${fillW > 0 ? `<rect x="${fillX.toFixed(1)}" y="${barrelY + 2}" width="${fillW.toFixed(1)}" height="${barrelH - 4}" fill="url(#reconFillGrad)" />` : ''}

        <!-- Borracha do êmbolo na marca exata -->
        <rect x="${plungerHeadX.toFixed(1)}" y="${barrelY + 2}" width="10" height="${barrelH - 4}" rx="2" fill="currentColor" opacity="0.72" />

        <!-- Escala graduada -->
        ${ticksSvg}

        <!-- Bico e agulha (direita) -->
        <rect x="${zeroX}" y="${barrelY + 12}" width="16" height="${barrelH - 24}" rx="2" fill="currentColor" opacity="0.38" />
        <rect x="${zeroX + 16}" y="${barrelY + 16}" width="12" height="${barrelH - 32}" rx="1.5" fill="#f59e0b" opacity="0.85" />
        <line x1="${zeroX + 28}" y1="${barrelY + barrelH / 2}" x2="530" y2="${barrelY + barrelH / 2}" stroke="currentColor" stroke-opacity="0.72" stroke-width="2" stroke-linecap="round" />

        <!-- Marcador superior exato -->
        <polygon points="${markerX.toFixed(1)},${barrelY - 3} ${(markerX - 5).toFixed(1)},${barrelY - 11} ${(markerX + 5).toFixed(1)},${barrelY - 11}" fill="${fillColor}" />
        <text x="${Math.max(120, Math.min(430, markerX)).toFixed(1)}" y="${barrelY - 15}" text-anchor="middle" font-size="11.5" font-weight="800" fill="${fillColor}">${escapeHtml(markerLabel)}</text>
      </svg>
    `;
  }

  function renderReconstitutionCalculator() {
    if (!$('reconVialMg')) return;
    const st = UI.reconState;
    const c = calculateReconstitution(st);

    // Sincroniza inputs se não estiverem em foco ativo
    if (document.activeElement !== $('reconVialMg')) $('reconVialMg').value = st.vialMg;
    if (document.activeElement !== $('reconWaterMl')) $('reconWaterMl').value = st.waterMl;
    if (document.activeElement !== $('reconDoseVal')) $('reconDoseVal').value = st.doseVal;
    if ($('reconFreqSelect')) $('reconFreqSelect').value = st.freq;
    if ($('reconDoseUnitLabel')) $('reconDoseUnitLabel').textContent = st.unit;

    // Botões de passo da dose
    if ($('reconDoseDecBtn')) $('reconDoseDecBtn').textContent = st.unit === 'mg' ? '− 0,25' : '− 250';
    if ($('reconDoseIncBtn')) $('reconDoseIncBtn').textContent = st.unit === 'mg' ? '+ 0,25' : '+ 250';

    // Destaque dos presets ativos
    $('reconVialPresets')?.querySelectorAll('[data-recon-vial]').forEach((b) => {
      b.classList.toggle('active', Math.abs(Number(b.dataset.reconVial) - c.vialMg) < 0.001);
    });
    $('reconWaterPresets')?.querySelectorAll('[data-recon-water]').forEach((b) => {
      b.classList.toggle('active', Math.abs(Number(b.dataset.reconWater) - c.waterMl) < 0.001);
    });
    $('reconUnitToggle')?.querySelectorAll('[data-recon-unit]').forEach((b) => {
      b.classList.toggle('active', b.dataset.reconUnit === st.unit);
    });
    $('reconCapGroup')?.querySelectorAll('[data-recon-cap]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.reconCap) === c.cap);
    });

    // Resultado Principal
    const isOver = c.units > c.cap;
    const unitsFormatted = formatNumber(c.units, Number.isInteger(Number(c.units.toFixed(1))) ? 0 : 1);
    const heroEl = $('reconResultUnits');
    heroEl.textContent = `${unitsFormatted} ${Math.abs(c.units - 1) < 0.05 ? 'unidade' : 'unidades'}`;
    heroEl.classList.toggle('over', isOver);

    const doseDisplay = st.unit === 'mcg'
      ? `${formatInt(c.doseMcg)} mcg (${formatNumber(c.doseMg, 2)} mg)`
      : `${formatNumber(c.doseMg, 2)} mg`;
    $('reconResultSummary').textContent = `Para ${doseDisplay} com frasco de ${formatNumber(c.vialMg, 1)} mg diluído em ${formatNumber(c.waterMl, 1)} mL.`;

    $('reconSyringeScaleLabel').textContent = `U-100 · ${c.cap} UNIDADES (${formatNumber(c.cap / 100, 1)} mL)`;
    $('reconResultMlPill').textContent = `${formatNumber(c.volumeMl, 3)} mL`;
    $('reconResultDosePill').textContent = st.unit === 'mcg' ? `${formatInt(c.doseMcg)} mcg` : `${formatNumber(c.doseMg, 2)} mg`;

    // Seringa SVG
    $('reconSyringeSvgWrap').innerHTML = buildReconstitutionSyringeSvg(c.units, c.cap);

    // Avisos inteligentes de capacidade e legibilidade de marcação
    const warnings = [];
    if (isOver) {
      warnings.push({
        type: 'danger',
        text: `⚠️ <strong>Excede a seringa de ${c.cap} un.:</strong> o volume calculado (${unitsFormatted} un. / ${formatNumber(c.volumeMl, 2)} mL) não cabe nesta seringa. Selecione uma seringa maior ou revise o volume de diluente.`
      });
    } else if (c.cap === 100) {
      const rounded = Math.round(c.units);
      if (Math.abs(c.units - rounded) < 0.05 && rounded % 2 === 1) {
        warnings.push({
          type: 'warn',
          text: `ℹ️ <strong>Leitura na seringa de 100 un.:</strong> seringas de 1 mL costumam marcar de 2 em 2 unidades (${rounded} un. cai entre ${rounded - 1} e ${rounded + 1}). Usar seringa de 0,5 mL (50 un.) ou ajustar o volume de diluente facilita a leitura exata.`
        });
      }
    }
    if (!isOver && c.units < 3) {
      warnings.push({
        type: 'warn',
        text: `ℹ️ <strong>Volume muito pequeno (${unitsFormatted} un.):</strong> volumes abaixo de 3 unidades têm menor precisão visual na seringa. Aumentar o volume de diluente facilita a leitura.`
      });
    }
    $('reconWarningsBox').innerHTML = warnings.map((w) => `
      <div class="alert-banner ${w.type}" style="margin-bottom:6px;">
        <div>${w.text}</div>
      </div>
    `).join('');

    // Métricas 2x2
    $('reconMetricConc').textContent = `${formatNumber(c.concMgPerMl, 2)} mg/mL`;
    $('reconMetricPerUnit').textContent = c.mcgPerUnit >= 1000
      ? `${formatNumber(c.mcgPerUnit / 1000, 2)} mg`
      : `${formatNumber(c.mcgPerUnit, 1)} mcg`;
    $('reconMetricDoses').textContent = `${formatNumber(c.dosesPerVial, 1)} doses`;
    $('reconMetricDuration').textContent = c.durationText;

    // Box de Fórmulas ao Vivo
    $('reconFormulaBox').innerHTML = `
      <div class="recon-formula-row">
        <span><strong>1. Concentração</strong> (frasco ÷ diluente)</span>
        <code>${formatNumber(c.vialMg, 1)} mg ÷ ${formatNumber(c.waterMl, 1)} mL = ${formatNumber(c.concMgPerMl, 2)} mg/mL</code>
      </div>
      <div class="recon-formula-row">
        <span><strong>2. Volume a puxar</strong> (dose ÷ concentração)</span>
        <code>${formatNumber(c.doseMg, 3)} mg ÷ ${formatNumber(c.concMgPerMl, 2)} mg/mL = ${formatNumber(c.volumeMl, 3)} mL</code>
      </div>
      <div class="recon-formula-row">
        <span><strong>3. Unidades U-100</strong> (volume × 100)</span>
        <code>${formatNumber(c.volumeMl, 3)} mL × 100 = ${formatNumber(c.units, 1)} un.</code>
      </div>
    `;

    // Tabela de referência (de 5 em 5 unidades até a capacidade da seringa)
    const rows = [];
    const step = 5;
    let closestU = step;
    let bestDiff = Infinity;
    for (let u = step; u <= c.cap; u += step) {
      const diff = Math.abs(u - c.units);
      if (diff < bestDiff) {
        bestDiff = diff;
        closestU = u;
      }
    }
    for (let u = step; u <= c.cap; u += step) {
      const ml = u / 100;
      const mg = ml * c.concMgPerMl;
      const isHit = Math.abs(u - c.units) < 0.25 || (u === closestU && bestDiff <= 2.5);
      const eqLabel = st.unit === 'mcg'
        ? `${formatInt(mg * 1000)} mcg (${formatNumber(mg, 2)} mg)`
        : `${formatNumber(mg, 2)} mg`;
      rows.push(`
        <tr class="${isHit ? 'recon-table-active-row' : ''}">
          <td><strong>${u} un.</strong>${Math.abs(u - c.units) < 0.25 ? ' ← alvo' : ''}</td>
          <td>${formatNumber(ml, 2)} mL</td>
          <td>${eqLabel}</td>
        </tr>
      `);
    }
    $('reconRefTableBody').innerHTML = rows.join('');
  }

  // =========================================================================
  // 5D. MEDICAÇÃO (PROJEÇÃO AUTOMÁTICA + ALERTAS A CADA 30 MINUTOS)
  // =========================================================================

  const MED_ALERT_STORAGE_KEY = 'nutritrack_med_alert_state_v1';
  const MED_REPEAT_INTERVAL_MS = 30 * 60 * 1000; // 30 minutos
  let medReminderTimerId = null;

  function loadMedAlertState() {
    try {
      const raw = global.localStorage.getItem(MED_ALERT_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      // Mantém somente chaves de hoje para não acumular lixo
      const todayPrefix = `${getTodayISO()}|`;
      const cleaned = {};
      Object.keys(parsed || {}).forEach((k) => {
        if (k.startsWith(todayPrefix)) cleaned[k] = parsed[k];
      });
      return cleaned;
    } catch (e) {
      return {};
    }
  }

  function saveMedAlertState(stateObj) {
    try {
      global.localStorage.setItem(MED_ALERT_STORAGE_KEY, JSON.stringify(stateObj));
    } catch (e) {}
  }

  function clearMedAlertForDose(doseKey) {
    const st = loadMedAlertState();
    if (st[doseKey]) {
      delete st[doseKey];
      saveMedAlertState(st);
    }
  }

  function playMedicationChime() {
    try {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const notes = [880, 1174.66, 1318.51]; // A5 -> D6 -> E6
      const now = ctx.currentTime;
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.16);
        gain.gain.setValueAtTime(0.001, now + idx * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.16 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.16);
        osc.stop(now + idx * 0.16 + 0.30);
      });
      setTimeout(() => { try { ctx.close(); } catch (e) {} }, 1000);
    } catch (e) {
      // Alguns navegadores exigem 1ª interação do usuário antes de tocar áudio
    }
  }

  function getFrequencyLabel(freqId, short = false) {
    const found = (MEDICATION_FREQUENCIES || []).find((f) => f.id === freqId);
    if (!found) return freqId;
    return short ? found.shortLabel : found.label;
  }

  function isDoseDueNow(dose) {
    if (!dose || dose.taken) return false;
    if (dose.date !== getTodayISO()) return false;
    const now = new Date();
    const [hh, mm] = (dose.time || '00:00').split(':').map(Number);
    const sched = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
    return now.getTime() >= sched.getTime();
  }

  function getNativeNotifyPlugin() {
    try {
      const cap = global.Capacitor;
      if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
        return cap.Plugins?.NutriNotify || null;
      }
    } catch (e) {}
    return null;
  }

  function stableAlarmId(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) % 2000000000 + 10000;
  }

  function addDaysToISO(isoStr, days) {
    const [y, m, d] = String(isoStr).split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, (d || 1) + days, 12, 0, 0, 0);
    const yy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  }

  function syncNativeMedicationAlarms() {
    const plugin = getNativeNotifyPlugin();
    if (!plugin || typeof plugin.syncAlarms !== 'function') return;
    try {
      const todayIso = getTodayISO();
      const nowMs = Date.now();
      const alarms = [];
      for (let dayOffset = 0; dayOffset < 30; dayOffset++) {
        const dateIso = addDaysToISO(todayIso, dayOffset);
        const doses = Store.getMedicationsForDate(dateIso) || [];
        const [y, m, d] = dateIso.split('-').map(Number);
        for (const dose of doses) {
          if (!dose || dose.taken) continue;
          const [hh, mm] = String(dose.time || '08:00').split(':').map(Number);
          const baseMs = new Date(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0, 0).getTime();
          for (let attempt = 1; attempt <= 4; attempt++) {
            const trigMs = baseMs + (attempt - 1) * MED_REPEAT_INTERVAL_MS;
            if (trigMs <= nowMs + 2000) continue;
            const key = `med_${dose.key}_r${attempt}`;
            const body = [
              dose.dosage ? `Dose: ${dose.dosage}` : null,
              `Horário: ${dose.time}`,
              attempt > 1
                ? `Lembrete #${attempt} (repete a cada 30 min até confirmar)`
                : 'Toque para abrir e confirmar "Já tomei".'
            ].filter(Boolean).join(' • ');
            alarms.push({
              id: stableAlarmId(key),
              key,
              triggerAtMs: trigMs,
              title: `💊 Hora da medicação: ${dose.name}`,
              body,
              channel: 'medications',
              view: 'medications'
            });
          }
        }
      }
      Promise.resolve(plugin.syncAlarms({ prefix: 'med_', alarms })).catch(() => {});
    } catch (e) {
      console.warn('Falha ao agendar alarmes nativos de medicação:', e);
    }
  }

  function getTodayWaterGoalStatus() {
    const todayIso = getTodayISO();
    const waterMl = Store.getHydrationTotalMl(todayIso);
    const goalMl = Math.round((Number(Store.state?.profile?.waterGoalLiters) || 3.0) * 1000);
    return {
      todayIso,
      waterMl,
      goalMl,
      met: goalMl > 0 && waterMl >= goalMl
    };
  }

  function clearDeliveredWebWaterNotifications() {
    try {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistration().then((reg) => {
          if (reg && typeof reg.getNotifications === 'function') {
            return reg.getNotifications({ tag: 'nutritrack-water-reminder' }).then((notifs) => {
              (notifs || []).forEach((n) => { try { n.close(); } catch (e) {} });
            });
          }
        }).catch(() => {});
      }
    } catch (e) {}
  }

  function syncNativeWaterAlarms() {
    const status = getTodayWaterGoalStatus();
    if (status.met) {
      clearDeliveredWebWaterNotifications();
    }
    const plugin = getNativeNotifyPlugin();
    if (!plugin || typeof plugin.syncAlarms !== 'function') return;
    try {
      const cfg = getWaterReminderConfig();
      const waterGoalMetDate = status.met ? status.todayIso : '';
      if (!cfg.enabled) {
        Promise.resolve(plugin.syncAlarms({ prefix: 'water_', alarms: [], waterGoalMetDate })).catch(() => {});
        return;
      }

      const todayIso = status.todayIso;
      const nowMs = Date.now();
      const intervalMs = cfg.intervalMinutes * 60 * 1000;
      const waterMl = status.waterMl;
      const goalMl = status.goalMl;
      const goalL = (goalMl / 1000).toFixed(1).replace('.', ',');
      const lastMs = Number(global.localStorage.getItem(WATER_REM_LAST_KEY) || nowMs);
      const alarms = [];

      for (let dayOffset = 0; dayOffset < 14; dayOffset++) {
        const dateIso = addDaysToISO(todayIso, dayOffset);
        if (dayOffset === 0 && status.met) continue; // Meta de hoje já batida — pausa alertas até amanhã!
        const [y, m, d] = dateIso.split('-').map(Number);
        const startOfDay = new Date(y, (m || 1) - 1, d || 1, 8, 0, 0, 0).getTime();
        const endOfDay = new Date(y, (m || 1) - 1, d || 1, 22, 0, 0, 0).getTime();

        let slotMs;
        if (dayOffset === 0) {
          slotMs = Math.max(startOfDay, lastMs + intervalMs);
          if (slotMs <= nowMs + 30000) {
            slotMs = nowMs + intervalMs;
          }
        } else {
          slotMs = startOfDay;
        }

        const remMl = Math.max(0, goalMl - waterMl);
        const todayBody = `Meta de hoje: ${goalL} L • Faltam ${formatInt(remMl)} ml. Beba um copo agora!`;
        const futureBody = `Mantenha sua hidratação em dia (meta ${goalL} L). Toque para registrar sua água!`;

        while (slotMs <= endOfDay) {
          if (slotMs > nowMs + 2000) {
            const dt = new Date(slotMs);
            const hh = String(dt.getHours()).padStart(2, '0');
            const mm = String(dt.getMinutes()).padStart(2, '0');
            const key = `water_${dateIso}_${hh}${mm}`;
            alarms.push({
              id: stableAlarmId(key),
              key,
              triggerAtMs: slotMs,
              title: '💧 Hora de beber água — NutriTrack Pro',
              body: dayOffset === 0 ? todayBody : futureBody,
              channel: 'water',
              view: 'dashboard'
            });
          }
          slotMs += intervalMs;
        }
      }

      Promise.resolve(plugin.syncAlarms({ prefix: 'water_', alarms, waterGoalMetDate })).catch(() => {});
    } catch (e) {
      console.warn('Falha ao agendar alarmes nativos de água:', e);
    }
  }

  function syncNativeRestAlarm(endAtMs) {
    const plugin = getNativeNotifyPlugin();
    if (!plugin) return;
    try {
      if (endAtMs && endAtMs > Date.now() + 1500 && typeof plugin.syncAlarms === 'function') {
        Promise.resolve(plugin.syncAlarms({
          prefix: 'rest_',
          alarms: [{
            id: stableAlarmId('rest_timer_active'),
            key: 'rest_timer_active',
            triggerAtMs: endAtMs,
            title: '⏱️ Descanso encerrado!',
            body: 'Hora da próxima série do treino!',
            channel: 'workout',
            view: 'exercises'
          }]
        })).catch(() => {});
      } else if (typeof plugin.cancelByPrefix === 'function') {
        Promise.resolve(plugin.cancelByPrefix({ prefix: 'rest_' })).catch(() => {});
      }
    } catch (e) {}
  }

  function syncAllNativeAlarms() {
    syncNativeMedicationAlarms();
    syncNativeWaterAlarms();
  }

  async function fireSystemMedicationNotification(dose, attemptNum = 1) {
    const title = `💊 Hora da medicação: ${dose.name}`;
    const body = [
      dose.dosage ? `Dose: ${dose.dosage}` : null,
      `Horário: ${dose.time}`,
      attemptNum > 1 ? `Lembrete #${attemptNum} (repete a cada 30 min até confirmar)` : 'Confirme "Já tomei" no aplicativo para encerrar o alerta.'
    ].filter(Boolean).join(' • ');

    const nativePlugin = getNativeNotifyPlugin();
    if (nativePlugin && typeof nativePlugin.showNow === 'function') {
      try {
        await Promise.resolve(nativePlugin.showNow({
          id: stableAlarmId(`med_now_${dose.key}`),
          title,
          body,
          channel: 'medications',
          view: 'medications'
        }));
        return;
      } catch (e) {}
    }

    if (!('Notification' in global) || Notification.permission !== 'granted') return;

    const options = {
      body,
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag: dose.key,
      renotify: true,
      requireInteraction: true,
      vibrate: [220, 100, 220, 100, 280],
      data: { date: dose.date, medId: dose.medId, time: dose.time, key: dose.key, name: dose.name },
      actions: [{ action: 'take', title: '✅ Já tomei' }]
    };

    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && typeof reg.showNotification === 'function') {
          await reg.showNotification(title, options);
          return;
        }
      }
      const n = new Notification(title, { body, icon: './icons/icon-192.png', tag: dose.key, requireInteraction: true });
      n.onclick = () => {
        global.focus();
        navigateTo('medications');
        n.close();
      };
    } catch (e) {
      console.warn('Falha ao disparar notificação:', e);
    }
  }

  function updateMedNotificationBannerUI() {
    const titleEl = $('medNotifStatusTitle');
    const descEl = $('medNotifStatusDesc');
    const btn = $('enableMedNotifBtn');
    const exactBtn = $('openExactAlarmSettingsBtn');
    if (!titleEl || !btn) return;
    exactBtn?.classList.add('hidden');

    const nativePlugin = getNativeNotifyPlugin();
    if (nativePlugin && typeof nativePlugin.checkPermission === 'function') {
      Promise.resolve(nativePlugin.checkPermission()).then((perm) => {
        if (perm && perm.granted && perm.canExact === false) {
          titleEl.textContent = '⚠️ Ative "Alarmes e Lembretes" exatos para pontualidade total';
          descEl.innerHTML = 'As notificações estão ativas, mas o Android 12/14+ está sem permissão de <strong>Alarme Exato</strong> (pode atrasar em modo economia). Toque em <strong>Liberar Alarme Exato</strong> para tocar no minuto exato.';
          btn.textContent = '✅ Notificações Ativas';
          btn.className = 'btn btn-secondary btn-sm';
          exactBtn?.classList.remove('hidden');
        } else if (perm && perm.granted) {
          titleEl.textContent = 'Notificações Nativas';
          descEl.innerHTML = 'Os alertas de <strong>Medicação</strong>, <strong>Água</strong> e <strong>Treino</strong> estão agendados direto no sistema Android e tocam na tela mesmo com o app fechado ou tela bloqueada.';
          btn.textContent = '✅ Notificações Ativas';
          btn.className = 'btn btn-secondary btn-sm';
        } else {
          titleEl.textContent = 'Ative as notificações do Android para receber alertas com o app fechado';
          descEl.innerHTML = 'Libere a permissão de notificações para receber alertas de <strong>Medicação</strong> (com repetição a cada 30 min) e <strong>Água</strong> direto na tela do celular.';
          btn.textContent = '🔔 Ativar Notificações';
          btn.className = 'btn btn-primary btn-sm';
        }
      }).catch(() => {});
      return;
    }

    if (!('Notification' in global)) {
      titleEl.textContent = 'Alertas visuais e sonoros ativos dentro do app';
      descEl.textContent = 'Este navegador não suporta notificações do sistema; os alertas continuam tocando e piscando no app a cada 30 min (ou exporte para o Calendário .ics).';
      btn.classList.add('hidden');
      return;
    }

    if (Notification.permission === 'granted') {
      titleEl.textContent = '✅ Notificações e lembretes a cada 30 min ativados!';
      descEl.innerHTML = 'No horário de cada dose você receberá notificação + alerta sonoro repetindo a cada <strong>30 minutos</strong> até clicar em <strong>✅ Já tomei</strong>. <em>Dica: no celular, use também "📅 Calendário (.ics)" se quiser alerta nativo mesmo com o navegador fechado.</em>';
      btn.textContent = '✅ Notificações Ativas';
      btn.className = 'btn btn-secondary btn-sm';
    } else if (Notification.permission === 'denied') {
      titleEl.textContent = '⚠️ Notificações bloqueadas no navegador';
      descEl.textContent = 'Libere a permissão de Notificações nas configurações do site no navegador. Enquanto isso, o alerta visual e sonoro dentro do app continua funcionando normalmente.';
      btn.textContent = '🔔 Tentar ativar novamente';
      btn.className = 'btn btn-secondary btn-sm';
    } else {
      titleEl.textContent = 'Ative as notificações para não esquecer sua medicação';
      descEl.innerHTML = 'No horário programado o app dispara notificação + alerta sonoro e repete a cada <strong>30 minutos</strong> até você clicar em <strong>✅ Já tomei</strong>.';
      btn.textContent = '🔔 Ativar Notificações';
      btn.className = 'btn btn-primary btn-sm';
    }
  }

  function renderGlobalMedicationAlertBar(dueDoses, alertState) {
    const bar = $('medGlobalAlertBar');
    const badge = $('navMedPendingBadge');
    const mobileBadge = $('mobileMedPendingBadge');
    const count = dueDoses.length;

    if (badge) {
      badge.textContent = String(count);
      badge.classList.toggle('hidden', count === 0);
    }
    if (mobileBadge) {
      mobileBadge.textContent = String(count);
      mobileBadge.classList.toggle('hidden', count === 0);
    }
    if (!bar) return;

    if (count === 0) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }

    const nowMs = Date.now();
    bar.classList.remove('hidden');
    bar.innerHTML = dueDoses.map((d) => {
      const st = alertState[d.key];
      const minsUntilNext = st
        ? Math.max(1, Math.ceil((MED_REPEAT_INTERVAL_MS - (nowMs - st.lastAlertMs)) / 60000))
        : 30;
      const attemptTxt = st && st.alertCount > 1 ? ` • Lembrete #${st.alertCount}` : '';
      return `
        <div class="med-alert-item">
          <div class="med-alert-main">
            <span class="med-alert-bell">🔔</span>
            <div>
              <strong>Hora da medicação: ${escapeHtml(d.name)}${d.dosage ? ` (${escapeHtml(d.dosage)})` : ''}</strong>
              <div class="small muted">Programado para <strong>${escapeHtml(d.time)}</strong>${attemptTxt} • Repete em ~${minsUntilNext} min até confirmar</div>
            </div>
          </div>
          <div class="btn-inline-wrap">
            <button type="button" class="btn btn-primary btn-sm" data-confirm-med-key="${escapeHtml(d.key)}" data-med-date="${escapeHtml(d.date)}" data-med-id="${escapeHtml(d.medId)}" data-med-time="${escapeHtml(d.time)}">✅ Já tomei (OK)</button>
            <button type="button" class="btn btn-ghost btn-xs" data-nav-goto="medications">Ver lista</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function checkMedicationReminders(allowSoundAndNotif = true) {
    const todayIso = getTodayISO();
    const todaySchedule = Store.getMedicationsForDate(todayIso);
    const dueDoses = todaySchedule.filter(isDoseDueNow);
    const alertState = loadMedAlertState();
    const nowMs = Date.now();
    let stateChanged = false;
    let shouldPlaySound = false;

    for (const dose of dueDoses) {
      const prev = alertState[dose.key];
      const elapsed = prev ? (nowMs - prev.lastAlertMs) : Infinity;
      if (allowSoundAndNotif && elapsed >= MED_REPEAT_INTERVAL_MS) {
        const nextCount = (prev?.alertCount || 0) + 1;
        alertState[dose.key] = { lastAlertMs: nowMs, alertCount: nextCount };
        stateChanged = true;
        shouldPlaySound = true;
        fireSystemMedicationNotification(dose, nextCount);
      }
    }

    if (stateChanged) {
      saveMedAlertState(alertState);
    }
    if (shouldPlaySound) {
      playMedicationChime();
    }

    renderGlobalMedicationAlertBar(dueDoses, alertState);
    if (UI.activeView === 'medications') {
      renderMedicationsView();
    } else if (UI.activeView === 'dashboard') {
      renderDashboardMedicationsMini(UI.activeDate);
    }
  }

  // =========================================================================
  // 5E. LEMBRETE INTELIGENTE DE HIDRATAÇÃO & RELATÓRIO PROFISSIONAL EM PDF
  // =========================================================================

  const WATER_REM_LAST_KEY = 'nutritrack_water_rem_last_ms_v1';

  function getWaterReminderConfig() {
    const cfg = Store.state?.settings?.waterReminder || {};
    return {
      enabled: Boolean(cfg.enabled),
      intervalMinutes: [60, 120, 180].includes(Number(cfg.intervalMinutes)) ? Number(cfg.intervalMinutes) : 120
    };
  }

  function syncWaterReminderUI() {
    const cfg = getWaterReminderConfig();
    if ($('waterReminderToggle')) $('waterReminderToggle').checked = cfg.enabled;
    if ($('waterReminderInterval')) $('waterReminderInterval').value = String(cfg.intervalMinutes);
    const statusEl = $('waterReminderStatus');
    if (statusEl) {
      const st = getTodayWaterGoalStatus();
      if (cfg.enabled && st.met) {
        statusEl.textContent = '✅ Meta de hoje batida — alertas pausados até amanhã';
        statusEl.classList.remove('hidden');
      } else {
        statusEl.textContent = '';
        statusEl.classList.add('hidden');
      }
    }
  }

  function resetWaterReminderClock() {
    try {
      global.localStorage.setItem(WATER_REM_LAST_KEY, String(Date.now()));
    } catch (e) {}
    syncNativeWaterAlarms();
    syncWaterReminderUI();
  }

  let _lastWaterGoalMetSyncDate = '';

  function checkWaterReminder() {
    const cfg = getWaterReminderConfig();
    if (!cfg.enabled) return;

    const status = getTodayWaterGoalStatus();
    if (status.met) {
      clearDeliveredWebWaterNotifications();
      if (_lastWaterGoalMetSyncDate !== status.todayIso) {
        _lastWaterGoalMetSyncDate = status.todayIso;
        syncNativeWaterAlarms();
      }
      return; // Meta de água já batida hoje — nenhum alerta é emitido!
    }
    _lastWaterGoalMetSyncDate = '';

    const now = new Date();
    const hour = now.getHours();
    if (hour < 8 || hour >= 22) return; // Apenas horário ativo (08h–22h)

    const waterMl = status.waterMl;
    const goalMl = status.goalMl;

    const lastMs = Number(global.localStorage.getItem(WATER_REM_LAST_KEY) || 0);
    const nowMs = Date.now();
    const intervalMs = cfg.intervalMinutes * 60 * 1000;

    if (!lastMs) {
      resetWaterReminderClock();
      return;
    }

    if (nowMs - lastMs >= intervalMs) {
      resetWaterReminderClock();
      const consumedL = (waterMl / 1000).toFixed(2).replace('.', ',');
      const goalL = (goalMl / 1000).toFixed(1).replace('.', ',');
      const remMl = Math.max(0, goalMl - waterMl);
      const msg = `Você registrou ${consumedL} L de ${goalL} L hoje. Faltam ${formatInt(remMl)} ml para bater sua meta!`;

      showToast(`💧 Hora de beber água! ${msg}`, 'warn');
      const nativePlugin = getNativeNotifyPlugin();
      if (nativePlugin && typeof nativePlugin.showNow === 'function') {
        Promise.resolve(nativePlugin.showNow({
          id: stableAlarmId('water_now'),
          title: '💧 Hora de beber água — NutriTrack Pro',
          body: msg,
          channel: 'water',
          view: 'dashboard'
        })).catch(() => {});
      } else if ('Notification' in global && Notification.permission === 'granted') {
        try {
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.getRegistration().then((reg) => {
              if (reg && typeof reg.showNotification === 'function') {
                reg.showNotification('💧 Hora de beber água — NutriTrack Pro', {
                  body: msg,
                  icon: './icons/icon-192.png',
                  tag: 'nutritrack-water-reminder',
                  renotify: true
                });
              }
            }).catch(() => {});
          } else {
            new Notification('💧 Hora de beber água — NutriTrack Pro', { body: msg, icon: './icons/icon-192.png' });
          }
        } catch (e) {}
      }
    }
  }

  function generateProfessionalPdfReport() {
    const p = Store.state.profile || {};
    const dates = getReportDateSeries();
    const periodLabel = UI.reportDays === 'all' ? 'Todo o Histórico' : `Últimos ${UI.reportDays} dias`;
    const dailyData = dates.map((d) => ({
      date: d,
      totals: Store.getDayTotals(d),
      waterMl: Store.getHydrationTotalMl(d),
      workout: Store.getWorkout(d)
    }));

    const logged = dailyData.filter((d) => d.totals.mealCount > 0);
    const n = logged.length;
    const avg = (fn) => n > 0 ? logged.reduce((s, d) => s + fn(d), 0) / n : 0;
    const avgCal = Math.round(avg((d) => d.totals.calories));
    const avgProt = avg((d) => d.totals.protein);
    const avgCarbs = avg((d) => d.totals.carbs);
    const avgFat = avg((d) => d.totals.fat);
    const avgFiber = avg((d) => d.totals.fiber);
    const waterDays = dailyData.filter((d) => d.waterMl > 0);
    const avgWaterL = waterDays.length > 0
      ? waterDays.reduce((s, d) => s + d.waterMl, 0) / waterDays.length / 1000
      : 0;

    const calHit = logged.filter((d) => {
      const r = d.totals.calories / Math.max(1, p.caloriesGoal || 2000);
      return r >= 0.85 && r <= 1.08;
    }).length;
    const protHit = logged.filter((d) => d.totals.protein >= (p.proteinGoal || 140) * 0.90).length;

    const strengthDays = dailyData.filter((d) => d.workout?.strength).length;
    const cardioDays = dailyData.filter((d) => d.workout?.cardio).length;
    const totalCardioKm = dailyData.reduce((s, d) => s + (d.workout?.cardio ? (Number(d.workout.cardioKm) || 0) : 0), 0);

    const weights = Store.getWeightsSorted();
    const gp = Store.getWeightGoalProgress();
    const latestEval = Store.getAssessmentsSorted()[0] || null;
    const allAppsChrono = Store.getApplicationsChronological();
    const allAppsDesc = Store.getApplicationsSorted();
    const appIntervalById = {};
    for (let i = 0; i < allAppsChrono.length; i++) {
      if (i === 0) {
        appIntervalById[allAppsChrono[i].id] = '1ª aplicação';
      } else {
        const diffD = diffDaysBetweenISO(allAppsChrono[i - 1].date, allAppsChrono[i].date);
        appIntervalById[allAppsChrono[i].id] = diffD !== null ? (diffD === 0 ? 'Mesmo dia' : `+${diffD} ${diffD === 1 ? 'dia' : 'dias'}`) : '—';
      }
    }
    const appTotalMg = allAppsChrono.reduce((sum, a) => sum + (Number(a.doseMg) || 0), 0);
    const appLatest = allAppsChrono.length > 0 ? allAppsChrono[allAppsChrono.length - 1] : null;
    const appWeights = allAppsChrono.filter((a) => a.weightKg !== null && a.weightKg !== undefined);
    const appWeightDelta = appWeights.length >= 2
      ? Number((appWeights[appWeights.length - 1].weightKg - appWeights[0].weightKg).toFixed(2))
      : null;
    const appsInPeriodCount = allAppsChrono.filter((a) => a.date >= dates[0] && a.date <= dates[dates.length - 1]).length;
    const periodStart = dates[0];
    const periodEnd = dates[dates.length - 1];
    const periodCardio = Store.getCardioSessionsSorted().filter((c) => c.date >= periodStart && c.date <= periodEnd);
    const periodCardioKm = periodCardio.reduce((s, c) => s + (Number(c.distanceKm) || 0), 0);
    const periodCardioKcal = periodCardio.reduce((s, c) => s + (Number(c.caloriesKcal) || 0), 0);
    const periodCardioSec = periodCardio.reduce((s, c) => s + (Number(c.durationSec) || 0), 0);
    const periodCardioAvgPace = periodCardioKm > 0 && periodCardioSec > 0
      ? `${Math.floor(Math.round(periodCardioSec / periodCardioKm) / 60)}:${String(Math.round(periodCardioSec / periodCardioKm) % 60).padStart(2, '0')} /km`
      : '—';

    const periodStrength = Store.getStrengthSessionsSorted().filter((s) => s.date >= periodStart && s.date <= periodEnd);
    const periodStrengthVol = periodStrength.reduce((s, x) => s + (Number(x.totalVolumeKg) || 0), 0);
    const periodStrengthSets = periodStrength.reduce((s, x) => s + (Number(x.totalSets) || 0), 0);
    const periodStrengthKcal = periodStrength.reduce((s, x) => s + (Number(x.caloriesKcal) || 0), 0);

    const activeMeds = Store.getMedications().filter((m) => m.active !== false);
    const bmiObj = p.weight && p.height ? Calc.calculateBMI(p.weight, p.height) : { bmi: null, classification: '' };
    let secNum = latestEval ? 5 : 4;

    const reportHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>Relatório Nutricional — ${escapeHtml(p.name || 'NutriTrack Pro')}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body { font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; margin: 0; padding: 20px; background: #fff; font-size: 12.5px; line-height: 1.45; }
    .print-toolbar { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; background: #0f172a; color: #fff; border-radius: 10px; margin-bottom: 18px; }
    .print-toolbar button { background: #10b981; color: #fff; border: none; padding: 9px 16px; border-radius: 8px; font-weight: 700; cursor: pointer; font-size: 13px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #10b981; padding-bottom: 12px; margin-bottom: 16px; gap: 16px; }
    .brand { font-size: 20px; font-weight: 800; color: #059669; }
    .subtitle { color: #475569; font-size: 12px; margin-top: 2px; }
    .meta-right { text-align: right; font-size: 12px; color: #334155; }
    h2 { font-size: 14px; text-transform: uppercase; letter-spacing: 0.04em; color: #059669; margin: 18px 0 8px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    .grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 9px 11px; background: #f8fafc; }
    .box span { display: block; font-size: 10.5px; color: #64748b; text-transform: uppercase; }
    .box strong { display: block; font-size: 15px; color: #0f172a; margin-top: 2px; }
    .box small { display: block; font-size: 10.5px; color: #475569; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 11.5px; }
    th, td { border: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; }
    th { background: #f1f5f9; font-weight: 700; color: #334155; }
    tr:nth-child(even) td { background: #fcfcfd; }
    .footer-note { margin-top: 22px; padding-top: 10px; border-top: 1px solid #cbd5e1; font-size: 10.5px; color: #64748b; }
    @media print { .no-print { display: none !important; } body { padding: 0; } }
  </style>
</head>
<body>
  <div class="print-toolbar no-print">
    <div><strong>NutriTrack Pro</strong> — Relatório pronto para salvar em PDF ou imprimir</div>
    <button type="button" id="reportPrintBtn">🖨️ Salvar como PDF / Imprimir</button>
  </div>

  <div class="header">
    <div>
      <div class="brand">NutriTrack Pro — Relatório de Acompanhamento</div>
      <div class="subtitle">Paciente / Usuário: <strong>${escapeHtml(p.name || 'Não informado')}</strong>${p.age ? ` • ${p.age} anos` : ''}${p.height ? ` • ${p.height} cm` : ''}${bmiObj.bmi ? ` • IMC ${formatNumber(bmiObj.bmi, 1)} (${escapeHtml(bmiObj.classification)})` : ''}</div>
    </div>
    <div class="meta-right">
      <div><strong>Período:</strong> ${escapeHtml(periodLabel)}</div>
      <div>${formatDateBR(dates[0])} a ${formatDateBR(dates[dates.length - 1])}</div>
      <div>Gerado em ${new Date().toLocaleDateString('pt-BR')}</div>
    </div>
  </div>

  <h2>1. Metas &amp; Médias Nutricionais (${n} ${n === 1 ? 'dia registrado' : 'dias registrados'})</h2>
  <div class="grid-4">
    <div class="box"><span>Média Calórica</span><strong>${formatInt(avgCal)} kcal</strong><small>Meta: ${formatInt(p.caloriesGoal)} kcal • TMB: ${formatInt(p.bmr)} kcal</small></div>
    <div class="box"><span>Média Proteínas</span><strong>${formatNumber(avgProt, 1)} g</strong><small>Meta: ${formatInt(p.proteinGoal)} g (${n ? Math.round((protHit / n) * 100) : 0}% dias na meta)</small></div>
    <div class="box"><span>Carb / Gord / Fibras</span><strong>${formatNumber(avgCarbs, 0)}g / ${formatNumber(avgFat, 0)}g</strong><small>Fibras: ${formatNumber(avgFiber, 1)} g/dia</small></div>
    <div class="box"><span>Hidratação Média</span><strong>${formatNumber(avgWaterL, 2)} L</strong><small>Meta: ${formatNumber(p.waterGoalLiters, 1)} L • Cal. na meta: ${calHit}/${n}</small></div>
  </div>

  <h2>2. Evolução de Peso &amp; Treinos no Período</h2>
  <div class="grid-4">
    <div class="box"><span>Peso Inicial → Atual</span><strong>${gp.startWeight ? formatNumber(gp.startWeight, 1) : '—'} → ${gp.latestWeight ? formatNumber(gp.latestWeight, 1) : '—'} kg</strong><small>${gp.movingAvg7d ? `Média móvel 7d: ${formatNumber(gp.movingAvg7d, 2)} kg` : `${weights.length} pesagens registradas`}</small></div>
    <div class="box"><span>Meta de Peso</span><strong>${gp.targetWeight ? `${formatNumber(gp.targetWeight, 1)} kg` : 'Não definida'}</strong><small>${gp.targetWeight && gp.remainingKg !== null ? `Progresso: ${gp.pct}% (falta ${formatNumber(gp.remainingKg, 1)} kg)` : 'Defina na aba Evolução'}</small></div>
    <div class="box"><span>Musculação no Período</span><strong>${strengthDays} sessões</strong><small>Meta semanal: ${p.strengthFrequency || 0}x/sem</small></div>
    <div class="box"><span>Cardio / Corrida</span><strong>${cardioDays} sessões</strong><small>${totalCardioKm > 0 ? `Total: ${formatNumber(totalCardioKm, 1)} km` : `Meta semanal: ${p.cardioFrequency || 0}x/sem`}</small></div>
  </div>

  ${latestEval ? `
  <h2>3. Última Avaliação Física (${formatDateBR(latestEval.date)})</h2>
  <div class="grid-4">
    <div class="box"><span>Peso / IMC</span><strong>${latestEval.weight ? formatNumber(latestEval.weight, 1) + ' kg' : '—'}</strong><small>IMC: ${latestEval.bmi ? formatNumber(latestEval.bmi, 1) : '—'} ${escapeHtml(latestEval.bmiClassification || '')}</small></div>
    <div class="box"><span>% de Gordura</span><strong>${latestEval.bodyFatPct !== null ? formatNumber(latestEval.bodyFatPct, 1) + '%' : '—'}</strong><small>Massa gorda: ${latestEval.fatMassKg !== null ? formatNumber(latestEval.fatMassKg, 1) + ' kg' : '—'}</small></div>
    <div class="box"><span>Massa Magra</span><strong>${latestEval.leanMassKg !== null ? formatNumber(latestEval.leanMassKg, 1) + ' kg' : '—'}</strong><small>Muscular: ${latestEval.muscleMassKg !== null ? formatNumber(latestEval.muscleMassKg, 1) + ' kg' : '—'}</small></div>
    <div class="box"><span>Cintura / Dobras</span><strong>${latestEval.circumferences?.cintura ? formatNumber(latestEval.circumferences.cintura, 1) + ' cm' : '—'}</strong><small>Soma dobras: ${latestEval.skinfoldsSum ? formatNumber(latestEval.skinfoldsSum, 1) + ' mm' : '—'}</small></div>
  </div>` : ''}

  <h2>${latestEval ? '4' : '3'}. Detalhamento Diário (Alimentação, Água, Peso e Treino)</h2>
  <table>
    <thead>
      <tr><th>Data</th><th>Calorias</th><th>Prot (g)</th><th>Carb (g)</th><th>Gord (g)</th><th>Água (L)</th><th>Peso Ini → Fim</th><th>Atividades (kcal)</th></tr>
    </thead>
    <tbody>
      ${dailyData.filter((d) => {
        const dw = Store.getDailyWeight(d.date);
        const act = Store.getDayActivityCalories(d.date);
        return d.totals.mealCount > 0 || d.waterMl > 0 || d.workout.strength || d.workout.cardio || dw.morningKg !== null || dw.eveningKg !== null || act.totalKcal > 0;
      }).map((d) => {
        const dw = Store.getDailyWeight(d.date);
        const act = Store.getDayActivityCalories(d.date);
        const pesoCell = dw.morningKg !== null && dw.eveningKg !== null
          ? `${formatNumber(dw.morningKg, 1)} → ${formatNumber(dw.eveningKg, 1)} kg`
          : (dw.morningKg !== null ? `${formatNumber(dw.morningKg, 1)} kg (ini)` : (dw.eveningKg !== null ? `${formatNumber(dw.eveningKg, 1)} kg (fim)` : '—'));
        const actCell = act.totalKcal > 0
          ? `<strong>${formatInt(act.totalKcal)} kcal</strong>${act.breakdownText ? ` (${escapeHtml(act.breakdownText)})` : ''}`
          : '—';
        return `<tr>
          <td><strong>${formatDateBR(d.date)}</strong></td>
          <td>${d.totals.mealCount > 0 ? formatInt(d.totals.calories) + ' kcal' : '—'}</td>
          <td>${d.totals.mealCount > 0 ? formatNumber(d.totals.protein, 1) : '—'}</td>
          <td>${d.totals.mealCount > 0 ? formatNumber(d.totals.carbs, 1) : '—'}</td>
          <td>${d.totals.mealCount > 0 ? formatNumber(d.totals.fat, 1) : '—'}</td>
          <td>${d.waterMl > 0 ? (d.waterMl / 1000).toFixed(2).replace('.', ',') : '—'}</td>
          <td>${pesoCell}</td>
          <td>${actCell}</td>
        </tr>`;
      }).join('') || '<tr><td colspan="8" style="text-align:center;color:#64748b;">Sem registros no período selecionado.</td></tr>'}
    </tbody>
  </table>

  <h2>${secNum++}. Corridas &amp; Cardio no Período (${periodCardio.length} ${periodCardio.length === 1 ? 'sessão' : 'sessões'})</h2>
  ${periodCardio.length > 0 ? `
  <div class="grid-4" style="margin-bottom:8px;">
    <div class="box"><span>Sessões de Cardio</span><strong>${formatInt(periodCardio.length)}</strong><small>${escapeHtml(periodLabel)}</small></div>
    <div class="box"><span>Distância Total</span><strong>${formatNumber(periodCardioKm, 2)} km</strong><small>Corridas registradas</small></div>
    <div class="box"><span>Ritmo Médio</span><strong>${escapeHtml(periodCardioAvgPace)}</strong><small>Média ponderada</small></div>
    <div class="box"><span>Calorias no Cardio</span><strong>${formatInt(periodCardioKcal)} kcal</strong><small>Gasto estimado real</small></div>
  </div>
  <table>
    <thead><tr><th>Data</th><th>Hora</th><th>Atividade</th><th>Distância</th><th>Ritmo</th><th>Tempo</th><th>Elevação</th><th>Calorias</th></tr></thead>
    <tbody>
      ${periodCardio.map((c) => `<tr><td><strong>${formatDateBR(c.date)}</strong></td><td>${escapeHtml(c.time || '—')}</td><td>${escapeHtml(c.title || 'Corrida')}</td><td><strong>${formatNumber(c.distanceKm, 2)} km</strong></td><td>${c.pace ? `${escapeHtml(c.pace)} /km` : '—'}</td><td>${escapeHtml(c.durationText || (c.durationSec ? Exercises.formatDurationSec(c.durationSec) : '—'))}</td><td>${Number(c.elevationGainM) > 0 ? `+${formatInt(Number(c.elevationGainM))} m` : '—'}</td><td><strong>${formatInt(c.caloriesKcal)} kcal</strong></td></tr>`).join('')}
    </tbody>
  </table>` : '<p style="color:#64748b;margin:6px 0 0;">Nenhuma corrida/cardio detalhado registrado neste período.</p>'}

  <h2>${secNum++}. Treinos de Musculação &amp; Cargas no Período (${periodStrength.length} ${periodStrength.length === 1 ? 'treino' : 'treinos'})</h2>
  ${periodStrength.length > 0 ? `
  <div class="grid-4" style="margin-bottom:8px;">
    <div class="box"><span>Treinos Registrados</span><strong>${formatInt(periodStrength.length)}</strong><small>${escapeHtml(periodLabel)}</small></div>
    <div class="box"><span>Séries Concluídas</span><strong>${formatInt(periodStrengthSets)}</strong><small>Total executado</small></div>
    <div class="box"><span>Volume Levantado</span><strong>${formatInt(periodStrengthVol)} kg</strong><small>Carga × Repetições</small></div>
    <div class="box"><span>Calorias Musculação</span><strong>${formatInt(periodStrengthKcal)} kcal</strong><small>Gasto estimado real</small></div>
  </div>
  <table>
    <thead><tr><th>Data / Treino</th><th>Duração</th><th>Volume</th><th>Calorias</th><th>Exercícios e Cargas</th></tr></thead>
    <tbody>
      ${periodStrength.map((s) => `<tr>
        <td><strong>${formatDateBR(s.date)}</strong><br/><span style="color:#475569;">${escapeHtml(s.templateName || 'Musculação')}</span></td>
        <td>${Math.round((s.durationSec || 0) / 60)} min</td>
        <td>${formatInt(s.totalVolumeKg)} kg</td>
        <td><strong>${formatInt(s.caloriesKcal)} kcal</strong></td>
        <td>${(s.exercises || []).map((ex) => `<strong>${escapeHtml(ex.namePt)}:</strong> ${(ex.sets || []).map((st) => `${formatNumber(st.weightKg, 1)}kg×${st.reps}`).join(', ')}`).join('<br/>')}</td>
      </tr>`).join('')}
    </tbody>
  </table>` : '<p style="color:#64748b;margin:6px 0 0;">Nenhum treino de musculação detalhado registrado neste período.</p>'}

  <h2>${secNum++}. Aplicações Realizadas (${allAppsDesc.length} ${allAppsDesc.length === 1 ? 'registro no total' : 'registros no total'}${UI.reportDays !== 'all' ? ` • ${appsInPeriodCount} no período` : ''})</h2>
  ${allAppsDesc.length > 0 ? `
  <div class="grid-4" style="margin-bottom:8px;">
    <div class="box"><span>Total de Aplicações</span><strong>${formatInt(allAppsDesc.length)}</strong><small>${appsInPeriodCount} no período selecionado</small></div>
    <div class="box"><span>Última Aplicação</span><strong>${appLatest ? formatDateBR(appLatest.date) : '—'}</strong><small>${appLatest ? `${escapeHtml(appLatest.time || '—')} • ${formatNumber(appLatest.doseMg, 2)} mg` : '—'}</small></div>
    <div class="box"><span>Total Acumulado</span><strong>${formatNumber(appTotalMg, 2)} mg</strong><small>Soma de todas as aplicações</small></div>
    <div class="box"><span>Peso nas Aplicações</span><strong>${appWeights.length > 0 ? `${formatNumber(appWeights[appWeights.length - 1].weightKg, 1)} kg` : '—'}</strong><small>${appWeightDelta !== null ? `Desde a 1ª: ${appWeightDelta > 0 ? '+' : ''}${formatNumber(appWeightDelta, 1)} kg` : 'Último peso registrado'}</small></div>
  </div>
  <table>
    <thead><tr><th>Data</th><th>Hora</th><th>Dose (mg)</th><th>Peso na Aplicação</th><th>Intervalo</th><th>Observações</th></tr></thead>
    <tbody>
      ${allAppsDesc.map((a) => `<tr><td><strong>${formatDateBR(a.date)}</strong></td><td>${escapeHtml(a.time || '—')}</td><td><strong>${formatNumber(a.doseMg, 2)} mg</strong></td><td>${a.weightKg !== null && a.weightKg !== undefined ? `${formatNumber(a.weightKg, 1)} kg` : '—'}</td><td>${escapeHtml(appIntervalById[a.id] || '—')}</td><td>${escapeHtml(a.notes || '—')}</td></tr>`).join('')}
    </tbody>
  </table>` : '<p style="color:#64748b;margin:6px 0 0;">Nenhuma aplicação registrada até o momento.</p>'}

  ${activeMeds.length > 0 ? `
  <h2>${secNum++}. Medicações Ativas Cadastradas</h2>
  <table>
    <thead><tr><th>Medicamento</th><th>Dosagem</th><th>Frequência</th><th>Horários</th><th>Início</th></tr></thead>
    <tbody>
      ${activeMeds.map((m) => `<tr><td><strong>${escapeHtml(m.name)}</strong></td><td>${escapeHtml(m.dosage || '—')}</td><td>${escapeHtml(getFrequencyLabel(m.frequency, true))}</td><td>${Store.computeMedicationDailyTimes(m.frequency, m.startTime).join(' • ')}</td><td>${formatDateBR(m.startDate)}</td></tr>`).join('')}
    </tbody>
  </table>` : ''}

  <div class="footer-note">
    Relatório gerado automaticamente pelo <strong>NutriTrack Pro</strong> a partir dos registros pessoais do usuário. Documento de apoio informativo — não substitui avaliação, diagnóstico ou prescrição médica ou nutricional.
  </div>
</body>
</html>`;

    const win = global.open('', '_blank');
    if (win) {
      win.document.open();
      win.document.write(reportHtml);
      win.document.close();
      win.document.getElementById('reportPrintBtn')?.addEventListener('click', () => {
        try { win.focus(); win.print(); } catch (e) {}
      });
      setTimeout(() => { try { win.focus(); win.print(); } catch (e) {} }, 350);
    } else {
      // Fallback caso o navegador bloqueie pop-ups: baixa HTML imprimível
      downloadFile(`relatorio-nutritrack-${getTodayISO()}.html`, reportHtml, 'text/html;charset=utf-8');
      showToast('Pop-up bloqueado — relatório salvo em HTML (abra e toque em Imprimir → Salvar como PDF).', 'warn');
    }
  }

  function startMedicationReminderEngine() {
    if (medReminderTimerId) clearInterval(medReminderTimerId);
    checkMedicationReminders(true);
    checkWaterReminder();
    syncAllNativeAlarms();
    medReminderTimerId = setInterval(() => {
      checkMedicationReminders(true);
      checkWaterReminder();
    }, 20000);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        checkMedicationReminders(true);
        checkWaterReminder();
        syncAllNativeAlarms();
        updateMedNotificationBannerUI();
      }
    });

    global.addEventListener('nutri-open-view', (ev) => {
      if (ev && ev.detail) {
        navigateTo(ev.detail);
      }
    });

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        const msg = event.data;
        if (msg && msg.type === 'MED_NOTIFICATION_ACTION') {
          if (msg.action === 'take' && msg.dose?.date && msg.dose?.medId && msg.dose?.time) {
            Store.markMedicationDoseTaken(msg.dose.date, msg.dose.medId, msg.dose.time, true);
            clearMedAlertForDose(msg.dose.key);
            checkMedicationReminders(false);
            showToast(`✅ ${msg.dose.name || 'Medicação'} confirmada como tomada!`);
          } else {
            navigateTo('medications');
          }
        }
      });
    }
  }

  function updateMedicationProjectionPreview() {
    const previewEl = $('medProjectionPreview');
    if (!previewEl) return;
    const freq = $('medFrequency')?.value || 'daily_24h';
    const startDate = $('medStartDate')?.value || getTodayISO();
    const startTime = $('medStartTime')?.value || '08:00';
    const times = Store.computeMedicationDailyTimes(freq, startTime);

    if (freq === 'alternate_days') {
      const d1 = formatDateBR(startDate).slice(0, 5);
      const d2 = formatDateBR(shiftISODate(startDate, 2)).slice(0, 5);
      const d3 = formatDateBR(shiftISODate(startDate, 4)).slice(0, 5);
      previewEl.innerHTML = `📅 <strong>Projeção automática:</strong> Um dia sim, um dia não às <strong>${escapeHtml(startTime)}</strong> (ex.: ${d1}, ${d2}, ${d3}...)`;
    } else {
      previewEl.innerHTML = `📅 <strong>Projeção diária:</strong> ${times.map((t) => `<strong>${escapeHtml(t)}</strong>`).join(' • ')} (todos os dias a partir de ${formatDateBR(startDate)})`;
    }
  }

  function resetMedicationForm() {
    UI.editingMedicationId = null;
    if ($('medEditId')) $('medEditId').value = '';
    if ($('medName')) $('medName').value = '';
    if ($('medDosage')) $('medDosage').value = '';
    if ($('medFrequency')) $('medFrequency').value = 'daily_24h';
    if ($('medStartDate')) $('medStartDate').value = getTodayISO();
    if ($('medStartTime')) $('medStartTime').value = '08:00';
    if ($('medNotes')) $('medNotes').value = '';
    if ($('medFormTitle')) $('medFormTitle').textContent = '➕ Cadastrar Medicamento';
    if ($('saveMedBtn')) $('saveMedBtn').textContent = '💊 Salvar Medicamento';
    $('cancelMedEditBtn')?.classList.add('hidden');
    updateMedicationProjectionPreview();
  }

  function openEditMedication(id) {
    const med = Store.getMedications().find((m) => m.id === id);
    if (!med) return;
    UI.editingMedicationId = med.id;
    $('medEditId').value = med.id;
    $('medName').value = med.name || '';
    $('medDosage').value = med.dosage || '';
    $('medFrequency').value = med.frequency || 'daily_24h';
    $('medStartDate').value = med.startDate || getTodayISO();
    $('medStartTime').value = med.startTime || '08:00';
    $('medNotes').value = med.notes || '';
    $('medFormTitle').textContent = '✏️ Editar Medicamento';
    $('saveMedBtn').textContent = '💾 Atualizar Medicamento';
    $('cancelMedEditBtn').classList.remove('hidden');
    updateMedicationProjectionPreview();
    $('medName').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function exportMedicationsICS() {
    const activeMeds = Store.getMedications().filter((m) => m.active !== false);
    if (activeMeds.length === 0) {
      showToast('Cadastre ao menos um medicamento ativo antes de exportar para o calendário.', 'warn');
      return;
    }

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//NutriTrack Pro//Medicacao//PT-BR',
      'CALSCALE:GREGORIAN'
    ];

    const nowStamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    for (const med of activeMeds) {
      const times = Store.computeMedicationDailyTimes(med.frequency, med.startTime);
      const rrule = med.frequency === 'alternate_days'
        ? 'RRULE:FREQ=DAILY;INTERVAL=2'
        : 'RRULE:FREQ=DAILY';
      const dateCompact = (med.startDate || getTodayISO()).replace(/-/g, '');

      for (const t of times) {
        const timeCompact = t.replace(':', '') + '00';
        const uid = `${med.id}-${t.replace(':', '')}@nutritrack.local`;
        lines.push(
          'BEGIN:VEVENT',
          `UID:${uid}`,
          `DTSTAMP:${nowStamp}`,
          `DTSTART:${dateCompact}T${timeCompact}`,
          'DURATION:PT10M',
          rrule,
          `SUMMARY:💊 ${med.name}${med.dosage ? ` (${med.dosage})` : ''}`,
          `DESCRIPTION:Lembrete NutriTrack Pro${med.notes ? ` — ${med.notes}` : ''}. Confirme no app após tomar.`,
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          `DESCRIPTION:Hora de tomar ${med.name}`,
          'TRIGGER:PT0M',
          'REPEAT:6',
          'DURATION:PT30M',
          'END:VALARM',
          'END:VEVENT'
        );
      }
    }

    lines.push('END:VCALENDAR');
    downloadFile(`nutritrack-medicacao-${getTodayISO()}.ics`, lines.join('\r\n'), 'text/calendar;charset=utf-8');
    showToast('📅 Arquivo .ics gerado! Abra-o no celular para importar os alarmes recorrentes no Calendário.');
  }

  function renderMedicationsView() {
    updateMedNotificationBannerUI();
    if (!UI.editingMedicationId && $('medStartDate') && !$('medStartDate').value) {
      $('medStartDate').value = getTodayISO();
      updateMedicationProjectionPreview();
    }

    const activeDate = UI.activeDate || getTodayISO();
    const todayIso = getTodayISO();
    const daySchedule = Store.getMedicationsForDate(activeDate);
    const allMeds = Store.getMedications();
    const activeMeds = allMeds.filter((m) => m.active !== false);

    // KPIs
    const takenCount = daySchedule.filter((d) => d.taken).length;
    const dueNow = Store.getMedicationsForDate(todayIso).filter(isDoseDueNow);
    const nowHHMM = getCurrentTimeHHMM();
    const nextToday = Store.getMedicationsForDate(todayIso).find((d) => !d.taken && d.time >= nowHHMM);

    $('medKpiTodayTaken').textContent = `${takenCount} / ${daySchedule.length}`;
    $('medKpiTodayDate').textContent = activeDate === todayIso ? 'Hoje' : formatDateBR(activeDate);
    $('medKpiOverdue').textContent = formatInt(dueNow.length);
    $('medKpiOverdue').style.color = dueNow.length > 0 ? 'var(--rose)' : 'var(--accent)';
    $('medKpiOverdueHint').textContent = dueNow.length > 0 ? 'Lembrete ativo a cada 30 min' : 'Tudo em dia agora';
    $('medKpiNextTime').textContent = nextToday ? nextToday.time : '—';
    $('medKpiNextName').textContent = nextToday ? nextToday.name : (dueNow.length > 0 ? 'Confirme as atrasadas' : 'Nenhuma pendente hoje');
    $('medKpiActiveCount').textContent = formatInt(activeMeds.length);

    // Título da agenda do dia
    $('medDayScheduleTitle').textContent = activeDate === todayIso
      ? `Cronograma de Hoje (${formatDateBR(activeDate)})`
      : `Cronograma de ${formatDateBR(activeDate)}`;
    $('medDayCountBadge').textContent = `${daySchedule.length} ${daySchedule.length === 1 ? 'dose' : 'doses'}`;

    // Lista de doses do dia (Performance Atlética)
    const schedEl = $('medDayScheduleList');
    if (daySchedule.length === 0) {
      schedEl.innerHTML = `
        <div class="soc-req-empty">
          <span class="soc-req-empty-ico">
            <span class="material-symbols-outlined" aria-hidden="true">medication</span>
          </span>
          <p><strong>Nenhuma medicação projetada para ${activeDate === todayIso ? 'hoje' : formatDateBR(activeDate)}.</strong></p>
          <p>Cadastre seus medicamentos no formulário ao lado que o app gera toda a agenda automaticamente.</p>
        </div>
      `;
    } else {
      schedEl.innerHTML = daySchedule.map((d) => {
        const overdue = isDoseDueNow(d);
        const cls = d.taken ? 'taken' : (overdue ? 'overdue' : 'pending');
        const takenTimeStr = d.takenAt
          ? new Date(d.takenAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
          : '';
        const statusIcon = d.taken ? 'check_circle' : (overdue ? 'notifications_active' : 'schedule');
        const statusIconCls = d.taken ? 'volt' : (overdue ? 'coral' : 'cyan');
        const statusText = d.taken
          ? `Tomado às ${takenTimeStr}`
          : (overdue ? 'Horário vencido — alerta ativo a cada 30 min' : `Programado · ${getFrequencyLabel(d.frequency, true)}`);

        return `
          <div class="med-dose-card-v2 ${cls}">
            <div class="med-dose-left-v2">
              <span class="med-time-pill-v2 ${cls}">${escapeHtml(d.time)}</span>
              <div class="med-dose-info-v2">
                <div class="med-dose-name-row">
                  <span class="med-dose-name">${escapeHtml(d.name)}</span>
                  ${d.dosage ? `<span class="med-dose-qty">${escapeHtml(d.dosage)}</span>` : ''}
                </div>
                <span class="med-dose-sub">
                  <span class="material-symbols-outlined ${statusIconCls}" aria-hidden="true">${statusIcon}</span>
                  <span>${statusText}${d.notes ? ` · ${escapeHtml(d.notes)}` : ''}</span>
                </span>
              </div>
            </div>
            <div>
              ${d.taken
                ? `<button type="button" class="med-undo-btn" data-undo-med-key="${escapeHtml(d.key)}" data-med-date="${escapeHtml(d.date)}" data-med-id="${escapeHtml(d.medId)}" data-med-time="${escapeHtml(d.time)}">
                    <span class="material-symbols-outlined" aria-hidden="true">undo</span>
                    <span>Desfazer</span>
                  </button>`
                : `<button type="button" class="btn btn-primary med-confirm-btn" data-confirm-med-key="${escapeHtml(d.key)}" data-med-date="${escapeHtml(d.date)}" data-med-id="${escapeHtml(d.medId)}" data-med-time="${escapeHtml(d.time)}">
                    <span class="material-symbols-outlined" aria-hidden="true">check</span>
                    <span>Já tomei</span>
                  </button>`
              }
            </div>
          </div>
        `;
      }).join('');
    }

    // Projeção dos próximos 7 dias
    const projEl = $('medNext7DaysGrid');
    const weekdays = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    const projCards = [];
    for (let i = 0; i < 7; i++) {
      const iso = shiftISODate(todayIso, i);
      const dObj = parseISODate(iso);
      const wd = i === 0 ? 'Hoje' : (i === 1 ? 'Amanhã' : weekdays[dObj.getDay()]);
      const doses = Store.getMedicationsForDate(iso);
      projCards.push(`
        <div class="med-proj-day-v2 ${i === 0 ? 'today' : ''}">
          <div class="med-proj-head-v2">
            <strong>${wd}</strong>
            <span>${formatDateBR(iso).slice(0, 5)}</span>
          </div>
          <div class="med-proj-chips-v2">
            ${doses.length === 0
              ? '<span class="med-proj-empty">Sem doses</span>'
              : doses.map((d) => `
                <span class="med-proj-chip-v2 ${d.taken ? 'taken' : ''}">${escapeHtml(d.time)} ${escapeHtml(d.name)}${d.taken ? ' ✓' : ''}</span>
              `).join('')
            }
          </div>
        </div>
      `);
    }
    projEl.innerHTML = projCards.join('');

    // Tabela de medicamentos cadastrados
    $('medCatalogCountBadge').textContent = `${allMeds.length} ${allMeds.length === 1 ? 'cadastrado' : 'cadastrados'}`;
    const tbody = $('medicationsCatalogTbody');
    if (allMeds.length === 0) {
      tbody.innerHTML = '<tr class="empty-table-row"><td colspan="7" class="muted" style="text-align:center;padding:24px;">Nenhum medicamento cadastrado ainda.</td></tr>';
    } else {
      tbody.innerHTML = allMeds.map((m) => {
        const times = Store.computeMedicationDailyTimes(m.frequency, m.startTime);
        const isActive = m.active !== false;
        return `
          <tr>
            <td data-label="Medicamento">
              <div class="mobile-cell-val">
                <strong class="med-cat-name">${escapeHtml(m.name)}</strong>
                ${m.notes ? `<span class="med-cat-note">${escapeHtml(m.notes)}</span>` : ''}
              </div>
            </td>
            <td data-label="Dosagem" class="app-td-notes">${m.dosage ? escapeHtml(m.dosage) : '<span class="app-td-muted">—</span>'}</td>
            <td data-label="Frequência"><span class="eval-pill-dark">${escapeHtml(getFrequencyLabel(m.frequency, true))}</span></td>
            <td data-label="Horários" class="app-td-bold">${times.map(escapeHtml).join(' • ')}</td>
            <td data-label="Início" class="app-td-muted">${formatDateBR(m.startDate || todayIso)}</td>
            <td data-label="Status"><span class="${isActive ? 'eval-pill-volt' : 'eval-pill-dark'}">${isActive ? 'Ativo' : 'Pausado'}</span></td>
            <td data-label="Ações" class="text-right mobile-actions-cell" style="white-space:nowrap;">
              <div class="app-td-actions">
                <button type="button" class="hist-meal-act" data-toggle-med="${m.id}" title="${isActive ? 'Pausar' : 'Ativar'}" aria-label="${isActive ? 'Pausar' : 'Ativar'}">
                  <span class="material-symbols-outlined" aria-hidden="true">${isActive ? 'pause' : 'play_arrow'}</span>
                </button>
                <button type="button" class="hist-meal-act" data-edit-med="${m.id}" title="Editar" aria-label="Editar">
                  <span class="material-symbols-outlined" aria-hidden="true">edit</span>
                </button>
                <button type="button" class="hist-meal-act danger" data-del-med="${m.id}" title="Excluir" aria-label="Excluir">
                  <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                </button>
              </div>
            </td>
          </tr>
        `;
      }).join('');
    }
  }

  // =========================================================================
  // 5F. EXERCÍCIOS (CARDIO STRAVA OCR + MUSCULAÇÃO REPDB + PLAYER ATIVO)
  // =========================================================================

  function switchExerciseTab(tab = 'cardio') {
    const valid = ['cardio', 'templates', 'catalog', 'history'];
    const nextTab = valid.includes(tab) ? tab : 'cardio';
    if (UI.activeView === 'exercises' && UI.activeExerciseTab !== nextTab) {
      pushNavHistorySnapshot();
    }
    UI.activeExerciseTab = nextTab;
    $('exerciseSubTabs')?.querySelectorAll('[data-ex-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.exTab === UI.activeExerciseTab);
    });
    $('exTabCardio')?.classList.toggle('hidden', UI.activeExerciseTab !== 'cardio');
    $('exTabTemplates')?.classList.toggle('hidden', UI.activeExerciseTab !== 'templates');
    $('exTabCatalog')?.classList.toggle('hidden', UI.activeExerciseTab !== 'catalog');
    $('exTabHistory')?.classList.toggle('hidden', UI.activeExerciseTab !== 'history');

    if (UI.activeExerciseTab === 'cardio') renderCardioTab();
    else if (UI.activeExerciseTab === 'templates') renderWorkoutTemplatesTab();
    else if (UI.activeExerciseTab === 'catalog') renderExerciseCatalogTab();
    else if (UI.activeExerciseTab === 'history') renderExerciseHistoryTab();
  }

  function renderExercisesView() {
    populateExerciseCatalogFilters();
    switchExerciseTab(UI.activeExerciseTab);
  }

  // --- ANIMAÇÃO SUAVE START <-> PEAK (REPDB) ---
  function startExerciseAnimationLoop() {
    setInterval(() => {
      const inExercises = UI.activeView === 'exercises' || UI.activeView === 'calisthenics';
      const detailOpen = $('exerciseDetailModal') && !$('exerciseDetailModal').classList.contains('hidden');
      if (!inExercises && !detailOpen) return;

      UI.exAnimFrame = UI.exAnimFrame === 0 ? 1 : 0;

      if (inExercises) {
        document.querySelectorAll('#view-exercises [data-has-peak="1"], #view-calisthenics [data-has-peak="1"]').forEach((box) => {
          const img0 = box.querySelector('img[data-pose="0"]');
          const img1 = box.querySelector('img[data-pose="1"]');
          if (img0 && img1) {
            img0.classList.toggle('active', UI.exAnimFrame === 0);
            img1.classList.toggle('active', UI.exAnimFrame === 1);
          }
        });
      }

      if (detailOpen && !UI.exDetailPaused) {
        const imgA = $('exDetailImgA');
        const imgB = $('exDetailImgB');
        if (imgA && imgB && imgB.dataset.hasPeak === '1') {
          imgA.classList.toggle('active', UI.exAnimFrame === 0);
          imgB.classList.toggle('active', UI.exAnimFrame === 1);
          if ($('exDetailPoseBadge')) {
            $('exDetailPoseBadge').textContent = UI.exAnimFrame === 0 ? 'Posição Inicial' : 'Posição Final (Pico)';
          }
        }
      }
    }, 950);
  }

  // --- SUB-ABA 1: CARDIO (STRAVA OCR + ESTEIRA ACSM + GASTO CALÓRICO) ---
  function toggleCardioModalityFields() {
    const mod = $('cardioModality')?.value || 'corrida_ar_livre';
    const isTreadmill = mod === 'esteira';
    $('cardioTreadmillFields')?.classList.toggle('hidden', !isTreadmill);
    const elevGroup = $('cardioElevM')?.closest('.form-group');
    if (elevGroup) elevGroup.classList.toggle('hidden', isTreadmill);
    updateCardioKcalLiveHint();
  }

  let cardioManualOrder = [];

  function handleCardioTriadInput(fieldKey) {
    const map = { dist: $('cardioDistKm'), pace: $('cardioPace'), dur: $('cardioDuration') };
    const el = map[fieldKey];
    if (!el) return;
    el.dataset.autoFilled = '';
    const hasVal = String(el.value || '').trim() !== '';
    cardioManualOrder = cardioManualOrder.filter((k) => k !== fieldKey);
    if (hasVal) {
      cardioManualOrder.push(fieldKey);
      if (cardioManualOrder.length > 2) cardioManualOrder = cardioManualOrder.slice(-2);
    } else {
      // Se o usuário apagou um campo manual, limpa também eventual campo auto-preenchido dependente
      Object.entries(map).forEach(([k, input]) => {
        if (k !== fieldKey && input && input.dataset.autoFilled === '1' && document.activeElement !== input) {
          input.value = '';
          input.dataset.autoFilled = '';
        }
      });
    }
    updateCardioKcalLiveHint();
  }

  function updateCardioKcalLiveHint() {
    const modality = $('cardioModality')?.value || 'corrida_ar_livre';
    const isTreadmill = modality === 'esteira';
    const treadmillActivity = $('cardioTreadmillType')?.value || 'caminhada';
    const inclinePct = Math.min(30, Math.max(0, Number($('cardioInclinePct')?.value) || 0));
    const elev = Number($('cardioElevM')?.value) || 0;

    const distEl = $('cardioDistKm');
    const paceEl = $('cardioPace');
    const durEl = $('cardioDuration');

    const rawDist = Number(String(distEl?.value || '').replace(',', '.')) || 0;
    const rawPace = paceEl?.value.trim() || '';
    const rawDurSec = Exercises ? Exercises.parseDurationToSeconds(durEl?.value) : 0;

    // Cálculo bidirecional automático entre Distância, Ritmo e Tempo (basta preencher quaisquer 2)
    if (window.NutriData?.Calc?.solveCardioTriad) {
      const solved = window.NutriData.Calc.solveCardioTriad({
        distanceKm: rawDist,
        pace: rawPace,
        durationSec: rawDurSec,
        editedOrder: cardioManualOrder
      });
      if (solved.computedField === 'dur' && durEl && document.activeElement !== durEl) {
        durEl.value = solved.durationText;
        durEl.dataset.autoFilled = '1';
      } else if (solved.computedField === 'pace' && paceEl && document.activeElement !== paceEl) {
        paceEl.value = solved.pace;
        paceEl.dataset.autoFilled = '1';
      } else if (solved.computedField === 'dist' && distEl && document.activeElement !== distEl) {
        distEl.value = solved.distanceKm.toFixed(2);
        distEl.dataset.autoFilled = '1';
      }
    }

    const dist = Number(String(distEl?.value || '').replace(',', '.')) || 0;
    const pace = paceEl?.value.trim() || '';
    const durSec = Exercises ? Exercises.parseDurationToSeconds(durEl?.value) : 0;

    const detail = Store.estimateCardioKcalDetail({
      modality,
      treadmillActivity,
      speedKmh: 0,
      inclinePct,
      distanceKm: dist,
      durationSec: durSec,
      pace,
      elevationGainM: elev
    });
    const est = detail.calories;
    const hint = $('cardioKcalHint');
    if (hint) {
      if (est > 0) {
        if (isTreadmill) {
          const durMin = durSec > 0 ? Math.round(durSec / 60) : (dist > 0 && detail.speedKmh > 0 ? Math.round((dist / detail.speedKmh) * 60) : 0);
          const distMeters = dist > 0 ? Math.round(dist * 1000) : (detail.speedKmh > 0 && durSec > 0 ? Math.round((detail.speedKmh * 1000 * (durSec / 60)) / 60) : 0);
          const distText = distMeters > 0 ? ` • distância ${formatNumber(distMeters / 1000, 2)} km (${formatInt(distMeters)} m)` : '';
          const warnHtml = detail.lowReliability && detail.reliabilityWarning
            ? `<div class="small" style="color:#f59e0b;margin-top:4px;">⚠️ ${escapeHtml(detail.reliabilityWarning)}</div>`
            : '';
          hint.innerHTML = `🔥 <strong>Calorias estimadas (Esteira · ACSM ${treadmillActivity === 'corrida' ? 'Corrida' : 'Caminhada'}):</strong> ~<strong>${formatInt(est)} kcal</strong>.<div class="small muted" style="margin-top:2px;">Estimativa calculada considerando peso corporal (${formatNumber(detail.weightKg, 1)} kg), velocidade equiv. (${formatNumber(detail.speedKmh, 1)} km/h), duração (${durMin} min)${distText} e inclinação da esteira (${formatNumber(detail.inclinePct, 1)}%).</div>${warnHtml}`;
        } else {
          hint.innerHTML = `🔥 <strong>Gasto calórico estimado:</strong> ~<strong>${formatInt(est)} kcal</strong> (peso ${formatNumber(detail.weightKg, 1)} kg${dist ? ` • ${formatNumber(dist, 2)} km` : ''}${pace ? ` • ritmo ${escapeHtml(pace)}/km` : ''}${elev ? ` • +${elev} m elevação` : ''}).`;
        }
      } else {
        hint.textContent = isTreadmill
          ? '🔥 Preencha quaisquer dois campos entre distância, ritmo e tempo + inclinação (%) — o terceiro campo e as calorias ACSM são calculados automaticamente.'
          : 'Preencha quaisquer dois campos entre distância, ritmo e tempo — o terceiro e o gasto calórico são calculados automaticamente.';
      }
    }
    if ($('cardioKcal') && document.activeElement !== $('cardioKcal') && $('cardioKcal').dataset.manualEdited !== '1') {
      $('cardioKcal').value = est > 0 ? est : '';
    }
  }

  function resetCardioForm() {
    UI.editingCardioId = null;
    cardioManualOrder = [];
    if ($('cardioEditId')) $('cardioEditId').value = '';
    if ($('cardioSource')) $('cardioSource').value = 'manual';
    if ($('cardioModality')) $('cardioModality').value = 'corrida_ar_livre';
    if ($('cardioTreadmillType')) $('cardioTreadmillType').value = 'caminhada';
    if ($('cardioInclinePct')) $('cardioInclinePct').value = '0';
    if ($('cardioTitle')) $('cardioTitle').value = '';
    if ($('cardioDate')) $('cardioDate').value = UI.activeDate || getTodayISO();
    if ($('cardioTime')) $('cardioTime').value = getCurrentTimeHHMM();
    if ($('cardioDistKm')) { $('cardioDistKm').value = ''; $('cardioDistKm').dataset.autoFilled = ''; }
    if ($('cardioPace')) { $('cardioPace').value = ''; $('cardioPace').dataset.autoFilled = ''; }
    if ($('cardioDuration')) { $('cardioDuration').value = ''; $('cardioDuration').dataset.autoFilled = ''; }
    if ($('cardioElevM')) $('cardioElevM').value = '';
    if ($('cardioKcal')) { $('cardioKcal').value = ''; $('cardioKcal').dataset.manualEdited = ''; }
    if ($('cardioFormTitle')) $('cardioFormTitle').textContent = 'REGISTRAR CARDIO / CORRIDA';
    if ($('saveCardioBtn')) $('saveCardioBtn').innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">save</span><span>Salvar Corrida / Cardio</span>';
    $('cancelCardioEditBtn')?.classList.add('hidden');
    $('cardioOcrPreviewRow')?.classList.add('hidden');
    toggleCardioModalityFields();
  }

  function openEditCardio(id) {
    const item = Store.getCardioSessionsSorted().find((c) => c.id === id);
    if (!item) return;
    UI.editingCardioId = item.id;
    cardioManualOrder = [];
    $('cardioEditId').value = item.id;
    $('cardioSource').value = item.source || 'manual';
    if ($('cardioModality')) $('cardioModality').value = item.modality || 'corrida_ar_livre';
    if ($('cardioTreadmillType')) $('cardioTreadmillType').value = item.treadmillActivity || 'caminhada';
    if ($('cardioInclinePct')) $('cardioInclinePct').value = (item.incline_percentage !== null && item.incline_percentage !== undefined) ? item.incline_percentage : 0;
    $('cardioTitle').value = item.title || '';
    $('cardioDate').value = item.date || getTodayISO();
    $('cardioTime').value = item.time || '07:00';
    $('cardioDistKm').value = item.distanceKm || '';
    $('cardioDistKm').dataset.autoFilled = '';
    $('cardioPace').value = item.pace || '';
    $('cardioPace').dataset.autoFilled = '';
    $('cardioDuration').value = item.durationText || (item.durationSec ? Exercises.formatDurationSec(item.durationSec) : '');
    $('cardioDuration').dataset.autoFilled = '';
    $('cardioElevM').value = item.elevationGainM || '';
    $('cardioKcal').value = item.caloriesKcal || '';
    $('cardioKcal').dataset.manualEdited = item.caloriesKcal ? '1' : '';
    $('cardioFormTitle').textContent = 'EDITAR CORRIDA / CARDIO';
    $('saveCardioBtn').innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">save</span><span>Atualizar Corrida</span>';
    $('cancelCardioEditBtn').classList.remove('hidden');
    toggleCardioModalityFields();
    if (item.caloriesKcal && $('cardioKcal')) $('cardioKcal').value = item.caloriesKcal;
    $('cardioSessionForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function handleCardioScreenshotUpload(file) {
    if (!file || !Exercises) return;
    const previewRow = $('cardioOcrPreviewRow');
    const thumb = $('cardioOcrThumb');
    const titleEl = $('cardioOcrStatusTitle');
    const detailEl = $('cardioOcrStatusDetail');

    const objUrl = URL.createObjectURL(file);
    if (thumb) thumb.src = objUrl;
    previewRow?.classList.remove('hidden');
    if (titleEl) titleEl.textContent = '⏳ Lendo print da corrida (OCR)...';
    if (detailEl) detailEl.textContent = 'Detectando distância, ritmo, tempo e horário...';

    try {
      const parsed = await Exercises.extractCardioFromScreenshot(file, (msg) => {
        if (detailEl) detailEl.textContent = msg;
      });

      if ($('cardioSource')) $('cardioSource').value = 'strava_ocr';
      if (parsed.title && $('cardioTitle')) $('cardioTitle').value = parsed.title;
      if (parsed.date && $('cardioDate')) $('cardioDate').value = parsed.date;
      if (parsed.time && $('cardioTime')) $('cardioTime').value = parsed.time;
      if (parsed.distanceKm !== null && $('cardioDistKm')) $('cardioDistKm').value = parsed.distanceKm;
      if (parsed.pace && $('cardioPace')) $('cardioPace').value = parsed.pace;
      if (parsed.durationText && $('cardioDuration')) $('cardioDuration').value = parsed.durationText;
      if (parsed.elevationGainM !== null && $('cardioElevM')) $('cardioElevM').value = parsed.elevationGainM;
      if (parsed.caloriesKcal !== null && $('cardioKcal')) {
        $('cardioKcal').value = parsed.caloriesKcal;
        $('cardioKcal').dataset.manualEdited = '1';
      } else if ($('cardioKcal')) {
        $('cardioKcal').value = '';
        $('cardioKcal').dataset.manualEdited = '';
      }

      updateCardioKcalLiveHint();

      const foundSummary = [
        parsed.distanceKm ? `${formatNumber(parsed.distanceKm, 2)} km` : null,
        parsed.pace ? `ritmo ${parsed.pace}/km` : null,
        parsed.durationText ? `tempo ${parsed.durationText}` : null,
        parsed.time ? `às ${parsed.time}` : null,
        parsed.elevationGainM !== null ? `+${parsed.elevationGainM} m` : null
      ].filter(Boolean);

      if (foundSummary.length > 0) {
        if (titleEl) titleEl.textContent = '✅ Dados extraídos do print com sucesso!';
        if (detailEl) detailEl.textContent = `Encontrado: ${foundSummary.join(' • ')}. Confira abaixo e clique em Salvar.`;
        showToast('📸 Print lido com sucesso! Confira os campos e salve a corrida.');
      } else {
        if (titleEl) titleEl.textContent = '⚠️ Poucos dados reconhecidos automaticamente';
        if (detailEl) detailEl.textContent = 'Você pode preencher ou ajustar manualmente os campos abaixo.';
        showToast('Print processado — ajuste manualmente os campos se necessário.', 'warn');
      }
    } catch (err) {
      if (titleEl) titleEl.textContent = '❌ Erro ao ler print';
      if (detailEl) detailEl.textContent = err.message || 'Tente outro print mais nítido ou preencha manualmente.';
      showToast(err.message || 'Não foi possível ler o print.', 'error');
    }
  }

  function renderCardioTab() {
    if (!UI.editingCardioId && $('cardioDate') && !$('cardioDate').value) {
      $('cardioDate').value = UI.activeDate || getTodayISO();
      if ($('cardioTime') && !$('cardioTime').value) $('cardioTime').value = getCurrentTimeHHMM();
    }

    const list = Store.getCardioSessionsSorted();
    const totalKm = list.reduce((s, c) => s + (Number(c.distanceKm) || 0), 0);
    const totalKcal = list.reduce((s, c) => s + (Number(c.caloriesKcal) || 0), 0);
    const totalSec = list.reduce((s, c) => s + (Number(c.durationSec) || 0), 0);

    $('cardioKpiCount').textContent = formatInt(list.length);
    $('cardioKpiLastDate').textContent = list.length > 0 ? `Última em ${formatDateBR(list[0].date)}` : 'Nenhum registro ainda';
    $('cardioKpiTotalKm').textContent = `${formatNumber(totalKm, 2)} km`;
    $('cardioKpiTotalKcal').textContent = `${formatInt(totalKcal)} kcal`;
    if (totalKm > 0 && totalSec > 0) {
      const avgSpk = Math.round(totalSec / totalKm);
      $('cardioKpiAvgPace').textContent = `${Math.floor(avgSpk / 60)}:${String(avgSpk % 60).padStart(2, '0')} /km`;
    } else {
      $('cardioKpiAvgPace').textContent = '—';
    }

    $('cardioHistoryCountBadge').textContent = `${list.length} ${list.length === 1 ? 'registro' : 'registros'}`;
    const listWrap = $('cardioHistoryTbody');
    if (list.length === 0) {
      listWrap.innerHTML = '<div class="muted small" style="text-align:center;padding:24px;">Nenhuma corrida registrada ainda. Preencha o formulário ao lado ou grave pelo GPS na aba Corrida!</div>';
    } else {
      listWrap.innerHTML = list.map((c) => {
        const hasRoute = Array.isArray(c.routePoints) && c.routePoints.length >= 2;
        const badgeHtml = c.source === 'strava_ocr'
          ? '<span class="ex-cardio-src-badge">Print</span>'
          : (c.source === 'gps_live' ? '<span class="ex-cardio-src-badge">GPS</span>' : '');
        const metaExtra = c.modality === 'esteira'
          ? ` · Esteira (${formatNumber(c.incline_percentage ?? 0, 0)}% incl.)`
          : (c.elevationGainM ? ` · +${c.elevationGainM} m` : '');
        const distVal = Number(c.distanceKm || 0);
        const distTxt = distVal % 1 === 0 ? `${distVal} km` : `${formatNumber(distVal, 2).replace(/,0$/, '')} km`;
        const durTxt = c.durationText || (c.durationSec ? Exercises.formatDurationSec(c.durationSec) : '—');
        const paceTxt = c.pace ? `${escapeHtml(c.pace)} /km` : '—';
        return `
          <div class="ex-cardio-row">
            <div class="ex-cardio-row-left">
              <div class="ex-cardio-row-title-line">
                <strong class="ex-cardio-row-title" ${hasRoute ? `data-view-route="${c.id}" style="cursor:pointer;"` : ''}>${escapeHtml(c.title || 'Corrida')}</strong>
                ${badgeHtml}
              </div>
              <span class="ex-cardio-row-sub">${formatDateBR(c.date)} às ${escapeHtml(c.time || '—')}${escapeHtml(metaExtra)}</span>
            </div>
            <div class="ex-cardio-row-right">
              <span class="ex-cardio-stat-dist">${escapeHtml(distTxt)}</span>
              <span class="ex-cardio-stat-pace">${paceTxt}</span>
              <span class="ex-cardio-stat-time">${escapeHtml(durTxt)}</span>
              <span class="ex-cardio-kcal-pill">${formatInt(c.caloriesKcal)} kcal</span>
              <button type="button" class="ex-cardio-row-icon edit" data-edit-cardio="${c.id}" aria-label="Editar" title="Editar">
                <span class="material-symbols-outlined" aria-hidden="true">edit</span>
              </button>
              <button type="button" class="ex-cardio-row-icon del" data-del-cardio="${c.id}" aria-label="Excluir" title="Excluir">
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </div>
          </div>
        `;
      }).join('');
    }

    renderCardioPersonalRecords();
    renderRunningHistoryTable();
  }

  function renderRunningView() {
    renderCardioPersonalRecords();
    renderRunningHistoryTable();
    if (window.NutriGpsTracker) {
      updateGpsLiveUI(window.NutriGpsTracker.getSnapshot());
      if (window.NutriGpsTracker.isActive()) {
        window.NutriGpsTracker.ensureLiveMap('gpsLiveMap');
      }
    }
  }

  function buildMiniRouteSvg(routePoints) {
    if (!Array.isArray(routePoints) || routePoints.length < 2) return '';
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const pt of routePoints) {
      if (pt[0] < minLat) minLat = pt[0];
      if (pt[0] > maxLat) maxLat = pt[0];
      if (pt[1] < minLng) minLng = pt[1];
      if (pt[1] > maxLng) maxLng = pt[1];
    }
    const spanLat = Math.max(0.0004, maxLat - minLat);
    const spanLng = Math.max(0.0004, maxLng - minLng);
    const W = 360, H = 132, pad = 18;
    const scale = Math.min((W - pad * 2) / spanLng, (H - pad * 2) / spanLat);
    const ox = (W - spanLng * scale) / 2;
    const oy = (H - spanLat * scale) / 2;
    const coords = routePoints.map((pt) => {
      const x = ox + (pt[1] - minLng) * scale;
      const y = H - (oy + (pt[0] - minLat) * scale);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const first = coords[0].split(',');
    const last = coords[coords.length - 1].split(',');
    return `
      <svg viewBox="0 0 ${W} ${H}" class="run-feed-svg" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <defs>
          <pattern id="runGrid" width="36" height="36" patternUnits="userSpaceOnUse">
            <path d="M 36 0 L 0 0 0 36" fill="none" stroke="rgba(148,163,184,0.12)" stroke-width="1"/>
          </pattern>
        </defs>
        <rect width="${W}" height="${H}" fill="url(#runGrid)"/>
        <polyline fill="none" stroke="#A3E635" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" points="${coords.join(' ')}"/>
        <circle cx="${first[0]}" cy="${first[1]}" r="4.5" fill="#A3E635" stroke="#1A2E05" stroke-width="1.5"/>
        <circle cx="${last[0]}" cy="${last[1]}" r="4.5" fill="#22D3EE" stroke="#083344" stroke-width="1.5"/>
      </svg>
    `;
  }

  function renderRunningHistoryTable() {
    const feed = $('runningFeedList');
    const badge = $('runningHistoryCountBadge');
    if (!feed) return;
    const list = Store.getCardioSessionsSorted();
    if (badge) badge.textContent = `${list.length} ${list.length === 1 ? 'registro' : 'registros'}`;
    if (list.length === 0) {
      feed.innerHTML = '<p class="muted small" style="text-align:center;padding:24px;">Nenhuma corrida registrada ainda. Clique em "INICIAR EXERCÍCIO" acima para gravar sua primeira corrida!</p>';
      return;
    }

    const userName = Store.state?.profile?.name || 'Atleta NutriTrack';
    const initials = userName.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('') || 'NT';
    const todayIso = getTodayISO();

    feed.innerHTML = list.map((c) => {
      const hasRoute = Array.isArray(c.routePoints) && c.routePoints.length >= 2;
      const dateLabel = c.date === todayIso ? 'Hoje' : formatDateBR(c.date);
      const timeLabel = c.time ? ` às ${escapeHtml(c.time)}` : '';
      const modMeta = c.modality === 'esteira'
        ? `Esteira (${formatNumber(c.incline_percentage ?? 0, 1)}% incl.)`
        : (c.modality === 'bicicleta' ? 'Bicicleta' : (c.modality === 'caminhada_ar_livre' ? 'Caminhada' : 'Corrida'));
      const durText = c.durationText || (c.durationSec ? Exercises.formatDurationSec(c.durationSec) : '—');
      const paceText = c.pace ? `${escapeHtml(c.pace)} /km` : '—';

      return `
        <article class="run-feed-card" data-run-card-id="${escapeHtml(c.id)}">
          <div class="run-feed-head">
            <div class="run-feed-user">
              <span class="run-feed-avatar">${escapeHtml(initials)}</span>
              <div style="min-width:0;">
                <strong class="run-feed-username">${escapeHtml(userName)}</strong>
                <div class="small muted">${dateLabel}${timeLabel}${c.locationName ? ` · ${escapeHtml(c.locationName)}` : ' · NutriTrack App'}</div>
                <div class="small run-feed-mod">
                  <span class="material-symbols-outlined" style="font-size:14px;" aria-hidden="true">${c.modality === 'bicicleta' ? 'directions_bike' : (c.modality === 'caminhada_ar_livre' ? 'directions_walk' : 'directions_run')}</span>
                  <span>${escapeHtml(modMeta)} · ${formatInt(c.caloriesKcal)} kcal</span>
                </div>
              </div>
            </div>
            <span class="badge badge-accent">${formatInt(c.caloriesKcal)} kcal</span>
          </div>

          <h3 class="run-feed-title" data-view-route="${c.id}" style="cursor:pointer;">${escapeHtml(c.title || 'Corrida')}</h3>

          ${c.photoDataUrl ? `<img src="${c.photoDataUrl}" alt="Foto da corrida" class="run-detail-photo mb-10" data-view-route="${c.id}" style="cursor:pointer;max-height:180px;" />` : ''}

          <div class="run-feed-metrics">
            <div class="run-feed-metric-box">
              <span class="small muted">Distância</span>
              <strong>${formatNumber(c.distanceKm, 2)} km</strong>
            </div>
            <div class="run-feed-metric-box">
              <span class="small muted">Tempo</span>
              <strong>${escapeHtml(durText)}</strong>
            </div>
            <div class="run-feed-metric-box">
              <span class="small muted">${c.elevationGainM ? 'Elevação' : 'Ritmo'}</span>
              <strong>${c.elevationGainM ? `${c.elevationGainM} m` : paceText}</strong>
            </div>
          </div>

          ${hasRoute ? `
            <div class="run-feed-map-preview" data-view-route="${c.id}" role="button" tabindex="0" title="Toque para abrir o mapa interativo e parciais">
              ${buildMiniRouteSvg(c.routePoints)}
              <span class="run-feed-map-pill">🗺️ Ver mapa completo</span>
            </div>
          ` : ''}

          <div class="run-feed-footer">
            ${hasRoute
              ? `<button type="button" class="run-feed-action" data-view-route="${c.id}"><span class="material-symbols-outlined" aria-hidden="true">map</span><span>Mapa</span></button>`
              : `<span class="run-feed-action muted" style="cursor:default;"><span class="material-symbols-outlined" aria-hidden="true">speed</span><span>${paceText}</span></span>`
            }
            <button type="button" class="run-feed-action" data-share-cardio="${c.id}"><span class="material-symbols-outlined" aria-hidden="true">share</span><span>Compartilhar</span></button>
            <button type="button" class="run-feed-action danger" data-del-cardio="${c.id}"><span class="material-symbols-outlined" aria-hidden="true">delete</span><span>Excluir</span></button>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderCardioPersonalRecords() {
    const grid = $('cardioPrGrid');
    if (!grid) return;
    const { bestByKm, longest } = Store.getCardioPersonalRecords();
    const fmtClock = (sec) => (window.NutriGpsTracker ? window.NutriGpsTracker.formatClock(sec) : Exercises.formatDurationSec(sec));
    const fmtPace = (sec) => (window.NutriGpsTracker ? window.NutriGpsTracker.formatPaceSec(sec) : '—');
    const blocks = [1, 3, 5, 10].map((k) => {
      const pr = bestByKm[k];
      const clickAttrs = pr?.id
        ? `data-pr-session-id="${escapeHtml(pr.id)}" role="button" tabindex="0" title="Ir para a atividade: ${escapeHtml(pr.title || 'Corrida')} (${formatDateBR(pr.date)})"`
        : '';
      return `
        <div class="gps-pr-box${pr?.id ? ' is-clickable' : ''}" ${clickAttrs}>
          <span class="small muted">Melhor ${k} km</span>
          <strong>${pr ? fmtClock(pr.seconds) : '—'}</strong>
          <small class="muted">${pr ? `${fmtPace(pr.paceSec)} /km · ${formatDateBR(pr.date).slice(0, 5)}` : 'Sem marca ainda'}</small>
        </div>
      `;
    });
    const longestAttrs = longest?.id
      ? `data-pr-session-id="${escapeHtml(longest.id)}" role="button" tabindex="0" title="Ir para a atividade: ${escapeHtml(longest.title || 'Corrida')} (${formatDateBR(longest.date)})"`
      : '';
    blocks.push(`
      <div class="gps-pr-box gps-pr-longest${longest?.id ? ' is-clickable' : ''}" ${longestAttrs}>
        <div>
          <span class="small muted">Maior Distância</span>
          <strong>${longest ? `${formatNumber(longest.distanceKm, 2)} km` : '—'}</strong>
          <small class="muted">${longest ? `${longest.pace}/km · ${formatDateBR(longest.date).slice(0, 5)}` : 'Sem marca ainda'}</small>
        </div>
        <span class="material-symbols-outlined gps-pr-longest-icon" aria-hidden="true">route</span>
      </div>
    `);
    grid.innerHTML = blocks.join('');
  }

  function jumpToCardioSession(sessionId) {
    if (!sessionId) return;
    const feedCard = document.querySelector(`#runningFeedList [data-run-card-id="${CSS.escape(sessionId)}"]`);
    if (feedCard) {
      feedCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      feedCard.classList.remove('run-feed-card-highlight');
      void feedCard.offsetWidth;
      feedCard.classList.add('run-feed-card-highlight');
      setTimeout(() => feedCard.classList.remove('run-feed-card-highlight'), 2200);
      return;
    }
    openCardioRouteModal(sessionId);
  }

  function updateGpsLiveUI(snap) {
    if (!snap) return;
    const badge = $('gpsLiveStatusBadge');
    const hint = $('gpsLiveHint');
    const idleCard = $('gpsIdleCard');
    const wrap = $('gpsLiveTelemetryWrap');
    const minBanner = $('gpsMinimizedBanner');
    const pauseBtn = $('gpsPauseBtn');
    const pausedRow = $('gpsPausedActionsRow');
    const headBar = $('gpsTelemetryHead');
    const modLabelEl = $('gpsLiveModLabel');
    const modSel = $('gpsModalitySelect');

    if (idleCard) idleCard.classList.toggle('hidden', snap.active && !UI.gpsCockpitMinimized);
    if (wrap) wrap.classList.toggle('hidden', !snap.active || Boolean(UI.gpsCockpitMinimized));
    if (minBanner) minBanner.classList.toggle('hidden', !snap.active || !UI.gpsCockpitMinimized);

    if (UI.activeView === 'running' && $('pageSubtitle')) {
      $('pageSubtitle').textContent = '';
      $('pageSubtitle').classList.add('hidden');
    }

    const isPaused = Boolean(snap.paused || snap.autoPaused);
    if (pauseBtn) pauseBtn.classList.toggle('hidden', isPaused);
    if (pausedRow) pausedRow.classList.toggle('hidden', !isPaused);
    if (modSel) modSel.disabled = snap.active;

    const modNames = {
      corrida_ar_livre: 'Corrida',
      caminhada_ar_livre: 'Caminhada',
      bicicleta: 'Pedalada'
    };
    if (headBar) headBar.classList.toggle('is-paused', isPaused);
    if (modLabelEl) {
      modLabelEl.textContent = isPaused
        ? (snap.autoPaused ? 'Pausa automática' : 'Parado')
        : (modNames[snap.modality] || 'Corrida');
    }
    if ($('gpsPaceLabel')) {
      $('gpsPaceLabel').textContent = isPaused ? 'Ritmo médio (/km)' : 'Média parcial (/km)';
    }
    if ($('gpsCompassDir')) $('gpsCompassDir').textContent = snap.cardinal || 'N';
    if ($('gps3dToggleBtn')) $('gps3dToggleBtn').classList.toggle('active', Boolean(snap.is3d));

    if (badge) {
      if (!snap.active) {
        badge.textContent = 'Pronto';
        badge.className = 'badge badge-neutral';
      } else if (isPaused) {
        badge.textContent = 'PARADO';
        badge.className = 'badge badge-warn';
      } else {
        badge.textContent = 'AO VIVO';
        badge.className = 'badge badge-accent';
      }
    }
    if (hint && snap.active) {
      const acc = snap.accuracyMeters ? `GPS ±${snap.accuracyMeters} m` : 'Buscando sinal GPS...';
      const modeTag = snap.nativeBgGpsActive
        ? ' · 2º plano ativo'
        : (snap.wakeLockActive ? ' · Tela ativa' : '');
      hint.textContent = `${acc}${modeTag}`;
    }

    if (!snap.active) return;
    const distFmt = formatNumber(snap.distanceKm, 2);
    if ($('gpsLiveDist')) $('gpsLiveDist').textContent = distFmt;
    if ($('gpsLiveClock')) $('gpsLiveClock').textContent = snap.elapsedText;
    if ($('gpsLiveAvgPace')) $('gpsLiveAvgPace').textContent = snap.avgPace !== '—' ? snap.avgPace : '—';
    if ($('gpsLiveExtra')) $('gpsLiveExtra').textContent = `Pace atual ${snap.instantPace !== '—' ? `${snap.instantPace}/km` : '—'} · +${snap.elevationGainM} m · ${formatInt(snap.estKcal)} kcal`;
    if ($('gpsMinimizedText')) $('gpsMinimizedText').textContent = `${distFmt} km · ${snap.elapsedText} · ${isPaused ? 'Parado' : 'Gravando'}`;
    if ($('gpsPocketDist')) $('gpsPocketDist').textContent = `${distFmt} km`;
    if ($('gpsPocketSub')) $('gpsPocketSub').textContent = `${snap.elapsedText} · Pace ${snap.avgPace !== '—' ? `${snap.avgPace}/km` : '—'}`;

    const splitsWrap = $('gpsLiveSplitsWrap');
    const splitsList = $('gpsLiveSplitsList');
    if (splitsWrap && splitsList) {
      if (snap.splits.length > 0) {
        splitsWrap.classList.remove('hidden');
        splitsList.innerHTML = snap.splits.map((sp) => `
          <span class="gps-split-pill"><strong>Km ${sp.km}</strong> ${escapeHtml(sp.pace)}/km${sp.elevGainM ? ` · +${sp.elevGainM}m` : ''}</span>
        `).join('');
      } else {
        splitsWrap.classList.add('hidden');
      }
    }
  }

  function buildLocalRunIntelligence(item) {
    const all = Store.getCardioSessionsSorted().filter((c) => c.id !== item.id && Number(c.distanceKm) > 0);
    const recent = all.slice(0, 10);
    const dist = Number(item.distanceKm) || 0;
    const durMin = Math.round((Number(item.durationSec) || 0) / 60);
    const avgDist = recent.length > 0 ? recent.reduce((s, c) => s + Number(c.distanceKm || 0), 0) / recent.length : 0;

    const parts = [];
    if (dist < 1) {
      parts.push(`Sessão curta (${formatNumber(dist, 2)} km em ${item.durationText || `${durMin} min`}) — ótima para ativação ou teste de ritmo.`);
    } else if (avgDist > 0 && dist >= avgDist * 1.15) {
      parts.push(`Volume acima da sua média recente (${formatNumber(avgDist, 2)} km), mostrando evolução na resistência aeróbica.`);
    } else if (avgDist > 0 && dist <= avgDist * 0.75) {
      parts.push(`Treino mais curto em zona de recuperação em relação à sua média recente de ${formatNumber(avgDist, 2)} km.`);
    } else {
      parts.push(`Ritmo consistente${item.pace ? ` (${item.pace} /km)` : ''} mantendo a regularidade do seu histórico recente.`);
    }
    if (item.elevationGainM >= 30) {
      parts.push(`Desnível positivo relevante (+${item.elevationGainM} m), exigindo mais potência de pernas.`);
    }
    if (item.rpe >= 8) {
      parts.push(`Esforço percebido alto (RPE ${item.rpe}/10): priorize proteína, carboidratos e hidratação hoje.`);
    } else {
      parts.push(`Gasto estimado de ${formatInt(item.caloriesKcal)} kcal já contabilizado no seu Dashboard.`);
    }
    return parts.join(' ');
  }

  function openCardioRouteModal(sessionId) {
    const item = Store.getCardioSessionsSorted().find((c) => c.id === sessionId);
    if (!item) return;
    const modal = $('cardioRouteModal');
    if (!modal) return;
    UI.viewingRouteSessionId = item.id;

    const userName = Store.state.profile?.name || 'Atleta';
    const initials = userName.trim().split(/\s+/).slice(0, 2).map((p) => p[0] || '').join('').toUpperCase() || 'NT';
    if ($('cardioDetailAvatar')) $('cardioDetailAvatar').textContent = initials;
    if ($('cardioDetailAthleteName')) $('cardioDetailAthleteName').textContent = userName;

    const dateLabel = item.date === getTodayISO() ? 'Hoje' : formatDateBR(item.date);
    const locPart = item.locationName ? ` · ${item.locationName}` : '';
    const tempPart = Number.isFinite(Number(item.weatherTempC)) ? ` · ${item.weatherTempC} °C` : '';
    $('cardioRouteModalSub').textContent = `${dateLabel} às ${item.time || '—'}${locPart}${tempPart}`;
    $('cardioRouteModalTitle').textContent = item.title || 'Corrida';

    const descEl = $('cardioDetailDescription');
    if (descEl) {
      if (item.description) {
        descEl.textContent = item.description;
        descEl.classList.remove('hidden');
      } else {
        descEl.classList.add('hidden');
      }
    }

    const gearList = Store.getRunningGear ? Store.getRunningGear() : [];
    const usedGear = item.gearId ? gearList.find((g) => g.id === item.gearId) : null;
    const badges = [];
    if (item.activityTag) badges.push(`<span class="badge badge-accent">🏷️ ${escapeHtml(item.activityTag)}</span>`);
    if (item.rpe) badges.push(`<span class="badge badge-neutral">💪 Esforço ${item.rpe}/10</span>`);
    if (usedGear) badges.push(`<span class="badge badge-neutral">👟 ${escapeHtml(usedGear.name)} (${formatNumber(usedGear.totalKm, 1)} km)</span>`);
    if (item.hideStartEnd) badges.push(`<span class="badge badge-neutral">🔒 Início/fim ocultos</span>`);
    if ($('cardioDetailBadgesRow')) $('cardioDetailBadgesRow').innerHTML = badges.join('');

    const photoWrap = $('cardioDetailPhotoWrap');
    const photoImg = $('cardioDetailPhotoImg');
    if (photoWrap && photoImg) {
      if (item.photoDataUrl) {
        photoImg.src = item.photoDataUrl;
        photoWrap.classList.remove('hidden');
      } else {
        photoWrap.classList.add('hidden');
      }
    }

    const yearSummary = Store.getCardioYearSummary ? Store.getCardioYearSummary(Number(String(item.date || '').slice(0, 4)) || new Date().getFullYear()) : null;
    if ($('cardioYearHighlightBanner') && yearSummary) {
      $('cardioYearHighlightBanner').innerHTML = `
        <span style="font-size:20px;">🏆</span>
        <div>
          <strong>Adicionada ao seu Ano Esportivo ${yearSummary.year}</strong>
          <div class="small muted">${yearSummary.count} atividade(s) · ${formatNumber(yearSummary.totalKm, 2)} km acumulados</div>
        </div>
      `;
    }

    const durMov = item.durationText || Exercises.formatDurationSec(item.durationSec || 0);
    const maxElevTxt = Number.isFinite(Number(item.maxElevationM)) ? `${item.maxElevationM} m` : '—';
    $('cardioRouteDetailStats').innerHTML = `
      <div class="run-detail-metric-item"><span>Distância</span><strong>${formatNumber(item.distanceKm, 2)} km</strong></div>
      <div class="run-detail-metric-item"><span>Ritmo médio</span><strong>${item.pace ? `${escapeHtml(item.pace)} /km` : '—'}</strong></div>
      <div class="run-detail-metric-item"><span>Tempo de movimentação</span><strong>${escapeHtml(durMov)}</strong></div>
      <div class="run-detail-metric-item"><span>Ganho de elevação</span><strong>+${item.elevationGainM || 0} m</strong></div>
      <div class="run-detail-metric-item"><span>Elevação máxima</span><strong>${escapeHtml(maxElevTxt)}</strong></div>
      <div class="run-detail-metric-item"><span>Calorias</span><strong>${formatInt(item.caloriesKcal)} kcal</strong></div>
    `;

    if ($('cardioAiIntelText')) {
      $('cardioAiIntelText').textContent = buildLocalRunIntelligence(item);
    }

    const privWrap = $('cardioDetailPrivateNotesWrap');
    const privText = $('cardioDetailPrivateNotesText');
    if (privWrap && privText) {
      if (item.privateNotes) {
        privText.textContent = item.privateNotes;
        privWrap.classList.remove('hidden');
      } else {
        privWrap.classList.add('hidden');
      }
    }

    const splits = Array.isArray(item.splits) ? item.splits : [];
    $('cardioRouteDetailSplits').innerHTML = splits.length > 0
      ? `<span class="eyebrow">Parciais por quilômetro (Splits)</span><div class="gps-splits-row mt-4">${splits.map((sp) => `<span class="gps-split-pill"><strong>Km ${sp.km}</strong> ${escapeHtml(sp.pace)}/km${sp.elevGainM ? ` · +${sp.elevGainM}m` : ''}</span>`).join('')}</div>`
      : '';

    const hasPts = Array.isArray(item.routePoints) && item.routePoints.length >= 2;
    if ($('cardioReplayRouteBtn')) $('cardioReplayRouteBtn').classList.toggle('hidden', !hasPts);

    modal.classList.remove('hidden');
    if (window.NutriGpsTracker) {
      window.NutriGpsTracker.renderSavedRouteMap('cardioRouteDetailMap', item.routePoints || [], {
        mapStyle: item.mapStyle || 'standard',
        hideStartEnd: Boolean(item.hideStartEnd)
      });
    }
  }

  function renderRunGearModalList() {
    const gear = Store.getRunningGear ? Store.getRunningGear() : [];
    const hint = $('runGearSummaryHint');
    if (hint) {
      hint.textContent = gear.length > 0 ? `${gear.length} tênis cadastrado(s)` : 'Acompanhe a km dos seus tênis';
    }
    const sel = $('gpsFinishGearSelect');
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = `<option value="">👟 Nenhum tênis selecionado</option>` + gear.map((g) => `
        <option value="${escapeHtml(g.id)}">👟 ${escapeHtml(g.name)} (${formatNumber(g.totalKm, 1)} / ${g.maxKm} km)</option>
      `).join('');
      if (prev) sel.value = prev;
    }
    const listEl = $('runGearList');
    if (!listEl) return;
    if (gear.length === 0) {
      listEl.innerHTML = '<p class="small muted">Nenhum tênis cadastrado ainda. Adicione o seu acima para acompanhar a quilometragem.</p>';
      return;
    }
    listEl.innerHTML = gear.map((g) => {
      const pct = Math.min(100, Math.round((g.totalKm / Math.max(1, g.maxKm)) * 100));
      const cls = pct >= 90 ? 'danger' : (pct >= 70 ? 'warn' : '');
      return `
        <div class="run-gear-item">
          <div class="run-gear-item-top">
            <div>
              <strong>👟 ${escapeHtml(g.name)}</strong>
              <div class="small muted">${formatNumber(g.totalKm, 1)} km de ${g.maxKm} km (${pct}%)</div>
            </div>
            <button type="button" class="icon-btn" data-del-gear="${escapeHtml(g.id)}" title="Excluir tênis">🗑️</button>
          </div>
          <div class="run-gear-bar"><div class="run-gear-bar-fill ${cls}" style="width:${pct}%"></div></div>
        </div>
      `;
    }).join('');
  }

  function openStickerStudio(sessionId) {
    const item = Store.getCardioSessionsSorted().find((c) => c.id === sessionId);
    if (!item || !window.NutriRunStickers) return;
    UI.stickerSessionId = item.id;
    UI.selectedStickerId = window.NutriRunStickers.TEMPLATES[0].id;
    const grid = $('runStickerGrid');
    const modal = $('runStickerStudioModal');
    if (!grid || !modal) return;

    grid.innerHTML = window.NutriRunStickers.TEMPLATES.map((tpl, idx) => {
      const thumbUrl = window.NutriRunStickers.renderStickerDataUrl(tpl.id, item, 360, 640);
      return `
        <button type="button" class="run-sticker-tile ${idx === 0 ? 'selected' : ''}" data-pick-sticker="${escapeHtml(tpl.id)}">
          ${tpl.badge ? `<span class="run-sticker-tile-badge">${escapeHtml(tpl.badge)}</span>` : ''}
          <span class="run-sticker-tile-check">✓</span>
          <img src="${thumbUrl}" alt="${escapeHtml(tpl.name)}" loading="lazy" />
          <span class="run-sticker-tile-name">${escapeHtml(tpl.name)}</span>
        </button>
      `;
    }).join('');
    modal.classList.remove('hidden');
  }

  function showRunCelebration(session, onDone) {
    const overlay = $('runCelebrateOverlay');
    if (!overlay) {
      if (onDone) onDone();
      return;
    }
    if ($('runCelebrateSub')) {
      $('runCelebrateSub').textContent = `${session.title || 'Corrida'} · ${formatNumber(session.distanceKm, 2)} km`;
    }
    overlay.classList.remove('hidden');
    setTimeout(() => {
      overlay.classList.add('hidden');
      if (onDone) onDone();
    }, 1450);
  }

  // --- SUB-ABA 2: MEUS TREINOS (PERSONALIZAR + PLAYER ATIVO) ---
  function renderTemplateDraftList() {
    const wrap = $('tplDraftExercisesList');
    if (!wrap) return;
    if (UI.draftTemplateExercises.length === 0) {
      wrap.innerHTML = '<div class="wt-draft-empty">Nenhum exercício adicionado ainda. Use a busca acima para montar seu treino.</div>';
      return;
    }
    wrap.innerHTML = UI.draftTemplateExercises.map((ex, idx) => `
      <div class="tpl-ex-draft-row">
        <div style="min-width:0;flex:1 1 180px;">
          <strong>${idx + 1}. ${escapeHtml(ex.namePt)}</strong>
          <div class="small muted">${escapeHtml(ex.group)}</div>
        </div>
        <div class="tpl-ex-draft-controls">
          <label class="small muted">Séries</label>
          <input type="number" class="input" min="1" max="15" value="${ex.targetSets}" data-tpl-draft-field="targetSets" data-tpl-draft-idx="${idx}" />
          <label class="small muted">Reps</label>
          <input type="text" class="input" value="${escapeHtml(ex.targetReps)}" data-tpl-draft-field="targetReps" data-tpl-draft-idx="${idx}" />
          <label class="small muted">Desc.(s)</label>
          <input type="number" class="input" min="15" max="300" step="5" value="${ex.restSec}" data-tpl-draft-field="restSec" data-tpl-draft-idx="${idx}" />
          <button type="button" class="icon-btn" data-tpl-draft-up="${idx}" title="Subir">↑</button>
          <button type="button" class="icon-btn" data-tpl-draft-del="${idx}" title="Remover">✕</button>
        </div>
      </div>
    `).join('');
  }

  function addExerciseToDraftTemplate(exId) {
    if (!Exercises) return;
    const ex = Exercises.getExerciseById(exId);
    if (!ex) return;
    const defaultRest = Number($('tplDefaultRest')?.value) || 90;
    UI.draftTemplateExercises.push({
      exerciseId: ex.id,
      namePt: ex.namePt,
      group: ex.group,
      targetSets: 3,
      targetReps: '10-12',
      restSec: defaultRest
    });
    renderTemplateDraftList();
    if ($('tplExerciseSearch')) $('tplExerciseSearch').value = '';
    $('tplExerciseSuggestions')?.classList.add('hidden');
  }

  function resetTemplateBuilder() {
    UI.editingTemplateId = null;
    UI.draftTemplateExercises = [];
    if ($('tplEditId')) $('tplEditId').value = '';
    if ($('tplName')) $('tplName').value = '';
    if ($('tplDesc')) $('tplDesc').value = '';
    if ($('tplDefaultRest')) $('tplDefaultRest').value = '90';
    if ($('tplBuilderTitle')) $('tplBuilderTitle').textContent = 'CRIAR TREINO PERSONALIZADO';
    if ($('saveTplBtn')) $('saveTplBtn').innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">save</span><span>Salvar Treino Personalizado</span>';
    $('cancelTplEditBtn')?.classList.add('hidden');
    renderTemplateDraftList();
  }

  function openEditTemplate(id) {
    const tpl = Store.getWorkoutTemplates().find((t) => t.id === id);
    if (!tpl) return;
    UI.editingTemplateId = tpl.id;
    UI.draftTemplateExercises = tpl.exercises.map((e) => ({ ...e }));
    $('tplEditId').value = tpl.id;
    $('tplName').value = tpl.name;
    $('tplDesc').value = tpl.description || '';
    $('tplDefaultRest').value = tpl.defaultRestSec || 90;
    $('tplBuilderTitle').textContent = `EDITAR: ${tpl.name}`;
    $('saveTplBtn').innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">save</span><span>Atualizar Treino</span>';
    $('cancelTplEditBtn').classList.remove('hidden');
    renderTemplateDraftList();
    $('workoutBuilderCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderWorkoutTemplatesTab() {
    const templates = Store.getWorkoutTemplates();
    if ($('workoutTemplatesCount')) $('workoutTemplatesCount').textContent = String(templates.length);
    const grid = $('workoutTemplatesGrid');
    if (grid) {
      if (templates.length === 0) {
        grid.innerHTML = `<div class="wt-draft-empty" style="grid-column:1/-1;">Você ainda não criou nenhum treino personalizado. Monte sua ficha abaixo (ex.: <strong>Treino A — Peito e Tríceps</strong>) para chegar na academia e só clicar em <strong>Iniciar Treino</strong>!</div>`;
      } else {
        grid.innerHTML = templates.map((t) => `
          <article class="wt-card">
            <div class="wt-card-body">
              <div class="wt-card-head">
                <div style="min-width:0;">
                  <h3 class="wt-card-title">${escapeHtml(t.name)}</h3>
                  ${t.description ? `<div class="small muted">${escapeHtml(t.description)}</div>` : ''}
                </div>
                <span class="wt-count-pill">${t.exercises.length} exerc.</span>
              </div>
              <ul class="wt-ex-list">
                ${t.exercises.slice(0, 6).map((e) => `
                  <li>
                    <span class="wt-ex-name">${escapeHtml(e.namePt)}</span>
                    <span class="wt-ex-sets">${e.targetSets}×${escapeHtml(e.targetReps)}</span>
                  </li>
                `).join('')}
                ${t.exercises.length > 6 ? `<li class="wt-ex-more">+ ${t.exercises.length - 6} exercícios...</li>` : ''}
              </ul>
            </div>
            <div class="wt-card-actions">
              <button type="button" class="btn btn-primary wt-start-btn" data-start-tpl="${t.id}">
                <span class="material-symbols-outlined" aria-hidden="true">play_arrow</span>
                <span>Iniciar Treino</span>
              </button>
              <button type="button" class="wt-icon-btn edit" data-edit-tpl="${t.id}" aria-label="Editar ${escapeHtml(t.name)}" title="Editar treino">
                <span class="material-symbols-outlined" aria-hidden="true">edit</span>
              </button>
              <button type="button" class="wt-icon-btn del" data-del-tpl="${t.id}" aria-label="Excluir ${escapeHtml(t.name)}" title="Excluir treino">
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </div>
          </article>
        `).join('');
      }
    }
    renderTemplateDraftList();
    renderActiveWorkoutRunner();
  }

  // --- PLAYER DE TREINO ATIVO (CARGAS, REPS, SÉRIES E CRONÔMETRO DE DESCANSO) ---
  const ACTIVE_WORKOUT_STORAGE_KEY = 'nutritrack_active_workout_v1';

  function persistActiveWorkout() {
    try {
      if (!UI.activeWorkout) {
        global.localStorage.removeItem(ACTIVE_WORKOUT_STORAGE_KEY);
        return;
      }
      const payload = {
        activeWorkout: UI.activeWorkout,
        restEndAtMs: UI.restEndAtMs || null,
        notes: $('activeWorkoutNotes')?.value ?? UI.activeWorkout.notes ?? ''
      };
      UI.activeWorkout.notes = payload.notes;
      global.localStorage.setItem(ACTIVE_WORKOUT_STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      console.warn('Falha ao persistir treino ativo:', e);
    }
  }

  function clearPersistedActiveWorkout() {
    try {
      global.localStorage.removeItem(ACTIVE_WORKOUT_STORAGE_KEY);
    } catch (e) {}
  }

  function updateActiveWorkoutGlobalBanner() {
    const bar = $('activeWorkoutGlobalBar');
    if (!bar) return;
    if (!UI.activeWorkout) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    if ($('awGlobalTitle')) {
      $('awGlobalTitle').textContent = `Treino ativo: ${UI.activeWorkout.templateName}`;
    }
    if ($('awGlobalClock')) {
      const sec = Math.max(0, Math.floor((Date.now() - UI.activeWorkout.startedAtMs) / 1000));
      $('awGlobalClock').textContent = Exercises.formatDurationSec(sec);
    }
  }

  function restorePersistedActiveWorkout() {
    try {
      const raw = global.localStorage.getItem(ACTIVE_WORKOUT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.activeWorkout || !parsed.activeWorkout.startedAtMs) return;

      UI.activeWorkout = parsed.activeWorkout;
      if ($('activeWorkoutNotes') && typeof parsed.notes === 'string') {
        $('activeWorkoutNotes').value = parsed.notes;
      }
      if (UI.activeWorkoutClockId) clearInterval(UI.activeWorkoutClockId);
      UI.activeWorkoutClockId = setInterval(updateActiveWorkoutClock, 1000);
      updateActiveWorkoutClock();
      updateActiveWorkoutGlobalBanner();

      // Restaura timer de descanso se ainda houver tempo restante
      if (parsed.restEndAtMs && Number(parsed.restEndAtMs) > Date.now()) {
        const secsLeft = Math.ceil((Number(parsed.restEndAtMs) - Date.now()) / 1000);
        if (secsLeft > 0) startRestTimer(secsLeft, Number(parsed.restEndAtMs));
      }
    } catch (e) {
      console.warn('Não foi possível restaurar treino ativo:', e);
    }
  }

  function startWorkoutFromTemplate(tplId) {
    const tpl = Store.getWorkoutTemplates().find((t) => t.id === tplId);
    if (!tpl) return;

    if (UI.activeWorkout) {
      if (!confirm(`Você já tem "${UI.activeWorkout.templateName}" em andamento. Deseja substituí-lo por "${tpl.name}"?`)) {
        $('activeWorkoutRunnerCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }

    UI.activeWorkout = {
      templateId: tpl.id,
      templateName: tpl.name,
      startedAtMs: Date.now(),
      notes: '',
      exercises: tpl.exercises.map((ex) => {
        const hist = Store.getExerciseLoadHistory(ex.exerciseId);
        const lastSets = hist.lastEntry?.sets || [];
        const defaultRepsNum = parseInt(String(ex.targetReps || '10'), 10) || 10;
        const sets = [];
        for (let i = 0; i < (ex.targetSets || 3); i++) {
          const prevSet = lastSets[i] || lastSets[lastSets.length - 1] || null;
          sets.push({
            weightKg: prevSet ? prevSet.weightKg : '',
            reps: prevSet ? prevSet.reps : defaultRepsNum,
            done: false
          });
        }
        return {
          exerciseId: ex.exerciseId,
          namePt: ex.namePt,
          group: ex.group,
          targetReps: ex.targetReps || '10-12',
          restSec: ex.restSec || tpl.defaultRestSec || 90,
          sets
        };
      })
    };

    if ($('activeWorkoutNotes')) $('activeWorkoutNotes').value = '';
    if (UI.activeWorkoutClockId) clearInterval(UI.activeWorkoutClockId);
    UI.activeWorkoutClockId = setInterval(updateActiveWorkoutClock, 1000);
    persistActiveWorkout();
    updateActiveWorkoutGlobalBanner();
    renderActiveWorkoutRunner();
    $('activeWorkoutRunnerCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    showToast(`🏋️ ${tpl.name} iniciado! O tempo continua rodando mesmo se atualizar a tela.`);
  }

  function updateActiveWorkoutClock() {
    if (!UI.activeWorkout) return;
    const sec = Math.max(0, Math.floor((Date.now() - UI.activeWorkout.startedAtMs) / 1000));
    const formatted = Exercises.formatDurationSec(sec);
    if ($('activeWorkoutClock')) $('activeWorkoutClock').textContent = formatted;
    if ($('awGlobalClock')) $('awGlobalClock').textContent = formatted;
  }

  function startRestTimer(seconds, explicitEndMs = null) {
    const secs = Math.max(1, Math.round(Number(seconds) || 90));
    UI.restEndAtMs = explicitEndMs || (Date.now() + secs * 1000);
    UI.restTimerSecLeft = Math.max(0, Math.ceil((UI.restEndAtMs - Date.now()) / 1000));
    $('restTimerBar')?.classList.remove('hidden');
    if ($('restTimerDisplay')) $('restTimerDisplay').textContent = Exercises.formatDurationSec(UI.restTimerSecLeft);
    persistActiveWorkout();
    syncNativeRestAlarm(UI.restEndAtMs);

    if (UI.restTimerId) clearInterval(UI.restTimerId);
    UI.restTimerId = setInterval(() => {
      UI.restTimerSecLeft = UI.restEndAtMs ? Math.max(0, Math.ceil((UI.restEndAtMs - Date.now()) / 1000)) : 0;
      if (UI.restTimerSecLeft <= 0) {
        stopRestTimer();
        playMedicationChime();
        showToast('⏱️ Tempo de descanso encerrado! Hora da próxima série!');
      } else if ($('restTimerDisplay')) {
        $('restTimerDisplay').textContent = Exercises.formatDurationSec(UI.restTimerSecLeft);
      }
    }, 500);
  }

  function stopRestTimer() {
    if (UI.restTimerId) {
      clearInterval(UI.restTimerId);
      UI.restTimerId = null;
    }
    UI.restTimerSecLeft = 0;
    UI.restEndAtMs = null;
    $('restTimerBar')?.classList.add('hidden');
    persistActiveWorkout();
    syncNativeRestAlarm(null);
  }

  function renderActiveWorkoutRunner() {
    const card = $('activeWorkoutRunnerCard');
    updateActiveWorkoutGlobalBanner();
    if (!card) return;
    if (!UI.activeWorkout) {
      card.classList.add('hidden');
      return;
    }

    card.classList.remove('hidden');
    $('activeWorkoutTitle').textContent = UI.activeWorkout.templateName || 'Treino Ativo';
    if ($('activeWorkoutNotes') && typeof UI.activeWorkout.notes === 'string' && !$('activeWorkoutNotes').value) {
      $('activeWorkoutNotes').value = UI.activeWorkout.notes;
    }
    updateActiveWorkoutClock();

    let totalSets = 0;
    let doneSets = 0;
    let totalVolumeKg = 0;
    let prTargetsCount = 0;
    const defaultRest = UI.activeWorkout.exercises[0]?.restSec || 90;

    UI.activeWorkout.exercises.forEach((ex) => {
      const h = Store.getExerciseLoadHistory(ex.exerciseId);
      if (h && h.prWeightKg > 0) prTargetsCount++;
      ex.sets.forEach((s) => {
        totalSets++;
        if (s.done) {
          doneSets++;
          const w = Number(s.weightKg) || 0;
          const r = Number(s.reps) || 0;
          totalVolumeKg += w * r;
        }
      });
    });

    const pct = totalSets > 0 ? Math.round((doneSets / totalSets) * 100) : 0;
    const exCount = UI.activeWorkout.exercises.length;
    if ($('awHeaderMeta')) $('awHeaderMeta').textContent = `${exCount} ${exCount === 1 ? 'exercício' : 'exercícios'} · ${totalSets} ${totalSets === 1 ? 'série' : 'séries'}`;
    if ($('awHeaderRestVal')) $('awHeaderRestVal').textContent = `${defaultRest}s`;
    if ($('activeWorkoutProgressText')) $('activeWorkoutProgressText').textContent = `${doneSets} / ${totalSets} séries concluídas (${pct}%)`;
    if ($('awProgressBarFill')) $('awProgressBarFill').style.width = `${pct}%`;
    if ($('awVolumeTotal')) $('awVolumeTotal').innerHTML = `${formatInt(Math.round(totalVolumeKg))} <span>kg</span>`;
    if ($('awPlannedSets')) $('awPlannedSets').innerHTML = `${totalSets} <span>séries</span>`;
    if ($('awPrTargets')) $('awPrTargets').innerHTML = `${prTargetsCount} <span>exercícios</span>`;

    $('activeWorkoutExercisesList').innerHTML = UI.activeWorkout.exercises.map((ex, eIdx) => {
      const catEx = Exercises.getExerciseById(ex.exerciseId);
      const imgs = Exercises.getExerciseImageUrls(catEx);
      const hasPeak = Boolean(imgs.start && imgs.peak);
      const hist = Store.getExerciseLoadHistory(ex.exerciseId);
      const prevSets = hist?.lastEntry?.sets || [];
      const lastSummary = hist?.lastEntry
        ? `Última: ${formatNumber(hist.lastEntry.maxWeightKg, 1)} kg × ${hist.lastEntry.bestSet?.reps || 0} (${formatDateBR(hist.lastEntry.date).slice(0, 5)})`
        : '1º registro neste exercício';

      return `
        <section class="card aw-v2-ex-card">
          <header class="aw-v2-ex-head">
            <div class="aw-v2-ex-head-left">
              <div class="aw-ex-thumb aw-v2-thumb" data-open-ex-detail="${escapeHtml(ex.exerciseId)}" data-has-peak="${hasPeak ? '1' : '0'}" title="Ver animação e execução">
                ${imgs.start
                  ? `<img src="${escapeHtml(imgs.start)}" data-pose="0" class="active" loading="lazy" alt="${escapeHtml(ex.namePt)}" />${imgs.peak ? `<img src="${escapeHtml(imgs.peak)}" data-pose="1" loading="lazy" alt="" />` : ''}`
                  : `<span class="material-symbols-outlined text-volt" aria-hidden="true">fitness_center</span>`
                }
              </div>
              <div class="aw-v2-ex-info">
                <h3 class="aw-v2-ex-title">${eIdx + 1}. ${escapeHtml(ex.namePt)}</h3>
                <div class="aw-v2-ex-meta">
                  <span class="aw-v2-meta-last">${escapeHtml(lastSummary)}</span>
                  ${hist?.prWeightKg > 0 ? `<span class="aw-v2-pill-sm volt">PR: ${formatNumber(hist.prWeightKg, 1)} kg</span>` : ''}
                  <span class="aw-v2-pill-sm cyan">Descanso ${ex.restSec}s</span>
                </div>
              </div>
            </div>
            <div class="aw-v2-ex-actions">
              <button type="button" class="aw-v2-addset-btn" data-aw-add-set="${eIdx}">
                <span class="material-symbols-outlined text-volt" aria-hidden="true">add</span>
                <span>Série</span>
              </button>
              <button type="button" class="aw-v2-delex-btn" data-aw-remove-ex="${eIdx}" aria-label="Remover exercício" title="Remover exercício deste treino">
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </div>
          </header>

          <div class="aw-v2-sets-wrap">
            <div class="aw-v2-sets-cols">
              <span class="c-set">Série</span>
              <span class="c-prev">Anterior</span>
              <span class="c-load">Carga</span>
              <span class="c-reps">Reps</span>
              <span class="c-done">Feito</span>
            </div>
            ${ex.sets.map((s, sIdx) => {
              const pSet = prevSets[sIdx] || prevSets[prevSets.length - 1] || null;
              const prevTxt = pSet && (pSet.weightKg || pSet.reps)
                ? `${formatNumber(pSet.weightKg || 0, 0)} kg × ${pSet.reps || 0}`
                : '—';
              return `
                <div class="aw-v2-set-row ${s.done ? 'done' : ''}">
                  <span class="aw-v2-set-num">#${sIdx + 1}</span>
                  <span class="aw-v2-set-prev">${escapeHtml(prevTxt)}</span>
                  <div class="aw-v2-load-wrap">
                    <input type="number" class="input aw-v2-set-inp" step="0.5" min="0" placeholder="0" aria-label="Carga série ${sIdx + 1}" value="${s.weightKg !== '' ? s.weightKg : ''}" data-aw-input="weightKg" data-aw-e="${eIdx}" data-aw-s="${sIdx}" />
                    <span class="aw-v2-load-unit">kg</span>
                  </div>
                  <input type="number" class="input aw-v2-set-inp center" step="1" min="0" placeholder="${escapeHtml(ex.targetReps)}" aria-label="Repetições série ${sIdx + 1}" value="${s.reps !== '' ? s.reps : ''}" data-aw-input="reps" data-aw-e="${eIdx}" data-aw-s="${sIdx}" />
                  <div class="aw-v2-set-acts">
                    <button type="button" class="aw-v2-check-btn ${s.done ? 'done' : ''}" data-aw-toggle-set="${eIdx}:${sIdx}" title="Concluir série e iniciar descanso">
                      <span class="material-symbols-outlined" aria-hidden="true">${s.done ? 'check_circle' : 'radio_button_unchecked'}</span>
                    </button>
                    ${ex.sets.length > 1 ? `
                      <button type="button" class="aw-v2-rmset-btn" data-aw-remove-set="${eIdx}:${sIdx}" title="Remover série">
                        <span class="material-symbols-outlined" aria-hidden="true">close</span>
                      </button>
                    ` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </section>
      `;
    }).join('');

    const backBtn = $('awBackToListBtn');
    if (backBtn && !backBtn.dataset.bound) {
      backBtn.dataset.bound = '1';
      backBtn.addEventListener('click', () => {
        $('workoutTemplatesListCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    // Mostra opção de sincronizar ficha original se o treino foi editado em tempo real
    const syncWrap = $('awSyncTemplateWrap');
    if (syncWrap) {
      const showSync = Boolean(UI.activeWorkout?.templateId && UI.activeWorkout?.modifiedLive);
      syncWrap.classList.toggle('hidden', !showSync);
    }
  }

  function populateAwAddExGroups() {
    const sel = $('awAddExGroup');
    if (!sel || !Exercises || sel.options.length > 1) return;
    const groups = Array.from(new Set(Exercises.getExerciseCatalog().map((e) => e.group).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    sel.innerHTML = `<option value="">Todos os grupos</option>` + groups.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
  }

  function renderAwAddExResults() {
    const box = $('awAddExResults');
    if (!box || !Exercises) return;
    const q = $('awAddExSearch')?.value || '';
    const grp = $('awAddExGroup')?.value || '';
    const matches = Exercises.searchExercises(q, grp, '').slice(0, 18);
    if (matches.length === 0) {
      box.innerHTML = '<p class="muted small" style="padding:6px 2px;">Nenhum exercício encontrado.</p>';
      return;
    }
    const existingIds = new Set((UI.activeWorkout?.exercises || []).map((e) => e.exerciseId));
    box.innerHTML = matches.map((ex) => {
      const already = existingIds.has(ex.id);
      return `
        <div class="aw-add-ex-row">
          <div style="min-width:0;flex:1;">
            <strong class="small">${escapeHtml(ex.namePt)}</strong>
            <div class="muted" style="font-size:11px;">${escapeHtml(ex.group || '')}${ex.equipment ? ` · ${escapeHtml(ex.equipment)}` : ''}${already ? ' · já no treino' : ''}</div>
          </div>
          <button type="button" class="btn btn-primary btn-xs" data-aw-pick-ex="${escapeHtml(ex.id)}">+ Adicionar</button>
        </div>
      `;
    }).join('');
  }

  function addExerciseToActiveWorkout(exerciseId) {
    if (!UI.activeWorkout || !Exercises) return;
    const ex = Exercises.getExerciseById(exerciseId);
    if (!ex) return;
    const hist = Store.getExerciseLoadHistory(ex.id);
    const lastSets = hist.lastEntry?.sets || [];
    const sets = [];
    for (let i = 0; i < 3; i++) {
      const prevSet = lastSets[i] || lastSets[lastSets.length - 1] || null;
      sets.push({
        weightKg: prevSet ? prevSet.weightKg : '',
        reps: prevSet ? prevSet.reps : 10,
        done: false
      });
    }
    UI.activeWorkout.exercises.push({
      exerciseId: ex.id,
      namePt: ex.namePt,
      group: ex.group || '',
      targetReps: '10-12',
      restSec: 90,
      sets
    });
    UI.activeWorkout.modifiedLive = true;
    persistActiveWorkout();
    renderActiveWorkoutRunner();
    renderAwAddExResults();
    showToast(`➕ ${ex.namePt} adicionado ao treino em andamento!`);
  }

  // --- SUB-ABA 3: CATÁLOGO REPDB (708 EXERCÍCIOS COM ANIMAÇÃO) ---
  function populateExerciseCatalogFilters() {
    if (!Exercises) return;
    const grpSel = $('exCatalogGroupFilter');
    const eqSel = $('exCatalogEquipFilter');
    if (!grpSel || grpSel.options.length > 1) return;

    const all = Exercises.getExerciseCatalog();
    const groups = Array.from(new Set(all.map((e) => e.group).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const equips = Array.from(new Set(all.map((e) => e.equipment).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    grpSel.innerHTML = `<option value="">Todos os grupos musculares</option>` + groups.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
    eqSel.innerHTML = `<option value="">Todos equipamentos</option>` + equips.map((q) => `<option value="${escapeHtml(q)}">${escapeHtml(q)}</option>`).join('');
  }

  function renderExerciseCatalogTab() {
    if (!Exercises) return;
    const query = $('exCatalogSearch')?.value || '';
    const grp = $('exCatalogGroupFilter')?.value || '';
    const eq = $('exCatalogEquipFilter')?.value || '';
    const matches = Exercises.searchExercises(query, grp, eq);

    $('exCatalogCountText').textContent = `${matches.length} ${matches.length === 1 ? 'exercício encontrado' : 'exercícios encontrados'} (RepDB)`;
    const visible = matches.slice(0, UI.catalogPageSize);

    const grid = $('exerciseCatalogGrid');
    if (visible.length === 0) {
      grid.innerHTML = '<div class="card" style="grid-column:1/-1;text-align:center;"><p class="muted">Nenhum exercício encontrado para este filtro.</p></div>';
    } else {
      grid.innerHTML = visible.map((ex) => {
        const imgs = Exercises.getExerciseImageUrls(ex);
        const hasPeak = Boolean(imgs.start && imgs.peak);
        const hist = Store.getExerciseLoadHistory(ex.id);
        const hasPr = Boolean(hist.lastEntry);
        const fmtKg = (v) => {
          const n = Number(v || 0);
          return n % 1 === 0 ? String(n) : formatNumber(n, 1);
        };
        const loadHtml = hasPr
          ? `<span class="cat-pr-line">PR: ${fmtKg(hist.prWeightKg)} kg · ${fmtKg(hist.lastEntry.maxWeightKg)}×${hist.lastEntry.bestSet?.reps || 0}</span>`
          : '<span class="cat-no-pr-line">Nenhuma carga registrada</span>';

        return `
          <article class="cat-card ${hasPr ? 'has-pr' : ''}">
            <div class="cat-card-top">
              <div class="ex-anim-box cat-anim-box" data-open-ex-detail="${escapeHtml(ex.id)}" data-has-peak="${hasPeak ? '1' : '0'}">
                ${imgs.start ? `<img src="${escapeHtml(imgs.start)}" data-pose="0" class="active" loading="lazy" alt="${escapeHtml(ex.namePt)}" />` : ''}
                ${imgs.peak ? `<img src="${escapeHtml(imgs.peak)}" data-pose="1" loading="lazy" alt="" />` : ''}
                <span class="cat-anim-badge"><span class="material-symbols-outlined" aria-hidden="true">play_arrow</span>${hasPeak ? 'Animado' : 'Estático'}</span>
              </div>
              <div>
                <h3 class="cat-card-title">${escapeHtml(ex.namePt)}</h3>
                ${ex.namePt !== ex.nameEn ? `<span class="cat-card-en">${escapeHtml(ex.nameEn)}</span>` : ''}
              </div>
              <div class="cat-tags-row">
                <span class="cat-tag-pill primary">${escapeHtml(ex.group)}</span>
                <span class="cat-tag-pill">${escapeHtml(ex.equipment)}</span>
              </div>
              ${loadHtml}
            </div>
            <div class="cat-card-footer">
              <button type="button" class="btn btn-primary cat-log-btn" data-quick-log-ex="${escapeHtml(ex.id)}">Registrar Carga</button>
              <div class="cat-sub-actions">
                <button type="button" class="cat-sub-btn" data-add-ex-tpl="${escapeHtml(ex.id)}" title="Adicionar ao treino em construção">+ Treino</button>
                <button type="button" class="cat-sub-btn info" data-open-ex-detail="${escapeHtml(ex.id)}" title="Ver detalhes">
                  <span class="material-symbols-outlined" aria-hidden="true">info</span>
                  <span>Info</span>
                </button>
              </div>
            </div>
          </article>
        `;
      }).join('');
    }

    const loadMoreBtn = $('exCatalogLoadMoreBtn');
    if (loadMoreBtn) {
      loadMoreBtn.classList.toggle('hidden', visible.length >= matches.length);
      loadMoreBtn.textContent = `Carregar mais (${matches.length - visible.length} restantes)`;
    }
  }

  function openExerciseDetailModal(exId) {
    startExerciseAnimationLoop();
    const ex = Exercises.getExerciseById(exId);
    if (!ex) return;
    UI.exDetailCurrentId = ex.id;
    UI.exDetailPaused = false;

    const imgs = Exercises.getExerciseImageUrls(ex);
    const hasPeak = Boolean(imgs.start && imgs.peak);

    $('exDetailGroup').textContent = `${ex.group} • ${ex.equipment}`;
    $('exDetailModalTitle').textContent = ex.namePt;

    const imgA = $('exDetailImgA');
    const imgB = $('exDetailImgB');
    imgA.src = imgs.start || '';
    imgA.classList.add('active');
    imgB.src = imgs.peak || imgs.start || '';
    imgB.classList.remove('active');
    imgB.dataset.hasPeak = hasPeak ? '1' : '0';

    $('exDetailPoseBadge').textContent = hasPeak ? 'Posição Inicial' : 'Posição Principal';
    $('exDetailToggleAnimBtn').classList.toggle('hidden', !hasPeak);
    $('exDetailToggleAnimBtn').textContent = '⏸️ Pausar animação';

    $('exDetailBadges').innerHTML = [
      `<span class="badge badge-accent">MET ${formatNumber(ex.met, 1)}</span>`,
      `<span class="badge badge-neutral">${escapeHtml(ex.difficulty)}</span>`,
      ...(ex.primary || []).map((m) => `<span class="badge badge-neutral">🎯 ${escapeHtml(m)}</span>`)
    ].join('');

    const hist = Store.getExerciseLoadHistory(ex.id);
    if (hist.lastEntry) {
      $('exDetailHistoryBox').innerHTML = `🏆 <strong>Seu histórico neste exercício:</strong> Recorde (PR) <strong>${formatNumber(hist.prWeightKg, 1)} kg</strong> • Última sessão em ${formatDateBR(hist.lastEntry.date)}: ${hist.lastEntry.sets.map((s) => `${formatNumber(s.weightKg, 1)}kg×${s.reps}`).join(', ')}.`;
    } else {
      $('exDetailHistoryBox').textContent = '📝 Você ainda não registrou cargas neste exercício. Clique abaixo para iniciar seu histórico!';
    }

    $('exDetailStepsBox').innerHTML = ex.steps && ex.steps.length > 0
      ? `<h4 class="small muted mb-8">Execução passo a passo</h4><ol class="small" style="padding-left:18px;display:flex;flex-direction:column;gap:5px;">${ex.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>`
      : '';

    $('exerciseDetailModal').classList.remove('hidden');
  }

  function openQuickLoadModal(exId) {
    const ex = Exercises.getExerciseById(exId);
    if (!ex) return;
    $('quickLoadExId').value = ex.id;
    $('quickLoadModalTitle').textContent = `📝 ${ex.namePt}`;
    $('quickLoadDate').value = UI.activeDate || getTodayISO();
    $('quickLoadNotes').value = '';

    const hist = Store.getExerciseLoadHistory(ex.id);
    if (hist.lastEntry) {
      $('quickLoadLastRef').innerHTML = `📊 <strong>Última execução (${formatDateBR(hist.lastEntry.date)}):</strong> ${hist.lastEntry.sets.map((s) => `${formatNumber(s.weightKg, 1)} kg × ${s.reps}`).join(' | ')} • <strong>PR: ${formatNumber(hist.prWeightKg, 1)} kg</strong>`;
    } else {
      $('quickLoadLastRef').textContent = '1º registro neste exercício — suas cargas ficarão salvas no histórico para acompanhar sua progressão.';
    }

    const baseSets = hist.lastEntry && hist.lastEntry.sets.length > 0
      ? hist.lastEntry.sets.map((s) => ({ weightKg: s.weightKg, reps: s.reps }))
      : [{ weightKg: '', reps: 10 }, { weightKg: '', reps: 10 }, { weightKg: '', reps: 10 }];

    const renderSets = (arr) => {
      $('quickLoadSetsList').innerHTML = arr.map((s, idx) => `
        <div class="aw-set-row">
          <span class="small muted"><strong>#${idx + 1}</strong></span>
          <input type="number" class="input input-xs ql-weight" step="0.5" min="0" placeholder="Carga (kg)" value="${s.weightKg !== '' ? s.weightKg : ''}" />
          <input type="number" class="input input-xs ql-reps" step="1" min="0" placeholder="Repetições" value="${s.reps !== '' ? s.reps : ''}" />
          <button type="button" class="icon-btn" data-ql-rm="${idx}" title="Remover série">✕</button>
        </div>
      `).join('');
    };
    renderSets(baseSets);
    $('quickLoadModal').classList.remove('hidden');
  }

  // --- SUB-ABA 4: HISTÓRICO DE TREINOS & GRÁFICO DE PROGRESSÃO DE CARGA ---
  function renderExerciseHistoryTab() {
    const sessions = Store.getStrengthSessionsSorted();
    $('strengthHistoryCountBadge').textContent = `${sessions.length} ${sessions.length === 1 ? 'treino' : 'treinos'}`;

    // Popula seletor com todos os exercícios já registrados
    const exMap = new Map();
    sessions.forEach((s) => {
      (s.exercises || []).forEach((e) => {
        if (!exMap.has(e.exerciseId)) exMap.set(e.exerciseId, e.namePt || e.exerciseId);
      });
    });

    const sel = $('exHistorySelect');
    const prevVal = sel?.value;
    if (sel) {
      sel.innerHTML = `<option value="">Selecione um exercício registrado...</option>` +
        Array.from(exMap.entries()).map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join('');
      if (prevVal && exMap.has(prevVal)) sel.value = prevVal;
      else if (exMap.size > 0) sel.value = Array.from(exMap.keys())[0];
    }

    renderExerciseLoadChart(sel?.value || '');

    const listEl = $('strengthHistoryList');
    if (sessions.length === 0) {
      listEl.innerHTML = '<div class="wt-draft-empty" style="text-align:center;">Nenhum treino de musculação salvo ainda. Inicie um treino personalizado ou registre cargas direto pelo catálogo!</div>';
    } else {
      const fmtW = (v) => {
        const n = Number(v || 0);
        return n % 1 === 0 ? String(n) : formatNumber(n, 1);
      };
      listEl.innerHTML = sessions.map((s, sIdx) => {
        const trophyColor = sIdx % 2 === 0 ? 'volt' : 'cyan';
        return `
          <article class="sh-session-card">
            <div class="sh-session-head">
              <div class="sh-session-head-left">
                <span class="sh-trophy-box ${trophyColor}" aria-hidden="true">
                  <span class="material-symbols-outlined">emoji_events</span>
                </span>
                <div style="min-width:0;">
                  <h3 class="sh-session-title">${escapeHtml(s.templateName || 'Treino de Musculação')}</h3>
                  <p class="sh-session-meta">${formatDateBR(s.date)} às ${escapeHtml(s.time || '—')} · ${Math.round((s.durationSec || 0) / 60)} min · ${s.totalSets} séries · Volume ${formatInt(s.totalVolumeKg)} kg · ~${formatInt(s.caloriesKcal)} kcal</p>
                </div>
              </div>
              <button type="button" class="wt-icon-btn del" data-del-strength="${s.id}" aria-label="Excluir treino" title="Excluir treino">
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </div>
            <div class="sh-ex-grid">
              ${(s.exercises || []).map((ex, exIdx) => {
                const setsStr = (ex.sets || []).map((st) => `${fmtW(st.weightKg)}×${st.reps}`).join(' · ');
                const accentCls = exIdx === 0 ? 'volt' : (exIdx === 1 ? 'cyan' : 'muted');
                return `
                  <div class="sh-ex-pill">
                    <span class="sh-ex-pill-name">${escapeHtml(ex.namePt)}</span>
                    <span class="sh-ex-pill-sets ${accentCls}">${escapeHtml(setsStr)}${setsStr ? ' kg' : ''}</span>
                  </div>
                `;
              }).join('')}
            </div>
            ${s.notes ? `
              <div class="sh-session-note">
                <span class="material-symbols-outlined" aria-hidden="true">edit_note</span>
                <span>${escapeHtml(s.notes)}</span>
              </div>
            ` : ''}
          </article>
        `;
      }).join('');
    }
  }

  function renderExerciseLoadChart(exId) {
    destroyChart('exerciseLoad');
    const statsRow = $('exLoadStatsRow');
    const rangeEl = $('exLoadDateRange');
    const canvas = $('exerciseLoadChart');
    if (!canvas || !global.Chart) return;

    const colors = getThemeChartColors();
    if (!exId) {
      statsRow?.classList.add('hidden');
      if (rangeEl) rangeEl.textContent = '—';
      UI.charts.exerciseLoad = new global.Chart(canvas, {
        type: 'line',
        data: { labels: ['Sem registros'], datasets: [{ label: 'Carga máxima (kg)', data: [0], borderColor: '#A3E635' }] },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { ticks: { color: colors.text } }, y: { beginAtZero: true, ticks: { color: colors.text }, grid: { color: colors.grid } } }
        }
      });
      return;
    }

    const hist = Store.getExerciseLoadHistory(exId);
    const fmtKg = (v) => {
      const n = Number(v || 0);
      return n % 1 === 0 ? String(n) : formatNumber(n, 1);
    };
    if (statsRow && hist.history.length > 0) {
      statsRow.classList.remove('hidden');
      const first = hist.history[0];
      const last = hist.lastEntry;
      const delta = Number((last.maxWeightKg - first.maxWeightKg).toFixed(1));
      if (rangeEl) {
        const d1 = formatDateBR(first.date).slice(0, 5);
        const d2 = formatDateBR(last.date).slice(0, 5);
        rangeEl.textContent = d1 === d2 ? d1 : `${d1} — ${d2}`;
      }
      statsRow.innerHTML = `
        <div class="sh-kpi-card"><span class="sh-kpi-lbl">Recorde (PR)</span><strong class="sh-kpi-val text-volt">${fmtKg(hist.prWeightKg)} kg</strong></div>
        <div class="sh-kpi-card"><span class="sh-kpi-lbl">Última Carga Máx.</span><strong class="sh-kpi-val">${fmtKg(last.maxWeightKg)} kg</strong></div>
        <div class="sh-kpi-card"><span class="sh-kpi-lbl">Evolução</span><strong class="sh-kpi-val ${delta >= 0 ? 'text-volt' : 'text-coral'}">${delta > 0 ? '+' : ''}${fmtKg(delta)} kg</strong></div>
        <div class="sh-kpi-card"><span class="sh-kpi-lbl">Sessões Registradas</span><strong class="sh-kpi-val text-cyan">${hist.history.length}x</strong></div>
      `;
    } else {
      statsRow?.classList.add('hidden');
      if (rangeEl) rangeEl.textContent = '—';
    }

    const ctx2d = canvas.getContext('2d');
    const grad = ctx2d.createLinearGradient(0, 0, 0, 210);
    grad.addColorStop(0, 'rgba(163, 230, 53, 0.25)');
    grad.addColorStop(1, 'rgba(163, 230, 53, 0.02)');

    UI.charts.exerciseLoad = new global.Chart(canvas, {
      type: 'line',
      data: {
        labels: hist.history.map((h) => formatDateBR(h.date).slice(0, 5)),
        datasets: [{
          label: 'Carga máxima (kg)',
          data: hist.history.map((h) => h.maxWeightKg),
          borderColor: '#A3E635',
          backgroundColor: grad,
          borderWidth: 3,
          tension: 0.2,
          fill: true,
          pointRadius: 5,
          pointBackgroundColor: '#0B0E14',
          pointBorderColor: '#A3E635',
          pointBorderWidth: 3
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: colors.text, font: { family: 'JetBrains Mono, monospace', size: 11 } }, grid: { display: false } },
          y: { beginAtZero: true, ticks: { color: colors.text, font: { family: 'JetBrains Mono, monospace', size: 11 } }, grid: { color: colors.grid } }
        }
      }
    });
  }

  // =========================================================================
  // INICIALIZAÇÃO DE SELECTS E EVENTOS
  // =========================================================================

  function populateStaticSelects() {
    const mealCatSel = $('mealCategory');
    mealCatSel.innerHTML = MEAL_CATEGORIES.map((c) => `<option value="${c.id}">${c.label}</option>`).join('');

    const mobMenu = $('mealCategoryMobileMenu');
    if (mobMenu) {
      mobMenu.innerHTML = MEAL_CATEGORIES.map((c) => {
        const st = MEAL_CAT_MOBILE_STYLE[c.id] || MEAL_CAT_MOBILE_STYLE.outros;
        return `
          <button type="button" class="meals-cat-mob-opt" data-mob-meal-cat="${c.id}" role="option" aria-selected="false">
            <span class="meals-cat-mob-opt-left">
              <span class="material-symbols-outlined meals-cat-ico ${st.cls}" aria-hidden="true">${st.icon}</span>
              <span>${escapeHtml(c.label)}</span>
            </span>
            <span class="meals-cat-mob-radio" aria-hidden="true"></span>
          </button>
        `;
      }).join('');
    }

    const catOptions = FOOD_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    $('foodCategory').innerHTML = catOptions;
    $('qfCategory').innerHTML = catOptions;
    $('bankCategoryFilter').innerHTML = `<option value="">Todas as categorias</option>${catOptions}`;

    const unitOptions = UNITS.map((u) => `<option value="${escapeHtml(u)}">${escapeHtml(u)}</option>`).join('');
    $('foodUnit').innerHTML = unitOptions;
    $('qfUnit').innerHTML = unitOptions;
  }

  function bindEvents() {
    // Navegação Sidebar + Bottom Nav + Links internos
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => navigateTo(btn.dataset.view));
    });
    document.addEventListener('click', (e) => {
      const gotoBtn = e.target.closest('[data-nav-goto]');
      if (gotoBtn) navigateTo(gotoBtn.dataset.navGoto);
    });

    // Drawer mobile
    $('mobileMenuBtn').addEventListener('click', openMobileDrawer);
    $('drawerBackdrop').addEventListener('click', closeMobileDrawer);

    // Seletor de data global
    $('globalDateInput').addEventListener('change', (e) => setGlobalDate(e.target.value));
    $('prevDayBtn').addEventListener('click', () => setGlobalDate(shiftISODate(UI.activeDate, -1)));
    $('nextDayBtn').addEventListener('click', () => setGlobalDate(shiftISODate(UI.activeDate, 1)));
    $('todayBtn').addEventListener('click', () => setGlobalDate(getTodayISO()));

    // Tema
    $('themeToggleBtn').addEventListener('click', toggleTheme);
    $('settingsThemeBtn').addEventListener('click', toggleTheme);

    // Botão rápido de registrar refeição no dashboard
    $('dashQuickAddMealBtn').addEventListener('click', () => {
      resetMealDraft();
      $('mealDate').value = UI.activeDate;
      navigateTo('meals');
    });

    // Botões rápidos de adicionar água (delegação global: Dashboard + Evolução)
    document.addEventListener('click', (e) => {
      const waterBtn = e.target.closest('[data-add-water]');
      if (waterBtn) {
        const ml = Number(waterBtn.dataset.addWater);
        const wasMet = getTodayWaterGoalStatus().met;
        Store.addHydration(UI.activeDate, ml);
        resetWaterReminderClock();
        const isNowMet = getTodayWaterGoalStatus().met;
        if (!wasMet && isNowMet && getWaterReminderConfig().enabled) {
          showToast(`💧 +${ml} ml registrados! Meta de hoje batida — alertas de água pausados até amanhã.`);
        } else {
          showToast(`+${ml} ml de água registrados!`);
        }
        renderActiveView();
      }
    });

    // Ações nas listas de refeições (Editar / Excluir — delegação global)
    document.addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-meal]');
      if (editBtn) startEditMeal(editBtn.dataset.editMeal);

      const delBtn = e.target.closest('[data-delete-meal]');
      if (delBtn) deleteMealWithConfirm(delBtn.dataset.deleteMeal);
    });

    // --- VIEW: REGISTRAR REFEIÇÃO ---
    document.querySelectorAll('[data-meal-mode]').forEach((btn) => {
      btn.addEventListener('click', () => switchMealMode(btn.dataset.mealMode));
    });

    $('fillSampleTextBtn').addEventListener('click', () => {
      const todayParts = UI.activeDate.split('-');
      const dStr = `${todayParts[2]}/${todayParts[1]}`;
      $('mealPasteInput').value = `DIA ${dStr}\n\n8:30hr\n1 pao frances\n80g de frango desfiado\n\n11:40hr\n150g de frango gralhado\n100g de abobora cozida\n\n13:15\n214g de manGa tommy`;
      $('mealPasteInput').focus();
    });

    $('autoRegisterTextBtn').addEventListener('click', () => handleAnalyzeText(true));
    $('previewTextBtn').addEventListener('click', () => handleAnalyzeText(false));
    $('clearPasteTextBtn').addEventListener('click', () => {
      $('mealPasteInput').value = '';
      UI.parsedPreview = null;
      $('textParsePreviewWrap').classList.add('hidden');
    });
    $('cancelParsedPreviewBtn').addEventListener('click', () => {
      UI.parsedPreview = null;
      $('textParsePreviewWrap').classList.add('hidden');
    });
    $('confirmParsedMealsBtn').addEventListener('click', () => {
      const includeWaterEl = $('parseIncludeWaterCheck');
      const includeWater = includeWaterEl ? includeWaterEl.checked : true;
      commitParsedMeals(UI.parsedPreview, includeWater);
    });

    // Interações dentro da prévia do parser (trocar categoria, alimento, quantidade, remover ou cadastrar novo)
    $('parsePreviewList').addEventListener('change', (e) => {
      if (!UI.parsedPreview) return;
      const catSel = e.target.closest('[data-parse-cat-m]');
      if (catSel) {
        const mIdx = Number(catSel.dataset.parseCatM);
        if (UI.parsedPreview.meals[mIdx]) {
          UI.parsedPreview.meals[mIdx].category = catSel.value;
        }
        return;
      }
      const foodSel = e.target.closest('[data-parse-food-m]');
      if (foodSel) {
        const mIdx = Number(foodSel.dataset.parseFoodM);
        const iIdx = Number(foodSel.dataset.parseFoodI);
        const item = UI.parsedPreview.meals[mIdx]?.items[iIdx];
        if (item) {
          const found = Store.getFoodById(foodSel.value) || null;
          item.foodId = found ? found.id : null;
          item.matchedFood = found;
          renderParsedPreview();
        }
        return;
      }
      const qtyInp = e.target.closest('[data-parse-qty-m]');
      if (qtyInp) {
        const mIdx = Number(qtyInp.dataset.parseQtyM);
        const iIdx = Number(qtyInp.dataset.parseQtyI);
        const item = UI.parsedPreview.meals[mIdx]?.items[iIdx];
        const val = Number(qtyInp.value);
        if (item && val > 0) {
          item.quantity = val;
          renderParsedPreview();
        }
      }
    });

    $('parsePreviewList').addEventListener('click', (e) => {
      if (!UI.parsedPreview) return;
      const remBtn = e.target.closest('[data-parse-remove-m]');
      if (remBtn) {
        const mIdx = Number(remBtn.dataset.parseRemoveM);
        const iIdx = Number(remBtn.dataset.parseRemoveI);
        const meal = UI.parsedPreview.meals[mIdx];
        if (meal) {
          meal.items.splice(iIdx, 1);
          if (meal.items.length === 0) UI.parsedPreview.meals.splice(mIdx, 1);
          renderParsedPreview();
        }
        return;
      }
      const createBtn = e.target.closest('[data-parse-create-m]');
      if (createBtn) {
        const mIdx = Number(createBtn.dataset.parseCreateM);
        const iIdx = Number(createBtn.dataset.parseCreateI);
        const item = UI.parsedPreview.meals[mIdx]?.items[iIdx];
        if (item) {
          UI.pendingQuickFoodParseTarget = { mealIdx: mIdx, itemIdx: iIdx };
          $('quickFoodForm').reset();
          $('qfName').value = item.queryName.charAt(0).toUpperCase() + item.queryName.slice(1);
          $('qfRefQty').value = item.parsedUnit === 'unidade' ? '1' : '100';
          $('qfUnit').value = UNITS.includes(item.parsedUnit) ? item.parsedUnit : 'g';
          $('quickFoodModal').classList.remove('hidden');
          $('qfCalories').focus();
        }
      }
    });

    $('mealDate').addEventListener('change', () => renderMealsView());
    $('mealTime').addEventListener('change', (e) => {
      if (!UI.editingMealId && global.innerWidth <= 820 && e.target.value) {
        const [hh, mm] = e.target.value.split(':').map(Number);
        const mins = (Number(hh) || 0) * 60 + (Number(mm) || 0);
        let autoCat = 'jantar';
        if (mins <= 11 * 60) autoCat = 'cafe_manha';
        else if (mins <= 14 * 60) autoCat = 'almoco';
        else if (mins <= 17 * 60 + 30) autoCat = 'lanche_tarde';
        $('mealCategory').value = autoCat;
        syncMealCategoryChips();
      }
    });
    $('mealCategory').addEventListener('change', (e) => {
      syncMealCategoryChips();
      if (!UI.editingMealId) {
        $('mealTime').value = getCategoryInfo(e.target.value).defaultTime;
      }
    });

    const closeMealMobMenu = () => {
      $('mealCategoryMobileMenu')?.classList.add('hidden');
      $('mealCategoryMobileTrigger')?.setAttribute('aria-expanded', 'false');
    };
    $('mealCategoryMobileTrigger')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const menu = $('mealCategoryMobileMenu');
      if (!menu) return;
      const willOpen = menu.classList.contains('hidden');
      menu.classList.toggle('hidden', !willOpen);
      $('mealCategoryMobileTrigger')?.setAttribute('aria-expanded', String(willOpen));
    });
    $('mealCategoryMobileMenu')?.addEventListener('click', (e) => {
      const opt = e.target.closest('[data-mob-meal-cat]');
      if (!opt) return;
      const catId = opt.dataset.mobMealCat;
      $('mealCategory').value = catId;
      syncMealCategoryChips();
      if (!UI.editingMealId) {
        $('mealTime').value = getCategoryInfo(catId).defaultTime;
      }
      closeMealMobMenu();
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.meals-cat-mobile-select-wrap')) {
        closeMealMobMenu();
      }
    });

    if ($('mealCategoryChips')) {
      $('mealCategoryChips').addEventListener('click', (e) => {
        const moreBtn = e.target.closest('#mealCatMoreBtn');
        if (moreBtn) {
          const extras = $('mealCategoryChips').querySelectorAll('.meals-cat-extra');
          const anyHidden = Array.from(extras).some((el) => el.classList.contains('hidden'));
          extras.forEach((el) => el.classList.toggle('hidden', !anyHidden));
          moreBtn.classList.toggle('active', anyHidden);
          return;
        }
        const chip = e.target.closest('[data-meal-cat]');
        if (!chip) return;
        $('mealCategory').value = chip.dataset.mealCat;
        syncMealCategoryChips();
        if (!UI.editingMealId) {
          $('mealTime').value = getCategoryInfo(chip.dataset.mealCat).defaultTime;
        }
      });
    }

    $('mealSearchFilterPills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-search-filter]');
      if (!btn) return;
      UI.mealSearchFilter = btn.dataset.searchFilter;
      $('mealSearchFilterPills').querySelectorAll('.pill-filter').forEach((p) => p.classList.toggle('active', p === btn));
      renderFoodSuggestions($('mealFoodSearch').value);
      $('mealFoodSearch').focus();
    });

    $('mealFoodSearch').addEventListener('focus', (e) => renderFoodSuggestions(e.target.value));
    $('mealFoodSearch').addEventListener('input', (e) => renderFoodSuggestions(e.target.value));

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.search-input-wrap') && !e.target.closest('#mealSearchFilterPills')) {
        $('mealFoodSuggestions').classList.add('hidden');
      }
      const pickBtn = e.target.closest('[data-pick-food]');
      if (pickBtn) {
        const food = Store.getFoodById(pickBtn.dataset.pickFood);
        if (food) selectFoodForMeal(food);
        return;
      }
      const offBtn = e.target.closest('[data-inline-off]');
      if (offBtn) {
        runInlineOnlineSearch('openfoodfacts', offBtn.dataset.inlineOff);
        return;
      }
      const bcBtn = e.target.closest('[data-inline-barcode]');
      if (bcBtn) {
        runInlineOnlineSearch('barcode', bcBtn.dataset.inlineBarcode);
        return;
      }
      const usdaBtn = e.target.closest('[data-inline-usda]');
      if (usdaBtn) {
        runInlineOnlineSearch('usda', usdaBtn.dataset.inlineUsda);
        return;
      }
      const manBtn = e.target.closest('[data-inline-manual]');
      if (manBtn) {
        $('mealFoodSuggestions').classList.add('hidden');
        openQf();
        $('qfName').value = manBtn.dataset.inlineManual;
        $('qfCalories').focus();
        return;
      }
      const pickApiBtn = e.target.closest('[data-pick-inline-api]');
      if (pickApiBtn) {
        const apiItem = UI.inlineApiResults[Number(pickApiBtn.dataset.pickInlineApi)];
        if (apiItem) {
          const saved = Store.addFood(apiItem, { returnExistingOnDuplicate: true });
          selectFoodForMeal(saved);
          showToast(`"${saved.name}" importado de ${SOURCE_LABELS[saved.sourceType]} e salvo no banco local!`);
        }
      }
    });

    $('clearSelectedFoodBtn').addEventListener('click', clearSelectedFood);
    $('selFoodQty').addEventListener('input', updateSelectedFoodLivePreview);
    if ($('selFoodMeasure')) {
      $('selFoodMeasure').addEventListener('change', () => {
        // Quando o usuário troca de gramas (ex.: 100 g) para "Colher de sopa", ajusta quantidade padrão para 1
        if ($('selFoodMeasure').value !== UI.selectedFood?.unit && Number($('selFoodQty').value) === Number(UI.selectedFood?.refQty)) {
          $('selFoodQty').value = 1;
        } else if ($('selFoodMeasure').value === UI.selectedFood?.unit && Number($('selFoodQty').value) <= 3) {
          $('selFoodQty').value = UI.selectedFood?.refQty || 100;
        }
        updateSelectedFoodLivePreview();
      });
    }
    $('selFoodQty').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addSelectedFoodToDraft();
      }
    });
    $('addItemToMealBtn').addEventListener('click', addSelectedFoodToDraft);

    // Alterar quantidade ou remover item dentro do rascunho da refeição
    $('draftItemsList').addEventListener('input', (e) => {
      const inp = e.target.closest('[data-draft-qty-idx]');
      if (!inp) return;
      const idx = Number(inp.dataset.draftQtyIdx);
      const item = UI.draftItems[idx];
      const newQty = Number(inp.value) || 0;
      if (item && newQty > 0) {
        item.quantity = newQty;
        item.nutrients = Calc.calculateItemNutrients(
          { refQty: item.refQty, ...item.refNutrients },
          newQty
        );
        // Atualiza texto de resumo sem perder foco do input
        const row = inp.closest('.draft-item-row');
        const metaDiv = row.querySelector('.small.muted');
        if (metaDiv) {
          metaDiv.textContent = `${formatNumber(item.nutrients.calories, 1)} kcal · P: ${formatNumber(item.nutrients.protein, 1)}g · C: ${formatNumber(item.nutrients.carbs, 1)}g · G: ${formatNumber(item.nutrients.fat, 1)}g${item.nutrients.fiber > 0 ? ` · F: ${formatNumber(item.nutrients.fiber, 1)}g` : ''}`;
        }
        const totals = Calc.sumNutrients(UI.draftItems);
        $('draftTotalSummary').textContent = `${formatNumber(totals.calories, 1)} kcal · P: ${formatNumber(totals.protein, 1)}g · C: ${formatNumber(totals.carbs, 1)}g · G: ${formatNumber(totals.fat, 1)}g`;
      }
    });

    $('draftItemsList').addEventListener('click', (e) => {
      const rem = e.target.closest('[data-remove-draft-idx]');
      if (rem) {
        UI.draftItems.splice(Number(rem.dataset.removeDraftIdx), 1);
        renderDraftMealItems();
        return;
      }
      const sug = e.target.closest('[data-quick-suggest]');
      if (sug) {
        const term = sug.dataset.quickSuggest || '';
        const qty = Number(sug.dataset.quickQty) || 1;
        const unit = sug.dataset.quickUnit || 'g';
        const matches = Parser.searchFoodCatalog(term, Store.getAllFoods(), { filter: 'all', limit: 5 });
        if (matches.length > 0) {
          selectFoodForMeal(matches[0], { hasExplicitQty: true, quantity: qty, parsedUnit: unit, queryName: term });
        } else {
          $('mealFoodSearch').value = term;
          renderFoodSuggestions(term);
          $('mealFoodSearch').focus();
        }
      }
    });

    $('saveMealBtn').addEventListener('click', saveCurrentMeal);
    $('clearDraftMealBtn').addEventListener('click', resetMealDraft);
    $('cancelEditMealBtn').addEventListener('click', () => {
      resetMealDraft();
      renderMealsView();
    });

    // Modal de cadastro rápido de alimento
    const openQf = () => {
      UI.pendingQuickFoodParseTarget = null;
      $('quickFoodForm').reset();
      $('qfRefQty').value = '100';
      $('qfUnit').value = 'g';
      $('quickFoodModal').classList.remove('hidden');
      $('qfName').focus();
    };
    const closeQf = () => {
      UI.pendingQuickFoodParseTarget = null;
      $('quickFoodModal').classList.add('hidden');
    };
    $('openQuickFoodModalBtn').addEventListener('click', openQf);
    $('closeQuickFoodModalBtn').addEventListener('click', closeQf);
    $('cancelQuickFoodBtn').addEventListener('click', closeQf);
    $('quickFoodModal').addEventListener('click', (e) => {
      if (e.target === $('quickFoodModal')) closeQf();
    });

    $('quickFoodForm').addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        const created = Store.addFood({
          name: $('qfName').value,
          category: $('qfCategory').value,
          preparation: $('qfPrep') ? $('qfPrep').value : null,
          refQty: $('qfRefQty').value,
          unit: $('qfUnit').value,
          calories: $('qfCalories').value,
          protein: $('qfProtein').value,
          carbs: $('qfCarbs').value,
          fat: $('qfFat').value,
          saturatedFat: $('qfSatFat') ? $('qfSatFat').value : null,
          fiber: $('qfFiber').value,
          sodium: $('qfSodium') ? $('qfSodium').value : null,
          sourceType: 'manual',
          sourceDetail: 'Cadastrado manualmente (cadastro rápido)'
        });
        const target = UI.pendingQuickFoodParseTarget;
        closeQf();
        if (target && UI.parsedPreview) {
          const item = UI.parsedPreview.meals[target.mealIdx]?.items[target.itemIdx];
          if (item) {
            item.foodId = created.id;
            item.matchedFood = created;
          }
          renderParsedPreview();
          showToast(`Alimento "${created.name}" cadastrado e vinculado à prévia!`);
        } else {
          selectFoodForMeal(created);
          showToast(`Alimento "${created.name}" cadastrado e selecionado!`);
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // --- VIEW: BANCO DE ALIMENTOS ---
    document.querySelectorAll('[data-food-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchFoodTab(btn.dataset.foodTab));
    });
    $('btnGoToNewFood').addEventListener('click', () => {
      resetFoodForm();
      switchFoodTab('manual');
      $('foodName').focus();
    });
    $('bankSearchInput').addEventListener('input', renderFoodsView);
    if ($('bankPrepFilter')) $('bankPrepFilter').addEventListener('change', renderFoodsView);
    $('bankCategoryFilter').addEventListener('change', renderFoodsView);
    $('bankSourceFilter').addEventListener('change', renderFoodsView);

    if ($('foodsCatChips')) {
      $('foodsCatChips').addEventListener('click', (e) => {
        const chip = e.target.closest('[data-food-cat]');
        if (!chip) return;
        $('bankCategoryFilter').value = chip.dataset.foodCat || '';
        renderFoodsView();
      });
    }

    if ($('syncTacoBtn')) {
      $('syncTacoBtn').addEventListener('click', async () => {
        const btn = $('syncTacoBtn');
        btn.disabled = true;
        btn.classList.add('is-syncing');
        try {
          const { meta, foods } = await API.syncTacoFromRemote((done, total) => {
            btn.title = `Atualizando TACO (${done}/${total})...`;
          });
          Store.saveTacoOverride(meta, foods);
          showToast(`Base TACO atualizada (${foods.length} alimentos, v${meta.version})!`);
          renderFoodsView();
        } catch (err) {
          showToast(`Falha ao atualizar TACO: ${err.message}`, 'error');
        } finally {
          btn.disabled = false;
          btn.classList.remove('is-syncing');
          btn.title = 'Atualizar base TACO';
        }
      });
    }

    $('foodsTableBody').addEventListener('click', (e) => {
      const useBtn = e.target.closest('[data-use-food]');
      if (useBtn) {
        const f = Store.getFoodById(useBtn.dataset.useFood);
        if (f) {
          switchMealMode('manual');
          navigateTo('meals');
          selectFoodForMeal(f);
        }
        return;
      }
      const editBtn = e.target.closest('[data-edit-food]');
      if (editBtn) {
        startEditFood(editBtn.dataset.editFood);
        return;
      }
      const delBtn = e.target.closest('[data-delete-food]');
      if (delBtn) {
        const f = Store.getFoodById(delBtn.dataset.deleteFood);
        if (f && confirm(`Excluir/ocultar "${f.name}" do banco de alimentos? Refeições antigas já registradas serão preservadas.`)) {
          Store.deleteFood(f.id);
          showToast('Alimento removido da lista.');
          renderFoodsView();
        }
      }
    });

    $('foodForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const payload = {
        name: $('foodName').value,
        category: $('foodCategory').value,
        preparation: $('foodPreparation') ? $('foodPreparation').value : null,
        brand: $('foodBrand') ? $('foodBrand').value : null,
        refQty: $('foodRefQty').value,
        unit: $('foodUnit').value,
        calories: $('foodCalories').value,
        protein: $('foodProtein').value,
        carbs: $('foodCarbs').value,
        fat: $('foodFat').value,
        saturatedFat: $('foodSatFat') ? $('foodSatFat').value : null,
        fiber: $('foodFiber').value,
        sodium: $('foodSodium').value,
        sourceType: $('foodSourceType').value || 'manual',
        sourceDetail: $('foodSourceNote').value.trim() || $('foodSourceDetail').value || 'Informado manualmente pelo usuário',
        barcode: $('foodBarcode').value || null
      };

      try {
        if (UI.editingFoodId) {
          Store.updateFood(UI.editingFoodId, payload);
          showToast('Alimento atualizado com sucesso!');
        } else {
          Store.addFood(payload);
          showToast('Alimento cadastrado no banco!');
        }
        resetFoodForm();
        switchFoodTab('bank');
        renderFoodsView();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('resetFoodFormBtn').addEventListener('click', resetFoodForm);
    $('cancelEditFoodBtn').addEventListener('click', () => {
      resetFoodForm();
      switchFoodTab('bank');
    });

    // API Search
    $('apiSearchForm').addEventListener('submit', handleApiSearch);
    $('apiResultsList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-import-api-idx]');
      if (!btn) return;
      const item = UI.lastApiResults[Number(btn.dataset.importApiIdx)];
      if (item) loadApiFoodIntoForm(item);
    });

    // --- VIEW: HISTÓRICO ---
    $('calPrevMonthBtn').addEventListener('click', () => {
      UI.calendarMonth -= 1;
      if (UI.calendarMonth < 0) { UI.calendarMonth = 11; UI.calendarYear -= 1; }
      renderHistoryView();
    });
    $('calNextMonthBtn').addEventListener('click', () => {
      UI.calendarMonth += 1;
      if (UI.calendarMonth > 11) { UI.calendarMonth = 0; UI.calendarYear += 1; }
      renderHistoryView();
    });
    $('calendarGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cal-date]');
      if (!btn) return;
      UI.historySelectedDate = btn.dataset.calDate;
      renderHistoryView();
    });
    $('histAddMealBtn').addEventListener('click', () => {
      UI.activeDate = UI.historySelectedDate;
      $('globalDateInput').value = UI.activeDate;
      resetMealDraft();
      $('mealDate').value = UI.activeDate;
      navigateTo('meals');
    });

    // --- VIEW: EVOLUÇÃO & HIDRATAÇÃO ---
    $('weightChartMode').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-wmode]');
      if (!btn) return;
      UI.weightChartMode = btn.dataset.wmode;
      $('weightChartMode').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderWeightChart(Store.getWeightsSorted());
    });

    $('weightForm').addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        Store.saveWeight({
          id: $('weightEntryId').value || null,
          date: $('weightDate').value,
          weight: $('weightValue').value,
          bodyFat: $('weightBodyFat').value,
          notes: $('weightNotes').value
        });
        $('weightEntryId').value = '';
        $('weightFormTitle').textContent = 'Registrar Peso Corporal';
        $('cancelEditWeightBtn').classList.add('hidden');
        $('weightValue').value = '';
        $('weightBodyFat').value = '';
        $('weightNotes').value = '';
        showToast('Pesagem salva com sucesso!');
        renderEvolution();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('cancelEditWeightBtn').addEventListener('click', () => {
      $('weightEntryId').value = '';
      $('weightForm').reset();
      $('weightDate').value = UI.activeDate;
      $('weightFormTitle').textContent = 'Registrar Peso Corporal';
      $('cancelEditWeightBtn').classList.add('hidden');
    });

    $('weightHistoryList').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-weight]');
      if (editBtn) {
        const w = Store.state.weights.find((item) => item.id === editBtn.dataset.editWeight);
        if (w) {
          $('weightEntryId').value = w.id;
          $('weightDate').value = w.date;
          $('weightValue').value = w.weight;
          $('weightBodyFat').value = w.bodyFat !== null ? w.bodyFat : '';
          $('weightNotes').value = w.notes || '';
          $('weightFormTitle').textContent = 'Editar Pesagem';
          $('cancelEditWeightBtn').classList.remove('hidden');
        }
        return;
      }
      const delBtn = e.target.closest('[data-delete-weight]');
      if (delBtn && confirm('Excluir este registro de peso?')) {
        Store.deleteWeight(delBtn.dataset.deleteWeight);
        showToast('Pesagem excluída.');
        renderEvolution();
      }
    });

    $('customWaterForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const ml = Number($('customWaterMl').value);
      if (ml > 0) {
        const wasMet = getTodayWaterGoalStatus().met;
        Store.addHydration(UI.activeDate, ml);
        resetWaterReminderClock();
        $('customWaterMl').value = '';
        const isNowMet = getTodayWaterGoalStatus().met;
        if (!wasMet && isNowMet && getWaterReminderConfig().enabled) {
          showToast(`💧 +${ml} ml registrados! Meta de hoje batida — alertas de água pausados até amanhã.`);
        } else {
          showToast(`+${ml} ml registrados!`);
        }
        renderHydrationSection();
      }
    });

    $('hydroEntriesList').addEventListener('click', (e) => {
      const del = e.target.closest('[data-delete-water]');
      if (del) {
        Store.deleteHydrationEntry(UI.activeDate, del.dataset.deleteWater);
        syncNativeWaterAlarms();
        showToast('Registro de água removido.');
        renderHydrationSection();
      }
    });

    $('saveHydroGoalBtn').addEventListener('click', () => {
      const val = Number($('hydroQuickGoalInput').value);
      if (!val || val < 0.5 || val > 10) {
        showToast('Informe uma meta de água entre 0,5 L e 10 L.', 'warn');
        return;
      }
      Store.updateProfile({ waterGoalLiters: Number(val.toFixed(1)) });
      syncNativeWaterAlarms();
      showToast(`Meta de água atualizada para ${formatNumber(val, 1)} L!`);
      renderActiveView();
    });

    // --- VIEW: AVALIAÇÃO FÍSICA ---
    const dz = $('evalDropzone');
    ['dragenter', 'dragover'].forEach((evName) => {
      dz.addEventListener(evName, (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    });
    ['dragleave', 'drop'].forEach((evName) => {
      dz.addEventListener(evName, (e) => { e.preventDefault(); dz.classList.remove('dragover'); });
    });
    dz.addEventListener('drop', (e) => {
      const f = e.dataTransfer?.files?.[0];
      if (f) handleAssessmentFileSelected(f);
    });
    $('evalFileInput').addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) handleAssessmentFileSelected(f);
      e.target.value = '';
    });

    $('evalTogglePasteBtn').addEventListener('click', () => {
      $('evalPasteBox').classList.toggle('hidden');
      if (!$('evalPasteBox').classList.contains('hidden')) $('evalPasteTextarea').focus();
    });
    $('evalClosePasteBtn').addEventListener('click', () => $('evalPasteBox').classList.add('hidden'));
    $('evalParsePasteBtn').addEventListener('click', () => {
      const txt = $('evalPasteTextarea').value.trim();
      if (!txt) {
        showToast('Cole o texto da avaliação física antes de extrair.', 'warn');
        return;
      }
      const parsed = Assessment.parseAssessmentContent(txt, [], { fileName: 'Texto colado', sourceType: 'file' });
      $('evalPasteBox').classList.add('hidden');
      openAssessmentEditor(parsed, 'Conferir Dados Extraídos do Texto');
    });

    $('evalManualNewBtn').addEventListener('click', () => {
      $('evalPasteBox').classList.add('hidden');
      $('evalImportStatus').classList.add('hidden');
      openAssessmentEditor({ date: getTodayISO(), sourceType: 'manual' }, 'Nova Avaliação Física Manual');
    });

    $('evalCancelEditorBtn').addEventListener('click', closeAssessmentEditor);
    $('evalCancelEditorBtn2').addEventListener('click', closeAssessmentEditor);

    $('evalEditorForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const circ = {};
      Assessment.CIRCUMFERENCE_FIELDS.forEach((f) => {
        const val = $(`ev_circ_${f.key}`)?.value;
        if (val !== '' && val !== undefined) circ[f.key] = Number(val);
      });
      const sf = {};
      Assessment.SKINFOLD_FIELDS.forEach((f) => {
        const val = $(`ev_sf_${f.key}`)?.value;
        if (val !== '' && val !== undefined) sf[f.key] = Number(val);
      });
      const diam = {};
      Assessment.DIAMETER_FIELDS.forEach((f) => {
        const val = $(`ev_diam_${f.key}`)?.value;
        if (val !== '' && val !== undefined) diam[f.key] = Number(val);
      });

      const saved = Store.saveAssessment({
        id: $('evalEditId').value || null,
        date: $('evDate').value || getTodayISO(),
        evaluator: $('evEvaluator').value,
        protocol: $('evProtocol').value,
        fileName: $('evalFileName').value,
        sourceType: $('evalSourceType').value || 'manual',
        notes: $('evNotes').value,
        weight: $('evWeight').value,
        height: $('evHeight').value,
        bmi: $('evBmi').value,
        bmiClassification: $('evBmiClass').value,
        bodyFatPct: $('evBodyFat').value,
        bodyFatClassification: $('evBodyFatClass').value,
        fatMassKg: $('evFatMass').value,
        leanMassKg: $('evLeanMass').value,
        muscleMassKg: $('evMuscleMass').value,
        boneMassKg: $('evBoneMass').value,
        residualMassKg: $('evResidualMass').value,
        visceralFat: $('evVisceral').value,
        bodyDensity: $('evBodyDensity').value,
        cmbCm: $('evCmbCm').value,
        cmbClassification: $('evCmbClass').value,
        idealWeightKg: $('evIdealWeight').value,
        rcq: $('evRcq').value,
        circumferences: circ,
        skinfolds: sf,
        diameters: diam,
        extractedTables: UI.draftAssessmentTables
      }, $('evSyncProfileCheck').checked);

      UI.activeAssessmentId = saved.id;
      closeAssessmentEditor();
      showToast('Avaliação física salva com sucesso!');
      renderAssessmentView();
      renderSidebarGoals();
    });

    $('evalSelectDropdown').addEventListener('change', (e) => {
      UI.activeAssessmentId = e.target.value;
      renderAssessmentView();
    });

    $('evalEditActiveBtn').addEventListener('click', () => {
      const active = Store.getAssessmentsSorted().find((a) => a.id === UI.activeAssessmentId);
      if (active) openAssessmentEditor(active, `Editar Avaliação (${formatDateBR(active.date)})`);
    });

    $('evalDeleteActiveBtn').addEventListener('click', () => {
      if (!UI.activeAssessmentId) return;
      if (!confirm('Deseja excluir esta avaliação física?')) return;
      Store.deleteAssessment(UI.activeAssessmentId);
      UI.activeAssessmentId = null;
      showToast('Avaliação física excluída.');
      renderAssessmentView();
    });

    // --- VIEW: RELATÓRIOS ---
    $('reportPeriodGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-days]');
      if (!btn) return;
      UI.reportDays = btn.dataset.days;
      $('reportPeriodGroup').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderReports();
    });

    const doExportCsv = () => {
      const csv = Store.exportCSV();
      downloadFile(`nutritrack-relatorio-${getTodayISO()}.csv`, csv, 'text/csv;charset=utf-8;');
      showToast('Planilha CSV exportada!');
    };
    const doExportJson = () => {
      const json = Store.exportJSON();
      const rawName = Store.state?.profile?.name || '';
      const slug = normalizeText(rawName).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const fileName = slug
        ? `nutritrack-${slug}-${getTodayISO()}.json`
        : `nutritrack-backup-${getTodayISO()}.json`;
      downloadFile(fileName, json, 'application/json;charset=utf-8;');
      showToast('Backup completo (JSON) exportado com todos os seus dados!');
    };

    $('repExportCsvBtn').addEventListener('click', doExportCsv);
    $('repExportJsonBtn').addEventListener('click', doExportJson);
    $('exportCsvBtn').addEventListener('click', doExportCsv);
    $('exportJsonBtn').addEventListener('click', doExportJson);
    $('sidebarExportBtn').addEventListener('click', doExportJson);

    const runSafeJsonImport = (rawText, { skipConfirm = false, afterImport } = {}) => {
      const info = Store.inspectBackupJSON(rawText);
      const c = info.counts;
      if (!skipConfirm) {
        const lines = [
          `Backup reconhecido (schema v${info.schemaVersion}${info.ownerName ? ` · ${info.ownerName}` : ''}):`,
          `• ${c.meals} refeições · ${c.foods} alimentos`,
          `• ${c.weights} pesagens · ${c.assessments} avaliações físicas`,
          `• ${c.cardio} corridas/cardio · ${c.strength} treinos de musculação`,
          `• ${c.medications} medicações · ${c.applications} aplicações`,
          c.calisthenicsSessions > 0 ? `• ${c.calisthenicsSessions} sessões de calistenia` : null,
          '',
          'Uma cópia automática dos seus dados atuais será guardada antes de substituir (você poderá clicar em "Desfazer importação"). Deseja continuar?'
        ].filter((l) => l !== null);
        if (!confirm(lines.join('\n'))) return false;
      }
      Store.importJSON(rawText);
      applyTheme(Store.state.settings.theme || 'dark');
      renderDataSafetyBanner();
      if (typeof afterImport === 'function') afterImport();
      return true;
    };

    const handleSidebarOrSettingsImport = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const ok = runSafeJsonImport(reader.result, {
            afterImport: () => {
              closeOnboarding();
              showToast('Backup importado! Você pode desfazer no aviso no topo se precisar.');
              renderActiveView();
            }
          });
          if (!ok) return;
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          e.target.value = '';
        }
      };
      reader.readAsText(file);
    };
    $('sidebarImportJsonInput').addEventListener('change', handleSidebarOrSettingsImport);

    // --- DASHBOARD: PESO INICIAL x FINAL DO DIA ---
    $('dashDailyWeightForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        Store.saveDailyWeight(UI.activeDate, {
          morningKg: $('dashDayStartWeight').value,
          eveningKg: $('dashDayEndWeight').value
        });
        renderDashboard();
        showToast('⚖️ Peso inicial/final do dia salvo com sucesso!');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // --- DASHBOARD: CHECK-IN DE TREINO ---
    const saveTodayWorkoutPatch = (patch) => {
      Store.saveWorkout(UI.activeDate, patch);
      renderDashboard();
    };

    $('dashToggleStrengthBtn')?.addEventListener('click', () => {
      const cur = Store.getWorkout(UI.activeDate);
      saveTodayWorkoutPatch({ strength: !cur.strength });
      showToast(!cur.strength ? '🏋️ Musculação marcada para este dia!' : 'Musculação desmarcada.');
    });

    $('dashToggleCardioBtn')?.addEventListener('click', () => {
      navigateTo('running');
      showToast('🏃 O check-in de corrida é preenchido automaticamente ao registrar em Corrida ou Exercícios → Cardio.');
    });

    ['input', 'change'].forEach((ev) => {
      $('dashWorkoutStrengthMin')?.addEventListener(ev, (e) => {
        saveTodayWorkoutPatch({ strengthMin: e.target.value });
      });
    });

    // --- EVOLUÇÃO: META DE PESO ---
    $('evoTargetWeightForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = $('evoTargetWeightInput').value.trim();
      if (!raw) {
        Store.updateProfile({ targetWeight: null });
        renderEvolution();
        showToast('Meta de peso removida.');
        return;
      }
      const val = Number(raw);
      if (Number.isNaN(val) || val < 30 || val > 300) {
        showToast('Informe um peso-alvo realista entre 30 e 300 kg.', 'warn');
        return;
      }
      Store.updateProfile({ targetWeight: Number(val.toFixed(1)) });
      renderEvolution();
      showToast(`🎯 Meta de peso definida em ${formatNumber(val, 1)} kg!`);
    });

    // --- AVALIAÇÃO FÍSICA: COMPARATIVO ANTES x DEPOIS ---
    $('evalCompareBeforeSel')?.addEventListener('change', updateAssessmentComparisonView);
    $('evalCompareAfterSel')?.addEventListener('change', updateAssessmentComparisonView);

    // --- REGISTRO POR VOZ (WEB SPEECH API pt-BR) ---
    let speechRec = null;
    let isListeningVoice = false;
    let voiceTranscriptBuffer = '';

    let voiceSessionSpoken = '';
    let voiceInterimSnapshot = '';
    let isInterpretingVoice = false;

    const processSpokenMealWithAI = async (spokenRaw, prefixText) => {
      const spoken = String(spokenRaw || '').trim();
      if (!spoken) return;
      isInterpretingVoice = true;
      const btn = $('voiceRecordBtn');
      const bar = $('voiceStatusBar');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '✨ Interpretando...';
      }
      bar?.classList.remove('hidden');
      if ($('voiceStatusTitle')) $('voiceStatusTitle').textContent = '✨ IA interpretando sua fala...';
      if ($('voiceInterimText')) $('voiceInterimText').textContent = `"${spoken}"`;

      let finalBlock = '';
      let usedAI = false;

      if (global.NutriAssistant && typeof global.NutriAssistant.interpretVoiceMeal === 'function') {
        try {
          const aiRes = await global.NutriAssistant.interpretVoiceMeal(spoken, getCurrentTimeHHMM());
          if (aiRes && aiRes.formattedText) {
            finalBlock = aiRes.formattedText;
            usedAI = true;
          }
        } catch (e) {}
      }

      if (!finalBlock) {
        finalBlock = (Parser && typeof Parser.normalizeSpokenPtNumbers === 'function')
          ? Parser.normalizeSpokenPtNumbers(spoken)
          : spoken;
      }

      const combined = [prefixText, finalBlock].filter(Boolean).join('\n');
      if ($('mealPasteInput')) $('mealPasteInput').value = combined;

      isInterpretingVoice = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🎙️ Ditar com IA';
      }
      bar?.classList.add('hidden');

      if ($('mealPasteInput')?.value.trim()) {
        handleAnalyzeText(false);
        showToast(usedAI
          ? '✨ IA interpretou sua fala e estruturou os alimentos! Confira abaixo e salve.'
          : '🎙️ Fala convertida localmente. Confira os alimentos abaixo!');
      }
    };

    let usingNativeSpeech = false;
    let nativeSpeechListenersBound = false;
    let awaitingNativeFinalResult = false;
    let awaitingNativeFinalTimer = null;

    const clearAwaitingNativeFinal = () => {
      awaitingNativeFinalResult = false;
      if (awaitingNativeFinalTimer) {
        clearTimeout(awaitingNativeFinalTimer);
        awaitingNativeFinalTimer = null;
      }
    };

    const getNativeSpeechPlugin = () => (
      global.Capacitor &&
      typeof global.Capacitor.isNativePlatform === 'function' &&
      global.Capacitor.isNativePlatform() &&
      global.Capacitor.Plugins?.NutriSpeech
    ) ? global.Capacitor.Plugins.NutriSpeech : null;

    const bindNativeSpeechListenersOnce = (nativeSpeech) => {
      if (nativeSpeechListenersBound || !nativeSpeech || typeof nativeSpeech.addListener !== 'function') return;
      nativeSpeechListenersBound = true;

      nativeSpeech.addListener('speechPartial', (ev) => {
        if ((!isListeningVoice && !awaitingNativeFinalResult) || ev?.sessionId !== 'meal') return;
        const txt = String(ev?.text || '').trim();
        if (txt) {
          voiceInterimSnapshot = txt;
          if ($('voiceInterimText')) $('voiceInterimText').textContent = txt;
        }
      });

      nativeSpeech.addListener('speechResult', (ev) => {
        if ((!isListeningVoice && !awaitingNativeFinalResult) || ev?.sessionId !== 'meal') return;
        const txt = String(ev?.text || '').trim();
        if (awaitingNativeFinalResult) {
          const prefix = voiceTranscriptBuffer;
          clearAwaitingNativeFinal();
          voiceSessionSpoken = '';
          voiceInterimSnapshot = '';
          if (txt) {
            processSpokenMealWithAI(txt, prefix);
          } else {
            $('voiceStatusBar')?.classList.add('hidden');
          }
          return;
        }
        if (txt) {
          voiceSessionSpoken = txt;
          voiceInterimSnapshot = txt;
          if ($('voiceInterimText')) $('voiceInterimText').textContent = txt;
        }
        stopVoiceRecording(true);
      });

      nativeSpeech.addListener('speechError', (ev) => {
        if ((!isListeningVoice && !awaitingNativeFinalResult) || ev?.sessionId !== 'meal') return;
        const code = String(ev?.code || 'unknown');
        if (awaitingNativeFinalResult) {
          clearAwaitingNativeFinal();
          $('voiceStatusBar')?.classList.add('hidden');
          return;
        }
        if (code === 'not-allowed') {
          showToast('Permissão do microfone negada. Libere o microfone nas configurações do aplicativo.', 'error');
        } else if (code === 'network') {
          showToast('Sem conexão para o reconhecimento de voz. Verifique a internet e tente novamente.', 'error');
        } else if (code === 'audio-capture') {
          showToast('Não foi possível acessar o microfone. Verifique se outro app está gravando áudio.', 'error');
        } else if (code !== 'no-speech' && code !== 'aborted') {
          showToast(`Erro no reconhecimento de voz (${code}). Tente novamente.`, 'error');
        }
        stopVoiceRecording(false);
      });
    };

    const stopVoiceRecording = (autoAnalyze = false) => {
      const wasListening = isListeningVoice;
      const wasNative = usingNativeSpeech;
      isListeningVoice = false;
      usingNativeSpeech = false;
      clearAwaitingNativeFinal();
      const btn = $('voiceRecordBtn');
      const bar = $('voiceStatusBar');
      if (btn) {
        btn.classList.remove('recording');
        btn.textContent = '🎙️ Ditar com IA';
      }
      const spoken = (voiceSessionSpoken || voiceInterimSnapshot || '').trim();
      const prefix = voiceTranscriptBuffer;

      if (wasNative) {
        const nativeSpeech = getNativeSpeechPlugin();
        if (nativeSpeech) {
          try {
            if (autoAnalyze) nativeSpeech.stopListening?.();
            else nativeSpeech.cancelListening?.();
          } catch (e) {}
        }
        if (autoAnalyze && wasListening && !spoken) {
          awaitingNativeFinalResult = true;
          bar?.classList.remove('hidden');
          if ($('voiceStatusTitle')) $('voiceStatusTitle').textContent = '🎙️ Finalizando captura de voz...';
          awaitingNativeFinalTimer = setTimeout(() => {
            if (!awaitingNativeFinalResult) return;
            clearAwaitingNativeFinal();
            bar?.classList.add('hidden');
            showToast('Nenhuma fala detectada. Fale próximo ao microfone e tente novamente.', 'warn');
          }, 2500);
          return;
        }
      } else if (speechRec) {
        try { speechRec.stop(); } catch (e) {}
      }
      voiceSessionSpoken = '';
      voiceInterimSnapshot = '';

      if (autoAnalyze && wasListening && spoken) {
        processSpokenMealWithAI(spoken, prefix);
        return;
      }
      bar?.classList.add('hidden');
      if (autoAnalyze && $('mealPasteInput')?.value.trim()) {
        handleAnalyzeText(false);
      }
    };

    const startVoiceRecording = async () => {
      if (isInterpretingVoice) return;
      if (isListeningVoice) {
        stopVoiceRecording(true);
        return;
      }

      const nativeSpeech = getNativeSpeechPlugin();
      if (nativeSpeech && typeof nativeSpeech.startListening === 'function') {
        bindNativeSpeechListenersOnce(nativeSpeech);
        voiceTranscriptBuffer = $('mealPasteInput').value.trim();
        voiceSessionSpoken = '';
        voiceInterimSnapshot = '';
        isListeningVoice = true;
        usingNativeSpeech = true;

        const btn = $('voiceRecordBtn');
        const bar = $('voiceStatusBar');
        if (btn) {
          btn.classList.add('recording');
          btn.textContent = '⏹️ Parar e interpretar';
        }
        bar?.classList.remove('hidden');
        if ($('voiceStatusTitle')) $('voiceStatusTitle').textContent = '🎙️ Ouvindo... fale naturalmente com a IA!';
        if ($('voiceInterimText')) $('voiceInterimText').textContent = 'Ex.: "almocei cento e vinte gramas de arroz, cento e cinquenta de frango grelhado e dois ovos"';

        try {
          await nativeSpeech.startListening({
            lang: 'pt-BR',
            sessionId: 'meal',
            prompt: 'Fale sua refeição naturalmente...'
          });
        } catch (err) {
          const code = err?.code || '';
          if (code === 'PERMISSION_DENIED_PERMANENT') {
            showToast('Microfone bloqueado nas configurações do Android. Abrindo permissões do app...', 'error');
            nativeSpeech.openAppSettings?.().catch(() => {});
          } else {
            showToast(err?.message || 'Não foi possível iniciar o microfone agora.', 'error');
          }
          stopVoiceRecording(false);
        }
        return;
      }

      const SpeechRecognitionCtor = global.SpeechRecognition || global.webkitSpeechRecognition;
      if (!SpeechRecognitionCtor) {
        showToast('Seu navegador não suporta ditado por voz nativo. Use Chrome, Edge ou Safari (ou o microfone do teclado do celular).', 'warn');
        return;
      }

      speechRec = new SpeechRecognitionCtor();
      speechRec.lang = 'pt-BR';
      speechRec.continuous = true;
      speechRec.interimResults = true;

      voiceTranscriptBuffer = $('mealPasteInput').value.trim();
      voiceSessionSpoken = '';
      voiceInterimSnapshot = '';
      isListeningVoice = true;
      usingNativeSpeech = false;

      const btn = $('voiceRecordBtn');
      const bar = $('voiceStatusBar');
      if (btn) {
        btn.classList.add('recording');
        btn.textContent = '⏹️ Parar e interpretar';
      }
      bar?.classList.remove('hidden');
      if ($('voiceStatusTitle')) $('voiceStatusTitle').textContent = '🎙️ Ouvindo... fale naturalmente com a IA!';
      if ($('voiceInterimText')) $('voiceInterimText').textContent = 'Ex.: "almocei cento e vinte gramas de arroz, cento e cinquenta de frango grelhado e dois ovos"';

      speechRec.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            voiceSessionSpoken += (voiceSessionSpoken ? ' ' : '') + piece.trim();
          } else {
            interim += piece;
          }
        }
        voiceInterimSnapshot = [voiceSessionSpoken, interim.trim()].filter(Boolean).join(' ');
        if ($('voiceInterimText') && voiceInterimSnapshot) {
          $('voiceInterimText').textContent = voiceInterimSnapshot;
        }
      };

      speechRec.onerror = (event) => {
        if (event.error === 'not-allowed') {
          showToast('Permissão do microfone negada. Libere o microfone no navegador para ditar por voz.', 'error');
        } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
          showToast(`Erro no reconhecimento de voz: ${event.error}`, 'error');
        }
        stopVoiceRecording(false);
      };

      speechRec.onend = () => {
        if (isListeningVoice) {
          stopVoiceRecording(true);
        }
      };

      try {
        speechRec.start();
      } catch (err) {
        showToast('Não foi possível iniciar o microfone agora.', 'error');
        stopVoiceRecording(false);
      }
    };

    $('voiceRecordBtn')?.addEventListener('click', startVoiceRecording);
    $('voiceStopBtn')?.addEventListener('click', () => stopVoiceRecording(true));

    // --- VIEW: APLICAÇÃO ---
    $('appSubTabs')?.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('[data-app-tab]');
      if (!tabBtn) return;
      switchApplicationTab(tabBtn.dataset.appTab);
    });

    // Eventos da Calculadora de Diluição (U-100)
    const updateReconAndSave = (patch) => {
      UI.reconState = { ...UI.reconState, ...patch };
      persistReconState();
      renderReconstitutionCalculator();
    };

    $('reconVialPresets')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-recon-vial]');
      if (btn) updateReconAndSave({ vialMg: Number(btn.dataset.reconVial) });
    });
    $('reconVialMg')?.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      if (v > 0) updateReconAndSave({ vialMg: v });
    });

    $('reconWaterPresets')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-recon-water]');
      if (btn) updateReconAndSave({ waterMl: Number(btn.dataset.reconWater) });
    });
    $('reconWaterMl')?.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      if (v > 0) updateReconAndSave({ waterMl: v });
    });
    $('reconWaterDecBtn')?.addEventListener('click', () => {
      const next = Math.max(0.5, Number((Number(UI.reconState.waterMl) - 0.5).toFixed(2)));
      updateReconAndSave({ waterMl: next });
    });
    $('reconWaterIncBtn')?.addEventListener('click', () => {
      const next = Number((Number(UI.reconState.waterMl) + 0.5).toFixed(2));
      updateReconAndSave({ waterMl: next });
    });

    $('reconUnitToggle')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-recon-unit]');
      if (!btn) return;
      const newUnit = btn.dataset.reconUnit;
      if (newUnit === UI.reconState.unit) return;
      const curVal = Number(UI.reconState.doseVal) || 0;
      const converted = newUnit === 'mcg'
        ? Number((curVal * 1000).toFixed(2))
        : Number((curVal / 1000).toFixed(4));
      updateReconAndSave({ unit: newUnit, doseVal: converted });
    });
    $('reconDoseVal')?.addEventListener('input', (e) => {
      const v = Number(e.target.value);
      if (v > 0) updateReconAndSave({ doseVal: v });
    });
    $('reconDoseDecBtn')?.addEventListener('click', () => {
      const step = UI.reconState.unit === 'mg' ? 0.25 : 250;
      const minVal = UI.reconState.unit === 'mg' ? 0.25 : 50;
      const next = Math.max(minVal, Number((Number(UI.reconState.doseVal) - step).toFixed(3)));
      updateReconAndSave({ doseVal: next });
    });
    $('reconDoseIncBtn')?.addEventListener('click', () => {
      const step = UI.reconState.unit === 'mg' ? 0.25 : 250;
      const next = Number((Number(UI.reconState.doseVal) + step).toFixed(3));
      updateReconAndSave({ doseVal: next });
    });

    $('reconCapGroup')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-recon-cap]');
      if (btn) updateReconAndSave({ cap: Number(btn.dataset.reconCap) });
    });

    $('reconFreqSelect')?.addEventListener('change', (e) => {
      updateReconAndSave({ freq: e.target.value });
    });

    $('reconResetBtn')?.addEventListener('click', () => {
      updateReconAndSave({ vialMg: 60, waterMl: 2, doseVal: 3, unit: 'mg', cap: 100, freq: 'semana:1' });
      showToast('Valores da calculadora restaurados para o padrão.');
    });

    $('reconApplyToFormBtn')?.addEventListener('click', () => {
      const c = calculateReconstitution(UI.reconState);
      switchApplicationTab('records');
      if ($('appDoseMg')) $('appDoseMg').value = Number(c.doseMg.toFixed(3));
      if ($('appNotes')) {
        $('appNotes').value = `${formatNumber(c.units, 1)} un. (${formatNumber(c.volumeMl, 2)} mL) • Frasco ${formatNumber(c.vialMg, 1)} mg em ${formatNumber(c.waterMl, 1)} mL`;
      }
      $('appDoseMg')?.focus();
      showToast(`Dose de ${formatNumber(c.doseMg, 2)} mg (${formatNumber(c.units, 1)} un.) preenchida no formulário!`);
    });
    const openAppVideoModal = () => {
      const modal = $('appVideoModal');
      const player = $('appGuideVideoPlayer');
      if (!modal) return;
      modal.classList.remove('hidden');
      if (player) {
        player.play().catch(() => {});
      }
    };
    const closeAppVideoModal = () => {
      const modal = $('appVideoModal');
      const player = $('appGuideVideoPlayer');
      if (player) {
        player.pause();
      }
      modal?.classList.add('hidden');
    };
    $('openAppGuideVideoBtn')?.addEventListener('click', openAppVideoModal);
    $('closeAppVideoModalBtn')?.addEventListener('click', closeAppVideoModal);
    $('appVideoModal')?.addEventListener('click', (e) => {
      if (e.target === $('appVideoModal')) closeAppVideoModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('appVideoModal')?.classList.contains('hidden')) {
        closeAppVideoModal();
      }
    });

    $('applicationForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        const editId = $('appEditId').value || null;
        const syncWeight = Boolean($('appSyncWeight')?.checked);
        Store.saveApplication({
          id: editId,
          date: $('appDate').value,
          time: $('appTime').value,
          doseMg: $('appDoseMg').value,
          weightKg: $('appWeightKg').value,
          notes: $('appNotes').value
        }, syncWeight);
        resetApplicationForm(true);
        renderApplicationsView();
        renderSidebarGoals();
        showToast(editId ? 'Aplicação atualizada com sucesso!' : 'Aplicação registrada com sucesso!');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('cancelAppEditBtn')?.addEventListener('click', () => {
      resetApplicationForm(true);
    });

    $('applicationsHistoryTbody')?.addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-app]');
      if (editBtn) {
        openEditApplication(editBtn.dataset.editApp);
        return;
      }
      const delBtn = e.target.closest('[data-del-app]');
      if (delBtn) {
        if (!confirm('Deseja excluir este registro de aplicação?')) return;
        const id = delBtn.dataset.delApp;
        Store.deleteApplication(id);
        if (UI.editingApplicationId === id) {
          resetApplicationForm(true);
        }
        renderApplicationsView();
        showToast('Registro de aplicação excluído.');
      }
    });

    // --- VIEW: MEDICAÇÃO & ALERTAS ---
    const handleConfirmMedicationClick = (btn, isTaken) => {
      const date = btn.dataset.medDate;
      const medId = btn.dataset.medId;
      const time = btn.dataset.medTime;
      const key = btn.dataset.confirmMedKey || btn.dataset.undoMedKey;
      Store.markMedicationDoseTaken(date, medId, time, isTaken);
      if (isTaken && key) {
        clearMedAlertForDose(key);
      }
      checkMedicationReminders(false);
      syncNativeMedicationAlarms();
      if (UI.activeView === 'medications') renderMedicationsView();
      if (UI.activeView === 'dashboard') renderDashboardMedicationsMini(UI.activeDate);
      showToast(isTaken ? '✅ Medicação confirmada! Lembretes desta dose encerrados.' : 'Marcação desfeita.');
    };

    document.addEventListener('click', (e) => {
      const confirmBtn = e.target.closest('[data-confirm-med-key]');
      if (confirmBtn) {
        handleConfirmMedicationClick(confirmBtn, true);
        return;
      }
      const undoBtn = e.target.closest('[data-undo-med-key]');
      if (undoBtn) {
        handleConfirmMedicationClick(undoBtn, false);
      }
    });

    $('medFrequency')?.addEventListener('change', updateMedicationProjectionPreview);
    $('medStartDate')?.addEventListener('change', updateMedicationProjectionPreview);
    $('medStartTime')?.addEventListener('input', updateMedicationProjectionPreview);

    $('medicationForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const editId = $('medEditId').value || null;
        const nativePlugin = getNativeNotifyPlugin();
        if (nativePlugin && typeof nativePlugin.requestPermission === 'function') {
          try { await Promise.resolve(nativePlugin.requestPermission()); } catch {}
        }
        Store.saveMedication({
          id: editId,
          name: $('medName').value,
          dosage: $('medDosage').value,
          frequency: $('medFrequency').value,
          startDate: $('medStartDate').value,
          startTime: $('medStartTime').value,
          notes: $('medNotes').value,
          active: true
        });
        resetMedicationForm();
        renderMedicationsView();
        checkMedicationReminders(true);
        syncNativeMedicationAlarms();
        showToast(editId ? 'Medicamento atualizado com sucesso!' : '💊 Medicamento cadastrado com projeção automática!');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('cancelMedEditBtn')?.addEventListener('click', resetMedicationForm);

    $('medicationsCatalogTbody')?.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('[data-toggle-med]');
      if (toggleBtn) {
        const updated = Store.toggleMedicationActive(toggleBtn.dataset.toggleMed);
        renderMedicationsView();
        checkMedicationReminders(false);
        syncNativeMedicationAlarms();
        showToast(updated?.active ? 'Medicamento reativado!' : 'Medicamento pausado.');
        return;
      }
      const editBtn = e.target.closest('[data-edit-med]');
      if (editBtn) {
        openEditMedication(editBtn.dataset.editMed);
        return;
      }
      const delBtn = e.target.closest('[data-del-med]');
      if (delBtn) {
        if (!confirm('Deseja excluir este medicamento e remover sua projeção futura?')) return;
        const id = delBtn.dataset.delMed;
        Store.deleteMedication(id);
        if (UI.editingMedicationId === id) resetMedicationForm();
        renderMedicationsView();
        checkMedicationReminders(false);
        syncNativeMedicationAlarms();
        showToast('Medicamento excluído.');
      }
    });

    $('enableMedNotifBtn')?.addEventListener('click', async () => {
      const nativePlugin = getNativeNotifyPlugin();
      if (nativePlugin && typeof nativePlugin.requestPermission === 'function') {
        try {
          await Promise.resolve(nativePlugin.requestPermission());
          syncAllNativeAlarms();
          setTimeout(updateMedNotificationBannerUI, 600);
          playMedicationChime();
          showToast('🔔 Notificações nativas Android sincronizadas! Elas tocam mesmo com o app fechado.');
        } catch (err) {
          showToast('Não foi possível solicitar permissão de notificação.', 'error');
        }
        return;
      }
      if (!('Notification' in global)) {
        showToast('Seu navegador não suporta notificações do sistema; os alertas visuais e sonoros dentro do app continuam ativos.', 'warn');
        return;
      }
      try {
        const perm = await Notification.requestPermission();
        updateMedNotificationBannerUI();
        if (perm === 'granted') {
          playMedicationChime();
          showToast('🔔 Notificações ativadas! Você será avisado no horário e a cada 30 min até confirmar.');
          checkMedicationReminders(true);
        } else {
          showToast('Permissão não concedida. O alerta visual/sonoro dentro do app continua funcionando.', 'warn');
        }
      } catch (err) {
        showToast('Não foi possível solicitar permissão de notificação.', 'error');
      }
    });

    $('testMedAlertBtn')?.addEventListener('click', () => {
      playMedicationChime();
      const nativePlugin = getNativeNotifyPlugin();
      if (nativePlugin && typeof nativePlugin.showNow === 'function') {
        Promise.resolve(nativePlugin.showNow({
          id: stableAlarmId(`test_${Date.now()}`),
          title: '💊 Teste de Alerta — NutriTrack Pro',
          body: 'Notificações nativas funcionando! Seus alertas de medicação e água vão aparecer assim mesmo com o app fechado.',
          channel: 'medications',
          view: 'medications'
        })).catch(() => {});
      } else if ('Notification' in global && Notification.permission === 'granted') {
        fireSystemMedicationNotification({
          key: `test_${Date.now()}`,
          date: getTodayISO(),
          medId: 'test',
          time: getCurrentTimeHHMM(),
          name: 'Teste de Lembrete',
          dosage: 'Som + Notificação funcionando!'
        }, 1);
      }
      showToast('🔊 Alerta de teste disparado! É assim que você será avisado a cada 30 min até clicar em "Já tomei".');
    });

    $('openExactAlarmSettingsBtn')?.addEventListener('click', async () => {
      const nativePlugin = getNativeNotifyPlugin();
      if (nativePlugin && typeof nativePlugin.openExactAlarmSettings === 'function') {
        try {
          await Promise.resolve(nativePlugin.openExactAlarmSettings());
          setTimeout(updateMedNotificationBannerUI, 1200);
        } catch {
          showToast('Abra Configurações do Android > Aplicativos > NutriTrack Pro > Alarmes e Lembretes.', 'warn');
        }
      }
    });

    $('exportMedIcsBtn')?.addEventListener('click', exportMedicationsICS);

    // --- LEMBRETE DE ÁGUA, PDF DE RELATÓRIO E ATALHOS RÁPIDOS (FAB / MOBILE) ---
    $('waterReminderToggle')?.addEventListener('change', async (e) => {
      const enabled = e.target.checked;
      const intervalMinutes = Number($('waterReminderInterval')?.value) || 120;
      const nativePlugin = getNativeNotifyPlugin();
      if (enabled && nativePlugin && typeof nativePlugin.requestPermission === 'function') {
        try { await Promise.resolve(nativePlugin.requestPermission()); } catch (err) {}
      } else if (enabled && 'Notification' in global && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch (err) {}
      }
      Store.updateSettings({ waterReminder: { enabled, intervalMinutes } });
      if (enabled) {
        resetWaterReminderClock();
        showToast(`💧 Lembrete de água ativado (a cada ${intervalMinutes / 60}h, entre 08h e 22h)!`);
      } else {
        syncNativeWaterAlarms();
        showToast('Lembrete de água desativado.');
      }
    });

    $('waterReminderInterval')?.addEventListener('change', (e) => {
      const intervalMinutes = Number(e.target.value) || 120;
      const cur = getWaterReminderConfig();
      Store.updateSettings({ waterReminder: { enabled: cur.enabled, intervalMinutes } });
      if (cur.enabled) {
        resetWaterReminderClock();
        showToast(`Intervalo do lembrete de água ajustado para ${intervalMinutes / 60}h.`);
      } else {
        syncNativeWaterAlarms();
      }
    });

    $('repExportPdfBtn')?.addEventListener('click', generateProfessionalPdfReport);

    // Botão "Mais" na barra inferior mobile abre o menu lateral completo
    $('mobileMoreMenuBtn')?.addEventListener('click', () => {
      $('sidebar')?.classList.add('open');
      $('drawerBackdrop')?.classList.remove('hidden');
    });

    // Botão Flutuante (FAB) de Ação Rápida
    const closeQuickFab = () => {
      $('quickFabMenu')?.classList.add('hidden');
      $('quickFabToggleBtn')?.classList.remove('open');
      $('quickFabToggleBtn')?.setAttribute('aria-expanded', 'false');
    };
    const toggleQuickFab = () => {
      const menu = $('quickFabMenu');
      if (!menu) return;
      const willOpen = menu.classList.contains('hidden');
      menu.classList.toggle('hidden', !willOpen);
      $('quickFabToggleBtn')?.classList.toggle('open', willOpen);
      $('quickFabToggleBtn')?.setAttribute('aria-expanded', String(willOpen));
    };

    $('quickFabToggleBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleQuickFab();
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#quickFabWrap')) closeQuickFab();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeQuickFab();
    });

    $('fabAiAssistantBtn')?.addEventListener('click', () => {
      closeQuickFab();
      global.NutriAssistant?.open();
    });
    $('fabVoiceMealBtn')?.addEventListener('click', () => {
      closeQuickFab();
      navigateTo('meals');
      switchMealMode('text');
      setTimeout(() => $('voiceRecordBtn')?.click(), 180);
    });
    $('fabWater300Btn')?.addEventListener('click', () => {
      closeQuickFab();
      const wasMet = getTodayWaterGoalStatus().met;
      Store.addHydration(UI.activeDate, 300);
      resetWaterReminderClock();
      renderActiveView();
      const isNowMet = getTodayWaterGoalStatus().met;
      if (!wasMet && isNowMet && getWaterReminderConfig().enabled) {
        showToast('💧 +300 ml registrados! Meta de hoje batida — alertas de água pausados até amanhã.');
      } else {
        showToast('💧 +300 ml de água registrados!');
      }
    });
    $('fabWorkoutBtn')?.addEventListener('click', () => {
      closeQuickFab();
      navigateTo('dashboard');
      setTimeout(() => document.querySelector('.workout-checkin-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
    });
    $('fabApplicationBtn')?.addEventListener('click', () => {
      closeQuickFab();
      navigateTo('applications');
      switchApplicationTab('records');
      setTimeout(() => $('applicationForm')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
    });
    $('fabMedicationBtn')?.addEventListener('click', () => {
      closeQuickFab();
      navigateTo('medications');
    });

    // --- VIEW: EXERCÍCIOS (CARDIO STRAVA OCR + MUSCULAÇÃO REPDB) ---
    $('exerciseSubTabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ex-tab]');
      if (btn) switchExerciseTab(btn.dataset.exTab);
    });

    // Cardio OCR & Form
    $('cardioScreenshotInput')?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) handleCardioScreenshotUpload(f);
      e.target.value = '';
    });
    const cardioDz = $('cardioOcrDropzone');
    if (cardioDz) {
      ['dragenter', 'dragover'].forEach((ev) => cardioDz.addEventListener(ev, (e) => { e.preventDefault(); cardioDz.classList.add('dragover'); }));
      ['dragleave', 'drop'].forEach((ev) => cardioDz.addEventListener(ev, (e) => { e.preventDefault(); cardioDz.classList.remove('dragover'); }));
      cardioDz.addEventListener('drop', (e) => {
        const f = e.dataTransfer?.files?.[0];
        if (f && f.type.startsWith('image/')) handleCardioScreenshotUpload(f);
      });
    }

    $('cardioModality')?.addEventListener('change', toggleCardioModalityFields);
    $('cardioTreadmillType')?.addEventListener('change', updateCardioKcalLiveHint);
    $('cardioDistKm')?.addEventListener('input', () => handleCardioTriadInput('dist'));
    $('cardioPace')?.addEventListener('input', () => handleCardioTriadInput('pace'));
    $('cardioDuration')?.addEventListener('input', () => handleCardioTriadInput('dur'));
    ['cardioElevM', 'cardioInclinePct'].forEach((id) => {
      $(id)?.addEventListener('input', updateCardioKcalLiveHint);
    });
    $('cardioKcal')?.addEventListener('input', () => {
      const el = $('cardioKcal');
      if (!el) return;
      if (String(el.value || '').trim() === '') {
        el.dataset.manualEdited = '';
        updateCardioKcalLiveHint();
      } else {
        el.dataset.manualEdited = '1';
      }
    });

    $('cardioSessionForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        const editId = $('cardioEditId').value || null;
        const durText = $('cardioDuration').value.trim();
        const durSec = Exercises.parseDurationToSeconds(durText);
        const modality = $('cardioModality')?.value || 'corrida_ar_livre';
        const isTreadmill = modality === 'esteira';
        Store.saveCardioSession({
          id: editId,
          modality,
          treadmillActivity: isTreadmill ? ($('cardioTreadmillType')?.value || 'caminhada') : null,
          speedKmh: null,
          incline_percentage: isTreadmill ? $('cardioInclinePct')?.value : null,
          title: $('cardioTitle').value.trim() || (isTreadmill ? `Esteira (${$('cardioTreadmillType')?.value === 'corrida' ? 'Corrida' : 'Caminhada'})` : 'Corrida / Cardio'),
          date: $('cardioDate').value,
          time: $('cardioTime').value,
          distanceKm: $('cardioDistKm').value,
          pace: $('cardioPace').value,
          durationSec: durSec,
          durationText: durText || (durSec ? Exercises.formatDurationSec(durSec) : ''),
          elevationGainM: isTreadmill ? 0 : $('cardioElevM').value,
          caloriesKcal: $('cardioKcal').value,
          source: $('cardioSource').value || 'manual'
        });
        resetCardioForm();
        renderCardioTab();
        showToast(editId ? 'Corrida atualizada com sucesso!' : '🏃 Corrida salva e sincronizada no Check-in do Dashboard!');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    $('cancelCardioEditBtn')?.addEventListener('click', resetCardioForm);

    $('cardioPrGrid')?.addEventListener('click', (e) => {
      const box = e.target.closest('[data-pr-session-id]');
      if (box) jumpToCardioSession(box.dataset.prSessionId);
    });
    $('cardioPrGrid')?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const box = e.target.closest('[data-pr-session-id]');
      if (box) {
        e.preventDefault();
        jumpToCardioSession(box.dataset.prSessionId);
      }
    });

    $('runningFeedList')?.addEventListener('click', (e) => {
      const routeBtn = e.target.closest('[data-view-route]');
      if (routeBtn) { openCardioRouteModal(routeBtn.dataset.viewRoute); return; }
      const shareBtn = e.target.closest('[data-share-cardio]');
      if (shareBtn) {
        if (window.NutriRunStickers) {
          openStickerStudio(shareBtn.dataset.shareCardio);
        } else {
          const item = Store.getCardioSessionsSorted().find((c) => c.id === shareBtn.dataset.shareCardio);
          if (!item) return;
          const dur = item.durationText || (item.durationSec ? Exercises.formatDurationSec(item.durationSec) : '—');
          const txt = `🏃 ${item.title || 'Corrida'} — NutriTrack Pro\n📏 Distância: ${formatNumber(item.distanceKm, 2)} km\n⏱️ Tempo: ${dur}${item.pace ? `\n⚡ Ritmo: ${item.pace} /km` : ''}\n🔥 Calorias: ${formatInt(item.caloriesKcal)} kcal`;
          if (navigator.share) navigator.share({ title: item.title || 'Corrida NutriTrack', text: txt }).catch(() => {});
          else if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => showToast('Resumo copiado!'));
        }
        return;
      }
      const delBtn = e.target.closest('[data-del-cardio]');
      if (delBtn) {
        if (!confirm('Deseja excluir esta corrida?')) return;
        Store.deleteCardioSession(delBtn.dataset.delCardio);
        renderRunningView();
        renderCardioTab();
        showToast('Corrida excluída.');
      }
    });

    $('cardioHistoryTbody')?.addEventListener('click', (e) => {
      const routeBtn = e.target.closest('[data-view-route]');
      if (routeBtn) { openCardioRouteModal(routeBtn.dataset.viewRoute); return; }
      const editBtn = e.target.closest('[data-edit-cardio]');
      if (editBtn) { openEditCardio(editBtn.dataset.editCardio); return; }
      const delBtn = e.target.closest('[data-del-cardio]');
      if (delBtn) {
        if (!confirm('Deseja excluir esta sessão de cardio?')) return;
        Store.deleteCardioSession(delBtn.dataset.delCardio);
        renderCardioTab();
        showToast('Sessão de cardio excluída.');
      }
    });

    // Gravador GPS ao Vivo (Estilo Strava Pro) + Salvar Atividade + Replay + Stickers PNG
    if (window.NutriGpsTracker) {
      renderRunGearModalList();
      const gpsCfg = window.NutriGpsTracker.loadSettings ? window.NutriGpsTracker.loadSettings() : {};
      if ($('gpsAutoPauseToggle')) $('gpsAutoPauseToggle').checked = Boolean(gpsCfg.autoPause);
      if ($('gpsVoiceSplitsToggle')) $('gpsVoiceSplitsToggle').checked = gpsCfg.voiceSplits !== false;

      const startGpsRunWithModality = (mod) => {
        UI.gpsCockpitMinimized = false;
        if ($('gpsModalitySelect')) $('gpsModalitySelect').value = mod;
        $('gpsTelemetrySheet')?.classList.remove('expanded');
        $('gpsSettingsPopover')?.classList.add('hidden');
        window.NutriGpsTracker.start({
          modality: mod,
          mapContainerId: 'gpsLiveMap',
          onUpdate: updateGpsLiveUI,
          onError: (msg) => showToast(msg, 'error')
        });
      };

      document.addEventListener('click', (e) => {
        const qBtn = e.target.closest('[data-quick-start-sport]');
        if (qBtn) {
          startGpsRunWithModality(qBtn.dataset.quickStartSport || 'corrida_ar_livre');
        }
      });

      $('runMoreSportsBtn')?.addEventListener('click', () => {
        const panel = $('runMoreSportsPanel');
        const chev = $('runMoreSportsChevron');
        if (!panel) return;
        const willOpen = panel.classList.contains('hidden');
        panel.classList.toggle('hidden', !willOpen);
        if (chev) chev.textContent = willOpen ? 'expand_less' : 'expand_more';
        $('runMoreSportsBtn')?.setAttribute('aria-expanded', String(willOpen));
      });

      const openTreadmillManual = () => {
        navigateTo('exercises');
        setTimeout(() => {
          document.querySelector('[data-ex-tab="cardio"]')?.click();
          if ($('cardioModality')) {
            $('cardioModality').value = 'esteira';
            $('cardioModality').dispatchEvent(new Event('change'));
          }
        }, 60);
      };
      $('runGoTreadmillBtn')?.addEventListener('click', openTreadmillManual);
      $('runGoTreadmillMobileBtn')?.addEventListener('click', openTreadmillManual);

      $('runStrengthPromoBtn')?.addEventListener('click', () => {
        navigateTo('calisthenics');
      });
      $('runStrengthPromoMobileBtn')?.addEventListener('click', () => {
        navigateTo('calisthenics');
      });

      const openRunGearModal = () => {
        renderRunGearModalList();
        $('runGearModal')?.classList.remove('hidden');
      };
      $('runManageGearBtn')?.addEventListener('click', openRunGearModal);
      $('runManageGearMobileBtn')?.addEventListener('click', openRunGearModal);
      $('gpsAddGearQuickBtn')?.addEventListener('click', () => {
        renderRunGearModalList();
        $('runGearModal')?.classList.remove('hidden');
      });
      $('runGearModalCloseBtn')?.addEventListener('click', () => $('runGearModal')?.classList.add('hidden'));
      $('runGearModal')?.addEventListener('click', (e) => {
        if (e.target === $('runGearModal')) $('runGearModal').classList.add('hidden');
      });
      $('runGearForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          const rec = Store.saveRunningGear({
            name: $('runGearNameInput')?.value,
            initialKm: $('runGearInitialKm')?.value,
            maxKm: $('runGearMaxKm')?.value
          });
          $('runGearForm').reset();
          if ($('runGearMaxKm')) $('runGearMaxKm').value = '600';
          renderRunGearModalList();
          if ($('gpsFinishGearSelect')) $('gpsFinishGearSelect').value = rec.id;
          showToast(`👟 ${rec.name} adicionado!`);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      $('runGearList')?.addEventListener('click', (e) => {
        const del = e.target.closest('[data-del-gear]');
        if (!del) return;
        if (!confirm('Remover este tênis da lista?')) return;
        Store.deleteRunningGear(del.dataset.delGear);
        renderRunGearModalList();
        showToast('Tênis removido.');
      });

      // Controles do Cockpit Full-Screen
      $('gpsMinimizeBtn')?.addEventListener('click', () => {
        UI.gpsCockpitMinimized = true;
        updateGpsLiveUI(window.NutriGpsTracker.getSnapshot());
      });
      $('gpsRestoreCockpitBtn')?.addEventListener('click', () => {
        UI.gpsCockpitMinimized = false;
        updateGpsLiveUI(window.NutriGpsTracker.getSnapshot());
        setTimeout(() => window.NutriGpsTracker.ensureLiveMap('gpsLiveMap'), 80);
      });
      $('gpsSettingsBtn')?.addEventListener('click', () => {
        $('gpsSettingsPopover')?.classList.toggle('hidden');
      });
      $('gpsAutoPauseToggle')?.addEventListener('change', (e) => {
        window.NutriGpsTracker.saveSettings({ autoPause: e.target.checked });
        showToast(e.target.checked ? 'Auto-Pause ativado.' : 'Auto-Pause desativado.');
      });
      $('gpsVoiceSplitsToggle')?.addEventListener('change', (e) => {
        window.NutriGpsTracker.saveSettings({ voiceSplits: e.target.checked });
        showToast(e.target.checked ? 'Avisos de voz por km ativados.' : 'Avisos de voz desativados.');
      });
      $('gpsLayerToggleBtn')?.addEventListener('click', () => {
        const layer = window.NutriGpsTracker.cycleLiveMapLayer();
        showToast(`🗺️ Mapa: ${layer.label}`);
      });
      $('gps3dToggleBtn')?.addEventListener('click', () => {
        const on = window.NutriGpsTracker.toggle3dTilt();
        showToast(on ? 'Visão 3D ativada.' : 'Visão 2D padrão.');
      });
      $('gpsCompassBtn')?.addEventListener('click', () => {
        window.NutriGpsTracker.recenter();
      });
      $('gpsRecenterBtn')?.addEventListener('click', () => {
        window.NutriGpsTracker.recenter();
      });
      $('gpsExpandMetricsBtn')?.addEventListener('click', () => {
        const sheet = $('gpsTelemetrySheet');
        const ico = $('gpsExpandIcon');
        if (!sheet) return;
        const expanded = sheet.classList.toggle('expanded');
        if (ico) ico.textContent = expanded ? 'close_fullscreen' : 'open_in_full';
      });
      $('gpsPauseBtn')?.addEventListener('click', () => {
        window.NutriGpsTracker.setPaused(true);
      });
      $('gpsResumeBtn')?.addEventListener('click', () => {
        window.NutriGpsTracker.setPaused(false);
      });
      $('gpsPocketModeBtn')?.addEventListener('click', () => {
        $('gpsSettingsPopover')?.classList.add('hidden');
        $('gpsPocketOverlay')?.classList.remove('hidden');
      });
      $('gpsPocketExitBtn')?.addEventListener('click', () => {
        $('gpsPocketOverlay')?.classList.add('hidden');
      });

      // Tela Completa "Salvar Atividade"
      UI.pendingRunMapStyle = 'standard';
      UI.pendingRunPhotoDataUrl = null;

      const closeGpsFinishModal = () => {
        $('gpsFinishNameModal')?.classList.add('hidden');
      };

      const selectPendingMapStyle = (styleId) => {
        UI.pendingRunMapStyle = styleId || 'standard';
        const labels = { standard: 'Padrão', satellite: 'Terra / Satélite', terrain: 'Terreno', heat: 'Heat' };
        if ($('gpsSaveMapStyleBadge')) $('gpsSaveMapStyleBadge').textContent = labels[UI.pendingRunMapStyle] || 'Padrão';
        document.querySelectorAll('[data-pick-map-style]').forEach((b) => {
          b.classList.toggle('active', b.dataset.pickMapStyle === UI.pendingRunMapStyle);
        });
      };

      $('gpsFinishNameCloseBtn')?.addEventListener('click', closeGpsFinishModal);
      $('gpsChangeMapStyleBtn')?.addEventListener('click', () => {
        $('gpsMapStylePicker')?.classList.toggle('hidden');
      });
      document.querySelectorAll('[data-pick-map-style]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectPendingMapStyle(btn.dataset.pickMapStyle);
          $('gpsMapStylePicker')?.classList.add('hidden');
        });
      });

      $('gpsSavePhotoInput')?.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            const maxDim = 1080;
            const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
            const c = document.createElement('canvas');
            c.width = Math.round(img.width * scale);
            c.height = Math.round(img.height * scale);
            c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
            UI.pendingRunPhotoDataUrl = c.toDataURL('image/jpeg', 0.78);
            if ($('gpsSavePhotoPreview')) {
              $('gpsSavePhotoPreview').src = UI.pendingRunPhotoDataUrl;
              $('gpsSavePhotoPreview').classList.remove('hidden');
            }
            $('gpsSavePhotoPlaceholder')?.classList.add('hidden');
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      });

      $('gpsFinishDiscardBtn')?.addEventListener('click', () => {
        if (!confirm('Descartar permanentemente esta atividade?')) return;
        closeGpsFinishModal();
        UI.gpsCockpitMinimized = false;
        window.NutriGpsTracker.discard();
        showToast('Atividade descartada.');
      });

      $('gpsFinishBtn')?.addEventListener('click', () => {
        const snap = window.NutriGpsTracker.getSnapshot();
        if (snap.elapsedSec < 5 && snap.distanceKm < 0.01) {
          showToast('Aguarde alguns segundos ou metros de movimento antes de concluir.', 'warn');
          return;
        }
        window.NutriGpsTracker.setPaused(true);
        const draft = window.NutriGpsTracker.collectDraftWithoutStopping();
        const modLabel = snap.modality === 'caminhada_ar_livre' ? 'Caminhada' : (snap.modality === 'bicicleta' ? 'Pedalada' : 'Corrida');
        if ($('gpsFinishSummaryText')) {
          $('gpsFinishSummaryText').textContent = `${formatNumber(snap.distanceKm, 2)} km · ${snap.elapsedText || '00:00'}`;
        }
        if ($('gpsFinishTitleInput')) {
          $('gpsFinishTitleInput').value = '';
          $('gpsFinishTitleInput').placeholder = `Dê um título para sua ${modLabel.toLowerCase()}...`;
        }
        if ($('gpsFinishDescInput')) $('gpsFinishDescInput').value = '';
        if ($('gpsFinishModalitySelect')) $('gpsFinishModalitySelect').value = snap.modality || 'corrida_ar_livre';
        if ($('gpsFinishTagSelect')) $('gpsFinishTagSelect').value = '';
        if ($('gpsFinishRpeSelect')) $('gpsFinishRpeSelect').value = '';
        if ($('gpsFinishPrivateNotes')) $('gpsFinishPrivateNotes').value = '';
        if ($('gpsFinishVisibilitySelect')) $('gpsFinishVisibilitySelect').value = 'everyone';
        if ($('gpsFinishHideStartEnd')) $('gpsFinishHideStartEnd').checked = false;
        if ($('gpsFinishMuteFeed')) $('gpsFinishMuteFeed').checked = false;
        UI.pendingRunPhotoDataUrl = null;
        $('gpsSavePhotoPreview')?.classList.add('hidden');
        $('gpsSavePhotoPlaceholder')?.classList.remove('hidden');
        if ($('gpsSavePhotoInput')) $('gpsSavePhotoInput').value = '';
        $('gpsMapStylePicker')?.classList.add('hidden');
        selectPendingMapStyle(draft.mapStyle || 'standard');
        if ($('gpsSaveMapThumbSvg')) {
          $('gpsSaveMapThumbSvg').innerHTML = draft.routePoints?.length >= 2
            ? buildMiniRouteSvg(draft.routePoints)
            : '<div style="height:100%;display:flex;align-items:center;justify-content:center;" class="small muted">Prévia do mapa</div>';
        }
        renderRunGearModalList();
        $('gpsFinishNameModal')?.classList.remove('hidden');
      });

      $('gpsFinishNameForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const customTitle = String($('gpsFinishTitleInput')?.value || '').trim();
        const chosenMod = $('gpsFinishModalitySelect')?.value || 'corrida_ar_livre';
        const payload = window.NutriGpsTracker.stopAndCollect();
        payload.modality = chosenMod;
        if (customTitle) payload.title = customTitle;
        payload.description = String($('gpsFinishDescInput')?.value || '').trim();
        payload.activityTag = $('gpsFinishTagSelect')?.value || '';
        payload.rpe = $('gpsFinishRpeSelect')?.value ? Number($('gpsFinishRpeSelect').value) : null;
        payload.privateNotes = String($('gpsFinishPrivateNotes')?.value || '').trim();
        payload.gearId = $('gpsFinishGearSelect')?.value || null;
        payload.visibility = $('gpsFinishVisibilitySelect')?.value || 'everyone';
        payload.hideStartEnd = Boolean($('gpsFinishHideStartEnd')?.checked);
        payload.muteFeed = Boolean($('gpsFinishMuteFeed')?.checked);
        payload.mapStyle = UI.pendingRunMapStyle || 'standard';
        payload.photoDataUrl = UI.pendingRunPhotoDataUrl || null;
        UI.gpsCockpitMinimized = false;
        closeGpsFinishModal();
        try {
          const saved = Store.saveCardioSession(payload);
          renderCardioTab();
          renderDashboard();
          renderRunGearModalList();
          showRunCelebration(saved, () => openCardioRouteModal(saved.id));
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      // Restaura corrida GPS se o usuário atualizou a página no meio da corrida
      window.NutriGpsTracker.restoreIfActive({
        mapContainerId: 'gpsLiveMap',
        onUpdate: updateGpsLiveUI,
        onError: (msg) => showToast(msg, 'error')
      });

      $('cardioGpxImportInput')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = window.NutriGpsTracker.parseGpxXml(text);
          const saved = Store.saveCardioSession({ ...parsed, modality: 'corrida_ar_livre' });
          renderCardioTab();
          renderDashboard();
          showToast(`📂 GPX importado: ${saved.title} (${formatNumber(saved.distanceKm, 2)} km · ${formatInt(saved.caloriesKcal)} kcal)!`);
        } catch (err) {
          showToast(err.message || 'Erro ao importar arquivo GPX.', 'error');
        } finally {
          e.target.value = '';
        }
      });

      $('cardioRouteModalCloseBtn')?.addEventListener('click', () => {
        window.NutriGpsTracker.stopDetailReplay();
        $('cardioRouteModal')?.classList.add('hidden');
      });
      $('cardioRouteModal')?.addEventListener('click', (e) => {
        if (e.target === $('cardioRouteModal')) {
          window.NutriGpsTracker.stopDetailReplay();
          $('cardioRouteModal').classList.add('hidden');
        }
      });
      $('cardioReplayRouteBtn')?.addEventListener('click', () => {
        window.NutriGpsTracker.replaySavedRoute();
      });
      $('cardioDetailShareStickerBtn')?.addEventListener('click', () => {
        if (UI.viewingRouteSessionId) openStickerStudio(UI.viewingRouteSessionId);
      });
      $('cardioAiTellMoreBtn')?.addEventListener('click', () => {
        const item = Store.getCardioSessionsSorted().find((c) => c.id === UI.viewingRouteSessionId);
        if (!item) return;
        $('cardioRouteModal')?.classList.add('hidden');
        $('aiAssistantBtn')?.click();
        setTimeout(() => {
          const inp = $('aiChatInput');
          if (inp) {
            inp.value = `Analise minha corrida "${item.title}" de ${formatNumber(item.distanceKm, 2)} km em ${item.durationText || `${Math.round((item.durationSec || 0) / 60)} min`} (ritmo ${item.pace || '—'}/km, elevação +${item.elevationGainM || 0} m, ${formatInt(item.caloriesKcal)} kcal${item.rpe ? `, esforço ${item.rpe}/10` : ''}). Como foi meu desempenho e o que devo comer para recuperar bem?`;
            $('aiChatForm')?.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
          }
        }, 200);
      });

      // Eventos do Estúdio de Stickers PNG Transparentes
      $('runStickerStudioCloseBtn')?.addEventListener('click', () => $('runStickerStudioModal')?.classList.add('hidden'));
      $('runStickerStudioModal')?.addEventListener('click', (e) => {
        if (e.target === $('runStickerStudioModal')) $('runStickerStudioModal').classList.add('hidden');
      });
      $('runStickerGrid')?.addEventListener('click', (e) => {
        const tile = e.target.closest('[data-pick-sticker]');
        if (!tile) return;
        UI.selectedStickerId = tile.dataset.pickSticker;
        document.querySelectorAll('#runStickerGrid .run-sticker-tile').forEach((t) => {
          t.classList.toggle('selected', t === tile);
        });
      });
      $('stickerCopyTextBtn')?.addEventListener('click', () => {
        const item = Store.getCardioSessionsSorted().find((c) => c.id === UI.stickerSessionId);
        if (!item) return;
        const dur = item.durationText || Exercises.formatDurationSec(item.durationSec || 0);
        const txt = `🏃 ${item.title || 'Corrida'} — NutriTrack Pro\n📏 Distância: ${formatNumber(item.distanceKm, 2)} km\n⏱️ Tempo: ${dur}${item.pace ? `\n⚡ Ritmo: ${item.pace} /km` : ''}\n🔥 Calorias: ${formatInt(item.caloriesKcal)} kcal`;
        if (navigator.clipboard) {
          navigator.clipboard.writeText(txt).then(() => showToast('📋 Resumo da corrida copiado!')).catch(() => {});
        }
      });
      $('stickerSavePngBtn')?.addEventListener('click', async () => {
        const item = Store.getCardioSessionsSorted().find((c) => c.id === UI.stickerSessionId);
        if (!item || !window.NutriRunStickers) return;
        try {
          const res = await window.NutriRunStickers.saveStickerPng(UI.selectedStickerId, item);
          showToast(res.native ? '✅ Sticker PNG transparente salvo na Galeria (Pictures/NutriTrack)!' : '✅ Sticker PNG transparente baixado!');
        } catch (err) {
          showToast(err?.message || 'Erro ao salvar sticker.', 'error');
        }
      });
      $('stickerCopyPngBtn')?.addEventListener('click', async () => {
        const item = Store.getCardioSessionsSorted().find((c) => c.id === UI.stickerSessionId);
        if (!item || !window.NutriRunStickers) return;
        try {
          const res = await window.NutriRunStickers.copyStickerPng(UI.selectedStickerId, item);
          if (res.copied) showToast('📋 Sticker PNG copiado! Agora cole direto no Story do Instagram.');
          else if (res.shared) showToast('📤 Escolha Instagram Stories ou WhatsApp para colar seu sticker!');
        } catch (err) {
          showToast(err?.message || 'Erro ao copiar sticker.', 'error');
        }
      });
      $('stickerShareMoreBtn')?.addEventListener('click', async () => {
        const item = Store.getCardioSessionsSorted().find((c) => c.id === UI.stickerSessionId);
        if (!item || !window.NutriRunStickers) return;
        try {
          const res = await window.NutriRunStickers.shareStickerNative(UI.selectedStickerId, item);
          if (res.downloaded) showToast('✅ Sticker PNG transparente baixado para compartilhar!');
        } catch (err) {
          showToast(err?.message || 'Erro ao compartilhar sticker.', 'error');
        }
      });
      $('cardioExportGpxBtn')?.addEventListener('click', () => {
        const item = Store.getCardioSessionsSorted().find((c) => c.id === UI.viewingRouteSessionId);
        if (!item || !item.routePoints?.length) {
          showToast('Esta corrida não possui rota GPS para exportar.', 'warn');
          return;
        }
        const xml = window.NutriGpsTracker.buildGpxXml(item);
        const blob = new Blob([xml], { type: 'application/gpx+xml' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `nutritrack-${item.date || 'corrida'}.gpx`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('⬇️ Arquivo .GPX exportado!');
      });
    }

    // Construtor de Treinos Personalizados
    $('openNewTemplateBtn')?.addEventListener('click', () => {
      resetTemplateBuilder();
      $('workoutBuilderCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      $('tplName')?.focus();
    });
    $('cancelTplEditBtn')?.addEventListener('click', resetTemplateBuilder);

    const renderTplSearchSuggestions = (q) => {
      const box = $('tplExerciseSuggestions');
      if (!box || !Exercises) return;
      const matches = Exercises.searchExercises(q).slice(0, 12);
      if (matches.length === 0) {
        box.innerHTML = '<div class="suggestion-section-label">Nenhum exercício encontrado</div>';
      } else {
        box.innerHTML = matches.map((ex) => `
          <button type="button" class="suggestion-item" data-pick-tpl-ex="${escapeHtml(ex.id)}">
            <div>
              <strong>${escapeHtml(ex.namePt)}</strong>
              <div class="small muted">${escapeHtml(ex.group)} • ${escapeHtml(ex.equipment)}</div>
            </div>
            <span class="badge badge-accent">+ Adicionar</span>
          </button>
        `).join('');
      }
      box.classList.remove('hidden');
    };

    $('tplExerciseSearch')?.addEventListener('focus', (e) => renderTplSearchSuggestions(e.target.value));
    $('tplExerciseSearch')?.addEventListener('input', (e) => renderTplSearchSuggestions(e.target.value));
    $('tplExerciseSuggestions')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-tpl-ex]');
      if (btn) addExerciseToDraftTemplate(btn.dataset.pickTplEx);
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#tplExerciseSearch') && !e.target.closest('#tplExerciseSuggestions')) {
        $('tplExerciseSuggestions')?.classList.add('hidden');
      }
    });

    $('tplDraftExercisesList')?.addEventListener('input', (e) => {
      const inp = e.target.closest('[data-tpl-draft-field]');
      if (!inp) return;
      const idx = Number(inp.dataset.tplDraftIdx);
      const field = inp.dataset.tplDraftField;
      if (UI.draftTemplateExercises[idx]) {
        UI.draftTemplateExercises[idx][field] = field === 'targetReps' ? inp.value : Number(inp.value);
      }
    });
    $('tplDraftExercisesList')?.addEventListener('click', (e) => {
      const del = e.target.closest('[data-tpl-draft-del]');
      if (del) {
        UI.draftTemplateExercises.splice(Number(del.dataset.tplDraftDel), 1);
        renderTemplateDraftList();
        return;
      }
      const up = e.target.closest('[data-tpl-draft-up]');
      if (up) {
        const idx = Number(up.dataset.tplDraftUp);
        if (idx > 0) {
          const tmp = UI.draftTemplateExercises[idx - 1];
          UI.draftTemplateExercises[idx - 1] = UI.draftTemplateExercises[idx];
          UI.draftTemplateExercises[idx] = tmp;
          renderTemplateDraftList();
        }
      }
    });

    $('workoutTemplateForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        const editId = $('tplEditId').value || null;
        Store.saveWorkoutTemplate({
          id: editId,
          name: $('tplName').value,
          description: $('tplDesc').value,
          defaultRestSec: $('tplDefaultRest').value,
          exercises: UI.draftTemplateExercises
        });
        resetTemplateBuilder();
        renderWorkoutTemplatesTab();
        showToast(editId ? 'Treino personalizado atualizado!' : '📋 Treino personalizado salvo! Pronto para iniciar.');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('workoutTemplatesGrid')?.addEventListener('click', (e) => {
      const startBtn = e.target.closest('[data-start-tpl]');
      if (startBtn) { startWorkoutFromTemplate(startBtn.dataset.startTpl); return; }
      const editBtn = e.target.closest('[data-edit-tpl]');
      if (editBtn) { openEditTemplate(editBtn.dataset.editTpl); return; }
      const delBtn = e.target.closest('[data-del-tpl]');
      if (delBtn) {
        if (!confirm('Deseja excluir este treino personalizado?')) return;
        Store.deleteWorkoutTemplate(delBtn.dataset.delTpl);
        renderWorkoutTemplatesTab();
        showToast('Treino excluído.');
      }
    });

    // Banner global de treino em andamento
    $('awGlobalResumeBtn')?.addEventListener('click', () => {
      navigateTo('exercises');
      switchExerciseTab('templates');
      setTimeout(() => $('activeWorkoutRunnerCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
    });

    // Player de Treino Ativo
    $('activeWorkoutNotes')?.addEventListener('input', () => {
      if (UI.activeWorkout) persistActiveWorkout();
    });
    $('activeWorkoutExercisesList')?.addEventListener('input', (e) => {
      const inp = e.target.closest('[data-aw-input]');
      if (!inp || !UI.activeWorkout) return;
      const eIdx = Number(inp.dataset.awE);
      const sIdx = Number(inp.dataset.awS);
      const field = inp.dataset.awInput;
      const target = UI.activeWorkout.exercises[eIdx]?.sets[sIdx];
      if (target) {
        target[field] = inp.value;
        persistActiveWorkout();
      }
    });
    $('activeWorkoutExercisesList')?.addEventListener('click', (e) => {
      const addSetBtn = e.target.closest('[data-aw-add-set]');
      if (addSetBtn && UI.activeWorkout) {
        const eIdx = Number(addSetBtn.dataset.awAddSet);
        const ex = UI.activeWorkout.exercises[eIdx];
        if (ex) {
          const last = ex.sets[ex.sets.length - 1] || { weightKg: '', reps: 10 };
          ex.sets.push({ weightKg: last.weightKg, reps: last.reps, done: false });
          persistActiveWorkout();
          renderActiveWorkoutRunner();
        }
        return;
      }
      const removeExBtn = e.target.closest('[data-aw-remove-ex]');
      if (removeExBtn && UI.activeWorkout) {
        const eIdx = Number(removeExBtn.dataset.awRemoveEx);
        const ex = UI.activeWorkout.exercises[eIdx];
        if (!ex) return;
        const hasDone = ex.sets.some((s) => s.done);
        if (hasDone && !confirm(`Remover "${ex.namePt}" do treino atual? As séries já marcadas nele serão descartadas.`)) {
          return;
        }
        UI.activeWorkout.exercises.splice(eIdx, 1);
        UI.activeWorkout.modifiedLive = true;
        persistActiveWorkout();
        renderActiveWorkoutRunner();
        if (!$('awAddExPanel')?.classList.contains('hidden')) renderAwAddExResults();
        showToast(`🗑️ ${ex.namePt} removido deste treino.`);
        return;
      }
      const removeSetBtn = e.target.closest('[data-aw-remove-set]');
      if (removeSetBtn && UI.activeWorkout) {
        const [eIdx, sIdx] = removeSetBtn.dataset.awRemoveSet.split(':').map(Number);
        const ex = UI.activeWorkout.exercises[eIdx];
        if (ex && ex.sets.length > 1) {
          ex.sets.splice(sIdx, 1);
          persistActiveWorkout();
          renderActiveWorkoutRunner();
        }
        return;
      }
      const toggleBtn = e.target.closest('[data-aw-toggle-set]');
      if (toggleBtn && UI.activeWorkout) {
        const [eIdx, sIdx] = toggleBtn.dataset.awToggleSet.split(':').map(Number);
        const ex = UI.activeWorkout.exercises[eIdx];
        const st = ex?.sets[sIdx];
        if (st) {
          st.done = !st.done;
          persistActiveWorkout();
          renderActiveWorkoutRunner();
          if (st.done) {
            startRestTimer(ex.restSec || 90);
          }
        }
      }
    });

    $('awToggleAddExBtn')?.addEventListener('click', () => {
      const panel = $('awAddExPanel');
      if (!panel) return;
      const willOpen = panel.classList.contains('hidden');
      panel.classList.toggle('hidden', !willOpen);
      if (willOpen) {
        populateAwAddExGroups();
        renderAwAddExResults();
        $('awAddExSearch')?.focus();
      }
    });
    $('awAddExSearch')?.addEventListener('input', renderAwAddExResults);
    $('awAddExGroup')?.addEventListener('change', renderAwAddExResults);
    $('awAddExResults')?.addEventListener('click', (e) => {
      const pickBtn = e.target.closest('[data-aw-pick-ex]');
      if (pickBtn) {
        addExerciseToActiveWorkout(pickBtn.dataset.awPickEx);
      }
    });

    $('restMinus15Btn')?.addEventListener('click', () => {
      if (UI.restEndAtMs) {
        UI.restEndAtMs = Math.max(Date.now() + 5000, UI.restEndAtMs - 15000);
        UI.restTimerSecLeft = Math.max(5, Math.ceil((UI.restEndAtMs - Date.now()) / 1000));
        persistActiveWorkout();
      } else {
        UI.restTimerSecLeft = Math.max(5, UI.restTimerSecLeft - 15);
      }
      if ($('restTimerDisplay')) $('restTimerDisplay').textContent = Exercises.formatDurationSec(UI.restTimerSecLeft);
    });
    $('restPlus15Btn')?.addEventListener('click', () => {
      if (UI.restEndAtMs) {
        UI.restEndAtMs += 15000;
        UI.restTimerSecLeft = Math.ceil((UI.restEndAtMs - Date.now()) / 1000);
        persistActiveWorkout();
      } else {
        UI.restTimerSecLeft += 15;
      }
      if ($('restTimerDisplay')) $('restTimerDisplay').textContent = Exercises.formatDurationSec(UI.restTimerSecLeft);
    });
    $('restSkipBtn')?.addEventListener('click', stopRestTimer);

    $('finishActiveWorkoutBtn')?.addEventListener('click', () => {
      if (!UI.activeWorkout) return;
      try {
        const elapsedSec = Math.max(60, Math.floor((Date.now() - UI.activeWorkout.startedAtMs) / 1000));
        // Salva preferencialmente as séries marcadas como concluídas (ou todas preenchidas caso o usuário não tenha clicado ✓)
        const anyDone = UI.activeWorkout.exercises.some((ex) => ex.sets.some((s) => s.done));
        const exercisesPayload = UI.activeWorkout.exercises.map((ex) => ({
          exerciseId: ex.exerciseId,
          namePt: ex.namePt,
          group: ex.group,
          sets: ex.sets.filter((s) => (anyDone ? s.done : (Number(s.reps) > 0 || Number(s.weightKg) > 0)))
        }));
        Store.saveStrengthSession({
          date: getTodayISO(),
          templateId: UI.activeWorkout.templateId,
          templateName: UI.activeWorkout.templateName,
          durationSec: elapsedSec,
          exercises: exercisesPayload,
          notes: $('activeWorkoutNotes')?.value || ''
        });

        // Se o usuário marcou para atualizar a ficha original com os exercícios editados ao vivo
        if ($('awSyncTemplateCheck')?.checked && UI.activeWorkout.templateId && UI.activeWorkout.exercises.length > 0) {
          const origTpl = Store.getWorkoutTemplates().find((t) => t.id === UI.activeWorkout.templateId);
          if (origTpl) {
            Store.saveWorkoutTemplate({
              ...origTpl,
              exercises: UI.activeWorkout.exercises.map((ex) => ({
                exerciseId: ex.exerciseId,
                namePt: ex.namePt,
                group: ex.group || '',
                targetSets: Math.max(1, ex.sets.length),
                targetReps: ex.targetReps || '10-12',
                restSec: ex.restSec || origTpl.defaultRestSec || 90
              }))
            });
          }
        }
        if ($('awSyncTemplateCheck')) $('awSyncTemplateCheck').checked = false;
        $('awAddExPanel')?.classList.add('hidden');
        if (UI.activeWorkoutClockId) clearInterval(UI.activeWorkoutClockId);
        UI.activeWorkoutClockId = null;
        UI.activeWorkout = null;
        stopRestTimer();
        clearPersistedActiveWorkout();
        updateActiveWorkoutGlobalBanner();
        if ($('activeWorkoutNotes')) $('activeWorkoutNotes').value = '';
        renderWorkoutTemplatesTab();
        switchExerciseTab('history');
        showToast('🏁 Treino salvo com todas as cargas e sincronizado no Dashboard!');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('cancelActiveWorkoutBtn')?.addEventListener('click', () => {
      if (!confirm('Deseja cancelar o treino em andamento sem salvar?')) return;
      if (UI.activeWorkoutClockId) clearInterval(UI.activeWorkoutClockId);
      UI.activeWorkoutClockId = null;
      UI.activeWorkout = null;
      stopRestTimer();
      clearPersistedActiveWorkout();
      updateActiveWorkoutGlobalBanner();
      renderActiveWorkoutRunner();
    });

    // Catálogo RepDB & Modais de Exercício / Carga Rápida
    ['exCatalogSearch', 'exCatalogGroupFilter', 'exCatalogEquipFilter'].forEach((id) => {
      $(id)?.addEventListener('input', () => { UI.catalogPageSize = 24; renderExerciseCatalogTab(); });
      $(id)?.addEventListener('change', () => { UI.catalogPageSize = 24; renderExerciseCatalogTab(); });
    });
    $('exCatalogLoadMoreBtn')?.addEventListener('click', () => {
      UI.catalogPageSize += 24;
      renderExerciseCatalogTab();
    });

    document.addEventListener('click', (e) => {
      const detailBtn = e.target.closest('[data-open-ex-detail]');
      if (detailBtn) { openExerciseDetailModal(detailBtn.dataset.openExDetail); return; }
      const qlogBtn = e.target.closest('[data-quick-log-ex]');
      if (qlogBtn) { openQuickLoadModal(qlogBtn.dataset.quickLogEx); return; }
      const addTplBtn = e.target.closest('[data-add-ex-tpl]');
      if (addTplBtn) {
        addExerciseToDraftTemplate(addTplBtn.dataset.addExTpl);
        switchExerciseTab('templates');
        $('workoutBuilderCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        showToast('Exercício adicionado ao treino em montagem!');
      }
    });

    window.openExerciseDetailModal = openExerciseDetailModal;
    // Fecha modal de detalhe de exercício
    $('closeExDetailModalBtn')?.addEventListener('click', () => $('exerciseDetailModal')?.classList.add('hidden'));
    $('exerciseDetailModal')?.addEventListener('click', (e) => {
      if (e.target === $('exerciseDetailModal')) $('exerciseDetailModal').classList.add('hidden');
    });
    $('exDetailToggleAnimBtn')?.addEventListener('click', () => {
      UI.exDetailPaused = !UI.exDetailPaused;
      $('exDetailToggleAnimBtn').textContent = UI.exDetailPaused ? '▶️ Reproduzir animação' : '⏸️ Pausar animação';
    });
    $('exDetailQuickLogBtn')?.addEventListener('click', () => {
      const id = UI.exDetailCurrentId;
      $('exerciseDetailModal')?.classList.add('hidden');
      if (id) openQuickLoadModal(id);
    });
    $('exDetailAddToTplBtn')?.addEventListener('click', () => {
      const id = UI.exDetailCurrentId;
      $('exerciseDetailModal')?.classList.add('hidden');
      if (id) {
        addExerciseToDraftTemplate(id);
        switchExerciseTab('templates');
        $('workoutBuilderCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        showToast('Exercício adicionado ao treino em montagem!');
      }
    });

    // Modal Carga Rápida
    $('closeQuickLoadModalBtn')?.addEventListener('click', () => $('quickLoadModal')?.classList.add('hidden'));
    $('quickLoadModal')?.addEventListener('click', (e) => {
      if (e.target === $('quickLoadModal')) $('quickLoadModal').classList.add('hidden');
    });
    $('quickLoadAddSetBtn')?.addEventListener('click', () => {
      const list = $('quickLoadSetsList');
      const count = list.querySelectorAll('.aw-set-row').length;
      const lastW = list.querySelector('.aw-set-row:last-child .ql-weight')?.value || '';
      const lastR = list.querySelector('.aw-set-row:last-child .ql-reps')?.value || '10';
      const row = document.createElement('div');
      row.className = 'aw-set-row';
      row.innerHTML = `
        <span class="small muted"><strong>#${count + 1}</strong></span>
        <input type="number" class="input input-xs ql-weight" step="0.5" min="0" placeholder="Carga (kg)" value="${escapeHtml(lastW)}" />
        <input type="number" class="input input-xs ql-reps" step="1" min="0" placeholder="Repetições" value="${escapeHtml(lastR)}" />
        <button type="button" class="icon-btn" data-ql-rm="${count}" title="Remover série">✕</button>
      `;
      list.appendChild(row);
    });
    $('quickLoadSetsList')?.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-ql-rm]');
      if (rm) {
        rm.closest('.aw-set-row')?.remove();
        $('quickLoadSetsList').querySelectorAll('.aw-set-row').forEach((r, idx) => {
          const sp = r.querySelector('strong');
          if (sp) sp.textContent = `#${idx + 1}`;
        });
      }
    });
    $('quickLoadForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      try {
        const exId = $('quickLoadExId').value;
        const ex = Exercises.getExerciseById(exId);
        if (!ex) return;
        const sets = [];
        $('quickLoadSetsList').querySelectorAll('.aw-set-row').forEach((row) => {
          const w = Number(row.querySelector('.ql-weight')?.value) || 0;
          const r = Number(row.querySelector('.ql-reps')?.value) || 0;
          if (w > 0 || r > 0) sets.push({ weightKg: w, reps: r, done: true });
        });
        if (sets.length === 0) {
          showToast('Preencha ao menos uma série com carga ou repetições.', 'warn');
          return;
        }
        Store.logQuickExerciseLoad({
          date: $('quickLoadDate').value,
          exerciseId: ex.id,
          namePt: ex.namePt,
          group: ex.group,
          sets,
          notes: $('quickLoadNotes').value
        });
        $('quickLoadModal').classList.add('hidden');
        if (UI.activeView === 'exercises') renderExercisesView();
        showToast(`💾 Cargas de ${ex.namePt} salvas no histórico!`);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Histórico & Gráfico de Carga
    $('exHistorySelect')?.addEventListener('change', (e) => renderExerciseLoadChart(e.target.value));
    $('strengthHistoryList')?.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-strength]');
      if (del) {
        if (!confirm('Deseja excluir este treino do histórico?')) return;
        Store.deleteStrengthSession(del.dataset.delStrength);
        renderExerciseHistoryTab();
        showToast('Treino removido do histórico.');
      }
    });

    // --- VIEW: PERFIL CORPORAL & ANAMNESE ---
    $('reopenAnamnesisBtn').addEventListener('click', () => openOnboarding(true));
    $('recalcProfileBtn').addEventListener('click', recalculateProfileEstimates);

    $('obCloseBtn').addEventListener('click', closeOnboarding);
    const syncObTrainingFields = () => {
      const noStr = $('obStrengthFreq').value !== '' && Number($('obStrengthFreq').value) <= 0;
      $('obStrengthMin').disabled = noStr;
      $('obStrengthFasted').disabled = noStr;
      if (noStr) { $('obStrengthMin').value = ''; $('obStrengthFasted').value = 'false'; }

      const noCardio = $('obCardioFreq').value !== '' && Number($('obCardioFreq').value) <= 0;
      $('obCardioKm').disabled = noCardio;
      $('obCardioPace').disabled = noCardio;
      $('obCardioFasted').disabled = noCardio;
      if (noCardio) { $('obCardioKm').value = ''; $('obCardioPace').value = ''; $('obCardioFasted').value = 'false'; }
    };
    $('obStrengthFreq').addEventListener('input', syncObTrainingFields);
    $('obCardioFreq').addEventListener('input', syncObTrainingFields);

    $('obPrevBtn').addEventListener('click', () => {
      if (UI.obStep > 1) goToOnboardingStep(UI.obStep - 1);
    });
    $('obNextBtn').addEventListener('click', () => {
      if (validateOnboardingStep(UI.obStep)) {
        goToOnboardingStep(UI.obStep + 1);
      }
    });
    $('obFinishBtn').addEventListener('click', finishOnboarding);

    $('obImportJsonInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          runSafeJsonImport(reader.result, {
            skipConfirm: true,
            afterImport: () => {
              closeOnboarding();
              showToast('Backup importado com sucesso! Bem-vindo(a) de volta.');
              navigateTo('dashboard');
            }
          });
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          e.target.value = '';
        }
      };
      reader.readAsText(file);
    });

    $('profileForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const draft = readProfileFormDraft();
      Store.updateProfile({
        ...draft,
        bmr: Number($('profBmr').value),
        tdee: Number($('profTdee').value),
        caloriesGoal: Number($('profCalGoal').value),
        proteinGoal: Number($('profProtGoal').value),
        fatGoal: Number($('profFatGoal').value),
        carbsGoal: Number($('profCarbsGoal').value),
        fiberGoal: Number($('profFiberGoal').value),
        waterGoalLiters: Number($('profWaterGoal').value)
      });
      syncNativeWaterAlarms();
      renderProfileEnergyBreakdown(Store.state.profile);
      showToast('Perfil Corporal e metas salvos com sucesso!');
      renderSidebarGoals();
    });

    if ($('saveApiSettingsBtn') && $('usdaApiKeyInput')) {
      $('saveApiSettingsBtn').addEventListener('click', () => {
        if (Store.setUsdaApiKey) Store.setUsdaApiKey($('usdaApiKeyInput').value.trim());
        showToast('Chave salva somente neste aparelho (fora de backups e da nuvem)!');
      });
    }

    $('importJsonInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          runSafeJsonImport(reader.result, {
            afterImport: () => {
              syncAllNativeAlarms();
              showToast('Backup importado! Se precisar, clique em "Desfazer importação" no topo.');
              renderActiveView();
            }
          });
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          e.target.value = '';
        }
      };
      reader.readAsText(file);
    });

    $('clearRecordsBtn').addEventListener('click', () => {
      if (!confirm('Limpar todas as refeições, registros de água e pesagens (mantendo seu Perfil Corporal e o banco de alimentos)?')) return;
      Store.clearLogsOnly();
      syncAllNativeAlarms();
      showToast('Registros limpos com sucesso.');
      renderActiveView();
    });

    $('resetFreshAppBtn').addEventListener('click', async () => {
      if (!confirm('Reiniciar completamente o aplicativo em branco e abrir uma nova anamnese? Esta ação apaga todos os dados salvos neste navegador (mantendo apenas o tema visual).')) return;
      await Store.resetAllToFreshStart();
      renderActiveView();
      openOnboarding(false);
    });

    $('deleteAccountBtn')?.addEventListener('click', async () => {
      const isSignedIn = Boolean(Cloud && Cloud.user);
      const msg = isSignedIn
        ? 'ATENÇÃO: Esta ação excluirá PERMANENTEMENTE sua conta na nuvem, perfil, histórico alimentar, treinos, corridas, medicações, amigos e dados locais.\n\nPara confirmar, digite EXCLUIR:'
        : 'ATENÇÃO: Você não está conectado a uma conta na nuvem. Esta ação apagará permanentemente todos os seus dados locais neste aparelho.\n\nPara confirmar, digite EXCLUIR:';
      const typed = prompt(msg);
      if (typed === null) return;
      if (String(typed).trim().toUpperCase() !== 'EXCLUIR') {
        showToast('Exclusão cancelada (digite EXCLUIR para confirmar).', 'warn');
        return;
      }

      const btn = $('deleteAccountBtn');
      const prevTxt = btn ? btn.textContent : '';
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Excluindo...';
      }

      try {
        if (isSignedIn) {
          await Cloud.deleteAccountAndData();
          Store.init();
          showToast('Conta e todos os dados na nuvem e no aparelho foram excluídos.', 'success');
        } else {
          await Store.resetAllToFreshStart();
          showToast('Todos os dados locais foram excluídos permanentemente.', 'success');
        }
        renderActiveView();
        enforceAuthGate({ openOnboardingIfNeeded: false });
      } catch (err) {
        showToast(err?.message || 'Não foi possível concluir a exclusão da conta.', 'error');
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = prevTxt;
        }
      }
    });
  }

  // =========================================================================
  // NUVEM & AUTENTICAÇÃO POR CÓDIGO NO E-MAIL (SUPABASE OTP)
  // =========================================================================

  let authPendingEmail = '';

  function isUserAuthenticated() {
    return Boolean(Cloud && Cloud.user);
  }

  function updateAuthGateOfflineNotice() {
    const offlineBox = $('authGateOfflineBox');
    if (!offlineBox) return;
    const isOfflineOrUnconfigured = !navigator.onLine || (Cloud && !Cloud.isConfigured());
    offlineBox.classList.toggle('hidden', isUserAuthenticated() || !isOfflineOrUnconfigured);
  }

  function setAuthBootSplashMessage(msg) {
    const el = $('authBootStatusText');
    if (el && msg) el.textContent = msg;
  }

  function enforceAuthGate(options = {}) {
    const { openOnboardingIfNeeded = true, defaultMode = 'login' } = options;
    const modal = $('cloudAuthModal');
    const closeBtn = $('closeCloudAuthModalBtn');

    if (Cloud && !Cloud.authReady) {
      document.body.classList.add('auth-checking');
      document.body.classList.remove('auth-locked');
      return false;
    }

    const wasHiddenShell = document.body.classList.contains('auth-locked') || document.body.classList.contains('auth-checking');
    document.body.classList.remove('auth-checking');

    if (!isUserAuthenticated()) {
      const alreadyMandatoryOpen = Boolean(
        document.body.classList.contains('auth-locked') &&
        modal &&
        !modal.classList.contains('hidden') &&
        modal.classList.contains('auth-gate-mandatory')
      );
      document.body.classList.add('auth-locked');
      closeOnboarding();
      if (modal) {
        modal.classList.add('auth-gate-mandatory');
        modal.classList.remove('hidden');
      }
      closeBtn?.classList.add('hidden');
      updateAuthGateOfflineNotice();
      if (!alreadyMandatoryOpen) {
        const savedEmail = Store.state?.profile?.email || '';
        if ($('cloudLoginEmail') && !$('cloudLoginEmail').value) $('cloudLoginEmail').value = savedEmail;
        if ($('cloudSignupEmail') && !$('cloudSignupEmail').value) $('cloudSignupEmail').value = savedEmail;
        if ($('cloudEmailInput') && !$('cloudEmailInput').value) $('cloudEmailInput').value = savedEmail;
        switchCloudAuthMode(defaultMode);
      }
      return false;
    }

    document.body.classList.remove('auth-locked');
    modal?.classList.remove('auth-gate-mandatory');
    modal?.classList.add('hidden');
    closeBtn?.classList.remove('hidden');
    $('authGateOfflineBox')?.classList.add('hidden');
    $('cloudAuthInfoBanner')?.classList.add('hidden');

    if (openOnboardingIfNeeded && !Store.state.onboardingCompleted && !Store.lastCorruptionEvent) {
      openOnboarding(false);
    } else if (Store.state.onboardingCompleted) {
      closeOnboarding();
    }

    if (wasHiddenShell) {
      applyTheme(Store.state.settings.theme || 'dark');
      renderActiveView();
      syncAllNativeAlarms();
    }
    return true;
  }

  function switchCloudAuthMode(mode = 'login') {
    const loginTab = $('authTabLoginBtn');
    const signupTab = $('authTabSignupBtn');
    const tabsWrap = loginTab?.parentElement;
    const loginForm = $('cloudPasswordLoginForm');
    const signupForm = $('cloudPasswordSignupForm');
    const magicForm = $('cloudEmailStepForm');
    const otpForm = $('cloudOtpStepForm');
    const magicToggle = $('cloudMagicLinkToggleWrap');

    loginForm?.classList.add('hidden');
    signupForm?.classList.add('hidden');
    magicForm?.classList.add('hidden');
    otpForm?.classList.add('hidden');

    if (mode === 'magic') {
      tabsWrap?.classList.add('hidden');
      magicToggle?.classList.add('hidden');
      magicForm?.classList.remove('hidden');
      $('cloudEmailInput')?.focus();
      return;
    }

    tabsWrap?.classList.remove('hidden');
    magicToggle?.classList.remove('hidden');
    const isSignup = mode === 'signup';
    loginTab?.classList.toggle('active', !isSignup);
    loginTab?.setAttribute('aria-selected', String(!isSignup));
    signupTab?.classList.toggle('active', isSignup);
    signupTab?.setAttribute('aria-selected', String(isSignup));

    if (isSignup) {
      signupForm?.classList.remove('hidden');
      $('cloudSignupEmail')?.focus();
    } else {
      loginForm?.classList.remove('hidden');
      $('cloudLoginEmail')?.focus();
    }
  }

  function openCloudAuthModal(defaultMode = 'login') {
    authPendingEmail = '';
    const savedEmail = Store.state?.profile?.email || '';
    if ($('cloudLoginEmail')) $('cloudLoginEmail').value = savedEmail;
    if ($('cloudSignupEmail')) $('cloudSignupEmail').value = savedEmail;
    if ($('cloudEmailInput')) $('cloudEmailInput').value = savedEmail;
    if ($('cloudLoginPassword')) $('cloudLoginPassword').value = '';
    if ($('cloudSignupPassword')) $('cloudSignupPassword').value = '';
    if ($('cloudSignupPasswordConfirm')) $('cloudSignupPasswordConfirm').value = '';
    if ($('cloudOtpInput')) $('cloudOtpInput').value = '';
    $('cloudAuthInfoBanner')?.classList.add('hidden');
    const modal = $('cloudAuthModal');
    if (modal) {
      modal.classList.toggle('auth-gate-mandatory', !isUserAuthenticated());
      modal.classList.remove('hidden');
    }
    $('closeCloudAuthModalBtn')?.classList.toggle('hidden', !isUserAuthenticated());
    updateAuthGateOfflineNotice();
    switchCloudAuthMode(defaultMode);
  }

  function closeCloudAuthModal() {
    if (!isUserAuthenticated()) return;
    $('cloudAuthModal')?.classList.remove('auth-gate-mandatory');
    $('cloudAuthModal')?.classList.add('hidden');
  }

  function renderCloudStatusUI(snap) {
    if (!Cloud) return;
    const state = snap || {
      user: Cloud.user,
      status: Cloud.status,
      lastSyncedAt: Cloud.lastSyncedAt,
      lastError: Cloud.lastError
    };
    const loggedIn = Boolean(state.user);
    const email = state.user?.email || '';

    const statusLabels = {
      synced: 'Sincronizado',
      syncing: 'Sincronizando...',
      offline: 'Offline (salvo local)',
      error: 'Erro na nuvem',
      disconnected: 'Local (não conectado)'
    };

    // 1. Sidebar footer (compacto)
    const dot = $('sidebarCloudDot');
    const txt = $('sidebarCloudText');
    const loginBtn = $('sidebarLoginBtn');
    const syncBtn = $('sidebarSyncNowBtn');
    const logoutBtn = $('sidebarLogoutBtn');
    if (dot && txt) {
      dot.className = `cloud-dot ${state.status}`;
      if (loggedIn) {
        txt.textContent = email;
        txt.title = `${email} — ${statusLabels[state.status] || state.status}`;
        loginBtn?.classList.add('hidden');
        syncBtn?.classList.remove('hidden');
        syncBtn?.classList.toggle('is-syncing', state.status === 'syncing');
        logoutBtn?.classList.remove('hidden');
      } else {
        txt.textContent = state.status === 'offline' ? 'Modo offline (local)' : 'Nuvem não conectada';
        txt.title = '';
        loginBtn?.classList.remove('hidden');
        syncBtn?.classList.add('hidden');
        logoutBtn?.classList.add('hidden');
      }
    }

    // 2. Perfil Corporal card
    const setEmail = $('settingsCloudEmail');
    const setMeta = $('settingsCloudMeta');
    const setBadge = $('settingsCloudBadge');
    const setLogin = $('settingsCloudLoginBtn');
    const setSync = $('settingsCloudSyncBtn');
    const setLogout = $('settingsCloudLogoutBtn');
    if (setEmail && setMeta && setBadge) {
      if (loggedIn) {
        setEmail.textContent = email;
        const timeStr = state.lastSyncedAt
          ? new Date(state.lastSyncedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
          : '';
        setMeta.textContent = state.status === 'synced' && timeStr
          ? `Sincronização automática ativa • Última às ${timeStr}`
          : (state.lastError || statusLabels[state.status] || 'Conectado');
        setBadge.textContent = statusLabels[state.status] || 'Conectado';
        setBadge.className = `badge ${state.status === 'synced' ? 'badge-accent' : (state.status === 'error' ? 'badge-danger' : 'badge-warn')}`;
        setLogin?.classList.add('hidden');
        setSync?.classList.remove('hidden');
        setLogout?.classList.remove('hidden');
      } else {
        setEmail.textContent = 'Não conectado';
        setMeta.textContent = 'Dados salvos apenas neste dispositivo';
        setBadge.textContent = 'Local';
        setBadge.className = 'badge badge-neutral';
        setLogin?.classList.remove('hidden');
        setSync?.classList.add('hidden');
        setLogout?.classList.add('hidden');
      }
    }

    // 3. Banner na tela de boas-vindas (Onboarding Step 1)
    const obTitle = $('obCloudBannerTitle');
    const obDesc = $('obCloudBannerDesc');
    const obBtn = $('obOpenLoginBtn');
    const obGoogleBtn = $('obGoogleLoginBtn');
    if (obTitle && obDesc && obBtn) {
      if (loggedIn) {
        obTitle.textContent = `✅ E-mail vinculado: ${email}`;
        obDesc.textContent = 'Complete os passos abaixo que seu perfil e suas metas já serão salvos automaticamente na nuvem.';
        obBtn.classList.add('hidden');
        obGoogleBtn?.classList.add('hidden');
      } else {
        obTitle.textContent = '☁️ Sincronizar entre celular e PC com sua conta';
        obDesc.textContent = 'Entre rapidamente com sua conta Google (Gmail) ou com e-mail e senha para acessar de qualquer aparelho.';
        obBtn.classList.remove('hidden');
        obGoogleBtn?.classList.remove('hidden');
      }
    }

    if (snap?.eventType === 'oauth_processing') {
      setAuthBootSplashMessage('Validando sua conta Google...');
      document.body.classList.add('auth-checking');
      return;
    }

    if (snap?.eventType === 'auth_ready') {
      enforceAuthGate({ openOnboardingIfNeeded: true });
    } else if (snap?.eventType === 'signed_out') {
      enforceAuthGate({ openOnboardingIfNeeded: false });
    } else if (snap?.eventType === 'remote_applied') {
      enforceAuthGate({ openOnboardingIfNeeded: true });
      applyTheme(Store.state.settings.theme || 'dark');
      if (Store.state.onboardingCompleted) {
        closeOnboarding();
      }
      syncAllNativeAlarms();
      renderActiveView();
      showToast('Dados sincronizados da sua conta na nuvem!');
    } else if (snap?.eventType === 'migrated_to_cloud') {
      enforceAuthGate({ openOnboardingIfNeeded: true });
      showToast('Seus dados locais foram salvos com segurança na sua conta!');
    } else if (snap?.eventType === 'synced_new_account') {
      enforceAuthGate({ openOnboardingIfNeeded: true });
      showToast(`Conta ${email} conectada com sucesso!`);
    } else if (snap?.eventType === 'oauth_signed_in') {
      enforceAuthGate({ openOnboardingIfNeeded: true });
      showToast(`Conta Google ${email} conectada com sucesso!`);
    } else if (snap?.eventType === 'auth_url_error' && snap?.lastError) {
      enforceAuthGate({ openOnboardingIfNeeded: false });
      showToast(snap.lastError, 'error');
    } else {
      updateAuthGateOfflineNotice();
    }
  }

  async function handleCloudLogout() {
    if (!Cloud) return;
    const hasUnsynced = typeof Cloud.hasUnsyncedLocalChanges === 'function' && Cloud.hasUnsyncedLocalChanges();

    if (hasUnsynced && navigator.onLine) {
      showToast('☁️ Sincronizando suas últimas alterações antes de sair...', 'info');
      try {
        await Cloud.pushToCloud({ silent: true });
      } catch { /* reavalia abaixo */ }
    }

    const stillUnsynced = typeof Cloud.hasUnsyncedLocalChanges === 'function' && Cloud.hasUnsyncedLocalChanges();
    if (stillUnsynced) {
      const discardOk = confirm(
        '⚠️ ATENÇÃO: Há alterações locais registradas neste aparelho que AINDA NÃO FORAM ENVIADAS para a nuvem (modo offline ou falha de conexão).\n\n' +
        'Se você sair agora, essas alterações não sincronizadas serão APAGADAS deste aparelho.\n\n' +
        'Recomendação: cancele, conecte-se à internet (ou baixe um Backup JSON) antes de sair.\n\n' +
        'Deseja sair mesmo assim e descartar as alterações não sincronizadas?'
      );
      if (!discardOk) return;
      try {
        await Cloud.signOut(true, { forceDiscardUnsynced: true });
        showToast('Você saiu da conta (alterações locais não sincronizadas foram descartadas).', 'warn');
        renderActiveView();
        enforceAuthGate({ openOnboardingIfNeeded: false });
      } catch (err) {
        showToast(err.message || 'Erro ao sair da conta.', 'error');
      }
      return;
    }

    if (!confirm('Deseja sair desta conta?\n\nSeus dados sincronizados permanecem salvos na nuvem. Ao sair, os dados serão limpos deste aparelho para permitir entrar com outra conta.')) {
      return;
    }
    try {
      await Cloud.signOut(true);
      showToast('Você saiu da conta. Entre novamente quando quiser recuperar seus dados.');
      renderActiveView();
      enforceAuthGate({ openOnboardingIfNeeded: false });
    } catch (err) {
      if (err?.code === 'UNSYNCED_LOCAL_CHANGES') {
        const forceOk = confirm(
          '⚠️ Não foi possível enviar suas últimas alterações locais para a nuvem agora.\n\n' +
          'Deseja sair mesmo assim e apagar as alterações locais não sincronizadas?'
        );
        if (!forceOk) return;
        await Cloud.signOut(true, { forceDiscardUnsynced: true });
        showToast('Você saiu da conta.', 'warn');
        renderActiveView();
        enforceAuthGate({ openOnboardingIfNeeded: false });
        return;
      }
      showToast(err.message || 'Erro ao sair da conta.', 'error');
    }
  }

  function bindCloudEvents() {
    if (!Cloud) return;
    Cloud.subscribe((snap) => renderCloudStatusUI(snap));

    $('sidebarLoginBtn')?.addEventListener('click', () => openCloudAuthModal('login'));
    $('settingsCloudLoginBtn')?.addEventListener('click', () => openCloudAuthModal('login'));
    $('obOpenLoginBtn')?.addEventListener('click', () => openCloudAuthModal('signup'));

    const handleGoogleSignInClick = async (btn) => {
      if (!Cloud || typeof Cloud.signInWithGoogle !== 'function') return;
      const prevHtml = btn ? btn.innerHTML : '';
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span>⏳ Conectando ao Google...</span>';
      }
      try {
        await Cloud.signInWithGoogle();
      } catch (err) {
        showToast(err?.message || 'Erro ao iniciar login com Google.', 'error');
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = prevHtml;
        }
      }
    };
    $('cloudGoogleLoginBtn')?.addEventListener('click', () => handleGoogleSignInClick($('cloudGoogleLoginBtn')));
    $('obGoogleLoginBtn')?.addEventListener('click', () => handleGoogleSignInClick($('obGoogleLoginBtn')));
    $('closeCloudAuthModalBtn')?.addEventListener('click', closeCloudAuthModal);
    $('cloudAuthModal')?.addEventListener('click', (e) => {
      if (e.target === $('cloudAuthModal') && isUserAuthenticated()) closeCloudAuthModal();
    });
    $('authGateRetryBtn')?.addEventListener('click', () => {
      if (!navigator.onLine) {
        showToast('Ainda sem conexão. Verifique o Wi-Fi ou dados móveis.', 'warn');
        return;
      }
      global.location.reload();
    });
    global.addEventListener('online', () => {
      if (!isUserAuthenticated() && Cloud && !Cloud.isConfigured()) {
        global.location.reload();
        return;
      }
      updateAuthGateOfflineNotice();
    });
    global.addEventListener('offline', () => updateAuthGateOfflineNotice());

    $('authTabLoginBtn')?.addEventListener('click', () => switchCloudAuthMode('login'));
    $('authTabSignupBtn')?.addEventListener('click', () => switchCloudAuthMode('signup'));
    $('toggleMagicLinkModeBtn')?.addEventListener('click', () => switchCloudAuthMode('magic'));
    $('backToPasswordModeBtn')?.addEventListener('click', () => switchCloudAuthMode('login'));

    document.querySelectorAll('[data-toggle-pass]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = $(btn.dataset.togglePass);
        if (!target) return;
        const showing = target.type === 'text';
        target.type = showing ? 'password' : 'text';
        const icon = btn.querySelector('.material-symbols-outlined');
        if (icon) icon.textContent = showing ? 'visibility' : 'visibility_off';
        else btn.textContent = showing ? '👁️' : '🙈';
      });
    });

    $('cloudPasswordLoginForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = $('cloudLoginEmail').value.trim();
      const pwd = $('cloudLoginPassword').value;
      const btn = $('cloudLoginSubmitBtn');
      const prevHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span>Entrando...</span>';
      try {
        await Cloud.signInWithPassword(email, pwd);
        enforceAuthGate({ openOnboardingIfNeeded: true });
        showToast(`Bem-vindo(a)! Conta ${email} conectada e sincronizada.`);
        renderActiveView();
        syncAllNativeAlarms();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = prevHtml;
      }
    });

    $('cloudPasswordSignupForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = $('cloudSignupEmail').value.trim();
      const pwd = $('cloudSignupPassword').value;
      const confirmPwd = $('cloudSignupPasswordConfirm').value;
      if (pwd !== confirmPwd) {
        showToast('As senhas digitadas não conferem.', 'warn');
        $('cloudSignupPasswordConfirm').focus();
        return;
      }
      const btn = $('cloudSignupSubmitBtn');
      const prevHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span>Criando conta...</span>';
      try {
        const res = await Cloud.signUpWithPassword(email, pwd);
        if (res.needsConfirmation) {
          const infoBanner = $('cloudAuthInfoBanner');
          if (infoBanner) {
            infoBanner.innerHTML = `<strong>Conta criada!</strong> Confirme o link enviado para <strong>${escapeHtml(email)}</strong> na sua caixa de entrada (ou pasta Spam) e depois clique em <strong>Entrar</strong>.`;
            infoBanner.classList.remove('hidden');
          }
          if ($('cloudLoginEmail')) $('cloudLoginEmail').value = email;
          switchCloudAuthMode('login');
          showToast(`Conta criada! Confirme o link enviado para ${email} para entrar.`, 'warn');
        } else {
          enforceAuthGate({ openOnboardingIfNeeded: true });
          showToast(`Conta ${email} criada e sincronizada na nuvem!`);
          renderActiveView();
        }
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = prevHtml;
      }
    });

    const triggerManualSync = async () => {
      try {
        const res = await Cloud.syncWithCloud({ silent: false });
        if (res.action === 'pulled') {
          showToast('Dados atualizados a partir da nuvem!');
        } else if (res.action === 'pushed_initial' || res.action === 'pushed_newer') {
          showToast('Alterações enviadas para a nuvem!');
        } else if (res.action === 'offline') {
          showToast('Você está offline. A sincronização ocorrerá quando a internet voltar.', 'warn');
        } else {
          showToast('Tudo já está sincronizado com a nuvem!');
        }
      } catch (err) {
        showToast(err.message || 'Não foi possível sincronizar agora.', 'error');
      }
    };

    $('sidebarSyncNowBtn')?.addEventListener('click', triggerManualSync);
    $('settingsCloudSyncBtn')?.addEventListener('click', triggerManualSync);
    $('sidebarLogoutBtn')?.addEventListener('click', handleCloudLogout);
    $('settingsCloudLogoutBtn')?.addEventListener('click', handleCloudLogout);

    $('cloudEmailStepForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = $('cloudEmailInput').value.trim();
      const btn = $('sendOtpBtn');
      const prevHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span>Enviando link...</span>';
      try {
        const res = await Cloud.sendEmailOtp(email);
        authPendingEmail = res.email;
        $('cloudSentEmailLabel').textContent = res.email;
        $('cloudEmailStepForm').classList.add('hidden');
        $('cloudOtpStepForm').classList.remove('hidden');
        $('cloudOtpInput').value = '';
        showToast(`Link de acesso enviado para ${res.email}! Abra seu e-mail e clique em Entrar.`);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = prevHtml;
      }
    });

    $('cloudOtpStepForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = $('cloudOtpInput').value.trim();
      const btn = $('verifyOtpBtn');
      const prevHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span>Validando...</span>';
      try {
        await Cloud.verifyEmailOtp(authPendingEmail, code);
        enforceAuthGate({ openOnboardingIfNeeded: true });
        showToast(`Bem-vindo(a)! Conta ${authPendingEmail} conectada e sincronizada.`);
        renderActiveView();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = prevHtml;
      }
    });

    $('resendOtpBtn')?.addEventListener('click', async () => {
      if (!authPendingEmail) return;
      try {
        await Cloud.sendEmailOtp(authPendingEmail);
        showToast(`Novo link de acesso enviado para ${authPendingEmail}!`);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('changeAuthEmailBtn')?.addEventListener('click', () => {
      $('cloudOtpStepForm').classList.add('hidden');
      $('cloudEmailStepForm').classList.remove('hidden');
      $('cloudEmailInput').focus();
    });
  }

  // =========================================================================
  // PWA: SERVICE WORKER (OFFLINE) E BOTÃO DE INSTALAÇÃO
  // =========================================================================

  let deferredPwaPrompt = null;

  function initPWA() {
    const isSecureContext =
      global.location.protocol === 'https:' ||
      global.location.hostname === 'localhost' ||
      global.location.hostname === '127.0.0.1';

    if ('serviceWorker' in navigator && isSecureContext) {
      let swReloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', async () => {
        if (swReloading) return;
        // Não interrompe treino em andamento com reload automático
        if (UI.activeWorkout) {
          showToast('🔄 Nova versão pronta — será aplicada após finalizar seu treino.');
          return;
        }
        swReloading = true;
        try {
          if (Cloud && Cloud.pendingPush && Cloud.user && navigator.onLine) {
            await Cloud.pushToCloud();
          }
        } catch (e) {}
        global.location.reload();
      });
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          try { reg.update(); } catch (e) {}
        })
        .catch((err) => {
          console.warn('Service Worker não registrado:', err);
        });
    }

    const installBtn = $('pwaInstallBtn');
    global.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPwaPrompt = e;
      if (installBtn) installBtn.classList.remove('hidden');
    });

    global.addEventListener('appinstalled', () => {
      deferredPwaPrompt = null;
      if (installBtn) installBtn.classList.add('hidden');
      showToast('NutriTrack instalado na tela inicial!');
    });

    if (installBtn) {
      installBtn.addEventListener('click', async () => {
        if (!deferredPwaPrompt) return;
        deferredPwaPrompt.prompt();
        const choice = await deferredPwaPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          deferredPwaPrompt = null;
          installBtn.classList.add('hidden');
        }
      });
    }
  }

  // =========================================================================
  // BOOTSTRAP
  // =========================================================================

  function bootstrap() {
    Store.init();
    loadReconStateFromSettings();
    populateStaticSelects();
    applyTheme(Store.state.settings.theme || 'dark');

    $('globalDateInput').value = UI.activeDate;
    $('mealDate').value = UI.activeDate;
    $('weightDate').value = UI.activeDate;

    bindEvents();
    bindCloudEvents();
    renderActiveView();
    renderCloudStatusUI();
    initPWA();
    startMedicationReminderEngine();
    startExerciseAnimationLoop();
    restorePersistedActiveWorkout();
    if (global.NutriAssistant) {
      global.NutriAssistant.init({
        Store,
        Parser,
        getActiveDate: () => UI.activeDate,
        showToast,
        onApplySuggestedMeal: (suggestion) => {
          const catTimeMap = {
            'Café da manhã': '08:00',
            'Lanche da manhã': '10:00',
            'Almoço': '12:30',
            'Lanche da tarde': '15:30',
            'Jantar': '20:00',
            'Ceia': '22:00',
            'Outros': '19:30'
          };
          const timeStr = catTimeMap[suggestion.categoria] || '20:00';
          const lines = [timeStr];
          for (const it of suggestion.itens || []) {
            const qtyStr = String(it.quantidade).replace('.', ',');
            const unitStr = it.unidade || 'g';
            const cleanName = String(it.nome || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
            lines.push(`${qtyStr} ${unitStr} de ${cleanName}`);
          }
          navigateTo('meals');
          switchMealMode('text');
          const dateInput = $('mealDate');
          if (dateInput) dateInput.value = UI.activeDate;
          const pasteEl = $('mealPasteInput');
          if (pasteEl) {
            pasteEl.value = lines.join('\n');
          }
          handleAnalyzeText(false);
          showToast('✨ Sugestão carregada! Confira os valores abaixo e clique em Confirmar e Salvar.');
        }
      });
    }
    if (Cloud) {
      const hasOAuthReturn = Boolean(
        (global.location?.search && /[?&]code=/.test(global.location.search)) ||
        (global.location?.hash && /access_token=/.test(global.location.hash))
      );
      if (hasOAuthReturn) {
        setAuthBootSplashMessage('Validando acesso com Google...');
      }
      Cloud.init(Store);
    } else {
      document.body.classList.remove('auth-checking');
      document.body.classList.add('auth-locked');
      openCloudAuthModal('login');
    }
    if (global.NutriSocial) {
      global.NutriSocial.init({
        Cloud,
        Store,
        showToast,
        getThemeChartColors,
        openCloudLogin: () => $('sidebarLoginBtn')?.click()
      });
    }

    renderDataSafetyBanner();
    global.addEventListener('nutritrack:storage-quota-error', (ev) => {
      UI.storageQuotaErrorMsg = ev?.detail?.message || 'Armazenamento local cheio! Exporte um backup JSON imediatamente.';
      renderDataSafetyBanner();
      showToast(UI.storageQuotaErrorMsg, 'error');
    });
  }

  function renderDataSafetyBanner() {
    const el = $('dataSafetyBanner');
    if (!el) return;
    const blocks = [];

    if (Store.hasUnresolvedCorruption && Store.hasUnresolvedCorruption()) {
      const q = Store.lastCorruptionEvent;
      if (Store.corruptionBannerDismissed) {
        blocks.push(`
          <div class="card" style="border-color:var(--rose);background:rgba(251,113,133,0.08);padding:10px 14px;">
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
              <span class="small">🔒 <strong>Sincronização pausada</strong> (corrupção local não resolvida). Restaure da nuvem, importe um backup ou recomece do zero.</span>
              <div class="btn-inline-wrap">
                <button type="button" class="btn btn-secondary btn-xs" id="safetyReopenQuarantineBtn">Ver opções</button>
              </div>
            </div>
          </div>
        `);
      } else {
        const titleTxt = q.saved
          ? '⚠️ Dados locais corrompidos detectados — cópia preservada em quarentena!'
          : '🚨 Dados locais corrompidos e armazenamento cheio — baixe a cópia agora!';
        const descTxt = q.saved
          ? `Não apagamos seu arquivo original (${formatInt(q.rawLength)} bytes salvos em segurança). O envio à nuvem fica bloqueado até você restaurar ou confirmar que deseja começar do zero.`
          : `Não foi possível gravar a cópia de quarentena no armazenamento local cheio (${formatInt(q.rawLength)} bytes mantidos em memória). Baixe o arquivo bruto antes de fechar o app.`;
        blocks.push(`
          <div class="card" style="border-color:var(--rose);background:rgba(251,113,133,0.10);padding:14px 16px;">
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
              <div>
                <strong style="color:var(--rose);">${titleTxt}</strong>
                <div class="small muted mt-4">${descTxt}</div>
              </div>
              <div class="btn-inline-wrap">
                <button type="button" class="btn btn-primary btn-xs" id="safetyExportQuarantineBtn">📥 Baixar cópia corrompida</button>
                <button type="button" class="btn btn-secondary btn-xs" id="safetyCloudRestoreBtn">☁️ Restaurar da nuvem</button>
                <button type="button" class="btn btn-danger-outline btn-xs" id="safetyStartFreshBtn">Começar do zero</button>
                <button type="button" class="btn btn-ghost btn-xs" id="safetyDismissQuarantineBtn">Minimizar</button>
              </div>
            </div>
          </div>
        `);
      }
    }

    if (UI.storageQuotaErrorMsg) {
      blocks.push(`
        <div class="card" style="border-color:#F59E0B;background:rgba(245,158,11,0.12);padding:12px 16px;">
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
            <div>
              <strong>⚠️ Armazenamento local cheio</strong>
              <div class="small muted">${escapeHtml(UI.storageQuotaErrorMsg)}</div>
            </div>
            <div class="btn-inline-wrap">
              <button type="button" class="btn btn-primary btn-xs" id="safetyExportBackupNowBtn">💾 Exportar backup agora</button>
              <button type="button" class="btn btn-ghost btn-xs" id="safetyDismissQuotaBtn">Fechar</button>
            </div>
          </div>
        </div>
      `);
    }

    if (Store.hasPreImportBackup && Store.hasPreImportBackup()) {
      const preInfo = Store.getPreImportBackupInfo ? Store.getPreImportBackupInfo() : null;
      blocks.push(`
        <div class="card" style="border-color:var(--blue);background:rgba(34,211,238,0.10);padding:12px 16px;">
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
            <div>
              <strong>🛡️ Cópia de segurança pré-importação disponível</strong>
              <div class="small muted">Seu estado anterior (${preInfo ? `${preInfo.mealsCount} refeições` : 'salvo'}) está guardado caso queira desfazer a importação.</div>
            </div>
            <div class="btn-inline-wrap">
              <button type="button" class="btn btn-primary btn-xs" id="safetyUndoImportBtn">↩️ Desfazer importação</button>
              <button type="button" class="btn btn-ghost btn-xs" id="safetyDismissUndoBtn">Manter importação</button>
            </div>
          </div>
        </div>
      `);
    }

    if (blocks.length === 0) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }

    el.classList.remove('hidden');
    el.innerHTML = blocks.join('');

    $('safetyExportQuarantineBtn')?.addEventListener('click', () => {
      const q = Store.lastCorruptionEvent;
      const raw = q ? Store.getQuarantineRaw(q.key) : null;
      if (!raw) { showToast('Cópia de quarentena indisponível.', 'warn'); return; }
      downloadFile(`nutritrack-quarentena-${getTodayISO()}.json.txt`, raw, 'text/plain;charset=utf-8');
      showToast('📥 Cópia bruta de quarentena baixada!');
    });
    $('safetyCloudRestoreBtn')?.addEventListener('click', async () => {
      if (Cloud && Cloud.user) {
        try {
          await Cloud.syncWithCloud({ silent: false });
          renderDataSafetyBanner();
          renderActiveView();
          showToast('☁️ Dados restaurados da nuvem!');
        } catch (err) {
          showToast(err?.message || 'Não foi possível restaurar da nuvem agora.', 'error');
        }
      } else {
        $('sidebarLoginBtn')?.click();
      }
    });
    $('safetyDismissQuarantineBtn')?.addEventListener('click', () => {
      Store.dismissCorruptionBanner();
      renderDataSafetyBanner();
    });
    $('safetyReopenQuarantineBtn')?.addEventListener('click', () => {
      Store.corruptionBannerDismissed = false;
      renderDataSafetyBanner();
    });
    $('safetyStartFreshBtn')?.addEventListener('click', () => {
      if (!confirm('Tem certeza que deseja descartar a recuperação e começar um estado limpo? (A cópia em quarentena no aparelho só é mantida se foi gravada com sucesso.)')) return;
      Store.resolveCorruptionAndStartFresh();
      renderDataSafetyBanner();
      renderActiveView();
      showToast('Estado limpo iniciado e bloqueio de sincronização liberado.');
    });
    $('safetyExportBackupNowBtn')?.addEventListener('click', () => {
      downloadFile(`nutritrack-backup-${getTodayISO()}.json`, Store.exportJSON(), 'application/json;charset=utf-8');
      showToast('💾 Backup JSON exportado!');
    });
    $('safetyDismissQuotaBtn')?.addEventListener('click', () => {
      UI.storageQuotaErrorMsg = null;
      renderDataSafetyBanner();
    });
    $('safetyUndoImportBtn')?.addEventListener('click', () => {
      try {
        Store.undoLastImport();
        applyTheme(Store.state.settings.theme || 'dark');
        renderDataSafetyBanner();
        renderActiveView();
        showToast('↩️ Importação desfeita! Seus dados anteriores foram restaurados.');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    $('safetyDismissUndoBtn')?.addEventListener('click', () => {
      try { global.localStorage.removeItem('nutritrack_pre_import_backup_v1'); } catch {}
      renderDataSafetyBanner();
    });
  }

  function handleAppBackNavigation() {
    const isVisible = (id) => {
      const el = $(id);
      return Boolean(el && !el.classList.contains('hidden'));
    };

    // 1. Overlays, modais, menus flutuantes e drawers abertos (do topo para baixo)
    if (isVisible('gpsPocketOverlay')) {
      if ($('gpsPocketExitBtn')) $('gpsPocketExitBtn').click();
      else $('gpsPocketOverlay').classList.add('hidden');
      return 'CONSUMED';
    }
    if (isVisible('runStickerStudioModal')) {
      $('runStickerStudioCloseBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('runGearModal')) {
      $('runGearModalCloseBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('gpsFinishNameModal')) {
      $('gpsFinishNameCloseBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('cardioRouteModal')) {
      $('cardioRouteModalCloseBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('gpsLiveTelemetryWrap')) {
      $('gpsMinimizeBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('socialModal')) {
      $('socialModalCloseBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('aiAssistantModal')) {
      $('aiCloseBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('quickFoodModal')) {
      $('closeQuickFoodModalBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('quickLoadModal')) {
      $('closeQuickLoadModalBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('exerciseDetailModal')) {
      $('closeExDetailModalBtn')?.click();
      return 'CONSUMED';
    }
    if (isVisible('appVideoModal')) {
      $('closeAppVideoModalBtn')?.click();
      return 'CONSUMED';
    }
    if (!isUserAuthenticated()) {
      if (isVisible('cloudEmailStepForm') || isVisible('cloudOtpStepForm')) {
        switchCloudAuthMode('login');
        return 'CONSUMED';
      }
      const now = Date.now();
      if (now - (UI.lastBackExitPromptMs || 0) < 2200) {
        UI.lastBackExitPromptMs = 0;
        return 'ALLOW_EXIT';
      }
      UI.lastBackExitPromptMs = now;
      showToast('Pressione Voltar novamente para sair do aplicativo.');
      return 'PROMPT_EXIT';
    }
    if (isVisible('cloudAuthModal')) {
      $('closeCloudAuthModalBtn')?.click();
      return 'CONSUMED';
    }
    if ($('sidebar')?.classList.contains('open')) {
      closeMobileDrawer();
      return 'CONSUMED';
    }
    if (isVisible('quickFabMenu')) {
      $('quickFabMenu').classList.add('hidden');
      $('quickFabToggleBtn')?.classList.remove('open');
      $('quickFabToggleBtn')?.setAttribute('aria-expanded', 'false');
      return 'CONSUMED';
    }
    if (isVisible('mealFoodSuggestions')) {
      $('mealFoodSuggestions').classList.add('hidden');
      return 'CONSUMED';
    }
    if (isVisible('mealCategoryMobileMenu')) {
      $('mealCategoryMobileMenu').classList.add('hidden');
      $('mealCategoryMobileTrigger')?.setAttribute('aria-expanded', 'false');
      return 'CONSUMED';
    }
    if (isVisible('onboardingOverlay') && UI.obIsReEdit) {
      $('onboardingOverlay').classList.add('hidden');
      UI.obIsReEdit = false;
      return 'CONSUMED';
    }

    // 2. Estados de edição, prévia ou sub-telas ativas dentro da aba atual
    if (UI.activeView === 'meals') {
      if (isVisible('textParsePreviewWrap')) {
        $('cancelParsedPreviewBtn')?.click();
        return 'CONSUMED';
      }
      if (isVisible('selectedFoodPanel')) {
        $('clearSelectedFoodBtn')?.click();
        return 'CONSUMED';
      }
      if (UI.editingMealId) {
        $('cancelEditMealBtn')?.click();
        return 'CONSUMED';
      }
    }
    if (UI.activeView === 'foods' && UI.activeFoodTab === 'manual' && UI.editingFoodId) {
      $('cancelEditFoodBtn')?.click();
      return 'CONSUMED';
    }
    if (UI.activeView === 'exercises' && isVisible('activeWorkoutRunnerCard')) {
      $('awBackToListBtn')?.click();
      return 'CONSUMED';
    }
    if (UI.activeView === 'social' && global.NutriSocial?.handleBack?.()) {
      return 'CONSUMED';
    }
    if (UI.activeView === 'calisthenics' && global.NutriCalisthenics?.handleBack?.()) {
      return 'CONSUMED';
    }

    // 3. Desempilha histórico de navegação (abas e sub-abas visitadas)
    const curSnap = captureCurrentNavSnapshot();
    while (UI.navHistory.length > 0) {
      const prev = UI.navHistory.pop();
      if (prev && !isSameNavSnapshot(prev, curSnap)) {
        UI.isRestoringBack = true;
        try {
          if (prev.view === 'meals') switchMealMode(prev.mealMode);
          if (prev.view === 'foods') switchFoodTab(prev.foodTab);
          if (prev.view === 'exercises') UI.activeExerciseTab = prev.exTab;
          if (prev.view === 'applications') UI.activeAppTab = prev.appTab;
          navigateTo(prev.view);
          if (prev.view === 'applications') switchApplicationTab(prev.appTab);
        } finally {
          UI.isRestoringBack = false;
        }
        return 'CONSUMED';
      }
    }

    // 4. Se não houver histórico na pilha, mas não estiver no Dashboard, volta para o Dashboard
    if (UI.activeView !== 'dashboard') {
      UI.isRestoringBack = true;
      try {
        navigateTo('dashboard');
      } finally {
        UI.isRestoringBack = false;
      }
      return 'CONSUMED';
    }

    // 5. Já está na raiz (Dashboard): exige 2 toques rápidos para sair
    const now = Date.now();
    if (now - (UI.lastBackExitPromptMs || 0) < 2200) {
      UI.lastBackExitPromptMs = 0;
      return 'ALLOW_EXIT';
    }
    UI.lastBackExitPromptMs = now;
    showToast('Pressione Voltar novamente para sair do aplicativo.');
    return 'PROMPT_EXIT';
  }

  global.__nutriHandleBackButton = function (fromPopstate = false) {
    const outcome = handleAppBackNavigation();
    if (fromPopstate && outcome !== 'ALLOW_EXIT') {
      ensureBackHistorySentinel();
    }
    return outcome;
  };

  global.addEventListener('popstate', () => {
    if (UI.allowNextPopstateExit) {
      UI.allowNextPopstateExit = false;
      return;
    }
    const outcome = global.__nutriHandleBackButton(true);
    if (outcome === 'ALLOW_EXIT') {
      UI.allowNextPopstateExit = true;
      try { global.history.back(); } catch { /* ignore */ }
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    bootstrap();
    ensureBackHistorySentinel();
  });
})(window);
