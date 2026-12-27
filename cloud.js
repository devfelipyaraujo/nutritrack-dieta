/**
 * NutriTrack Pro — Autenticação (E-mail/Senha, Google/Gmail OAuth PKCE e OTP) e Sincronização em Nuvem
 * Backend: Supabase (Postgres + Auth + RLS estrita por auth.uid())
 *
 * Recursos:
 *  - Login com Google (Gmail) na Web/PWA e no Android via Chrome Custom Tabs + deep link com.nutritrack.pro://auth-callback.
 *  - Login por e-mail/senha ou sem senha por código enviado ao e-mail (OTP) / link mágico.
 *  - Migração automática de dados locais já existentes no 1º login (zero perda de dados).
 *  - Sincronização automática (debounced) a cada alteração + re-sincronização ao voltar online/foco.
 *  - Totalmente tolerante a modo offline: continua salvando no localStorage e envia quando voltar a conexão.
 */
(function (global) {
  'use strict';

  const SUPABASE_URL = 'https://rugsekojmcmqcfxborlh.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_R3tq-YMGNdqBwmMQr5MDrg_KXpp6CTM';

  const Cloud = {
    client: null,
    user: null,
    authReady: false,
    status: 'disconnected', // disconnected | syncing | synced | offline | error
    lastSyncedAt: null,
    lastError: null,
    pendingPush: false,
    _pushTimer: null,
    _isApplyingRemote: false,
    _isSyncing: false,
    _lastKnownRemoteTs: 0,
    _handledOAuthUrls: new Set(),
    _listeners: new Set(),

    isConfigured() {
      return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && global.supabase && typeof global.supabase.createClient === 'function');
    },

    hasCachedAuthSession() {
      try {
        const storage = global.localStorage;
        if (!storage) return null;
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (!key || !/^sb-.*-auth-token$/.test(key)) continue;
          const raw = storage.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          const candidate = parsed?.user || parsed?.currentSession?.user || null;
          if (candidate && candidate.id && candidate.email) {
            return candidate;
          }
        }
      } catch { /* ignore */ }
      return null;
    },

    subscribe(fn) {
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    },

    _emit(eventType = 'status') {
      const snapshot = {
        eventType,
        user: this.user,
        status: this.status,
        lastSyncedAt: this.lastSyncedAt,
        lastError: this.lastError
      };
      this._listeners.forEach((fn) => {
        try { fn(snapshot); } catch (e) { console.error('Cloud listener error:', e); }
      });
    },

    setStatus(status, errMsg = null) {
      this.status = status;
      this.lastError = errMsg;
      this._emit('status');
    },

    async init(store) {
      this._store = store;
      this.authReady = false;
      if (!this.isConfigured()) {
        const cachedUser = this.hasCachedAuthSession();
        if (cachedUser) {
          this.user = cachedUser;
          this.setStatus('offline');
        } else {
          this.user = null;
          this.setStatus(navigator.onLine ? 'disconnected' : 'offline');
        }
        this.authReady = true;
        this._emit('auth_ready');
        return;
      }

      this.client = global.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          flowType: 'pkce'
        }
      });

      // Recebe retorno de deep link OAuth no APK Android (com.nutritrack.pro://auth-callback)
      const processNativeOAuthUrl = (callbackUrl) => {
        if (!callbackUrl) return Promise.resolve();
        return this.handleNativeOAuthCallback(callbackUrl).catch((err) => {
          console.warn('Falha ao concluir login Google nativo:', err);
          this.lastError = err?.message || 'Não foi possível concluir o login com Google.';
          this.authReady = true;
          this._emit('auth_url_error');
        });
      };

      global.addEventListener('nutri-oauth-callback', (ev) => {
        const callbackUrl = ev?.detail?.url || '';
        if (callbackUrl) {
          if (global.__nutriPendingOAuthCallbackUrl === callbackUrl) {
            global.__nutriPendingOAuthCallbackUrl = null;
          }
          processNativeOAuthUrl(callbackUrl);
        }
      });

      // Escuta alterações locais do Store para disparar sincronização automática (debounced)
      store.subscribe(() => {
        if (this._isApplyingRemote) return;
        if (!this.user) return;
        this.schedulePush();
      });

      // Re-sincroniza ao recuperar internet ou voltar para a aba do app
      global.addEventListener('online', () => {
        if (this.user) {
          if (this.pendingPush) this.pushToCloud();
          else this.syncWithCloud();
        } else {
          this.setStatus('disconnected');
        }
      });

      global.addEventListener('offline', () => {
        if (this.user) this.setStatus('offline');
      });

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden' && this.user && navigator.onLine && this.pendingPush) {
          if (this._pushTimer) {
            clearTimeout(this._pushTimer);
            this._pushTimer = null;
          }
          this.pushToCloud();
        } else if (document.visibilityState === 'visible' && this.user && navigator.onLine) {
          if (this.pendingPush) this.pushToCloud();
          else this.syncWithCloud({ silent: true });
        }
      });

      global.addEventListener('pagehide', () => {
        if (this.user && navigator.onLine && this.pendingPush) {
          if (this._pushTimer) {
            clearTimeout(this._pushTimer);
            this._pushTimer = null;
          }
          this.pushToCloud();
        }
      });

      // Verifica se o link de retorno trouxe erro na URL (ex.: link expirado ou OAuth cancelado)
      const urlSearch = global.location && typeof global.location.search === 'string' ? global.location.search : '';
      const urlHash = global.location && typeof global.location.hash === 'string' ? global.location.hash : '';
      const rawErrSource = urlHash.includes('error_description=')
        ? urlHash.replace(/^#/, '')
        : (urlSearch.includes('error_description=') ? urlSearch.replace(/^\?/, '') : '');
      if (rawErrSource) {
        const errParams = new URLSearchParams(rawErrSource);
        const errDesc = errParams.get('error_description') || 'Link de acesso inválido ou expirado.';
        try {
          global.history.replaceState(null, '', `${global.location.pathname}`);
        } catch (e) {}
        this.lastError = /expired|invalid/i.test(errDesc)
          ? 'Este link de acesso expirou ou já foi usado. Tente novamente.'
          : errDesc;
        this._emit('auth_url_error');
      }

      // Escuta mudanças de sessão (inclui retorno automático de OAuth Google, Link Mágico e OTP)
      this.client.auth.onAuthStateChange((event, session) => {
        const nextUser = session?.user || null;
        const prevUid = this.user?.id || null;
        const nextUid = nextUser?.id || null;
        this.user = nextUser;

        if (nextUser && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || prevUid !== nextUid)) {
          // Limpa tokens ou código PKCE da barra de endereço após retorno OAuth / Link Mágico
          const hasHashTokens = Boolean(global.location && global.location.hash && /access_token=|refresh_token=/.test(global.location.hash));
          const hasQueryCode = Boolean(global.location && global.location.search && /[?&]code=/.test(global.location.search));
          if (hasHashTokens || hasQueryCode) {
            try {
              global.history.replaceState(null, '', `${global.location.pathname}`);
            } catch (e) {}
          }
          // Defer async DB calls outside onAuthStateChange callback (boa prática Supabase)
          setTimeout(async () => {
            const syncRes = await this.syncWithCloud({ silent: event === 'INITIAL_SESSION' });
            if (event === 'SIGNED_IN' && this.user && (syncRes?.action === 'up_to_date' || syncRes?.action === 'pushed_newer' || syncRes?.action === 'offline')) {
              this.authReady = true;
              this._emit('oauth_signed_in');
            }
          }, 0);
        } else if (!nextUser && event === 'SIGNED_OUT') {
          this.lastSyncedAt = null;
          this.pendingPush = false;
          this.authReady = true;
          this.setStatus('disconnected');
          this._emit('signed_out');
        }
      });

      // Consome callback OAuth nativo que tenha chegado durante cold-start antes de checar a sessão
      let pendingNativeUrl = '';
      if (global.__nutriPendingOAuthCallbackUrl) {
        pendingNativeUrl = global.__nutriPendingOAuthCallbackUrl;
        global.__nutriPendingOAuthCallbackUrl = null;
      } else if (this.isNativeCapacitor() && typeof global.Capacitor?.Plugins?.NutriAuthBrowser?.consumePendingCallback === 'function') {
        try {
          const pendingRes = await global.Capacitor.Plugins.NutriAuthBrowser.consumePendingCallback();
          if (pendingRes?.url) pendingNativeUrl = pendingRes.url;
        } catch { /* ignore */ }
      }
      if (pendingNativeUrl) {
        await processNativeOAuthUrl(pendingNativeUrl);
      }

      // Verifica sessão existente na inicialização antes de liberar ou travar o app na tela de login obrigatória
      try {
        const { data } = await this.client.auth.getSession();
        if (data?.session?.user) {
          this.user = data.session.user;
          const localEmail = String(this._store?.state?.profile?.email || '').trim().toLowerCase();
          const userEmail = String(this.user?.email || '').trim().toLowerCase();
          const localAlreadyReady = Boolean(this._store?.state?.onboardingCompleted && localEmail && userEmail && localEmail === userEmail);

          if (localAlreadyReady) {
            // Usuário recorrente já logado neste aparelho: libera instantaneamente (inclusive offline) e sincroniza em segundo plano
            this.authReady = true;
            this._emit('auth_ready');
            this.syncWithCloud({ silent: true }).catch(() => {});
          } else {
            // Primeiro login neste aparelho ou anamnese pendente: busca estado da nuvem antes de decidir Dashboard vs Anamnese
            await this.syncWithCloud({ silent: true });
            this.authReady = true;
            this._emit('auth_ready');
          }
        } else {
          this.user = null;
          this.setStatus(navigator.onLine ? 'disconnected' : 'offline');
          this.authReady = true;
          this._emit('auth_ready');
        }
      } catch (err) {
        console.warn('Falha ao checar sessão Supabase:', err);
        const cachedUser = this.hasCachedAuthSession();
        if (cachedUser) {
          this.user = cachedUser;
          this.setStatus('offline');
        } else {
          this.user = null;
          this.setStatus(navigator.onLine ? 'disconnected' : 'offline');
        }
        this.authReady = true;
        this._emit('auth_ready');
      }
    },

    // =========================================================================
    // AUTENTICAÇÃO POR E-MAIL E SENHA (INSTANTÂNEA, SEM LIMITE DE E-MAILS)
    // =========================================================================

    async signUpWithPassword(rawEmail, password) {
      if (!this.client) throw new Error('Conexão com a nuvem indisponível no momento (verifique sua internet).');
      const email = String(rawEmail || '').trim().toLowerCase();
      const pwd = String(password || '');
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('Informe um endereço de e-mail válido.');
      }
      if (pwd.length < 6) {
        throw new Error('A senha deve ter pelo menos 6 caracteres.');
      }

      const { data, error } = await this.client.auth.signUp({
        email,
        password: pwd
      });

      if (error) {
        if (/already registered|already exists/i.test(error.message)) {
          throw new Error('Este e-mail já está cadastrado. Use a aba "Entrar" para acessar com sua senha.');
        }
        if (/rate limit/i.test(error.message)) {
          throw new Error('Muitas tentativas em seguida. Aguarde um instante e tente novamente.');
        }
        if (/password/i.test(error.message)) {
          throw new Error('A senha precisa ter pelo menos 6 caracteres.');
        }
        throw new Error(error.message || 'Não foi possível criar sua conta agora.');
      }

      const signedUser = data?.session?.user || null;
      if (signedUser) {
        this.user = signedUser;
        await this.syncWithCloud({ silent: false });
        return { user: this.user, needsConfirmation: false };
      }

      return { user: data?.user || null, needsConfirmation: true };
    },

    async signInWithPassword(rawEmail, password) {
      if (!this.client) throw new Error('Conexão com a nuvem indisponível no momento (verifique sua internet).');
      const email = String(rawEmail || '').trim().toLowerCase();
      const pwd = String(password || '');
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('Informe um endereço de e-mail válido.');
      }
      if (!pwd) {
        throw new Error('Digite sua senha.');
      }

      const { data, error } = await this.client.auth.signInWithPassword({
        email,
        password: pwd
      });

      if (error) {
        if (/invalid login credentials/i.test(error.message)) {
          throw new Error('E-mail ou senha incorretos. Confira seus dados ou clique em "Criar conta".');
        }
        if (/email not confirmed/i.test(error.message)) {
          throw new Error('Este e-mail ainda aguarda confirmação na caixa de entrada.');
        }
        throw new Error(error.message || 'Não foi possível entrar agora.');
      }

      this.user = data?.user || data?.session?.user || null;
      if (this.user) {
        await this.syncWithCloud({ silent: false });
      }
      return { user: this.user };
    },

    // =========================================================================
    // AUTENTICAÇÃO COM GOOGLE (GMAIL) — WEB/PWA & ANDROID (CUSTOM TABS + PKCE)
    // =========================================================================

    isNativeCapacitor() {
      return Boolean(global.Capacitor && typeof global.Capacitor.isNativePlatform === 'function' && global.Capacitor.isNativePlatform());
    },

    async signInWithGoogle() {
      if (!this.client) {
        throw new Error('Conexão com a nuvem indisponível no momento (verifique sua internet).');
      }
      const isNative = this.isNativeCapacitor();
      const redirectTo = isNative
        ? 'com.nutritrack.pro://auth-callback'
        : `${global.location.origin}${global.location.pathname}`;

      const { data, error } = await this.client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          skipBrowserRedirect: isNative,
          queryParams: {
            prompt: 'select_account'
          }
        }
      });

      if (error) {
        if (/provider is not enabled|unsupported provider/i.test(error.message || '')) {
          throw new Error('Login com Google ainda não está ativado no painel do Supabase. Ative em Authentication → Providers → Google.');
        }
        throw new Error(error.message || 'Não foi possível iniciar o login com Google.');
      }

      if (isNative) {
        if (!data?.url) {
          throw new Error('URL de autenticação Google não retornada pelo servidor.');
        }
        const browserPlugin = global.Capacitor?.Plugins?.NutriAuthBrowser;
        if (browserPlugin && typeof browserPlugin.open === 'function') {
          await browserPlugin.open({ url: data.url });
        } else {
          global.location.href = data.url;
        }
      }
      return { started: true, isNative };
    },

    async handleNativeOAuthCallback(callbackUrl) {
      if (!this.client || !callbackUrl) return { ok: false };
      const normalizedUrl = String(callbackUrl).trim();
      if (!normalizedUrl) return { ok: false };
      if (this._handledOAuthUrls && this._handledOAuthUrls.has(normalizedUrl)) {
        return { ok: true, duplicate: true, user: this.user };
      }

      let parsed;
      try {
        parsed = new URL(normalizedUrl);
      } catch {
        throw new Error('URL de retorno de autenticação inválida.');
      }

      const queryParams = parsed.searchParams;
      const hashParams = new URLSearchParams((parsed.hash || '').replace(/^#/, ''));
      const errDesc = queryParams.get('error_description') || hashParams.get('error_description') || queryParams.get('error') || hashParams.get('error');
      if (errDesc) {
        throw new Error(`Login com Google não concluído: ${errDesc}`);
      }

      const code = queryParams.get('code');
      if (code && typeof this.client.auth.exchangeCodeForSession === 'function') {
        if (this._handledOAuthUrls) this._handledOAuthUrls.add(normalizedUrl);
        this._emit('oauth_processing');
        const { data, error } = await this.client.auth.exchangeCodeForSession(code);
        if (error) {
          if (this._handledOAuthUrls) this._handledOAuthUrls.delete(normalizedUrl);
          throw new Error(error.message || 'Falha ao validar código do Google.');
        }
        this.user = data?.session?.user || data?.user || null;
        this.authReady = true;
        if (this.user) {
          const syncRes = await this.syncWithCloud({ silent: false });
          if (syncRes?.action === 'up_to_date' || syncRes?.action === 'pushed_newer' || syncRes?.action === 'offline') {
            this._emit('oauth_signed_in');
          }
        }
        return { ok: true, user: this.user };
      }

      const accessToken = hashParams.get('access_token');
      const refreshToken = hashParams.get('refresh_token');
      if (accessToken && refreshToken && typeof this.client.auth.setSession === 'function') {
        if (this._handledOAuthUrls) this._handledOAuthUrls.add(normalizedUrl);
        this._emit('oauth_processing');
        const { data, error } = await this.client.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken
        });
        if (error) {
          if (this._handledOAuthUrls) this._handledOAuthUrls.delete(normalizedUrl);
          throw new Error(error.message || 'Falha ao iniciar sessão com Google.');
        }
        this.user = data?.session?.user || data?.user || null;
        this.authReady = true;
        if (this.user) {
          const syncRes = await this.syncWithCloud({ silent: false });
          if (syncRes?.action === 'up_to_date' || syncRes?.action === 'pushed_newer' || syncRes?.action === 'offline') {
            this._emit('oauth_signed_in');
          }
        }
        return { ok: true, user: this.user };
      }

      throw new Error('Retorno de autenticação Google sem código ou token válido.');
    },

    // =========================================================================
    // AUTENTICAÇÃO POR LINK / CÓDIGO NO E-MAIL (OPCIONAL)
    // =========================================================================

    async sendEmailOtp(rawEmail) {
      if (!this.client) throw new Error('Conexão com a nuvem indisponível no momento (verifique sua internet).');
      const email = String(rawEmail || '').trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('Informe um endereço de e-mail válido.');
      }

      const redirectUrl = (global.location.protocol === 'https:' || global.location.protocol === 'http:')
        ? `${global.location.origin}${global.location.pathname}`
        : undefined;

      const { error } = await this.client.auth.signInWithOtp({
        email,
        options: {
          shouldCreateUser: true,
          ...(redirectUrl ? { emailRedirectTo: redirectUrl } : {})
        }
      });

      if (error) {
        if (/rate limit/i.test(error.message)) {
          throw new Error('Limite temporário de envio de e-mails atingido. Aguarde alguns minutos e tente novamente.');
        }
        throw new Error(error.message || 'Não foi possível enviar o código para este e-mail.');
      }
      return { email };
    },

    async verifyEmailOtp(rawEmail, rawToken) {
      if (!this.client) throw new Error('Conexão com a nuvem indisponível no momento.');
      const email = String(rawEmail || '').trim().toLowerCase();
      const token = String(rawToken || '').replace(/\s+/g, '').trim();
      if (!email) throw new Error('Informe seu e-mail.');
      if (!token || token.length < 6) throw new Error('Digite o código completo recebido no seu e-mail.');

      let { data, error } = await this.client.auth.verifyOtp({
        email,
        token,
        type: 'email'
      });

      // Fallback caso o token seja de primeira confirmação de cadastro ou magiclink
      if (error) {
        for (const fallbackType of ['signup', 'magiclink']) {
          const retry = await this.client.auth.verifyOtp({
            email,
            token,
            type: fallbackType
          });
          if (!retry.error) {
            data = retry.data;
            error = null;
            break;
          }
        }
      }

      if (error) {
        throw new Error('Código inválido ou expirado. Confira o código no e-mail ou solicite um novo.');
      }

      this.user = data?.user || data?.session?.user || null;
      if (this.user) {
        await this.syncWithCloud({ silent: false });
      }
      return { user: this.user };
    },

    async getAccessToken() {
      if (!this.client) return null;
      try {
        const { data } = await this.client.auth.getSession();
        return data?.session?.access_token || null;
      } catch {
        return null;
      }
    },

    async deleteAccountAndData() {
      if (!this.client || !this.user) {
        throw new Error('Nenhuma conta conectada para excluir na nuvem.');
      }
      const token = await this.getAccessToken();
      if (!token) {
        throw new Error('Sessão expirada. Entre novamente antes de excluir sua conta.');
      }
      const resp = await fetch(`${SUPABASE_URL}/functions/v1/delete-account`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_PUBLISHABLE_KEY,
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ confirm: 'EXCLUIR' })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.deleted) {
        throw new Error(data.error || `Falha ao excluir conta (HTTP ${resp.status}).`);
      }
      try {
        await this.client.auth.signOut();
      } catch { /* ignore */ }
      this.user = null;
      this.lastSyncedAt = null;
      this.pendingPush = false;
      this.setStatus('disconnected');
      if (this._store && typeof this._store.clearAllUserLocalData === 'function') {
        await this._store.clearAllUserLocalData({ includeQuarantines: true });
      } else {
        try {
          ['nutritrack_pro_db_v2', 'nutritrack_calisthenics_v1', 'nutritrack_gps_settings_v1',
            'nutritrack_taco_override_v1', 'nutritrack_local_secrets_v1', 'nutritrack_pre_import_backup_v1',
            'nutritrack_active_workout_v1', 'nutritrack_active_gps_run_v1', 'nutritrack_med_alert_state_v1',
            'nutritrack_water_rem_last_ms_v1', 'nutritrack_dismissed_dash_alerts_v1', 'nutritrack_api_cache_v1']
            .forEach((k) => global.localStorage.removeItem(k));
          if (global.sessionStorage) global.sessionStorage.removeItem('nutritrack_ai_chat_v1');
        } catch { /* ignore */ }
      }
      this._emit('signed_out');
      return data;
    },

    hasUnsyncedLocalChanges() {
      if (!this.user || !this._store?.state) return false;
      if (this.pendingPush || this._pushTimer) return true;
      const localHasData = this._hasMeaningfulLocalData(this._store.state);
      if (!localHasData) return false;
      if (!this.lastSyncedAt) return true;
      const localTs = Date.parse(this._store.state.updatedAt || 0) || 0;
      const syncedTs = Date.parse(this.lastSyncedAt || 0) || 0;
      return localTs > syncedTs + 500;
    },

    async signOut(clearLocalForNextUser = false, options = {}) {
      if (clearLocalForNextUser && this.user && this.hasUnsyncedLocalChanges()) {
        // Tenta sincronizar automaticamente antes de apagar dados locais caso haja conexão
        if (global.navigator?.onLine !== false && this.client) {
          try {
            if (this._pushTimer) {
              clearTimeout(this._pushTimer);
              this._pushTimer = null;
            }
            const pushed = await this.pushToCloud({ silent: true });
            if (pushed) {
              this.pendingPush = false;
            }
          } catch { /* avalia novamente abaixo */ }
        }
        if (this.hasUnsyncedLocalChanges() && !options.forceDiscardUnsynced) {
          const err = new Error('Existem alterações locais ainda não sincronizadas com a nuvem.');
          err.code = 'UNSYNCED_LOCAL_CHANGES';
          throw err;
        }
      }

      if (this._pushTimer) {
        clearTimeout(this._pushTimer);
        this._pushTimer = null;
      }
      if (this.client) {
        await this.client.auth.signOut();
      }
      this.user = null;
      this.lastSyncedAt = null;
      this.pendingPush = false;
      if (clearLocalForNextUser && this._store) {
        if (typeof this._store.clearAllUserLocalData === 'function') {
          await this._store.clearAllUserLocalData({ includeQuarantines: true });
        }
        await this._store.resetAllToFreshStart({ skipAlarmCancel: true, skipStorageClear: true });
      } else if (this._store && typeof this._store.cancelAllNativeAlarms === 'function') {
        await this._store.cancelAllNativeAlarms();
      }
      this.setStatus('disconnected');
      this._emit('signed_out');
    },

    // =========================================================================
    // SINCRONIZAÇÃO BIDIRECIONAL SEGURA (SEM PERDA DE DADOS)
    // =========================================================================

    _hasMeaningfulLocalData(state) {
      if (!state) return false;
      return Boolean(
        state.onboardingCompleted ||
        (state.meals && state.meals.length > 0) ||
        (state.weights && state.weights.length > 0) ||
        (state.assessments && state.assessments.length > 0) ||
        (state.applications && state.applications.length > 0) ||
        (state.medications && state.medications.length > 0) ||
        (state.cardioSessions && state.cardioSessions.length > 0) ||
        (state.workoutTemplates && state.workoutTemplates.length > 0) ||
        (state.strengthSessions && state.strengthSessions.length > 0) ||
        (state.dailyWeights && Object.keys(state.dailyWeights).length > 0) ||
        (state.workouts && Object.keys(state.workouts).length > 0) ||
        (state.hydration && Object.keys(state.hydration).length > 0)
      );
    },

    _buildCloudRowFromState(state) {
      const cleanSettings = state.settings && typeof state.settings === 'object' ? { ...state.settings } : {};
      // Segredos pessoais nunca sobem para a nuvem
      delete cleanSettings.usdaApiKey;
      // Inclui snapshots de Calistenia e configurações GPS na sincronização em nuvem
      try {
        const calRaw = global.localStorage.getItem('nutritrack_calisthenics_v1');
        if (calRaw) {
          const calParsed = JSON.parse(calRaw);
          if (calParsed && typeof calParsed === 'object' && !Array.isArray(calParsed)) {
            cleanSettings._calisthenicsSnapshot = calParsed;
          }
        }
      } catch { /* ignore */ }
      try {
        const gpsRaw = global.localStorage.getItem('nutritrack_gps_settings_v1');
        if (gpsRaw) {
          const gpsParsed = JSON.parse(gpsRaw);
          if (gpsParsed && typeof gpsParsed === 'object' && !Array.isArray(gpsParsed)) {
            cleanSettings._gpsSettingsSnapshot = gpsParsed;
          }
        }
      } catch { /* ignore */ }

      return {
        user_id: this.user.id,
        email: this.user.email || state.profile?.email || null,
        schema_version: state.schemaVersion || 2,
        onboarding_completed: Boolean(state.onboardingCompleted),
        profile: { ...(state.profile || {}), email: this.user.email || state.profile?.email || '' },
        foods: Array.isArray(state.foods) ? state.foods : [],
        meals: Array.isArray(state.meals) ? state.meals : [],
        hydration: state.hydration && typeof state.hydration === 'object' ? state.hydration : {},
        weights: Array.isArray(state.weights) ? state.weights : [],
        assessments: Array.isArray(state.assessments) ? state.assessments : [],
        applications: Array.isArray(state.applications) ? state.applications : [],
        workouts: state.workouts && typeof state.workouts === 'object' ? state.workouts : {},
        medications: Array.isArray(state.medications) ? state.medications : [],
        medication_logs: state.medicationLogs && typeof state.medicationLogs === 'object' ? state.medicationLogs : {},
        cardio_sessions: Array.isArray(state.cardioSessions) ? state.cardioSessions : [],
        workout_templates: Array.isArray(state.workoutTemplates) ? state.workoutTemplates : [],
        strength_sessions: Array.isArray(state.strengthSessions) ? state.strengthSessions : [],
        daily_weights: state.dailyWeights && typeof state.dailyWeights === 'object' ? state.dailyWeights : {},
        settings: cleanSettings,
        client_updated_at: state.updatedAt || new Date().toISOString()
      };
    },

    _mergeArraysById(localArr, remoteArr, deletedSet, localIsNewer) {
      const map = new Map();
      const primary = localIsNewer ? (Array.isArray(localArr) ? localArr : []) : (Array.isArray(remoteArr) ? remoteArr : []);
      const secondary = localIsNewer ? (Array.isArray(remoteArr) ? remoteArr : []) : (Array.isArray(localArr) ? localArr : []);

      for (const item of secondary) {
        if (!item || !item.id || deletedSet.has(item.id)) continue;
        map.set(item.id, item);
      }
      for (const item of primary) {
        if (!item || !item.id || deletedSet.has(item.id)) continue;
        const prev = map.get(item.id);
        if (!prev) {
          map.set(item.id, item);
        } else {
          const prevTs = Date.parse(prev.updatedAt || prev.createdAt || 0) || 0;
          const curTs = Date.parse(item.updatedAt || item.createdAt || 0) || 0;
          map.set(item.id, curTs >= prevTs ? item : prev);
        }
      }
      return Array.from(map.values());
    },

    _mergeHydration(localMap, remoteMap, deletedSet) {
      const merged = {};
      const dates = new Set([
        ...Object.keys(localMap && typeof localMap === 'object' ? localMap : {}),
        ...Object.keys(remoteMap && typeof remoteMap === 'object' ? remoteMap : {})
      ]);
      for (const d of dates) {
        const list = this._mergeArraysById(
          Array.isArray(localMap?.[d]) ? localMap[d] : [],
          Array.isArray(remoteMap?.[d]) ? remoteMap[d] : [],
          deletedSet,
          true
        );
        if (list.length > 0) merged[d] = list;
      }
      return merged;
    },

    _mergeDateMaps(localMap, remoteMap, localIsNewer) {
      const base = localIsNewer ? (remoteMap || {}) : (localMap || {});
      const top = localIsNewer ? (localMap || {}) : (remoteMap || {});
      return { ...base, ...top };
    },

    _mergeLocalAndRemote(localState, remoteRow) {
      const localTs = Date.parse(localState?.updatedAt || 0) || 0;
      const remoteTs = Date.parse(remoteRow?.client_updated_at || remoteRow?.updated_at || 0) || 0;
      const localIsNewer = localTs >= remoteTs;

      const localDel = Array.isArray(localState?.settings?._deletedIds) ? localState.settings._deletedIds : [];
      const remoteDel = Array.isArray(remoteRow?.settings?._deletedIds) ? remoteRow.settings._deletedIds : [];
      const deletedList = Array.from(new Set([...remoteDel, ...localDel])).slice(-500);
      const deletedSet = new Set(deletedList);

      const mergedSettings = {
        ...(localIsNewer ? (remoteRow?.settings || {}) : (localState?.settings || {})),
        ...(localIsNewer ? (localState?.settings || {}) : (remoteRow?.settings || {})),
        _deletedIds: deletedList
      };

      const mergedProfile = {
        ...(localIsNewer ? (remoteRow?.profile || {}) : (localState?.profile || {})),
        ...(localIsNewer ? (localState?.profile || {}) : (remoteRow?.profile || {})),
        email: this.user?.email || remoteRow?.email || localState?.profile?.email || ''
      };

      return this._store.migrateIfNeeded({
        schemaVersion: Math.max(Number(localState?.schemaVersion) || 2, Number(remoteRow?.schema_version) || 2),
        onboardingCompleted: Boolean(localState?.onboardingCompleted || remoteRow?.onboarding_completed),
        updatedAt: new Date(Math.max(localTs, remoteTs, Date.now())).toISOString(),
        profile: mergedProfile,
        foods: this._mergeArraysById(localState?.foods, remoteRow?.foods, deletedSet, localIsNewer),
        meals: this._mergeArraysById(localState?.meals, remoteRow?.meals, deletedSet, localIsNewer),
        hydration: this._mergeHydration(localState?.hydration, remoteRow?.hydration, deletedSet),
        weights: this._mergeArraysById(localState?.weights, remoteRow?.weights, deletedSet, localIsNewer),
        assessments: this._mergeArraysById(localState?.assessments, remoteRow?.assessments, deletedSet, localIsNewer),
        applications: this._mergeArraysById(localState?.applications, remoteRow?.applications, deletedSet, localIsNewer),
        workouts: this._mergeDateMaps(localState?.workouts, remoteRow?.workouts, localIsNewer),
        medications: this._mergeArraysById(localState?.medications, remoteRow?.medications, deletedSet, localIsNewer),
        medicationLogs: this._mergeDateMaps(localState?.medicationLogs, remoteRow?.medication_logs, localIsNewer),
        cardioSessions: this._mergeArraysById(localState?.cardioSessions, remoteRow?.cardio_sessions, deletedSet, localIsNewer),
        workoutTemplates: this._mergeArraysById(localState?.workoutTemplates, remoteRow?.workout_templates, deletedSet, localIsNewer),
        strengthSessions: this._mergeArraysById(localState?.strengthSessions, remoteRow?.strength_sessions, deletedSet, localIsNewer),
        dailyWeights: this._mergeDateMaps(localState?.dailyWeights, remoteRow?.daily_weights, localIsNewer),
        settings: mergedSettings
      });
    },

    _applyStateSilently(mergedState, remoteTs = 0) {
      this._isApplyingRemote = true;
      try {
        // Faz merge inteligente do snapshot de Calistenia (união por id/data + timestamp)
        const remoteCal = mergedState?.settings?._calisthenicsSnapshot;
        if (remoteCal && typeof remoteCal === 'object' && !Array.isArray(remoteCal)) {
          try {
            const localCalRaw = global.localStorage.getItem('nutritrack_calisthenics_v1');
            const localCal = localCalRaw ? JSON.parse(localCalRaw) : null;
            const mergedCal = this._store && typeof this._store.mergeCalisthenicsSnapshots === 'function'
              ? this._store.mergeCalisthenicsSnapshots(localCal, remoteCal)
              : remoteCal;
            global.localStorage.setItem('nutritrack_calisthenics_v1', JSON.stringify(mergedCal));
          } catch { /* ignore */ }
        }
        const remoteGps = mergedState?.settings?._gpsSettingsSnapshot;
        if (remoteGps && typeof remoteGps === 'object' && !Array.isArray(remoteGps)) {
          try {
            global.localStorage.setItem('nutritrack_gps_settings_v1', JSON.stringify(remoteGps));
          } catch { /* ignore */ }
        }
        this._store.state = mergedState;
        this._store._write(mergedState, true);
        if (remoteTs > this._lastKnownRemoteTs) this._lastKnownRemoteTs = remoteTs;
        this._store.notify();
      } finally {
        this._isApplyingRemote = false;
      }
      this._emit('remote_applied');
    },

    _applyRemoteRowToStore(row) {
      const remoteTs = Date.parse(row.client_updated_at || row.updated_at || 0) || 0;
      const merged = this._store.migrateIfNeeded({
        schemaVersion: row.schema_version || 2,
        onboardingCompleted: Boolean(row.onboarding_completed),
        updatedAt: row.client_updated_at || row.updated_at || new Date().toISOString(),
        profile: { ...(row.profile || {}), email: this.user?.email || row.email || row.profile?.email || '' },
        foods: row.foods,
        meals: row.meals,
        hydration: row.hydration,
        weights: row.weights,
        assessments: row.assessments,
        applications: row.applications,
        workouts: row.workouts,
        medications: row.medications,
        medicationLogs: row.medication_logs,
        cardioSessions: row.cardio_sessions,
        workoutTemplates: row.workout_templates,
        strengthSessions: row.strength_sessions,
        dailyWeights: row.daily_weights,
        settings: row.settings
      });
      this._store.lastCorruptionEvent = null;
      this._store.lastCorruptionRaw = null;
      this._store.corruptionBannerDismissed = false;
      this._applyStateSilently(merged, remoteTs);
    },

    schedulePush() {
      this.pendingPush = true;
      if (!navigator.onLine) {
        this.setStatus('offline');
        return;
      }
      if (this._pushTimer) clearTimeout(this._pushTimer);
      this._pushTimer = setTimeout(() => {
        this._pushTimer = null;
        this.pushToCloud();
      }, 350);
    },

    async pushToCloud() {
      if (!this.client || !this.user || !this._store) return false;
      // Nunca envia estado em memória para a nuvem enquanto houver corrupção local não resolvida
      const hasCorrupt = typeof this._store.hasUnresolvedCorruption === 'function'
        ? this._store.hasUnresolvedCorruption()
        : Boolean(this._store.lastCorruptionEvent);
      if (hasCorrupt) {
        console.warn('Push para a nuvem bloqueado enquanto há corrupção local em quarentena.');
        return false;
      }
      if (!navigator.onLine) {
        this.pendingPush = true;
        this.setStatus('offline');
        return false;
      }
      if (this._isSyncing) {
        this.pendingPush = true;
        return false;
      }

      this._isSyncing = true;
      this.setStatus('syncing');
      try {
        // Proteção anti-perda entre dispositivos: verifica se outro aparelho salvou algo mais recente antes de gravar
        const { data: existingRow } = await this.client
          .from('user_app_state')
          .select('*')
          .eq('user_id', this.user.id)
          .maybeSingle();

        if (existingRow) {
          const remoteTs = Date.parse(existingRow.client_updated_at || existingRow.updated_at || 0) || 0;
          if (remoteTs > this._lastKnownRemoteTs) {
            const merged = this._mergeLocalAndRemote(this._store.state, existingRow);
            this._store.lastCorruptionEvent = null;
      this._store.lastCorruptionRaw = null;
      this._store.corruptionBannerDismissed = false;
      this._applyStateSilently(merged, remoteTs);
          }
        }

        const payload = this._buildCloudRowFromState(this._store.state);
        const { error } = await this.client
          .from('user_app_state')
          .upsert(payload, { onConflict: 'user_id' });

        if (error) throw error;

        this._lastKnownRemoteTs = Date.parse(payload.client_updated_at) || Date.now();
        this.pendingPush = false;
        this.lastSyncedAt = new Date().toISOString();
        this.setStatus('synced');
        return true;
      } catch (err) {
        console.error('Erro ao enviar dados para a nuvem:', err);
        this.pendingPush = true;
        this.setStatus('error', err.message || 'Erro de sincronização');
        return false;
      } finally {
        this._isSyncing = false;
      }
    },

    async syncWithCloud(options = {}) {
      if (!this.client || !this.user || !this._store) return { action: 'none' };
      if (!navigator.onLine) {
        this.setStatus('offline');
        return { action: 'offline' };
      }
      if (this._isSyncing) return { action: 'busy' };

      this._isSyncing = true;
      this.setStatus('syncing');
      try {
        const { data: row, error } = await this.client
          .from('user_app_state')
          .select('*')
          .eq('user_id', this.user.id)
          .maybeSingle();

        if (error) throw error;

        const localState = this._store.state;
        const localHasData = this._hasMeaningfulLocalData(localState);

        // IMPORTANTE (Isolamento entre contas): captura o dono dos dados locais ANTES de qualquer escrita em profile.email!
        const prevLocalOwnerEmail = String(localState?.profile?.email || '').trim().toLowerCase();
        const authUserEmail = String(this.user?.email || '').trim().toLowerCase();
        const hasDifferentLocalOwner = Boolean(prevLocalOwnerEmail && authUserEmail && prevLocalOwnerEmail !== authUserEmail);
        const sameOwnerEmail = !hasDifferentLocalOwner;

        const hasCorrupt = typeof this._store.hasUnresolvedCorruption === 'function'
          ? this._store.hasUnresolvedCorruption()
          : Boolean(this._store.lastCorruptionEvent);

        const remoteHasData = Boolean(
          row && (
            row.onboarding_completed ||
            (Array.isArray(row.meals) && row.meals.length > 0) ||
            (Array.isArray(row.assessments) && row.assessments.length > 0) ||
            (Array.isArray(row.applications) && row.applications.length > 0) ||
            (Array.isArray(row.medications) && row.medications.length > 0) ||
            (Array.isArray(row.cardio_sessions) && row.cardio_sessions.length > 0) ||
            (Array.isArray(row.workout_templates) && row.workout_templates.length > 0) ||
            (Array.isArray(row.strength_sessions) && row.strength_sessions.length > 0) ||
            (row.daily_weights && Object.keys(row.daily_weights).length > 0) ||
            (row.workouts && Object.keys(row.workouts).length > 0) ||
            (Array.isArray(row.weights) && row.weights.length > 0)
          )
        );

        // Troca de conta detectada (dados locais pertenciam a outro e-mail): NUNCA funde nem sobe dados da conta anterior!
        if (hasDifferentLocalOwner) {
          if (typeof this._store.clearAllUserLocalData === 'function') {
            await this._store.clearAllUserLocalData({ includeQuarantines: true });
          }
          if (row && remoteHasData) {
            this._applyRemoteRowToStore(row);
            this.lastSyncedAt = new Date().toISOString();
            this.pendingPush = false;
            this.setStatus('synced');
            return { action: 'pulled' };
          }
          // Conta nova/vazia na nuvem: inicia estado limpo vinculado apenas ao novo usuário
          this._isApplyingRemote = true;
          await this._store.resetAllToFreshStart({ skipAlarmCancel: true, skipStorageClear: true });
          if (this.user.email && this._store.state?.profile) {
            this._store.state.profile.email = this.user.email;
            this._store._write(this._store.state, true);
          }
          this._isApplyingRemote = false;
          this.lastSyncedAt = new Date().toISOString();
          this.pendingPush = false;
          this.setStatus('synced');
          this._emit('synced_new_account');
          return { action: 'new_account' };
        }

        // Mesmo dono (ou estado local anônimo sem dono anterior): vincula o e-mail autenticado ao perfil local
        if (!hasCorrupt && this.user.email && localState.profile && localState.profile.email !== this.user.email) {
          this._isApplyingRemote = true;
          localState.profile.email = this.user.email;
          this._store._write(localState, true);
          this._isApplyingRemote = false;
        }

        if (!row) {
          this._isSyncing = false;
          if (localHasData && sameOwnerEmail) {
            await this.pushToCloud();
            this._emit('migrated_to_cloud');
            return { action: 'pushed_initial' };
          }
          this.lastSyncedAt = new Date().toISOString();
          this.setStatus('synced');
          this._emit('synced_new_account');
          return { action: 'new_account' };
        }

        const localTs = Date.parse(localState.updatedAt || 0) || 0;
        const remoteTs = Date.parse(row.client_updated_at || row.updated_at || 0) || 0;

        if (remoteHasData && (!localHasData || !sameOwnerEmail)) {
          this._applyRemoteRowToStore(row);
          this.lastSyncedAt = new Date().toISOString();
          this.pendingPush = false;
          this.setStatus('synced');
          return { action: 'pulled' };
        }

        if (remoteHasData && localHasData && sameOwnerEmail) {
          if (Math.abs(localTs - remoteTs) > 1000 || this.pendingPush) {
            // Faz fusão inteligente sem perda (preserva refeições/registros de ambos os aparelhos)
            const merged = this._mergeLocalAndRemote(localState, row);
            this._store.lastCorruptionEvent = null;
      this._store.lastCorruptionRaw = null;
      this._store.corruptionBannerDismissed = false;
      this._applyStateSilently(merged, remoteTs);
            const payload = this._buildCloudRowFromState(merged);
            const { error: upErr } = await this.client
              .from('user_app_state')
              .upsert(payload, { onConflict: 'user_id' });
            if (upErr) throw upErr;
            this._lastKnownRemoteTs = Date.parse(payload.client_updated_at) || Date.now();
            this.pendingPush = false;
            this.lastSyncedAt = new Date().toISOString();
            this.setStatus('synced');
            return { action: 'merged' };
          }
          if (remoteTs > this._lastKnownRemoteTs) this._lastKnownRemoteTs = remoteTs;
        }

        if (localHasData && sameOwnerEmail && !remoteHasData) {
          this._isSyncing = false;
          await this.pushToCloud();
          return { action: 'pushed_newer' };
        }

        this.lastSyncedAt = new Date().toISOString();
        this.setStatus('synced');
        return { action: 'up_to_date' };
      } catch (err) {
        console.error('Erro na sincronização com Supabase:', err);
        this.setStatus('error', err.message || 'Erro ao sincronizar');
        if (!options.silent) throw err;
        return { action: 'error', error: err };
      } finally {
        this._isSyncing = false;
      }
    }
  };

  global.NutriCloud = Cloud;
})(window);
