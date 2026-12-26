import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  STRAVA_OAUTH_SCOPE,
  validateRedirectUri,
  validateOAuthState,
  fetchStravaActivitiesPages,
  mapStravaActivities,
} from "./strava-core.mjs";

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
    const redirCheck = validateRedirectUri(body.redirectUri || "https://devfelipyaraujo.github.io/nutritrack-dieta/");
    if (!redirCheck.ok) {
      return new Response(JSON.stringify({ error: redirCheck.error }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const stateCheck = validateOAuthState(body.state);
    if (!stateCheck.ok) {
      return new Response(JSON.stringify({ error: stateCheck.error }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirCheck.redirectUri!,
      approval_prompt: "auto",
      scope: STRAVA_OAUTH_SCOPE,
      state: stateCheck.state!,
    });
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

    let tokenRes: Response;
    try {
      tokenRes = await fetch("https://www.strava.com/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          grant_type: "authorization_code",
        }),
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ error: `Falha de conexão com o Strava ao validar autorização: ${(err as Error)?.message || "erro de rede"}.` }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenJson.access_token) {
      return new Response(
        JSON.stringify({
          error: tokenJson.message || "Falha ao autorizar com o Strava (código inválido ou expirado). Tente conectar novamente.",
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const accessToken = String(tokenJson.access_token);
    const athlete = tokenJson.athlete || {};

    const pagesResult = await fetchStravaActivitiesPages(accessToken, fetch, 10);
    if (!pagesResult.ok) {
      return new Response(
        JSON.stringify({ error: pagesResult.error }),
        { status: pagesResult.status || 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const allActivities = pagesResult.activities || [];
    const mapped = mapStravaActivities(allActivities);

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
