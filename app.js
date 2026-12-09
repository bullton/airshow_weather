import {
  AIRSHOW_END,
  AIRSHOW_HOUR_END,
  AIRSHOW_HOUR_START,
  AIRSHOW_START,
  AIRSHOW_TIME_LABEL,
  WX_TEXT,
} from './engine/meteo.mjs';
import { CONSENSUS_MODEL_KEYS } from './engine/consensus.mjs';
import { getScheduleForDate } from './engine/schedule.mjs';
import {
  AIRCRAFT_MODELS,
  FACTOR_LABELS,
  SHOW_LEVELS,
  VIEW_PROFILES,
  VIEW_PROFILE_LIST,
  analyzeAllModels,
} from './engine/aircraft-models.mjs';

const REFRESH_MS = 30 * 60 * 1000;
const DETAIL_HOUR_START = 6;
const DETAIL_HOUR_END = 18;
const WORST_MARGIN = 5;

const MODELS = [
  { key: 'consensus', label: '加权共识' },
  { key: 'best', label: '自动选模' },
  { key: 'ecmwf', label: 'ECMWF 9km' },
  { key: 'ukmo', label: 'UKMO' },
  { key: 'gfs', label: 'GFS' },
  { key: 'icon', label: 'ICON' },
  { key: 'cma', label: 'CMA' },
];

const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const STATE = {
  data: null,
  analysis: {},
  ai: null,
  aiLoading: false,
  aiError: null,
  model: 'consensus',
  profile: 'mixed',
  selectedDate: null,
  scheduleDate: null,
  hourMode: 'day',
  lastUpdate: null,
  nextRefresh: 0,
  loading: false,
  error: null,
  stats: null,
  messages: [],
  boardError: null,
  boardPage: 1,
  boardPages: 1,
  boardTotal: 0,
  bestSourceByDate: new Map(),
};

/* ---------- Open-Meteo best_match attribution (display only) ---------- */

const ATTRIBUTION_FIELDS = [
  { key: 'temperature_2m', scale: 3 },
  { key: 'dew_point_2m', scale: 3 },
  { key: 'precipitation', scale: 2 },
  { key: 'cloud_cover_low', scale: 40 },
  { key: 'visibility', scale: 5000 },
  { key: 'wind_gusts_10m', scale: 15 },
  { key: 'weather_code', exact: true },
];
const ATTRIBUTION_CANDIDATES = ['ecmwf', 'ukmo', 'gfs', 'icon', 'cma'];

function detectBestMatchSource(data, date) {
  const best = data?.forecast?.best?.hourly;
  if (!best?.time?.length) return null;
  const samples = best.time
    .map((t, i) => ({ t, i }))
    .filter((item) => !date || item.t.slice(0, 10) === date);
  if (!samples.length) return null;

  let pick = null;
  for (const key of ATTRIBUTION_CANDIDATES) {
    const other = data.forecast[key]?.hourly;
    if (!other?.time?.length) continue;
    const idxByTime = new Map(other.time.map((t, i) => [t, i]));
    let normDiffSum = 0;
    let diffN = 0;
    let equalHours = 0;
    let totalHours = 0;
    for (const { t, i } of samples) {
      const j = idxByTime.get(t);
      if (j == null) continue;
      let anyField = false;
      let allEqual = true;
      for (const spec of ATTRIBUTION_FIELDS) {
        const a = best[spec.key]?.[i];
        const b = other[spec.key]?.[j];
        if (typeof a !== 'number' || typeof b !== 'number') continue;
        anyField = true;
        const diff = Math.abs(a - b);
        const norm = spec.exact ? (diff > 1e-9 ? 1 : 0) : Math.min(4, diff / spec.scale);
        normDiffSum += norm;
        diffN += 1;
        if (diff > 1e-9) allEqual = false;
      }
      if (anyField) {
        totalHours += 1;
        if (allEqual) equalHours += 1;
      }
    }
    if (!diffN) continue;
    const meanNorm = normDiffSum / diffN;
    const equalRatio = totalHours > 0 ? equalHours / totalHours : 0;
    const better = !pick
      || (equalRatio > pick.equalRatio + 0.05)
      || (Math.abs(equalRatio - pick.equalRatio) <= 0.05 && meanNorm < pick.meanNorm);
    if (better) {
      const model = MODELS.find((item) => item.key === key);
      pick = { key, label: model?.label || key, meanNorm, equalRatio, equalHours, totalHours };
    }
  }
  return pick;
}

function buildBestMatchSources(data) {
  const map = new Map();
  const best = data?.forecast?.best?.hourly;
  if (!best?.time?.length) return map;
  for (const date of new Set(best.time.map((t) => t.slice(0, 10)))) {
    const source = detectBestMatchSource(data, date);
    if (source) map.set(date, source);
  }
  return map;
}

function noteDate() {
  return STATE.selectedDate || STATE.scheduleDate || shanghaiNow().date;
}

function currentBestSource(date) {
  return STATE.bestSourceByDate?.get(date || noteDate()) || null;
}

function consensusDayGap(date) {
  const consensus = STATE.analysis.consensus?.days?.get(date)?.score;
  const best = STATE.analysis.best?.days?.get(date)?.score;
  if (!Number.isFinite(consensus) || !Number.isFinite(best)) return null;
  return { delta: Math.round(best - consensus), consensus, best };
}

function dayGapText(date) {
  const gap = consensusDayGap(date);
  if (!gap) return '';
  const dir = gap.delta < 0 ? '自动选模更低' : (gap.delta > 0 ? '自动选模更高' : '两者持平');
  return `日评分差 ${gap.delta > 0 ? '+' : ''}${gap.delta} 分（${dir}）`;
}

function renderModelNote() {
  const el = $('#modelNote');
  if (!el) return;
  const date = noteDate();
  const source = currentBestSource(date);
  const sourceLabel = source?.label || '某个单模式';
  const exact = source ? `（地面要素 ${source.equalHours}/${source.totalHours} 小时完全一致）` : '';
  const gap = dayGapText(date);
  const label = MODELS.find((model) => model.key === STATE.model)?.label || STATE.model;

  let text;
  if (STATE.model === 'best') {
    text = `Open-Meteo 自动选模，不是本系统验证出的“最优”。${monthDay(date)} 最接近 ${sourceLabel}${exact}。`
      + `它与加权共识是“单模式 vs 多模式中位”，差大属正常${gap ? `；目前${gap}` : ''}。`;
  } else if (STATE.model === 'consensus') {
    text = `加权共识=五模式中位；${monthDay(date)} 自动选模最接近 ${sourceLabel}${exact}。`
      + `${gap ? `两者${gap}。` : ''}差大时优先看“模式分歧”，不要只信单模式。`;
  } else {
    text = `当前查看 ${label} 单模式；${monthDay(date)} 自动选模最接近 ${sourceLabel}${exact}。`;
  }
  el.textContent = text;
  const bestBtn = $('#modelSwitch [data-model="best"]');
  if (bestBtn) {
    bestBtn.title = `Open-Meteo best_match 自动选模，${monthDay(date)} 最接近 ${sourceLabel}`;
  }
}

const $ = (selector) => document.querySelector(selector);

/* ---------- helpers ---------- */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function pad2(value) {
  return String(Math.max(0, Math.min(99, Math.floor(value)))).padStart(2, '0');
}

function monthDay(dateStr) {
  const parts = dateStr.split('-');
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

function weekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function shanghaiNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value;
  let hour = Number(get('hour'));
  if (hour === 24) hour = 0;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour };
}

function formatDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function metarTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function dateRange(start, end) {
  const [y, m, d] = start.split('-').map(Number);
  const cursor = new Date(Date.UTC(y, m - 1, d));
  const endTime = Date.parse(`${end}T00:00:00Z`);
  const out = [];
  while (cursor.getTime() <= endTime) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

function wxText(code) {
  return WX_TEXT[code] ?? '—';
}

function dominantText(key) {
  return key ? (FACTOR_LABELS[key] || key) : '综合气象条件';
}

function repEnvelopeForProfile(profileKey = STATE.profile) {
  const profile = VIEW_PROFILES[profileKey] || VIEW_PROFILES.mixed;
  const repModel = AIRCRAFT_MODELS[profile.repModelId] || AIRCRAFT_MODELS.fighter_jet_team;
  return { model: repModel, env: repModel.fullEnvelope || repModel.flatEnvelope };
}

function cellClass(kind, value, profileKey = STATE.profile) {
  if (value == null) return '';
  const { model, env } = repEnvelopeForProfile(profileKey);
  if (kind === 'ceiling' && env.ceiling) {
    if (value < env.ceiling.abort) return 'rv-severe';
    if (value < env.ceiling.limit) return 'rv-mid';
    if (value < env.ceiling.ideal) return 'rv-fair';
    return 'rv-low';
  }
  if (kind === 'vis' && env.vis) {
    if (value < env.vis.abort) return 'rv-severe';
    if (value < env.vis.limit) return 'rv-mid';
    if (value < env.vis.ideal) return 'rv-fair';
    return 'rv-low';
  }
  if (kind === 'gust' && env.gust) {
    if (value > env.gust.abort) return 'rv-severe';
    if (value > env.gust.limit) return 'rv-high';
    if (value > env.gust.ideal) return 'rv-mid';
    return 'rv-low';
  }
  if (kind === 'xw') {
    if (!model.usesRunwayCrosswind) return 'rv-low';
    const band = env.crosswind || { ideal: 14, limit: 19, abort: 25 };
    if (value > band.abort) return 'rv-severe';
    if (value > band.limit) return 'rv-high';
    if (value > band.ideal) return 'rv-mid';
    return 'rv-low';
  }
  if (kind === 'shear' && env.shearLow) {
    if (value > env.shearLow.abort) return 'rv-severe';
    if (value > env.shearLow.limit) return 'rv-high';
    if (value > env.shearLow.ideal) return 'rv-mid';
    return 'rv-low';
  }
  if (kind === 'precip' && env.precip) {
    if (value >= env.precip.abort) return 'rv-severe';
    if (value >= env.precip.limit) return 'rv-high';
    if (value >= env.precip.ideal) return 'rv-mid';
    return 'rv-low';
  }
  if (kind === 'ts') return value > 0 ? 'rv-high' : 'rv-low';
  return '';
}

function riskSentence(key, profileKey = STATE.profile) {
  const label = VIEW_PROFILES[profileKey]?.label || '全日程综合';
  if (key === 'low') return `${label}视角下气象条件优良，各机型可按全套预案展示。`;
  if (key === 'fair') return `${label}视角下基本适宜，个别时段或垂直特技需留意边缘变化或改飞水平方案。`;
  if (key === 'mid') return `${label}视角下部分机型受限，建议按分机型预案启用降级水平方案或等待窗口。`;
  if (key === 'high') return `${label}视角下多数表演明显受限，建议压缩高敏感表演队科目或顺延补飞。`;
  return `${label}视角下气象条件严峻，表演取消或大幅调整概率高。`;
}

function adviceFor(day) {
  const map = {
    ceiling: '优先盯紧 BKN/OVC 有效云底；低于 1100–1500m 时三大表演队优先切换水平方案，直升机与常规展示机仍可飞。',
    vis: '优先盯紧水平能见度与海雾隐患；密集编队（八一/勇士/骑士）与超低空直升机对视距最敏感。',
    gust: '优先关注阵风与阵风差；阿联酋骑士（L-15E）与旋翼悬停最敏感，重型舰载机与 C909 抗风更强。',
    crosswind: '优先关注跑道 05/23 侧风（尤其东南向观众线来风与湿滑跑道）；骑士 L-15E 与 AG600 侧风门槛最严，直升机不受跑道侧风约束。',
    gustSpread: '阵风突增量偏大，低空湍流明显；密集编队与直升机悬停需重点防范风速跳变。',
    shearLow: '10m–120m 低空风切变偏强，重点影响直升机起降悬停及固定翼低空大迎角机动。',
    precip: '降水伴随跑道湿滑（固定翼侧风容限下调）与前风挡视界衰减，需按小时跟踪间隙。',
    ts: '雷暴及其下击暴流/强风切变为绝对停飞项，命中时段所有机型停止飞行展示。',
  };
  return map[day.dominant] || '云底、能见度、阵风与切变整体平稳，临近重点核对澳门 VMMC 实况变化。';
}

function dayNarrative(day) {
  const bits = [];
  const midday = day.displayHours.find((h) => h.hour === 12) || day.displayHours[0] || day.hours[0];
  bits.push(`天气以${wxText(midday?.code ?? 0)}为主。`);
  if (day.baseMin != null) {
    bits.push(`有效云底（BKN/OVC）约 ${Math.round(day.baseMin)}–${Math.round(day.baseMax)} m。`);
  } else {
    bits.push('无成片低云底（晴或仅零散疏云）。');
  }
  if (day.visMin != null) {
    bits.push(`能见度 ${day.visMin.toFixed(1)}–${day.visMax.toFixed(1)} km。`);
  }
  if (day.gustMax != null) {
    bits.push(`阵风峰值约 ${Math.round(day.gustMax)} km/h`);
    if (day.xwMax != null) bits.push(`（跑道侧风峰值 ${Math.round(day.xwMax)} kt）`);
    bits.push('。');
  }
  if (day.shearMax != null && day.shearMax >= 10) {
    bits.push(`低空风切变最高约 ${Math.round(day.shearMax)} kt。`);
  }
  bits.push(`时段降水合计约 ${(day.precipSum ?? 0).toFixed(1)} mm${day.tsHours ? `，${day.tsHours} 小时有雷暴信号` : ''}。`);
  bits.push(riskSentence(day.risk.key, STATE.profile));
  if (day.bestWindow) {
    bits.push(`相对最佳窗口约 ${pad2(day.bestWindow.start)}–${pad2(day.bestWindow.end + 1)} 时。`);
  }
  return bits.join('');
}

/* ---------- charts ---------- */

function createChart(container, options) {
  if (!container) return;
  const { title, labels, series, leftMax, rightMax, leftUnit, rightUnit, highlight } = options;
  const width = 760;
  const height = 250;
  const padL = 58;
  const padR = 58;
  const padT = 30;
  const padB = 36;
  const x0 = padL;
  const x1 = width - padR;
  const y0 = padT;
  const y1 = height - padB;
  const count = labels.length;

  if (!count) {
    container.innerHTML = `<div class="chart-title"><h4>${esc(title)}</h4></div><p class="empty">暂无可绘制的时段。</p>`;
    return;
  }

  const px = (index) => (count <= 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * index) / (count - 1));
  const py = (value, axis) => {
    const max = axis === 'right' ? rightMax : leftMax;
    const ratio = Math.max(0, Math.min(1, (value == null ? 0 : value) / max));
    return y1 - (y1 - y0) * ratio;
  };

  const grid = [0, 0.25, 0.5, 0.75, 1];
  let gridMarkup = '';
  for (const tick of grid) {
    const y = y1 - (y1 - y0) * tick;
    gridMarkup += `<line x1="${x0}" y1="${y.toFixed(1)}" x2="${x1}" y2="${y.toFixed(1)}" class="gridline"/>`;
    gridMarkup += `<text x="${x0 - 10}" y="${(y + 4).toFixed(1)}" class="axis" text-anchor="end">${Math.round(leftMax * tick)}</text>`;
    gridMarkup += `<text x="${x1 + 10}" y="${(y + 4).toFixed(1)}" class="axis" text-anchor="start">${Math.round(rightMax * tick)}</text>`;
  }

  let bandMarkup = '';
  if (highlight) {
    const startIndex = labels.indexOf(pad2(highlight.start));
    const endIndex = labels.lastIndexOf(pad2(highlight.end));
    if (startIndex >= 0 && endIndex >= startIndex) {
      const stepX = count > 1 ? (x1 - x0) / (count - 1) : 0;
      const bandX0 = px(startIndex) + stepX / 2;
      const bandX1 = px(endIndex) + stepX / 2;
      bandMarkup = `<rect x="${bandX0.toFixed(1)}" y="${y0}" width="${Math.max(0, bandX1 - bandX0).toFixed(1)}" height="${(y1 - y0).toFixed(1)}" class="chart-band"/>`;
    }
  }

  const step = Math.max(1, Math.ceil(count / 7));
  let xLabels = '';
  for (let i = 0; i < count; i += step) {
    xLabels += `<text x="${px(i).toFixed(1)}" y="${y1 + 20}" class="axis" text-anchor="middle">${esc(labels[i])}</text>`;
  }

  let paths = '';
  let dots = '';
  for (const item of series) {
    let d = '';
    let pen = false;
    item.values.forEach((value, index) => {
      if (value == null) {
        pen = false;
        return;
      }
      const x = px(index);
      const y = py(value, item.axis);
      d += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)} `;
      pen = true;
    });
    if (d.trim()) {
      paths += `<path d="${d.trim()}" fill="none" stroke="${item.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    item.values.forEach((value, index) => {
      if (value == null) return;
      const x = px(index);
      const y = py(value, item.axis);
      const digits = item.unit === 'km' ? 1 : 0;
      dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.6" fill="${item.color}">`
        + `<title>${esc(labels[index])}:00 · ${esc(item.label)} ${value.toFixed(digits)} ${esc(item.unit)}</title>`
        + '</circle>';
    });
  }

  const legend = series.map((item) => (
    `<span class="lg"><i style="background:${item.color}"></i>${esc(item.label)}（${esc(item.unit)}）</span>`
  )).join('');

  container.innerHTML = `
    <div class="chart-title">
      <h4>${esc(title)}</h4>
      <div class="legend">${legend}</div>
    </div>
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}趋势图">
      ${bandMarkup}
      ${gridMarkup}
      ${xLabels}
      ${paths}
      ${dots}
      <text x="${x0}" y="16" class="axis-strong">${esc(leftUnit)}</text>
      <text x="${x1}" y="16" class="axis-strong" text-anchor="end">${esc(rightUnit)}</text>
    </svg>
  `;
}

/* ---------- rendering ---------- */

function renderRailWind() {
  const text = $('#railWindText');
  const needle = $('#railWindNeedle');
  const wrap = $('#railWind');
  if (!text || !needle) return;

  const analysis = STATE.analysis[STATE.model];
  const now = shanghaiNow();
  const day = analysis?.days.get(now.date);
  const hours = day?.hours || [];
  let hour = hours.find((item) => item.hour === now.hour);
  if (!hour && hours.length) {
    hour = hours.reduce((best, item) => (
      Math.abs(item.hour - now.hour) < Math.abs(best.hour - now.hour) ? item : best
    ), hours[0]);
  }

  if (!hour || hour.windDir == null) {
    text.textContent = 'WIND --';
    needle.style.transform = 'rotate(0deg)';
    if (wrap) wrap.removeAttribute('title');
    return;
  }

  const dir = Math.round(hour.windDir) % 360;
  const speed = hour.wind != null ? Math.round(hour.wind) : null;
  const gust = hour.gust != null && hour.gust >= (hour.wind ?? 0) + 4 ? ` G${Math.round(hour.gust)}` : '';
  text.textContent = `WIND ${String(dir).padStart(3, '0')}° / ${speed ?? '--'}${gust}`;
  needle.style.transform = `rotate(${dir}deg)`;
  if (wrap) {
    wrap.title = `当前风：${String(dir).padStart(3, '0')}° ${speed ?? '--'} km/h${gust ? `，阵风 ${Math.round(hour.gust)} km/h` : ''}${hour.onCrowdWind ? '（东南向观众侧风）' : ''}`;
  }
}

function renderHeader() {
  const data = STATE.data;
  if (!data) return;

  const profileSwitch = $('#profileSwitch');
  if (profileSwitch) {
    profileSwitch.innerHTML = VIEW_PROFILE_LIST
      .map((profile) => `<button type="button" class="chip ${STATE.profile === profile.key ? 'active' : ''}" data-profile="${profile.key}" aria-pressed="${STATE.profile === profile.key}">${profile.label}</button>`)
      .join('');
    profileSwitch.querySelectorAll('[data-profile]').forEach((button) => {
      button.addEventListener('click', () => {
        if (STATE.profile === button.dataset.profile) return;
        STATE.profile = button.dataset.profile;
        buildAnalyses();
        renderAll();
      });
    });
  }

  const modelSwitch = $('#modelSwitch');
  if (modelSwitch) {
    const source = currentBestSource(noteDate());
    modelSwitch.innerHTML = MODELS
      .filter((model) => STATE.analysis[model.key])
      .map((model) => {
        const isBest = model.key === 'best';
        const title = isBest
          ? ` title="Open-Meteo best_match 自动选模，${monthDay(noteDate())} 最接近 ${source?.label || '某个单模式'}"`
          : '';
        return `<button type="button" class="chip ${STATE.model === model.key ? 'active' : ''}" data-model="${model.key}" aria-pressed="${STATE.model === model.key}"${title}>${model.label}</button>`;
      })
      .join('');
    modelSwitch.querySelectorAll('[data-model]').forEach((button) => {
      button.addEventListener('click', () => {
        STATE.model = button.dataset.model;
        renderAll();
      });
    });
  }

  renderModelNote();

  const live = $('#liveText');
  if (live) {
    if (STATE.error) live.textContent = '数据获取失败';
    else if (data.stale) live.textContent = '数据可能过期';
    else live.textContent = data.cached ? '定时快照 · 每 30 分钟' : '刚更新';
  }

  const dot = $('.dot');
  if (dot) {
    dot.classList.toggle('err', Boolean(STATE.error));
    dot.classList.toggle('warn', !STATE.error && Boolean(data.stale));
  }

  renderRailWind();
}

