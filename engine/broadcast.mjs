import {
  AIRSHOW_END,
  AIRSHOW_START,
  WX_TEXT,
  round,
} from './meteo.mjs';
import { CONSENSUS_MODEL_KEYS } from './consensus.mjs';
import { SHOW_LEVELS, analyzeAllModels } from './aircraft-models.mjs';
import { parseMetar, parseTaf } from './nowcast.mjs';

const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function pad2(v) {
  return String(Math.max(0, Math.min(99, Math.floor(v)))).padStart(2, '0');
}

function shanghaiToday(nowIso = new Date().toISOString()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowIso));
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function weekdayZh(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

function shanghaiStamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).replace(/\//g, '-');
}

function resolveTargetDates(dateSpec, availableDates, nowIso) {
  const spec = String(dateSpec || 'today').trim().toLowerCase();
  const today = shanghaiToday(nowIso);
  const tomorrow = addDays(today, 1);

  if (spec === 'all' || spec === 'airshow') {
    const core = availableDates.filter((d) => d >= AIRSHOW_START && d <= AIRSHOW_END);
    return core.length ? core : availableDates;
  }
  if (spec === 'today') {
    if (availableDates.includes(today)) return [today];
    return availableDates.filter((d) => d >= AIRSHOW_START && d <= AIRSHOW_END).slice(0, 1);
  }
  if (spec === 'tomorrow') {
    if (availableDates.includes(tomorrow)) return [tomorrow];
    return availableDates.filter((d) => d >= AIRSHOW_START && d <= AIRSHOW_END).slice(0, 1);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(spec)) {
    return availableDates.includes(spec) ? [spec] : [];
  }
  if (/^\d{1,2}[-/]\d{1,2}$/.test(spec)) {
    const [m, d] = spec.split(/[-/]/).map(Number);
    const full = `2026-${pad2(m)}-${pad2(d)}`;
    return availableDates.includes(full) ? [full] : [];
  }
  return availableDates.includes(today) ? [today] : availableDates.slice(0, 1);
}

