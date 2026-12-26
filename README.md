# NutriTrack Pro

Aplicativo pessoal **offline-first (PWA + Android nativo via Capacitor 7 — v131)** para acompanhamento alimentar, cálculo automático de macronutrientes, hidratação, evolução de peso, avaliação física, medicações com alarmes nativos, musculação (catálogo RepDB), calistenia, corridas com GPS (Foreground Service + importação OAuth do Strava) e módulo social com desafios.

- **Web / PWA:** https://devfelipyaraujo.github.io/nutritrack-dieta/
- **Política de Privacidade e Exclusão Web:** https://devfelipyaraujo.github.io/nutritrack-dieta/privacy.html
- **APK Android (último Release assinado):** https://github.com/devfelipyaraujo/nutritrack-dieta/releases/tag/android-latest

---

## Arquitetura do Projeto

| Camada | Arquivos principais | Responsabilidade |
|---|---|---|
| **Interface & App Shell** | `index.html`, `style.css`, `app.js`, `privacy.html`, `media/canetinha-guia.mp4` | 14 views, modais, gráficos Chart.js, CSP + SRI, PWA |
| **Dados & Proteção Local** | `data.js`, `taco-db.js`, `parser.js` | Persistência `localStorage`, quarentena anti-corrupção, pré-backup obrigatório + desfazer, armazenamento local separado para chave USDA, inventário de chaves, cálculos metabólicos e ACSM |
| **Nuvem & Segurança** | `cloud.js`, `social.js`, `supabase/` | Auth + sync Supabase com isolamento estrito entre contas (RLS em 100% das tabelas), **19 migrations** completas e **4 Edge Functions** com JWT + rate limit persistente + CORS restrito |
| **IA, Nutrição & Strava** | `assistant.js`, `api.js`, `supabase/functions/strava-import/` | Assistente IA autenticado, ditado por voz com fallback offline, Open Food Facts, USDA proxy autenticado e importação OAuth 2.0 do Strava com validação de `state` e allowlist de `redirectUri` |
| **Fitness & GPS Nativo** | `exercises.js`, `exercises-db.js`, `gps-tracker.js`, `run-stickers.js`, `calisthenics.js` | Musculação, calistenia, gravador GPS via Android Foreground Service (`foregroundServiceType="location"`, sem `ACCESS_BACKGROUND_LOCATION`) e stickers PNG |
| **Empacotamento & CI** | `scripts/`, `capacitor.config.json`, `.github/workflows/build-android-apk.yml` | Bundle `www/` com validação estrita de assets, plugins Java nativos, versionamento único, build Release assinado (APK + AAB) |

---

## Inventário de Chaves Locais

| Chave | Área | Classificação | Backup JSON | Nuvem | Limpa no Logout / Exclusão |
|---|---|---|---|---|---|
| `nutritrack_pro_db_v2` | `localStorage` | Dado principal do usuário | Sim | Sim | Sim |
| `nutritrack_calisthenics_v1` | `localStorage` | Dado do usuário (satélite) | Sim | Sim (merge por item + timestamp) | Sim |
| `nutritrack_gps_settings_v1` | `localStorage` | Dado do usuário (preferências GPS) | Sim | Sim | Sim |
| `nutritrack_taco_override_v1` | `localStorage` | Dado do usuário (TACO atualizada) | Sim | Não | Sim |
| `nutritrack_local_secrets_v1` | `localStorage` | Armazenamento local separado (`usdaApiKey`, texto puro na origem) | Nunca | Nunca | Sim |
| `nutritrack_pre_import_backup_v1` | `localStorage` | Rede de segurança pré-importação | Não | Não | Sim |
| `nutritrack_quarantine_index_v1` / `nutritrack_quarantine_*` | `localStorage` | Quarentena de corrupção | Exportável sob demanda | Não | Sim (logout voluntário, troca de conta, reset em branco e exclusão) |
| `nutritrack_active_workout_v1` | `localStorage` | Estado transitório (treino ativo) | Não | Não | Sim |
| `nutritrack_active_gps_run_v1` | `localStorage` | Estado transitório (corrida ativa) | Não | Não | Sim |
| `nutritrack_med_alert_state_v1` | `localStorage` | Estado transitório diário (medicação) | Não | Não | Sim |
| `nutritrack_water_rem_last_ms_v1` | `localStorage` | Estado transitório (água) | Não | Não | Sim |
| `nutritrack_dismissed_dash_alerts_v1` | `localStorage` | Estado transitório (alertas dispensados 1h) | Não | Não | Sim |
| `nutritrack_api_cache_v1` | `localStorage` | Cache descartável (OFF / USDA) | Não | Não | Sim |
| `nutritrack_ai_chat_v1` | `sessionStorage` | Estado transitório da sessão (chat IA) | Não | Não | Sim |
| `nt_strava_oauth_pending` | `sessionStorage` | Flag transitória de retorno OAuth do Strava | Não | Não | Sim |
| `nt_strava_oauth_state` | `sessionStorage` | Nonce criptográfico `state` de uso único do OAuth Strava | Não | Não | Sim |
| `nutritrack_native_alarms_v1` | `SharedPreferences` (Android) | Alarmes nativos agendados (`med_`, `water_`, `rest_`) e data de meta de água batida | Não | Não | Sim (`NutriNotify.clearAll()` + cancelamento `AlarmManager` + `NotificationManager`) |

