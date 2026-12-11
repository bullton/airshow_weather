import { clamp, num, recomputeDerivedHour, round } from './meteo.mjs';

export const STATION_WEIGHTS = {
  VMMC: 0.65, // 澳门国际机场 ~23 km
  VHHH: 0.20, // 香港国际机场 ~60 km
  ZGSZ: 0.15, // 深圳宝安机场 ~65 km
};

const MAX_METAR_AGE_MS = 3 * 3600 * 1000;
const NOWCAST_HORIZON_HOURS = 6;
const NOWCAST_MAX_BLEND = 0.70;

function parseVisibilityKm(visib, rawOb = '') {
  if (typeof visib === 'number' && Number.isFinite(visib)) {
    return round(visib * 1.60934, 1);
  }
  const text = String(visib ?? '').trim();
  if (/^\d+(\.\d+)?\+$/.test(text)) {
    return round(Number(text.replace('+', '')) * 1.60934, 1);
  }
  if (/^\d+(\.\d+)?$/.test(text)) {
    return round(Number(text) * 1.60934, 1);
  }
  if (/\bCAVOK\b/.test(rawOb)) return 10;
  const metricMatch = rawOb.match(/\b(\d{4})\b/);
  if (metricMatch) {
    const meters = Number(metricMatch[1]);
    if (meters === 9999) return 10;
    if (meters >= 50 && meters <= 9999) return round(meters / 1000, 1);
  }
  return null;
}

function parseMetarClouds(clouds = [], rawOb = '') {
  let ceilingM = null;
  let scatteredBaseM = null;
  let lowestBaseM = null;
  let cbBaseM = null;

  const consider = (cover, baseM, isCb) => {
    if (baseM == null || !Number.isFinite(baseM)) return;
    if (lowestBaseM == null || baseM < lowestBaseM) lowestBaseM = baseM;
    if (isCb && (cbBaseM == null || baseM < cbBaseM)) cbBaseM = baseM;
    if (cover === 'BKN' || cover === 'OVC' || cover === 'VV') {
      if (ceilingM == null || baseM < ceilingM) ceilingM = baseM;
    } else if (cover === 'SCT') {
      if (scatteredBaseM == null || baseM < scatteredBaseM) scatteredBaseM = baseM;
    }
  };

  const list = Array.isArray(clouds) ? clouds : [];
  for (const layer of list) {
    const cover = String(layer?.cover || '').toUpperCase();
    const baseFt = num(layer?.base);
    if (baseFt == null) continue;
    const type = String(layer?.type || layer?.cloudType || '').toUpperCase();
    consider(cover, Math.round(baseFt * 0.3048), /CB|TCU/.test(type));
  }

  if (rawOb) {
    const regex = /\b(FEW|SCT|BKN|OVC|VV)(\d{3})(CB|TCU)?\b/g;
    let m;
    while ((m = regex.exec(rawOb)) !== null) {
      const baseM = Math.round(Number(m[2]) * 100 * 0.3048);
      consider(m[1], baseM, m[3] === 'CB' || m[3] === 'TCU');
    }
  }

  return {
    ceilingM,
    scatteredBaseM,
    lowestCloudBaseM: lowestBaseM,
    cbBaseM,
    hasCb: cbBaseM != null,
  };
}

export function parseMetar(report) {
  if (!report?.icaoId) return null;
  const rawOb = String(report.rawOb || '');
  const wspdKt = num(report.wspd);
  let wgstKt = num(report.wgst);
  if (wgstKt == null) {
    const gm = rawOb.match(/\b(?:\d{3}|VRB)\d{2,3}G(\d{2,3})(KT|MPS)\b/);
    if (gm) {
      wgstKt = gm[2] === 'MPS' ? Number(gm[1]) * 1.94384 : Number(gm[1]);
    }
  }
  const windKmh = wspdKt != null ? round(wspdKt * 1.852, 1) : null;
  const gustKmh = wgstKt != null ? round(wgstKt * 1.852, 1) : windKmh;
  const visKm = parseVisibilityKm(report.visib, rawOb);
  const {
    ceilingM,
    scatteredBaseM,
    lowestCloudBaseM,
    cbBaseM,
    hasCb,
  } = parseMetarClouds(report.clouds, rawOb);

  const hasTs = /\b[+-]?(?:VC)?TS[A-Z]*\b/.test(rawOb);
  const hasHeavyRain = /\+(?:SH)?RA\b/.test(rawOb);
  const hasRain = /\b[+-]?(?:SH)?(?:RA|DZ)\b/.test(rawOb);
  const hasFog = /\b(?:FG|BR|MIFG|BCFG)\b/.test(rawOb);

  return {
    icaoId: report.icaoId,
    name: report.name || report.icaoId,
    reportTime: report.reportTime || null,
    temp: num(report.temp),
    dewp: num(report.dewp),
    windDir: num(report.wdir),
    windKmh,
    gustKmh,
    visKm,
    ceilingM,
    scatteredBaseM,
    lowestCloudBaseM,
    cbBaseM,
    hasCb,
    hasTs,
    hasHeavyRain,
    hasRain,
    hasFog,
    fltCat: report.fltCat || '—',
    rawOb,
  };
}

