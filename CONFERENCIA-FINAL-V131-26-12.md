# NutriTrack Pro — Conferência final da v131 (26/12/2026)

Conferência independente, somente leitura na pasta `DIETA`, com código, testes, binários e guia de compliance copiados para a VM e analisados nas cópias. Nada foi alterado no PC. Gabarito: `BRIEFING-V131-PARA-SEXTA-FEIRA.md` e `REAUDITORIA-V130-26-12.md` (v130 aprovada, notas 9 / 8,5 / 8,5). Relato da Sexta-feira tratado como afirmação a verificar.

## 1) Veredito curto

**Os cinco itens da v131 foram implementados e provados, os binários estão consistentes — mas a beta fechada ainda não está liberada.** A conferência encontrou um achado alto que o relatório não menciona: o botão **"Reiniciar tudo" com a conta logada sobrescreve a nuvem com estado em branco** (provado por sonda executada) e mantém o token de sessão do Supabase no aparelho. O confirm promete apagar "neste navegador", não na nuvem. É uma correção curta (v132, só isso + ajustes de texto do guia de compliance), mas sem ela um usuário beta pode apagar o próprio histórico na nuvem com um toque que parecia local.

O **teste físico no S24 Ultra pode começar já** com o APK v131 — inclusive ele deve incluir o cenário do reset logado com conta de teste descartável. O **upload da beta fechada** espera a v132, o roteiro físico sem falha bloqueante, o backup externo da keystore confirmado e as declarações preenchidas.

### Notas (comparadas à v130)

- **Implementação: 8,5/10** (era 9). Os cinco itens estão corretos na causa e provados; o desconto é o achado alto do reset logado, que a rodada agravou ao limpar também os satélites antes do push em branco.
- **Precisão do relatório: 8/10** (era 8,5). Tamanhos, contagens, permissões e `allowBackup` conferem exatamente; o "100% dos satélites" vale para o inventário, não para o aparelho (sessão e caches legados sobrevivem), e o reset logado não é mencionado.
- **Prontidão para beta fechada: 8/10** (era 8,5). Binários e compliance avançaram, mas o portão agora é a v132 + roteiro físico + papelada, nesta ordem.

## 2) Estado real da pasta — verificado

Os relatos conflitantes sobre a compilação se resolveram na listagem: **APK e AAB v131 existem** (10.946.710 e 10.681.786 bytes, 26/12 23:12 UTC), assim como `RELATORIO-FECHAMENTO-V131.md` (14.291 bytes) e `PLAY-CONSOLE-COMPLIANCE-V131.md` (12.583 bytes). Versão consistente em todos os carimbos: `package.json` 1.0.131, badge e 20 assets `?v=131`, `CACHE_NAME` v131, ícones do manifest, `privacy.html` v131; `version:check` verde reexecutado. `www/` regenerada depois do último fonte, 19/19 arquivos byte-idênticos à raiz.

## 3) Os cinco itens — item a item

### Item 1 — Allowlist Strava por origem exata: **corrigido e provado**
`strava-core.mjs:10-42` parseia a URL e compara protocolo+host exatos, porta e caminho. Sonda de 35 casos executada: rejeita `localhost.evil.com`, `nutritrack-dieta.evil`, subdomínios, userinfo com host falso, porta estranha em produção, caminhos fora da lista; aceita os legítimos. Resíduo baixo: userinfo com host legítimo é aceito mantendo o userinfo (destino continua o host oficial; ideal rejeitar/limpar).

### Item 2 — Reset em branco limpa satélites: **corrigido no inventário, com achado alto ao redor**
`resetAllToFreshStart` (`data.js:4131-4150`) passa pela limpeza completa antes de recriar o estado, preservando só o tema (decisão declarada em código, UI e README). As 17 chaves do inventário são todas removidas; nenhuma chave usada no código fica fora. **Porém, fora do inventário sobrevivem:** o token de sessão do Supabase (o reset não faz signOut — "aparelho limpo" continua logado) e caches legados `off_cache_*`/`usda_cache_*`.
**[Alto] Reset logado apaga a nuvem:** sonda em VM com `data.js`+`cloud.js` reais — após o reset com usuário logado, o `save()` do estado novo agenda push e, ~600 ms depois, sobe um upsert com refeições vazias e onboarding incompleto, incluindo snapshots vazios de calistenia/GPS. Correção: signOut antes do reset (ou suprimir o push e avisar que os dados voltam da nuvem), limpar token de sessão e caches legados, e teste de reset logado. Se a intenção for apagar também a nuvem, o confirm precisa dizer isso explicitamente — hoje diz "neste navegador".

### Item 3 — Cancelamento de alarmes aguardável: **corrigido**
Promise real com `allSettled`, timeout padrão de 2,5 s e log de falha; aguardado em exclusão, troca de conta, logout (com e sem limpeza) e reset. Sondas: plugin que nunca resolve não trava (timeout com aviso); plugin que rejeita registra o erro. Ressalvas baixas: flags de sucesso otimistas e `signOut` antes do await dos alarmes — matar o app nessa janela ainda pode deixar alarme; prova final é o aparelho.

### Item 4 — Logout protege não sincronizado: **corrigido**
`hasUnsyncedLocalChanges` trata pendência desconhecida após reload como não sincronizada; tenta sincronizar, bloqueia com erro específico antes de apagar e a UI pede confirmação explícita de descarte. Sondas confirmam os três caminhos. Edge baixo: alteração só de satélite sem `save()` principal (preferência de GPS) pode sair sem aviso específico — preferência local, não histórico.