---

## Comandos Locais

```bash
# Rodar a suíte automatizada completa (Node built-in test runner)
npm test

# Verificar se package.json, sw.js, index.html e manifest.json estão na mesma versão
npm run version:check

# Avançar versão de forma única (package.json, sw.js, index.html e manifest.json)
npm run version:bump -- --next

# Gerar pasta www/ (falha com erro se faltar qualquer arquivo ou asset referenciado no HTML)
npm run prepare:web
```

---

## Reconstrução Completa do Backend (Supabase)

Todo o histórico do banco e das funções está versionado no repositório em `supabase/`:

1. Crie um novo projeto no Supabase e configure o Supabase CLI (`supabase link --project-ref <SEU_PROJECT_ID>`).
2. Aplique em ordem cronológica todas as **19 migrations** em `supabase/migrations/` (`supabase db push`) — inclui `user_app_state`, módulo social completo, geolocalização, bucket `avatars` + policies do Storage, `api_rate_limits`, `delete_my_account_data()`, exclusão de desafios sociais (`delete_social_challenge`) e endurecimento de RLS/privilégios.
3. Configure os Secrets do projeto no Supabase (sem colocá-los no Git):
   - `GEMINI_API_KEY` (chave da API de IA para `gemini-assistant`)
   - `USDA_API_KEY` (chave da API USDA FoodData Central para `usda-search`)
   - `STRAVA_CLIENT_ID` e `STRAVA_CLIENT_SECRET` (credenciais OAuth do aplicativo Strava para `strava-import`)
   - *(As variáveis `SUPABASE_URL`, `SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` são injetadas automaticamente pelo runtime do Supabase).*
4. Implante as **4 Edge Functions** com `--no-verify-jwt` (a validação de JWT é feita explicitamente dentro de cada função via `admin.auth.getUser(token)` para compatibilidade com chaves publishable/ECC e CORS preflight):
   - `supabase functions deploy gemini-assistant --no-verify-jwt` (limite: 80 req/h por usuário)
   - `supabase functions deploy usda-search --no-verify-jwt` (limite: 120 req/h por usuário)
   - `supabase functions deploy strava-import --no-verify-jwt` (limite: 30 req/h por usuário; OAuth 2.0 com allowlist de `redirectUri`, validação de `state` e propagação explícita de erros 401/429/502 em todas as páginas da API Strava)
   - `supabase functions deploy delete-account --no-verify-jwt` (limite: 5 req/h por usuário; apaga Storage `avatars/${userId}/*`, tabelas públicas e usuário no Auth)
5. Atualize `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` nos **5 arquivos** que referenciam o endpoint do projeto caso aponte para outro projeto: `cloud.js`, `assistant.js`, `api.js`, `app.js` (`STRAVA_EDGE_URL`) e `index.html` (diretivas `connect-src`, `img-src` e `media-src` da CSP).

---

## Segurança e Concessões Conscientes

