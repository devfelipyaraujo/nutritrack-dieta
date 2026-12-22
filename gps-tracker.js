/**
 * NutriTrack Pro — Gravador GPS ao Vivo (Estilo Strava) + Mapa Leaflet + Splits por km + GPX
 * Tudo processado localmente no navegador com sincronização via Store.saveCardioSession.
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'nutritrack_active_gps_run_v1';
  // OpenStreetMap oficial 100% gratuito e sem chave de API (modo escuro via filtro CSS no .leaflet-tile-pane)
  const OSM_TILES_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const TILES_ATTR = '&copy; OpenStreetMap contributors';

  function toRad(deg) { return (deg * Math.PI) / 180; }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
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

  // Simplifica lista de pontos [[lat, lng], ...] para no máximo maxPoints mantendo início e fim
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

  // Calcula splits por km a partir de pontos { lat, lng, tMs, ele }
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

  // Parseia arquivo GPX (Strava, Garmin, Apple Watch, Samsung Health, etc.)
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
    let lastValidEle = pts[0].ele;
    for (let i = 1; i < pts.length; i++) {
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
      durationText: formatClock(durationSec),
      pace,
      elevationGainM: Math.round(elevGainM),
      splits,
      routePoints,
      source: 'gpx_import'
    };
  }

  // Exporta sessão salva para arquivo GPX válido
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

  // Estado da gravação GPS ao vivo
  const State = {
    active: false,
    paused: false,
    modality: 'corrida_ar_livre',
    startedAtMs: null,
    pausedAtMs: null,
    totalPausedMs: 0,
    distanceMeters: 0,
    elevationGainM: 0,
    lastAltitude: null,
    accuracyMeters: null,
    points: [], // { lat, lng, ele, tMs, cumDistM }
    splits: [], // { km, splitSec, pace, elevGainM }
    nextSplitMeters: 1000,
    lastSplitElapsedSec: 0,
    lastSplitElevM: 0,
    watchId: null,
    nativeWatcherId: null,
    usingNativeBgGps: false,
    clockId: null,
    wakeLock: null,
    liveMap: null,
    livePolyline: null,
    liveStartMarker: null,
    livePosMarker: null,
    detailMap: null,
    onUpdate: null
  };

  function getElapsedMovingSec() {
    if (!State.startedAtMs) return 0;
    const now = State.paused && State.pausedAtMs ? State.pausedAtMs : Date.now();
    return Math.max(0, Math.floor((now - State.startedAtMs - State.totalPausedMs) / 1000));
  }

  function getInstantPaceSec() {
    const pts = State.points;
    if (pts.length < 2) return null;
    const last = pts[pts.length - 1];
    // Busca ponto de ~25 segundos atrás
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
    const distanceKm = State.distanceMeters / 1000;
    const avgPaceSec = distanceKm >= 0.03 && elapsedSec > 0 ? elapsedSec / distanceKm : null;
    const instPaceSec = State.paused ? null : getInstantPaceSec();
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
      modality: State.modality,
      elapsedSec,
      elapsedText: formatClock(elapsedSec),
      distanceKm: Number(distanceKm.toFixed(2)),
      avgPace: formatPaceSec(avgPaceSec),
      instantPace: formatPaceSec(instPaceSec),
      elevationGainM: Math.round(State.elevationGainM),
      accuracyMeters: State.accuracyMeters,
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
        lastAltitude: State.lastAltitude,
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

  function getTileUrl() {
    return OSM_TILES_URL;
  }

  function ensureLiveMap(containerId) {
    if (typeof global.L === 'undefined') return null;
    const el = document.getElementById(containerId);
    if (!el) return null;

    if (!State.liveMap) {
      const firstPt = State.points[0] ? [State.points[0].lat, State.points[0].lng] : [-15.793889, -47.882778];
      const zoom = State.points.length > 0 ? 16 : 4;
      State.liveMap = global.L.map(el, { zoomControl: true, attributionControl: false }).setView(firstPt, zoom);
      global.L.tileLayer(getTileUrl(), { attribution: TILES_ATTR, maxZoom: 19 }).addTo(State.liveMap);
      State.livePolyline = global.L.polyline(
        State.points.map((p) => [p.lat, p.lng]),
        { color: '#A3E635', weight: 5, opacity: 0.95, lineJoin: 'round' }
      ).addTo(State.liveMap);
    }
    setTimeout(() => State.liveMap && State.liveMap.invalidateSize(), 120);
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
        radius: 6, color: '#1A2E05', fillColor: '#A3E635', fillOpacity: 1, weight: 2
      }).addTo(State.liveMap);
    }
    if (!State.livePosMarker) {
      State.livePosMarker = global.L.circleMarker(latlng, {
        radius: 7, color: '#083344', fillColor: '#22D3EE', fillOpacity: 1, weight: 2.5
      }).addTo(State.liveMap);
    } else {
      State.livePosMarker.setLatLng(latlng);
    }
    State.liveMap.setView(latlng, Math.max(State.liveMap.getZoom(), 16), { animate: true });
  }

  function handlePosition(pos, explicitTimeMs = null) {
    const { latitude: lat, longitude: lng, altitude: alt, accuracy } = pos.coords;
    State.accuracyMeters = Number.isFinite(accuracy) ? Math.round(accuracy) : null;
    if (!State.active || State.paused) {
      notifyUpdate();
      return;
    }

    // Filtro anti-ruído calibrado para corrida/caminhada (tolera até 80m em ruas arborizadas)
    if (State.points.length > 0 && Number.isFinite(accuracy) && accuracy > 80) {
      notifyUpdate();
      return;
    }

    const now = Number.isFinite(explicitTimeMs) ? explicitTimeMs : Date.now();
    if (State.points.length > 0) {
      const prev = State.points[State.points.length - 1];
      if (now <= prev.tMs) return; // evita duplicata ao drenar buffer nativo
      const dist = haversineMeters(prev.lat, prev.lng, lat, lng);
      const dtSec = Math.max(0.5, (now - prev.tMs) / 1000);
      const speedKmh = (dist / dtSec) * 3.6;

      // Limiar dinâmico de movimento: ignora deriva parado sem descartar caminhada/corrida contínua
      const acc = Number.isFinite(accuracy) ? accuracy : 15;
      const minMoveM = Math.max(3.5, Math.min(12, acc * 0.35));
      const maxSpeed = State.modality === 'bicicleta' ? 85 : 45;
      if (dist < minMoveM || speedKmh > maxSpeed) {
        notifyUpdate();
        return;
      }

      State.distanceMeters += dist;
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
    } else if (Number.isFinite(alt)) {
      State.lastAltitude = alt;
    }

    State.points.push({
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      ele: Number.isFinite(alt) ? Number(alt.toFixed(1)) : null,
      tMs: now,
      cumDistM: State.distanceMeters
    });

    // Verifica novos splits de 1 km
    const elapsedSec = getElapsedMovingSec();
    while (State.distanceMeters >= State.nextSplitMeters) {
      const splitSec = Math.max(1, elapsedSec - State.lastSplitElapsedSec);
      const splitElev = Math.round(State.elevationGainM - State.lastSplitElevM);
      State.splits.push({
        km: Math.round(State.nextSplitMeters / 1000),
        splitSec,
        pace: formatPaceSec(splitSec),
        elevGainM: Math.max(0, splitElev)
      });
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
      } catch { /* ignore listener setup error */ }

      Promise.resolve(bgGeo.startTracking({ reset: !isResume })).then(() => {
        if (isResume) syncNativeBuffer();
        notifyUpdate();
      }).catch((err) => {
        State.usingNativeBgGps = false;
        if (onError) onError(err?.message || 'Conceda a permissão de Localização e Notificação e toque em Iniciar novamente.');
        // Fallback para geolocation padrão caso o serviço nativo aguarde permissão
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
    State.modality = modality;
    State.startedAtMs = Date.now();
    State.pausedAtMs = null;
    State.totalPausedMs = 0;
    State.distanceMeters = 0;
    State.elevationGainM = 0;
    State.lastAltitude = null;
    State.accuracyMeters = null;
    State.points = [];
    State.splits = [];
    State.nextSplitMeters = 1000;
    State.lastSplitElapsedSec = 0;
    State.lastSplitElevM = 0;

    if (State.livePolyline) State.livePolyline.setLatLngs([]);
    if (State.liveStartMarker && State.liveMap) { State.liveMap.removeLayer(State.liveStartMarker); State.liveStartMarker = null; }
    if (State.livePosMarker && State.liveMap) { State.liveMap.removeLayer(State.livePosMarker); State.livePosMarker = null; }

    // Atualiza a UI primeiro para tornar #gpsLiveTelemetryWrap visível antes de inicializar o mapa Leaflet
    persistState();
    notifyUpdate();
    try { ensureLiveMap(mapContainerId); } catch { /* ignore */ }
    acquireWakeLock();
    try { startWatch(onError); } catch (err) { if (onError) onError(err?.message || 'Erro ao iniciar GPS.'); }
    if (State.clockId) clearInterval(State.clockId);
    State.clockId = setInterval(notifyUpdate, 1000);
  }

  function togglePause() {
    if (!State.active) return;
    if (!State.paused) {
      State.paused = true;
      State.pausedAtMs = Date.now();
    } else {
      if (State.pausedAtMs) {
        State.totalPausedMs += Math.max(0, Date.now() - State.pausedAtMs);
      }
      State.paused = false;
      State.pausedAtMs = null;
      acquireWakeLock();
    }
    persistState();
    notifyUpdate();
  }

  function stopAndCollect() {
    const snap = getSnapshot();
    const dObj = new Date(State.startedAtMs || Date.now());
    const date = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}-${String(dObj.getDate()).padStart(2, '0')}`;
    const time = `${String(dObj.getHours()).padStart(2, '0')}:${String(dObj.getMinutes()).padStart(2, '0')}`;
    const modTitles = {
      corrida_ar_livre: 'Corrida GPS',
      caminhada_ar_livre: 'Caminhada GPS',
      bicicleta: 'Pedal GPS'
    };
    const payload = {
      date,
      time,
      modality: State.modality,
      title: modTitles[State.modality] || 'Cardio GPS',
      distanceKm: snap.distanceKm,
      durationSec: snap.elapsedSec,
      durationText: snap.elapsedText,
      pace: snap.avgPace !== '—' ? snap.avgPace : '',
      elevationGainM: snap.elevationGainM,
      splits: snap.splits,
      routePoints: downsampleRoute(State.points.map((p) => [p.lat, p.lng]), 280),
      source: 'gps_live'
    };
    discard();
    return payload;
  }

  function discard() {
    State.active = false;
    State.paused = false;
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
      State.lastAltitude = saved.lastAltitude ?? null;
      State.points = Array.isArray(saved.points) ? saved.points : [];
      State.splits = Array.isArray(saved.splits) ? saved.splits : [];
      State.nextSplitMeters = Number(saved.nextSplitMeters) || 1000;
      State.lastSplitElapsedSec = Number(saved.lastSplitElapsedSec) || 0;
      State.lastSplitElevM = Number(saved.lastSplitElevM) || 0;

      ensureLiveMap(mapContainerId);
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

  function renderSavedRouteMap(containerId, routePoints) {
    if (typeof global.L === 'undefined') return;
    const el = document.getElementById(containerId);
    if (!el) return;
    if (State.detailMap) {
      State.detailMap.remove();
      State.detailMap = null;
    }
    if (!Array.isArray(routePoints) || routePoints.length < 2) {
      el.innerHTML = '<p class="muted small" style="padding:18px;text-align:center;">Esta sessão não possui pontos de mapa GPS.</p>';
      return;
    }
    el.innerHTML = '';
    const map = global.L.map(el, { zoomControl: true, attributionControl: false });
    global.L.tileLayer(getTileUrl(), { attribution: TILES_ATTR, maxZoom: 19 }).addTo(map);
    const poly = global.L.polyline(routePoints, { color: '#A3E635', weight: 5, opacity: 0.95, lineJoin: 'round' }).addTo(map);
    global.L.circleMarker(routePoints[0], { radius: 6, color: '#1A2E05', fillColor: '#A3E635', fillOpacity: 1, weight: 2 })
      .bindTooltip('Início').addTo(map);
    global.L.circleMarker(routePoints[routePoints.length - 1], { radius: 6, color: '#4C0519', fillColor: '#FB7185', fillOpacity: 1, weight: 2 })
      .bindTooltip('Chegada').addTo(map);
    map.fitBounds(poly.getBounds(), { padding: [24, 24] });
    State.detailMap = map;
    setTimeout(() => map.invalidateSize(), 120);
  }

  // Reativa Wake Lock e sincroniza pontos coletados no serviço nativo ao desbloquear a tela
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
      State.liveMap.setView([last.lat, last.lng], Math.max(State.liveMap.getZoom(), 16), { animate: true });
    } else if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition((pos) => {
        State.liveMap.setView([pos.coords.latitude, pos.coords.longitude], 16, { animate: true });
      }, () => {}, { enableHighAccuracy: true, timeout: 8000 });
    }
  }

  global.NutriGpsTracker = {
    haversineMeters,
    formatPaceSec,
    formatClock,
    downsampleRoute,
    computeSplitsFromTrack,
    parseGpxXml,
    buildGpxXml,
    ensureLiveMap,
    recenter,
    start,
    togglePause,
    stopAndCollect,
    discard,
    restoreIfActive,
    getSnapshot,
    renderSavedRouteMap,
    isActive: () => State.active
  };
})(window);
