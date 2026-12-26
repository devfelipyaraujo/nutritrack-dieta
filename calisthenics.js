/**
 * NutriTrack Pro — Módulo Calistenia (Estilo FitLoop)
 * Rotinas estruturadas (Core/Abdômen, Recommended Routine, Estruturação Corporal),
 * Árvores de Progressão (Skill Trees) por nível e Player guiado com timer de isometria & descanso.
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'nutritrack_calisthenics_v1';

  // Árvores de Progressão (Skill Trees) — estilo FitLoop / r/bodyweightfitness
  const SKILL_TREES = [
    {
      id: 'core_anti_ext',
      category: 'Core & Abdômen',
      icon: '🔥',
      title: 'Core · Anti-Extensão',
      goal: 'Blindagem abdominal e proteção lombar (base para prancha avançada e front lever).',
      levels: [
        { lvl: 1, exId: 'plank', name: 'Prancha nos Joelhos', target: '3 × 30–45s', mode: 'hold', sec: 35, cue: 'Ative glúteos e encaixe a pelve (sem deixar a lombar cair).' },
        { lvl: 2, exId: 'plank', name: 'Prancha Completa (Antebraço)', target: '3 × 45–60s', mode: 'hold', sec: 45, cue: 'Corpo em linha reta, cotovelos puxando isometricamente para os pés.' },
        { lvl: 3, exId: 'downward-dog-to-plank', name: 'Prancha Estendida (Long-Lever)', target: '3 × 30–45s', mode: 'hold', sec: 35, cue: 'Avance os cotovelos à frente da linha dos ombros mantendo abdômen travado.' },
        { lvl: 4, exId: 'ab-wheel-rollout', name: 'Roda Abdominal (Joelhos) / Walkout', target: '3 × 8–12 reps', mode: 'reps', reps: 10, cue: 'Estenda controladamente sem arquear a lombar e volte contraindo o core.' },
        { lvl: 5, exId: 'dragon-flag', name: 'Roda Abdominal em Pé / Dragon Flag', target: '3 × 5–8 reps', mode: 'reps', reps: 6, cue: 'Descida lenta e controlada mantendo o tronco rígido.' }
      ]
    },
    {
      id: 'core_hollow_lsit',
      category: 'Core & Abdômen',
      icon: '⚡',
      title: 'Core · Hollow Body & L-Sit',
      goal: 'Compressão abdominal profunda, controle postural e força de flexores do quadril.',
      levels: [
        { lvl: 1, exId: 'dead-bug', name: 'Dead Bug Controlado', target: '3 × 10 reps/lado', mode: 'reps', reps: 10, cue: 'Lombar 100% colada no chão durante toda a extensão alternada.' },
        { lvl: 2, exId: 'hollow-body-hold', name: 'Hollow Body Tuck (Joelhos dobrados)', target: '3 × 30–45s', mode: 'hold', sec: 35, cue: 'Escápulas fora do chão, lombar pressionada no solo, braços estendidos.' },
        { lvl: 3, exId: 'hollow-body-hold', name: 'Hollow Body Completo', target: '3 × 30–45s', mode: 'hold', sec: 40, cue: 'Pernas estendidas próximas ao chão sem perder o contato da lombar.' },
        { lvl: 4, exId: 'l-sit', name: 'L-Sit Pés Apoiados / 1 Pé Elevado', target: '3 × 20–30s', mode: 'hold', sec: 25, cue: 'Empurre os ombros para baixo (depressão escapular) e eleve o quadril.' },
        { lvl: 5, exId: 'hanging-l-sit', name: 'L-Sit Completo (Chão ou Paralelas)', target: '3 × 15–30s', mode: 'hold', sec: 20, cue: 'Pernas totalmente retas a 90°, peito alto e abdômen comprimido.' }
      ]
    },
    {
      id: 'core_anti_rot',
      category: 'Core & Abdômen',
      icon: '🛡️',
      title: 'Core · Anti-Rotação & Oblíquos',
      goal: 'Estabilidade lateral da coluna, cintura firme e prevenção de lesões.',
      levels: [
        { lvl: 1, exId: 'side-plank', name: 'Prancha Lateral (Joelhos)', target: '3 × 30s/lado', mode: 'hold', sec: 30, cue: 'Quadril alto e alinhado, ombro estável sobre o cotovelo.' },
        { lvl: 2, exId: 'side-plank', name: 'Prancha Lateral Completa', target: '3 × 40–45s/lado', mode: 'hold', sec: 40, cue: 'Pés empilhados ou em tesoura, tronco reto sem girar.' },
        { lvl: 3, exId: 'banded-pallof-press', name: 'Pallof Press (Elástico ou Cabo)', target: '3 × 10–12 reps/lado', mode: 'reps', reps: 10, cue: 'Estenda os braços à frente resistindo à rotação do tronco.' },
        { lvl: 4, exId: 'side-plank-leg-lift', name: 'Prancha Lateral c/ Elevação de Perna', target: '3 × 30s/lado', mode: 'hold', sec: 30, cue: 'Eleve a perna superior mantendo o quadril alto e estável.' },
        { lvl: 5, exId: 'copenhagen-plank-raises', name: 'Copenhagen Plank', target: '3 × 20–30s/lado', mode: 'hold', sec: 25, cue: 'Apoie a perna superior em um banco, ativando adutores e oblíquos.' }
      ]
    },
    {
      id: 'core_posterior',
      category: 'Core & Abdômen',
      icon: '🦴',
      title: 'Core · Cadeia Posterior & Lombar',
      goal: 'Fortalecimento de eretores da espinha, glúteos e postura ereta.',
      levels: [
        { lvl: 1, exId: 'bird-dog', name: 'Bird-Dog (Perdigueiro)', target: '3 × 10 reps/lado', mode: 'reps', reps: 10, cue: 'Estenda braço e perna opostos sem balançar o quadril.' },
        { lvl: 2, exId: 'glute-bridge', name: 'Ponte Glútea (Glute Bridge)', target: '3 × 12–15 reps', mode: 'reps', reps: 15, cue: 'Contraia forte os glúteos no topo por 2 segundos.' },
        { lvl: 3, exId: 'superman', name: 'Arch Body Hold (Superman)', target: '3 × 30–45s', mode: 'hold', sec: 35, cue: 'Eleve peito e pernas levemente do chão, olhar para baixo.' },
        { lvl: 4, exId: 'glute-bridge', name: 'Ponte Glútea Unilateral', target: '3 × 10 reps/lado', mode: 'reps', reps: 10, cue: 'Mantenha a pelve nivelada ao subir com uma perna.' },
        { lvl: 5, exId: 'superman', name: 'Arch Body Rocks (Balanço)', target: '3 × 12–15 reps', mode: 'reps', reps: 12, cue: 'Balance suavemente mantendo glúteos e lombar tensionados.' }
      ]
    },
    {
      id: 'push_horiz',
      category: 'Estruturação Superior',
      icon: '💪',
      title: 'Empurrar Horizontal (Flexão)',
      goal: 'Força de peitoral, ombros, tríceps e estabilidade escapular.',
      levels: [
        { lvl: 1, exId: 'wall-push-ups', name: 'Flexão na Parede / Inclinada Alta', target: '3 × 10–12 reps', mode: 'reps', reps: 12, cue: 'Corpo reto como uma prancha, cotovelos a ~45°.' },
        { lvl: 2, exId: 'incline-push-ups', name: 'Flexão Inclinada (Banco/Mesa)', target: '3 × 8–12 reps', mode: 'reps', reps: 10, cue: 'Peito toca o apoio com controle total.' },
        { lvl: 3, exId: 'push-up', name: 'Flexão Padrão (Chão)', target: '3 × 8–12 reps', mode: 'reps', reps: 10, cue: 'Core travado, peito quase tocando o solo e extensão completa no topo.' },
        { lvl: 4, exId: 'diamond-push-ups', name: 'Flexão Diamante', target: '3 × 6–10 reps', mode: 'reps', reps: 8, cue: 'Mãos próximas formando um triângulo abaixo do peito.' },
        { lvl: 5, exId: 'archer-push-ups', name: 'Flexão Arqueiro (Archer Push-up)', target: '3 × 6–8 reps/lado', mode: 'reps', reps: 6, cue: 'Desça concentrando o peso em um braço enquanto o outro estende.' }
      ]
    },
    {
      id: 'pull_vert',
      category: 'Estruturação Superior',
      icon: '🧗',
      title: 'Puxar Vertical (Barra Fixa)',
      goal: 'Costas largas, pegada forte, descompressão de ombros e coluna.',
      levels: [
        { lvl: 1, exId: 'dead-hang', name: 'Dead Hang (Pendurar na Barra)', target: '3 × 30–45s', mode: 'hold', sec: 35, cue: 'Pegada firme, ombros ativos ou relaxados para descompressão.' },
        { lvl: 2, exId: 'scapular-pull-ups', name: 'Puxada Escapular na Barra', target: '3 × 10–12 reps', mode: 'reps', reps: 10, cue: 'Com braços retos, abaixe e junte as escápulas elevando o peito.' },
        { lvl: 3, exId: 'assisted-pull-ups', name: 'Barra Negativa (Descida 5s)', target: '3 × 5–6 reps', mode: 'reps', reps: 5, cue: 'Suba com impulso e controle a descida em 5 segundos.' },
        { lvl: 4, exId: 'pull-up', name: 'Barra Fixa Completa (Pull-up)', target: '3 × 5–8 reps', mode: 'reps', reps: 6, cue: 'Queixo acima da barra sem balançar as pernas (core em hollow).' },
        { lvl: 5, exId: 'hanging-l-sit', name: 'Barra Fixa L-Sit', target: '3 × 5–8 reps', mode: 'reps', reps: 5, cue: 'Execute a barra mantendo as pernas estendidas a 90°.' }
      ]
    },
    {
      id: 'push_vert',
      category: 'Estruturação Superior',
      icon: '🤸',
      title: 'Empurrar Vertical (Paralelas / Ombro)',
      goal: 'Ombros fortes, tríceps e controle de inversão.',
      levels: [
        { lvl: 1, exId: 'bench-dips', name: 'Suporte nas Paralelas (Support Hold)', target: '3 × 30–45s', mode: 'hold', sec: 30, cue: 'Braços travados, empurre as paralelas para baixo afastando ombros das orelhas.' },
        { lvl: 2, exId: 'assisted-dips', name: 'Paralelas Negativas (Descida 4s)', target: '3 × 5–8 reps', mode: 'reps', reps: 6, cue: 'Desça devagar até 90° nos cotovelos com controle.' },
        { lvl: 3, exId: 'dips', name: 'Paralelas Completas (Dips)', target: '3 × 6–10 reps', mode: 'reps', reps: 8, cue: 'Amplitude completa sem encolher os ombros.' },
        { lvl: 4, exId: 'pike-push-ups', name: 'Pike Push-up (Flexão em V)', target: '3 × 6–10 reps', mode: 'reps', reps: 8, cue: 'Quadril alto em V invertido, desça a cabeça à frente das mãos.' },
        { lvl: 5, exId: 'handstand-hold', name: 'Handstand na Parede (Peito p/ Parede)', target: '3 × 20–40s', mode: 'hold', sec: 25, cue: 'Empurre o chão, costelas fechadas e linha reta.' }
      ]
    },
    {
      id: 'legs_squat',
      category: 'Pernas & Base',
      icon: '🦵',
      title: 'Agachamento & Unilaterais',
      goal: 'Força de membros inferiores, mobilidade de tornozelo/quadril e equilíbrio.',
      levels: [
        { lvl: 1, exId: 'goblet-squat', name: 'Agachamento Livre (Bodyweight)', target: '3 × 12–15 reps', mode: 'reps', reps: 15, cue: 'Joelhos acompanhando a ponta dos pés, peito aberto.' },
        { lvl: 2, exId: 'bulgarian-split-squat', name: 'Split Squat (Afundo Fixo)', target: '3 × 10 reps/perna', mode: 'reps', reps: 10, cue: 'Desça verticalmente controlando o joelho da frente.' },
        { lvl: 3, exId: 'bulgarian-split-squat', name: 'Agachamento Búlgaro', target: '3 × 8–10 reps/perna', mode: 'reps', reps: 8, cue: 'Pé de trás apoiado no banco, foco total na perna da frente.' },
        { lvl: 4, exId: 'pistol-squat', name: 'Pistol Squat Assistido (Banco/Apoio)', target: '3 × 6–8 reps/perna', mode: 'reps', reps: 6, cue: 'Desça em uma perna com leve apoio lateral para equilíbrio.' },
        { lvl: 5, exId: 'pistol-squat', name: 'Pistol Squat Completo', target: '3 × 5–8 reps/perna', mode: 'reps', reps: 5, cue: 'Agachamento completo unilateral sem apoio.' }
      ]
    }
  ];

  // Rotinas Prontas estilo FitLoop (com foco especial em Core/Abdômen e Estruturação Corporal)
  const ROUTINES = [
    {
      id: 'core_foundation_101',
      badge: 'Core & Abdômen',
      durationMin: 12,
      levelLabel: 'Todos os níveis',
      title: 'Core Foundation 101 (Estruturação Abdominal)',
      desc: 'Trabalha todas as camadas do core (reto abdominal, transverso, oblíquos e lombar) usando o seu nível atual em cada árvore.',
      restSec: 45,
      treeIds: ['core_anti_ext', 'core_hollow_lsit', 'core_anti_rot', 'core_posterior']
    },
    {
      id: 'core_blast_8min',
      badge: 'Rápido · 8 min',
      durationMin: 8,
      levelLabel: 'Ativação / Diário',
      title: 'Ativação de Core 8 min (Sem Abdominais Tradicionais)',
      desc: 'Ideal para fazer antes do treino ou pela manhã: ativa postura, cintura escapular e abdômen profundo sem forçar o pescoço.',
      restSec: 30,
      treeIds: ['core_anti_ext', 'core_anti_rot', 'core_posterior']
    },
    {
      id: 'recommended_routine',
      badge: 'FitLoop Clássica',
      durationMin: 40,
      levelLabel: 'Corpo Inteiro',
      title: 'Recommended Routine (RR — Corpo Inteiro + Core)',
      desc: 'A rotina mais famosa do FitLoop: combina empurrar, puxar, pernas e a tríade completa de core para estruturar o físico todo.',
      restSec: 90,
      treeIds: ['pull_vert', 'legs_squat', 'push_vert', 'push_horiz', 'core_anti_ext', 'core_anti_rot', 'core_posterior']
    },
    {
      id: 'upper_core_struct',
      badge: 'Estruturação',
      durationMin: 30,
      levelLabel: 'Superior + Core',
      title: 'Estruturação Superior & Core Blindado',
      desc: 'Foco em ombros, costas, peito e estabilização de tronco (ideal para complementar dias de corrida ou musculação).',
      restSec: 75,
      treeIds: ['push_horiz', 'pull_vert', 'push_vert', 'core_hollow_lsit', 'core_anti_ext']
    }
  ];

  const State = {
    subTab: 'routines', // routines | progressions | history
    levels: {}, // { treeId: 1..5 }
    history: [], // [{ id, date, time, routineId, routineTitle, durationSec, completedSets, items }]
    activeSession: null, // { routineId, title, restSec, startedAtMs, items: [{ treeId, title, levelName, mode, target, holdSec, sets: [{ val, done }] }] }
    timerMode: null, // 'hold' | 'rest'
    timerSecLeft: 0,
    timerId: null
  };

  function loadStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          State.levels = parsed.levels || {};
          State.history = Array.isArray(parsed.history) ? parsed.history : [];
        }
      }
    } catch { /* ignore */ }
  }

  function saveStorage() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        levels: State.levels,
        history: State.history.slice(0, 120)
      }));
    } catch { /* ignore */ }
  }

  function getTreeLevel(treeId) {
    const tree = SKILL_TREES.find((t) => t.id === treeId);
    const maxLvl = tree ? tree.levels.length : 5;
    const saved = Number(State.levels[treeId]) || 1;
    return Math.min(maxLvl, Math.max(1, saved));
  }

  function setTreeLevel(treeId, lvl) {
    const tree = SKILL_TREES.find((t) => t.id === treeId);
    if (!tree) return;
    State.levels[treeId] = Math.min(tree.levels.length, Math.max(1, Number(lvl) || 1));
    saveStorage();
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function renderExThumbHtml(exId, altName, sizeClass = 'aw-ex-thumb') {
    const Ex = global.NutriExercises;
    if (!Ex || !exId) return '';
    const catEx = Ex.getExerciseById(exId);
    if (!catEx) return '';
    const imgs = Ex.getExerciseImageUrls(catEx);
    const hasPeak = Boolean(imgs.start && imgs.peak);
    return `
      <div class="${sizeClass}" data-open-ex-detail="${esc(exId)}" data-has-peak="${hasPeak ? '1' : '0'}" title="Clique para ver animação e execução passo a passo">
        ${imgs.start ? `<img src="${esc(imgs.start)}" data-pose="0" class="active" loading="lazy" alt="${esc(altName)}" />` : ''}
        ${imgs.peak ? `<img src="${esc(imgs.peak)}" data-pose="1" loading="lazy" alt="" />` : ''}
      </div>
    `;
  }

  function beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
    } catch { /* ignore */ }
  }

  function toast(msg, type = 'success') {
    if (typeof global.showToast === 'function') global.showToast(msg, type);
  }

  function stopTimer() {
    if (State.timerId) {
      clearInterval(State.timerId);
      State.timerId = null;
    }
    State.timerMode = null;
    State.timerSecLeft = 0;
  }

  function startCountdown(mode, seconds) {
    stopTimer();
    State.timerMode = mode;
    State.timerSecLeft = Math.max(1, Math.round(Number(seconds) || 30));
    render();
    State.timerId = setInterval(() => {
      State.timerSecLeft--;
      const disp = document.getElementById('calTimerDisplay');
      if (disp) disp.textContent = `${String(Math.floor(State.timerSecLeft / 60)).padStart(2, '0')}:${String(State.timerSecLeft % 60).padStart(2, '0')}`;
      if (State.timerSecLeft <= 0) {
        const finishedMode = State.timerMode;
        stopTimer();
        beep();
        toast(finishedMode === 'hold' ? '🔥 Isometria concluída! Boa!' : '⏱️ Descanso encerrado — próxima série!');
        render();
      }
    }, 1000);
  }

  function startRoutine(routineId) {
    const r = ROUTINES.find((x) => x.id === routineId);
    if (!r) return;
    stopTimer();
    const items = r.treeIds.map((tid) => {
      const tree = SKILL_TREES.find((t) => t.id === tid);
      const lvlNum = getTreeLevel(tid);
      const step = tree.levels[lvlNum - 1] || tree.levels[0];
      return {
        treeId: tid,
        exId: step.exId || null,
        treeTitle: tree.title,
        icon: tree.icon,
        levelNum: lvlNum,
        levelName: step.name,
        target: step.target,
        cue: step.cue,
        mode: step.mode,
        defaultVal: step.mode === 'hold' ? step.sec : step.reps,
        sets: [
          { val: step.mode === 'hold' ? step.sec : step.reps, done: false },
          { val: step.mode === 'hold' ? step.sec : step.reps, done: false },
          { val: step.mode === 'hold' ? step.sec : step.reps, done: false }
        ]
      };
    });
    State.activeSession = {
      routineId: r.id,
      title: r.title,
      restSec: r.restSec || 60,
      startedAtMs: Date.now(),
      items
    };
    State.subTab = 'routines';
    render();
    toast(`🤸 ${r.title} iniciada! Use os timers de isometria e descanso.`);
  }

  function finishSession() {
    const ses = State.activeSession;
    if (!ses) return;
    stopTimer();
    const elapsedSec = Math.max(60, Math.round((Date.now() - ses.startedAtMs) / 1000));
    const completedSets = ses.items.reduce((acc, it) => acc + it.sets.filter((s) => s.done).length, 0);
    const now = new Date();
    const dateIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    const rec = {
      id: `cal_${Date.now()}`,
      date: dateIso,
      time: timeStr,
      routineId: ses.routineId,
      routineTitle: ses.title,
      durationSec: elapsedSec,
      completedSets,
      items: ses.items.map((it) => ({
        treeId: it.treeId,
        levelNum: it.levelNum,
        levelName: it.levelName,
        mode: it.mode,
        setsDone: it.sets.filter((s) => s.done).length
      }))
    };

    State.history.unshift(rec);
    saveStorage();

    // Sincroniza automaticamente no check-in de treino do Dashboard
    if (global.NutriData?.Store) {
      const existing = global.NutriData.Store.getWorkout(dateIso);
      const mins = Math.max(5, Math.round(elapsedSec / 60));
      global.NutriData.Store.saveWorkout(dateIso, {
        strength: true,
        strengthMin: existing?.strength && existing?.strengthMin ? existing.strengthMin : mins
      });
    }

    State.activeSession = null;
    State.subTab = 'history';
    render();
    toast(`🏁 Treino de Calistenia salvo (${completedSets} séries · ${Math.round(elapsedSec / 60)} min)!`);
  }

  function renderActivePlayerHtml() {
    const ses = State.activeSession;
    if (!ses) return '';
    const totalSets = ses.items.reduce((a, it) => a + it.sets.length, 0);
    const doneSets = ses.items.reduce((a, it) => a + it.sets.filter((s) => s.done).length, 0);
    const pct = totalSets > 0 ? Math.round((doneSets / totalSets) * 100) : 0;

    return `
      <div class="card mb-20 cal-player-card">
        <div class="card-header-inline compact">
          <div>
            <span class="eyebrow">Treino de Calistenia em Andamento</span>
            <h2>🤸 ${esc(ses.title)}</h2>
          </div>
          <span class="badge badge-accent">${doneSets} / ${totalSets} séries (${pct}%)</span>
        </div>

        ${State.timerMode ? `
          <div class="cal-timer-bar mt-12">
            <div>
              <strong>${State.timerMode === 'hold' ? '🔥 Timer de Isometria (Segure a posição!)' : '⏱️ Descanso entre séries'}</strong>
              <div class="cal-timer-big" id="calTimerDisplay">${String(Math.floor(State.timerSecLeft / 60)).padStart(2, '0')}:${String(State.timerSecLeft % 60).padStart(2, '0')}</div>
            </div>
            <button type="button" class="btn btn-secondary btn-xs" id="calStopTimerBtn">Parar timer</button>
          </div>
        ` : ''}

        <div class="stack-col mt-12">
          ${ses.items.map((it, eIdx) => `
            <div class="cal-ex-box">
              <div class="cal-ex-head">
                ${renderExThumbHtml(it.exId, it.levelName)}
                <div style="min-width:0;flex:1;">
                  <strong>${it.icon} ${esc(it.levelName)}</strong>
                  <span class="badge badge-neutral" style="margin-left:6px;">Nível ${it.levelNum}</span>
                  <div class="small muted">${esc(it.treeTitle)} · Meta: ${esc(it.target)}</div>
                  <div class="small muted" style="margin-top:2px;">💡 ${esc(it.cue)}</div>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  ${it.exId ? `<button type="button" class="btn btn-ghost btn-xs" data-open-ex-detail="${esc(it.exId)}" title="Ver demonstração animada">👁️ Execução</button>` : ''}
                  ${it.mode === 'hold' ? `<button type="button" class="btn btn-secondary btn-xs" data-cal-hold="${it.defaultVal}">⏱️ Timer ${it.defaultVal}s</button>` : ''}
                </div>
              </div>
              <div class="cal-sets-grid mt-8">
                ${it.sets.map((s, sIdx) => `
                  <div class="cal-set-chip ${s.done ? 'done' : ''}">
                    <span class="small muted">#${sIdx + 1}</span>
                    <input type="number" class="input input-xs" style="width:66px;" min="1" max="300" value="${s.val}" data-cal-val="${eIdx}:${sIdx}" />
                    <span class="small muted">${it.mode === 'hold' ? 'seg' : 'reps'}</span>
                    <button type="button" class="aw-set-done-btn ${s.done ? 'done' : ''}" data-cal-toggle="${eIdx}:${sIdx}" title="Concluir série">${s.done ? '✓' : '○'}</button>
                  </div>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>

        <div class="form-actions mt-16">
          <button type="button" class="btn btn-primary" id="calFinishBtn">🏁 Finalizar e Salvar Calistenia</button>
          <button type="button" class="btn btn-danger-outline btn-sm" id="calCancelBtn">Cancelar</button>
        </div>
      </div>
    `;
  }

  function getTreeAthleticIcon(treeId) {
    const map = {
      core_anti_ext: { icon: 'accessibility_new', cls: 'volt' },
      core_flexion: { icon: 'fitness_center', cls: 'cyan' },
      core_obliques: { icon: 'self_improvement', cls: 'volt' },
      core_posterior: { icon: 'sports_gymnastics', cls: 'violet' },
      pull: { icon: 'sports_gymnastics', cls: 'cyan' },
      legs: { icon: 'directions_run', cls: 'volt' },
      dip: { icon: 'fitness_center', cls: 'cyan' },
      push: { icon: 'accessibility_new', cls: 'coral' }
    };
    return map[treeId] || { icon: 'fitness_center', cls: 'volt' };
  }

  function render() {
    const root = document.getElementById('calisthenicsRoot');
    if (!root) return;

    const totalSessions = State.history.length;
    const totalLevelsUnlocked = SKILL_TREES.reduce((acc, t) => acc + getTreeLevel(t.id), 0);
    const maxLevels = SKILL_TREES.reduce((acc, t) => acc + t.levels.length, 0);
    const coreTrees = SKILL_TREES.filter((t) => t.category === 'Core & Abdômen');
    const corePct = Math.round((coreTrees.reduce((a, t) => a + getTreeLevel(t.id), 0) / coreTrees.reduce((a, t) => a + t.levels.length, 0)) * 100);

    root.innerHTML = `
      <div class="cal-stack">
        <!-- Top 4 KPI Cards -->
        <section class="cal-kpi-grid">
          <div class="card cal-kpi-card">
            <span class="cal-kpi-lbl">Treinos de Calistenia</span>
            <div>
              <strong class="cal-kpi-val">${totalSessions}</strong>
              <span class="cal-kpi-sub">Sessões concluídas</span>
            </div>
          </div>
          <div class="card cal-kpi-card">
            <span class="cal-kpi-lbl">Domínio de Core</span>
            <div>
              <strong class="cal-kpi-val volt">${corePct}%</strong>
              <span class="cal-kpi-sub">4 árvores de abdômen/lombar</span>
            </div>
          </div>
          <div class="card cal-kpi-card">
            <span class="cal-kpi-lbl">Progressão Geral</span>
            <div>
              <strong class="cal-kpi-val cyan">${totalLevelsUnlocked} / ${maxLevels}</strong>
              <span class="cal-kpi-sub">Níveis nas Skill Trees</span>
            </div>
          </div>
          <div class="card cal-kpi-card">
            <span class="cal-kpi-lbl">Rotinas Prontas</span>
            <div>
              <strong class="cal-kpi-val">${ROUTINES.length}</strong>
              <span class="cal-kpi-sub">Estilo FitLoop · Sem aparelhos</span>
            </div>
          </div>
        </section>

        ${renderActivePlayerHtml()}

        <!-- Sub-abas Performance Atlética -->
        <div class="cal-subtabs">
          <button type="button" class="cal-subtab ${State.subTab === 'routines' ? 'active' : ''}" data-cal-tab="routines">
            <span class="material-symbols-outlined ${State.subTab === 'routines' ? '' : 'text-volt'}" aria-hidden="true">self_improvement</span>
            <span>Rotinas &amp; Core</span>
          </button>
          <button type="button" class="cal-subtab ${State.subTab === 'progressions' ? 'active' : ''}" data-cal-tab="progressions">
            <span class="material-symbols-outlined ${State.subTab === 'progressions' ? '' : 'text-cyan'}" aria-hidden="true">account_tree</span>
            <span>Progressões (Skill Trees)</span>
          </button>
          <button type="button" class="cal-subtab ${State.subTab === 'history' ? 'active' : ''}" data-cal-tab="history">
            <span class="material-symbols-outlined ${State.subTab === 'history' ? '' : 'cal-ico-violet'}" aria-hidden="true">history</span>
            <span>Histórico (${totalSessions})</span>
          </button>
        </div>

        ${State.subTab === 'routines' ? `
          <section class="cal-routines-grid-v2">
            ${ROUTINES.map((r) => `
              <article class="card cal-routine-card-v2">
                <div class="cal-routine-top">
                  <div class="cal-routine-head">
                    <div>
                      <span class="eyebrow">${esc(r.badge)} · ~${r.durationMin} min</span>
                      <h2>${esc(r.title)}</h2>
                    </div>
                    <span class="cal-level-pill">${esc(r.levelLabel)}</span>
                  </div>
                  <p class="cal-routine-desc">${esc(r.desc)}</p>
                  <div class="cal-ex-list">
                    ${r.treeIds.map((tid) => {
                      const tree = SKILL_TREES.find((t) => t.id === tid);
                      const lvl = getTreeLevel(tid);
                      const step = tree.levels[lvl - 1] || tree.levels[0];
                      const ico = getTreeAthleticIcon(tid);
                      const thumbHtml = renderExThumbHtml(step.exId, step.name, 'aw-ex-thumb cal-thumb-sm');
                      return `
                        <div class="cal-ex-row">
                          <div class="cal-ex-row-left">
                            ${thumbHtml || `<span class="cal-ex-ico-box ${ico.cls}"><span class="material-symbols-outlined" aria-hidden="true">${ico.icon}</span></span>`}
                            <div class="cal-ex-row-info">
                              <span class="cal-ex-row-name">${esc(step.name)}</span>
                              <span class="cal-ex-row-meta">Nv.${lvl} · ${esc(step.target)}</span>
                            </div>
                          </div>
                          ${step.exId ? `
                            <button type="button" class="cal-ex-eye-btn" data-open-ex-detail="${esc(step.exId)}" title="Ver como executar" aria-label="Visualizar exercício">
                              <span class="material-symbols-outlined" aria-hidden="true">visibility</span>
                            </button>
                          ` : ''}
                        </div>
                      `;
                    }).join('')}
                  </div>
                </div>
                <div class="cal-routine-foot">
                  <button type="button" class="btn btn-primary cal-start-btn" data-cal-start="${esc(r.id)}">
                    <span class="material-symbols-outlined" aria-hidden="true">play_arrow</span>
                    <span>Iniciar Rotina</span>
                  </button>
                </div>
              </article>
            `).join('')}
          </section>
        ` : ''}

        ${State.subTab === 'progressions' ? `
          <div class="cal-trees-grid">
            ${SKILL_TREES.map((tree) => {
              const cur = getTreeLevel(tree.id);
              const pct = Math.round((cur / tree.levels.length) * 100);
              return `
                <div class="card cal-tree-card">
                  <div class="card-header-inline compact">
                    <div>
                      <span class="eyebrow">${esc(tree.category)}</span>
                      <h3>${tree.icon} ${esc(tree.title)}</h3>
                    </div>
                    <span class="badge badge-accent">Nível ${cur}/${tree.levels.length}</span>
                  </div>
                  <p class="muted small mt-4">${esc(tree.goal)}</p>
                  <div class="progress-track progress-sm mt-8"><div class="progress-fill" style="width:${pct}%;"></div></div>
                  <div class="cal-levels-list mt-12">
                    ${tree.levels.map((st) => {
                      const isCur = st.lvl === cur;
                      const isUnlocked = st.lvl < cur;
                      return `
                        <div class="cal-level-item ${isCur ? 'current' : ''} ${isUnlocked ? 'unlocked' : ''}" data-cal-set-lvl="${tree.id}:${st.lvl}" role="button" tabindex="0">
                          ${renderExThumbHtml(st.exId, st.name, 'aw-ex-thumb cal-thumb-sm')}
                          <span class="cal-lvl-num">Nv.${st.lvl}</span>
                          <div style="min-width:0;flex:1;text-align:left;">
                            <strong>${esc(st.name)}</strong>
                            <div class="small muted">${esc(st.target)} · ${esc(st.cue)}</div>
                          </div>
                          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                            ${st.exId ? `<button type="button" class="cal-ex-eye-btn" data-open-ex-detail="${esc(st.exId)}" title="Ver demonstração animada" aria-label="Ver demonstração animada"><span class="material-symbols-outlined" aria-hidden="true">visibility</span></button>` : ''}
                            <span class="small">${isCur ? '⭐ Atual' : (isUnlocked ? '✓' : 'Usar')}</span>
                          </div>
                        </div>
                      `;
                    }).join('')}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : ''}

        ${State.subTab === 'history' ? `
          <div class="card cal-hist-card">
            <div class="cal-routine-head">
              <div>
                <span class="eyebrow">Evolução na Calistenia</span>
                <h2>Sessões Concluídas (${totalSessions})</h2>
              </div>
            </div>
            ${State.history.length === 0
              ? `<div class="soc-req-empty">
                  <span class="soc-req-empty-ico">
                    <span class="material-symbols-outlined" aria-hidden="true">self_improvement</span>
                  </span>
                  <p>Nenhuma sessão de calistenia registrada ainda. Escolha uma rotina na aba "Rotinas &amp; Core" para começar!</p>
                </div>`
              : `<div class="cal-ex-list">
                  ${State.history.map((h) => `
                    <div class="cal-ex-row">
                      <div class="cal-ex-row-info">
                        <span class="cal-ex-row-name">${esc(h.routineTitle)}</span>
                        <span class="cal-ex-row-meta">${h.date.split('-').reverse().join('/')} às ${esc(h.time)} · ${Math.round(h.durationSec / 60)} min · ${h.completedSets} séries concluídas</span>
                      </div>
                      <button type="button" class="hist-meal-act danger" data-cal-del-hist="${esc(h.id)}" title="Excluir" aria-label="Excluir sessão">
                        <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                      </button>
                    </div>
                  `).join('')}
                </div>`
            }
          </div>
        ` : ''}
      </div>
    `;

    // Bind eventos
    root.querySelectorAll('[data-cal-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        State.subTab = btn.dataset.calTab;
        render();
      });
    });
    root.querySelectorAll('[data-cal-start]').forEach((btn) => {
      btn.addEventListener('click', () => startRoutine(btn.dataset.calStart));
    });
    root.querySelectorAll('[data-open-ex-detail]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof global.openExerciseDetailModal === 'function') {
          global.openExerciseDetailModal(el.dataset.openExDetail);
        }
      });
    });
    root.querySelectorAll('[data-cal-set-lvl]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        if (e.target.closest('[data-open-ex-detail]')) return;
        const [tid, lvl] = btn.dataset.calSetLvl.split(':');
        setTreeLevel(tid, Number(lvl));
        toast(`🌳 Nível ${lvl} definido para sua progressão!`);
        render();
      });
    });
    root.querySelectorAll('[data-cal-hold]').forEach((btn) => {
      btn.addEventListener('click', () => startCountdown('hold', Number(btn.dataset.calHold)));
    });
    root.querySelectorAll('[data-cal-val]').forEach((inp) => {
      inp.addEventListener('input', () => {
        if (!State.activeSession) return;
        const [eIdx, sIdx] = inp.dataset.calVal.split(':').map(Number);
        const st = State.activeSession.items[eIdx]?.sets[sIdx];
        if (st) st.val = Number(inp.value) || 0;
      });
    });
    root.querySelectorAll('[data-cal-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!State.activeSession) return;
        const [eIdx, sIdx] = btn.dataset.calToggle.split(':').map(Number);
        const st = State.activeSession.items[eIdx]?.sets[sIdx];
        if (st) {
          st.done = !st.done;
          if (st.done) startCountdown('rest', State.activeSession.restSec || 60);
          else render();
        }
      });
    });
    document.getElementById('calStopTimerBtn')?.addEventListener('click', () => { stopTimer(); render(); });
    document.getElementById('calFinishBtn')?.addEventListener('click', finishSession);
    document.getElementById('calCancelBtn')?.addEventListener('click', () => {
      if (!confirm('Cancelar o treino de calistenia em andamento?')) return;
      stopTimer();
      State.activeSession = null;
      render();
    });
    root.querySelectorAll('[data-cal-del-hist]').forEach((btn) => {
      btn.addEventListener('click', () => {
        State.history = State.history.filter((h) => h.id !== btn.dataset.calDelHist);
        saveStorage();
        render();
        toast('Sessão de calistenia removida.');
      });
    });
  }

  loadStorage();

  function handleBack() {
    if (State.subTab && State.subTab !== 'routines') {
      State.subTab = 'routines';
      render();
      return true;
    }
    return false;
  }

  global.NutriCalisthenics = {
    SKILL_TREES,
    ROUTINES,
    onViewEnter: render,
    render,
    handleBack
  };
})(window);
