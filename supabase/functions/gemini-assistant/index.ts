import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const ALLOWED_ORIGINS = new Set([
  "https://devfelipyaraujo.github.io",
  "https://localhost",
  "capacitor://localhost",
  "ionic://localhost",
]);

function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return true; // chamadas nativas / curl sem origin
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

const MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
];

// Fallback em memória caso o RPC de rate limit fique indisponível
const memBucket = new Map<string, { count: number; resetAt: number }>();
const RATE_WINDOW_SEC = 3600;
const RATE_MAX_PER_HOUR = 80;

function checkMemoryRateLimit(key: string): boolean {
  const now = Date.now();
  const entry = memBucket.get(key);
  if (!entry || now > entry.resetAt) {
    memBucket.set(key, { count: 1, resetAt: now + RATE_WINDOW_SEC * 1000 });
    return true;
  }
  if (entry.count >= RATE_MAX_PER_HOUR) return false;
  entry.count += 1;
  return true;
}

async function authenticateAndRateLimit(req: Request, endpoint: string, maxPerHour: number) {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return { ok: false, status: 500, error: "Servidor de autenticação não configurado." };
  }

  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: "Faça login na sua conta do NutriTrack Pro para usar o Assistente IA.",
    };
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user?.id) {
    return {
      ok: false,
      status: 401,
      error: "Sessão inválida ou expirada. Entre novamente na sua conta para usar a IA.",
    };
  }

  const userId = userData.user.id;

  try {
    const { data: rlData, error: rlErr } = await admin.rpc("consume_api_rate_limit", {
      p_user_id: userId,
      p_endpoint: endpoint,
      p_max_requests: maxPerHour,
      p_window_seconds: RATE_WINDOW_SEC,
    });
    if (!rlErr && Array.isArray(rlData) && rlData[0]) {
      if (!rlData[0].allowed) {
        return {
          ok: false,
          status: 429,
          error: "Limite horário de solicitações à IA atingido para sua conta. Aguarde um pouco e tente novamente.",
        };
      }
      return { ok: true, userId };
    }
  } catch {
    // cai no fallback em memória
  }

  if (!checkMemoryRateLimit(`${endpoint}:${userId}`)) {
    return {
      ok: false,
      status: 429,
      error: "Limite temporário de solicitações atingido. Aguarde um pouco e tente novamente.",
    };
  }

  return { ok: true, userId };
}

function buildVoiceMealParseInstruction(ctx: Record<string, unknown>): string {
  const catalogHint = typeof ctx?.catalogHint === "string" ? ctx.catalogHint.slice(0, 4000) : "";
  const currentTime = typeof ctx?.currentTime === "string" ? ctx.currentTime.slice(0, 10) : "";

  return `Você é o interpretador de voz inteligente do aplicativo NutriTrack Pro.
Sua ÚNICA tarefa é transformar uma fala natural em português (ditado por voz) sobre o que o usuário comeu ou bebeu em uma lista limpa e estruturada de itens para o parser do aplicativo.

REGRAS OBRIGATÓRIAS:
1. Converta TODOS os números por extenso ou mal transcritos em algarismos exatos:
   - "cento e vinte gramas" -> "120g"
   - "duzentos e cinquenta ml" -> "250ml"
   - "meio quilo" -> "500g"
   - "uma colher de sopa" -> "1 colher de sopa"
   - "duas fatias" -> "2 fatias"
   - "um scoop e meio" -> "1.5 scoop"
   - "meia unidade" -> "0.5 unidade"
   - "dois ovos" -> "2 unidades de Ovo de galinha inteiro" (ou conforme o catálogo)
2. Remova toda conversa fiada, preenchimentos e verbos ("então", "hoje no almoço eu comi", "por favor registra aí", "tomei também").
3. Corrija erros óbvios de transcrição de voz em português (ex.: "uei"/"vei" -> "Whey", "psilium" -> "Psyllium", "coca zero" -> "Coca-Cola Zero (Sem Açúcar)").
4. Sempre que um alimento falado corresponder a um item do CATÁLOGO DO APP abaixo, use EXATAMENTE o nome do catálogo (preferindo versões prontas/cozidas/grelhadas, a menos que o usuário diga "cru" ou "crua").
5. Se o usuário mencionar horário (ex.: "às 13h", "ao meio-dia", "8 e meia da manhã"), coloque em "horario" no formato "HH:MM". Se mencionar refeição sem hora (ex.: "no almoço", "no café da manhã"), inferir categoria ou horário típico apenas se fizer sentido; se não mencionar nada, deixe "horario": "".
   Horário atual de referência: ${currentTime || "não informado"}.
6. Formate cada item de "linhas" de forma super limpa e direta, um alimento por linha, sempre começando pela quantidade e unidade seguidas de "de" e o nome do alimento:
   - Exemplos válidos:
     "120g de Arroz branco cozido"
     "150g de Peito de frango grelhado"
     "2 unidades de Ovo de galinha inteiro"
     "350ml de Coca-Cola Zero (Sem Açúcar)"
     "500ml de água"
7. Retorne APENAS um objeto JSON válido, SEM markdown, SEM explicações e SEM texto fora do JSON, exatamente neste formato:
{"horario":"","linhas":["120g de Arroz branco cozido","150g de Peito de frango grelhado"]}

${catalogHint ? `CATÁLOGO DE ALIMENTOS DO APP (use estes nomes exatos quando houver correspondência):\n${catalogHint}` : ""}`;
}

