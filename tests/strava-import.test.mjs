import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateRedirectUri,
  validateOAuthState,
  fetchStravaActivitiesPages,
  mapStravaActivities
} from '../supabase/functions/strava-import/strava-core.mjs';

test('Strava OAuth: validateRedirectUri aceita apenas origens e caminhos exatos na allowlist e rejeita bypass por prefixo de host ou caminho', () => {
  assert.equal(validateRedirectUri('https://devfelipyaraujo.github.io/nutritrack-dieta/').ok, true);
  assert.equal(validateRedirectUri('https://devfelipyaraujo.github.io/nutritrack-dieta').ok, true);
  assert.equal(validateRedirectUri('https://devfelipyaraujo.github.io/nutritrack-dieta/index.html').ok, true);
  assert.equal(validateRedirectUri('http://localhost:8080/index.html').ok, true);
  assert.equal(validateRedirectUri('https://localhost/').ok, true);
  assert.equal(validateRedirectUri('http://127.0.0.1:5173/').ok, true);

  // Sondas de bypass por prefixo de host ou caminho (Item 1 v131)
  assert.equal(validateRedirectUri('https://localhost.evil.com/').ok, false);
  assert.equal(validateRedirectUri('http://127.0.0.1.evil.com:8080/').ok, false);
  assert.equal(validateRedirectUri('https://devfelipyaraujo.github.io/nutritrack-dieta.evil/').ok, false);
  assert.equal(validateRedirectUri('https://devfelipyaraujo.github.io/outro-repo/').ok, false);
  assert.equal(validateRedirectUri('https://sub.devfelipyaraujo.github.io/nutritrack-dieta/').ok, false);
  assert.equal(validateRedirectUri('http://devfelipyaraujo.github.io/nutritrack-dieta/').ok, false);
  assert.equal(validateRedirectUri('https://evil.attacker.com/nutritrack-dieta/').ok, false);
  assert.equal(validateRedirectUri('javascript:alert(1)').ok, false);
  assert.equal(validateRedirectUri('').ok, false);
});

test('Strava OAuth: validateOAuthState exige nonce criptográfico alfanumérico de 16 a 128 caracteres', () => {
  assert.equal(validateOAuthState('a1b2c3d4e5f60718293a4b5c6d7e8f90').ok, true);
  assert.equal(validateOAuthState('curto123').ok, false);
  assert.equal(validateOAuthState('').ok, false);
  assert.equal(validateOAuthState('invalido com espacos 1234567890').ok, false);
});

test('Strava Paginação: falha HTTP 429/401/rede na página 1 propaga erro explícito (nunca 200 vazio)', async () => {
  const mockRateLimitFetch = async () => ({
    ok: false,
    status: 429,
    async json() { return { message: 'Rate Limit Exceeded' }; }
  });
  const res429 = await fetchStravaActivitiesPages('tok', mockRateLimitFetch);
  assert.equal(res429.ok, false);
  assert.equal(res429.status, 429);
  assert.match(res429.error, /rate limit/i);

  const mockAuthFailFetch = async () => ({
    ok: false,
    status: 401,
    async json() { return { message: 'Authorization Error' }; }
  });
  const res401 = await fetchStravaActivitiesPages('tok', mockAuthFailFetch);
  assert.equal(res401.ok, false);
  assert.equal(res401.status, 401);

  const mockNetThrowFetch = async () => {
    throw new Error('ECONNRESET');
  };
  const resNet = await fetchStravaActivitiesPages('tok', mockNetThrowFetch);
  assert.equal(resNet.ok, false);
  assert.equal(resNet.status, 502);
  assert.match(resNet.error, /ECONNRESET/);
});

test('Strava Paginação: falha na página 2 após página 1 cheia retorna erro explícito mencionando página 2 (nunca lista parcial silenciosa)', async () => {
  const page1Items = Array.from({ length: 100 }, (_, i) => ({
    id: 1000 + i,
    name: `Corrida #${i + 1}`,
    sport_type: 'Run',
    distance: 5000,
    moving_time: 1500,
    start_date_local: '2026-12-20T07:00:00Z'
  }));

  let callCount = 0;
  const mockPage2FailFetch = async (url) => {
    callCount++;
    if (/[?&]page=1(?:&|$)/.test(url)) {
      return { ok: true, status: 200, async json() { return page1Items; } };
    }
    return {
      ok: false,
      status: 503,
      async json() { return { message: 'Strava upstream unavailable' }; }
    };
  };

  const res = await fetchStravaActivitiesPages('tok', mockPage2FailFetch);
  assert.equal(callCount, 2);
  assert.equal(res.ok, false, 'Falha na página 2 nunca pode retornar ok: true parcial');
  assert.equal(res.status, 502);
  assert.match(res.error, /página 2/);
});

test('Strava Paginação & Mapeamento: sucesso multi-página agrega todas as corridas e decodifica modalidade/pace/rota', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => ({
    id: 2000 + i,
    name: `Treino ${i + 1}`,
    sport_type: 'Run',
    distance: 5000,
    moving_time: 1500,
    total_elevation_gain: 42,
    calories: 380,
    start_date_local: '2026-12-20T06:30:00Z',
    map: { summary_polyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' }
  }));
  const page2 = [
    {
      id: 3001,
      name: 'Esteira Inclinada',
      sport_type: 'VirtualRun',
      trainer: true,
      distance: 4000,
      moving_time: 1200,
      start_date_local: '2026-12-22T18:15:00Z'
    },
    {
      id: 3002,
      name: 'Yoga Ignorado',
      sport_type: 'Yoga',
      distance: 0,
      moving_time: 1800
    }
  ];

  const mockSuccessFetch = async (url) => {
    if (/[?&]page=1(?:&|$)/.test(url)) return { ok: true, status: 200, async json() { return page1; } };
    if (/[?&]page=2(?:&|$)/.test(url)) return { ok: true, status: 200, async json() { return page2; } };
    return { ok: true, status: 200, async json() { return []; } };
  };

  const fetched = await fetchStravaActivitiesPages('tok', mockSuccessFetch);
  assert.equal(fetched.ok, true);
  assert.equal(fetched.activities.length, 102);

  const mapped = mapStravaActivities(fetched.activities);
  assert.equal(mapped.length, 101, 'Yoga sem distância/não suportado deve ser filtrado');
  assert.equal(mapped[0].pace, '5:00');
  assert.equal(mapped[0].modality, 'corrida_ar_livre');
  assert.ok(mapped[0].routePoints.length >= 2);
  assert.equal(mapped[100].modality, 'esteira');
  assert.equal(mapped[100].treadmillActivity, 'corrida');
});
