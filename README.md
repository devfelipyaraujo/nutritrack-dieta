# NutriTrack Pro

Aplicativo pessoal **offline-first (PWA + Android nativo via Capacitor 7)** para acompanhamento alimentar, cálculo automático de macronutrientes, hidratação, evolução de peso, avaliação física, medicações com alarmes nativos, musculação (catálogo RepDB), calistenia, corridas com GPS em segundo plano e módulo social com desafios.

- **Web / PWA:** https://devfelipyaraujo.github.io/nutritrack-dieta/
- **Política de Privacidade:** https://devfelipyaraujo.github.io/nutritrack-dieta/privacy.html
- **APK Android (última versão assinada):** https://github.com/devfelipyaraujo/nutritrack-dieta/releases/tag/android-latest

---

## Arquitetura do Projeto

| Camada | Arquivos principais | Responsabilidade |
|---|---|---|
| **Interface & App Shell** | `index.html`, `style.css`, `app.js`, `privacy.html` | Views, modais, gráficos Chart.js, CSP + SRI, PWA |
| **Dados & Blindagem** | `data.js`, `taco-db.js`, `parser.js` | Persistência local (`localStorage`), quarentena anti-corrupção, pré-backup + desfazer, cofre local de segredos, cálculos metabólicos e ACSM |
| **Nuvem & Segurança** | `cloud.js`, `social.js`, `supabase/` | Auth + sync Supabase (RLS em 100% das tabelas), Edge Functions com JWT + rate limit persistente + CORS restrito |
| **IA & APIs Nutricionais** | `assistant.js`, `api.js` | Assistente IA autenticado, ditado por voz inteligente com fallback local, Open Food Facts, USDA proxy autenticado |
| **Fitness & GPS Nativo** | `exercises.js`, `exercises-db.js`, `gps-tracker.js`, `run-stickers.js`, `calisthenics.js` | Musculação, calistenia, gravador GPS em 2º plano (Android Foreground Service) e stickers PNG |
| **Empacotamento & CI** | `scripts/`, `capacitor.config.json`, `.github/workflows/build-android-apk.yml` | Bundle `www/`, plugins Java nativos, versionamento único, assinatura fixa de release (APK + AAB) |

---

## Comandos Úteis

```bash
# Rodar toda a suíte de testes automatizados (Node built-in test runner)
npm test

# Verificar se package.json, sw.js e index.html estão na mesma versão
npm run version:check

# Avançar versão automaticamente em package.json, sw.js e index.html (ex.: v84 -> v85)
npm run version:bump -- --next

# Ou definir uma versão específica (ex.: v85)
npm run version:bump -- 85

# Gerar pasta www/ para deploy estático ou Capacitor
npm run prepare:web
```

---

## Segurança e Proteção de Dados

1. **Quarentena de JSON corrompido:** se o armazenamento local sofrer corrupção, o conteúdo bruto é preservado em `nutritrack_quarantine_*` sem sobrescrever os dados principais nem subir estado vazio para a nuvem.
2. **Importação segura com Desfazer:** valida a estrutura, salva cópia pré-importação automática e permite desfazer em 1 clique (incluindo Calistenia e configurações de GPS).
3. **Cofre local de segredos:** chaves pessoais (como `usdaApiKey` opcional) ficam isoladas em `nutritrack_local_secrets_v1` e nunca entram em exportações JSON ou na nuvem.
4. **Backend blindado (Supabase):**
   - RLS ativo em todas as tabelas de `public`.
   - RPCs sociais restritas a `authenticated` (`anon` revogado).
   - Edge Functions (`gemini-assistant`, `usda-search`, `delete-account`) validam JWT do usuário, aplicam rate limit persistente por conta (`api_rate_limits`) e restringem CORS às origens oficiais.
   - Migrations e Edge Functions versionadas em `supabase/`.
5. **Web & Android:** CSP no `index.html`, SRI SHA-384 em todas as bibliotecas CDN, `allowMixedContent: false`, headers de segurança em `netlify.toml`, e `SCHEDULE_EXACT_ALARM` compatível com a Play Store.

---

## Build Android Assinado & Checklist Google Play Store

O workflow `.github/workflows/build-android-apk.yml` executa automaticamente em todo push para `main`:
1. **Job `test`:** checagem de sintaxe de todos os scripts JS, `npm run version:check`, `npm test` e `npm run prepare:web`.
2. **Job `build-apk`:** gera o projeto Capacitor Android, aplica `versionCode`/`versionName` dinâmicos e compila:
   - **`NutriTrack-Pro-Android-vXX.apk`** (Release assinado com chave fixa — permite instalar atualizações por cima sem desinstalar).
   - **`NutriTrack-Pro-Android-vXX.aab`** (Android App Bundle pronto para upload no Google Play Console, disponível nos Artifacts do GitHub Actions).

### Checklist rápido antes de enviar à Google Play Store
- [x] Assinatura fixa de release configurada via GitHub Secrets (`ANDROID_KEYSTORE_*`) — **guarde backup seguro da pasta `.keys/` fora do Git**.
- [x] `versionCode` incrementando automaticamente a cada release (`package.json`).
- [x] `allowMixedContent: false` e remoção de `USE_EXACT_ALARM`.
- [x] Página pública de Política de Privacidade (`privacy.html`).
- [x] Fluxo in-app de exclusão definitiva de conta e dados (`Perfil Corporal → Excluir minha conta e dados` + Edge Function `delete-account`).
- [ ] No Google Play Console: preencher **Segurança dos Dados (Data Safety)** declarando Localização (somente durante corrida/check-in), E-mail (conta opcional) e Saúde/Fitness (dados registrados pelo usuário), e informar a URL `https://devfelipyaraujo.github.io/nutritrack-dieta/privacy.html`.
- [ ] Subir o arquivo `.aab` gerado no artifact do GitHub Actions para a faixa de **Teste Interno / Fechado** antes da produção.