function parseTafPeriodRange(token, baseDateUtc) {
  const m = token.match(/^(\d{2})(\d{2})\/(\d{2})(\d{2})$/);
  if (!m) return null;
  const d1 = Number(m[1]);
  const h1 = Number(m[2]);
  const d2 = Number(m[3]);
  const h2 = Number(m[4]);
  const year = baseDateUtc.getUTCFullYear();
  const month = baseDateUtc.getUTCMonth();

  const resolveDate = (day, hour) => {
    let candidate = Date.UTC(year, month, day, hour, 0, 0);
    const diff = candidate - baseDateUtc.getTime();
    if (diff < -15 * 86400 * 1000) candidate = Date.UTC(year, month + 1, day, hour, 0, 0);
    else if (diff > 15 * 86400 * 1000) candidate = Date.UTC(year, month - 1, day, hour, 0, 0);
    return candidate;
  };

  return { startMs: resolveDate(d1, h1), endMs: resolveDate(d2, h2) };
}

export function parseTaf(report, nowMs = Date.now()) {
  if (!report?.icaoId || !report.rawTAF) return [];
  const raw = String(report.rawTAF).replace(/\s+/g, ' ').trim();
  const baseDateUtc = new Date(report.issueTime || nowMs);
  if (Number.isNaN(baseDateUtc.getTime())) return [];

  const segments = raw.split(/(?=\b(?:TEMPO|BECMG|FM\d{6}|PROB[34]0\s+TEMPO|PROB[34]0)\b)/);
  const alerts = [];

  for (const seg of segments) {
    const periodMatch = seg.match(/\b(\d{4}\/\d{4})\b/);
    let range = periodMatch ? parseTafPeriodRange(periodMatch[1], baseDateUtc) : null;
    if (!range) {
      const fmMatch = seg.match(/\bFM(\d{2})(\d{2})(\d{2})\b/);
      if (fmMatch) {
        const startMs = Date.UTC(
          baseDateUtc.getUTCFullYear(),
          baseDateUtc.getUTCMonth(),
          Number(fmMatch[1]),
          Number(fmMatch[2]),
          Number(fmMatch[3]),
        );
        range = { startMs, endMs: startMs + 6 * 3600 * 1000 };
      }
    }
    if (!range && report.validTimeFrom && report.validTimeTo) {
      const s = Date.parse(report.validTimeFrom);
      const e = Date.parse(report.validTimeTo);
      if (Number.isFinite(s) && Number.isFinite(e)) range = { startMs: s, endMs: e };
    }
    if (!range) continue;

    const kind = seg.startsWith('TEMPO') || seg.includes('PROB') ? 'TEMPO' : (seg.startsWith('BECMG') ? 'BECMG' : 'BASE');

    if (/\b[+-]?(?:VC)?TS[A-Z]*\b/.test(seg)) {
      alerts.push({ station: report.icaoId, type: 'ts', label: `${report.icaoId} TAF 雷暴(${kind})`, ...range });
    }
    if (/\+(?:SH)?RA\b/.test(seg)) {
      alerts.push({ station: report.icaoId, type: 'heavyRain', label: `${report.icaoId} TAF 强降水(${kind})`, ...range });
    }
    const cloudMatches = [...seg.matchAll(/\b(BKN|OVC|VV)(\d{3})\b/g)];
    for (const cm of cloudMatches) {
      const ceilM = Math.round(Number(cm[2]) * 100 * 0.3048);
      if (ceilM <= 460) {
        alerts.push({
          station: report.icaoId,
          type: 'lowCeiling',
          ceilingM: ceilM,
          label: `${report.icaoId} TAF 低云 ${ceilM}m(${kind})`,
          ...range,
        });
      }
    }
    const visMatch = seg.match(/\b([0-4]\d{3})\b/);
    if (visMatch && !seg.includes(`${visMatch[1]}/`)) {
      const visKm = round(Number(visMatch[1]) / 1000, 1);
      if (visKm <= 4.5) {
        alerts.push({
          station: report.icaoId,
          type: 'lowVis',
          visKm,
          label: `${report.icaoId} TAF 低能见度 ${visKm}km(${kind})`,
          ...range,
        });
      }
    }
  }

  return alerts;
}

