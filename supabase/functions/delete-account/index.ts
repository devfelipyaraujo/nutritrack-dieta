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

const RATE_WINDOW_SEC = 3600;
const RATE_MAX_PER_HOUR = 5;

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
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !serviceKey || !anonKey) {
    return new Response(JSON.stringify({ error: "Servidor de exclusão não configurado." }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return new Response(JSON.stringify({ error: "Autenticação obrigatória para excluir a conta." }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  if (String(body?.confirm || "").trim().toUpperCase() !== "EXCLUIR") {
    return new Response(
      JSON.stringify({ error: "Confirmação explícita necessária (envie confirm: 'EXCLUIR')." }),
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user?.id) {
    return new Response(JSON.stringify({ error: "Sessão inválida ou expirada." }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const userId = userData.user.id;

  // Rate limit persistente por usuário (evita abuso do endpoint de exclusão)
  try {
    const { data: rlData, error: rlErr } = await admin.rpc("consume_api_rate_limit", {
      p_user_id: userId,
      p_endpoint: "delete-account",
      p_max_requests: RATE_MAX_PER_HOUR,
      p_window_seconds: RATE_WINDOW_SEC,
    });
    if (!rlErr && Array.isArray(rlData) && rlData[0] && !rlData[0].allowed) {
      return new Response(
        JSON.stringify({ error: "Muitas tentativas de exclusão em seguida. Aguarde antes de tentar novamente." }),
        { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  } catch {
    // continua se o rate limit falhar
  }

  // 1) Remove arquivos do usuário no Storage (bucket avatars/${userId}/*)
  let storageFilesRemoved: string[] = [];
  let storageWarning: string | null = null;
  try {
    const pathsToDelete = new Set<string>([`${userId}/avatar.jpg`]);
    const { data: listed, error: listErr } = await admin.storage
      .from("avatars")
      .list(userId, { limit: 100 });
    if (!listErr && Array.isArray(listed)) {
      for (const item of listed) {
        if (item?.name) pathsToDelete.add(`${userId}/${item.name}`);
      }
    }
    const targets = Array.from(pathsToDelete);
    if (targets.length > 0) {
      const { data: removed, error: remErr } = await admin.storage
        .from("avatars")
        .remove(targets);
      if (remErr) {
        storageWarning = remErr.message;
      } else if (Array.isArray(removed)) {
        storageFilesRemoved = removed.map((f) => f.name).filter(Boolean);
      }
    }
  } catch (sErr) {
    storageWarning = String(sErr);
  }

  // 2) Apaga todos os dados públicos do usuário via RPC autenticada no contexto do próprio JWT
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: rpcErr } = await userClient.rpc("delete_my_account_data");
  if (rpcErr) {
    return new Response(
      JSON.stringify({
        deleted: false,
        partial: storageFilesRemoved.length > 0,
        stepFailed: "database_data",
        error: "Falha ao remover dados do usuário no banco: " + rpcErr.message + ". Tente novamente.",
      }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  // 3) Apaga o usuário definitivamente no Supabase Auth (cumpre política Google Play Store)
  const { error: delAuthErr } = await admin.auth.admin.deleteUser(userId);
  if (delAuthErr) {
    return new Response(
      JSON.stringify({
        deleted: false,
        partial: true,
        stepFailed: "auth_user",
        storageFilesRemoved,
        error: "Os dados e o avatar foram removidos, mas houve falha ao encerrar o login (" + delAuthErr.message + "). Toque em excluir novamente para concluir.",
      }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  return new Response(
    JSON.stringify({
      deleted: true,
      user_id: userId,
      storageFilesRemoved,
      storageWarning,
      deleted_at: new Date().toISOString(),
    }),
    { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
});
