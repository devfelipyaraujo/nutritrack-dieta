/**
 * NutriTrack Pro — Gravador GPS ao Vivo (Estilo Strava Pro)
 * Recursos:
 *  - Serviço Nativo Android em 2º plano (NutriBgGps) + Fallback Web Geolocation + Wake Lock
 *  - Camadas de mapa gratuitas sem chave de API: Padrão (OSM Dark), Satélite (Esri), Terreno (OpenTopoMap), Heat (Destaque)
 *  - Cone direcional / Bússola em tempo real, inclinação 3D, Auto-Pause e avisos de voz por km
 *  - Tempo em movimento vs. tempo total, elevação máxima, geocodificação reversa (Cidade/Estado) e temperatura local
 *  - Replay animado da rota na tela de detalhes + opção de privacidade (ocultar início e fim)
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'nutritrack_active_gps_run_v1';
  const SETTINGS_KEY = 'nutritrack_gps_settings_v1';

  const MAP_LAYERS = {
    standard: {
      id: 'standard',
      label: 'Padrão',
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attr: '&copy; OpenStreetMap',
      darkFilter: true,
      lineColor: '#A3E635'
    },
    satellite: {
      id: 'satellite',
      label: 'Terra / Satélite',
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attr: '&copy; Esri',
      darkFilter: false,
      lineColor: '#A3E635'
    },
    terrain: {
      id: 'terrain',
      label: 'Terreno',
      url: 'https://tile.opentopomap.org/{z}/{x}/{y}.png',
      attr: '&copy; OpenTopoMap',
      darkFilter: false,
      lineColor: '#FB7185'
    },
    heat: {
      id: 'heat',
      label: 'Heat da atividade',
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attr: '&copy; OpenStreetMap',
      darkFilter: true,
      lineColor: '#22D3EE'
    }
  };

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        autoPause: Boolean(parsed.autoPause),
        voiceSplits: parsed.voiceSplits !== false,
        mapLayer: MAP_LAYERS[parsed.mapLayer] ? parsed.mapLayer : 'standard'
      };
    } catch {
      return { autoPause: false, voiceSplits: true, mapLayer: 'standard' };
    }
  }

  function saveSettings(partial) {
    const cur = { ...loadSettings(), ...(partial || {}) };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(cur)); } catch { /* ignore */ }
    return cur;
  }

  function toRad(deg) { return (deg * Math.PI) / 180; }
  function toDeg(rad) { return (rad * 180) / Math.PI; }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function computeBearingDeg(lat1, lng1, lat2, lng2) {
    const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
      Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  function headingToCardinal(deg) {
    if (!Number.isFinite(deg)) return 'N';
    const dirs = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'];
    return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
  }

  function formatPaceSec(secPerKm) {
    if (!Number.isFinite(secPerKm) || secPerKm <= 0 || secPerKm > 3600) return '—';
    const r = Math.round(secPerKm);
    const m = Math.floor(r / 60);
    const s = r % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function formatClock(totalSec) {
    const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function downsampleRoute(points, maxPoints = 280) {
    if (!Array.isArray(points) || points.length <= maxPoints) {
      return (points || []).map((p) => [Number(p[0].toFixed(5)), Number(p[1].toFixed(5))]);
    }
    const out = [];
    const step = (points.length - 1) / (maxPoints - 1);
    for (let i = 0; i < maxPoints; i++) {
      const idx = Math.round(i * step);
      const p = points[Math.min(points.length - 1, idx)];
      out.push([Number(p[0].toFixed(5)), Number(p[1].toFixed(5))]);
    }
    return out;
  }

  // Oculta ~180m do início e fim para privacidade residencial quando solicitado
  function trimRoutePrivacy(points, trimMeters = 180) {
    if (!Array.isArray(points) || points.length < 6) return points || [];
    let totalM = 0;
    const cum = [0];
    for (let i = 1; i < points.length; i++) {
      totalM += haversineMeters(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
      cum.push(totalM);
    }
    if (totalM < trimMeters * 2.5) return points;
    const trimmed = [];
    for (let i = 0; i < points.length; i++) {
      if (cum[i] >= trimMeters && cum[i] <= totalM - trimMeters) {
        trimmed.push(points[i]);
      }
    }
    return trimmed.length >= 2 ? trimmed : points;
  }

  function computeSplitsFromTrack(trackPoints) {
    if (!Array.isArray(trackPoints) || trackPoints.length < 2) return [];
    const splits = [];
    let cumDist = 0;
    let nextKm = 1000;
    let lastKmTimeMs = trackPoints[0].tMs || 0;
    let lastKmElev = 0;
    let cumElev = 0;

    for (let i = 1; i < trackPoints.length; i++) {
      const prev = trackPoints[i - 1];
      const cur = trackPoints[i];
      const d = haversineMeters(prev.lat, prev.lng, cur.lat, cur.lng);
      if (d < 0.5) continue;
      if (Number.isFinite(prev.ele) && Number.isFinite(cur.ele)) {
        const diff = cur.ele - prev.ele;
        if (diff >= 1.5 && diff < 50) cumElev += diff;
      }
      cumDist += d;

      while (cumDist >= nextKm) {
        const dtSec = Math.max(1, Math.round(((cur.tMs || 0) - lastKmTimeMs) / 1000));
        splits.push({
          km: Math.round(nextKm / 1000),
          splitSec: dtSec,
          pace: formatPaceSec(dtSec),
          elevGainM: Math.round(cumElev - lastKmElev)
        });
        lastKmTimeMs = cur.tMs || lastKmTimeMs;
        lastKmElev = cumElev;
        nextKm += 1000;
      }
    }
    return splits;
  }

  function parseGpxXml(xmlText) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(xmlText || ''), 'application/xml');
    if (doc.querySelector('parsererror')) {
      throw new Error('Arquivo GPX inválido ou corrompido.');
    }
    const trkpts = Array.from(doc.querySelectorAll('trkpt'));
    if (trkpts.length < 2) {
      throw new Error('O arquivo GPX não contém pontos de rota suficientes.');
    }

    const nameEl = doc.querySelector('trk > name, metadata > name');
    const title = nameEl ? nameEl.textContent.trim() : 'Corrida importada (GPX)';

    const pts = [];
    for (const el of trkpts) {
      const lat = Number(el.getAttribute('lat'));
      const lng = Number(el.getAttribute('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      const eleEl = el.querySelector('ele');
      const timeEl = el.querySelector('time');
      const ele = eleEl ? Number(eleEl.textContent) : null;
      const tMs = timeEl ? Date.parse(timeEl.textContent) : null;
      pts.push({ lat, lng, ele: Number.isFinite(ele) ? ele : null, tMs: Number.isFinite(tMs) ? tMs : null });
    }
    if (pts.length < 2) throw new Error('Nenhum ponto GPS válido encontrado no GPX.');

    let distM = 0;
    let elevGainM = 0;
    let maxEle = null;
    let lastValidEle = pts[0].ele;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i].ele !== null && (maxEle === null || pts[i].ele > maxEle)) maxEle = pts[i].ele;
      if (i === 0) continue;
      const d = haversineMeters(pts[i - 1].lat, pts[i - 1].lng, pts[i].lat, pts[i].lng);
      if (d > 0.5 && d < 500) distM += d;
      if (pts[i].ele !== null && lastValidEle !== null) {
        const diff = pts[i].ele - lastValidEle;
        if (diff >= 2 && diff < 60) {
          elevGainM += diff;
          lastValidEle = pts[i].ele;
        } else if (diff <= -2) {
          lastValidEle = pts[i].ele;
        }
      } else if (pts[i].ele !== null) {
        lastValidEle = pts[i].ele;
      }
    }

    const firstTime = pts.find((p) => p.tMs !== null)?.tMs || Date.now();
    const lastTime = [...pts].reverse().find((p) => p.tMs !== null)?.tMs || firstTime;
    const durationSec = Math.max(0, Math.round((lastTime - firstTime) / 1000));
    const distanceKm = Number((distM / 1000).toFixed(2));
    const pace = distanceKm > 0 && durationSec > 0 ? formatPaceSec(durationSec / distanceKm) : '';
    const dObj = new Date(firstTime);
    const date = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}-${String(dObj.getDate()).padStart(2, '0')}`;
    const time = `${String(dObj.getHours()).padStart(2, '0')}:${String(dObj.getMinutes()).padStart(2, '0')}`;

    const splits = pts[0].tMs !== null ? computeSplitsFromTrack(pts) : [];
    const routePoints = downsampleRoute(pts.map((p) => [p.lat, p.lng]), 280);

    return {
      title,
      date,
      time,
      distanceKm,
      durationSec,
      elapsedTotalSec: durationSec,
      durationText: formatClock(durationSec),
      pace,
      elevationGainM: Math.round(elevGainM),
      maxElevationM: maxEle !== null ? Math.round(maxEle) : null,
      splits,
      routePoints,
      source: 'gpx_import'
    };
  }

  function buildGpxXml(session) {
    const pts = Array.isArray(session.routePoints) ? session.routePoints : [];
    const safeTitle = String(session.title || 'Corrida NutriTrack').replace(/[<>&]/g, '');
    const startIso = `${session.date || new Date().toISOString().slice(0, 10)}T${session.time || '07:00'}:00Z`;
    const baseMs = Date.parse(startIso) || Date.now();
    const durMs = Math.max(1000, (Number(session.durationSec) || 0) * 1000);
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="NutriTrack Pro" xmlns="http://www.topografix.com/GPX/1/1">',
      `  <metadata><name>${safeTitle}</name><time>${new Date(baseMs).toISOString()}</time></metadata>`,
      '  <trk>',
      `    <name>${safeTitle}</name>`,
      '    <trkseg>'
    ];
    pts.forEach((p, idx) => {
      const frac = pts.length > 1 ? idx / (pts.length - 1) : 0;
      const t = new Date(baseMs + Math.round(frac * durMs)).toISOString();
      lines.push(`      <trkpt lat="${p[0]}" lon="${p[1]}"><time>${t}</time></trkpt>`);
    });
    lines.push('    </trkseg>', '  </trk>', '</gpx>');
    return lines.join('\n');
  }

  function speakSplitAnnouncement(km, paceText) {
    try {
      const cfg = loadSettings();
      if (!cfg.voiceSplits || !('speechSynthesis' in global)) return;
      const [m, s] = String(paceText || '').split(':');
      const paceSpoken = m && s ? `${Number(m)} minutos e ${Number(s)} segundos por quilômetro` : '';
      const text = `Quilômetro ${km} concluído. ${paceSpoken ? `Ritmo de ${paceSpoken}.` : ''}`;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'pt-BR';
      u.rate = 1.05;
      global.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }

  // Geocodificação reversa (Cidade, Estado) + Temperatura atual (Open-Meteo, gratuito e sem chave)
  async function fetchLocationAndWeather(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { locationName: '', weatherTempC: null };
    const result = { locationName: '', weatherTempC: null };
    const fetchWithTimeout = (url, ms = 4500) => {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
      return fetch(url, ctrl ? { signal: ctrl.signal } : {})
        .finally(() => { if (timer) clearTimeout(timer); });
    };

    await Promise.allSettled([
      fetchWithTimeout(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=10&addressdetails=1`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          const addr = data?.address || {};
          const city = addr.city || addr.town || addr.municipality || addr.village || '';
          const state = addr.state || '';
          if (city && state) result.locationName = `${city}, ${state}`;
          else if (city || state) result.locationName = city || state;
        }),
      fetchWithTimeout(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          const t = data?.current?.temperature_2m;
          if (Number.isFinite(Number(t))) result.weatherTempC = Math.round(Number(t));
        })
    ]);
    return result;
  }

  const State = {
    active: false,
    paused: false,
    autoPaused: false,
    modality: 'corrida_ar_livre',
    startedAtMs: null,
    pausedAtMs: null,
    totalPausedMs: 0,
    lastMoveAtMs: null,
    distanceMeters: 0,
    elevationGainM: 0,
    maxElevationM: null,
    lastAltitude: null,
    accuracyMeters: null,
    headingDeg: 0,
    locationName: '',
    weatherTempC: null,
    envFetched: false,
    mapLayer: loadSettings().mapLayer,
    is3d: false,
    points: [],
    splits: [],
    nextSplitMeters: 1000,
    lastSplitElapsedSec: 0,
    lastSplitElevM: 0,
    watchId: null,
    nativeWatcherId: null,
    usingNativeBgGps: false,
    clockId: null,
    wakeLock: null,
    liveMap: null,
    liveTileLayer: null,
    livePolyline: null,
    liveStartMarker: null,
    livePosMarker: null,
    detailMap: null,
    detailTileLayer: null,
    detailRoutePoints: [],
    detailReplayTimer: null,
    detailReplayMarker: null,
    detailReplayPoly: null,
    onUpdate: null
  };

  function getElapsedMovingSec() {
    if (!State.startedAtMs) return 0;
    const now = (State.paused || State.autoPaused) && State.pausedAtMs ? State.pausedAtMs : Date.now();
    return Math.max(0, Math.floor((now - State.startedAtMs - State.totalPausedMs) / 1000));
  }

  function getElapsedTotalSec() {
    if (!State.startedAtMs) return 0;
    return Math.max(0, Math.floor((Date.now() - State.startedAtMs) / 1000));
  }

  function getInstantPaceSec() {
    const pts = State.points;
    if (pts.length < 2) return null;
    const last = pts[pts.length - 1];
    for (let i = pts.length - 2; i >= 0; i--) {
      const dtSec = (last.tMs - pts[i].tMs) / 1000;
      const dM = last.cumDistM - pts[i].cumDistM;
      if (dtSec >= 15 && dM >= 15) {
        return (dtSec / dM) * 1000;
      }
      if (dtSec > 45) break;
    }
    return null;
  }

  function getSnapshot() {
    const elapsedSec = getElapsedMovingSec();
    const elapsedTotalSec = Math.max(elapsedSec, getElapsedTotalSec());
    const distanceKm = State.distanceMeters / 1000;
    const avgPaceSec = distanceKm >= 0.015 && elapsedSec > 0 ? elapsedSec / distanceKm : null;
    const instPaceSec = (State.paused || State.autoPaused) ? null : getInstantPaceSec();
    const estKcal = global.NutriData?.Store
      ? global.NutriData.Store.estimateCardioKcal({
          modality: State.modality,
          distanceKm: Number(distanceKm.toFixed(2)),
          durationSec: elapsedSec,
          pace: avgPaceSec ? formatPaceSec(avgPaceSec) : '',
          elevationGainM: Math.round(State.elevationGainM)
        })
      : 0;

    return {
      active: State.active,
      paused: State.paused,
      autoPaused: State.autoPaused,
      modality: State.modality,
      elapsedSec,
      elapsedTotalSec,
      elapsedText: formatClock(elapsedSec),
      distanceKm: Number(distanceKm.toFixed(2)),
      avgPace: formatPaceSec(avgPaceSec),
      instantPace: formatPaceSec(instPaceSec),
      elevationGainM: Math.round(State.elevationGainM),
      maxElevationM: State.maxElevationM !== null ? Math.round(State.maxElevationM) : null,
      accuracyMeters: State.accuracyMeters,
      headingDeg: Math.round(State.headingDeg || 0),
      cardinal: headingToCardinal(State.headingDeg || 0),
      mapLayer: State.mapLayer,
      is3d: State.is3d,
      locationName: State.locationName,
      weatherTempC: State.weatherTempC,
      wakeLockActive: Boolean(State.wakeLock),
      nativeBgGpsActive: Boolean(State.usingNativeBgGps),
      pointsCount: State.points.length,
      splits: [...State.splits],
      estKcal
    };
  }

  function persistState() {
    if (!State.active) {
      try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
      return;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        modality: State.modality,
        startedAtMs: State.startedAtMs,
        paused: State.paused,
        pausedAtMs: State.pausedAtMs,
        totalPausedMs: State.totalPausedMs,
        distanceMeters: State.distanceMeters,
        elevationGainM: State.elevationGainM,
        maxElevationM: State.maxElevationM,
        lastAltitude: State.lastAltitude,
        locationName: State.locationName,
        weatherTempC: State.weatherTempC,
        points: State.points.slice(-1200),
        splits: State.splits,
        nextSplitMeters: State.nextSplitMeters,
        lastSplitElapsedSec: State.lastSplitElapsedSec,
        lastSplitElevM: State.lastSplitElevM
      }));
    } catch { /* ignore */ }
  }

  async function acquireWakeLock() {
    try {
      if ('wakeLock' in navigator && !State.wakeLock) {
        State.wakeLock = await navigator.wakeLock.request('screen');
        State.wakeLock.addEventListener('release', () => { State.wakeLock = null; notifyUpdate(); });
      }
    } catch {
      State.wakeLock = null;
    }
  }

  async function releaseWakeLock() {
    try {
      if (State.wakeLock) {
        await State.wakeLock.release();
        State.wakeLock = null;
      }
    } catch { State.wakeLock = null; }
  }

  function notifyUpdate() {
    if (typeof State.onUpdate === 'function') {
      State.onUpdate(getSnapshot());
    }
  }

  function buildHeadingMarkerIcon(deg = 0) {
    return global.L.divIcon({
      className: 'gps-heading-marker-wrap',
      iconSize: [34, 34],
      iconAnchor: [17, 17],
      html: `<div class="gps-heading-cone" style="transform:rotate(${Math.round(deg || 0)}deg)"></div><div class="gps-heading-dot"></div>`
    });
  }

  function applyMapLayerTo(mapObj, currentTile, containerEl, layerId) {
    const cfg = MAP_LAYERS[layerId] || MAP_LAYERS.standard;
    if (currentTile && mapObj) {
      try { mapObj.removeLayer(currentTile); } catch { /* ignore */ }
    }
    const tile = global.L.tileLayer(cfg.url, { attribution: cfg.attr, maxZoom: 19 }).addTo(mapObj);
    if (containerEl) {
      containerEl.classList.toggle('gps-layer-dark', Boolean(cfg.darkFilter));
      containerEl.classList.toggle('gps-layer-heat', cfg.id === 'heat');
    }
    return { tile, cfg };
  }

  function setLiveMapLayer(layerId) {
    if (!MAP_LAYERS[layerId]) return;
    State.mapLayer = layerId;
    saveSettings({ mapLayer: layerId });
    if (State.liveMap) {
      const el = State.liveMap.getContainer();
      const { tile, cfg } = applyMapLayerTo(State.liveMap, State.liveTileLayer, el, layerId);
      State.liveTileLayer = tile;
      if (State.livePolyline) State.livePolyline.setStyle({ color: cfg.lineColor });
    }
    notifyUpdate();
  }

  function cycleLiveMapLayer() {
    const order = ['standard', 'satellite', 'terrain', 'heat'];
    const idx = order.indexOf(State.mapLayer);
    const next = order[(idx + 1) % order.length];
    setLiveMapLayer(next);
    return MAP_LAYERS[next];
  }

  function toggle3dTilt() {
    State.is3d = !State.is3d;
    if (State.liveMap) {
      const el = State.liveMap.getContainer();
      if (el) el.classList.toggle('gps-map-3d', State.is3d);
      setTimeout(() => State.liveMap && State.liveMap.invalidateSize(), 260);
    }
    notifyUpdate();
    return State.is3d;
  }

  function ensureLiveMap(containerId) {
    if (typeof global.L === 'undefined') return null;
    const el = document.getElementById(containerId);
    if (!el) return null;

    if (!State.liveMap) {
      const firstPt = State.points[0] ? [State.points[0].lat, State.points[0].lng] : [-15.793889, -47.882778];
      const zoom = State.points.length > 0 ? 17 : 4;
      State.liveMap = global.L.map(el, { zoomControl: false, attributionControl: false }).setView(firstPt, zoom);
      const { tile, cfg } = applyMapLayerTo(State.liveMap, null, el, State.mapLayer);
      State.liveTileLayer = tile;
      el.classList.toggle('gps-map-3d', State.is3d);
      State.livePolyline = global.L.polyline(
        State.points.map((p) => [p.lat, p.lng]),
        { color: cfg.lineColor, weight: 5, opacity: 0.96, lineJoin: 'round' }
      ).addTo(State.liveMap);
    }
    setTimeout(() => State.liveMap && State.liveMap.invalidateSize(), 140);
    return State.liveMap;
  }

  function updateLiveMapPoint(lat, lng) {
    if (!State.liveMap || typeof global.L === 'undefined') return;
    const latlng = [lat, lng];
    if (State.livePolyline) {
      State.livePolyline.setLatLngs(State.points.map((p) => [p.lat, p.lng]));
    }
    if (!State.liveStartMarker && State.points.length === 1) {
      State.liveStartMarker = global.L.circleMarker(latlng, {
        radius: 6, color: '#1A2E05', fillColor: '#A3E635', fillOpacity: 1, weight: 2.5
      }).addTo(State.liveMap);
    }
    if (!State.livePosMarker) {
      State.livePosMarker = global.L.marker(latlng, {
        icon: buildHeadingMarkerIcon(State.headingDeg),
        interactive: false
      }).addTo(State.liveMap);
    } else {
      State.livePosMarker.setLatLng(latlng);
      State.livePosMarker.setIcon(buildHeadingMarkerIcon(State.headingDeg));
    }
    State.liveMap.setView(latlng, Math.max(State.liveMap.getZoom(), 17), { animate: true });
  }

  function handlePosition(pos, explicitTimeMs = null) {
    const { latitude: lat, longitude: lng, altitude: alt, accuracy, heading } = pos.coords;
    State.accuracyMeters = Number.isFinite(accuracy) ? Math.round(accuracy) : null;
    if (Number.isFinite(heading) && heading >= 0) {
      State.headingDeg = heading;
    }

    // Dispara busca única de Cidade/Estado + Temperatura assim que obtém a 1ª coordenada válida
    if (!State.envFetched && Number.isFinite(lat) && Number.isFinite(lng)) {
      State.envFetched = true;
      fetchLocationAndWeather(lat, lng).then((env) => {
        if (env.locationName) State.locationName = env.locationName;
        if (env.weatherTempC !== null) State.weatherTempC = env.weatherTempC;
        persistState();
        notifyUpdate();
      }).catch(() => {});
    }

    if (!State.active || State.paused) {
      notifyUpdate();
      return;
    }

    if (State.points.length > 0 && Number.isFinite(accuracy) && accuracy > 80) {
      notifyUpdate();
      return;
    }

    const now = Number.isFinite(explicitTimeMs) ? explicitTimeMs : Date.now();
    if (State.points.length > 0) {
      const prev = State.points[State.points.length - 1];
      if (now <= prev.tMs) return;
      const dist = haversineMeters(prev.lat, prev.lng, lat, lng);
      const dtSec = Math.max(0.5, (now - prev.tMs) / 1000);
      const speedKmh = (dist / dtSec) * 3.6;

      const acc = Number.isFinite(accuracy) ? accuracy : 15;
      const minMoveM = Math.max(3.5, Math.min(12, acc * 0.35));
      const maxSpeed = State.modality === 'bicicleta' ? 85 : 45;
      if (dist < minMoveM || speedKmh > maxSpeed) {
        // Auto-Pause opcional se parado há mais de 12s
        const cfg = loadSettings();
        if (cfg.autoPause && !State.autoPaused && State.lastMoveAtMs && (now - State.lastMoveAtMs > 12000)) {
          State.autoPaused = true;
          State.pausedAtMs = now;
        }
        notifyUpdate();
        return;
      }

      // Retoma automaticamente do Auto-Pause ao voltar a se mover
      if (State.autoPaused) {
        if (State.pausedAtMs) State.totalPausedMs += Math.max(0, now - State.pausedAtMs);
        State.autoPaused = false;
        State.pausedAtMs = null;
      }

      if (!Number.isFinite(heading) || heading < 0) {
        State.headingDeg = computeBearingDeg(prev.lat, prev.lng, lat, lng);
      }

      State.distanceMeters += dist;
      State.lastMoveAtMs = now;
      if (Number.isFinite(alt) && State.lastAltitude !== null) {
        const diff = alt - State.lastAltitude;
        if (diff >= 2 && diff < 45) {
          State.elevationGainM += diff;
          State.lastAltitude = alt;
        } else if (diff <= -2) {
          State.lastAltitude = alt;
        }
      } else if (Number.isFinite(alt)) {
        State.lastAltitude = alt;
      }
    } else {
      State.lastMoveAtMs = now;
      if (Number.isFinite(alt)) State.lastAltitude = alt;
    }

    if (Number.isFinite(alt) && (State.maxElevationM === null || alt > State.maxElevationM)) {
      State.maxElevationM = alt;
    }

    State.points.push({
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      ele: Number.isFinite(alt) ? Number(alt.toFixed(1)) : null,
      tMs: now,
      cumDistM: State.distanceMeters
    });

    const elapsedSec = getElapsedMovingSec();
    while (State.distanceMeters >= State.nextSplitMeters) {
      const splitSec = Math.max(1, elapsedSec - State.lastSplitElapsedSec);
      const splitElev = Math.round(State.elevationGainM - State.lastSplitElevM);
      const kmNum = Math.round(State.nextSplitMeters / 1000);
      const paceText = formatPaceSec(splitSec);
      State.splits.push({
        km: kmNum,
        splitSec,
        pace: paceText,
        elevGainM: Math.max(0, splitElev)
      });
      speakSplitAnnouncement(kmNum, paceText);
      State.lastSplitElapsedSec = elapsedSec;
      State.lastSplitElevM = State.elevationGainM;
      State.nextSplitMeters += 1000;
    }

    updateLiveMapPoint(lat, lng);
    persistState();
    notifyUpdate();
  }

  function getNativeBgGeoPlugin() {
    try {
      const cap = global.Capacitor;
      if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
        return cap.Plugins?.NutriBgGps || null;
      }
    } catch { /* ignore */ }
    return null;
  }

  async function syncNativeBuffer() {
    const bgGeo = getNativeBgGeoPlugin();
    if (!bgGeo || typeof bgGeo.getBufferedPoints !== 'function' || !State.active) return;
    try {
      const lastMs = State.points.length > 0 ? State.points[State.points.length - 1].tMs : 0;
      const res = await bgGeo.getBufferedPoints({ sinceMs: lastMs });
      const pts = Array.isArray(res?.points) ? res.points : [];
      for (const p of pts) {
        handlePosition({
          coords: {
            latitude: p.latitude,
            longitude: p.longitude,
            altitude: p.altitude,
            accuracy: p.accuracy
          }
        }, p.timeMs);
      }
    } catch { /* ignore */ }
  }

  function startWatch(onError, isResume = false) {
    const bgGeo = getNativeBgGeoPlugin();
    if (bgGeo && typeof bgGeo.startTracking === 'function') {
      State.usingNativeBgGps = true;
      try {
        if (!State.nativeWatcherId && typeof bgGeo.addListener === 'function') {
          const maybeHandle = bgGeo.addListener('gpsPoint', (pt) => {
            if (!pt) return;
            handlePosition({
              coords: {
                latitude: pt.latitude,
                longitude: pt.longitude,
                altitude: pt.altitude,
                accuracy: pt.accuracy
              }
            }, pt.timeMs);
          });
          Promise.resolve(maybeHandle).then((handle) => {
            State.nativeWatcherId = handle;
          }).catch(() => {});
        }
      } catch { /* ignore */ }

      Promise.resolve(bgGeo.startTracking({ reset: !isResume })).then(() => {
        if (isResume) syncNativeBuffer();
        notifyUpdate();
      }).catch((err) => {
        State.usingNativeBgGps = false;
        if (onError) onError(err?.message || 'Conceda a permissão de Localização e toque em Iniciar novamente.');
        startBrowserWatch(onError);
      });
      return;
    }

    startBrowserWatch(onError);
  }

  function startBrowserWatch(onError) {
    State.usingNativeBgGps = false;
    if (!navigator.geolocation) {
      if (onError) onError('Seu navegador não suporta GPS (Geolocation API).');
      return;
    }
    if (State.watchId !== null) {
      navigator.geolocation.clearWatch(State.watchId);
    }
    State.watchId = navigator.geolocation.watchPosition(
      handlePosition,
      (err) => {
        if (!onError) return;
        if (err.code === 1) onError('Permissão de GPS negada. Libere a localização nas configurações do navegador.');
        else if (err.code === 2) onError('Sinal de GPS indisponível no momento. Tente em área aberta.');
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 }
    );
  }

  function start({ modality = 'corrida_ar_livre', mapContainerId = 'gpsLiveMap', onUpdate, onError } = {}) {
    if (onUpdate) State.onUpdate = onUpdate;
    State.active = true;
    State.paused = false;
    State.autoPaused = false;
    State.modality = modality;
    State.startedAtMs = Date.now();
    State.pausedAtMs = null;
    State.totalPausedMs = 0;
    State.lastMoveAtMs = Date.now();
    State.distanceMeters = 0;
    State.elevationGainM = 0;
    State.maxElevationM = null;
    State.lastAltitude = null;
    State.accuracyMeters = null;
    State.locationName = '';
    State.weatherTempC = null;
    State.envFetched = false;
    State.points = [];
    State.splits = [];
    State.nextSplitMeters = 1000;
    State.lastSplitElapsedSec = 0;
    State.lastSplitElevM = 0;

    if (State.livePolyline) State.livePolyline.setLatLngs([]);
    if (State.liveStartMarker && State.liveMap) { State.liveMap.removeLayer(State.liveStartMarker); State.liveStartMarker = null; }
    if (State.livePosMarker && State.liveMap) { State.liveMap.removeLayer(State.livePosMarker); State.livePosMarker = null; }

    persistState();
    notifyUpdate();
    try { ensureLiveMap(mapContainerId); } catch { /* ignore */ }
    acquireWakeLock();
    try { startWatch(onError); } catch (err) { if (onError) onError(err?.message || 'Erro ao iniciar GPS.'); }
    if (State.clockId) clearInterval(State.clockId);
    State.clockId = setInterval(notifyUpdate, 1000);
  }

  function setPaused(shouldPause) {
    if (!State.active) return;
    if (shouldPause && !State.paused) {
      State.paused = true;
      State.autoPaused = false;
      State.pausedAtMs = Date.now();
    } else if (!shouldPause && (State.paused || State.autoPaused)) {
      if (State.pausedAtMs) {
        State.totalPausedMs += Math.max(0, Date.now() - State.pausedAtMs);
      }
      State.paused = false;
      State.autoPaused = false;
      State.pausedAtMs = null;
      State.lastMoveAtMs = Date.now();
      acquireWakeLock();
    }
    persistState();
    notifyUpdate();
  }

  function togglePause() {
    setPaused(!State.paused);
  }

  function collectDraftWithoutStopping() {
    const snap = getSnapshot();
    const dObj = new Date(State.startedAtMs || Date.now());
    const date = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}-${String(dObj.getDate()).padStart(2, '0')}`;
    const time = `${String(dObj.getHours()).padStart(2, '0')}:${String(dObj.getMinutes()).padStart(2, '0')}`;
    const modTitles = {
      corrida_ar_livre: 'Corrida ao ar livre',
      caminhada_ar_livre: 'Caminhada ao ar livre',
      bicicleta: 'Pedalada ao ar livre'
    };
    return {
      date,
      time,
      modality: State.modality,
      title: modTitles[State.modality] || 'Corrida GPS',
      distanceKm: snap.distanceKm,
      durationSec: snap.elapsedSec,
      elapsedTotalSec: snap.elapsedTotalSec,
      durationText: snap.elapsedText,
      pace: snap.avgPace !== '—' ? snap.avgPace : '',
      elevationGainM: snap.elevationGainM,
      maxElevationM: snap.maxElevationM,
      mapStyle: State.mapLayer,
      locationName: State.locationName,
      weatherTempC: State.weatherTempC,
      splits: snap.splits,
      routePoints: downsampleRoute(State.points.map((p) => [p.lat, p.lng]), 280),
      source: 'gps_live'
    };
  }

  function stopAndCollect() {
    const payload = collectDraftWithoutStopping();
    discard();
    return payload;
  }

  function discard() {
    State.active = false;
    State.paused = false;
    State.autoPaused = false;
    const bgGeo = getNativeBgGeoPlugin();
    if (bgGeo && typeof bgGeo.stopTracking === 'function') {
      try { bgGeo.stopTracking(); } catch { /* ignore */ }
    }
    if (State.nativeWatcherId && typeof State.nativeWatcherId.remove === 'function') {
      try { State.nativeWatcherId.remove(); } catch { /* ignore */ }
    }
    State.nativeWatcherId = null;
    State.usingNativeBgGps = false;
    if (State.watchId !== null) {
      navigator.geolocation.clearWatch(State.watchId);
      State.watchId = null;
    }
    if (State.clockId) {
      clearInterval(State.clockId);
      State.clockId = null;
    }
    releaseWakeLock();
    persistState();
    notifyUpdate();
  }

  function restoreIfActive({ mapContainerId = 'gpsLiveMap', onUpdate, onError } = {}) {
    if (onUpdate) State.onUpdate = onUpdate;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const saved = JSON.parse(raw);
      if (!saved || !saved.startedAtMs) return false;
      State.active = true;
      State.modality = saved.modality || 'corrida_ar_livre';
      State.startedAtMs = saved.startedAtMs;
      State.paused = Boolean(saved.paused);
      State.pausedAtMs = saved.pausedAtMs || null;
      State.totalPausedMs = Number(saved.totalPausedMs) || 0;
      State.distanceMeters = Number(saved.distanceMeters) || 0;
      State.elevationGainM = Number(saved.elevationGainM) || 0;
      State.maxElevationM = saved.maxElevationM ?? null;
      State.lastAltitude = saved.lastAltitude ?? null;
      State.locationName = saved.locationName || '';
      State.weatherTempC = saved.weatherTempC ?? null;
      State.envFetched = Boolean(saved.locationName);
      State.points = Array.isArray(saved.points) ? saved.points : [];
      State.splits = Array.isArray(saved.splits) ? saved.splits : [];
      State.nextSplitMeters = Number(saved.nextSplitMeters) || 1000;
      State.lastSplitElapsedSec = Number(saved.lastSplitElapsedSec) || 0;
      State.lastSplitElevM = Number(saved.lastSplitElevM) || 0;

      notifyUpdate();
      try { ensureLiveMap(mapContainerId); } catch { /* ignore */ }
      if (State.points.length > 0) {
        const last = State.points[State.points.length - 1];
        updateLiveMapPoint(last.lat, last.lng);
      }
      if (!State.paused) acquireWakeLock();
      startWatch(onError, true);
      if (State.clockId) clearInterval(State.clockId);
      State.clockId = setInterval(notifyUpdate, 1000);
      notifyUpdate();
      return true;
    } catch {
      return false;
    }
  }

  function stopDetailReplay() {
    if (State.detailReplayTimer) {
      clearInterval(State.detailReplayTimer);
      State.detailReplayTimer = null;
    }
    if (State.detailMap) {
      if (State.detailReplayMarker) {
        try { State.detailMap.removeLayer(State.detailReplayMarker); } catch { /* ignore */ }
        State.detailReplayMarker = null;
      }
      if (State.detailReplayPoly) {
        try { State.detailMap.removeLayer(State.detailReplayPoly); } catch { /* ignore */ }
        State.detailReplayPoly = null;
      }
    }
  }

  function renderSavedRouteMap(containerId, routePoints, { mapStyle = 'standard', hideStartEnd = false } = {}) {
    if (typeof global.L === 'undefined') return;
    const el = document.getElementById(containerId);
    if (!el) return;
    stopDetailReplay();
    if (State.detailMap) {
      State.detailMap.remove();
      State.detailMap = null;
    }
    const pts = hideStartEnd ? trimRoutePrivacy(routePoints, 180) : (Array.isArray(routePoints) ? routePoints : []);
    State.detailRoutePoints = pts;
    if (pts.length < 2) {
      el.innerHTML = '<div style="height:100%;display:flex;align-items:center;justify-content:center;padding:18px;text-align:center;" class="muted small">Esta atividade não possui trajeto GPS registrado.</div>';
      return;
    }
    el.innerHTML = '';
    const map = global.L.map(el, { zoomControl: false, attributionControl: false });
    const { tile, cfg } = applyMapLayerTo(map, null, el, mapStyle || 'standard');
    State.detailTileLayer = tile;

    // Borda escura + linha Volt para destaque máximo estilo Strava
    global.L.polyline(pts, { color: '#0B0E14', weight: 8, opacity: 0.65, lineJoin: 'round' }).addTo(map);
    const poly = global.L.polyline(pts, { color: cfg.lineColor, weight: 5, opacity: 0.98, lineJoin: 'round' }).addTo(map);

    global.L.circleMarker(pts[0], { radius: 6.5, color: '#FFFFFF', fillColor: '#A3E635', fillOpacity: 1, weight: 2.5 })
      .bindTooltip('Início').addTo(map);

    const finishIcon = global.L.divIcon({
      className: 'gps-finish-pin',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
      html: '🏁'
    });
    global.L.marker(pts[pts.length - 1], { icon: finishIcon }).bindTooltip('Chegada').addTo(map);

    map.fitBounds(poly.getBounds(), { padding: [28, 28] });
    State.detailMap = map;
    setTimeout(() => map.invalidateSize(), 140);
  }

  function replaySavedRoute(onDone) {
    if (!State.detailMap || State.detailRoutePoints.length < 2) {
      if (onDone) onDone();
      return false;
    }
    stopDetailReplay();
    const pts = State.detailRoutePoints;
    const totalSteps = Math.min(90, Math.max(24, pts.length));
    let step = 0;
    const drawn = [pts[0]];
    State.detailReplayPoly = global.L.polyline(drawn, { color: '#22D3EE', weight: 6, opacity: 1 }).addTo(State.detailMap);
    State.detailReplayMarker = global.L.circleMarker(pts[0], {
      radius: 8, color: '#0B0E14', fillColor: '#22D3EE', fillOpacity: 1, weight: 3
    }).addTo(State.detailMap);

    State.detailReplayTimer = setInterval(() => {
      step++;
      const idx = Math.min(pts.length - 1, Math.round((step / totalSteps) * (pts.length - 1)));
      const sub = pts.slice(0, idx + 1);
      State.detailReplayPoly.setLatLngs(sub);
      State.detailReplayMarker.setLatLng(pts[idx]);
      if (step >= totalSteps) {
        setTimeout(() => {
          stopDetailReplay();
          if (onDone) onDone();
        }, 700);
        clearInterval(State.detailReplayTimer);
        State.detailReplayTimer = null;
      }
    }, 45);
    return true;
  }

  // Bússola do dispositivo (opcional quando suportada)
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('deviceorientation', (ev) => {
      if (!State.active || State.paused) return;
      const heading = Number.isFinite(ev.webkitCompassHeading)
        ? ev.webkitCompassHeading
        : (Number.isFinite(ev.alpha) ? (360 - ev.alpha) % 360 : null);
      if (heading !== null) {
        State.headingDeg = heading;
        if (State.livePosMarker) {
          State.livePosMarker.setIcon(buildHeadingMarkerIcon(heading));
        }
      }
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && State.active && !State.paused) {
      acquireWakeLock();
      syncNativeBuffer();
    }
  });

  function recenter() {
    if (!State.liveMap) return;
    if (State.points.length > 0) {
      const last = State.points[State.points.length - 1];
      State.liveMap.setView([last.lat, last.lng], Math.max(State.liveMap.getZoom(), 17), { animate: true });
    } else if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition((pos) => {
        State.liveMap.setView([pos.coords.latitude, pos.coords.longitude], 17, { animate: true });
      }, () => {}, { enableHighAccuracy: true, timeout: 8000 });
    }
  }

  global.NutriGpsTracker = {
    MAP_LAYERS,
    loadSettings,
    saveSettings,
    haversineMeters,
    formatPaceSec,
    formatClock,
    downsampleRoute,
    trimRoutePrivacy,
    computeSplitsFromTrack,
    parseGpxXml,
    buildGpxXml,
    fetchLocationAndWeather,
    ensureLiveMap,
    setLiveMapLayer,
    cycleLiveMapLayer,
    toggle3dTilt,
    recenter,
    start,
    setPaused,
    togglePause,
    collectDraftWithoutStopping,
    stopAndCollect,
    discard,
    restoreIfActive,
    getSnapshot,
    renderSavedRouteMap,
    replaySavedRoute,
    stopDetailReplay,
    isActive: () => State.active
  };
})(window);