export function applyNowcastCalibration(hours, aviation, nowIso = new Date().toISOString()) {
  const nowMs = Date.parse(nowIso);
  const summary = {
    applied: false,
    stations: [],
    obsVisKm: null,
    obsCeilingM: null,
    obsLowestBaseM: null,
    obsCbBaseM: null,
    obsHasCb: false,
    obsGustKmh: null,
    visBiasKm: null,
    ceilingBiasM: null,
    ceilingCapM: null,
    gustBiasKmh: null,
    tafAlertsCount: 0,
    note: '未触发实况校准',
  };
  if (!Array.isArray(hours) || !hours.length || !Number.isFinite(nowMs)) return summary;

  const metars = (aviation?.metar || []).map(parseMetar).filter(Boolean);
  const tafs = (aviation?.taf || []).flatMap((t) => parseTaf(t, nowMs));

  // Attach TAF alerts to matching future forecast hours
  let tafHits = 0;
  for (const hour of hours) {
    const hStart = Date.parse(`${hour.time}:00+08:00`);
    const hEnd = hStart + 3600 * 1000;
    if (!Number.isFinite(hStart)) continue;
    hour.tafAlerts = [];
    for (const alert of tafs) {
      if (alert.startMs < hEnd && alert.endMs > hStart) {
        if (!hour.tafAlerts.some((a) => a.type === alert.type && a.station === alert.station)) {
          hour.tafAlerts.push(alert);
          tafHits += 1;
        }
      }
    }
  }
  summary.tafAlertsCount = tafHits;

  const fresh = metars.filter((m) => {
    const ts = Date.parse(m.reportTime || '');
    return Number.isFinite(ts) && Math.abs(nowMs - ts) <= MAX_METAR_AGE_MS && STATION_WEIGHTS[m.icaoId];
  });
  if (!fresh.length) return summary;

  const weightedMean = (getter) => {
    let sum = 0;
    let wSum = 0;
    for (const m of fresh) {
      const val = getter(m);
      if (val == null) continue;
      const w = STATION_WEIGHTS[m.icaoId] || 0.1;
      sum += val * w;
      wSum += w;
    }
    return wSum > 0 ? sum / wSum : null;
  };

  const obsVisKm = round(weightedMean((m) => m.visKm), 1);
  const obsCeilingM = round(weightedMean((m) => m.ceilingM), 0);
  const obsScatteredBaseM = round(weightedMean((m) => m.scatteredBaseM), 0);
  const obsLowestBaseM = round(weightedMean((m) => m.lowestCloudBaseM), 0);
  const obsCbBaseM = round(weightedMean((m) => m.cbBaseM), 0);
  const obsGustKmh = round(weightedMean((m) => m.gustKmh), 1);
  const obsHasCb = fresh.some((m) => m.hasCb);
  const vmmcHasCb = fresh.some((m) => m.icaoId === 'VMMC' && m.hasCb);
  const obsHasTs = fresh.some((m) => m.hasTs);
  const vmmcHasTs = fresh.some((m) => m.icaoId === 'VMMC' && m.hasTs);
  const obsHasFog = fresh.some((m) => m.icaoId === 'VMMC' && m.hasFog);
  // Convective thunderstorms have sharp 10-30km spatial gradients (e.g., Jinwan on rainband edge while VMMC/VHHH sit in core):
  // damp cross-station extrapolation blend & horizon when nearby TS is active!
  const effectiveMaxBlend = obsHasTs ? 0.32 : NOWCAST_MAX_BLEND;
  const effectiveHorizon = obsHasTs ? 3 : NOWCAST_HORIZON_HOURS;

  // Locate current forecast hour nearest to nowMs (within 90 min)
  let currentIdx = -1;
  let bestDiff = Infinity;
  for (let i = 0; i < hours.length; i += 1) {
    const ts = Date.parse(`${hours[i].time}:00+08:00`);
    if (!Number.isFinite(ts)) continue;
    const diff = Math.abs(ts - nowMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      currentIdx = i;
    }
  }
  if (currentIdx < 0 || bestDiff > 90 * 60 * 1000) return summary;

  const ref = hours[currentIdx];
  const visBiasKm = obsVisKm != null && ref.visKm != null
    ? round(clamp(obsVisKm - ref.visKm, -8, 6), 1)
    : null;
  const gustBiasKmh = obsGustKmh != null && ref.gust != null
    ? round(clamp(obsGustKmh - ref.gust, -15, 22), 1)
    : null;

  // Signals from surrounding airports:
  // 1) Convective CB, observed low BKN/OVC (<= 600m), or dense low SCT (<= 350m with vis < 6km) block optimistic UPWARD ceiling bias.
  //    By contrast, benign FEW006 scud beneath a high BKN045 (1372m) VFR deck (e.g., Dec 11) must NOT prevent lifting a false 100m NWP ceiling!
  // 2) Only real convective CB, observed low BKN/OVC (<= 600m), or dense low SCT (<= 350m, vis < 6km) triggers a downward cap.
  const blockPositiveCeiling = obsHasCb
    || (obsCeilingM != null && obsCeilingM <= 600)
    || (obsScatteredBaseM != null && obsScatteredBaseM <= 350 && obsVisKm != null && obsVisKm < 6);
  const hardLowCloudCap = obsHasCb
    || (obsCeilingM != null && obsCeilingM <= 600)
    || (obsScatteredBaseM != null && obsScatteredBaseM <= 350 && obsVisKm != null && obsVisKm < 6 && ref.ceilingM != null);
  let ceilingBiasM = null;
  let injectCeilingM = null;
  let ceilingCapM = null;

  if (hardLowCloudCap) {
    let anchor;
    if (obsHasCb) anchor = Math.max(obsCbBaseM ?? 0, obsLowestBaseM ?? 0);
    else if (obsCeilingM != null && obsCeilingM <= 600) anchor = obsCeilingM;
    else anchor = obsScatteredBaseM;
    if (anchor != null) {
      const margin = obsHasCb ? (vmmcHasCb ? 150 : 250) : (obsCeilingM != null && obsCeilingM <= 600 ? 100 : 200);
      ceilingCapM = Math.round(anchor + margin);
    }
  } else if (obsCeilingM != null && ref.ceilingM != null) {
    const rawBias = Math.round(clamp(obsCeilingM - ref.ceilingM, -800, 650));
    ceilingBiasM = blockPositiveCeiling && rawBias > 0 ? null : rawBias;
  } else if (obsCeilingM == null && obsVisKm != null && obsVisKm >= 8 && !obsHasCb && ref.ceilingM != null && ref.ceilingM < 600) {
    // VFR 8-10km+ with only FEW/SCT (no BKN ceiling at all, e.g., Dec 10/11 VMMC): gently lift overly pessimistic NWP ceiling
    const target = Math.max(1000, (obsScatteredBaseM ?? 450) * 2);
    ceilingBiasM = Math.round(clamp(target - ref.ceilingM, 0, 650));
  } else if (obsCeilingM != null && obsCeilingM <= 1500 && ref.ceilingM == null) {
    injectCeilingM = obsCeilingM;
  }

  let touched = 0;
  let visApplied = false;
  let gustApplied = false;
  let capApplied = false;
  let ceilBiasApplied = false;
  let injectApplied = false;

  for (let i = 0; i < hours.length; i += 1) {
    const ts = Date.parse(`${hours[i].time}:00+08:00`);
    if (!Number.isFinite(ts)) continue;
    const leadHours = (ts - nowMs) / 3600000;
    if (leadHours < -0.75 || leadHours > effectiveHorizon) continue;

    const effLead = Math.max(0, leadHours);
    const weight = Math.max(0, 1 - effLead / effectiveHorizon) * effectiveMaxBlend;
    if (weight <= 0.05) continue;

    const h = hours[i];
    // Distance-aware severe TAF gate: trigger on near-field VMMC OR >=2 stations simultaneously
    const severeAlerts = Array.isArray(h.tafAlerts)
      ? h.tafAlerts.filter((a) => ['ts', 'heavyRain', 'lowVis'].includes(a.type))
      : [];
    const severeStations = new Set(severeAlerts.map((a) => a.station));
    const severeTaf = severeStations.has('VMMC') || severeStations.size >= 2;
    let changed = false;

    if (visBiasKm != null && Math.abs(visBiasKm) >= 0.4 && h.visKm != null) {
      const bias = severeTaf && visBiasKm > 0 ? 0 : visBiasKm;
      if (bias !== 0) {
        h.visKm = round(clamp(h.visKm + bias * weight, 0.5, 25), 1);
        visApplied = true;
        changed = true;
      }
    }
    if (gustBiasKmh != null && Math.abs(gustBiasKmh) >= 2 && h.gust != null) {
      const bias = severeTaf && gustBiasKmh < 0 ? 0 : gustBiasKmh;
      if (bias !== 0) {
        h.gust = round(Math.max(h.wind ?? 0, h.gust + bias * weight), 1);
        gustApplied = true;
        changed = true;
      }
    }
    if (ceilingCapM != null) {
      const cap = Math.round(ceilingCapM + effLead * 40);
      if (h.ceilingM != null && h.ceilingM > cap) {
        h.ceilingOverrideM = cap;
        capApplied = true;
        changed = true;
      } else if (h.ceilingM == null && (obsHasCb || (obsCeilingM != null && obsCeilingM <= 600)) && leadHours <= Math.min(4, effectiveHorizon)) {
        h.ceilingOverrideM = Math.round(ceilingCapM + effLead * 50);
        capApplied = true;
        changed = true;
      }
    } else if (ceilingBiasM != null && Math.abs(ceilingBiasM) >= 60 && h.ceilingM != null) {
      h.ceilingOverrideM = Math.round(clamp(h.ceilingM + ceilingBiasM * weight, 60, 4000));
      ceilBiasApplied = true;
      changed = true;
    } else if (injectCeilingM != null && leadHours <= Math.min(3, effectiveHorizon) && h.ceilingM == null) {
      h.ceilingOverrideM = Math.round(injectCeilingM + effLead * 180);
      injectApplied = true;
      changed = true;
    }
    if (vmmcHasTs && leadHours <= 1.0 && ![95, 96, 99].includes(h.code)) {
      h.code = 95;
      changed = true;
    }
    if (obsHasFog && leadHours <= 2 && h.visKm != null) {
      h.visKm = Math.min(h.visKm, round(Math.max(2, (obsVisKm ?? 3) + effLead * 1.2), 1));
      visApplied = true;
      changed = true;
    }

    if (changed) {
      h.nowcastApplied = true;
      recomputeDerivedHour(h);
      touched += 1;
    }
  }

  summary.applied = touched > 0;
  summary.stations = fresh.map((m) => m.icaoId);
  summary.convectiveDamped = obsHasTs;
  summary.obsVisKm = obsVisKm;
  summary.obsCeilingM = obsCeilingM;
  summary.obsLowestBaseM = obsLowestBaseM;
  summary.obsCbBaseM = obsCbBaseM;
  summary.obsHasCb = obsHasCb;
  summary.obsGustKmh = obsGustKmh;
  summary.visBiasKm = visBiasKm;
  summary.ceilingBiasM = ceilingBiasM;
  summary.ceilingCapM = ceilingCapM;
  summary.gustBiasKmh = gustBiasKmh;

  const bits = [];
  if (visApplied && visBiasKm != null && Math.abs(visBiasKm) >= 0.4) bits.push(`能见度 ${visBiasKm > 0 ? '+' : ''}${visBiasKm}km`);
  if (capApplied && ceilingCapM != null) bits.push(`低云/CB 封顶 ${ceilingCapM}m，不上调云底`);
  else if (ceilBiasApplied && ceilingBiasM != null && Math.abs(ceilingBiasM) >= 60) bits.push(`云底 ${ceilingBiasM > 0 ? '+' : ''}${ceilingBiasM}m`);
  else if (injectApplied && injectCeilingM != null) bits.push(`实测低云 ${injectCeilingM}m`);
  if (gustApplied && gustBiasKmh != null && Math.abs(gustBiasKmh) >= 2) bits.push(`阵风 ${gustBiasKmh > 0 ? '+' : ''}${gustBiasKmh}km/h`);

  summary.note = summary.applied
    ? `已融合 ${summary.stations.join('/')} 实况校准未来 ${effectiveHorizon}h（${bits.join('，') || '微调'}）${obsHasTs ? '；周边存在局地雷暴空间梯度大，已自动降权防跨站误差' : ''}`
    : `已核验 ${summary.stations.join('/')} 实况，与当前数值预报基本一致`;

  return summary;
}
