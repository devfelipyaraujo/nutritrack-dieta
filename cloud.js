/**
 * NutriTrack Pro — Autenticação por E-mail (OTP / Link Mágico) e Sincronização em Nuvem
 * Backend: Supabase (Postgres + Auth + RLS estrita por auth.uid())
 *
 * Recursos:
 *  - Login sem senha por código enviado ao e-mail (OTP) ou link mágico.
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
    status: 'disconnected', // disconnected | syncing | synced | offline | error
    lastSyncedAt: null,
    lastError: null,
    pendingPush: false,
    _pushTimer: null,
    _isApplyingRemote: false,
    _listeners: new Set(),

    isConfigured() {
      return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && global.supabase && typeof global.supabase.createClient === 'function');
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
      if (!this.isConfigured()) {
        this.setStatus(navigator.onLine ? 'disconnected' : 'offline');
        return;
      }

      this.client = global.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true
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
        if (document.visibilityState === 'visible' && this.user && navigator.onLine && !this.pendingPush) {
          this.syncWithCloud({ silent: true });
        }
      });

      // Verifica se o link de retorno trouxe erro na URL (ex.: link expirado)
      if (global.location && typeof global.location.hash === 'string' && global.location.hash.includes('error_description=')) {
        const hashParams = new URLSearchParams(global.location.hash.replace(/^#/, ''));
        const errDesc = hashParams.get('error_description') || 'Link de acesso inválido ou expirado.';
        try {
          global.history.replaceState(null, '', `${global.location.pathname}${global.location.search}`);
        } catch (e) {}
        this.lastError = /expired|invalid/i.test(errDesc)
          ? 'Este link de acesso expirou ou já foi usado. Solicite um novo código.'
          : errDesc;
        this._emit('auth_url_error');
      }

      // Escuta mudanças de sessão (inclui retorno automático de Link Mágico e OTP)
      this.client.auth.onAuthStateChange((event, session) => {
        const nextUser = session?.user || null;
        const prevUid = this.user?.id || null;
        const nextUid = nextUser?.id || null;
        this.user = nextUser;

        if (nextUser && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || prevUid !== nextUid)) {
          // Limpa tokens da barra de endereço após retorno por Link Mágico
          if (global.location && global.location.hash && /access_token=|refresh_token=/.test(global.location.hash)) {
            try {
              global.history.replaceState(null, '', `${global.location.pathname}${global.location.search}`);
            } catch (e) {}
          }
          // Defer async DB calls outside onAuthStateChange callback (boa prática Supabase)
          setTimeout(() => {
            this.syncWithCloud({ silent: event === 'INITIAL_SESSION' });
          }, 0);
        } else if (!nextUser && event === 'SIGNED_OUT') {
          this.lastSyncedAt = null;
          this.pendingPush = false;
          this.setStatus('disconnected');
          this._emit('signed_out');
        }
      });

      // Verifica sessão existente na inicialização
      try {
        const { data } = await this.client.auth.getSession();
        if (data?.session?.user) {
          this.user = data.session.user;
          await this.syncWithCloud({ silent: true });
        } else {
          this.setStatus(navigator.onLine ? 'disconnected' : 'offline');
        }
      } catch (err) {
        console.warn('Falha ao checar sessão Supabase:', err);
        this.setStatus(navigator.onLine ? 'disconnected' : 'offline');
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

    async signOut(clearLocalForNextUser = false) {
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
        this._store.resetAllToFreshStart();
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
        settings: state.settings && typeof state.settings === 'object' ? state.settings : {},
        client_updated_at: state.updatedAt || new Date().toISOString()
      };
    },

    _applyRemoteRowToStore(row) {
      this._isApplyingRemote = true;
      try {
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
        this._store.state = merged;
        this._store._write(merged);
        this._store.notify();
      } finally {
        this._isApplyingRemote = false;
      }
      this._emit('remote_applied');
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
      }, 1200);
    },

    async pushToCloud() {
      if (!this.client || !this.user || !this._store) return false;
      if (!navigator.onLine) {
        this.pendingPush = true;
        this.setStatus('offline');
        return false;
      }

      this.setStatus('syncing');
      try {
        const payload = this._buildCloudRowFromState(this._store.state);
        const { error } = await this.client
          .from('user_app_state')
          .upsert(payload, { onConflict: 'user_id' });

        if (error) throw error;

        this.pendingPush = false;
        this.lastSyncedAt = new Date().toISOString();
        this.setStatus('synced');
        return true;
      } catch (err) {
        console.error('Erro ao enviar dados para a nuvem:', err);
        this.pendingPush = true;
        this.setStatus('error', err.message || 'Erro de sincronização');
        return false;
      }
    },

    async syncWithCloud(options = {}) {
      if (!this.client || !this.user || !this._store) return { action: 'none' };
      if (!navigator.onLine) {
        this.setStatus('offline');
        return { action: 'offline' };
      }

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

        // Garante que o e-mail autenticado fique registrado no perfil local
        if (this.user.email && localState.profile && localState.profile.email !== this.user.email) {
          this._isApplyingRemote = true;
          localState.profile.email = this.user.email;
          this._store._write(localState);
          this._isApplyingRemote = false;
        }

        if (!row) {
          // 1º login desta conta na nuvem: migra dados locais se existirem, ou cria registro inicial
          if (localHasData) {
            await this.pushToCloud();
            this._emit('migrated_to_cloud');
            return { action: 'pushed_initial' };
          }
          // Conta nova e aparelho em branco -> aguarda anamnese
          this.lastSyncedAt = new Date().toISOString();
          this.setStatus('synced');
          this._emit('synced_new_account');
          return { action: 'new_account' };
        }

        // Já existem dados na nuvem!
        const remoteHasData = Boolean(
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
        );

        const localTs = Date.parse(localState.updatedAt || 0) || 0;
        const remoteTs = Date.parse(row.client_updated_at || row.updated_at || 0) || 0;

        // Se o aparelho local pertence a outro e-mail ou está vazio, sempre puxa da nuvem!
        const sameOwnerEmail = !localState.profile?.email || localState.profile.email.toLowerCase() === (this.user.email || '').toLowerCase();

        if (remoteHasData && (!localHasData || !sameOwnerEmail || remoteTs >= localTs)) {
          this._applyRemoteRowToStore(row);
          this.lastSyncedAt = new Date().toISOString();
          this.pendingPush = false;
          this.setStatus('synced');
          return { action: 'pulled' };
        }

        if (localHasData && sameOwnerEmail && localTs > remoteTs) {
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
      }
    }
  };

  global.NutriCloud = Cloud;
})(window);