- **CSP + SRI:** `index.html` aplica CSP sem `'unsafe-inline'` em `script-src` e com hashes SRI SHA-384 nas 6 bibliotecas de CDN + `tesseract.js@5.1.1`. `style-src 'unsafe-inline'` permanece como concessão consciente devido aos estilos dinâmicos da UI.
- **Armazenamento local separado e `allowBackup="false"` no Android:** o suporte legado à chave opcional `usdaApiKey` permanece isolado em `nutritrack_local_secrets_v1` para não vazar em backups JSON nem na nuvem (a interface de Perfil Corporal usa por padrão o proxy autenticado do servidor, e backups importados têm `usdaApiKey` higienizada antes da migração). No manifesto Android, `android:allowBackup="false"` é aplicado explicitamente para impedir que o Auto Backup / ADB Backup do sistema operacional copie dados locais de saúde ou `SharedPreferences` de alarmes sem ação explícita do usuário. O botão "Reiniciar em branco" apaga 100% dos satélites, cofre, quarentenas e alarmes nativos, preservando apenas o tema visual (`dark`/`light`).
- **Strava OAuth e APK Android:** o escopo `read,activity:read_all` é usado exclusivamente para permitir que atletas cujas corridas têm visibilidade padrão "Somente você" (`only_me`) no Strava importem seu histórico completo; nenhum token do Strava é persistido após a requisição. No APK Android (WebView local sem App Link de domínio), clicar em "Importar do Strava" orienta o usuário de forma explícita a realizar a autorização pela versão Web com o mesmo login, sincronizando as corridas automaticamente via nuvem.
- **Dívidas conhecidas planejadas para a Fase 1:**
  - **Merge multi-dispositivo sem perda na nuvem (Item 8 da auditoria):** adicionar `updatedAt` por item e *tombstones* no módulo satélite `calisthenics` (evitando sobrescrita de `unlockedLevels` ou ressurreição de sessão apagada), merge granular por registro nos mapas indexados por data (`hydration`, `workouts`, `medicationLogs`, `dailyWeights`) e controle de concorrência otimista (CAS por versão/timestamp no `upsert` de `user_app_state` com retry de merge, incluindo edições simultâneas com diferença ≤ 1s).
  - **Infraestrutura e UX de escala:** migração para IndexedDB, backup automático periódico, empacotamento Vite + TypeScript incremental, paginação/virtualização de listas longas, refinamentos de acessibilidade (`:focus-visible`, unidades `dvh`), deep link verificado (`assetlinks.json`) para OAuth nativo no Android e suíte E2E automatizada das 14 telas.

---

## Build Android Assinado (CI/CD) e Recuperação da Keystore

O workflow `.github/workflows/build-android-apk.yml` executa em todo push para `main`:
1. **Job `test`:** sintaxe de todos os scripts JS, `npm run version:check`, `npm test` e `npm run prepare:web`. Se qualquer passo falhar, o build Android é bloqueado.
2. **Job `build-apk`:** gera o projeto Capacitor, aplica `scripts/patch-android-manifest.mjs` (`versionCode`/`versionName` dinâmicos + `signingConfigs.release`) e compila:
   - **`NutriTrack-Pro-Android-vXX.apk`** (Release assinado com chave fixa, publicado na Release `android-latest` e nos Artifacts).
   - **`NutriTrack-Pro-Android-vXX.aab`** (Android App Bundle para upload no Google Play Console, nos Artifacts).

### Secrets esperados no GitHub Actions (nunca versionados no Git)
- `ANDROID_KEYSTORE_BASE64`: arquivo `nutritrack-release.jks` codificado em Base64.
- `ANDROID_KEYSTORE_PASSWORD`: senha da keystore.
- `ANDROID_KEY_ALIAS`: alias da chave (`nutritrack-release`).
- `ANDROID_KEY_PASSWORD`: senha da chave.

### Backup e recuperação da chave de assinatura
- A cópia local fica em `.keys/` (bloqueada no `.gitignore`). **Mantenha sempre uma cópia externa criptografada fora deste computador** (ex.: cofre de senhas ou drive privado com 2FA).
- Para restaurar em um novo ambiente ou repositório: recrie os 4 GitHub Secrets acima a partir do backup do `.jks` e da senha. Caso perca a chave após publicar na Play Store, será necessário acionar o processo de **redefinição da chave de upload (Play App Signing)** no Google Play Console.