function consensusStats(date) {
  const scores = [];
  for (const key of CONSENSUS_MODEL_KEYS) {
    const day = STATE.analysis[key]?.days?.get(date);
    if (day && Number.isFinite(day.score)) scores.push(day.score);
  }
  const count = scores.length;
  if (!count) return { count: 0, total: CONSENSUS_MODEL_KEYS.length, spread: null, confidence: '低' };
  const spread = Math.max(...scores) - Math.min(...scores);
  const confidence = count < 3 ? '低' : spread <= 10 ? '高' : spread <= 22 ? '中' : '低';
  return { count, total: CONSENSUS_MODEL_KEYS.length, spread: Math.round(spread), confidence };
}

function factIcon(kind) {
  const icons = {
    runway: '<path d="M6 21 9 3M18 21 15 3"/><path d="M8 7h8M8 12h8M8 17h8"/>',
    alert: '<path d="M12 3l9 17H3L12 3z"/><path d="M12 9v5M12 17h.01"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    gauge: '<path d="M4 16a8 8 0 1 1 16 0"/><path d="M12 16l4-5"/><path d="M5 16h14"/>',
  };
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[kind] || icons.gauge}</svg>`;
}

function factCard(label, value, note, riskKey, icon = 'gauge') {
  return `<div class="fact rk-${esc(riskKey)}">
    <span class="fact-label"><span class="fact-icon">${factIcon(icon)}</span>${esc(label)}</span>
    <span class="fact-value">${esc(value)}</span>
    <span class="fact-note">${esc(note)}</span>
  </div>`;
}

function renderVerdict() {
  const analysis = STATE.analysis[STATE.model];
  const el = $('#verdictMain');
  const factsEl = $('#verdictFacts');
  if (!el || !analysis) return;

  const coreDays = [...analysis.days.values()]
    .filter((day) => day.date >= AIRSHOW_START && day.date <= AIRSHOW_END);

  if (!coreDays.length) {
    el.innerHTML = '<div class="eyebrow">航展核心期</div><h2>当前数据尚未覆盖 12 月 7—13 日</h2><p>请稍后刷新，或检查数据窗口。</p>';
    if (factsEl) factsEl.innerHTML = '';
    return;
  }

  const sorted = [...coreDays].sort((a, b) => (b.score - a.score) || a.date.localeCompare(b.date));
  const best = sorted[0];
  const worst = sorted[sorted.length - 1];
  const runnerUp = sorted.length > 1 ? sorted[sorted.length - 2] : null;
  const gap = runnerUp ? runnerUp.score - worst.score : null;
  const close = runnerUp && gap <= WORST_MARGIN ? runnerUp : null;
  const today = analysis.days.get(shanghaiNow().date);
  const isConsensus = STATE.model === 'consensus';
  const stats = isConsensus ? consensusStats(worst.date) : null;
  const closePair = close ? [worst, close].sort((a, b) => a.date.localeCompare(b.date)) : null;
  const riskPairText = closePair ? closePair.map((day) => monthDay(day.date)).join(' / ') : monthDay(worst.date);
  const closeNote = close
    ? `；${monthDay(close.date)}（${weekday(close.date)}）${close.score} 分，分差 ${gap} 分，建议并列关注`
    : '';
  const consensusNote = stats && stats.spread != null
    ? `加权共识 ${stats.count}/${stats.total}，分歧 ${stats.spread} 分，置信度${stats.confidence}。`
    : '';
  const worstNote = close
    ? `${dominantText(worst.dominant)}为主 · 分差 ${gap} 分${stats ? ` · 共识 ${stats.count}/${stats.total}` : ''}`
    : `${dominantText(worst.dominant)}为主 · 适配分 ${worst.score}${stats ? ` · 共识 ${stats.count}/${stats.total} · 分歧 ${stats.spread} 分` : ''}`;
  const worstValue = close ? riskPairText : `${monthDay(worst.date)} ${weekday(worst.date)}`;
  const profile = VIEW_PROFILES[STATE.profile] || VIEW_PROFILES.mixed;
  const nowcast = analysis.nowcast;

  el.innerHTML = `
    <div class="eyebrow">航展核心期研判 · 12 月 7—13 日 · ${esc(profile.label)}${isConsensus ? ' · 五模式加权共识' : ''}</div>
    <h2>${monthDay(best.date)} 相对最有利，${riskPairText} 风险最高${close ? '（接近）' : ''}</h2>
    <p>评估口径：${esc(profile.note)}。${monthDay(best.date)}（${weekday(best.date)}）条件相对最好，适配分 ${best.score}；${monthDay(worst.date)}（${weekday(worst.date)}）受${dominantText(worst.dominant)}影响，适配分 ${worst.score}${closeNote}。${consensusNote}${['high', 'severe'].includes(worst.risk.key) ? '高风险时段建议提前准备降级水平方案或顺延补飞。' : '整体可按计划推进，临近结合澳门 VMMC 实况微调。'}</p>
    <div class="verdict-chips">
      <span class="badge rk-${best.risk.key}">最有利 · ${monthDay(best.date)}（${best.score}分）</span>
      <span class="badge rk-${worst.risk.key}">最高风险 · ${riskPairText}（${worst.score}分）</span>
      ${stats && stats.spread != null ? `<span class="badge rk-na">共识 ${stats.count}/${stats.total} · 分歧 ${stats.spread} 分 · ${stats.confidence}置信度</span>` : ''}
      ${nowcast?.applied ? `<span class="badge nowcast-chip" title="${esc(nowcast.note)}">已融合 ${esc(nowcast.stations.join('/'))} 实况校准</span>` : ''}
      <span class="badge rk-na">${today ? `今日 · ${today.risk.label}风险` : '今日不在窗口内'}</span>
    </div>
  `;

  if (factsEl) {
    factsEl.innerHTML = `
      ${factCard('最有利窗口', `${monthDay(best.date)} ${weekday(best.date)}`, `${best.risk.suit} · 适配分 ${best.score}`, best.risk.key, 'runway')}
      ${factCard('最高风险日', worstValue, worstNote, worst.risk.key, 'alert')}
      ${factCard('当前状态', today ? `${monthDay(today.date)} ${weekday(today.date)}` : '不在窗口', today ? `${today.risk.label}风险 · ${today.risk.suit} · ${today.score}分` : '—', today ? today.risk.key : 'na', 'clock')}
      ${factCard('评估标准', profile.label, profile.note, 'na', 'gauge')}
    `;
  }
}

function renderStrip() {
  const analysis = STATE.analysis[STATE.model];
  const data = STATE.data;
  const el = $('#daystrip');
  if (!analysis || !data || !el) return;

  const dates = dateRange(data.window.start, data.window.end);
  const now = shanghaiNow();
  const profile = VIEW_PROFILES[STATE.profile] || VIEW_PROFILES.mixed;
  const title = $('#stripTitle');
  if (title) title.textContent = `逐日总览 · ${profile.label}`;

  el.innerHTML = dates.map((date) => {
    const day = analysis.days.get(date);
    const risk = day ? day.risk : { key: 'na', label: '—', suit: '无数据' };
    const selected = STATE.selectedDate === date;
    const isPast = date < now.date;
    const score = day ? day.score : 0;
    let catMarkup = '';
    if (day && day.groupBreakdown?.length) {
      const suitable = day.groupBreakdown.filter((item) => ['low', 'fair'].includes(item.risk.key));
      const catTitle = day.groupBreakdown.map((item) => `${item.label}：${item.score}分（${item.risk.suit}）`).join('；');
      catMarkup = suitable.length
        ? `<span class="day-cats ok" title="${esc(catTitle)}">可飞 ${esc(suitable.map((item) => item.short).join('/'))}</span>`
        : `<span class="day-cats none" title="${esc(catTitle)}">各机型普遍受限</span>`;
    }
    return `<button type="button" class="day rk-${risk.key} ${selected ? 'selected' : ''} ${isPast ? 'past' : ''}" data-date="${date}" aria-pressed="${selected}" aria-label="${date} ${risk.label}风险 ${risk.suit}">
      <span class="day-top">
        <span class="day-date">${monthDay(date)}</span>
        ${date === now.date ? '<span class="today">今天</span>' : ''}
      </span>
      <span class="day-wd">${weekday(date)}${isPast ? ' · 已过' : ''}</span>
      <span class="day-risk"><span class="risk-dot"></span>${risk.label}风险 · ${score}</span>
      <span class="day-suit">${risk.suit}</span>
      ${catMarkup}
      <span class="day-bar"><span style="width:${score}%"></span></span>
    </button>`;
  }).join('');

  el.querySelectorAll('[data-date]').forEach((button) => {
    button.addEventListener('click', () => {
      STATE.selectedDate = button.dataset.date;
      STATE.scheduleDate = button.dataset.date;
      renderStrip();
      renderDay();
      renderSchedule();
    });
  });
}

function statCard(label, value, unit, cls, subNote = '') {
  return `<div class="stat ${cls || ''}">
    <span class="stat-label">${esc(label)}</span>
    <span class="stat-value">${esc(value)}<small>${esc(unit)}</small></span>
    ${subNote ? `<span class="stat-sub">${esc(subNote)}</span>` : ''}
  </div>`;
}

function renderDay() {
  const analysis = STATE.analysis[STATE.model];
  const dayview = $('#dayview');
  const side = $('#side');
  if (!analysis || !dayview) return;

  const day = analysis.days.get(STATE.selectedDate);
  if (!day) {
    dayview.innerHTML = '<p class="empty">所选日期暂无预报数据。</p>';
    if (side) side.innerHTML = '';
    return;
  }

  const now = shanghaiNow();
  const isToday = day.date === now.date;
  const isPast = day.date < now.date;
  const profile = VIEW_PROFILES[STATE.profile] || VIEW_PROFILES.mixed;
  const hasOnCrowd = day.displayHours.some((h) => h.onCrowdWind);
  const hasMarineFog = day.displayHours.some((h) => h.marineFogRisk);

  dayview.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="eyebrow">WX · ${weekday(day.date)} · ${day.date}${isToday ? ' · 今天' : isPast ? ' · 历史' : ''} · ${esc(profile.label)}${day.nowcastApplied ? ' · 含实况校准' : ''}</div>
        <h2>${monthDay(day.date)} 逐时航空气象</h2>
      </div>
      <div class="score-wrap">
        <span class="score">${day.score}</span>
        <span class="score-label">适配分</span>
        <span class="badge rk-${day.risk.key}">${day.risk.label}风险 · ${day.risk.suit}</span>
      </div>
    </div>
    ${isPast ? '<p class="day-note">该日期已过，以下为历史预报/分析，仅供核对；不代表当日实况。</p>' : ''}
    <div class="stats">
      ${statCard('有效云底', day.baseMin != null ? `${Math.round(day.baseMin)}–${Math.round(day.baseMax)}` : '无低云', day.baseMin != null ? 'm' : '', cellClass('ceiling', day.baseMin), day.baseMin != null ? 'BKN/OVC' : '仅晴或疏云')}
      ${statCard('能见度', day.visMin != null ? `${day.visMin.toFixed(1)}–${day.visMax.toFixed(1)}` : '—', 'km', cellClass('vis', day.visMin), hasMarineFog ? '含海雾修正' : '')}
      ${statCard('最大阵风', day.gustMax != null ? `${Math.round(day.gustMax)}` : '—', 'km/h', cellClass('gust', day.gustMax))}
      ${statCard('跑道侧风', day.xwMax != null ? `${Math.round(day.xwMax)}` : '—', 'kt', cellClass('xw', day.xwMax), hasOnCrowd ? '含向观众风' : 'RWY 05/23')}
      ${statCard('低空切变', day.shearMax != null ? `${Math.round(day.shearMax)}` : '—', 'kt', cellClass('shear', day.shearMax), '10m→80/120m')}
      ${statCard('降水 / 雷暴', `${(day.precipSum ?? 0).toFixed(1)}`, `mm · ${day.tsHours}h雷`, day.tsHours > 0 ? 'rv-severe' : (day.keyFactors.precip > 0 ? 'rv-high' : 'rv-low'))}
    </div>
    <p class="trend-note">曲线覆盖全天 00–23 时，阴影为表演评估窗口；降水与阵风已按 Open-Meteo 过去 1 小时语义校准至对应表演整点槽位。</p>
    <div class="chart-grid">
      <div class="chart" id="chart-a"></div>
      <div class="chart" id="chart-b"></div>
    </div>
    <div class="table-head">
      <h3>逐小时明细</h3>
      <div class="switch small" role="group" aria-label="时段范围">
        <button type="button" class="chip ${STATE.hourMode === 'day' ? 'active' : ''}" data-hour="day" aria-pressed="${STATE.hourMode === 'day'}">白天 06–18</button>
        <button type="button" class="chip ${STATE.hourMode === 'display' ? 'active' : ''}" data-hour="display" aria-pressed="${STATE.hourMode === 'display'}">表演时段 ${AIRSHOW_TIME_LABEL}</button>
      </div>
    </div>
    <div class="table-scroll" id="hourTable"></div>
    <p class="hint">有效云底区分 BKN/OVC 成片云与 SCT 疏云；「↗观」代表东南来风吹向观众线；直升机不受跑道侧风限制。点击下方日程表可查看每一架次专属机型预案。</p>
  `;

  dayview.querySelectorAll('[data-hour]').forEach((button) => {
    button.addEventListener('click', () => {
      STATE.hourMode = button.dataset.hour;
      renderDay();
    });
  });

  renderCharts(day);
  renderTable(day);
  renderSide(day, analysis.nowcast);
}

