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
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Vary": "Origin",
  };
}

const RATE_WINDOW_SEC = 3600;
const RATE_MAX_PER_HOUR = 120;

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

  if (req.method !== "GET") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Exige usuário autenticado (JWT válido) + Rate Limit por usuário
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return new Response(
      JSON.stringify({ error: "Faça login na sua conta para pesquisar na base USDA pelo servidor do NutriTrack Pro." }),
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
      p_endpoint: "usda-search",
      p_max_requests: RATE_MAX_PER_HOUR,
      p_window_seconds: RATE_WINDOW_SEC,
    });
    if (!rlErr && Array.isArray(rlData) && rlData[0] && !rlData[0].allowed) {
      return new Response(
        JSON.stringify({ error: "Limite horário de pesquisas USDA atingido. Tente novamente mais tarde." }),
        { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  } catch {
    // continua se RPC falhar temporariamente
  }

  const apiKey = Deno.env.get("USDA_API_KEY");
  if (!apiKey) {
    return new Response(
      JSON.stringify({ error: "USDA_API_KEY ainda não configurada nos Secrets do Supabase." }),
      { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  const url = new URL(req.url);
  const query = (url.searchParams.get("query") || url.searchParams.get("q") || "").trim();
  const pageSizeRaw = Number(url.searchParams.get("pageSize") || "15");
  const pageSize = Math.min(25, Math.max(1, Number.isFinite(pageSizeRaw) ? Math.round(pageSizeRaw) : 15));

  if (!query || query.length < 2) {
    return new Response(JSON.stringify({ foods: [] }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const usdaParams = new URLSearchParams({
      api_key: apiKey,
      query,
      pageSize: String(pageSize),
    });

    const resp = await fetch(`https://api.nal.usda.gov/fdc/v1/foods/search?${usdaParams.toString()}`, {
      method: "GET",
      headers: { "Accept": "application/json" },
    });

    const bodyText = await resp.text();
    return new Response(bodyText, {
      status: resp.status,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        "Cache-Control": "private, max-age=1800",
      },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "Falha ao consultar USDA FoodData Central", detail: String(err) }),
      { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
