// Módulo compartilhado (Deno Edge Function + Testes Automatizados Node 22)
// Contém validação de OAuth (redirectUri allowlist + state), paginação estrita
// da API Strava (sem engolir falhas HTTP/rede) e mapeamento de atividades.

// Justificativa documentada do escopo read,activity:read_all:
// Atletas que configuram privacidade padrão "Somente você" (visibility = only_me)
// no Strava têm suas corridas omitidas sob activity:read. Nenhum token é persistido.
export const STRAVA_OAUTH_SCOPE = 'read,activity:read_all';

export function validateRedirectUri(rawUri) {
  const uri = String(rawUri || '').trim();
  if (!uri) return { ok: false, error: 'redirect_uri ausente.' };
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    return { ok: false, error: 'redirect_uri malformado.' };
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname || '/';

  // 1) Produção oficial (GitHub Pages): host exato + caminho exato /nutritrack-dieta ou /nutritrack-dieta/*
  if (protocol === 'https:' && hostname === 'devfelipyaraujo.github.io' && parsed.port === '') {
    const validProdPath = pathname === '/nutritrack-dieta' || pathname.startsWith('/nutritrack-dieta/');
    if (validProdPath) {
      return { ok: true, redirectUri: parsed.href };
    }
    return { ok: false, error: 'Caminho de redirect_uri não autorizado no domínio de produção.' };
  }

  // 2) Ambiente local de desenvolvimento / WebView local (host exato localhost ou 127.0.0.1, porta opcional)
  if (
    (protocol === 'http:' || protocol === 'https:') &&
    (hostname === 'localhost' || hostname === '127.0.0.1')
  ) {
    return { ok: true, redirectUri: parsed.href };
  }

  return { ok: false, error: 'redirect_uri não autorizado para este aplicativo.' };
}

export function validateOAuthState(rawState) {
  const st = String(rawState || '').trim();
  if (st.length < 16 || st.length > 128 || !/^[A-Za-z0-9_-]+$/.test(st)) {
    return { ok: false, error: 'Parâmetro de segurança OAuth state ausente ou inválido.' };
  }
  return { ok: true, state: st };
}

export function decodePolyline(encoded, maxPoints = 220) {
  if (!encoded || typeof encoded !== 'string') return [];
  const points = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let b = 0;
    let shift = 0;
    let result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    points.push({
      lat: Number((lat / 1e5).toFixed(5)),
      lng: Number((lng / 1e5).toFixed(5))
    });
  }
  if (points.length <= maxPoints) return points;
  const step = (points.length - 1) / (maxPoints - 1);
  const sampled = [];
  for (let i = 0; i < maxPoints; i++) {
    sampled.push(points[Math.round(i * step)]);
  }
  return sampled;
}

const SUPPORTED_TYPES = new Set([
  'Run',
  'TrailRun',
  'VirtualRun',
  'Walk',
  'Hike',
  'Ride',
  'VirtualRide',
  'Elliptical',
  'Workout'
]);

export function mapModality(sportType, isTrainer) {
  const t = String(sportType || 'Run');
  if (t === 'VirtualRun' || (isTrainer && (t === 'Run' || t === 'Walk'))) {
    return { modality: 'esteira', treadmillActivity: t === 'Walk' ? 'caminhada' : 'corrida' };
  }
  if (t === 'Run' || t === 'TrailRun') return { modality: 'corrida_ar_livre', treadmillActivity: null };
  if (t === 'Walk' || t === 'Hike') return { modality: 'caminhada_ar_livre', treadmillActivity: null };
  if (t === 'Ride' || t === 'VirtualRide') return { modality: 'bicicleta', treadmillActivity: null };
  if (t === 'Elliptical') return { modality: 'eliptico', treadmillActivity: null };
  return { modality: 'outro', treadmillActivity: null };
}