function renderCharts(day) {
  const hours = day.hours;
  const labels = hours.map((hour) => pad2(hour.hour));
  const baseValues = hours.map((hour) => hour.ceilingM);
  const visValues = hours.map((hour) => hour.visKm);
  const gustValues = hours.map((hour) => hour.gust ?? hour.wind);
  const xwValues = hours.map((hour) => hour.cw?.xwGustKt);

  const basePeak = Math.max(0, ...baseValues.filter((value) => value != null));
  const baseMax = Math.max(1500, Math.ceil(basePeak / 300) * 300);

  createChart($('#chart-a'), {
    title: '有效云底与能见度 · 全天趋势',
    labels,
    highlight: { start: AIRSHOW_HOUR_START, end: AIRSHOW_HOUR_END },
    series: [
      { label: '有效云底', unit: 'm', color: '#63b3ff', values: baseValues, axis: 'left' },
      { label: '能见度', unit: 'km', color: '#5fe3c0', values: visValues, axis: 'right' },
    ],
    leftMax: baseMax,
    rightMax: 20,
    leftUnit: '云底 m',
    rightUnit: '能见度 km',
  });

  createChart($('#chart-b'), {
    title: '阵风与跑道侧风 · 全天趋势',
    labels,
    highlight: { start: AIRSHOW_HOUR_START, end: AIRSHOW_HOUR_END },
    series: [
      { label: '阵风', unit: 'km/h', color: '#e3b04b', values: gustValues, axis: 'left' },
      { label: '跑道侧风', unit: 'kt', color: '#e8834a', values: xwValues, axis: 'right' },
    ],
    leftMax: 65,
    rightMax: 35,
    leftUnit: '阵风 km/h',
    rightUnit: '侧风 kt',
  });
}

function renderTable(day) {
  const container = $('#hourTable');
  if (!container) return;
  const now = shanghaiNow();
  let rows = day.hours;
  if (STATE.hourMode === 'display') {
    rows = day.displayHours;
  } else {
    rows = rows.filter((hour) => hour.hour >= DETAIL_HOUR_START && hour.hour <= DETAIL_HOUR_END);
  }

  if (!rows.length) {
    container.innerHTML = '<p class="empty">暂无逐小时数据。</p>';
    return;
  }

  const displaySet = new Set(day.displayHours.map((h) => h.hour));
  let markup = '<table><caption class="sr-only">逐小时航空气象与表演适配度</caption><thead><tr>';
  markup += '<th>时间</th><th>天气</th><th>云底<small>m</small></th><th>能见度<small>km</small></th><th>风<small>km/h</small></th><th>阵风(ΔG)<small>km/h</small></th><th>侧风<small>kt</small></th><th>切变<small>kt</small></th><th>降水<small>mm</small></th><th>类别</th><th>适配</th>';
  markup += '</tr></thead><tbody>';

  for (const hour of rows) {
    const isNow = hour.date === now.date && hour.hour === now.hour;
    const inAirshow = displaySet.has(hour.hour);
    const windText = hour.windDir == null
      ? '—'
      : `${Math.round(hour.windDir)}° ${hour.wind == null ? '' : Math.round(hour.wind)}`;
    const gustValue = hour.gust ?? hour.wind;
    const gustText = gustValue == null
      ? '—'
      : `${Math.round(gustValue)}${hour.gustSpread != null && hour.gustSpread >= 6 ? `<small class="delta-g">+${Math.round(hour.gustSpread)}</small>` : ''}`;
    let ceilMarkup = '—';
    if (hour.ceilingM != null) {
      ceilMarkup = `${Math.round(hour.ceilingM)}<span class="ceil-tag">${esc(hour.ceilingType || 'BKN')}</span>`;
    } else if (hour.scatteredBaseM != null) {
      ceilMarkup = `<span class="sct-tag" title="疏云(25%–49%)，非硬云底">SCT ${Math.round(hour.scatteredBaseM)}</span>`;
    }
    const xwValue = hour.cw?.xwGustKt;
    const xwText = xwValue == null
      ? '—'
      : `${Math.round(xwValue)}${hour.onCrowdWind ? '<span class="crowd-tag" title="东南风吹向观众线">↗观</span>' : ''}`;
    const shearText = hour.shearLowKt == null
      ? '—'
      : `${Math.round(hour.shearLowKt)}${hour.shearEstimated ? '<small class="est-mark" title="由阵风差估算">~</small>' : ''}`;

    markup += `<tr class="${isNow ? 'is-now' : ''} ${inAirshow ? 'in-airshow' : 'trend'}">
      <td class="t">${pad2(hour.hour)}:00${inAirshow ? '' : '<span class="trend-tag">趋势</span>'}${isNow ? '<span class="now">现在</span>' : ''}${hour.nowcastApplied ? '<span class="cal-dot" title="已融合周边机场实况校准">校</span>' : ''}</td>
      <td>${esc(wxText(hour.code))}</td>
      <td class="num ${cellClass('ceiling', hour.ceilingM)}">${ceilMarkup}</td>
      <td class="num ${cellClass('vis', hour.visKm)}">${hour.visKm == null ? '—' : hour.visKm.toFixed(1)}${hour.marineFogRisk ? '<span class="crowd-tag" title="珠江口海雾隐患保守修正">雾</span>' : ''}</td>
      <td class="num">${esc(windText)}</td>
      <td class="num ${cellClass('gust', gustValue)}">${gustText}</td>
      <td class="num ${cellClass('xw', xwValue)}">${xwText}</td>
      <td class="num ${cellClass('shear', hour.shearLowKt)}">${shearText}</td>
      <td class="num ${cellClass('precip', hour.precip)}">${hour.precip == null ? '—' : hour.precip.toFixed(1)}</td>
      <td><span class="badge fc-${hour.flight.toLowerCase()}">${hour.flight}</span></td>
      <td><span class="badge rk-${hour.risk.key}">${hour.score} · ${hour.risk.suit}</span></td>
    </tr>`;
  }

  markup += '</tbody></table>';
  container.innerHTML = markup;
}