export function buildBroadcastPayload(data, options = {}) {
  const nowIso = options.nowIso || data?.generatedAt || new Date().toISOString();
  const dateSpec = options.dateSpec || 'today';
  const analyses = analyzeAllModels(data, { viewKey: 'mixed', nowIso });
  const primary = analyses.consensus || analyses.best;
  if (!primary || !primary.days.size) {
    throw new Error('缺少可用逐小时预报数据');
  }

  const availableDates = [...primary.days.keys()].sort();
  const targetDates = resolveTargetDates(dateSpec, availableDates, nowIso);
  const nowMs = Date.parse(nowIso);

  const observations = {
    nowcast: primary.nowcast || null,
    metar: (data.aviation?.metar || []).map(parseMetar).filter(Boolean).map((m) => ({
      icaoId: m.icaoId,
      reportTime: shanghaiStamp(m.reportTime),
      fltCat: m.fltCat,
      visKm: m.visKm,
      ceilingM: m.ceilingM,
      scatteredBaseM: m.scatteredBaseM,
      lowestCloudBaseM: m.lowestCloudBaseM,
      cbBaseM: m.cbBaseM,
      hasCb: m.hasCb,
      windDir: m.windDir,
      windKmh: m.windKmh,
      gustKmh: m.gustKmh,
      temp: m.temp,
      dewp: m.dewp,
      hasTs: m.hasTs,
      hasRain: m.hasRain,
      hasFog: m.hasFog,
      rawOb: m.rawOb,
    })),
    taf: (data.aviation?.taf || []).map((t) => ({
      icaoId: t.icaoId,
      issueTime: shanghaiStamp(t.issueTime),
      rawTAF: t.rawTAF,
      alerts: parseTaf(t, nowMs).map((a) => ({
        type: a.type,
        label: a.label,
        start: shanghaiStamp(new Date(a.startMs).toISOString()),
        end: shanghaiStamp(new Date(a.endMs).toISOString()),
      })),
    })),
  };

  const days = targetDates.map((date) => {
    const day = primary.days.get(date);
    const modelScores = {};
    const validScores = [];
    for (const key of CONSENSUS_MODEL_KEYS) {
      const other = analyses[key]?.days.get(date);
      if (!other) continue;
      validScores.push(other.score);
      modelScores[key] = {
        score: other.score,
        suit: other.risk.suit,
        baseMin: other.baseMin != null ? Math.round(other.baseMin) : null,
        visMin: other.visMin != null ? round(other.visMin, 1) : null,
        gustMax: other.gustMax != null ? Math.round(other.gustMax) : null,
        precipSum: other.precipSum,
        tsHours: other.tsHours,
      };
    }

    const spread = validScores.length >= 2 ? Math.max(...validScores) - Math.min(...validScores) : null;
    const confidence = validScores.length < 3 ? '低' : (spread <= 12 ? '高' : spread <= 25 ? '中' : '低');

    // Include pre-show 08:00-15:00 progression so announcer can see frontal passage / clearing trend
    const trendHours = day.hours
      .filter((h) => h.hour >= 8 && h.hour <= 15)
      .map((h) => ({
        hour: `${pad2(h.hour)}:00`,
        inShow: day.displayHours.some((d) => d.hour === h.hour),
        wx: WX_TEXT[h.code] || '—',
        ts: [95, 96, 99].includes(h.code),
        ceilingM: h.ceilingM != null ? Math.round(h.ceilingM) : null,
        ceilingType: h.ceilingType,
        scatteredBaseM: h.scatteredBaseM != null ? Math.round(h.scatteredBaseM) : null,
        visKm: h.visKm != null ? round(h.visKm, 1) : null,
        temp: h.temp != null ? round(h.temp, 1) : null,
        dewp: h.dewp != null ? round(h.dewp, 1) : null,
        windDir: h.windDir != null ? Math.round(h.windDir) : null,
        windKmh: h.wind != null ? Math.round(h.wind) : null,
        gustKmh: h.gust != null ? Math.round(h.gust) : null,
        xwKt: h.cw?.xwGustKt != null ? round(h.cw.xwGustKt, 1) : null,
        onCrowdWind: Boolean(h.onCrowdWind),
        shearLowKt: h.shearLowKt != null ? round(h.shearLowKt, 1) : null,
        precipMm: h.precip != null ? round(h.precip, 1) : 0,
        cloudPct: h.cloud != null ? Math.round(h.cloud) : null,
        cape: h.cape != null ? Math.round(h.cape) : null,
        nowcastApplied: Boolean(h.nowcastApplied),
        tafAlerts: (h.tafAlerts || []).map((a) => a.label),
      }));

    const aircraftPlans = (day.activeModelIds || []).map((id) => {
      const s = day.modelSummaries[id];
      return {
        modelId: id,
        name: s.model.short,
        aircraft: s.model.aircraft,
        level: s.level,
        levelWord: s.level != null ? SHOW_LEVELS[s.level].word : '—',
        levelLabel: s.level != null ? SHOW_LEVELS[s.level].label : '无数据',
        score: s.score,
        planLabel: s.planLabel || '—',
        bestHour: s.bestHour != null ? `${pad2(s.bestHour)}:00` : null,
        flyableHours: `${s.flyable}/${s.total}h`,
        reasons: s.reasons || [],
      };
    });

    const scheduleItems = (day.itemEvals || []).map((ev) => ({
      time: `${ev.item.start}–${ev.item.end}`,
      durationMin: ev.item.duration,
      team: ev.item.team,
      fleet: ev.item.fleet || null,
      aircraft: ev.item.aircraftTag || ev.model.aircraft,
      modelId: ev.modelId,
      level: ev.level,
      levelWord: ev.level != null ? SHOW_LEVELS[ev.level].word : '—',
      score: ev.score,
      action: ev.action,
      planLabel: ev.planLabel,
      agreement: ev.agreement?.text || null,
      cond: ev.cond,
      why: ev.why,
      viewingNotes: ev.viewingNotes || [],
    }));

    return {
      date,
      weekday: weekdayZh(date),
      score: day.score,
      suit: day.risk.suit,
      photoScore: day.photoScore,
      photoLabel: day.photoLabel,
      photoReasons: day.photoReasons || [],
      riskLabel: day.risk.label,
      overallLevel: day.overall.level,
      overallLabel: SHOW_LEVELS[day.overall.level]?.label || '—',
      overallText: day.overall.text,
      levelCounts: {
        green: day.levelCounts[0],
        yellow: day.levelCounts[1],
        orange: day.levelCounts[2],
        red: day.levelCounts[3],
      },
      confidence,
      modelSpread: spread,
      nowcastApplied: day.nowcastApplied,
      weatherSummary: {
        baseMinM: day.baseMin != null ? Math.round(day.baseMin) : null,
        baseMaxM: day.baseMax != null ? Math.round(day.baseMax) : null,
        visMinKm: day.visMin != null ? round(day.visMin, 1) : null,
        visMaxKm: day.visMax != null ? round(day.visMax, 1) : null,
        gustMaxKmh: day.gustMax != null ? Math.round(day.gustMax) : null,
        xwMaxKt: day.xwMax != null ? round(day.xwMax, 1) : null,
        shearMaxKt: day.shearMax != null ? round(day.shearMax, 1) : null,
        precipSumMm: day.precipSum ?? 0,
        cloudMeanPct: day.cloudMean,
        tsHours: day.tsHours,
        bestWindow: day.bestWindow ? `${pad2(day.bestWindow.start)}:00–${pad2(day.bestWindow.end + 1)}:00` : null,
      },
      trendHours,
      modelsComparison: modelScores,
      aircraftPlans,
      scheduleItems,
    };
  });

  const payload = {
    generatedAt: shanghaiStamp(data.generatedAt || nowIso),
    generatedAtIso: data.generatedAt || nowIso,
    site: data.site || { name: '珠海金湾机场', icao: 'ZGSD', runway: '05/23' },
    queryDate: dateSpec,
    observations,
    days,
  };

  payload.text = renderBroadcastText(payload);
  return payload;
}