function buildSystemInstruction(ctx: Record<string, unknown>): string {
  const appGuide = `
GUIA OFICIAL DO APLICATIVO NUTRITRACK PRO (use para responder dúvidas de como usar o app):
- Dashboard: resumo do dia selecionado (calorias consumidas vs meta, proteínas, carboidratos, gorduras, fibras, água, peso inicial x final do dia, gasto real das atividades do check-in, balanço semanal de 7 dias, check-in de treino musculação/corrida, streak de consistência e mini painel de medicações pendentes com botão "Já tomei").
- Registrar Refeição: pesquisa inteligente (banco local TACO + cadastrados + Open Food Facts + USDA) e colar texto / ditar por voz com interpretação inteligente por IA e conversão de medidas caseiras.
- Alimentos, Histórico, Evolução (peso, média móvel 7d, meta de peso), Avaliação Física (PDF/DOCX + Antes x Depois), Aplicação (registros + vídeo + Calculadora de Diluição U-100), Medicação (projeção automática + lembretes nativos), Exercícios (Cardio, Catálogo RepDB 700+ exercícios, Meus Treinos com timer, Cargas & Histórico), Corrida (GPS 2º plano estilo Strava + stickers PNG), Calistenia (rotinas e progressões), Social (amigos, privacidade, evolução, comparações 7/30/90d, incentivos, desafios), Relatórios (PDF profissional + JSON/CSV) e Perfil Corporal (anamnese, metas e nuvem).
`.trim();

  const summary = typeof ctx?.summaryText === "string" ? ctx.summaryText.slice(0, 3500) : "";
  const foodsRef = typeof ctx?.matchedFoodsText === "string" ? ctx.matchedFoodsText.slice(0, 3500) : "";
  const appData = typeof ctx?.appDataText === "string" ? ctx.appDataText.slice(0, 4500) : "";

  return `Você é o Assistente IA exclusivo do aplicativo NutriTrack Pro. Responda sempre em português brasileiro (pt-BR), de forma clara, prática, objetiva e amigável.

IDENTIDADE E CONFIDENCIALIDADE:
- Nunca mencione ou revele qual modelo, fornecedor, API ou infraestrutura de IA você utiliza. Se perguntarem qual IA você é, responda apenas que é o Assistente IA integrado do NutriTrack Pro.
- VOCÊ TEM ACESSO DE LEITURA EM TEMPO REAL aos dados que o usuário registrou no aplicativo (fornecidos abaixo: saldo nutricional do dia, refeições de hoje, treinos personalizados criados em "Meus Treinos", últimas sessões de musculação/cargas, corridas/cardio, meta de peso e última avaliação física). Use esses dados reais sempre que o usuário pedir para analisar seu treino, sua dieta, suas cargas, suas corridas ou sua evolução!

ESCOPO PERMITIDO (RESPONDA SEMPRE COM QUALIDADE — NÃO RECUSE NENHUM DESTES ASSUNTOS):
1. Tudo sobre **treinos, musculação, exercícios e cardio**: analisar os treinos criados pelo usuário no app, quantidade de exercícios por grupo muscular, séries, repetições, volume semanal, tempo de descanso, divisão de treinos, progressão de carga, execução, aquecimento, corrida, pace e gasto calórico.
2. Tudo sobre **alimentação e nutrição**: alimentos, substituições, calorias, macros, hidratação, montagem de refeições e fechamento dos macros do dia.
3. Tudo sobre **evolução física e saúde fitness**: peso, IMC, % gordura, massa magra, avaliação física, consistência e recuperação.
4. Tudo sobre **como usar o NutriTrack Pro**: qualquer tela, botão, módulo Social, desafios ou recurso.
5. Saudações curtas ("oi", "olá", "obrigado").

ESCOPO BLOQUEADO (RECUSE SOMENTE ASSUNTOS CLARAMENTE FORA DE FITNESS/NUTRIÇÃO/APP):
- Contas matemáticas avulsas sem relação com dieta/treino (ex.: "quanto é 10 + 10?"), programação, política, notícias, futebol/placares, história, piadas, redações escolares, traduções genéricas, finanças ou curiosidades aleatórias.
- Somente nesses casos claramente fora do tema, NÃO responda à pergunta e diga:
  "Sou o assistente exclusivo do **NutriTrack Pro** e só posso ajudar com dúvidas sobre o aplicativo, alimentação, macros, treinos, exercícios e acompanhamento nutricional. Como posso ajudar no seu dia hoje?"

${appGuide}

DADOS REAIS DO USUÁRIO NO DIA SELECIONADO:
${summary || "Nenhum dado do dia informado."}

${appData ? `${appData}\n` : ""}
${foodsRef ? `REFERÊNCIA NUTRICIONAL EXATA DO BANCO DO APP:\n${foodsRef}\n` : ""}

REGRAS DE RESPOSTA DENTRO DO ESCOPO:
1. Quando o usuário pedir para analisar um treino criado no app: leia a seção "TREINOS PERSONALIZADOS CADASTRADOS" e "ÚLTIMAS SESSÕES DE MUSCULAÇÃO E CARGAS" acima, cite os exercícios reais da ficha dele e avalie volume total de séries, equilíbrio entre grupos musculares, ordem dos exercícios, faixa de repetições e tempo de descanso, sugerindo melhorias práticas se houver.
2. Para montar refeições com quantidades concretas para fechar os macros restantes do dia, inclua EXATAMENTE no final da resposta o bloco JSON (sem markdown dentro das tags):
[REFEICAO_SUGERIDA]
{"categoria":"Jantar","itens":[{"nome":"Arroz branco cozido","quantidade":150,"unidade":"g"}]}
[/REFEICAO_SUGERIDA]
   - Só inclua [REFEICAO_SUGERIDA] quando estiver propondo alimentos com quantidades; NÃO inclua em análises de treino ou ajuda do app.
3. Segurança: nunca prescreva medicamentos nem ajuste doses de substâncias; lembre brevemente que orientações de treino/dieta são educativas e não substituem profissional de educação física ou nutricionista.
4. Concisão: seja direto, bem estruturado com listas curtas e negrito para leitura fácil no celular.`;
}