function renderSide(day, nowcast) {
  const side = $('#side');
  if (!side) return;

  const profile = VIEW_PROFILES[STATE.profile] || VIEW_PROFILES.mixed;
  const { model, env } = repEnvelopeForProfile(STATE.profile);
  const factors = [
    [`有效低云（<${env.ceiling?.limit ?? 450} m）`, day.keyFactors.ceiling],
    [`低能见度（<${env.vis?.limit ?? 5} km）`, day.keyFactors.vis],
    [`强阵风（>${env.gust?.limit ?? 40} km/h）`, day.keyFactors.gust],
    model.usesRunwayCrosswind
      ? [`跑道侧风（>${env.crosswind?.limit ?? 19} kt）`, day.keyFactors.crosswind]
      : ['跑道侧风（直升机不受限）', 0],
    [`阵风突增（>+${env.gustSpread?.limit ?? 15} km/h）`, day.keyFactors.gustSpread],
    [`低空风切变（>${env.shearLow?.limit ?? 16} kt）`, day.keyFactors.shearLow],
    [`降水（≥${env.precip?.limit ?? 1.5} mm/h）`, day.keyFactors.precip],
    ['雷暴', day.keyFactors.ts],
  ];

  const uniqueTafAlerts = [];
  for (const a of day.tafAlerts || []) {
    if (!uniqueTafAlerts.some((x) => x.label === a.label)) uniqueTafAlerts.push(a);
  }

  side.innerHTML = `
    <div class="panel-head">
      <h3>智能研判</h3>
      <span class="badge rk-${day.risk.key}">${day.risk.label}风险</span>
    </div>
    <p class="narr">${esc(dayNarrative(day))}</p>
    <div class="advice">
      <span class="advice-label">运行与观展建议</span>
      <p>${esc(adviceFor(day))}${day.bestWindow ? ` 相对最佳窗口约 ${pad2(day.bestWindow.start)}–${pad2(day.bestWindow.end + 1)} 时（适配分 ${day.bestWindow.score}）。` : ''}</p>
    </div>
    ${nowcast?.applied || uniqueTafAlerts.length ? `
    <div class="nowcast-box">
      <h4>临近实况校准与 TAF 预警</h4>
      ${nowcast?.applied ? `<p>${esc(nowcast.note)}</p>` : ''}
      ${uniqueTafAlerts.length ? `<p class="taf-warn">TAF 预警：${uniqueTafAlerts.map((a) => esc(a.label)).join('；')}</p>` : ''}
    </div>` : ''}
    <div class="factors">
      <h4>机型分组敏感度（当日）</h4>
      <ul class="factor-list">
        ${(day.groupBreakdown || []).map((item) => `<li><span>${esc(item.label)} · ${item.score} 分</span><span class="badge rk-${item.risk.key}">${item.risk.suit}</span></li>`).join('')}
      </ul>
    </div>
    <div class="factors">
      <h4>超限小时统计（${esc(profile.label)}）</h4>
      <ul class="factor-list">
        ${factors.map(([label, value]) => `<li><span>${esc(label)}</span><span class="fv ${value ? 'on' : ''}">${value ? `${value} 小时` : '—'}</span></li>`).join('')}
      </ul>
    </div>
    <div class="legend-block">
      <h4>各机型核心气动阈值速查</h4>
      <ul class="thresholds">
        <li><span>勇士(Su-35S)</span><b>全套云底≥1500m · 水平≥500m · 侧风≤22kt</b></li>
        <li><span>八一(歼-10C)</span><b>全套云底≥1200m · 水平≥450m · 侧风≤19kt</b></li>
        <li><span>骑士(L-15E)</span><b>阵风≤35 · 侧风≤15kt(极敏感) · 彩烟易散</b></li>
        <li><span>空军/海军单机</span><b>全套≥1000m · 通场≥400m · 舰载侧风≤24kt</b></li>
        <li><span>直升机编队</span><b>无跑道侧风限 · 阵风差≤21 · 80m切变≤14kt</b></li>
        <li><span>AG600/新舟/C909</span><b>侧风 AG600≤18 · 新舟≤20 · C909≤26kt</b></li>
      </ul>
    </div>
  `;
}

/* ---------- schedule & 10-aircraft-model impact matrix ---------- */

function defaultScheduleDate() {
  const today = shanghaiNow().date;
  const tomorrow = addDays(today, 1);
  if (tomorrow >= AIRSHOW_START && tomorrow <= AIRSHOW_END) return tomorrow;
  if (today >= AIRSHOW_START && today <= AIRSHOW_END) return today;
  return AIRSHOW_START;
}

function scheduleDateLabel(date, today, tomorrow) {
  if (date === tomorrow) return '明日适飞预案';
  if (date === today) return '今日适飞预案';
  return '当日适飞预案';
}

function stressBarColor(stress) {
  if (stress >= 0.74) return 'var(--risk-severe)';
  if (stress >= 0.45) return 'var(--risk-mid)';
  if (stress >= 0.25) return 'var(--risk-fair)';
  return 'var(--risk-low)';
}

