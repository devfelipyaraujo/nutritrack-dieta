/**
 * NutriTrack Pro — Módulo Social (Amigos, Privacidade, Evolução, Comparações, Incentivos, Desafios e Notificações)
 * Toda regra de amizade, bloqueio, privacidade e cálculo de progresso é validada no backend Supabase (RLS + RPCs).
 */
(function (global) {
  'use strict';

  const GOAL_LABELS = {
    emagrecimento: 'Emagrecimento',
    hipertrofia: 'Hipertrofia',
    manutencao: 'Manutenção'
  };

  const ENCOURAGEMENTS = [
    { key: 'train_today', label: 'Vamos treinar hoje?' },
    { key: 'good_workout', label: 'Boa! Mais um treino concluído!' },
    { key: 'dont_give_up', label: 'Não desista agora!' },
    { key: 'congrats_progress', label: 'Parabéns pela evolução!' },
    { key: 'hit_weekly_goal', label: 'Vamos bater a meta desta semana!' },
    { key: 'following_progress', label: 'Estou acompanhando sua evolução!' }
  ];

  const REACTIONS = [
    { type: 'like', icon: '👍', label: 'Curtir' },
    { type: 'fire', icon: '🔥', label: 'Fogo' },
    { type: 'strength', icon: '💪', label: 'Força' },
    { type: 'congrats', icon: '🎉', label: 'Parabéns' }
  ];

  const CHALLENGE_TEMPLATES = [
    { group: 'Academia 📍', type: 'gym_checkin_week', title: 'Semana completa 3x na academia', desc: 'Completar 3 treinos na semana com check-in verificado por GPS na academia.', target: 3, days: 7, unit: 'check-ins', geo: true },
    { group: 'Academia 📍', type: 'gym_checkin_week', title: 'Semana completa 4x na academia', desc: 'Completar 4 treinos na semana com check-in verificado por GPS na academia.', target: 4, days: 7, unit: 'check-ins', geo: true },
    { group: 'Academia 📍', type: 'gym_checkin_week', title: 'Semana completa 5x na academia', desc: 'Completar 5 treinos na semana com check-in verificado por GPS na academia.', target: 5, days: 7, unit: 'check-ins', geo: true },
    { group: 'Treinamento', type: 'workouts_count', title: '20 treinos em 30 dias', desc: 'Completar 20 treinos (musculação ou cardio) em 30 dias.', target: 20, days: 30, unit: 'treinos' },
    { group: 'Treinamento', type: 'cardio_count', title: '12 sessões de cardio em 30 dias', desc: 'Realizar 12 sessões de corrida ou cardio em 30 dias.', target: 12, days: 30, unit: 'cardios' },
    { group: 'Treinamento', type: 'weekly_workouts', title: 'Treinar 4x por semana', desc: 'Manter constância de pelo menos 4 treinos na semana.', target: 4, days: 7, unit: 'treinos' },
    { group: 'Nutricionais', type: 'protein_days', title: 'Meta de proteína por 7 dias', desc: 'Atingir pelo menos 90% da meta diária de proteína durante 7 dias.', target: 7, days: 10, unit: 'dias' },
    { group: 'Nutricionais', type: 'food_streak', title: '14 dias seguidos registrando', desc: 'Registrar alimentação por 14 dias consecutivos.', target: 14, days: 21, unit: 'dias seguidos' },
    { group: 'Nutricionais', type: 'calorie_days', title: 'Meta calórica 5 dias na semana', desc: 'Cumprir a faixa calórica diária em 5 dias da semana.', target: 5, days: 7, unit: 'dias' },
    { group: 'Consistência', type: 'activity_streak', title: '7 dias consecutivos ativos', desc: 'Registrar alimentação ou treino por 7 dias seguidos.', target: 7, days: 14, unit: 'dias seguidos' },
    { group: 'Consistência', type: 'weekly_goals', title: 'Completar metas semanais', desc: 'Cumprir proteína e calorias juntas em 5 dias da semana.', target: 5, days: 7, unit: 'dias' },
    { group: 'Consistência', type: 'routine_days', title: 'Rotina ativa por 30 dias', desc: 'Manter rotina de registros ou treinos em 30 dias.', target: 30, days: 35, unit: 'dias' }
  ];

  const PRIVACY_META = [
    {
      key: 'body',
      icon: '⚖️',
      title: 'Evolução corporal',
      desc: 'Peso atual, histórico de peso, variação (7/30/90d) e % de gordura corporal.'
    },
    {
      key: 'nutrition',
      icon: '🥗',
      title: 'Alimentação (resumo)',
      desc: 'Média de calorias, meta calórica, média de proteínas/carbos/gorduras e aderência. Nunca mostra refeições detalhadas nem alimentos individuais.'
    },
    {
      key: 'training',
      icon: '🏋️',
      title: 'Treinamento',
      desc: 'Treinos concluídos, frequência semanal, histórico resumido de atividades e evolução de cargas.'
    },
    {
      key: 'consistency',
      icon: '🔥',
      title: 'Consistência',
      desc: 'Sequência de dias ativos, metas cumpridas, frequência de registros e percentual de aderência.'
    }
  ];

  let deps = {
    Cloud: null,
    Store: null,
    showToast: null,
    openCloudLogin: null,
    getThemeChartColors: null
  };

  const State = {
    activeTab: 'overview', // overview | find | requests | friends | compare | challenges
    tabHistory: [],
    isRestoringBack: false,
    profile: null,
    privacy: { body: false, nutrition: false, training: false, consistency: false },
    friends: [],
    requests: { received: [], sent: [] },
    blocked: [],
    challenges: [],
    myGym: null,
    showGymForm: false,
    notifications: { unread_count: 0, items: [] },
    searchQuery: '',
    searchResults: [],
    selectedFriendId: null,
    friendStats: null,
    friendStatsDays: 30,
    compareFriendId: null,
    compareDays: 30,
    compareData: null,
    compareLoading: false,
    compareError: null,
    charts: {},
    realtimeChannel: null,
    loading: false,
    initialized: false
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(val, dec = 1) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return 'Sem registro';
    return Number(val).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: dec });
  }

  function fmtDelta(val, unit = 'kg') {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return 'Sem registro';
    const n = Number(val);
    const sign = n > 0 ? '+' : '';
    return `${sign}${fmtNum(n, 1)} ${unit}`;
  }

  function fmtDateShort(iso) {
    if (!iso) return '—';
    const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  function fmtTimeAgo(iso) {
    if (!iso) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return 'agora';
    if (diffSec < 3600) return `há ${Math.floor(diffSec / 60)} min`;
    if (diffSec < 86400) return `há ${Math.floor(diffSec / 3600)} h`;
    return `há ${Math.floor(diffSec / 86400)} d`;
  }

  function renderAvatar(avatarUrl, name, sizeClass = 'social-avatar-md') {
    const initials = String(name || '?')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => s[0] || '')
      .join('')
      .toUpperCase() || '?';
    if (avatarUrl) {
      return `<img src="${esc(avatarUrl)}" alt="${esc(name || 'Avatar')}" class="social-avatar ${sizeClass}" loading="lazy" />`;
    }
    return `<div class="social-avatar social-avatar-fallback ${sizeClass}">${esc(initials)}</div>`;
  }

  function toast(msg, type = 'success') {
    if (deps.showToast) deps.showToast(msg, type);
  }

  function getClient() {
    return deps.Cloud && deps.Cloud.client ? deps.Cloud.client : null;
  }

  function getUser() {
    return deps.Cloud && deps.Cloud.user ? deps.Cloud.user : null;
  }

  async function rpc(name, params = {}) {
    const client = getClient();
    if (!client || !getUser()) {
      throw new Error('Conecte sua conta na nuvem para usar o módulo Social.');
    }
    const { data, error } = await client.rpc(name, params);
    if (error) {
      throw new Error(error.message || 'Erro ao comunicar com o servidor.');
    }
    return data;
  }

  function destroySocialChart(key) {
    if (State.charts[key]) {
      State.charts[key].destroy();
      State.charts[key] = null;
    }
  }

  // =========================================================================
  // CARREGAMENTO DE DADOS & REALTIME DE NOTIFICAÇÕES
  // =========================================================================

  function updateNotificationBadges() {
    const unread = Number(State.notifications?.unread_count) || 0;
    const reqCount = Array.isArray(State.requests?.received) ? State.requests.received.length : 0;

    const topBadge = $('topbarNotifBadge');
    if (topBadge) {
      topBadge.textContent = unread > 99 ? '99+' : String(unread);
      topBadge.classList.toggle('hidden', unread <= 0);
    }
    const navBadge = $('navSocialBadge');
    const totalAlert = unread + reqCount;
    if (navBadge) {
      navBadge.textContent = totalAlert > 99 ? '99+' : String(totalAlert);
      navBadge.classList.toggle('hidden', totalAlert <= 0);
    }
    const reqTabBadge = $('socialReqTabBadge');
    if (reqTabBadge) {
      reqTabBadge.textContent = String(reqCount);
      reqTabBadge.classList.toggle('hidden', reqCount <= 0);
    }
  }

  function subscribeNotificationsRealtime() {
    const client = getClient();
    const user = getUser();
    if (!client || !user) return;
    if (State.realtimeChannel) {
      try { client.removeChannel(State.realtimeChannel); } catch {}
      State.realtimeChannel = null;
    }
    try {
      State.realtimeChannel = client
        .channel(`social-notifs-${user.id}`)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'social_notifications', filter: `user_id=eq.${user.id}` },
          () => {
            refreshNotifications();
            refreshRequests();
          }
        )
        .subscribe();
    } catch {
      // Realtime opcional; polling/refresh manual continua funcionando
    }
  }

  async function refreshProfile() {
    const client = getClient();
    const user = getUser();
    if (!client || !user) {
      State.profile = null;
      return null;
    }
    const { data, error } = await client
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle();
    if (!error) State.profile = data || null;
    return State.profile;
  }

  async function refreshPrivacy() {
    if (!getUser()) return;
    try {
      State.privacy = await rpc('social_get_my_privacy');
    } catch {}
  }

  async function refreshFriends() {
    if (!getUser()) return;
    try {
      State.friends = (await rpc('social_get_friends')) || [];
    } catch {
      State.friends = [];
    }
  }

  async function refreshRequests() {
    if (!getUser()) return;
    try {
      State.requests = (await rpc('social_get_requests')) || { received: [], sent: [] };
    } catch {
      State.requests = { received: [], sent: [] };
    }
    updateNotificationBadges();
  }

  async function refreshBlocked() {
    if (!getUser()) return;
    try {
      State.blocked = (await rpc('social_get_blocked_users')) || [];
    } catch {
      State.blocked = [];
    }
  }

  async function refreshChallenges() {
    if (!getUser()) return;
    try {
      State.challenges = (await rpc('social_get_my_challenges')) || [];
    } catch {
      State.challenges = [];
    }
  }

  async function refreshMyGym() {
    if (!getUser()) return;
    try {
      State.myGym = await rpc('social_get_my_gym');
    } catch {
      State.myGym = null;
    }
  }

  function requestCurrentGpsPosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('Seu navegador ou aparelho não suporta geolocalização (GPS).'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.round(pos.coords.accuracy || 0)
        }),
        (err) => {
          if (err && err.code === 1) {
            reject(new Error('Permissão de localização negada. Ative o GPS/localização para o site nas configurações do navegador.'));
          } else if (err && err.code === 2) {
            reject(new Error('Não foi possível obter o sinal de GPS agora. Verifique se a localização do aparelho está ligada.'));
          } else if (err && err.code === 3) {
            reject(new Error('Tempo esgotado ao buscar o GPS. Tente novamente perto de uma janela ou área aberta.'));
          } else {
            reject(new Error('Erro ao capturar sua localização atual.'));
          }
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 15000 }
      );
    });
  }

  function parseCoordsFromText(raw) {
    const str = String(raw || '').trim();
    if (!str) return null;
    // Aceita link do Google Maps (@-23.55,-46.63 ou q=-23.55,-46.63) ou par "lat, lng"
    const m = str.match(/(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/);
    if (!m) return null;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (Number.isNaN(lat) || Number.isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return { latitude: Number(lat.toFixed(6)), longitude: Number(lng.toFixed(6)) };
  }

  function getLocalISODate() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  const NOTIF_MAX_AGE_DAYS = 5;
  const NOTIF_MAX_AGE_MS = NOTIF_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

  function isNotificationExpired(n, nowMs = Date.now()) {
    if (!n || !n.created_at) return false;
    const createdMs = new Date(n.created_at).getTime();
    if (Number.isNaN(createdMs)) return false;
    return (nowMs - createdMs) > NOTIF_MAX_AGE_MS;
  }

  function getActiveNotifications(items = State.notifications?.items || []) {
    const nowMs = Date.now();
    return (items || []).filter((n) => !isNotificationExpired(n, nowMs));
  }

  async function refreshNotifications() {
    if (!getUser()) return;
    try {
      const raw = (await rpc('social_get_notifications', { p_limit: 40 })) || { unread_count: 0, items: [] };
      const activeItems = getActiveNotifications(raw.items || []);
      const activeUnread = activeItems.filter((i) => !i.read_at).length;
      State.notifications = { unread_count: activeUnread, items: activeItems };
    } catch {
      State.notifications = { unread_count: 0, items: [] };
    }
    updateNotificationBadges();
    renderNotificationsModalContent();
  }

  async function refreshAll() {
    if (!getUser()) {
      render();
      return;
    }
    State.loading = true;
    render();
    try {
      await refreshProfile();
      await Promise.all([
        refreshPrivacy(),
        refreshFriends(),
        refreshRequests(),
        refreshBlocked(),
        refreshChallenges(),
        refreshMyGym(),
        refreshNotifications()
      ]);
      subscribeNotificationsRealtime();
    } finally {
      State.loading = false;
      render();
    }
  }

  // =========================================================================
  // UPLOAD DE AVATAR (REDIMENSIONADO PARA 256x256 JPEG NO NAVEGADOR)
  // =========================================================================

  function resizeImageToJpegBlob(file, maxSize = 256) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const canvas = document.createElement('canvas');
        canvas.width = maxSize;
        canvas.height = maxSize;
        const ctx = canvas.getContext('2d');
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, maxSize, maxSize);
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error('Falha ao processar imagem.'))),
          'image/jpeg',
          0.86
        );
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Arquivo de imagem inválido.'));
      };
      img.src = url;
    });
  }

  async function uploadAvatarFile(file) {
    const client = getClient();
    const user = getUser();
    if (!client || !user) throw new Error('Faça login para enviar foto.');
    if (!file || !file.type.startsWith('image/')) throw new Error('Selecione uma imagem válida (JPG, PNG ou WebP).');

    const blob = await resizeImageToJpegBlob(file, 256);
    const path = `${user.id}/avatar.jpg`;
    const { error } = await client.storage.from('avatars').upload(path, blob, {
      contentType: 'image/jpeg',
      upsert: true
    });
    if (error) throw new Error(error.message || 'Erro ao enviar foto.');

    const { data } = client.storage.from('avatars').getPublicUrl(path);
    return `${data.publicUrl}?t=${Date.now()}`;
  }

  // =========================================================================
  // RENDERIZAÇÃO PRINCIPAL
  // =========================================================================

  function render() {
    const root = $('socialViewContent');
    if (!root) return;

    const user = getUser();
    if (!user) {
      root.innerHTML = `
        <div class="card social-empty-hero">
          <div class="social-empty-icon">👥</div>
          <h3>Conecte sua conta para usar o Módulo Social</h3>
          <p class="muted">Encontre amigos, acompanhe evoluções autorizadas, compare consistência e participe de desafios reais — com privacidade total controlada por você.</p>
          <button type="button" class="btn btn-primary" id="socialConnectCloudBtn">🔐 Entrar / Criar conta na nuvem</button>
        </div>
      `;
      $('socialConnectCloudBtn')?.addEventListener('click', () => {
        if (deps.openCloudLogin) deps.openCloudLogin();
      });
      return;
    }

    if (State.loading && !State.profile) {
      root.innerHTML = `<div class="card social-loading-card"><p class="muted">Carregando módulo Social...</p></div>`;
      return;
    }

    // Se o usuário ainda não criou seu perfil social, exibe o formulário de criação rápida
    if (!State.profile) {
      renderProfileSetup(root);
      return;
    }

    // Atualiza barra de sub-abas
    document.querySelectorAll('#socialSubTabs [data-social-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.socialTab === State.activeTab);
    });
    $('socialSubTabs')?.classList.remove('hidden');

    switch (State.activeTab) {
      case 'overview': renderOverviewTab(root); break;
      case 'find': renderFindTab(root); break;
      case 'requests': renderRequestsTab(root); break;
      case 'friends': renderFriendsTab(root); break;
      case 'compare': renderCompareTab(root); break;
      case 'challenges': renderChallengesTab(root); break;
      default: renderOverviewTab(root);
    }
  }

  function renderProfileSetup(root) {
    $('socialSubTabs')?.classList.add('hidden');
    const localProfile = deps.Store?.state?.profile || {};
    const suggestedName = localProfile.name || '';
    const suggestedUser = suggestedName
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9_.]/g, '')
      .slice(0, 16) || '';
    const goalMap = {
      emagrecimento: 'emagrecimento',
      ganho_massa: 'hipertrofia',
      hipertrofia: 'hipertrofia',
      manutencao: 'manutencao'
    };
    const suggestedGoal = goalMap[localProfile.goal] || 'emagrecimento';

    root.innerHTML = `
      <div class="card social-setup-card">
        <div class="card-head">
          <div>
            <span class="eyebrow">PRIMEIRO ACESSO AO SOCIAL</span>
            <h3>Crie seu Perfil Social</h3>
          </div>
        </div>
        <p class="muted small">Seu perfil social é independente dos seus dados privados. Seu e-mail nunca é exibido, e todas as categorias de compartilhamento começam desativadas (<strong>Não compartilhar</strong>).</p>
        <form id="socialSetupForm" class="social-form">
          <div class="form-grid-2">
            <div class="form-group">
              <label for="spDisplayName">Nome de exibição *</label>
              <input type="text" id="spDisplayName" class="input" required minlength="2" maxlength="60" value="${esc(suggestedName)}" placeholder="Ex.: Felipy Araujo" />
            </div>
            <div class="form-group">
              <label for="spUsername">Username exclusivo *</label>
              <input type="text" id="spUsername" class="input" required minlength="3" maxlength="20" pattern="[a-z0-9_.]+" value="${esc(suggestedUser)}" placeholder="ex.: felipy.araujo" />
              <small class="muted">3 a 20 caracteres (letras minúsculas, números, _ ou .)</small>
            </div>
          </div>
          <div class="form-grid-2">
            <div class="form-group">
              <label for="spGoal">Objetivo principal</label>
              <select id="spGoal" class="input">
                <option value="emagrecimento" ${suggestedGoal === 'emagrecimento' ? 'selected' : ''}>Emagrecimento</option>
                <option value="hipertrofia" ${suggestedGoal === 'hipertrofia' ? 'selected' : ''}>Hipertrofia</option>
                <option value="manutencao" ${suggestedGoal === 'manutencao' ? 'selected' : ''}>Manutenção</option>
              </select>
            </div>
            <div class="form-group">
              <label for="spAvatarFile">Foto de perfil (opcional)</label>
              <input type="file" id="spAvatarFile" class="input" accept="image/jpeg,image/png,image/webp" />
            </div>
          </div>
          <div class="form-group">
            <label for="spBio">Breve descrição (opcional)</label>
            <input type="text" id="spBio" class="input" maxlength="180" placeholder="Ex.: Foco na consistência e corrida 3x na semana" />
          </div>
          <label class="checkbox-row">
            <input type="checkbox" id="spSearchable" checked />
            <span>Permitir que outros usuários me encontrem na pesquisa (mostra apenas foto, nome, username e objetivo)</span>
          </label>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary" id="spSubmitBtn">Criar Perfil Social</button>
          </div>
        </form>
      </div>
    `;

    $('socialSetupForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('spSubmitBtn');
      btn.disabled = true;
      btn.textContent = 'Salvando...';
      try {
        let avatarUrl = null;
        const file = $('spAvatarFile')?.files?.[0];
        if (file) avatarUrl = await uploadAvatarFile(file);

        await rpc('social_upsert_profile', {
          p_username: $('spUsername').value.trim().toLowerCase(),
          p_display_name: $('spDisplayName').value.trim(),
          p_bio: $('spBio').value.trim(),
          p_fitness_goal: $('spGoal').value,
          p_avatar_url: avatarUrl,
          p_searchable: $('spSearchable').checked
        });
        toast('Perfil social criado! Suas permissões de privacidade iniciaram fechadas.');
        await refreshAll();
      } catch (err) {
        toast(err.message || 'Não foi possível criar o perfil.', 'error');
        btn.disabled = false;
        btn.textContent = 'Criar Perfil Social';
      }
    });
  }

  // --- SUB-ABA 1: VISÃO GERAL ---
  function getNotificationVisual(n) {
    switch (n?.notification_type) {
      case 'friend_request':
        return { icon: 'person_add', tone: 'violet' };
      case 'encouragement':
      case 'reaction':
      case 'friend_accepted':
        return { icon: 'bolt', tone: 'cyan' };
      case 'challenge_invite':
      case 'challenge_checkin':
      case 'challenge_ending':
        return { icon: 'emoji_events', tone: 'volt' };
      default:
        return { icon: 'notifications', tone: 'volt' };
    }
  }

  function renderOverviewTab(root) {
    const p = State.profile;
    const enabledCount = Object.values(State.privacy || {}).filter(Boolean).length;
    const activeChallenges = State.challenges.filter((c) => c.status === 'active').length;
    const pendingReqs = State.requests.received.length;
    const recentNotifs = getActiveNotifications().slice(0, 5);

    root.innerHTML = `
      <div class="soc-overview-stack">
        <section class="card soc-profile-banner">
          <div class="soc-profile-left">
            ${renderAvatar(p.avatar_url, p.display_name, 'soc-avatar-ring')}
            <div class="soc-profile-meta">
              <div class="soc-name-line">
                <h2 class="soc-display-name">${esc(p.display_name)}</h2>
                <span class="soc-goal-pill">${esc(GOAL_LABELS[p.fitness_goal] || p.fitness_goal)}</span>
              </div>
              <div class="soc-handle-line">
                <span class="soc-handle-user">@${esc(p.username)}</span>
                <span class="soc-handle-dot">·</span>
                ${p.bio ? `<p class="small social-bio soc-bio-mobile">${esc(p.bio)}</p>` : ''}
                <div class="soc-code-box">
                  <span>Código: <strong class="soc-code-val">${esc(p.public_code)}</strong></span>
                  <button type="button" class="soc-copy-btn" id="socialCopyCodeBtn" title="Copiar código público">
                    <span class="material-symbols-outlined text-cyan" aria-hidden="true">content_copy</span>
                    <span>Copiar</span>
                  </button>
                </div>
              </div>
              ${p.bio ? `<p class="small social-bio soc-bio-desktop">${esc(p.bio)}</p>` : ''}
              <span class="soc-since-line">No app desde ${fmtDateShort(p.created_at)} · ${p.searchable ? 'Visível na busca' : 'Oculto na busca'}</span>
            </div>
          </div>
          <div class="soc-profile-actions">
            <button type="button" class="soc-action-btn" id="socialEditProfileBtn">
              <span class="material-symbols-outlined volt" aria-hidden="true">edit</span>
              <span>Editar perfil</span>
            </button>
            <button type="button" class="soc-action-btn" id="socialOpenPrivacyBtn">
              <span class="material-symbols-outlined cyan" aria-hidden="true">lock</span>
              <span>Privacidade (${enabledCount}/4 ativas)</span>
            </button>
            <button type="button" class="soc-action-btn cyan-text" id="socialRefreshBtn">
              <span class="material-symbols-outlined cyan" aria-hidden="true">refresh</span>
              <span>Atualizar</span>
            </button>
          </div>
        </section>

        <section class="soc-kpi-grid">
          <article class="soc-kpi-card" data-jump-tab="friends" role="button" tabindex="0">
            <span class="soc-kpi-label">Amigos</span>
            <strong class="soc-kpi-val">${State.friends.length}</strong>
          </article>
          <article class="soc-kpi-card" data-jump-tab="requests" role="button" tabindex="0">
            <span class="soc-kpi-label">Solicitações recebidas</span>
            <strong class="soc-kpi-val">${pendingReqs}</strong>
          </article>
          <article class="soc-kpi-card" data-jump-tab="challenges" role="button" tabindex="0">
            <span class="soc-kpi-label">Desafios ativos</span>
            <strong class="soc-kpi-val cyan">${activeChallenges}</strong>
          </article>
          <article class="soc-kpi-card" id="socialOverviewPrivacyKpi" role="button" tabindex="0">
            <span class="soc-kpi-label">Categorias compartilhadas</span>
            <strong class="soc-kpi-val volt">${enabledCount} / 4</strong>
          </article>
        </section>

        <section class="card soc-notifs-card">
          <div class="card-header-inline compact">
            <div>
              <span class="eyebrow">Atividade Recente · Últimos ${NOTIF_MAX_AGE_DAYS} dias</span>
              <h2>Notificações Sociais</h2>
            </div>
            <button type="button" class="soc-ver-todas-btn" id="socialOverviewAllNotifsBtn">Ver todas</button>
          </div>
          ${recentNotifs.length === 0
            ? `<p class="muted small">Nenhuma atividade recente nos últimos ${NOTIF_MAX_AGE_DAYS} dias. Pesquise amigos pelo nome, @username ou código público para começar!</p>`
            : `<div class="soc-notif-list">
                ${recentNotifs.map((n) => {
                  const vis = getNotificationVisual(n);
                  return `
                    <article class="soc-notif-row ${n.read_at ? '' : 'unread'}" data-notif-open="${esc(n.id)}" role="button" tabindex="0">
                      <div class="soc-notif-left">
                        <span class="soc-notif-ico ${vis.tone}">
                          <span class="material-symbols-outlined" aria-hidden="true">${vis.icon}</span>
                        </span>
                        <div class="soc-notif-text">
                          <p class="soc-notif-msg">${esc(n.message)}</p>
                          <span class="soc-notif-time">${fmtTimeAgo(n.created_at)}</span>
                        </div>
                      </div>
                      <span class="soc-notif-cta ${vis.tone}">
                        <span>${esc(getNotificationTargetLabel(n))}</span>
                        <span class="material-symbols-outlined" aria-hidden="true">arrow_forward</span>
                      </span>
                    </article>
                  `;
                }).join('')}
              </div>`
          }
        </section>
      </div>
    `;

    $('socialCopyCodeBtn')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(p.public_code).then(() => toast(`Código ${p.public_code} copiado!`));
    });
    $('socialEditProfileBtn')?.addEventListener('click', openEditProfileModal);
    $('socialOpenPrivacyBtn')?.addEventListener('click', openPrivacyModal);
    $('socialOverviewPrivacyKpi')?.addEventListener('click', openPrivacyModal);
    $('socialRefreshBtn')?.addEventListener('click', () => refreshAll());
    $('socialOverviewAllNotifsBtn')?.addEventListener('click', openNotificationsModal);
    root.querySelectorAll('[data-notif-open]').forEach((el) => {
      const trigger = () => handleNotificationClick(el.dataset.notifOpen);
      el.addEventListener('click', trigger);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); trigger(); }
      });
    });
    root.querySelectorAll('[data-jump-tab]').forEach((el) => {
      el.addEventListener('click', () => switchTab(el.dataset.jumpTab));
    });
  }

  // --- SUB-ABA 2: ENCONTRAR AMIGOS ---
  function renderFindTab(root) {
    root.innerHTML = `
      <section class="card soc-find-panel">
        <div class="soc-find-head">
          <div>
            <span class="eyebrow">Conexões</span>
            <h2>Encontrar Amigos</h2>
          </div>
          <div class="soc-my-code-bar">
            <span>Seu código: <strong class="soc-code-val">${esc(State.profile.public_code)}</strong></span>
            <span>·</span>
            <span>Username: <strong class="soc-my-user">@${esc(State.profile.username)}</strong></span>
            <button type="button" class="soc-copy-btn dark" id="socialFindCopyCodeBtn" title="Copiar código público">
              <span class="material-symbols-outlined text-cyan" aria-hidden="true">content_copy</span>
              <span>Copiar</span>
            </button>
          </div>
        </div>

        <form id="socialSearchForm" class="soc-find-form">
          <div class="soc-search-input-wrap">
            <span class="material-symbols-outlined soc-search-ico" aria-hidden="true">search</span>
            <input type="search" id="socialSearchInput" class="input soc-search-input" value="${esc(State.searchQuery)}" placeholder="Pesquisar por @username, nome ou código (ex.: NT-7K3Q9X)..." autocomplete="off" />
          </div>
          <button type="submit" class="btn btn-primary soc-search-submit">
            <span class="material-symbols-outlined" aria-hidden="true">search</span>
            <span>Buscar</span>
          </button>
        </form>

        <div id="socialSearchResults" class="soc-find-results-wrap">
          ${renderSearchResultsHtml()}
        </div>
      </section>
    `;

    $('socialFindCopyCodeBtn')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(State.profile.public_code).then(() => toast(`Código ${State.profile.public_code} copiado!`));
    });

    $('socialSearchForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = ($('socialSearchInput')?.value || '').trim();
      State.searchQuery = q;
      if (q.length < 2) {
        toast('Digite pelo menos 2 caracteres para pesquisar.', 'warn');
        return;
      }
      const box = $('socialSearchResults');
      if (box) box.innerHTML = `<p class="muted small">Pesquisando...</p>`;
      try {
        State.searchResults = (await rpc('social_search_users', { p_query: q })) || [];
        if (box) box.innerHTML = renderSearchResultsHtml();
        bindSearchResultButtons(box);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    bindSearchResultButtons($('socialSearchResults'));
  }

  function renderSearchResultsHtml() {
    if (!State.searchQuery) {
      return `<div class="social-empty-box"><p class="muted small">Digite o nome, @username ou código público de um amigo para encontrá-lo.</p></div>`;
    }
    if (State.searchResults.length === 0) {
      return `<div class="social-empty-box"><p class="muted small">Nenhum usuário encontrado para "${esc(State.searchQuery)}".</p></div>`;
    }
    const countLabel = `${State.searchResults.length} ${State.searchResults.length === 1 ? 'usuário encontrado' : 'usuários encontrados'}`;
    return `
      <div class="soc-find-results-head">
        <span>Resultado da busca</span>
        <span class="soc-find-count">${countLabel}</span>
      </div>
      <div class="soc-find-cards">
        ${State.searchResults.map((u) => {
          let actionBtn = '';
          if (u.relation_status === 'friend') {
            actionBtn = `<span class="soc-status-pill volt"><span class="material-symbols-outlined" aria-hidden="true">check_circle</span>Já são amigos</span>`;
          } else if (u.relation_status === 'request_sent') {
            actionBtn = `
              <span class="soc-status-pill cyan">Solicitação enviada</span>
              <button type="button" class="btn btn-ghost btn-xs" data-cancel-req="${esc(u.pending_request_id)}">Cancelar</button>
            `;
          } else if (u.relation_status === 'request_received') {
            actionBtn = `
              <button type="button" class="btn btn-primary btn-xs" data-accept-req="${esc(u.pending_request_id)}">Aceitar</button>
              <button type="button" class="btn btn-ghost btn-xs" data-reject-req="${esc(u.pending_request_id)}">Recusar</button>
            `;
          } else {
            actionBtn = `
              <button type="button" class="btn btn-primary soc-add-friend-btn" data-send-req="${esc(u.id)}">
                <span class="material-symbols-outlined" aria-hidden="true">person_add</span>
                <span>Adicionar amigo</span>
              </button>
            `;
          }
          const goalLabel = GOAL_LABELS[u.fitness_goal] || u.fitness_goal || '';
          const codeMeta = u.public_code ? ` · Código ${esc(u.public_code)}` : '';
          return `
            <article class="soc-find-card">
              <div class="soc-find-user">
                ${renderAvatar(u.avatar_url, u.display_name, 'soc-avatar-sm-ring')}
                <div class="soc-find-user-info">
                  <div class="soc-find-name-row">
                    <h3 class="soc-find-name">${esc(u.display_name)}</h3>
                    ${goalLabel ? `<span class="soc-find-goal-pill">${esc(goalLabel)}</span>` : ''}
                  </div>
                  <span class="soc-find-handle">@${esc(u.username)}${codeMeta}</span>
                </div>
              </div>
              <div class="social-user-actions">${actionBtn}</div>
            </article>
          `;
        }).join('')}
      </div>
    `;
  }

  function bindSearchResultButtons(container) {
    if (!container) return;
    container.querySelectorAll('[data-send-req]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await rpc('social_send_request', { p_target_id: btn.dataset.sendReq });
          toast('Solicitação de amizade enviada!');
          State.searchResults = (await rpc('social_search_users', { p_query: State.searchQuery })) || [];
          await refreshRequests();
          renderFindTab($('socialViewContent'));
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });
    container.querySelectorAll('[data-cancel-req]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_cancel_request', { p_request_id: btn.dataset.cancelReq });
          toast('Solicitação cancelada.');
          State.searchResults = (await rpc('social_search_users', { p_query: State.searchQuery })) || [];
          await refreshRequests();
          renderFindTab($('socialViewContent'));
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    container.querySelectorAll('[data-accept-req]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_respond_request', { p_request_id: btn.dataset.acceptReq, p_accept: true });
          toast('Amizade aceita!');
          await Promise.all([refreshFriends(), refreshRequests()]);
          State.searchResults = (await rpc('social_search_users', { p_query: State.searchQuery })) || [];
          renderFindTab($('socialViewContent'));
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    container.querySelectorAll('[data-reject-req]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_respond_request', { p_request_id: btn.dataset.rejectReq, p_accept: false });
          toast('Solicitação recusada.');
          await refreshRequests();
          State.searchResults = (await rpc('social_search_users', { p_query: State.searchQuery })) || [];
          renderFindTab($('socialViewContent'));
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  // --- SUB-ABA 3: SOLICITAÇÕES DE AMIZADE ---
  function renderRequestsTab(root) {
    const rec = State.requests.received || [];
    const sent = State.requests.sent || [];
    const statusLabels = { pending: 'Pendente', accepted: 'Aceita', rejected: 'Recusada', cancelled: 'Cancelada' };
    const pendingLabel = `${rec.length} ${rec.length === 1 ? 'pendente' : 'pendentes'}`;

    root.innerHTML = `
      <section class="soc-req-grid">
        <article class="card soc-req-col">
          <div class="soc-req-head">
            <div>
              <span class="eyebrow">Recebidas</span>
              <h2>Solicitações Recebidas (${rec.length})</h2>
            </div>
            ${rec.length > 0 ? `<span class="soc-req-pill volt">${pendingLabel}</span>` : ''}
          </div>
          ${rec.length === 0
            ? `<div class="soc-req-empty">
                <span class="soc-req-empty-ico">
                  <span class="material-symbols-outlined" aria-hidden="true">mail</span>
                </span>
                <p>Nenhuma solicitação recebida pendente no momento.</p>
              </div>`
            : `<div class="soc-req-list">
                ${rec.map((r) => `
                  <div class="soc-req-card">
                    <div class="soc-req-user">
                      ${renderAvatar(r.avatar_url, r.display_name, 'soc-avatar-cyan-ring')}
                      <div class="soc-req-user-info">
                        <h3>${esc(r.display_name)}</h3>
                        <span class="soc-req-meta">@${esc(r.username)} · ${fmtTimeAgo(r.created_at)}</span>
                      </div>
                    </div>
                    <div class="soc-req-actions">
                      <button type="button" class="btn btn-primary soc-req-accept-btn" data-req-accept="${esc(r.id)}">
                        <span class="material-symbols-outlined" aria-hidden="true">check</span>
                        <span>Aceitar</span>
                      </button>
                      <button type="button" class="soc-req-reject-btn" data-req-reject="${esc(r.id)}">
                        <span class="material-symbols-outlined" aria-hidden="true">close</span>
                        <span>Rejeitar</span>
                      </button>
                    </div>
                  </div>
                `).join('')}
              </div>`
          }
        </article>

        <article class="card soc-req-col">
          <div class="soc-req-head">
            <div>
              <span class="eyebrow text-cyan">Enviadas</span>
              <h2>Solicitações Enviadas (${sent.length})</h2>
            </div>
          </div>
          ${sent.length === 0
            ? `<div class="soc-req-empty">
                <span class="soc-req-empty-ico">
                  <span class="material-symbols-outlined" aria-hidden="true">send</span>
                </span>
                <p>Você ainda não enviou solicitações recentes.</p>
              </div>`
            : `<div class="soc-req-list">
                ${sent.map((s) => `
                  <div class="soc-req-card">
                    <div class="soc-req-user">
                      ${renderAvatar(s.avatar_url, s.display_name, 'soc-avatar-cyan-ring')}
                      <div class="soc-req-user-info">
                        <h3>${esc(s.display_name)}</h3>
                        <div class="soc-req-meta-row">
                          <span class="soc-req-meta">@${esc(s.username)}</span>
                          <span class="soc-status-pill ${s.status === 'accepted' ? 'volt' : 'cyan'}">${statusLabels[s.status] || s.status}</span>
                        </div>
                      </div>
                    </div>
                    <div class="soc-req-actions">
                      ${s.status === 'pending'
                        ? `<button type="button" class="soc-req-reject-btn" data-req-cancel="${esc(s.id)}">
                            <span class="material-symbols-outlined" aria-hidden="true">close</span>
                            <span>Cancelar</span>
                          </button>`
                        : `<span class="soc-req-meta">${fmtTimeAgo(s.responded_at || s.created_at)}</span>`
                      }
                    </div>
                  </div>
                `).join('')}
              </div>`
          }
        </article>
      </section>
    `;

    root.querySelectorAll('[data-req-accept]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_respond_request', { p_request_id: btn.dataset.reqAccept, p_accept: true });
          toast('Amizade confirmada!');
          await Promise.all([refreshFriends(), refreshRequests(), refreshNotifications()]);
          render();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    root.querySelectorAll('[data-req-reject]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_respond_request', { p_request_id: btn.dataset.reqReject, p_accept: false });
          toast('Solicitação rejeitada.');
          await refreshRequests();
          render();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    root.querySelectorAll('[data-req-cancel]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_cancel_request', { p_request_id: btn.dataset.reqCancel });
          toast('Solicitação cancelada.');
          await refreshRequests();
          render();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  // --- SUB-ABA 4: MEUS AMIGOS + DASHBOARD DE EVOLUÇÃO INDIVIDUAL ---
  function renderFriendsTab(root) {
    if (State.selectedFriendId) {
      renderFriendDashboard(root);
      return;
    }

    const friends = State.friends || [];
    root.innerHTML = `
      <section class="card soc-friends-panel">
        <div class="soc-friends-head">
          <div>
            <span class="eyebrow">Sua rede</span>
            <h2>Meus amigos (${friends.length})</h2>
          </div>
          <div class="soc-friends-head-btns">
            <button type="button" class="soc-friends-sec-btn" id="socialFriendsPrivacyBtn">
              <span class="material-symbols-outlined text-cyan" aria-hidden="true">lock</span>
              <span>Minha privacidade</span>
            </button>
            <button type="button" class="btn btn-primary soc-friends-add-btn" id="socialFriendsAddBtn">
              <span class="material-symbols-outlined" aria-hidden="true">person_add</span>
              <span>Adicionar</span>
            </button>
          </div>
        </div>

        ${friends.length === 0
          ? `<div class="soc-req-empty">
              <span class="soc-req-empty-ico">
                <span class="material-symbols-outlined" aria-hidden="true">group</span>
              </span>
              <p>Você ainda não adicionou amigos.</p>
              <button type="button" class="btn btn-primary soc-friends-add-btn" id="socialEmptyFindBtn">
                <span class="material-symbols-outlined" aria-hidden="true">person_search</span>
                <span>Encontrar amigos</span>
              </button>
            </div>`
          : `<div class="soc-friends-grid">
              ${friends.map((f, idx) => {
                const avatarCls = idx % 2 === 0 ? 'soc-avatar-sm-ring' : 'soc-avatar-sm-ring cyan';
                const hasActivity = f.active_days_7d !== null && f.active_days_7d !== undefined;
                const actBadge = hasActivity
                  ? `<span class="soc-friend-act-pill volt">
                      <span class="material-symbols-outlined" aria-hidden="true">local_fire_department</span>
                      <span>${f.active_days_7d}d ativos (7d)</span>
                    </span>`
                  : `<span class="soc-friend-act-pill muted">
                      <span class="material-symbols-outlined" aria-hidden="true">lock</span>
                      <span>Atividade privada</span>
                    </span>`;
                return `
                  <article class="soc-friend-card">
                    <div class="soc-friend-top">
                      <div class="soc-friend-user">
                        ${renderAvatar(f.avatar_url, f.display_name, avatarCls)}
                        <div class="soc-friend-user-info">
                          <h3>${esc(f.display_name)}</h3>
                          <span class="soc-friend-handle">@${esc(f.username)}</span>
                        </div>
                      </div>
                      <div class="soc-friend-badges">
                        <span class="soc-find-goal-pill">${esc(GOAL_LABELS[f.fitness_goal] || f.fitness_goal)}</span>
                        ${actBadge}
                      </div>
                      ${f.bio ? `<p class="soc-friend-bio">${esc(f.bio)}</p>` : ''}
                    </div>
                    <div class="soc-friend-footer">
                      <div class="soc-friend-cta-row">
                        <button type="button" class="btn btn-primary soc-friend-cta-primary" data-view-friend="${esc(f.id)}">
                          <span class="material-symbols-outlined" aria-hidden="true">monitoring</span>
                          <span>Ver evolução</span>
                        </button>
                        <button type="button" class="soc-friend-cta-compare" data-compare-friend="${esc(f.id)}">
                          <span class="material-symbols-outlined text-cyan" aria-hidden="true">compare_arrows</span>
                          <span>Comparar</span>
                        </button>
                      </div>
                      <div class="soc-friend-danger-row">
                        <button type="button" class="soc-friend-link-remove" data-remove-friend="${esc(f.id)}" title="Remover amizade">Remover</button>
                        <button type="button" class="soc-friend-link-block" data-block-friend="${esc(f.id)}" title="Bloquear usuário">Bloquear</button>
                      </div>
                    </div>
                  </article>
                `;
              }).join('')}
            </div>`
        }
      </section>

      ${State.blocked.length > 0 ? `
        <section class="card soc-friends-panel soc-blocked-panel">
          <div class="soc-friends-head">
            <div>
              <span class="eyebrow soc-eyebrow-coral">Segurança</span>
              <h2>Usuários bloqueados (${State.blocked.length})</h2>
            </div>
          </div>
          <div class="soc-req-list">
            ${State.blocked.map((b) => `
              <div class="soc-req-card">
                <div class="soc-req-user">
                  ${renderAvatar(b.avatar_url, b.display_name, 'soc-avatar-cyan-ring')}
                  <div class="soc-req-user-info">
                    <h3>${esc(b.display_name)}</h3>
                    <span class="soc-req-meta">@${esc(b.username)}</span>
                  </div>
                </div>
                <button type="button" class="soc-friends-sec-btn" data-unblock-user="${esc(b.user_id)}">
                  <span class="material-symbols-outlined" aria-hidden="true">lock_open</span>
                  <span>Desbloquear</span>
                </button>
              </div>
            `).join('')}
          </div>
        </section>
      ` : ''}
    `;

    $('socialFriendsPrivacyBtn')?.addEventListener('click', openPrivacyModal);
    $('socialFriendsAddBtn')?.addEventListener('click', () => switchTab('find'));
    $('socialEmptyFindBtn')?.addEventListener('click', () => switchTab('find'));

    root.querySelectorAll('[data-view-friend]').forEach((btn) => {
      btn.addEventListener('click', () => openFriendEvolution(btn.dataset.viewFriend, 30));
    });
    root.querySelectorAll('[data-compare-friend]').forEach((btn) => {
      btn.addEventListener('click', () => {
        State.compareFriendId = btn.dataset.compareFriend;
        switchTab('compare');
      });
    });
    root.querySelectorAll('[data-remove-friend]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remover esta amizade? O acesso aos dados compartilhados será encerrado imediatamente.')) return;
        try {
          await rpc('social_remove_friend', { p_friend_id: btn.dataset.removeFriend });
          toast('Amizade removida.');
          await refreshFriends();
          render();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    root.querySelectorAll('[data-block-friend]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Bloquear este usuário? Ele perderá acesso imediato e não poderá enviar novas solicitações ou interações.')) return;
        try {
          await rpc('social_block_user', { p_target_id: btn.dataset.blockFriend });
          toast('Usuário bloqueado.');
          await Promise.all([refreshFriends(), refreshBlocked(), refreshRequests()]);
          render();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    root.querySelectorAll('[data-unblock-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_unblock_user', { p_target_id: btn.dataset.unblockUser });
          toast('Usuário desbloqueado.');
          await refreshBlocked();
          render();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  async function openFriendEvolution(friendId, days = 30) {
    State.selectedFriendId = friendId;
    State.friendStatsDays = days;
    State.friendStats = null;
    State.activeTab = 'friends';
    render();
    try {
      State.friendStats = await rpc('social_get_friend_stats', { p_friend_id: friendId, p_days: days });
      render();
    } catch (err) {
      toast(err.message, 'error');
      State.selectedFriendId = null;
      render();
    }
  }

  function renderFriendDashboard(root) {
    if (!State.friendStats) {
      root.innerHTML = `<section class="card soc-fdash-card"><p class="muted small">Carregando evolução do amigo...</p></section>`;
      return;
    }

    const d = State.friendStats;
    const p = d.profile;
    const perms = d.permissions || {};

    const reactMeta = {
      like: { icon: 'thumb_up', cls: 'volt' },
      fire: { icon: 'local_fire_department', cls: 'coral' },
      strength: { icon: 'fitness_center', cls: 'cyan' },
      congrats: { icon: 'celebration', cls: 'violet' }
    };

    const lockedBox = (label) => `
      <div class="soc-req-empty soc-fdash-locked">
        <span class="soc-req-empty-ico">
          <span class="material-symbols-outlined" aria-hidden="true">lock</span>
        </span>
        <p>${esc(p.display_name)} optou por não compartilhar <strong>${esc(label)}</strong>.</p>
      </div>
    `;

    root.innerHTML = `
      <div class="soc-fdash-stack">
        <!-- Cabeçalho do Amigo + Reações + Incentivos -->
        <section class="card soc-fdash-card">
          <div class="soc-fdash-topbar">
            <button type="button" class="soc-fdash-back-btn" id="socialBackToFriendsBtn">
              <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
              <span>Voltar aos amigos</span>
            </button>
            <div class="soc-cmp-periods">
              ${[7, 30, 90].map((days) => `<button type="button" class="soc-cmp-period-btn ${State.friendStatsDays === days ? 'active' : ''}" data-fstats-days="${days}">${days} dias</button>`).join('')}
            </div>
          </div>

          <div class="soc-fdash-user">
            ${renderAvatar(p.avatar_url, p.display_name, 'soc-avatar-md-ring')}
            <div class="soc-fdash-user-info">
              <h2>${esc(p.display_name)}</h2>
              <p class="soc-fdash-handle">@${esc(p.username)} · ${esc(GOAL_LABELS[p.fitness_goal] || p.fitness_goal)}</p>
              ${p.bio ? `<p class="soc-fdash-bio">${esc(p.bio)}</p>` : ''}
            </div>
          </div>

          <div class="soc-fdash-reacts">
            ${REACTIONS.map((r) => {
              const rm = reactMeta[r.type] || { icon: 'thumb_up', cls: 'volt' };
              return `
                <button type="button" class="soc-fdash-react-btn ${rm.cls}" data-send-react="${r.type}">
                  <span class="material-symbols-outlined" aria-hidden="true">${rm.icon}</span>
                  <span>${esc(r.label)}</span>
                </button>
              `;
            }).join('')}
          </div>

          <div class="soc-fdash-encourage">
            <label for="socialEncourageSelect" class="sr-only">Mensagem de incentivo</label>
            <select id="socialEncourageSelect" class="soc-ch-input">
              ${ENCOURAGEMENTS.map((m) => `<option value="${m.key}">${esc(m.label)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-primary soc-fdash-enc-btn" id="socialSendEncourageBtn">
              <span class="material-symbols-outlined" aria-hidden="true">chat_bubble</span>
              <span>Enviar incentivo</span>
            </button>
            <button type="button" class="soc-friends-sec-btn soc-fdash-cmp-btn" id="socialDashCompareBtn">
              <span class="material-symbols-outlined text-cyan" aria-hidden="true">compare_arrows</span>
              <span>Comparar</span>
            </button>
          </div>
        </section>

        <!-- 1. EVOLUÇÃO CORPORAL -->
        <section class="card soc-fdash-card">
          <header class="soc-fdash-sec-head">
            <span class="eyebrow">Evolução Corporal</span>
            <h3>Peso &amp; Composição</h3>
          </header>
          ${!perms.body || !d.body ? lockedBox('Evolução corporal') : `
            <div class="soc-fdash-kpi-grid">
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Peso atual</span>
                <span class="soc-fdash-kpi-val">${d.body.currentWeight !== null ? fmtNum(d.body.currentWeight) + ' kg' : 'Sem registro'}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Variação 7d</span>
                <span class="soc-fdash-kpi-val">${fmtDelta(d.body.weightDelta7d)}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Variação 30d</span>
                <span class="soc-fdash-kpi-val volt">${fmtDelta(d.body.weightDelta30d)}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">% Gordura</span>
                <span class="soc-fdash-kpi-val cyan">${d.body.bodyFatPct !== null ? fmtNum(d.body.bodyFatPct) + '%' : 'Sem registro'}</span>
              </div>
            </div>
            ${(d.body.weightSeries || []).length >= 2
              ? `<div class="soc-cmp-chart-card"><div class="soc-fdash-chart-box"><canvas id="socialFriendWeightChart"></canvas></div></div>`
              : `<p class="soc-ch-hint">Sem registros suficientes de peso neste período para gerar gráfico.</p>`
            }
          `}
        </section>

        <!-- 2. INDICADORES NUTRICIONAIS -->
        <section class="card soc-fdash-card">
          <header class="soc-fdash-sec-head">
            <span class="eyebrow">Indicadores Nutricionais</span>
            <h3>Médias &amp; Aderência (${d.periodDays}d)</h3>
          </header>
          ${!perms.nutrition || !d.nutrition ? lockedBox('Alimentação') : `
            <div class="soc-fdash-kpi-grid">
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Média calórica</span>
                <span class="soc-fdash-kpi-val">${d.nutrition.avgCalories !== null ? fmtNum(d.nutrition.avgCalories, 0) + ' kcal' : 'Sem registro'}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Média proteínas</span>
                <span class="soc-fdash-kpi-val cyan">${d.nutrition.avgProtein !== null ? fmtNum(d.nutrition.avgProtein, 1) + ' g' : 'Sem registro'}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Dias na meta prot.</span>
                <span class="soc-fdash-kpi-val">${d.nutrition.daysLogged > 0 ? d.nutrition.daysHitProtein + ' / ' + d.nutrition.daysLogged : 'Sem registro'}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Aderência</span>
                <span class="soc-fdash-kpi-val volt">${d.nutrition.adherencePct !== null ? fmtNum(d.nutrition.adherencePct, 0) + '%' : 'Sem registro'}</span>
              </div>
            </div>
          `}
        </section>

        <!-- 3. TREINAMENTO -->
        <section class="card soc-fdash-card">
          <header class="soc-fdash-sec-head">
            <span class="eyebrow">Treinamento</span>
            <h3>Frequência &amp; Cargas (${d.periodDays}d)</h3>
          </header>
          ${!perms.training || !d.training ? lockedBox('Treinamento') : `
            <div class="soc-fdash-kpi-grid">
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Treinos totais</span>
                <span class="soc-fdash-kpi-val">${d.training.totalWorkouts}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Musculação</span>
                <span class="soc-fdash-kpi-val">${d.training.strengthSessions}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Cardio</span>
                <span class="soc-fdash-kpi-val cyan">${d.training.cardioSessions}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Frequência semanal</span>
                <span class="soc-fdash-kpi-val volt">${fmtNum(d.training.weeklyFrequency, 1)}x/sem</span>
              </div>
            </div>
            ${(d.training.topLoads || []).length > 0 ? `
              <div class="soc-fdash-loads-wrap">
                <span class="soc-fdash-loads-title">Principais cargas registradas</span>
                <div class="soc-fdash-loads">
                  ${d.training.topLoads.map((l) => {
                    const deltaNum = Number(l.deltaKg) || 0;
                    const deltaCls = deltaNum > 0 ? 'volt' : 'coral';
                    return `
                      <div class="soc-fdash-load-row">
                        <span class="soc-fdash-load-name">${esc(l.exercise)}</span>
                        <span class="soc-fdash-load-val">${fmtNum(l.bestKg, 1)} kg${deltaNum !== 0 ? ` <span class="soc-fdash-load-delta ${deltaCls}">(${fmtDelta(deltaNum)})</span>` : ''}</span>
                      </div>
                    `;
                  }).join('')}
                </div>
              </div>
            ` : ''}
          `}
        </section>

        <!-- 4. CONSISTÊNCIA -->
        <section class="card soc-fdash-card">
          <header class="soc-fdash-sec-head">
            <span class="eyebrow">Consistência</span>
            <h3>Disciplina &amp; Sequência</h3>
          </header>
          ${!perms.consistency || !d.consistency ? lockedBox('Consistência') : `
            <div class="soc-fdash-kpi-grid">
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Sequência ativa</span>
                <span class="soc-fdash-kpi-val volt streak">
                  <span class="material-symbols-outlined" aria-hidden="true">local_fire_department</span>
                  <span>${d.consistency.activeStreakDays} dias</span>
                </span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Dias c/ registro</span>
                <span class="soc-fdash-kpi-val">${d.consistency.daysWithFoodLog} / ${d.periodDays}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Dias de treino</span>
                <span class="soc-fdash-kpi-val">${d.consistency.daysWithWorkout}</span>
              </div>
              <div class="soc-fdash-kpi">
                <span class="soc-fdash-kpi-lbl">Freq. registros</span>
                <span class="soc-fdash-kpi-val cyan">${fmtNum(d.consistency.loggingFrequencyPct, 0)}%</span>
              </div>
            </div>
          `}
        </section>
      </div>
    `;

    $('socialBackToFriendsBtn')?.addEventListener('click', () => {
      State.selectedFriendId = null;
      State.friendStats = null;
      render();
    });
    $('socialDashCompareBtn')?.addEventListener('click', () => {
      State.compareFriendId = p.id;
      State.selectedFriendId = null;
      switchTab('compare');
    });
    root.querySelectorAll('[data-fstats-days]').forEach((btn) => {
      btn.addEventListener('click', () => openFriendEvolution(p.id, Number(btn.dataset.fstatsDays)));
    });
    root.querySelectorAll('[data-send-react]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_send_interaction', {
            p_target_id: p.id,
            p_reaction_type: btn.dataset.sendReact,
            p_activity_ref: `dash_${new Date().toISOString().slice(0, 10)}`
          });
          toast('Reação enviada!');
        } catch (err) { toast(err.message, 'warn'); }
      });
    });
    $('socialSendEncourageBtn')?.addEventListener('click', async () => {
      const key = $('socialEncourageSelect')?.value;
      try {
        await rpc('social_send_interaction', {
          p_target_id: p.id,
          p_reaction_type: 'encouragement',
          p_message_key: key
        });
        toast('Incentivo enviado para ' + p.display_name + '!');
      } catch (err) { toast(err.message, 'warn'); }
    });

    // Render Chart.js weight curve (Performance Atlética — Volt)
    if (perms.body && d.body && (d.body.weightSeries || []).length >= 2 && global.Chart) {
      destroySocialChart('friendWeight');
      const canvas = $('socialFriendWeightChart');
      if (canvas) {
        const isDark = document.documentElement.dataset.theme !== 'light';
        const textColor = isDark ? '#94A3B8' : '#475569';
        const gridColor = isDark ? '#263042' : 'rgba(148,163,184,0.22)';
        const pointBorder = isDark ? '#1A2130' : '#FFFFFF';
        const ctx = canvas.getContext('2d');
        const grad = ctx ? ctx.createLinearGradient(0, 0, 0, 220) : null;
        if (grad) {
          grad.addColorStop(0, 'rgba(163, 230, 53, 0.28)');
          grad.addColorStop(1, 'rgba(163, 230, 53, 0.02)');
        }
        State.charts.friendWeight = new global.Chart(canvas, {
          type: 'line',
          data: {
            labels: d.body.weightSeries.map((pt) => fmtDateShort(pt.date).slice(0, 5)),
            datasets: [{
              label: 'Peso (kg)',
              data: d.body.weightSeries.map((pt) => pt.weight),
              borderColor: '#A3E635',
              backgroundColor: grad || 'rgba(163, 230, 53, 0.18)',
              borderWidth: 2.5,
              pointBackgroundColor: '#A3E635',
              pointBorderColor: pointBorder,
              pointBorderWidth: 1.5,
              pointRadius: 3.5,
              pointHoverRadius: 5,
              fill: true,
              tension: 0.22
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              x: {
                ticks: { color: textColor, maxTicksLimit: 8, font: { family: "'JetBrains Mono', monospace", size: 11 } },
                grid: { display: false }
              },
              y: {
                ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 11 } },
                grid: { color: gridColor }
              }
            }
          }
        });
      }
    }
  }

  // --- SUB-ABA 5: COMPARAÇÕES ---
  async function loadCompareData() {
    if (!State.compareFriendId || State.compareLoading) return;
    State.compareLoading = true;
    State.compareError = null;
    State.compareData = null;
    const bodyEl = $('socialCompareBody');
    if (bodyEl) {
      bodyEl.innerHTML = `<p class="muted small">Carregando comparação...</p>`;
    }
    try {
      State.compareData = await rpc('social_compare_friends', {
        p_friend_id: State.compareFriendId,
        p_days: State.compareDays
      });
    } catch (err) {
      State.compareError = err.message || 'Não foi possível carregar a comparação.';
      toast(State.compareError, 'error');
    } finally {
      State.compareLoading = false;
      if (State.activeTab === 'compare') render();
    }
  }

  function renderCompareTab(root) {
    const friends = State.friends || [];
    if (friends.length === 0) {
      root.innerHTML = `
        <section class="card soc-cmp-panel">
          <div class="soc-req-empty">
            <span class="soc-req-empty-ico">
              <span class="material-symbols-outlined" aria-hidden="true">compare_arrows</span>
            </span>
            <p>Adicione amigos para comparar consistência e evolução em períodos equivalentes.</p>
          </div>
        </section>
      `;
      return;
    }
    if (!State.compareFriendId || !friends.some((f) => f.id === State.compareFriendId)) {
      State.compareFriendId = friends[0].id;
    }

    const needsFetch = !State.compareLoading && !State.compareError && (
      !State.compareData ||
      State.compareData.friend?.profile?.id !== State.compareFriendId ||
      State.compareData.periodDays !== State.compareDays
    );

    let bodyHtml = `<p class="muted small">Carregando comparação...</p>`;
    if (State.compareError) {
      bodyHtml = `
        <div class="soc-req-empty">
          <span class="soc-req-empty-ico">
            <span class="material-symbols-outlined" aria-hidden="true">warning</span>
          </span>
          <p>${esc(State.compareError)}</p>
          <button type="button" class="soc-friends-sec-btn" id="socialRetryCompareBtn">
            <span class="material-symbols-outlined" aria-hidden="true">refresh</span>
            <span>Tentar novamente</span>
          </button>
        </div>
      `;
    } else if (State.compareData && !needsFetch) {
      bodyHtml = renderCompareBodyHtml(State.compareData);
    }

    root.innerHTML = `
      <section class="card soc-cmp-panel">
        <header class="soc-cmp-head">
          <div>
            <span class="eyebrow">Desempenho &amp; Consistência</span>
            <h2>Comparação entre Amigos</h2>
          </div>
          <div class="soc-cmp-controls">
            <label for="socialCompareFriendSelect" class="sr-only">Selecionar amigo para comparar</label>
            <select id="socialCompareFriendSelect" class="soc-cmp-select">
              ${friends.map((f) => `<option value="${esc(f.id)}" ${f.id === State.compareFriendId ? 'selected' : ''}>${esc(f.display_name)} (@${esc(f.username)})</option>`).join('')}
            </select>
            <div class="soc-cmp-periods">
              ${[7, 30, 90].map((d) => `<button type="button" class="soc-cmp-period-btn ${State.compareDays === d ? 'active' : ''}" data-cmp-days="${d}">${d}d</button>`).join('')}
            </div>
          </div>
        </header>
        <div id="socialCompareBody" class="soc-cmp-body">
          ${bodyHtml}
        </div>
      </section>
    `;

    $('socialCompareFriendSelect')?.addEventListener('change', (e) => {
      State.compareFriendId = e.target.value;
      State.compareError = null;
      loadCompareData();
    });
    root.querySelectorAll('[data-cmp-days]').forEach((btn) => {
      btn.addEventListener('click', () => {
        State.compareDays = Number(btn.dataset.cmpDays);
        State.compareError = null;
        loadCompareData();
      });
    });
    $('socialRetryCompareBtn')?.addEventListener('click', () => {
      State.compareError = null;
      loadCompareData();
    });

    if (needsFetch) {
      loadCompareData();
      return;
    }
    if (!State.compareData) return;

    // Gráfico comparativo de consistência (Chart.js — Performance Atlética)
    const c = State.compareData;
    const fp = c.friend.permissions || {};
    if ((fp.training || fp.consistency) && global.Chart) {
      destroySocialChart('compareChart');
      const canvas = $('socialCompareChart');
      if (canvas) {
        const isDark = document.documentElement.dataset.theme !== 'light';
        const textColor = isDark ? '#94A3B8' : '#475569';
        const legendColor = isDark ? '#F1F5F9' : '#0F172A';
        const gridColor = isDark ? '#263042' : 'rgba(148,163,184,0.22)';
        State.charts.compareChart = new global.Chart(canvas, {
          type: 'bar',
          data: {
            labels: ['Treinos', 'Cardio', 'Dias c/ registro', 'Sequência ativa'],
            datasets: [
              {
                label: c.me.profile.display_name,
                data: [
                  c.me.training.totalWorkouts || 0,
                  c.me.training.cardioSessions || 0,
                  c.me.consistency.daysWithFoodLog || 0,
                  c.me.consistency.activeStreakDays || 0
                ],
                backgroundColor: '#A3E635',
                borderRadius: 6,
                minBarLength: 4,
                maxBarThickness: 72
              },
              {
                label: c.friend.profile.display_name,
                data: [
                  fp.training ? (c.friend.training?.totalWorkouts || 0) : null,
                  fp.training ? (c.friend.training?.cardioSessions || 0) : null,
                  fp.consistency ? (c.friend.consistency?.daysWithFoodLog || 0) : null,
                  fp.consistency ? (c.friend.consistency?.activeStreakDays || 0) : null
                ],
                backgroundColor: '#22D3EE',
                borderRadius: 6,
                minBarLength: 4,
                maxBarThickness: 72
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: {
                position: 'top',
                labels: {
                  color: legendColor,
                  boxWidth: 16,
                  boxHeight: 10,
                  padding: 18,
                  font: { family: "'Inter', sans-serif", size: 12, weight: '500' }
                }
              }
            },
            scales: {
              x: {
                ticks: { color: textColor, font: { family: "'Inter', sans-serif", size: 12 } },
                grid: { color: gridColor, drawTicks: false }
              },
              y: {
                beginAtZero: true,
                ticks: { color: textColor, precision: 0, font: { family: "'JetBrains Mono', monospace", size: 11 } },
                grid: { color: gridColor }
              }
            }
          }
        });
      }
    }
  }

  function renderCompareBodyHtml(c) {
    const me = c.me;
    const fr = c.friend;
    const fp = fr.permissions || {};

    const isEmptyVal = (v) => v === 'Sem registro' || v === '—' || v === null || v === undefined;
    const renderVal = (val, side, allowed = true, streak = false) => {
      if (!allowed) {
        return `<span class="soc-cmp-val-private"><span class="material-symbols-outlined" aria-hidden="true">lock</span><span>Privado</span></span>`;
      }
      if (isEmptyVal(val)) {
        return `<span class="soc-cmp-val-muted">${esc(val === '—' ? 'Sem registro' : (val || 'Sem registro'))}</span>`;
      }
      if (streak) {
        return `<span class="soc-cmp-val-streak ${side}"><span class="material-symbols-outlined" aria-hidden="true">local_fire_department</span><span>${esc(val)}</span></span>`;
      }
      return `<span class="soc-cmp-val-num ${side}">${esc(val)}</span>`;
    };

    const row = (label, myVal, frVal, allowed, streak = false) => `
      <div class="soc-cmp-row">
        <div class="soc-cmp-cell left">${renderVal(myVal, 'me', true, streak)}</div>
        <div class="soc-cmp-cell center">${esc(label)}</div>
        <div class="soc-cmp-cell right">${renderVal(frVal, 'fr', allowed, streak)}</div>
      </div>
    `;

    const myDelta = c.periodDays === 7 ? me.body.weightDelta7d : (c.periodDays === 90 ? me.body.weightDelta90d : me.body.weightDelta30d);
    const frDelta = fr.body ? (c.periodDays === 7 ? fr.body.weightDelta7d : (c.periodDays === 90 ? fr.body.weightDelta90d : fr.body.weightDelta30d)) : null;

    return `
      ${c.goalsDifferent ? `
        <div class="soc-cmp-alert">
          <span class="material-symbols-outlined text-cyan" aria-hidden="true">info</span>
          <span><strong>Objetivos diferentes:</strong> Você está em <strong>${esc(GOAL_LABELS[me.profile.fitness_goal] || me.profile.fitness_goal)}</strong> e ${esc(fr.profile.display_name)} está em <strong>${esc(GOAL_LABELS[fr.profile.fitness_goal] || fr.profile.fitness_goal)}</strong>. Priorize consistência, frequência e cumprimento individual de metas em vez de peso absoluto.</span>
        </div>
      ` : ''}

      <div class="soc-cmp-h2h">
        <div class="soc-cmp-h2h-user left">
          ${renderAvatar(me.profile.avatar_url, me.profile.display_name, 'soc-avatar-xs-ring')}
          <span class="soc-cmp-h2h-name">${esc(me.profile.display_name)}</span>
        </div>
        <span class="soc-cmp-h2h-period">Últimos ${c.periodDays} dias</span>
        <div class="soc-cmp-h2h-user right">
          ${renderAvatar(fr.profile.avatar_url, fr.profile.display_name, 'soc-avatar-xs-ring cyan')}
          <span class="soc-cmp-h2h-name">${esc(fr.profile.display_name)}</span>
        </div>
      </div>

      <div class="soc-cmp-rows">
        ${row('Treinos realizados', `${me.training.totalWorkouts}`, `${fr.training?.totalWorkouts ?? 0}`, fp.training)}
        ${row('Sessões de cardio', `${me.training.cardioSessions}`, `${fr.training?.cardioSessions ?? 0}`, fp.training)}
        ${row('Frequência semanal', `${fmtNum(me.training.weeklyFrequency, 1)}x/sem`, `${fmtNum(fr.training?.weeklyFrequency, 1)}x/sem`, fp.training)}
        ${row('Dias c/ registro alimentar', `${me.consistency.daysWithFoodLog}d`, `${fr.consistency?.daysWithFoodLog ?? 0}d`, fp.consistency)}
        ${row('Sequência de dias ativos', `${me.consistency.activeStreakDays}d`, `${fr.consistency?.activeStreakDays ?? 0}d`, fp.consistency, true)}
        ${row('Aderência às metas', me.nutrition.adherencePct !== null ? `${fmtNum(me.nutrition.adherencePct, 0)}%` : 'Sem registro', fr.nutrition?.adherencePct !== null && fr.nutrition?.adherencePct !== undefined ? `${fmtNum(fr.nutrition.adherencePct, 0)}%` : 'Sem registro', fp.nutrition)}
        ${row(`Variação de peso (${c.periodDays}d)`, fmtDelta(myDelta), fmtDelta(frDelta), fp.body)}
        ${row('% Gordura corporal', me.body.bodyFatPct !== null ? `${fmtNum(me.body.bodyFatPct)}%` : 'Sem registro', fr.body?.bodyFatPct !== null && fr.body?.bodyFatPct !== undefined ? `${fmtNum(fr.body.bodyFatPct)}%` : 'Sem registro', fp.body)}
      </div>

      ${(fp.training || fp.consistency)
        ? `<div class="soc-cmp-chart-card"><div class="soc-cmp-chart-box"><canvas id="socialCompareChart"></canvas></div></div>`
        : `<div class="soc-req-empty"><span class="soc-req-empty-ico"><span class="material-symbols-outlined" aria-hidden="true">lock</span></span><p>Gráfico indisponível porque o amigo manteve Treinamento e Consistência privados.</p></div>`
      }
    `;
  }

  // --- SUB-ABA 6: DESAFIOS ENTRE AMIGOS ---
  function renderChallengesTab(root) {
    const list = State.challenges || [];
    const todayIso = getLocalISODate();
    const gym = State.myGym;
    const defaultTplIdx = 0;

    const tplGroupMeta = (groupRaw) => {
      const clean = String(groupRaw || '').replace(/📍/g, '').trim();
      const lower = clean.toLowerCase();
      if (lower.includes('academia')) return { label: clean, cls: 'coral', icon: 'location_on' };
      if (lower.includes('treinamento')) return { label: clean, cls: 'cyan', icon: null };
      if (lower.includes('nutricion')) return { label: clean, cls: 'volt', icon: null };
      return { label: clean, cls: 'violet', icon: null };
    };

    root.innerHTML = `
      <div class="soc-ch-stack">
        <!-- Seção 1: Check-in Verificado (Privado) — Minha Academia -->
        <section class="card soc-ch-panel" id="socialMyGymCard">
          <header class="soc-ch-head-row">
            <div class="soc-ch-head-title">
              <span class="eyebrow">Check-in Verificado (Privado)</span>
              <h2>
                <span class="material-symbols-outlined soc-ch-ico-coral" aria-hidden="true">location_on</span>
                <span>Minha Academia</span>
              </h2>
            </div>
            ${gym ? `
              <button type="button" class="soc-friends-sec-btn" id="toggleMyGymFormBtn">
                <span class="material-symbols-outlined" aria-hidden="true">${State.showGymForm ? 'close' : 'edit'}</span>
                <span>${State.showGymForm ? 'Fechar' : 'Alterar'}</span>
              </button>
            ` : ''}
          </header>

          ${gym && !State.showGymForm ? `
            <div class="soc-ch-gym-summary">
              <div class="soc-ch-gym-summary-info">
                <strong>${esc(gym.gym_name)}</strong>
                <span>Raio de validação: ${gym.radius_meters} m · Coordenadas privadas (só você vê).</span>
              </div>
              <span class="soc-ch-badge-gps">
                <span class="material-symbols-outlined" aria-hidden="true">verified</span>
                <span>GPS configurado</span>
              </span>
            </div>
          ` : `
            <p class="soc-ch-subcopy">
              Cadastre o local da sua academia para participar de desafios com check-in por GPS. Suas coordenadas ficam <strong>privadas</strong> — o servidor apenas confirma se você está dentro do raio.
            </p>
            <form id="socialMyGymForm" class="soc-ch-form">
              <div class="soc-ch-grid-2">
                <div class="soc-ch-field">
                  <label for="myGymName">Nome da academia *</label>
                  <input type="text" id="myGymName" class="soc-ch-input" required minlength="2" maxlength="100" placeholder="Ex.: Smart Fit Centro" value="${esc(gym?.gym_name || '')}" />
                </div>
                <div class="soc-ch-field">
                  <label for="myGymRadius">Raio de validação</label>
                  <select id="myGymRadius" class="soc-ch-input">
                    <option value="150" ${gym?.radius_meters === 150 ? 'selected' : ''}>150 metros</option>
                    <option value="200" ${!gym || gym?.radius_meters === 200 ? 'selected' : ''}>200 metros (recomendado)</option>
                    <option value="300" ${gym?.radius_meters === 300 ? 'selected' : ''}>300 metros</option>
                    <option value="500" ${gym?.radius_meters === 500 ? 'selected' : ''}>500 metros</option>
                  </select>
                </div>
              </div>
              <div class="soc-ch-field">
                <label for="myGymCoords">Localização (GPS atual ou link/coordenadas do Google Maps) *</label>
                <div class="soc-ch-gps-row">
                  <input type="text" id="myGymCoords" class="soc-ch-input mono" placeholder="Ex.: -23.550520, -46.633308 ou cole link do Maps" value="${gym ? `${gym.latitude}, ${gym.longitude}` : ''}" required />
                  <button type="button" class="soc-ch-gps-btn" id="captureMyGymGpsBtn">
                    <span class="material-symbols-outlined soc-ch-ico-coral" aria-hidden="true">my_location</span>
                    <span>Usar GPS atual</span>
                  </button>
                </div>
                <small class="soc-ch-hint">Dica: se estiver na academia agora, toque em "Usar GPS atual". Se estiver em casa, cole um link ou coordenadas do Google Maps.</small>
              </div>
              <div class="soc-ch-actions">
                <button type="submit" class="btn btn-primary soc-ch-primary-btn" id="saveMyGymBtn">
                  <span class="material-symbols-outlined" aria-hidden="true">save</span>
                  <span>Salvar Minha Academia</span>
                </button>
              </div>
            </form>
          `}
        </section>

        <!-- Seção 2: Modelos Rápidos e Formulário Criar Desafio -->
        <section class="card soc-ch-panel">
          <header class="soc-ch-head-title">
            <span class="eyebrow">Modelos Rápidos</span>
            <h2>Criar Desafio</h2>
          </header>

          <div class="soc-ch-tpl-grid">
            ${CHALLENGE_TEMPLATES.map((t, idx) => {
              const meta = tplGroupMeta(t.group);
              return `
                <button type="button" class="soc-ch-tpl-card ${idx === defaultTplIdx ? 'active' : ''}" data-ch-tpl="${idx}">
                  <span class="soc-ch-tpl-group ${meta.cls}">
                    ${meta.icon ? `<span class="material-symbols-outlined" aria-hidden="true">${meta.icon}</span>` : ''}
                    <span>${esc(meta.label)}</span>
                  </span>
                  <span class="soc-ch-tpl-title">${esc(t.title)}</span>
                </button>
              `;
            }).join('')}
          </div>

          <form id="socialCreateChallengeForm" class="soc-ch-form">
            <div class="soc-ch-grid-2">
              <div class="soc-ch-field">
                <label for="chTitle">Nome do desafio *</label>
                <input type="text" id="chTitle" class="soc-ch-input" required minlength="3" maxlength="100" value="${esc(CHALLENGE_TEMPLATES[defaultTplIdx].title)}" />
              </div>
              <div class="soc-ch-field">
                <label for="chType">Tipo mensurável *</label>
                <select id="chType" class="soc-ch-input">
                  <option value="gym_checkin_week">Check-ins na academia (GPS)</option>
                  <option value="weekly_workouts">Treinos na semana</option>
                  <option value="workouts_count">Treinos concluídos</option>
                  <option value="cardio_count">Sessões de cardio</option>
                  <option value="protein_days">Dias batendo meta de proteína</option>
                  <option value="food_streak">Dias consecutivos registrando dieta</option>
                  <option value="calorie_days">Dias cumprindo meta calórica</option>
                  <option value="activity_streak">Dias consecutivos ativos</option>
                  <option value="weekly_goals">Dias batendo metas completas</option>
                  <option value="routine_days">Dias com rotina ativa</option>
                </select>
              </div>
            </div>

            <div class="soc-ch-field">
              <label for="chDesc">Descrição</label>
              <input type="text" id="chDesc" class="soc-ch-input" maxlength="300" value="${esc(CHALLENGE_TEMPLATES[defaultTplIdx].desc)}" />
            </div>

            <div class="soc-ch-grid-3">
              <div class="soc-ch-field">
                <label for="chTarget">Meta numérica *</label>
                <input type="number" id="chTarget" class="soc-ch-input mono volt-val" min="1" max="365" required value="${CHALLENGE_TEMPLATES[defaultTplIdx].target}" />
              </div>
              <div class="soc-ch-field">
                <label for="chStart">Início *</label>
                <input type="date" id="chStart" class="soc-ch-input mono" required value="${todayIso}" min="${todayIso}" />
              </div>
              <div class="soc-ch-field">
                <label for="chDuration">Duração (dias) *</label>
                <input type="number" id="chDuration" class="soc-ch-input mono" min="1" max="180" required value="${CHALLENGE_TEMPLATES[defaultTplIdx].days}" />
              </div>
            </div>

            <!-- Opção de Check-in por Geolocalização -->
            <div class="soc-ch-geo-box">
              <label class="soc-ch-geo-toggle">
                <input type="checkbox" id="chRequireGeo" checked />
                <span class="material-symbols-outlined soc-ch-ico-coral" aria-hidden="true">location_on</span>
                <span>Exigir check-in por geolocalização (Academia)</span>
              </label>
              <div id="chGeoOptions" class="soc-ch-geo-opts">
                <div class="soc-ch-grid-2">
                  <div class="soc-ch-field">
                    <label for="chGeoMode" class="muted-lbl">Validação do local</label>
                    <select id="chGeoMode" class="soc-ch-input dark">
                      <option value="own_gym">Cada amigo na sua academia cadastrada</option>
                      <option value="shared_gym">Mesma academia para todos</option>
                    </select>
                  </div>
                  <div class="soc-ch-field">
                    <label for="chGeoRadius" class="muted-lbl">Raio permitido</label>
                    <select id="chGeoRadius" class="soc-ch-input dark">
                      <option value="150">150 m</option>
                      <option value="200" selected>200 m (recomendado)</option>
                      <option value="300">300 m</option>
                      <option value="500">500 m</option>
                    </select>
                  </div>
                </div>
                <div id="chSharedGymFields" class="hidden soc-ch-shared-fields">
                  <div class="soc-ch-grid-2">
                    <div class="soc-ch-field">
                      <label for="chSharedGymName" class="muted-lbl">Nome da academia do desafio</label>
                      <input type="text" id="chSharedGymName" class="soc-ch-input dark" maxlength="100" placeholder="Ex.: Academia Ironberg" value="${esc(gym?.gym_name || '')}" />
                    </div>
                    <div class="soc-ch-field">
                      <label for="chSharedGymCoords" class="muted-lbl">Coordenadas (lat, lng)</label>
                      <div class="soc-ch-gps-row">
                        <input type="text" id="chSharedGymCoords" class="soc-ch-input dark mono" placeholder="-23.5505, -46.6333" value="${gym ? `${gym.latitude}, ${gym.longitude}` : ''}" />
                        <button type="button" class="soc-ch-gps-btn compact" id="captureChGymGpsBtn" title="Capturar GPS atual">
                          <span class="material-symbols-outlined soc-ch-ico-coral" aria-hidden="true">my_location</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            ${State.friends.length > 0 ? `
              <div class="soc-ch-field">
                <span class="soc-ch-invite-lbl">Convidar amigos (opcional)</span>
                <div class="soc-ch-invite-list">
                  ${State.friends.map((f) => `
                    <label class="soc-ch-invite-chip">
                      <input type="checkbox" name="chInvite" value="${esc(f.id)}" />
                      <span>${esc(f.display_name)}</span>
                    </label>
                  `).join('')}
                </div>
              </div>
            ` : `<p class="soc-ch-hint">Você pode criar um desafio individual agora ou adicionar amigos para convidá-los.</p>`}

            <p class="soc-ch-server-note">
              <span class="material-symbols-outlined text-cyan" aria-hidden="true">verified_user</span>
              <span>O progresso é validado automaticamente no servidor (check-ins por GPS são limitados a 1 por dia dentro do raio da academia).</span>
            </p>

            <div class="soc-ch-actions">
              <button type="submit" class="btn btn-primary soc-ch-primary-btn" id="chCreateBtn">
                <span class="material-symbols-outlined" aria-hidden="true">emoji_events</span>
                <span>Criar desafio</span>
              </button>
            </div>
          </form>
        </section>

        <!-- Seção 3: Seus Desafios -->
        <section class="card soc-ch-panel">
          <header class="soc-ch-head-title">
            <span class="eyebrow">Seus Desafios</span>
            <h2>Ativos, Convites e Histórico (${list.length})</h2>
          </header>
          ${list.length === 0
            ? `<div class="soc-req-empty">
                <span class="soc-req-empty-ico">
                  <span class="material-symbols-outlined" aria-hidden="true">emoji_events</span>
                </span>
                <p>Você ainda não participa de nenhum desafio. Escolha um modelo acima para começar!</p>
              </div>`
            : `<div class="soc-ch-list">
                ${list.map((c) => renderChallengeCardHtml(c)).join('')}
              </div>`
          }
        </section>
      </div>
    `;

    // Handlers: Minha Academia
    $('toggleMyGymFormBtn')?.addEventListener('click', () => {
      State.showGymForm = !State.showGymForm;
      render();
    });

    $('captureMyGymGpsBtn')?.addEventListener('click', async () => {
      const btn = $('captureMyGymGpsBtn');
      const prev = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span class="material-symbols-outlined text-cyan" aria-hidden="true">satellite_alt</span><span>Buscando GPS...</span>`;
      try {
        const pos = await requestCurrentGpsPosition();
        $('myGymCoords').value = `${pos.latitude}, ${pos.longitude}`;
        toast(`📍 Localização capturada (precisão ~${pos.accuracy} m)!`);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.innerHTML = prev;
      }
    });

    $('socialMyGymForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('saveMyGymBtn');
      const coords = parseCoordsFromText($('myGymCoords')?.value);
      if (!coords) {
        toast('Informe coordenadas válidas ou clique em "Usar GPS atual".', 'error');
        return;
      }
      btn.disabled = true;
      try {
        State.myGym = await rpc('social_save_my_gym', {
          p_gym_name: $('myGymName').value.trim(),
          p_latitude: coords.latitude,
          p_longitude: coords.longitude,
          p_radius_meters: Number($('myGymRadius').value) || 200
        });
        State.showGymForm = false;
        toast('📍 Minha Academia salva com sucesso!');
        render();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });

    // Toggle campos de GPS no formulário de criar desafio
    const syncGeoUi = () => {
      const req = Boolean($('chRequireGeo')?.checked);
      $('chGeoOptions')?.classList.toggle('hidden', !req);
      const isShared = $('chGeoMode')?.value === 'shared_gym';
      $('chSharedGymFields')?.classList.toggle('hidden', !req || !isShared);
    };
    $('chRequireGeo')?.addEventListener('change', syncGeoUi);
    $('chGeoMode')?.addEventListener('change', syncGeoUi);
    $('chType')?.addEventListener('change', () => {
      if ($('chType').value === 'gym_checkin_week' && $('chRequireGeo')) {
        $('chRequireGeo').checked = true;
      }
      syncGeoUi();
    });
    syncGeoUi();

    $('captureChGymGpsBtn')?.addEventListener('click', async () => {
      const btn = $('captureChGymGpsBtn');
      btn.disabled = true;
      try {
        const pos = await requestCurrentGpsPosition();
        $('chSharedGymCoords').value = `${pos.latitude}, ${pos.longitude}`;
        toast(`📍 GPS da academia capturado (~${pos.accuracy} m)!`);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    root.querySelectorAll('[data-ch-tpl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tpl = CHALLENGE_TEMPLATES[Number(btn.dataset.chTpl)];
        if (!tpl) return;
        root.querySelectorAll('[data-ch-tpl]').forEach((el) => el.classList.remove('active'));
        btn.classList.add('active');
        $('chTitle').value = tpl.title;
        $('chType').value = tpl.type;
        $('chDesc').value = tpl.desc;
        $('chTarget').value = tpl.target;
        $('chDuration').value = tpl.days;
        if ($('chRequireGeo')) {
          $('chRequireGeo').checked = Boolean(tpl.geo);
          syncGeoUi();
        }
      });
    });

    $('socialCreateChallengeForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('chCreateBtn');
      const requireGeo = Boolean($('chRequireGeo')?.checked) || $('chType').value === 'gym_checkin_week';
      const geoMode = $('chGeoMode')?.value || 'own_gym';
      const geoRadius = Number($('chGeoRadius')?.value) || 200;
      let sharedCoords = null;
      if (requireGeo && geoMode === 'shared_gym') {
        sharedCoords = parseCoordsFromText($('chSharedGymCoords')?.value);
        if (!sharedCoords) {
          toast('Informe ou capture as coordenadas da academia compartilhada.', 'error');
          return;
        }
      }

      btn.disabled = true;
      try {
        const startStr = $('chStart').value;
        const dur = Math.max(1, Number($('chDuration').value) || 7);
        const startDt = new Date(`${startStr}T12:00:00`);
        startDt.setDate(startDt.getDate() + dur - 1);
        const endStr = startDt.toISOString().slice(0, 10);
        const invitees = Array.from(root.querySelectorAll('input[name="chInvite"]:checked')).map((el) => el.value);

        await rpc('social_create_challenge', {
          p_title: $('chTitle').value.trim(),
          p_description: $('chDesc').value.trim(),
          p_challenge_type: $('chType').value,
          p_target_value: Number($('chTarget').value),
          p_start_date: startStr,
          p_end_date: endStr,
          p_invite_user_ids: invitees,
          p_require_geo_checkin: requireGeo,
          p_geo_mode: geoMode,
          p_geo_gym_name: requireGeo && geoMode === 'shared_gym' ? ($('chSharedGymName')?.value.trim() || null) : null,
          p_geo_latitude: sharedCoords ? sharedCoords.latitude : null,
          p_geo_longitude: sharedCoords ? sharedCoords.longitude : null,
          p_geo_radius_meters: geoRadius
        });
        toast(requireGeo ? '🏆 Desafio com check-in GPS criado!' : 'Desafio criado com sucesso!');
        await refreshChallenges();
        render();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });

    // Handler: Fazer Check-in por GPS no desafio
    root.querySelectorAll('[data-ch-geo-checkin]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const chId = btn.dataset.chGeoCheckin;
        const prev = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = `<span class="material-symbols-outlined" aria-hidden="true">satellite_alt</span><span>Validando GPS...</span>`;
        try {
          const pos = await requestCurrentGpsPosition();
          const res = await rpc('social_challenge_geo_checkin', {
            p_challenge_id: chId,
            p_latitude: pos.latitude,
            p_longitude: pos.longitude,
            p_accuracy_meters: pos.accuracy,
            p_local_date: getLocalISODate()
          });
          toast(`📍 Check-in verificado em ${res.gym_name} (${res.distance_meters} m)! Progresso: ${res.progress}/${res.target_value}`);
          await refreshChallenges();
          render();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
          btn.innerHTML = prev;
        }
      });
    });

    root.querySelectorAll('[data-ch-accept]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_respond_challenge', { p_challenge_id: btn.dataset.chAccept, p_accept: true });
          toast('Você entrou no desafio!');
          await refreshChallenges();
          render();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    root.querySelectorAll('[data-ch-reject]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await rpc('social_respond_challenge', { p_challenge_id: btn.dataset.chReject, p_accept: false });
          toast('Convite recusado.');
          await refreshChallenges();
          render();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    root.querySelectorAll('[data-ch-cancel]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Cancelar este desafio para todos os participantes?')) return;
        try {
          await rpc('social_cancel_challenge', { p_challenge_id: btn.dataset.chCancel });
          toast('Desafio cancelado.');
          await refreshChallenges();
          render();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    root.querySelectorAll('[data-ch-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const isCreator = btn.dataset.chCreator === '1';
        const msg = isCreator
          ? 'Excluir este desafio permanentemente? Ele será removido da lista e do histórico de todos os participantes.'
          : 'Remover este desafio da sua lista e do seu histórico?';
        if (!confirm(msg)) return;
        btn.disabled = true;
        try {
          const res = await rpc('social_delete_challenge', { p_challenge_id: btn.dataset.chDelete });
          toast(res?.action === 'deleted' ? 'Desafio excluído permanentemente.' : 'Desafio removido da sua lista.');
          await refreshChallenges();
          render();
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      });
    });
  }

  function renderChallengeCardHtml(c) {
    const uid = getUser()?.id;
    const isCreator = c.creator_id === uid;
    const statusMap = { active: 'Ativo', completed: 'Concluído', cancelled: 'Cancelado' };
    const statusCls = c.status === 'active' ? 'active' : (c.status === 'cancelled' ? 'cancelled' : 'completed');
    const myPct = Math.min(100, Math.round(((Number(c.my_progress) || 0) / Math.max(1, Number(c.target_value))) * 100));
    const isGeo = Boolean(c.require_geo_checkin);
    const geoLabel = c.geo_mode === 'shared_gym'
      ? `${c.geo_gym_name || 'Academia do desafio'} · raio ${c.geo_radius_meters || 200} m`
      : `Academia própria · raio ${c.geo_radius_meters || 200} m`;
    const recentCheckins = Array.isArray(c.recent_checkins) ? c.recent_checkins : [];
    const participants = Array.isArray(c.participants) ? c.participants : [];

    return `
      <article class="soc-ch-card" data-challenge-id="${esc(c.id)}">
        <div class="soc-ch-card-head">
          <div>
            <h3>
              <span class="material-symbols-outlined soc-ch-ico-volt" aria-hidden="true">emoji_events</span>
              <span>${esc(c.title)}</span>
            </h3>
            <p class="soc-ch-card-dates">${fmtDateShort(c.start_date)} até ${fmtDateShort(c.end_date)} · ${c.status === 'active' ? `${c.days_remaining}d restantes` : (statusMap[c.status] || c.status)}</p>
          </div>
          <div class="soc-ch-card-pills">
            ${isGeo ? `
              <span class="soc-ch-badge-gps" title="${esc(geoLabel)}">
                <span class="material-symbols-outlined" aria-hidden="true">location_on</span>
                <span>GPS</span>
              </span>
            ` : ''}
            <span class="soc-ch-badge-status ${statusCls}">${statusMap[c.status] || c.status}</span>
          </div>
        </div>

        ${(c.description || isGeo) ? `
          <div class="soc-ch-card-desc">
            ${c.description ? `<p>${esc(c.description)}</p>` : ''}
            ${isGeo ? `
              <p class="soc-ch-card-geo">
                <span class="material-symbols-outlined soc-ch-ico-coral" aria-hidden="true">location_on</span>
                <span>Check-in por geolocalização: ${esc(geoLabel)}</span>
              </p>
            ` : ''}
          </div>
        ` : ''}

        ${c.my_status === 'invited' && c.status === 'active' ? `
          <div class="soc-ch-invite-bar">
            <span>Você foi convidado para este desafio!</span>
            <div class="soc-req-actions">
              <button type="button" class="btn btn-primary soc-req-accept-btn" data-ch-accept="${esc(c.id)}">
                <span class="material-symbols-outlined" aria-hidden="true">check</span>
                <span>Aceitar</span>
              </button>
              <button type="button" class="soc-req-reject-btn" data-ch-reject="${esc(c.id)}">
                <span class="material-symbols-outlined" aria-hidden="true">close</span>
                <span>Recusar</span>
              </button>
            </div>
          </div>
        ` : `
          <div class="soc-ch-progress">
            <div class="soc-ch-progress-head">
              <span>Seu progresso</span>
              <span class="soc-ch-progress-val ${myPct >= 100 ? 'done' : ''}">${fmtNum(c.my_progress, 0)} / ${c.target_value} (${myPct}%)</span>
            </div>
            <div class="soc-ch-bar-track"><div class="soc-ch-bar-fill volt" style="width:${myPct}%;"></div></div>
          </div>
          ${isGeo && c.status === 'active' ? `
            <div class="soc-ch-checkin-bar">
              ${c.checked_in_today
                ? `<span class="soc-status-pill volt">
                    <span class="material-symbols-outlined" aria-hidden="true">check_circle</span>
                    <span>Check-in na academia verificado hoje!</span>
                  </span>`
                : `<button type="button" class="btn btn-primary soc-ch-primary-btn" data-ch-geo-checkin="${esc(c.id)}">
                    <span class="material-symbols-outlined" aria-hidden="true">location_on</span>
                    <span>Fazer Check-in na Academia (GPS)</span>
                  </button>`
              }
            </div>
          ` : ''}
        `}

        ${participants.length > 0 ? `
          <div class="soc-ch-participants">
            <span class="soc-ch-part-title">Participantes (${participants.length}):</span>
            ${participants.map((pt, idx) => {
              const isMe = pt.user_id === uid || (!pt.user_id && idx === 0);
              const tone = isMe ? 'volt' : 'cyan';
              return `
                <div class="soc-ch-part-row">
                  <div class="soc-ch-part-user">
                    ${renderAvatar(pt.avatar_url, pt.display_name, `soc-avatar-mini-ring ${tone}`)}
                    <span class="soc-ch-part-name">${esc(pt.display_name)}</span>
                    ${pt.status === 'invited' ? '<span class="soc-find-goal-pill">Convidado</span>' : ''}
                  </div>
                  <div class="soc-ch-part-meter">
                    <span class="soc-ch-mini-track"><span class="soc-ch-bar-fill ${tone}" style="width:${pt.pct || 0}%;"></span></span>
                    <span class="soc-ch-part-val">${fmtNum(pt.progress, 0)}/${c.target_value}</span>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : ''}

        ${isGeo && recentCheckins.length > 0 ? `
          <div class="soc-ch-geo-log">
            <span class="soc-ch-part-title">Últimos check-ins verificados:</span>
            ${recentCheckins.slice(0, 4).map((ck) => `
              <div class="soc-ch-geo-log-row">
                <span class="soc-ch-geo-log-who">
                  <span class="material-symbols-outlined soc-ch-ico-coral" aria-hidden="true">location_on</span>
                  <strong>${esc(ck.display_name)}</strong> · ${esc(ck.gym_name)}
                </span>
                <span class="soc-ch-geo-log-meta">${fmtDateShort(ck.checkin_date)} · ✓ ${ck.distance_meters} m</span>
              </div>
            `).join('')}
          </div>
        ` : ''}

        <div class="soc-ch-card-footer">
          ${isCreator && c.status === 'active' ? `
            <button type="button" class="soc-friend-link-block" data-ch-cancel="${esc(c.id)}">Cancelar desafio</button>
          ` : ''}
          <button type="button" class="soc-ch-delete-btn" data-ch-delete="${esc(c.id)}" data-ch-creator="${isCreator ? '1' : '0'}" title="${isCreator ? 'Excluir desafio permanentemente' : 'Remover desafio da sua lista'}">
            <span class="material-symbols-outlined" aria-hidden="true">delete</span>
            <span>${isCreator ? 'Excluir desafio' : 'Remover da lista'}</span>
          </button>
        </div>
      </article>
    `;
  }

  // =========================================================================
  // MODAIS: EDITAR PERFIL, PRIVACIDADE E NOTIFICAÇÕES
  // =========================================================================

  function openEditProfileModal() {
    const modal = $('socialModal');
    const body = $('socialModalBody');
    const title = $('socialModalTitle');
    if (!modal || !body || !State.profile) return;
    const p = State.profile;
    title.textContent = 'Editar Perfil Social';
    body.innerHTML = `
      <form id="socialEditForm" class="social-form">
        <div class="form-group">
          <label for="seDisplayName">Nome de exibição *</label>
          <input type="text" id="seDisplayName" class="input" required minlength="2" maxlength="60" value="${esc(p.display_name)}" />
        </div>
        <div class="form-group">
          <label for="seUsername">Username exclusivo *</label>
          <input type="text" id="seUsername" class="input" required minlength="3" maxlength="20" pattern="[a-z0-9_.]+" value="${esc(p.username)}" />
        </div>
        <div class="form-group">
          <label for="seGoal">Objetivo principal</label>
          <select id="seGoal" class="input">
            <option value="emagrecimento" ${p.fitness_goal === 'emagrecimento' ? 'selected' : ''}>Emagrecimento</option>
            <option value="hipertrofia" ${p.fitness_goal === 'hipertrofia' ? 'selected' : ''}>Hipertrofia</option>
            <option value="manutencao" ${p.fitness_goal === 'manutencao' ? 'selected' : ''}>Manutenção</option>
          </select>
        </div>
        <div class="form-group">
          <label for="seBio">Descrição</label>
          <input type="text" id="seBio" class="input" maxlength="180" value="${esc(p.bio || '')}" />
        </div>
        <div class="form-group">
          <label for="seAvatarFile">Trocar foto de perfil</label>
          <input type="file" id="seAvatarFile" class="input" accept="image/jpeg,image/png,image/webp" />
        </div>
        <label class="checkbox-row">
          <input type="checkbox" id="seSearchable" ${p.searchable ? 'checked' : ''} />
          <span>Aparecer na pesquisa de amigos</span>
        </label>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary" id="seSaveBtn">Salvar alterações</button>
          <button type="button" class="btn btn-secondary" id="seCancelBtn">Cancelar</button>
        </div>
      </form>
    `;
    modal.classList.remove('hidden');

    $('seCancelBtn')?.addEventListener('click', closeSocialModal);
    $('socialEditForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('seSaveBtn');
      btn.disabled = true;
      btn.textContent = 'Salvando...';
      try {
        let avatarUrl = null;
        const file = $('seAvatarFile')?.files?.[0];
        if (file) avatarUrl = await uploadAvatarFile(file);

        await rpc('social_upsert_profile', {
          p_username: $('seUsername').value.trim().toLowerCase(),
          p_display_name: $('seDisplayName').value.trim(),
          p_bio: $('seBio').value.trim(),
          p_fitness_goal: $('seGoal').value,
          p_avatar_url: avatarUrl,
          p_searchable: $('seSearchable').checked
        });
        toast('Perfil social atualizado!');
        closeSocialModal();
        await refreshProfile();
        render();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Salvar alterações';
      }
    });
  }

  function openPrivacyModal() {
    const modal = $('socialModal');
    const body = $('socialModalBody');
    const title = $('socialModalTitle');
    if (!modal || !body) return;
    title.textContent = 'Privacidade & Compartilhamento';

    body.innerHTML = `
      <p class="muted small" style="margin-bottom:12px;">
        Escolha individualmente o que seus <strong>amigos aceitos</strong> podem ver. O padrão de toda conta nova é <strong>Não compartilhar</strong>.
      </p>
      <div class="social-privacy-list">
        ${PRIVACY_META.map((cat) => `
          <label class="social-privacy-item">
            <div>
              <strong>${cat.icon} ${cat.title}</strong>
              <p class="muted small">${cat.desc}</p>
            </div>
            <input type="checkbox" class="social-toggle" data-priv-cat="${cat.key}" ${State.privacy[cat.key] ? 'checked' : ''} />
          </label>
        `).join('')}
      </div>
      <div class="social-never-shared-box">
        <strong>🛡️ Nunca compartilhado com ninguém:</strong>
        <span class="small muted">refeições detalhadas, alimentos individuais, e-mail, dados médicos, medicações, aplicações e anotações privadas.</span>
      </div>
    `;
    modal.classList.remove('hidden');

    body.querySelectorAll('[data-priv-cat]').forEach((cb) => {
      cb.addEventListener('change', async () => {
        const cat = cb.dataset.privCat;
        const enabled = cb.checked;
        try {
          State.privacy = await rpc('social_set_privacy', { p_category: cat, p_enabled: enabled });
          toast(enabled ? 'Compartilhamento ativado para amigos.' : 'Categoria definida como privada.');
          render();
        } catch (err) {
          cb.checked = !enabled;
          toast(err.message, 'error');
        }
      });
    });
  }

  function openNotificationsModal() {
    const modal = $('socialModal');
    const title = $('socialModalTitle');
    if (!modal || !title) return;
    if (!getUser()) {
      toast('Conecte sua conta na nuvem para ver notificações sociais.', 'warn');
      return;
    }
    State.notifFilter = State.notifFilter || 'all';
    title.textContent = 'Notificações Sociais';
    modal.classList.add('social-notif-mode');
    modal.classList.remove('hidden');
    renderNotificationsModalContent();
    refreshNotifications();
  }

  function getNotificationTargetLabel(n) {
    switch (n?.notification_type) {
      case 'friend_request': return 'Ver solicitação';
      case 'friend_accepted': return 'Ver perfil';
      case 'challenge_invite': return 'Abrir convite';
      case 'challenge_checkin':
      case 'challenge_ending': return 'Ver desafio';
      case 'encouragement': return 'Responder';
      case 'reaction': return 'Ver amigo';
      default: return 'Abrir';
    }
  }

  function getNotificationMeta(n) {
    const type = n?.notification_type || '';
    const isRead = Boolean(n?.read_at);
    if (type === 'reaction') {
      return { label: 'Reação', tone: 'volt', ctaTone: 'volt', isChallenge: false, group: 'friends' };
    }
    if (type === 'encouragement') {
      return { label: 'Incentivo', tone: isRead ? 'muted' : 'cyan', ctaTone: isRead ? 'volt' : 'cyan', isChallenge: false, group: 'friends' };
    }
    if (type === 'friend_accepted') {
      return { label: 'Amizade', tone: 'violet', ctaTone: 'volt', isChallenge: false, group: 'friends' };
    }
    if (type === 'friend_request') {
      return { label: 'Solicitação', tone: 'violet', avatarTone: 'volt', ctaTone: 'volt', isChallenge: false, group: 'friends' };
    }
    if (type === 'challenge_invite' || type === 'challenge_checkin' || type === 'challenge_ending') {
      return { label: 'Desafio', tone: 'coral', ctaTone: 'volt', isChallenge: true, group: 'challenges' };
    }
    return { label: 'Social', tone: 'muted', ctaTone: 'volt', isChallenge: false, group: 'friends' };
  }

  function extractNotifInitials(n) {
    const friend = n?.actor_id ? (State.friends || []).find((f) => f.id === n.actor_id) : null;
    const rawName = friend?.display_name || String(n?.message || '').split(/[:]|curtiu|aceitou|enviou|convidou/i)[0].trim();
    const parts = rawName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    if (parts.length === 1 && parts[0].length >= 2) return parts[0].slice(0, 2).toUpperCase();
    return 'NT';
  }

  async function handleNotificationClick(notifId) {
    const items = State.notifications?.items || [];
    const n = items.find((item) => item.id === notifId);
    if (!n) return;

    closeSocialModal();

    // Marca como lida em segundo plano se ainda não foi lida
    if (!n.read_at) {
      rpc('social_mark_notifications_read', { p_ids: [n.id] })
        .then(() => refreshNotifications())
        .catch(() => {});
    }

    // Garante que estamos na tela Social (mesmo se clicou no sininho estando no Dashboard)
    const socialView = $('view-social');
    if (socialView && !socialView.classList.contains('active')) {
      const navBtn = document.querySelector('.nav-item[data-view="social"]');
      if (navBtn) navBtn.click();
    }

    const type = n.notification_type;
    if (type === 'friend_request') {
      State.activeTab = 'requests';
      render();
      await refreshRequests();
      render();
      return;
    }

    if (type === 'challenge_invite' || type === 'challenge_ending' || type === 'challenge_checkin') {
      State.activeTab = 'challenges';
      render();
      await refreshChallenges();
      render();
      if (n.reference_id) {
        setTimeout(() => {
          const card = document.querySelector(`[data-challenge-id="${CSS.escape(n.reference_id)}"]`);
          if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.add('social-highlight-pulse');
            setTimeout(() => card.classList.remove('social-highlight-pulse'), 2400);
          }
        }, 80);
      }
      return;
    }

    if (type === 'friend_accepted' || type === 'encouragement' || type === 'reaction') {
      State.activeTab = 'friends';
      if (n.actor_id && State.friends.some((f) => f.id === n.actor_id)) {
        State.selectedFriendId = n.actor_id;
        State.friendStats = null;
        render();
        loadFriendStats(n.actor_id, State.friendPeriod);
      } else {
        State.selectedFriendId = null;
        render();
        await refreshFriends();
        if (n.actor_id && State.friends.some((f) => f.id === n.actor_id)) {
          State.selectedFriendId = n.actor_id;
          State.friendStats = null;
          render();
          loadFriendStats(n.actor_id, State.friendPeriod);
        } else {
          render();
        }
      }
      return;
    }

    State.activeTab = 'overview';
    render();
  }

  function renderNotificationsModalContent() {
    const modal = $('socialModal');
    const body = $('socialModalBody');
    const title = $('socialModalTitle');
    if (!modal || modal.classList.contains('hidden') || !body || title?.textContent !== 'Notificações Sociais') return;

    const allItems = getActiveNotifications();
    const unreadTotal = allItems.filter((i) => !i.read_at).length;
    const activeFilter = State.notifFilter || 'all';

    const filtered = allItems.filter((n) => {
      if (activeFilter === 'unread') return !n.read_at;
      if (activeFilter === 'friends') return getNotificationMeta(n).group === 'friends';
      if (activeFilter === 'challenges') return getNotificationMeta(n).group === 'challenges';
      return true;
    });

    const nowMs = Date.now();
    const todayIso = getLocalISODate();
    const isTodayNotif = (n) => {
      if (!n?.created_at) return false;
      const d = new Date(n.created_at);
      if (Number.isNaN(d.getTime())) return false;
      const localIso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return localIso === todayIso || (nowMs - d.getTime()) < (24 * 60 * 60 * 1000);
    };

    const todayItems = filtered.filter(isTodayNotif);
    const olderItems = filtered.filter((n) => !isTodayNotif(n));
    const todayUnread = todayItems.filter((n) => !n.read_at).length;

    const renderNotifCard = (n, isOlder) => {
      const meta = getNotificationMeta(n);
      const isUnread = !n.read_at;
      const avatarTone = meta.avatarTone || meta.tone;
      const avatarHtml = meta.isChallenge
        ? `<span class="snotif-avatar ${avatarTone}"><span class="material-symbols-outlined" aria-hidden="true">emoji_events</span></span>`
        : `<span class="snotif-avatar ${avatarTone}">${esc(extractNotifInitials(n))}</span>`;
      const pillClass = isOlder ? `snotif-tag-plain ${meta.tone}` : `snotif-tag-pill ${meta.tone}`;
      return `
        <article class="snotif-card ${isUnread ? 'unread' : 'read'} ${isOlder ? 'older' : ''}" data-notif-open="${esc(n.id)}" role="button" tabindex="0">
          ${avatarHtml}
          <div class="snotif-card-body">
            <div class="snotif-card-top">
              <span class="${pillClass}">${esc(meta.label)}</span>
              <span class="snotif-time">${esc(fmtTimeAgo(n.created_at))}</span>
            </div>
            <p class="snotif-msg">${esc(n.message)}</p>
            <span class="snotif-cta ${meta.ctaTone}">
              <span>${esc(getNotificationTargetLabel(n))}</span>
              <span class="material-symbols-outlined" aria-hidden="true">arrow_forward</span>
            </span>
          </div>
        </article>
      `;
    };

    body.innerHTML = `
      <div class="snotif-shell">
        <header class="snotif-header">
          <div>
            <span class="snotif-eyebrow">Central Social</span>
            <h2 class="snotif-title">Notificações</h2>
          </div>
          <div class="snotif-header-actions">
            ${allItems.length > 0 ? `
              <button type="button" class="snotif-readall-btn" id="socialMarkAllReadBtn">
                <span class="material-symbols-outlined" aria-hidden="true">done_all</span>
                <span>Ler todas</span>
              </button>
            ` : ''}
            <button type="button" class="snotif-close-btn" id="socialNotifCloseBtn" aria-label="Fechar">
              <span class="material-symbols-outlined" aria-hidden="true">close</span>
            </button>
          </div>
        </header>

        <div class="snotif-filters" role="tablist" aria-label="Filtrar notificações">
          <button type="button" class="snotif-filter-btn ${activeFilter === 'all' ? 'active' : ''}" data-notif-filter="all">Todas (${allItems.length})</button>
          <button type="button" class="snotif-filter-btn ${activeFilter === 'unread' ? 'active' : ''}" data-notif-filter="unread">Não lidas (${unreadTotal})</button>
          <button type="button" class="snotif-filter-btn ${activeFilter === 'friends' ? 'active' : ''}" data-notif-filter="friends">Amizades</button>
          <button type="button" class="snotif-filter-btn ${activeFilter === 'challenges' ? 'active' : ''}" data-notif-filter="challenges">Desafios</button>
        </div>

        <div class="snotif-scroll">
          ${filtered.length === 0
            ? `<div class="snotif-empty">
                <span class="material-symbols-outlined" aria-hidden="true">notifications_off</span>
                <p>Nenhuma notificação nesta categoria.</p>
              </div>`
            : `
              ${todayItems.length > 0 ? `
                <section class="snotif-group">
                  <span class="snotif-group-lbl volt">Hoje${todayUnread > 0 ? ` · ${todayUnread} não ${todayUnread === 1 ? 'lida' : 'lidas'}` : ''}</span>
                  <div class="snotif-list">${todayItems.map((n) => renderNotifCard(n, false)).join('')}</div>
                </section>
              ` : ''}
              ${olderItems.length > 0 ? `
                <section class="snotif-group">
                  <span class="snotif-group-lbl muted">Anteriores</span>
                  <div class="snotif-list">${olderItems.map((n) => renderNotifCard(n, true)).join('')}</div>
                </section>
              ` : ''}
            `
          }
        </div>
      </div>
    `;

    $('socialNotifCloseBtn')?.addEventListener('click', closeSocialModal);
    $('socialMarkAllReadBtn')?.addEventListener('click', async () => {
      try {
        await rpc('social_mark_notifications_read', { p_ids: null });
        await refreshNotifications();
      } catch (err) { toast(err.message, 'error'); }
    });
    body.querySelectorAll('[data-notif-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        State.notifFilter = btn.dataset.notifFilter || 'all';
        renderNotificationsModalContent();
      });
    });
    body.querySelectorAll('[data-notif-open]').forEach((el) => {
      const trigger = () => handleNotificationClick(el.dataset.notifOpen);
      el.addEventListener('click', trigger);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); trigger(); }
      });
    });
  }

  function closeSocialModal() {
    const modal = $('socialModal');
    if (!modal) return;
    modal.classList.add('hidden');
    modal.classList.remove('social-notif-mode');
  }

  function switchTab(tabId) {
    if (!State.isRestoringBack && State.activeTab && State.activeTab !== tabId) {
      State.tabHistory.push(State.activeTab);
      if (State.tabHistory.length > 20) State.tabHistory.shift();
    }
    State.activeTab = tabId;
    if (tabId !== 'friends') State.selectedFriendId = null;
    render();
  }

  function handleBack() {
    if (State.activeTab === 'friends' && State.selectedFriendId) {
      State.selectedFriendId = null;
      State.friendStats = null;
      render();
      return true;
    }
    if (State.showGymForm) {
      State.showGymForm = false;
      render();
      return true;
    }
    while (State.tabHistory.length > 0) {
      const prev = State.tabHistory.pop();
      if (prev && prev !== State.activeTab) {
        State.isRestoringBack = true;
        switchTab(prev);
        State.isRestoringBack = false;
        return true;
      }
    }
    if (State.activeTab !== 'overview') {
      State.isRestoringBack = true;
      switchTab('overview');
      State.isRestoringBack = false;
      return true;
    }
    return false;
  }

  // =========================================================================
  // INICIALIZAÇÃO
  // =========================================================================

  function bindStaticEvents() {
    $('socialSubTabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-social-tab]');
      if (btn) switchTab(btn.dataset.socialTab);
    });
    $('topbarNotifBtn')?.addEventListener('click', openNotificationsModal);
    $('socialModalCloseBtn')?.addEventListener('click', closeSocialModal);
    $('socialModal')?.addEventListener('click', (e) => {
      if (e.target === $('socialModal')) closeSocialModal();
    });
  }

  function init(options) {
    deps = { ...deps, ...(options || {}) };
    if (!State.initialized) {
      bindStaticEvents();
      State.initialized = true;
    }
    if (deps.Cloud && typeof deps.Cloud.subscribe === 'function') {
      deps.Cloud.subscribe((snap) => {
        if (snap.user && (snap.eventType === 'remote_applied' || snap.eventType === 'migrated_to_cloud' || snap.eventType === 'synced_new_account' || snap.status === 'synced')) {
          if (!State.profile && !State.loading) {
            refreshNotifications();
            refreshRequests();
            subscribeNotificationsRealtime();
          }
        } else if (!snap.user && snap.eventType === 'signed_out') {
          State.profile = null;
          State.friends = [];
          State.requests = { received: [], sent: [] };
          State.challenges = [];
          State.notifications = { unread_count: 0, items: [] };
          updateNotificationBadges();
          render();
        }
      });
    }
  }

  function onViewEnter() {
    refreshAll();
  }

  global.NutriSocial = {
    init,
    onViewEnter,
    refreshAll,
    refreshNotifications,
    switchTab,
    handleBack
  };
})(window);
