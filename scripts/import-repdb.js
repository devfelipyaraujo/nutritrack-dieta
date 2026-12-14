/**
 * Importador oficial do RepDB Free Community Dataset (https://repdb.co)
 * Fonte: https://github.com/RepDB/exercise-dataset
 * Licença: Free Community Dataset (atribuição obrigatória: "Exercise data by RepDB (repdb.co)")
 *
 * Gera `exercises-db.js` compacto para uso instantâneo no NutriTrack Pro,
 * com mapeamento de grupos musculares em português, busca bilíngue PT-BR/EN
 * e referências às ilustrações start/peak WebP via jsDelivr CDN.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SOURCE_URL = 'https://raw.githubusercontent.com/RepDB/exercise-dataset/main/exercises.json';
const CDN_BASE = 'https://cdn.jsdelivr.net/gh/RepDB/exercise-dataset@main/';
const OUT_PATH = path.join(__dirname, '..', 'exercises-db.js');

const EQUIPMENT_PT = {
  barbell: 'Barra',
  dumbbell: 'Halteres',
  cable: 'Polia / Cabo',
  ez_bar: 'Barra W (EZ)',
  smith_machine: 'Smith',
  kettlebell: 'Kettlebell',
  resistance_band: 'Elástico',
  loop_band: 'Mini Band',
  pull_up_bar: 'Barra Fixa',
  flat_bench: 'Banco Reto',
  incline_bench: 'Banco Inclinado',
  decline_bench: 'Banco Declinado',
  dip_station: 'Paralelas',
  dip_machine: 'Máquina de Mergulho',
  lat_pulldown_machine: 'Puxador (Polia)',
  chest_press_machine: 'Máquina Supino',
  seated_row_machine: 'Máquina Remada',
  leg_press: 'Leg Press',
  leg_extension_machine: 'Cadeira Extensora',
  leg_curl_machine: 'Mesa/Cadeira Flexora',
  hack_squat_machine: 'Hack Machine',
  calf_raise_machine: 'Máquina Panturrilha',
  pec_deck_machine: 'Peck Deck / Voador',
  shoulder_press_machine: 'Máquina Desenvolvimento',
  preacher_bench: 'Banco Scott',
  ab_wheel: 'Roda Abdominal',
  stability_ball: 'Bola Suíça',
  medicine_ball: 'Medicine Ball',
  plyo_box: 'Caixa Pliométrica',
  trx: 'TRX / Suspensão',
  suspension_trainer: 'TRX / Suspensão',
  treadmill: 'Esteira',
  stationary_bike: 'Bicicleta Ergométrica',
  bicycle: 'Bicicleta',
  elliptical: 'Elíptico',
  rowing_machine: 'Remo Indoor',
  air_bike: 'Air Bike',
  jump_rope: 'Corda',
  foam_roller: 'Rolo de Liberação',
  bodyweight: 'Peso Corporal',
  none: 'Peso Corporal'
};

const MUSCLE_PT = {
  pectoralis_major: 'Peitoral Maior',
  pectoralis_minor: 'Peitoral Menor',
  latissimus_dorsi: 'Dorsal (Latíssimo)',
  rhomboids: 'Romboides',
  trapezius: 'Trapézio',
  erector_spinae: 'Lombar / Eretores',
  anterior_deltoid: 'Deltóide Anterior',
  lateral_deltoid: 'Deltóide Lateral',
  posterior_deltoid: 'Deltóide Posterior',
  deltoids: 'Ombros (Deltóides)',
  biceps_brachii: 'Bíceps',
  brachialis: 'Braquial',
  brachioradialis: 'Antebraço',
  triceps_brachii: 'Tríceps',
  forearms: 'Antebraços',
  quadriceps: 'Quadríceps',
  hamstrings: 'Posteriores de Coxa',
  gluteus_maximus: 'Glúteo Máximo',
  gluteus_medius: 'Glúteo Médio',
  adductors: 'Adutores',
  abductors: 'Abdutores',
  hip_flexors: 'Flexores do Quadril',
  calves: 'Panturrilhas',
  gastrocnemius: 'Panturrilha (Gastrocnêmio)',
  soleus: 'Sóleo',
  rectus_abdominis: 'Abdômen Reto',
  obliques: 'Oblíquos',
  transverse_abdominis: 'Transverso Abdominal'
};

const DIFFICULTY_PT = {
  beginner: 'Iniciante',
  intermediate: 'Intermediário',
  advanced: 'Avançado'
};

// Traduções PT-BR amigáveis para termos/exercícios mais comuns em academias brasileiras
const EXACT_PT_NAMES = {
  'bench-press': 'Supino Reto com Barra',
  'incline-bench-press': 'Supino Inclinado com Barra',
  'decline-bench-press': 'Supino Declinado com Barra',
  'dumbbell-bench-press': 'Supino Reto com Halteres',
  'incline-dumbbell-press': 'Supino Inclinado com Halteres',
  'dumbbell-fly': 'Crucifixo Reto com Halteres',
  'incline-dumbbell-fly': 'Crucifixo Inclinado com Halteres',
  'cable-crossover': 'Crossover na Polia',
  'chest-press-machine': 'Supino na Máquina',
  'pec-deck': 'Peck Deck (Voador)',
  'push-up': 'Flexão de Braços',
  'diamond-push-up': 'Flexão Diamante',
  'chest-dip': 'Mergulho nas Paralelas (Peito)',
  'pull-up': 'Barra Fixa Pronada',
  'chin-up': 'Barra Fixa Supinada',
  'lat-pulldown': 'Puxada Frontal na Polia',
  'wide-grip-lat-pulldown': 'Puxada Aberta na Polia',
  'close-grip-lat-pulldown': 'Puxada Fechada (Triângulo)',
  'barbell-row': 'Remada Curvada com Barra',
  'bent-over-barbell-row': 'Remada Curvada com Barra',
  'dumbbell-row': 'Remada Unilateral (Serrote)',
  'one-arm-dumbbell-row': 'Remada Unilateral com Halter (Serrote)',
  'seated-cable-row': 'Remada Baixa na Polia',
  't-bar-row': 'Remada Cavalinho (Barra T)',
  'face-pull': 'Face Pull na Polia',
  'straight-arm-pulldown': 'Pulldown com Braços Estendidos',
  'deadlift': 'Levantamento Terra',
  'romanian-deadlift': 'Stiff / Terra Romeno com Barra',
  'dumbbell-romanian-deadlift': 'Stiff / Terra Romeno com Halteres',
  'sumo-deadlift': 'Levantamento Terra Sumô',
  'overhead-press': 'Desenvolvimento Militar com Barra',
  'seated-dumbbell-shoulder-press': 'Desenvolvimento com Halteres Sentado',
  'dumbbell-shoulder-press': 'Desenvolvimento com Halteres',
  'arnold-press': 'Desenvolvimento Arnold',
  'lateral-raise': 'Elevação Lateral com Halteres',
  'dumbbell-lateral-raise': 'Elevação Lateral com Halteres',
  'cable-lateral-raise': 'Elevação Lateral na Polia',
  'front-raise': 'Elevação Frontal com Halteres',
  'rear-delt-fly': 'Crucifixo Inverso (Posterior de Ombro)',
  'barbell-shrug': 'Encolhimento com Barra',
  'dumbbell-shrug': 'Encolhimento com Halteres',
  'barbell-curl': 'Rosca Direta com Barra',
  'ez-bar-curl': 'Rosca Direta com Barra W',
  'dumbbell-curl': 'Rosca Alternada com Halteres',
  'hammer-curl': 'Rosca Martelo com Halteres',
  'preacher-curl': 'Rosca Scott',
  'concentration-curl': 'Rosca Concentrada',
  'cable-curl': 'Rosca na Polia Baixa',
  'tricep-pushdown': 'Tríceps Pulley (Polia)',
  'rope-tricep-pushdown': 'Tríceps Corda na Polia',
  'skull-crusher': 'Tríceps Testa com Barra',
  'overhead-tricep-extension': 'Tríceps Francês',
  'tricep-dip': 'Mergulho para Tríceps',
  'close-grip-bench-press': 'Supino Fechado (Tríceps)',
  'squat': 'Agachamento Livre com Barra',
  'barbell-back-squat': 'Agachamento Livre com Barra',
  'front-squat': 'Agachamento Frontal',
  'goblet-squat': 'Agachamento Goblet (Taça)',
  'bulgarian-split-squat': 'Agachamento Búlgaro',
  'leg-press': 'Leg Press 45°',
  'hack-squat': 'Agachamento Hack',
  'leg-extension': 'Cadeira Extensora',
  'lying-leg-curl': 'Mesa Flexora',
  'seated-leg-curl': 'Cadeira Flexora',
  'hip-thrust': 'Elevação Pélvica com Barra',
  'barbell-hip-thrust': 'Elevação Pélvica com Barra',
  'walking-lunge': 'Avanço / Passada',
  'lunge': 'Afundo / Passada',
  'standing-calf-raise': 'Panturrilha em Pé',
  'seated-calf-raise': 'Panturrilha Sentado',
  'plank': 'Prancha Isométrica',
  'crunch': 'Abdominal Supra',
  'cable-crunch': 'Abdominal na Polia (Crunch)',
  'hanging-leg-raise': 'Elevação de Pernas na Barra',
  'russian-twist': 'Torção Russa (Oblíquos)',
  'ab-wheel-rollout': 'Roda Abdominal'
};

function buildPortugueseHint(ex) {
  if (EXACT_PT_NAMES[ex.id]) return EXACT_PT_NAMES[ex.id];
  const en = String(ex.name_en || '');
  // Aplica traduções diretas de termos-chave de musculação para facilitar busca em PT-BR
  let pt = en
    .replace(/\bBarbell\b/gi, 'Barra')
    .replace(/\bDumbbell\b/gi, 'Halter')
    .replace(/\bCable\b/gi, 'Polia')
    .replace(/\bMachine\b/gi, 'Máquina')
    .replace(/\bSmith\b/gi, 'Smith')
    .replace(/\bBench Press\b/gi, 'Supino')
    .replace(/\bIncline\b/gi, 'Inclinado')
    .replace(/\bDecline\b/gi, 'Declinado')
    .replace(/\bChest Press\b/gi, 'Supino Máquina')
    .replace(/\bChest Fly\b/gi, 'Crucifixo')
    .replace(/\bFly\b/gi, 'Crucifixo')
    .replace(/\bPush-?Up\b/gi, 'Flexão')
    .replace(/\bPull-?Up\b/gi, 'Barra Fixa')
    .replace(/\bLat Pulldown\b/gi, 'Puxada Frontal')
    .replace(/\bPulldown\b/gi, 'Puxada')
    .replace(/\bSeated Row\b/gi, 'Remada Sentada')
    .replace(/\bRow\b/gi, 'Remada')
    .replace(/\bDeadlift\b/gi, 'Levantamento Terra')
    .replace(/\bRomanian\b/gi, 'Romeno (Stiff)')
    .replace(/\bSquat\b/gi, 'Agachamento')
    .replace(/\bLeg Press\b/gi, 'Leg Press')
    .replace(/\bLeg Extension\b/gi, 'Cadeira Extensora')
    .replace(/\bLeg Curl\b/gi, 'Flexora')
    .replace(/\bHip Thrust\b/gi, 'Elevação Pélvica')
    .replace(/\bLunge\b/gi, 'Afundo')
    .replace(/\bCalf Raise\b/gi, 'Panturrilha')
    .replace(/\bShoulder Press\b/gi, 'Desenvolvimento')
    .replace(/\bOverhead Press\b/gi, 'Desenvolvimento')
    .replace(/\bLateral Raise\b/gi, 'Elevação Lateral')
    .replace(/\bFront Raise\b/gi, 'Elevação Frontal')
    .replace(/\bShrug\b/gi, 'Encolhimento')
    .replace(/\bBicep Curl\b/gi, 'Rosca Bíceps')
    .replace(/\bHammer Curl\b/gi, 'Rosca Martelo')
    .replace(/\bPreacher Curl\b/gi, 'Rosca Scott')
    .replace(/\bCurl\b/gi, 'Rosca')
    .replace(/\bTricep Pushdown\b/gi, 'Tríceps Pulley')
    .replace(/\bTricep Extension\b/gi, 'Tríceps Extensão')
    .replace(/\bDip\b/gi, 'Mergulho')
    .replace(/\bCrunch\b/gi, 'Abdominal')
    .replace(/\bPlank\b/gi, 'Prancha')
    .replace(/\bStretch\b/gi, 'Alongamento')
    .replace(/\bSeated\b/gi, 'Sentado')
    .replace(/\bStanding\b/gi, 'Em Pé')
    .replace(/\bLying\b/gi, 'Deitado')
    .replace(/\bSingle-Arm\b/gi, 'Unilateral')
    .replace(/\bOne-Arm\b/gi, 'Unilateral');
  return pt;
}

function mapMuscleGroup(ex) {
  const bp = ex.body_part || 'full_body';
  const prim = Array.isArray(ex.primary_muscles) ? ex.primary_muscles : [];
  if (bp === 'chest') return 'Peito';
  if (bp === 'back') return 'Costas';
  if (bp === 'shoulders') return 'Ombros';
  if (bp === 'upper_arms') {
    if (prim.some((m) => /tricep/i.test(m))) return 'Tríceps';
    if (prim.some((m) => /bicep|brachialis/i.test(m))) return 'Bíceps';
    return 'Braços';
  }
  if (bp === 'lower_arms') return 'Antebraços';
  if (bp === 'upper_legs') {
    if (prim.some((m) => /glut/i.test(m))) return 'Glúteos e Pernas';
    if (prim.some((m) => /hamstring/i.test(m))) return 'Posteriores e Pernas';
    return 'Pernas';
  }
  if (bp === 'lower_legs') return 'Panturrilhas';
  if (bp === 'core') return 'Abdômen / Core';
  return 'Corpo Todo';
}

async function main() {
  console.log('Baixando RepDB exercises.json...');
  const res = await fetch(SOURCE_URL);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.json();
  const list = Array.isArray(raw.exercises) ? raw.exercises : [];

  const compact = list.map((ex) => {
    const flat = ex.images && ex.images.flat ? ex.images.flat : {};
    const imgStart = flat.start || flat.main || null;
    const imgPeak = flat.peak || null;
    const eqKey = Array.isArray(ex.equipment) ? ex.equipment[0] : (ex.equipment || (ex.is_bodyweight ? 'bodyweight' : 'none'));
    const eqLabel = EQUIPMENT_PT[eqKey] || (ex.is_bodyweight ? 'Peso Corporal' : (eqKey || 'Geral'));
    const primList = (ex.primary_muscles || []).map((m) => MUSCLE_PT[m] || m.replace(/_/g, ' '));
    const secList = (ex.secondary_muscles || []).map((m) => MUSCLE_PT[m] || m.replace(/_/g, ' '));
    const namePt = buildPortugueseHint(ex);

    return {
      id: ex.id,
      namePt,
      nameEn: ex.name_en || ex.id,
      nameEs: ex.name_es || '',
      group: mapMuscleGroup(ex),
      category: ex.category || 'strength',
      equipment: eqLabel,
      difficulty: DIFFICULTY_PT[ex.difficulty] || ex.difficulty || 'Intermediário',
      primary: primList,
      secondary: secList,
      met: Number(ex.met) || 5.0,
      isBodyweight: Boolean(ex.is_bodyweight),
      imgStart,
      imgPeak,
      steps: Array.isArray(ex.instructions_es) && ex.instructions_es.length > 0
        ? ex.instructions_es.slice(0, 5)
        : (Array.isArray(ex.instructions_en) ? ex.instructions_en.slice(0, 5) : [])
    };
  });

  // Ordena priorizando exercícios de musculação (strength) com animação start+peak e tradução PT-BR exata no topo
  compact.sort((a, b) => {
    const score = (x) =>
      (EXACT_PT_NAMES[x.id] ? 100 : 0) +
      (x.category === 'strength' ? 40 : (x.category === 'olympic' ? 20 : 0)) +
      (x.imgStart && x.imgPeak ? 10 : 0);
    const diff = score(b) - score(a);
    return diff !== 0 ? diff : a.namePt.localeCompare(b.namePt, 'pt-BR');
  });

  const payload = {
    meta: {
      source: 'RepDB Free Community Dataset',
      homepage: 'https://repdb.co',
      attribution: 'Exercise data by RepDB (repdb.co)',
      cdnBase: CDN_BASE,
      count: compact.length,
      generatedAt: new Date().toISOString()
    },
    exercises: compact
  };

  const outJs = `/**\n * NutriTrack Pro — Catálogo de Exercícios de Musculação\n * Exercise data by RepDB (https://repdb.co) — Free Community Dataset (${compact.length} exercícios)\n */\n(function (global) {\n  'use strict';\n  global.NutriExercisesDB = ${JSON.stringify(payload)};\n})(window);\n`;

  fs.writeFileSync(OUT_PATH, outJs, 'utf8');
  console.log(`Gerado ${OUT_PATH}: ${compact.length} exercícios (${(Buffer.byteLength(outJs) / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