export async function fetchStravaActivitiesPages(accessToken, fetchFn = fetch, maxPages = 10) {
  const allActivities = [];
  for (let page = 1; page <= maxPages; page++) {
    let actRes;
    try {
      actRes = await fetchFn(
        `https://www.strava.com/api/v3/athlete/activities?per_page=100&page=${page}`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
    } catch (netErr) {
      const partialNote = page > 1 ? ` (falha na página ${page} após ler ${allActivities.length} itens)` : '';
      return {
        ok: false,
        status: 502,
        error: `Falha de rede ao consultar atividades no Strava${partialNote}: ${netErr?.message || 'erro de conexão'}.`
      };
    }

    if (!actRes.ok) {
      const errBody = await actRes.json().catch(() => ({}));
      const partialNote = page > 1 ? ` (interrompido na página ${page} após ${allActivities.length} atividades — tente novamente para não importar histórico incompleto)` : '';
      if (actRes.status === 401 || actRes.status === 403) {
        return {
          ok: false,
          status: 401,
          error: `Permissão recusada pelo Strava ao listar atividades${partialNote}. Reconecte marcando a permissão de leitura de atividades.`
        };
      }
      if (actRes.status === 429) {
        return {
          ok: false,
          status: 429,
          error: `Limite de requisições da API do Strava atingido (rate limit)${partialNote}. Aguarde cerca de 15 minutos e tente novamente.`
        };
      }
      return {
        ok: false,
        status: 502,
        error: errBody?.message
          ? `Erro na API do Strava (HTTP ${actRes.status})${partialNote}: ${errBody.message}`
          : `A API do Strava respondeu com erro HTTP ${actRes.status}${partialNote}.`
      };
    }

    let chunk;
    try {
      chunk = await actRes.json();
    } catch {
      return {
        ok: false,
        status: 502,
        error: `Resposta JSON inválida recebida do Strava na página ${page}.`
      };
    }

    if (!Array.isArray(chunk)) {
      return {
        ok: false,
        status: 502,
        error: `Formato inesperado retornado pelo Strava na página ${page}.`
      };
    }
    if (chunk.length === 0) break;
    allActivities.push(...chunk);
    if (chunk.length < 100) break;
  }

  return { ok: true, activities: allActivities };
}

export function mapStravaActivities(allActivities) {
  const mapped = [];
  for (const act of allActivities || []) {
    const sportType = String(act.sport_type || act.type || '');
    if (!SUPPORTED_TYPES.has(sportType)) continue;

    const distMeters = Number(act.distance || 0);
    const movingSec = Math.round(Number(act.moving_time || act.elapsed_time || 0));
    if (distMeters <= 0 && movingSec <= 0) continue;

    const startLocal = String(act.start_date_local || act.start_date || '');
    const date = /^\d{4}-\d{2}-\d{2}/.test(startLocal) ? startLocal.slice(0, 10) : new Date().toISOString().slice(0, 10);
    const time = startLocal.length >= 16 ? startLocal.slice(11, 16) : '07:00';

    const distKm = Number((distMeters / 1000).toFixed(2));
    let pace = '';
    if (distKm > 0 && movingSec > 0) {
      const secPerKm = Math.round(movingSec / distKm);
      const pm = Math.floor(secPerKm / 60);
      const ps = secPerKm % 60;
      pace = `${pm}:${String(ps).padStart(2, '0')}`;
    }

    const { modality, treadmillActivity } = mapModality(sportType, Boolean(act.trainer));
    const mapObj = act.map && typeof act.map === 'object' ? act.map : null;
    const polyline = mapObj && typeof mapObj.summary_polyline === 'string' ? mapObj.summary_polyline : '';
    const routePoints = polyline ? decodePolyline(polyline) : [];

    mapped.push({
      stravaId: String(act.id),
      title: String(act.name || 'Corrida Strava').trim(),
      date,
      time,
      modality,
      treadmillActivity,
      distanceKm: distKm,
      durationSec: movingSec,
      pace,
      elevationGainM: Math.round(Number(act.total_elevation_gain || 0)),
      caloriesKcal: Math.round(Number(act.calories || 0)),
      routePoints,
      source: 'strava_api'
    });
  }
  return mapped;
}