### Item 5 — Manifesto `allowBackup=false` + remoção ativa: **corrigido e provado no binário**
Patch remove ativamente as duas permissões proibidas e impõe `allowBackup="false"` (sonda sobre manifestos legados, idempotente). Nos binários: `allowBackup=false` no APK e no AAB, 13 permissões `android.*` idênticas nos dois (mais a customizada do AndroidX), sem `ACCESS_BACKGROUND_LOCATION` nem `USE_EXACT_ALARM`, sem deep link, serviço de GPS não exportado. Edge teórico: atributos com aspas simples escapam da regex do patch (build falharia alto, não silencioso).

## 4) Testes — reexecutados

**36/36 passando** nas cópias, sintaxe OK. Os novos são majoritariamente comportamentais (allowlist importando o módulo real, reset afirmando cada satélite, logout nos três caminhos, patch sobre manifesto sujo). Lacunas: teste do Item 3 não executa a troca de conta que o título promete; **nenhum teste de reset logado** — foi por aí que o push em branco passou; sem cobertura de token de sessão, timeout do plugin e userinfo.

## 5) Binários — inspecionados

APK/AAB `com.nutritrack.pro`, versionCode 131, minSdk 23, target/compile 35, sem `debuggable`. **Mesmo certificado da v130** (fingerprint confere início/fim, válido até 10/05/2054) nos dois pacotes — instalação por cima preservada. **19/19 arquivos web internos byte-idênticos à fonte** nos dois, vídeo-guia presente (6.979.104 bytes), nenhum arquivo estranho. Método: parsers próprios de AXML (APK) e protobuf (AAB), OpenSSL nos blocos de assinatura — sem aapt2/bundletool na VM, declarado.

## 6) Guia de compliance × código — coerente, com correções antes de preencher

Sustentado: permissões sensíveis e justificativas, `allowBackup=false`, Strava sem token persistido, sem anúncios/analytics, HTTPS no cliente, categorias de saúde reais, exclusão de conta no app com confirmação digitada, social fechado por padrão com bloquear usuário.
Corrigir antes do preenchimento na Play Console:
1. **[Médio] Microfone/áudio:** ditado é Web Speech API — o áudio pode ir para o provedor de reconhecimento do navegador, terceiro não nomeado no guia/privacidade; e não há código nativo pedindo `RECORD_AUDIO` — no APK a função pode nem funcionar. Provar no aparelho ou rever a declaração/permissão.
2. **[Médio] "Localização compartilhada = Não":** rota sincroniza ao Supabase e coordenadas vão a Nominatim/Open-Meteo/tiles — declarados na privacidade, omitidos na linha do guia. Revisão consciente da marcação.
3. **[Médio] Avatar em URL pública:** bucket com `getPublicUrl`; quem tem a URL acessa, independente das chaves de privacidade. Bucket privado/assinado ou texto honesto.
4. **[Médio] Exclusão "imediata e total":** o que a Edge Function apaga no servidor não foi verificado daqui; URL de exclusão é página de instruções e o canal assistido é GitHub Issues público. Não apresentar como resolvido o que depende de aceitação da Console e prova do servidor.
5. **[Baixo]** Texto da notificação do FGS no roteiro do vídeo difere do app ("Corrida em andamento"); isenção de bateria é pedida automaticamente a cada início de GPS, não só sob demanda; "100% offline sem conta" é otimista com bibliotecas de CDN; matriz do Data Safety sem linhas para Assistente IA/Gemini, dados sociais, academia e exportações do usuário; público-alvo ambíguo no guia; tabela de processadores da privacidade incompleta (TACO via GitHub Pages, imagens via jsDelivr).

## 7) Níveis de prova

**Verificado:** versão e `www/`, cinco itens no código com sondas executadas (allowlist 35 casos, reset logado com push em branco, logout, patch), suíte 36/36, manifesto/permissões/`allowBackup`/assinatura/conteúdo interno de APK e AAB, guia × código/manifesto.
**Relatado e coerente:** commit/CI/Release, Edge Function do Strava v9 ativa, backup da keystore fora do Git.
**Não verificável daqui:** Supabase ao vivo (RLS, functions, bucket de avatars), configuração do app Strava, site publicado, comportamento no S24 Ultra.

## 8) Liberação e próximos passos

- **Teste físico no S24 Ultra: liberado já** com o APK v131, incluindo reset logado com conta descartável, exclusão + reboot sem notificação residual, troca de conta, Strava no APK/Web, GPS bloqueado, microfone no APK, modo avião e instalação por cima.
- **Upload da beta fechada: ainda não.** Ordem: (1) **v132 curta** — reset logado sem apagar a nuvem (ou confirm honesto), limpar sessão/caches legados, teste novo, regenerar `www/`/APK/AAB; ajustes de texto do guia (itens 1–5 da seção 6) podem ir junto; (2) roteiro físico sem falha bloqueante sobre a versão que vai à beta; (3) **depende do Felipy:** backup externo criptografado da keystore confirmado, conta de teste do revisor, vídeo do FGS, preenchimento de Data Safety/Health/FGS/IARC/público-alvo e URL de privacidade publicada.
- Fase 1 (merge multi-dispositivo, App Link do Strava) continua declarada e fora desta rodada.

Briefing da correção ao lado: `BRIEFING-V132-PARA-SEXTA-FEIRA.md`.