export function renderBroadcastText(payload) {
  const lines = [];
  lines.push(`# 珠海航展航空气象与分机型表演预估数据包`);
  lines.push(`- 站点：${payload.site.name}（${payload.site.icao}）｜跑道 ${payload.site.runway}（方位 047°/227°，西北侧为观展区）`);
  lines.push(`- 数据时间：${payload.generatedAt}（Asia/Shanghai）`);
  if (payload.observations?.nowcast?.note) {
    lines.push(`- 临近实况校准：${payload.observations.nowcast.note}`);
  }

  if (payload.observations?.metar?.length) {
    lines.push('');
    lines.push('## 周边机场最新实况（METAR）');
    for (const m of payload.observations.metar) {
      const ceil = m.ceilingM != null ? `云底 ${m.ceilingM}m` : (m.scatteredBaseM != null ? `疏云 ${m.scatteredBaseM}m` : '无低云底');
      const wind = m.windDir != null ? `${m.windDir}° ${m.windKmh ?? '—'}km/h${m.gustKmh && m.gustKmh > (m.windKmh ?? 0) + 3 ? `(阵风${m.gustKmh})` : ''}` : '—';
      lines.push(`- ${m.icaoId}（${m.reportTime}｜${m.fltCat}）：${ceil}，能见度 ${m.visKm ?? '—'}km，风 ${wind}，温/露 ${m.temp ?? '—'}/${m.dewp ?? '—'}°C`);
    }
  }

  const allTafAlerts = (payload.observations?.taf || []).flatMap((t) => t.alerts || []);
  if (allTafAlerts.length) {
    lines.push('');
    lines.push('## 区域 TAF 关键风险窗口');
    for (const a of allTafAlerts.slice(0, 8)) {
      lines.push(`- ${a.label}：${a.start} 至 ${a.end}`);
    }
  }

  for (const d of payload.days) {
    lines.push('');
    lines.push(`## ${d.date}（${d.weekday}）｜飞行适飞 ${d.score} 分（${d.suit} · ${d.overallLabel}）｜观演摄影 ${d.photoScore ?? '—'} 分（${d.photoLabel || '—'}${d.photoReasons?.length ? `：${d.photoReasons.join('、')}` : ''}）｜置信度：${d.confidence}${d.modelSpread != null ? `（分歧 ${d.modelSpread} 分）` : ''}`);
    lines.push(`- 综合研判：${d.overallText}`);
    lines.push(`- 预案分布：绿(适飞) ${d.levelCounts.green} 项 / 黄绿(降级/注意) ${d.levelCounts.yellow} 项 / 橙(受限) ${d.levelCounts.orange} 项 / 红(不宜) ${d.levelCounts.red} 项`);
    const ws = d.weatherSummary;
    lines.push(`- 表演窗核心指标：有效云底 ${ws.baseMinM != null ? `${ws.baseMinM}–${ws.baseMaxM}m` : '无成片低云'}｜能见度 ${ws.visMinKm ?? '—'}–${ws.visMaxKm ?? '—'}km｜阵风峰值 ${ws.gustMaxKmh ?? '—'}km/h｜跑道侧风峰值 ${ws.xwMaxKt ?? '—'}kt｜低空切变 ${ws.shearMaxKt ?? '—'}kt｜时段降水 ${ws.precipSumMm}mm｜雷暴 ${ws.tsHours}h｜相对最佳窗 ${ws.bestWindow || '—'}`);

    lines.push('');
    lines.push('### 逐小时趋势（08:00–15:00，★为表演窗）');
    for (const h of d.trendHours) {
      const ceil = h.ceilingM != null ? `${h.ceilingM}m(${h.ceilingType})` : (h.scatteredBaseM != null ? `SCT${h.scatteredBaseM}m` : '无低云');
      const taf = h.tafAlerts.length ? `｜TAF:${h.tafAlerts.join(',')}` : '';
      lines.push(`- ${h.hour}${h.inShow ? '★' : ' '} ${h.wx}${h.ts ? '[雷暴]' : ''}｜云底 ${ceil}｜能见 ${h.visKm ?? '—'}km｜${h.windDir ?? '—'}° ${h.windKmh ?? '—'}/阵风${h.gustKmh ?? '—'}km/h｜侧风 ${h.xwKt ?? '—'}kt${h.onCrowdWind ? '↗观' : ''}｜雨 ${h.precipMm}mm｜云 ${h.cloudPct ?? '—'}%｜CAPE ${h.cape ?? '—'}${taf}`);
    }

    const modelParts = Object.entries(d.modelsComparison).map(([k, m]) => (
      `${k.toUpperCase()} ${m.score}分(云底${m.baseMin != null ? `${m.baseMin}m` : '无'},阵风${m.gustMax ?? '—'},雨${m.precipSum}mm)`
    ));
    if (modelParts.length) {
      lines.push('');
      lines.push(`### 多模式分歧对比`);
      lines.push(`- ${modelParts.join('；')}`);
    }

    if (d.aircraftPlans.length) {
      lines.push('');
      lines.push('### 分机型预估汇总');
      for (const p of d.aircraftPlans) {
        const why = p.reasons.length ? `（主因：${p.reasons.join('、')}）` : '';
        lines.push(`- ${p.name}（${p.aircraft}）：${p.levelWord} · ${p.score}分｜${p.planLabel}｜适飞 ${p.flyableHours}${why}`);
      }
    }

    if (d.scheduleItems.length) {
      lines.push('');
      lines.push('### 逐项时刻表预估');
      for (const it of d.scheduleItems) {
        const view = it.viewingNotes.length ? `｜观演：${it.viewingNotes.join('，')}` : '';
        const agree = it.agreement ? `｜${it.agreement}` : '';
        lines.push(`- ${it.time} ${it.team}${it.fleet ? `(${it.fleet})` : ''}：${it.levelWord} ${it.score}分 [${it.action}]${agree}｜${it.why}${view}`);
      }
    }
  }

  return lines.join('\n');
}