function renderSchedule() {
  const el = $('#schedule');
  if (!el) return;
  const analysis = STATE.analysis[STATE.model];
  const data = STATE.data;
  if (!analysis || !data) return;

  const dates = dateRange(AIRSHOW_START, AIRSHOW_END);
  if (!STATE.scheduleDate) STATE.scheduleDate = defaultScheduleDate();
  const sel = dates.includes(STATE.scheduleDate) ? STATE.scheduleDate : dates[0];
  STATE.scheduleDate = sel;

  const now = shanghaiNow();
  const today = now.date;
  const tomorrow = addDays(today, 1);
  const tomorrowInRange = tomorrow >= AIRSHOW_START && tomorrow <= AIRSHOW_END;
  const sched = getScheduleForDate(sel);
  const items = sched ? sched.items : [];
  const showStart = items.length ? items[0].start : `${pad2(AIRSHOW_HOUR_START)}:00`;
  const showEnd = items.length ? items[items.length - 1].end : `${pad2(AIRSHOW_HOUR_END)}:00`;

  const day = analysis.days.get(sel) || null;
  const overall = day?.overall ?? { level: null, text: '该日模式数据不足，暂无法综合评定。' };
  const overallCls = overall.level == null ? 'rk-na' : SHOW_LEVELS[overall.level].cls;
  const overallLabel = overall.level == null ? '暂无数据' : `${SHOW_LEVELS[overall.level].word} · ${SHOW_LEVELS[overall.level].label}`;
  const modelLabel = MODELS.find((m) => m.key === STATE.model)?.label || STATE.model;
  const bestSource = currentBestSource(sel);
  const schedModelBits = [STATE.model === 'best' ? '模式 Open-Meteo 自动选模' : `模式 ${modelLabel}`];
  if (STATE.model === 'best' && bestSource) {
    schedModelBits.push(`落点 ${bestSource.label}（地面 ${bestSource.equalHours}/${bestSource.totalHours} 一致）`);
  }
  if (day?.nowcastApplied) schedModelBits.push('含实况校准');
  if (STATE.model === 'best') {
    const gapText = dayGapText(sel);
    if (gapText) schedModelBits.push(gapText);
  }
  const schedModelText = schedModelBits.join(' · ');

  const tabs = dates.map((date) => {
    const d = analysis.days.get(date);
    const lvl = d?.overall?.level;
    const cls = lvl == null ? 'rk-na' : SHOW_LEVELS[lvl].cls;
    const word = lvl == null ? '—' : SHOW_LEVELS[lvl].word;
    const active = date === sel;
    return `<button type="button" class="chip sched-tab ${active ? 'active' : ''}" data-sched-date="${date}" aria-pressed="${active}">
      <b>${monthDay(date)}</b>
      <span>${weekday(date)}</span>
      <i class="${cls}">${word}</i>
    </button>`;
  }).join('');

  const itemEvals = day?.itemEvals || [];
  const counts = day?.levelCounts || [0, 0, 0, 0];
  const naCount = itemEvals.filter((e) => e.level == null).length;

  // Render ONLY active aircraft models for the selected day (no dead categories!)
  const activeIds = day?.activeModelIds || [];
  const catCards = activeIds.map((id) => {
    const s = day?.modelSummaries?.[id];
    const model = AIRCRAFT_MODELS[id];
    const lvl = s?.level;
    const cls = lvl == null ? 'rk-na' : SHOW_LEVELS[lvl].cls;
    const label = lvl == null ? '无数据' : `${SHOW_LEVELS[lvl].word} · ${s.score}分`;
    const bestText = s?.bestHour == null ? '—' : `${pad2(s.bestHour)}:00`;
    const limitText = s?.reasons?.length ? s.reasons.join(' · ') : (s?.planLabel || '安全裕度内');
    return `<div class="sched-cat ${cls}">
      <div class="cat-head"><b>${esc(model.short)}</b><span class="badge ${cls}">${esc(label)}</span></div>
      <div class="cat-aircraft">${esc(model.aircraft)}</div>
      <p class="cat-note">${esc(model.note)}</p>
      <div class="cat-threshold">${esc(model.thresholdSummary)}</div>
      <div class="cat-meta"><span>最佳 ${bestText}</span><span>适飞 ${s?.flyable ?? 0}/${s?.total ?? 0}h</span></div>
      <div class="cat-limit">${esc(limitText)}</div>
    </div>`;
  }).join('');

  const rows = itemEvals.map((ev) => {
    const { item, model, level, score, planLabel, action, cond, why, agreement, topFactors, viewingNotes } = ev;
    const isNow = sel === now.date && now.hour * 60 >= item.startMin && now.hour * 60 < item.endMin;
    const cls = level == null ? 'rk-na' : SHOW_LEVELS[level].cls;
    const lvWord = level == null ? '—' : SHOW_LEVELS[level].word;

    const factorBarsMarkup = topFactors && topFactors.length
      ? `<div class="factor-bars">${topFactors.slice(0, 3).map((f) => {
        const pct = Math.max(8, Math.round(f.stress * 100));
        return `<div class="factor-bar-item" title="${esc(f.detail)}">
          <span>${esc(f.label)}</span>
          <span class="factor-bar-track"><i class="factor-bar-fill" style="width:${pct}%;background:${stressBarColor(f.stress)}"></i></span>
          <b>${esc(f.valueText)}</b>
        </div>`;
      }).join('')}</div>`
      : '<span class="factor-ok">各项因子充裕</span>';

    const viewingMarkup = viewingNotes?.length
      ? `<div class="viewing-notes">${viewingNotes.map((n) => `<span class="view-pill">${esc(n)}</span>`).join('')}</div>`
      : '';

    const agreeMarkup = agreement
      ? `<span class="agree-tag" title="多模式分歧 ${agreement.spread} 分，置信度${agreement.confidence}">${esc(agreement.text)}</span>`
      : '';

    return `<tr class="sched-row ${cls} ${isNow ? 'is-now' : ''}">
      <td class="num">${esc(item.start)}–${esc(item.end)}${isNow ? '<span class="now">现在</span>' : ''}<div class="dur">${item.duration} 分</div></td>
      <td class="team">
        <div>${esc(item.team)}${item.fleet ? ` <span class="fleet">${esc(item.fleet)}</span>` : ''}</div>
        <div class="aircraft-tag">${esc(item.aircraftTag || model.aircraft)}</div>
      </td>
      <td class="cond">
        <div>${esc(cond)}</div>
        <div class="why">${esc(why)}</div>
        ${viewingMarkup}
      </td>
      <td class="factors-col">${factorBarsMarkup}</td>
      <td class="act ${cls}">
        <div class="act-top"><span class="badge ${cls}">${esc(lvWord)} · ${score ?? '—'}分</span></div>
        <div class="act-plan">${esc(action)}</div>
        <div class="act-sub">${esc(planLabel)}</div>
        ${agreeMarkup}
      </td>
    </tr>`;
  }).join('');

  el.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="eyebrow">SHOW · ${sched ? esc(sched.label) : '日程'} · ${monthDay(sel)} ${weekday(sel)}${sel === tomorrow ? ' · 明日' : ''} · 10 类专属机型模型</div>
        <h2>每日表演日程与分机型精准预测</h2>
      </div>
      <div class="sched-head-actions">
        ${tomorrowInRange ? `<button type="button" class="chip ${sel === tomorrow ? 'active' : ''}" data-sched-tomorrow aria-pressed="${sel === tomorrow}">明日 ${monthDay(tomorrow)}</button>` : ''}
        <div class="switch small sched-tabs" role="group" aria-label="选择日期">${tabs}</div>
      </div>
    </div>
    <div class="sched-overall ${overallCls}">
      <div class="sched-overall-main">
        <div class="eyebrow">${esc(scheduleDateLabel(sel, today, tomorrow))} · ${monthDay(sel)} ${weekday(sel)} · 日程 ${esc(showStart)}–${esc(showEnd)} · 全日程加权 ${day?.score ?? '—'} 分</div>
        <div class="sched-grade">${esc(overallLabel)}</div>
        <p>${esc(overall.text)}</p>
      </div>
      <div class="sched-overall-side">
        <div class="sched-legend">
          ${SHOW_LEVELS.map((level) => `<span class="badge ${level.cls}">${level.word} · ${level.label}</span>`).join('')}
        </div>
        <div class="sched-model">${esc(schedModelText)}</div>
      </div>
    </div>
    <div class="sched-cats">${catCards}</div>
    <div class="sched-summary">
      <span class="sched-summary-label">逐项预案分布</span>
      ${SHOW_LEVELS.map((level, index) => `<span class="badge ${level.cls}">${level.word} · ${level.label} ${counts[index]} 项</span>`).join('')}
      ${naCount ? `<span class="badge rk-na">无数据 ${naCount} 项</span>` : ''}
    </div>
    <div class="table-scroll">
      <table class="sched-table">
        <caption class="sr-only">表演日程与分机型风险预案</caption>
        <thead><tr><th>时间</th><th>表演项目 · 机型</th><th>插值气象与观赏提示</th><th>主控因子压力</th><th>预案与一致度</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="empty">该日暂无日程数据。</td></tr>'}</tbody>
      </table>
    </div>
    <p class="hint">每项表演均采用亚小时时间插值与专属机型气动模型（含垂直/水平两级包线、向观众侧风加权、湿滑跑道折减与多因子复合边缘惩罚）。直升机不计跑道 05/23 侧风，改用全向风、阵风突增量与 80m 低空切变评估。</p>
  `;

  el.querySelectorAll('[data-sched-date]').forEach((button) => {
    button.addEventListener('click', () => {
      const date = button.dataset.schedDate;
      STATE.selectedDate = date;
      STATE.scheduleDate = date;
      renderStrip();
      renderDay();
      renderSchedule();
    });
  });

  const tomorrowButton = el.querySelector('[data-sched-tomorrow]');
  if (tomorrowButton) {
    tomorrowButton.addEventListener('click', () => {
      STATE.selectedDate = tomorrow;
      STATE.scheduleDate = tomorrow;
      renderStrip();
      renderDay();
      renderSchedule();
    });
  }

  renderModelNote();
}

/* ---------- multisource & aviation ---------- */

function divergenceFor(date, models) {
  const gusts = [];
  const viss = [];
  const clouds = [];
  const bases = [];
  for (const model of models) {
    const day = STATE.analysis[model.key]?.days.get(date);
    if (!day) continue;
    if (day.gustMax != null) gusts.push(day.gustMax);
    if (day.visMin != null) viss.push(day.visMin);
    if (day.cloudMean != null) clouds.push(day.cloudMean);
    if (day.baseMin != null) bases.push(day.baseMin);
  }
  if (gusts.length < 2) return { key: 'na', label: '数据不足' };

  const gustRange = Math.max(...gusts) - Math.min(...gusts);
  const visRange = viss.length >= 2 ? Math.max(...viss) - Math.min(...viss) : 0;
  const cloudRange = clouds.length >= 2 ? Math.max(...clouds) - Math.min(...clouds) : 0;
  const baseRange = bases.length >= 2 ? Math.max(...bases) - Math.min(...bases) : 0;
  if (gustRange <= 6 && visRange <= 1.5 && cloudRange <= 15 && baseRange <= 150) return { key: 'low', label: '一致' };
  if (gustRange <= 14 && visRange <= 3 && cloudRange <= 35 && baseRange <= 350) return { key: 'mid', label: '基本一致' };
  return { key: 'high', label: '分歧较大' };
}

function tierBadge(tier) {
  if (tier === 'pressure') return '气压层';
  if (tier === 'boundary') return '边界层';
  if (tier === 'surface') return '地面';
  return '';
}

function renderMultisource() {
  const el = $('#multisource');
  const data = STATE.data;
  if (!el || !data) return;

  const dates = dateRange(data.window.start, data.window.end)
    .filter((date) => date >= AIRSHOW_START && date <= AIRSHOW_END);
  if (!dates.length) {
    el.innerHTML = '';
    return;
  }

  const models = MODELS.filter((model) => CONSENSUS_MODEL_KEYS.includes(model.key) && STATE.analysis[model.key]);
  const metaByKey = new Map((data.models || []).map((item) => [item.key, item]));

  const head = models.map((model) => {
    const meta = metaByKey.get(model.key);
    const coverage = meta?.coverage;
    const tier = tierBadge(meta?.upperAirTier);
    return `<th scope="col"><span>${esc(model.label)}</span><small>${coverage ? `至 ${esc(monthDay(coverage.last))}` : '无数据'}${tier ? ` · ${tier}` : ''}</small></th>`;
  }).join('');

  const rows = dates.map((date) => {
    const cells = models.map((model) => {
      const day = STATE.analysis[model.key].days.get(date);
      const coverage = metaByKey.get(model.key)?.coverage;
      if (!day || (coverage && date > coverage.last)) {
        const title = coverage ? `该模式仅覆盖至 ${coverage.last}` : '无数据';
        return `<td class="ms-cell ms-na" title="${esc(title)}">—</td>`;
      }
      const gust = day.gustMax != null ? Math.round(day.gustMax) : null;
      const vis = day.visMin != null ? day.visMin.toFixed(1) : null;
      const cloud = day.cloudMean != null ? Math.round(day.cloudMean) : null;
      const base = day.baseMin != null ? `${Math.round(day.baseMin)}m` : '无低云';
      const bad = day.score < 60;
      return `<td class="ms-cell ${bad ? 'ms-bad' : ''}"><b>${day.score}分 · 阵风${gust ?? '—'}</b><span>能见 ${vis ?? '—'}km</span><em>云 ${cloud ?? '—'}% · 底 ${base}</em></td>`;
    }).join('');

    const spread = divergenceFor(date, models);
    return `<tr>
      <th scope="row">${monthDay(date)}<small>${weekday(date)}</small></th>
      ${cells}
      <td class="ms-spread ms-${spread.key}">${spread.label}</td>
    </tr>`;
  }).join('');

  const seven = data.sevenTimer?.days || {};
  const sevenRows = dates.map((date) => {
    const day = seven[date];
    if (!day) return '';
    return `<li><b>${monthDay(date)}</b> 云量 ${day.cloudMean ?? '—'}% · 风 ${day.windMax ?? '—'}km/h · 降水 ${day.precipSum ?? '—'}mm</li>`;
  }).filter(Boolean);

  el.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="eyebrow">MODEL · 多模式交叉 · 核心期</div>
        <h2>多源一致性核对</h2>
      </div>
      <span class="badge rk-na">权重：ECMWF 30% · UKMO 22% · GFS 22% · CMA 18% · METNO 8%</span>
    </div>
    <p class="ms-note">采用五家独立物理引擎加权中位数融合（ECMWF 9km 0.24 / UKMO 0.24 / GFS 0.20 / ICON 0.18 / CMA 0.14），并强制校验阵风 ≥ 持续风、露点 ≤ 气温。各单元格显示当日全日程加权分、阵风、最低能见度、平均云量与 BKN/OVC 有效云底。</p>
    <div class="ms-scroll">
      <table class="ms-table">
        <thead><tr><th scope="col">日期</th>${head}<th scope="col">分歧</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${sevenRows.length ? `<div class="ms-seven"><h4>7Timer 参考（3 小时值；权重较低）</h4><ul>${sevenRows.join('')}</ul></div>` : ''}
  `;
}