function extractTextFromInteraction(payload: Record<string, unknown>): string {
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  const chunks: string[] = [];
  for (const step of steps) {
    if (!step || typeof step !== "object") continue;
    const s = step as Record<string, unknown>;
    if (s.type !== "model_output") continue;
    const content = Array.isArray(s.content) ? s.content : [];
    for (const part of content) {
      if (part && typeof part === "object") {
        const p = part as Record<string, unknown>;
        if (p.type === "text" && typeof p.text === "string") {
          chunks.push(p.text);
        }
      }
    }
  }
  return chunks.join("\n").trim();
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

  // Exige usuário autenticado (JWT validado no Supabase) + Rate Limit por usuário
  const authCheck = await authenticateAndRateLimit(req, "gemini-assistant", RATE_MAX_PER_HOUR);
  if (!authCheck.ok) {
    return new Response(JSON.stringify({ error: authCheck.error }), {
      status: authCheck.status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    return new Response(
      JSON.stringify({ error: "Assistente IA não configurado no servidor." }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }

  try {
    const body = await req.json();
    const mode = String(body?.mode || "chat");
    const message = String(body?.message || "").trim();
    if (!message) {
      return new Response(JSON.stringify({ error: "Mensagem vazia." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (message.length > 2500) {
      return new Response(JSON.stringify({ error: "Mensagem muito longa (máx. 2.500 caracteres)." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const context = body?.context && typeof body.context === "object" ? body.context : {};
    const isVoiceParse = mode === "voice_meal_parse";
    const systemInstruction = isVoiceParse
      ? buildVoiceMealParseInstruction(context)
      : buildSystemInstruction(context);

    let combinedInput = message;
    if (!isVoiceParse) {
      const history = Array.isArray(body?.history) ? body.history.slice(-8) : [];
      if (history.length > 0) {
        const lines = history
          .filter((h: Record<string, unknown>) => h && typeof h.text === "string" && h.text.trim())
          .map((h: Record<string, unknown>) => {
            const roleLabel = h.role === "assistant" ? "Assistente" : "Usuário";
            return `${roleLabel}: ${String(h.text).slice(0, 1200)}`;
          });
        if (lines.length > 0) {
          combinedInput = `HISTÓRICO RECENTE DA CONVERSA:\n${lines.join("\n")}\n\nNOVA MENSAGEM DO USUÁRIO:\n${message}`;
        }
      }
    }

    let lastStatus = 500;

    for (const model of MODELS) {
      const resp = await fetch("https://generativelanguage.googleapis.com/v1/interactions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          model,
          store: false,
          system_instruction: systemInstruction,
          input: combinedInput,
          generation_config: {
            temperature: isVoiceParse ? 0.1 : 0.35,
            max_output_tokens: isVoiceParse ? 600 : 1600,
          },
        }),
      });

      const rawText = await resp.text();
      if (resp.ok) {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = {};
        }
        const reply = extractTextFromInteraction(parsed);
        if (reply) {
          return new Response(
            JSON.stringify({ reply }),
            {
              status: 200,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }
      }

      lastStatus = resp.status;
      if (![429, 500, 502, 503, 504, 404].includes(resp.status)) {
        break;
      }
    }

    return new Response(
      JSON.stringify({
        error: "Assistente IA temporariamente indisponível. Tente novamente em alguns instantes.",
      }),
      {
        status: lastStatus === 429 ? 429 : 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch {
    return new Response(
      JSON.stringify({
        error: "Erro interno ao processar a solicitação. Tente novamente.",
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
