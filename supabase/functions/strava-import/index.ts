import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = new Set([
  "https://devfelipyaraujo.github.io",
  "https://localhost",
  "capacitor://localhost",
  "ionic://localhost",
]);

function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const allowOrigin = origin && isAllowedOrigin(origin) ? origin : "https://devfelipyaraujo.github.io";
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function decodePolyline(encoded: string, maxPoints = 220): Array<{ lat: number; lng: number }> {
  if (!encoded || typeof encoded !== "string") return [];
  const points: Array<{ lat: number; lng: number }> = [];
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
      lng: Number((lng / 1e5).toFixed(5)),
    });
  }
  if (points.length <= maxPoints) return points;
  const step = (points.length - 1) / (maxPoints - 1);
  const sampled: Array<{ lat: number; lng: number }> = [];
  for (let i = 0; i < maxPoints; i++) {
    sampled.push(points[Math.round(i * step)]);
  }
  return sampled;
}

const SUPPORTED_TYPES = new Set([
  "Run",
  "TrailRun",
  "VirtualRun",
  "Walk",
  "Hike",
  "Ride",
  "VirtualRide",
  "Elliptical",
  "Workout",
]);

function mapModality(sportType: string, isTrainer: boolean): { modality: string; treadmillActivity: string | null } {
  const t = String(sportType || "Run");
  if (t === "VirtualRun" || (isTrainer && (t === "Run" || t === "Walk"))) {
    return { modality: "esteira", treadmillActivity: t === "Walk" ? "caminhada" : "corrida" };
  }
  if (t === "Run" || t === "TrailRun") return { modality: "corrida_ar_livre", treadmillActivity: null };
  if (t === "Walk" || t === "Hike") return { modality: "caminhada_ar_livre", treadmillActivity: null };
  if (t === "Ride" || t === "VirtualRide") return { modality: "bicicleta", treadmillActivity: null };
  if (t === "Elliptical") return { modality: "eliptico", treadmillActivity: null };
  return { modality: "outro", treadmillActivity: null };
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  const origin = req.headers.get("origin");

  if (req.method === "OPTIONS") {
    if (origin && !isAllowedOrigin(origin)) {
      return new Response("Forbidden origin", { status: 403 });
    }
    return new Response("ok", { headers: corsHeaders });
  }

  if (origin && !isAllowedOrigin(origin)) {
    return new Response(JSON.stringify({ error: "Origem não autorizada." }), {
      status: 403,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();

  if (!token) {
    return new Response(
      JSON.stringify({ error: "Faça login na sua conta NutriTrack antes de conectar o Strava." }),
      { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
  if (!supabaseUrl || !serviceKey) {
    return new Response(
      JSON.stringify({ error: "Servidor de autenticação não configurado." }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user?.id) {
    return new Response(
      JSON.stringify({ error: "Sessão inválida ou expirada. Faça login novamente." }),
      { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  try {
    const { data: rlData, error: rlErr } = await admin.rpc("consume_api_rate_limit", {
      p_user_id: userData.user.id,
      p_endpoint: "strava-import",
      p_max_requests: 30,
      p_window_seconds: 3600,
    });
    if (!rlErr && Array.isArray(rlData) && rlData[0] && !rlData[0].allowed) {
      return new Response(
        JSON.stringify({ error: "Limite horário de sincronizações com o Strava atingido. Tente novamente mais tarde." }),
        { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  } catch {
    // continua se RPC falhar temporariamente
  }

  const clientId = Deno.env.get("STRAVA_CLIENT_ID") || "312035";
  const clientSecret = Deno.env.get("STRAVA_CLIENT_SECRET") || "";

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Corpo JSON inválido." }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const action = String(body.action || "");

  if (action === "auth_url") {
    const redirectUri = String(body.redirectUri || "https://devfelipyaraujo.github.io/nutritrack-dieta/");
    const state = String(body.state || "");
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      approval_prompt: "auto",
      scope: "read,activity:read_all",
    });
    if (state) params.set("state", state);
    return new Response(
      JSON.stringify({
        url: `https://www.strava.com/oauth/authorize?${params.toString()}`,
        clientId,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  if (action === "exchange_and_fetch") {
    if (!clientSecret) {
      return new Response(
        JSON.stringify({ error: "STRAVA_CLIENT_SECRET ainda não configurado no servidor Supabase." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    const code = String(body.code || "").trim();
    if (!code) {
      return new Response(JSON.stringify({ error: "Código de autorização Strava ausente." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const tokenRes = await fetch("https://www.strava.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: "authorization_code",
      }),
    });

    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenJson.access_token) {
      return new Response(
        JSON.stringify({
          error: tokenJson.message || "Falha ao autorizar com o Strava. Tente conectar novamente.",
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const accessToken = String(tokenJson.access_token);
    const athlete = tokenJson.athlete || {};

    // Busca até 10 páginas (1.000 atividades) do histórico completo do atleta
    const allActivities: Array<Record<string, unknown>> = [];
    for (let page = 1; page <= 10; page++) {
      const actRes = await fetch(
        `https://www.strava.com/api/v3/athlete/activities?per_page=100&page=${page}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );
      if (!actRes.ok) break;
      const chunk = await actRes.json().catch(() => []);
      if (!Array.isArray(chunk) || chunk.length === 0) break;
      allActivities.push(...chunk);
      if (chunk.length < 100) break;
    }

    const mapped = [];
    for (const act of allActivities) {
      const sportType = String(act.sport_type || act.type || "");
      if (!SUPPORTED_TYPES.has(sportType)) continue;

      const distMeters = Number(act.distance || 0);
      const movingSec = Math.round(Number(act.moving_time || act.elapsed_time || 0));
      if (distMeters <= 0 && movingSec <= 0) continue;

      const startLocal = String(act.start_date_local || act.start_date || "");
      const date = /^\d{4}-\d{2}-\d{2}/.test(startLocal) ? startLocal.slice(0, 10) : new Date().toISOString().slice(0, 10);
      const time = startLocal.length >= 16 ? startLocal.slice(11, 16) : "07:00";

      const distKm = Number((distMeters / 1000).toFixed(2));
      let pace = "";
      if (distKm > 0 && movingSec > 0) {
        const secPerKm = Math.round(movingSec / distKm);
        const pm = Math.floor(secPerKm / 60);
        const ps = secPerKm % 60;
        pace = `${pm}:${String(ps).padStart(2, "0")}`;
      }

      const { modality, treadmillActivity } = mapModality(sportType, Boolean(act.trainer));
      const mapObj = (act.map && typeof act.map === "object") ? (act.map as Record<string, unknown>) : null;
      const polyline = mapObj && typeof mapObj.summary_polyline === "string" ? mapObj.summary_polyline : "";
      const routePoints = polyline ? decodePolyline(polyline) : [];

      mapped.push({
        stravaId: String(act.id),
        title: String(act.name || "Corrida Strava").trim(),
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
        source: "strava_api",
      });
    }

    return new Response(
      JSON.stringify({
        athlete: {
          id: athlete.id || null,
          name: [athlete.firstname, athlete.lastname].filter(Boolean).join(" ").trim() || "Atleta Strava",
        },
        totalFetched: allActivities.length,
        activities: mapped,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  return new Response(JSON.stringify({ error: "Ação inválida." }), {
    status: 400,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