function renderAviation() {
  const el = $('#aviation');
  const data = STATE.data;
  if (!el || !data) return;

  const aviation = data.aviation || {};
  const metars = aviation.metar || [];
  const tafs = aviation.taf || [];
  const order = ['VMMC', 'VHHH', 'ZGSZ'];
  const names = { VMMC: '澳门国际机场（~23km · 主校准站）', VHHH: '香港国际机场（~60km）', ZGSZ: '深圳宝安机场（~65km）' };
  const metarById = new Map(metars.map((item) => [item.icaoId, item]));
  const tafById = new Map(tafs.map((item) => [item.icaoId, item]));

  const cards = order.map((id) => {
    const metar = metarById.get(id);
    const taf = tafById.get(id);
    if (!metar && !taf) return '';

    const name = names[id] || metar?.name || id;
    const category = String(metar?.fltCat || '—').toUpperCase();
    const categoryKey = ['VFR', 'MVFR', 'IFR', 'LIFR'].includes(category) ? category.toLowerCase() : 'na';
    const clouds = (metar?.clouds || [])
      .map((cloud) => `${cloud.cover} ${cloud.base != null ? `${Math.round(cloud.base * 0.3048)}m` : '—'}`)
      .join(' / ') || '—';
    const wind = metar?.wdir != null
      ? `${String(Math.round(metar.wdir)).padStart(3, '0')}° ${metar.wspd ?? '—'}${metar.wgst ? `G${metar.wgst}` : ''} kt`
      : '—';

    return `<article class="metar-card" data-icao="${esc(id)}">
      <div class="metar-head">
        <div>
          <h3>${esc(name)}</h3>
          <span class="icao">${esc(id)} · 实况 ${metar ? metarTime(metar.reportTime) : '—'}</span>
        </div>
        <span class="badge fc-${categoryKey}">${esc(category)}</span>
      </div>
      <div class="metar-grid">
        <div><span>风</span><strong>${esc(wind)}</strong></div>
        <div><span>能见度</span><strong>${esc(metar?.visib ?? '—')}</strong></div>
        <div><span>云层</span><strong>${esc(clouds)}</strong></div>
        <div><span>温度 / 露点</span><strong>${esc(metar?.temp ?? '—')} / ${esc(metar?.dewp ?? '—')} °C</strong></div>
      </div>
      ${taf ? `<details class="taf"><summary>TAF 预报</summary><pre>${esc(taf.rawTAF || '')}</pre></details>` : ''}
      ${metar ? `<details class="raw"><summary>原始 METAR</summary><pre>${esc(metar.rawOb || '')}</pre></details>` : ''}
    </article>`;
  }).join('');

  const nowcastNote = STATE.analysis.consensus?.nowcast?.note || data.nowcast?.note || '';

  el.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="eyebrow">METAR · 周边航空系统 · 实况校准源</div>
        <h2>区域机场 METAR / TAF</h2>
      </div>
      <span class="badge rk-na">VMMC 0.65 · VHHH 0.20 · ZGSZ 0.15 临近校准</span>
    </div>
    <p class="aviation-note">珠海金湾（ZGSD）不公开 METAR/TAF；系统自动解析距金湾仅约 23 km 的澳门 VMMC 及香港 VHHH、深圳 ZGSZ 实况，对未来 0–6 小时数值预报执行距离加权偏差校正，并叠加 TAF 雷暴/低云预警。${nowcastNote ? `当前状态：${esc(nowcastNote)}。` : ''}</p>
    <div class="metar-grid-list">${cards || '<p class="empty">暂无周边机场实况。</p>'}</div>
  `;
}

/* ---------- AI panel & footer ---------- */

function aiLevelKey(level) {
  const text = String(level || '');
  if (text.includes('不宜')) return 'severe';
  if (text.includes('明显受限')) return 'high';
  if (text.includes('受限')) return 'mid';
  if (text.includes('基本适宜')) return 'fair';
  if (text.includes('适宜')) return 'low';
  return 'na';
}

function aiWindowKey(window) {
  const text = String(window?.reason || '');
  if (/雷暴|下击暴流|风切变|冰雹|强对流/.test(text)) return 'high';
  if (/大雨|强降水|阵风|侧风|低云|能见度/.test(text)) return 'mid';
  return 'low';
}

function aiHeader(ai, note) {
  const stamp = ai?.at ? formatDateTime(ai.at) : '—';
  return `<div class="ai-head">
    <div class="ai-title">
      <span class="ai-mark">AI</span>
      <div>
        <div class="eyebrow">AI OPS · 分机型规则引擎之上</div>
        <h2>AI 综合研判</h2>
      </div>
    </div>
    <div class="ai-meta">
      <span class="ai-model">${esc(ai?.model || 'AI')}</span>
      <span>${esc(stamp)}${ai?.cached ? ' · 缓存' : ''}</span>
      ${note ? `<span class="ai-stale">${esc(note)}</span>` : ''}
    </div>
  </div>`;
}

function renderAIPanel() {
  const el = $('#aiPanel');
  if (!el) return;
  const ai = STATE.ai;

  if (!ai) {
    if (STATE.aiLoading) {
      el.innerHTML = `${aiHeader(null)}<div class="loading"><div class="skel skel-lg"></div><div class="skel"></div><div class="skel skel-sm"></div></div>`;
      return;
    }
    if (STATE.aiError) {
      el.innerHTML = `${aiHeader(null, '不可用')}
        <div class="ai-error">
          <p>AI 研判暂不可用：${esc(STATE.aiError.message || STATE.aiError)}</p>
          <p>上方分机型规则引擎仍正常运作；稍后刷新即可恢复。</p>
        </div>`;
      return;
    }
    return;
  }

  if (ai.enabled === false) {
    el.innerHTML = `${aiHeader(ai, '未启用')}
      <div class="ai-disabled">
        <p>未检测到 AI 凭据，当前仅展示分机型规则研判。</p>
        <p>在服务端配置 <code>AI_BASE_URL</code>、<code>AI_API_KEY</code> 与 <code>AI_MODEL</code> 后重启即可启用 AI 解读。</p>
      </div>`;
    return;
  }

  if (ai.pending) {
    el.innerHTML = `${aiHeader(ai, ai.generating ? '生成中' : '等待定时更新')}
      <div class="ai-disabled">
        <p>${ai.generating ? 'AI 研判正在生成，完成后会自动显示。' : 'AI 研判将在下一次定时更新时生成，也可点击右上角「立即刷新」手动更新。'}</p>
      </div>`;
    return;
  }

  if (!ai.summary && !Array.isArray(ai.days)) {
    el.innerHTML = `${aiHeader(ai, '不可用')}
      <div class="ai-error">
        <p>AI 研判暂不可用：${esc(ai.error || 'AI 返回内容为空')}</p>
      </div>`;
    return;
  }

  const days = Array.isArray(ai.days) ? ai.days : [];
  const windows = Array.isArray(ai.riskWindows) ? ai.riskWindows : [];
  const advice = Array.isArray(ai.advice) ? ai.advice : [];
  const note = ai.stale || ai.error || STATE.aiError
    ? '更新失败，展示上次结果'
    : (ai.refreshing ? '新一轮研判生成中 · 展示上次结果' : '');

  const today = shanghaiNow().date;
  const dayMarkup = days.map((day) => {
    const isPast = day.date < today;
    return `
    <li class="ai-day">
      <div class="ai-day-top">
        <span class="ai-date">${esc(monthDay(day.date))} ${esc(weekday(day.date))}${isPast ? ' · 已过' : ''}</span>
        <span class="badge rk-${aiLevelKey(day.level)}">${esc(day.level || '—')}</span>
      </div>
      <p>${esc(day.text)}</p>
    </li>`;
  }).join('');

  const windowMarkup = windows.map((window) => `
    <div class="ai-window wl-${aiWindowKey(window)}">
      <b>${esc(monthDay(window.date))} ${pad2(window.start)}–${pad2(window.end)} 时</b>
      <span>${esc(window.reason || '重点时段')}</span>
    </div>`).join('');

  const adviceMarkup = advice.map((item) => `<li>${esc(item)}</li>`).join('');

  el.innerHTML = `
    ${aiHeader(ai, note)}
    <p class="ai-summary">${esc(ai.summary || '暂无总体结论。')}</p>
    <div class="ai-chips">
      <span class="badge rk-na">置信度 ${esc(ai.confidence || '未标注')}</span>
      ${windows.length ? `<span class="badge rk-mid">${windows.length} 个风险时段</span>` : '<span class="badge rk-low">无突出风险时段</span>'}
    </div>
    <div class="ai-grid">
      <div class="ai-block">
        <h4>逐日要点</h4>
        ${dayMarkup ? `<ul class="ai-days">${dayMarkup}</ul>` : '<p class="ai-none">暂无逐日要点。</p>'}
      </div>
      <div class="ai-block">
        <h4>风险时段</h4>
        ${windowMarkup ? `<div class="ai-windows">${windowMarkup}</div>` : '<p class="ai-none">暂无突出风险时段。</p>'}
        <h4 class="ai-advice-title">运行建议</h4>
        ${adviceMarkup ? `<ol class="ai-advice">${adviceMarkup}</ol>` : '<p class="ai-none">暂无建议。</p>'}
      </div>
    </div>
    ${ai.uncertainty ? `<p class="ai-uncertainty">不确定性：${esc(ai.uncertainty)}</p>` : ''}
    <p class="ai-disclaimer">AI 生成内容基于同一套分机型规则引擎输入，仅供观展与研判参考；放行以现场实况与官方决定为准。</p>
  `;
}

function renderFooter() {
  const el = $('#footer');
  const data = STATE.data;
  if (!el || !data) return;

  const warnings = Array.isArray(data.warnings) ? data.warnings : [];
  el.innerHTML = `
    <div class="src">
      <strong>数据与物理建模</strong>
      <p>金湾本场：Open-Meteo 五家独立数值预报（加权共识 / ECMWF 9km / UKMO / GFS / ICON / CMA，含 80m/120m 低空风与 975–850hPa 气压层湿度/风场），覆盖 ${esc(data.window.start)} 至 ${esc(data.window.end)}。</p>
      <p>临近校准：融合澳门 VMMC、香港 VHHH、深圳 ZGSZ 实时 METAR/TAF，对未来 0–6h 预报做衰减偏差校正并叠加 TAF 预警。</p>
      <p>分机型精准评估：内置 10 类专属参演机型气动模型，支持垂直/水平两级降级预案、向观众侧风加权、湿滑跑道折减与复合边缘风险惩罚；直升机独立采用全向风与低空切变模型。</p>
      ${warnings.length ? `<p class="warn">数据提示：${warnings.map((item) => esc(item)).join('；')}</p>` : ''}
    </div>
    <div class="src">
      <strong>更新机制</strong>
      <p>服务端每 30 分钟定时刷新天气与 AI 研判；前后端共用同一套 <code>engine/</code> 计算模块，确保总览、逐时表、日程预案与 AI 结论完全一致。最后成功更新：${STATE.lastUpdate ? esc(formatDateTime(STATE.lastUpdate)) : '—'}。</p>
    </div>
    <div class="stamp">
      <b>REFERENCE ONLY</b>
      <span>非飞行运行依据 · NOT FOR FLIGHT OPS</span>
    </div>
  `;
}

/* ---------- states & guestbook ---------- */

function renderLoading() {
  if (STATE.data) return;
  const verdict = $('#verdictMain');
  if (verdict) {
    verdict.innerHTML = `<div class="loading">
      <div class="skel skel-lg"></div>
      <div class="skel"></div>
      <div class="skel skel-sm"></div>
    </div>`;
  }
  const strip = $('#daystrip');
  if (strip) strip.innerHTML = '<div class="loading-strip">正在获取金湾本场多层气象与周边机场实况…</div>';
}

function renderError(error) {
  const verdict = $('#verdictMain');
  if (!verdict) return;
  const facts = $('#verdictFacts');
  if (facts) facts.innerHTML = '';
  const message = error?.message ? String(error.message) : '未知错误';
  verdict.innerHTML = `<div class="error">
    <h2>无法获取天气数据</h2>
    <p>${esc(message)}</p>
    <p>请确认本地服务已启动：在项目目录运行 <code>node server.mjs</code>，然后访问 <code>http://localhost:8787</code>。</p>
    <button type="button" class="btn" id="retryBtn">重试</button>
  </div>`;
  $('#retryBtn')?.addEventListener('click', () => load(true));
}

function renderFileProtocolNotice() {
  const verdict = $('#verdictMain');
  if (!verdict) return;
  verdict.innerHTML = `<div class="error">
    <h2>请通过本地服务打开</h2>
    <p>该页面需要实时读取天气数据与 ES 模块，直接双击文件无法运行。请在项目目录运行 <code>node server.mjs</code>，然后访问 <code>http://localhost:8787</code>。</p>
  </div>`;
}

function fmtCount(value) {
  return Number(value || 0).toLocaleString('zh-CN');
}

function fmtMessageTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function renderStats() {
  const s = STATE.stats;
  const total = s ? fmtCount(s.total) : '--';
  const today = s ? fmtCount(s.today) : '--';
  const visits = $('#visits');
  if (visits) visits.textContent = `访问 ${total}`;
  const boardCount = $('#boardCount');
  if (boardCount) boardCount.textContent = `今日 ${today} 次访问`;
}

function renderBoard() {
  const list = $('#boardList');
  if (!list) return;
  renderPager();
  if (STATE.boardError) {
    list.innerHTML = `<li class="board-empty">留言加载失败：${esc(STATE.boardError.message || STATE.boardError)}</li>`;
    return;
  }
  if (!STATE.messages.length) {
    list.innerHTML = '<li class="board-empty">还没有留言，来说第一句。</li>';
    return;
  }
  list.innerHTML = STATE.messages.map((item) => `
    <li class="board-item">
      <div class="board-meta">
        <span class="board-who">
          <span class="board-name">${esc(item.name || '匿名')}</span>
          <span class="board-region">${esc(item.region || '未知地区')}</span>
        </span>
        <span class="board-time">${esc(fmtMessageTime(item.at))}</span>
      </div>
      <p class="board-text">${esc(item.text)}</p>
    </li>
  `).join('');
}

function renderPager() {
  const pager = $('#boardPager');
  const info = $('#boardPageInfo');
  const prev = $('#boardPrev');
  const next = $('#boardNext');
  if (!pager) return;
  pager.hidden = STATE.boardPages <= 1;
  if (info) info.textContent = `第 ${STATE.boardPage} / ${STATE.boardPages} 页 · 共 ${STATE.boardTotal} 条 · 每页 10 条`;
  if (prev) prev.disabled = STATE.boardPage <= 1;
  if (next) next.disabled = STATE.boardPage >= STATE.boardPages;
}

async function loadStats(record = false) {
  try {
    const response = await fetch(record ? '/api/visit' : '/api/stats', {
      method: record ? 'POST' : 'GET',
      cache: 'no-store',
      headers: record ? { 'content-type': 'application/json' } : undefined,
      body: record ? '{}' : undefined,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    STATE.stats = await response.json();
  } catch {
    if (record) {
      try {
        const response = await fetch('/api/stats', { cache: 'no-store' });
        if (response.ok) STATE.stats = await response.json();
      } catch {
      }
    }
  }
  renderStats();
}

async function loadMessages(page = STATE.boardPage) {
  try {
    const response = await fetch(`/api/messages?page=${Number(page) || 1}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    STATE.messages = Array.isArray(data.messages) ? data.messages : [];
    STATE.boardPage = Number(data.page) || 1;
    STATE.boardPages = Math.max(1, Number(data.pages) || 1);
    STATE.boardTotal = Number(data.total) || 0;
    STATE.boardError = null;
  } catch (error) {
    STATE.boardError = error;
  }
  renderBoard();
  const list = $('#boardList');
  if (list) list.scrollTop = 0;
}

