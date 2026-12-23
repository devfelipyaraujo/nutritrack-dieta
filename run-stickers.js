/**
 * NutriTrack Pro — Estúdio de Stickers Transparentes (PNG) para Compartilhamento
 * Gera 10 modelos de stickers PNG com fundo 100% transparente em alta resolução (1080x1920)
 * prontos para colar sobre fotos no Instagram Stories, Reels, WhatsApp, etc.
 */
(function (global) {
  'use strict';

  const WEEKDAYS_PT = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];

  function fmtNum(val, dec = 2) {
    return Number(val || 0).toFixed(dec).replace('.', ',');
  }

  function formatDateShort(iso) {
    if (!iso) return '';
    const p = String(iso).split('-');
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : iso;
  }

  function getWeekdayPt(iso) {
    if (!iso) return 'hoje';
    const [y, m, d] = String(iso).split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
    return WEEKDAYS_PT[dt.getDay()] || 'hoje';
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function drawShoeIcon(ctx, cx, cy, size, color = '#A3E635', glow = false) {
    ctx.save();
    ctx.translate(cx, cy);
    const s = size / 64;
    ctx.scale(s, s);
    ctx.strokeStyle = color;
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (glow) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 22;
    }
    // Silhueta minimalista estilizada de tênis de corrida
    ctx.beginPath();
    ctx.moveTo(-26, 12);
    ctx.lineTo(24, 12);
    ctx.quadraticCurveTo(30, 12, 28, 5);
    ctx.quadraticCurveTo(25, -2, 12, -3);
    ctx.lineTo(2, -14);
    ctx.quadraticCurveTo(-2, -8, -10, -8);
    ctx.lineTo(-18, -15);
    ctx.lineTo(-26, 2);
    ctx.closePath();
    ctx.stroke();

    // Solado em destaque
    ctx.beginPath();
    ctx.moveTo(-25, 18);
    ctx.lineTo(26, 18);
    ctx.stroke();
    ctx.restore();
  }

  function drawBrandBadge(ctx, cx, cy, scale = 1) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.fillStyle = '#A3E635';
    ctx.font = '800 34px "Barlow Condensed", "Arial Narrow", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 10;
    ctx.fillText('⚡ NUTRITRACK PRO', 0, 0);
    ctx.restore();
  }

  function drawRouteShape(ctx, routePoints, x, y, w, h, color = '#A3E635', lineWidth = 10) {
    if (!Array.isArray(routePoints) || routePoints.length < 2) return;
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const p of routePoints) {
      if (p[0] < minLat) minLat = p[0];
      if (p[0] > maxLat) maxLat = p[0];
      if (p[1] < minLng) minLng = p[1];
      if (p[1] > maxLng) maxLng = p[1];
    }
    const spanLat = Math.max(0.0002, maxLat - minLat);
    const spanLng = Math.max(0.0002, maxLng - minLng);
    const scale = Math.min(w / spanLng, h / spanLat);
    const drawnW = spanLng * scale;
    const drawnH = spanLat * scale;
    const ox = x + (w - drawnW) / 2;
    const oy = y + (h - drawnH) / 2;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 14;
    ctx.beginPath();
    routePoints.forEach((p, idx) => {
      const px = ox + (p[1] - minLng) * scale;
      const py = oy + (maxLat - p[0]) * scale;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Ponto inicial e final
    const first = routePoints[0];
    const last = routePoints[routePoints.length - 1];
    ctx.fillStyle = '#A3E635';
    ctx.beginPath();
    ctx.arc(ox + (first[1] - minLng) * scale, oy + (maxLat - first[0]) * scale, lineWidth * 0.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FB7185';
    ctx.beginPath();
    ctx.arc(ox + (last[1] - minLng) * scale, oy + (maxLat - last[0]) * scale, lineWidth * 0.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function prepTextShadow(ctx) {
    ctx.shadowColor = 'rgba(0,0,0,0.72)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 3;
  }

  const TEMPLATES = [
    {
      id: 'clean_story',
      name: 'Centralizado Stories',
      badge: 'DESTAQUE',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        ctx.textAlign = 'center';
        const cx = W / 2;
        const blocks = [
          { label: 'Distância', value: `${fmtNum(s.distanceKm, 2)} km` },
          { label: 'Ritmo', value: s.pace ? `${s.pace} /km` : '—' },
          { label: 'Tempo', value: s.durText }
        ];
        let y = 520;
        for (const b of blocks) {
          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          ctx.font = '600 42px Inter, sans-serif';
          ctx.fillText(b.label, cx, y);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '800 108px "Barlow Condensed", sans-serif';
          ctx.fillText(b.value, cx, y + 96);
          y += 235;
        }
        drawShoeIcon(ctx, cx, y + 36, 118, '#A3E635', true);
        drawBrandBadge(ctx, cx, y + 145, 1.25);
      }
    },
    {
      id: 'time_stamp',
      name: 'Horário & Data',
      badge: 'NOVIDADE',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        const cx = W / 2;
        const cy = H / 2;
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.font = '700 34px "JetBrains Mono", monospace';
        ctx.fillText(formatDateShort(s.date), cx, cy - 115);

        // Pílula escura translúcida elegante
        ctx.save();
        ctx.fillStyle = 'rgba(11,14,20,0.42)';
        ctx.strokeStyle = 'rgba(163,230,53,0.75)';
        ctx.lineWidth = 4;
        drawRoundedRect(ctx, cx - 280, cy - 72, 560, 150, 75);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        drawShoeIcon(ctx, cx - 170, cy + 4, 72, '#A3E635', true);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 104px "Barlow Condensed", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(s.time || '07:00', cx - 105, cy + 36);

        drawBrandBadge(ctx, cx, cy + 140, 1.05);
      }
    },
    {
      id: 'weather',
      name: 'Clima & Temperatura',
      badge: 'NOVIDADE',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        const cx = W / 2;
        const cy = H / 2;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#A3E635';
        ctx.font = '800 120px "Barlow Condensed", sans-serif';
        const tempTxt = s.weatherTempC !== null && s.weatherTempC !== undefined ? `${s.weatherTempC} °C` : `${fmtNum(s.distanceKm, 2)} km`;
        ctx.fillText(`☀️ ${tempTxt}`, cx, cy - 10);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 44px Inter, sans-serif';
        ctx.fillText(s.titleUpper, cx, cy + 68);
        drawBrandBadge(ctx, cx, cy + 145, 1.1);
      }
    },
    {
      id: 'location',
      name: 'Localização',
      badge: 'NOVIDADE',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        const cx = W / 2;
        const cy = H / 2;
        const loc = s.locationName || 'Brasil';
        const parts = loc.split(',').map((t) => t.trim());
        ctx.textAlign = 'center';
        ctx.fillStyle = '#A3E635';
        ctx.font = '800 94px "Barlow Condensed", sans-serif';
        ctx.fillText(`📍 ${parts[0] || loc}`, cx, cy - 12);
        if (parts[1]) {
          ctx.fillStyle = 'rgba(255,255,255,0.9)';
          ctx.font = '600 44px Inter, sans-serif';
          ctx.fillText(parts[1], cx, cy + 54);
        }
        drawBrandBadge(ctx, cx, cy + 132, 1.05);
      }
    },
    {
      id: 'horizontal_bar',
      name: 'Barra Horizontal',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        const cy = H / 2;
        drawBrandBadge(ctx, W / 2, cy - 120, 1.1);
        const cols = [
          { label: 'Distância', val: `${fmtNum(s.distanceKm, 2)} km` },
          { label: 'Ritmo', val: s.pace ? `${s.pace} /km` : '—' },
          { label: 'Tempo', val: s.durText }
        ];
        const xs = [210, 540, 870];
        ctx.textAlign = 'center';
        cols.forEach((c, i) => {
          ctx.fillStyle = 'rgba(255,255,255,0.82)';
          ctx.font = '600 32px Inter, sans-serif';
          ctx.fillText(c.label, xs[i], cy - 20);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '800 72px "Barlow Condensed", sans-serif';
          ctx.fillText(c.val, xs[i], cy + 55);
        });
      }
    },
    {
      id: 'shoe_neon',
      name: 'Tênis Neon',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        const cx = W / 2;
        drawShoeIcon(ctx, cx, 780, 320, '#A3E635', true);
        drawBrandBadge(ctx, cx, 1020, 1.2);
        const cols = [
          { label: 'Distância', val: `${fmtNum(s.distanceKm, 2)} km` },
          { label: 'Ritmo', val: s.pace ? `${s.pace}/km` : '—' },
          { label: 'Tempo', val: s.durText }
        ];
        const xs = [220, 540, 860];
        ctx.textAlign = 'center';
        cols.forEach((c, i) => {
          ctx.fillStyle = 'rgba(255,255,255,0.85)';
          ctx.font = '600 30px Inter, sans-serif';
          ctx.fillText(c.label, xs[i], 1105);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '800 66px "Barlow Condensed", sans-serif';
          ctx.fillText(c.val, xs[i], 1175);
        });
      }
    },
    {
      id: 'route_transparent',
      name: 'Rota + Métricas',
      badge: 'MAPA',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        const cx = W / 2;
        if (s.routePoints && s.routePoints.length >= 2) {
          drawRouteShape(ctx, s.routePoints, 180, 420, 720, 560, '#A3E635', 14);
        } else {
          drawShoeIcon(ctx, cx, 700, 260, '#A3E635', true);
        }
        ctx.textAlign = 'center';
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 68px "Barlow Condensed", sans-serif';
        ctx.fillText(s.titleUpper, cx, 1090);

        const cols = [
          { label: 'Distância', val: `${fmtNum(s.distanceKm, 2)} km` },
          { label: 'Ritmo', val: s.pace ? `${s.pace}/km` : '—' },
          { label: 'Calorias', val: `${Math.round(s.caloriesKcal || 0)} kcal` }
        ];
        const xs = [220, 540, 860];
        cols.forEach((c, i) => {
          ctx.fillStyle = 'rgba(255,255,255,0.82)';
          ctx.font = '600 30px Inter, sans-serif';
          ctx.fillText(c.label, xs[i], 1185);
          ctx.fillStyle = '#A3E635';
          ctx.font = '800 68px "Barlow Condensed", sans-serif';
          ctx.fillText(c.val, xs[i], 1258);
        });
        drawBrandBadge(ctx, cx, 1365, 1.1);
      }
    },
    {
      id: 'weekday_card',
      name: 'Dia da Semana',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        const cx = W / 2;
        const cy = H / 2;
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 6;
        ctx.fillStyle = 'rgba(11,14,20,0.38)';
        drawRoundedRect(ctx, cx - 290, cy - 280, 580, 560, 34);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        drawShoeIcon(ctx, cx, cy - 115, 132, '#A3E635', true);
        ctx.textAlign = 'center';
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '800 84px "Barlow Condensed", sans-serif';
        ctx.fillText(getWeekdayPt(s.date), cx, cy + 45);
        ctx.fillStyle = '#A3E635';
        ctx.font = '700 54px "JetBrains Mono", monospace';
        ctx.fillText(`${fmtNum(s.distanceKm, 2)} km · ${s.durText}`, cx, cy + 128);
        drawBrandBadge(ctx, cx, cy + 215, 0.95);
      }
    },
    {
      id: 'vertical_full',
      name: 'Coluna Completa',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        const cx = W / 2;
        drawBrandBadge(ctx, cx, 420, 1.2);
        const rows = [
          { label: 'Distância', val: `${fmtNum(s.distanceKm, 2)} km` },
          { label: 'Ritmo médio', val: s.pace ? `${s.pace} /km` : '—' },
          { label: 'Tempo', val: s.durText },
          { label: 'Ganho de elevação', val: `+${Math.round(s.elevationGainM || 0)} m` },
          { label: 'Calorias', val: `${Math.round(s.caloriesKcal || 0)} kcal` }
        ];
        if (s.maxElevationM !== null && s.maxElevationM !== undefined) {
          rows[4] = { label: 'Elevação máxima', val: `${Math.round(s.maxElevationM)} m` };
        }
        ctx.textAlign = 'center';
        let y = 555;
        for (const r of rows) {
          ctx.fillStyle = 'rgba(255,255,255,0.82)';
          ctx.font = '600 34px Inter, sans-serif';
          ctx.fillText(r.label, cx, y);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '800 84px "Barlow Condensed", sans-serif';
          ctx.fillText(r.val, cx, y + 76);
          y += 188;
        }
      }
    },
    {
      id: 'pills_pack',
      name: 'Etiquetas / Pílulas',
      render(ctx, W, H, s) {
        prepTextShadow(ctx);
        const cx = W / 2;
        const pills = [
          s.titleUpper.slice(0, 22),
          `${fmtNum(s.distanceKm, 2)} KM`,
          s.pace ? `${s.pace} /KM` : 'CARDIO',
          s.durText,
          `${Math.round(s.caloriesKcal || 0)} KCAL`,
          `+${Math.round(s.elevationGainM || 0)}M ELEV`
        ];
        let y = 760;
        ctx.textAlign = 'center';
        for (let row = 0; row < 3; row++) {
          const left = pills[row * 2];
          const right = pills[row * 2 + 1];
          [left, right].forEach((txt, col) => {
            const x = col === 0 ? cx - 245 : cx + 245;
            ctx.save();
            ctx.fillStyle = col === 0 && row === 0 ? '#A3E635' : 'rgba(11,14,20,0.52)';
            ctx.strokeStyle = col === 0 && row === 0 ? '#A3E635' : '#FFFFFF';
            ctx.lineWidth = 4;
            drawRoundedRect(ctx, x - 220, y - 50, 440, 96, 48);
            ctx.fill();
            ctx.stroke();
            ctx.restore();

            ctx.fillStyle = col === 0 && row === 0 ? '#1A2E05' : '#FFFFFF';
            ctx.font = '800 42px "Barlow Condensed", sans-serif';
            ctx.fillText(txt, x, y + 14);
          });
          y += 126;
        }
        drawBrandBadge(ctx, cx, y + 60, 1.15);
      }
    }
  ];

  function prepareSessionData(session) {
    const durText = session.durationText || (global.NutriGpsTracker ? global.NutriGpsTracker.formatClock(session.durationSec || 0) : '00:00');
    const pts = session.hideStartEnd && global.NutriGpsTracker
      ? global.NutriGpsTracker.trimRoutePrivacy(session.routePoints || [], 180)
      : (session.routePoints || []);
    return {
      ...session,
      durText,
      routePoints: pts,
      titleUpper: String(session.title || 'CORRIDA').toUpperCase()
    };
  }

  function renderStickerDataUrl(templateId, session, width = 1080, height = 1920) {
    const tpl = TEMPLATES.find((t) => t.id === templateId) || TEMPLATES[0];
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    const scale = width / 1080;
    ctx.scale(scale, scale);
    tpl.render(ctx, 1080, 1920, prepareSessionData(session));
    ctx.restore();
    return canvas.toDataURL('image/png');
  }

  function getNativeSharePlugin() {
    try {
      const cap = global.Capacitor;
      if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
        return cap.Plugins?.NutriShare || null;
      }
    } catch { /* ignore */ }
    return null;
  }

  async function dataUrlToBlob(dataUrl) {
    const res = await fetch(dataUrl);
    return res.blob();
  }

  async function saveStickerPng(templateId, session) {
    const dataUrl = renderStickerDataUrl(templateId, session, 1080, 1920);
    const filename = `nutritrack-${templateId}-${session.date || 'run'}.png`;
    const nativePlugin = getNativeSharePlugin();
    if (nativePlugin && typeof nativePlugin.saveImageToGallery === 'function') {
      const base64 = dataUrl.split(',')[1];
      await Promise.resolve(nativePlugin.saveImageToGallery({ base64, filename }));
      return { saved: true, native: true, filename };
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return { saved: true, native: false, filename };
  }

  async function copyStickerPng(templateId, session) {
    const dataUrl = renderStickerDataUrl(templateId, session, 1080, 1920);
    if (navigator.clipboard && typeof global.ClipboardItem !== 'undefined') {
      try {
        const blob = await dataUrlToBlob(dataUrl);
        await navigator.clipboard.write([new global.ClipboardItem({ 'image/png': blob })]);
        return { copied: true, mode: 'clipboard' };
      } catch { /* fallback abaixo */ }
    }
    return shareStickerNative(templateId, session);
  }

  async function shareStickerNative(templateId, session) {
    const dataUrl = renderStickerDataUrl(templateId, session, 1080, 1920);
    const filename = `nutritrack-sticker-${templateId}.png`;
    const summaryText = `🏃 ${session.title || 'Corrida'} · ${fmtNum(session.distanceKm, 2)} km · Ritmo ${session.pace || '—'}/km · NutriTrack Pro`;

    const nativePlugin = getNativeSharePlugin();
    if (nativePlugin && typeof nativePlugin.shareImage === 'function') {
      const base64 = dataUrl.split(',')[1];
      await Promise.resolve(nativePlugin.shareImage({ base64, filename, text: summaryText }));
      return { shared: true, native: true };
    }

    if (navigator.share) {
      try {
        const blob = await dataUrlToBlob(dataUrl);
        const file = new File([blob], filename, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: session.title || 'Corrida NutriTrack Pro', text: summaryText });
          return { shared: true, native: false };
        }
      } catch (err) {
        if (err?.name === 'AbortError') return { shared: false, cancelled: true };
      }
    }

    await saveStickerPng(templateId, session);
    return { shared: false, downloaded: true };
  }

  global.NutriRunStickers = {
    TEMPLATES,
    renderStickerDataUrl,
    saveStickerPng,
    copyStickerPng,
    shareStickerNative
  };
})(window);