function bootBoard() {
  const form = $('#boardForm');
  if (!form) return;
  const hint = $('#boardHint');
  const submit = $('#boardSubmit');
  const text = $('#boardText');
  const name = $('#boardName');

  $('#boardPrev')?.addEventListener('click', () => {
    if (STATE.boardPage > 1) loadMessages(STATE.boardPage - 1);
  });
  $('#boardNext')?.addEventListener('click', () => {
    if (STATE.boardPage < STATE.boardPages) loadMessages(STATE.boardPage + 1);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = text?.value.trim() || '';
    if (!body) {
      if (hint) hint.textContent = '请先写点内容。';
      text?.focus();
      return;
    }
    if (submit) {
      submit.disabled = true;
      submit.textContent = '发布中…';
    }
    if (hint) hint.textContent = '正在发布…';
    try {
      const response = await fetch('/api/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name?.value || '', text: body }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || `HTTP ${response.status}`);
      STATE.messages = Array.isArray(data.messages) ? data.messages : STATE.messages;
      STATE.boardPage = Number(data.page) || 1;
      STATE.boardPages = Math.max(1, Number(data.pages) || 1);
      STATE.boardTotal = Number(data.total) || 0;
      STATE.boardError = null;
      renderBoard();
      const list = $('#boardList');
      if (list) list.scrollTop = 0;
      if (text) text.value = '';
      if (hint) hint.textContent = '已发布，感谢留言。';
      toast('留言已发布');
    } catch (error) {
      if (hint) hint.textContent = error.message || '发布失败，请稍后再试。';
    } finally {
      if (submit) {
        submit.disabled = false;
        submit.textContent = '发布';
      }
    }
  });
}

/* ---------- load / refresh ---------- */

function pickDefaultDate(dates) {
  const today = shanghaiNow().date;
  if (dates.includes(today)) return today;
  if (dates.length && today > dates[dates.length - 1]) return dates[dates.length - 1];
  if (dates.includes(AIRSHOW_START)) return AIRSHOW_START;
  return dates[0];
}

function buildAnalyses() {
  STATE.analysis = analyzeAllModels(STATE.data, {
    viewKey: STATE.profile,
    nowIso: STATE.data?.generatedAt || new Date().toISOString(),
  });
  STATE.bestSourceByDate = buildBestMatchSources(STATE.data);
  if (!STATE.analysis[STATE.model]) {
    STATE.model = STATE.analysis.consensus ? 'consensus' : 'best';
  }
}

const SLOT_OFFSET_MS = 15 * 1000;
let aiRetryTimer = null;
let aiPendingRetries = 0;

function nextSlotAt() {
  return Math.ceil(Date.now() / REFRESH_MS) * REFRESH_MS + SLOT_OFFSET_MS;
}

function scheduleAiRetry(delay = 20000) {
  clearTimeout(aiRetryTimer);
  aiRetryTimer = setTimeout(() => {
    if (!STATE.aiLoading) loadAI(false);
  }, delay);
}

async function load(force = false) {
  if (STATE.loading) return;
  if (location.protocol === 'file:') {
    renderFileProtocolNotice();
    return;
  }

  STATE.loading = true;
  renderLoading();

  try {
    const response = await fetch(`/api/weather${force ? '?force=1' : ''}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data || !data.forecast || !data.forecast.best) throw new Error('数据格式异常');

    STATE.data = data;
    buildAnalyses();

    const dates = dateRange(data.window.start, data.window.end);
    if (!STATE.selectedDate || !dates.includes(STATE.selectedDate)) {
      STATE.selectedDate = pickDefaultDate(dates);
    }

    STATE.lastUpdate = data.generatedAt ? new Date(data.generatedAt) : new Date();
    const slot = Math.floor(Date.now() / REFRESH_MS) * REFRESH_MS;
    const generated = data.generatedAt ? new Date(data.generatedAt).getTime() : 0;
    const waitingForSlot = generated < slot && Date.now() - slot < 3 * 60 * 1000;
    STATE.nextRefresh = waitingForSlot
      ? Math.min(nextSlotAt(), Date.now() + 30 * 1000)
      : nextSlotAt();
    STATE.error = null;
    renderAll();
    if (force) toast('已刷新');
  } catch (error) {
    STATE.error = error;
    STATE.nextRefresh = Date.now() + 5 * 60 * 1000;
    renderError(error);
  } finally {
    STATE.loading = false;
  }
}

async function loadAI(force = false) {
  if (STATE.aiLoading) return;
  STATE.aiLoading = true;
  if (!STATE.ai) renderAIPanel();
  try {
    const response = await fetch(`/api/ai${force ? '?force=1' : ''}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    STATE.ai = await response.json();
    STATE.aiError = null;
    if (STATE.ai?.refreshing) {
      aiPendingRetries = 0;
      scheduleAiRetry(20000);
    } else if (STATE.ai?.pending && aiPendingRetries < 18) {
      aiPendingRetries += 1;
      scheduleAiRetry(10000);
    } else {
      aiPendingRetries = 0;
      clearTimeout(aiRetryTimer);
    }
  } catch (error) {
    STATE.aiError = error;
  } finally {
    STATE.aiLoading = false;
    renderAIPanel();
  }
}

function renderAll() {
  if (!STATE.data || !STATE.analysis[STATE.model]) return;
  renderHeader();
  renderVerdict();
  renderAIPanel();
  renderStrip();
  renderDay();
  renderSchedule();
  renderMultisource();
  renderAviation();
  renderFooter();
  tick();
}

function tick() {
  const clock = $('#clock');
  if (clock) {
    clock.textContent = new Date().toLocaleTimeString('zh-CN', {
      timeZone: 'Asia/Shanghai', hour12: false,
    });
  }

  const next = $('#nextUpdate');
  if (next && STATE.nextRefresh) {
    const left = Math.max(0, STATE.nextRefresh - Date.now());
    const minutes = Math.floor(left / 60000);
    const seconds = Math.floor((left % 60000) / 1000);
    next.textContent = `下次更新 ${pad2(minutes)}:${pad2(seconds)}`;
  }

  if (STATE.nextRefresh && Date.now() >= STATE.nextRefresh && !STATE.loading) {
    load(false).then(() => loadAI(false));
  }
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

/* ---------- boot ---------- */

function boot() {
  $('#refreshBtn')?.addEventListener('click', () => {
    load(true).then(() => loadAI(true));
  });

  if (location.protocol === 'file:') {
    renderFileProtocolNotice();
    return;
  }

  load();
  loadAI();
  loadStats(true);
  loadMessages();
  bootBoard();
  setInterval(loadMessages, 5 * 60 * 1000);
  setInterval(tick, 1000);
}

boot();
