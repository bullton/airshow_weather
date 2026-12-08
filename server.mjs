import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const REFRESH_MS = 30 * 60 * 1000;
const WEATHER_STALE_MS = REFRESH_MS + 5 * 60 * 1000;
const AI_STALE_MS = REFRESH_MS + 10 * 60 * 1000;

const DATA_DIR = path.join(ROOT, 'data');
const STATS_FILE = path.join(DATA_DIR, 'stats.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');
const MESSAGE_LIMIT = 200;
const MESSAGE_PAGE_SIZE = 10;
const MESSAGE_MAX = 300;
const NAME_MAX = 20;
const POST_INTERVAL_MS = 15 * 1000;

let stats = { total: 0, days: {} };
let messages = [];
let storeReady = null;
let writeChain = Promise.resolve();
const postLog = new Map();
const regionCache = new Map();

try {
  process.loadEnvFile?.(path.join(ROOT, '.env'));
} catch {
}

const AIRSHOW_START = '2026-12-07';
const AIRSHOW_END = '2026-12-13';
const AIRSHOW_HOUR_START = 10;
const AIRSHOW_HOUR_END = 15;
const AIRSHOW_TIME_LABEL = '10:30–15:30';
const HISTORY_START = '2026-12-06';
const WINDOW_END = '2026-12-15';

const SITE = {
  name: '珠海金湾机场',
  icao: 'ZGSD',
  lat: 22.006,
  lon: 113.376,
  runway: '05/23',
  runwayHeading: 47,
  airshowStart: AIRSHOW_START,
  airshowEnd: AIRSHOW_END,
};

const MODELS = [
  { key: 'best', label: 'Best-match', id: 'best_match' },
  { key: 'ecmwf', label: 'ECMWF', id: 'ecmwf_ifs025' },
  { key: 'gfs', label: 'GFS', id: 'gfs_seamless' },
  { key: 'metno', label: 'MET Norway', id: 'metno_seamless' },
  { key: 'ukmo', label: 'UKMO', id: 'ukmo_seamless' },
  { key: 'cma', label: 'CMA', id: 'cma_grapes_global' },
];

const AI_BASE = (process.env.AI_BASE_URL || process.env.OPENAI_BASE_URL || '').replace(/\/+$/, '');
const AI_KEY = process.env.AI_API_KEY || process.env.OPENAI_API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || 'deepseek-v4.1-flash';
const AI_ENABLED = Boolean(AI_BASE && AI_KEY);

let aiCache = { at: 0, data: null };
let aiInflight = null;

const HOURLY = [
  'temperature_2m', 'dew_point_2m', 'relative_humidity_2m', 'precipitation',
  'precipitation_probability', 'weather_code', 'cloud_cover', 'cloud_cover_low',
  'cloud_cover_mid', 'cloud_cover_high', 'visibility', 'wind_speed_10m',
  'wind_direction_10m', 'wind_gusts_10m', 'cape', 'pressure_msl',
];

const DAILY = [
  'weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_sum',
  'precipitation_probability_max', 'wind_speed_10m_max', 'wind_gusts_10m_max',
  'wind_direction_10m_dominant', 'cloud_cover_mean', 'visibility_mean',
  'sunrise', 'sunset',
];

function shanghaiToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

async function getJson(url, timeout = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'zhuhai-airshow-weather/1.0' },
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchForecast(modelId, start, end) {
  const params = new URLSearchParams({
    latitude: String(SITE.lat),
    longitude: String(SITE.lon),
    hourly: HOURLY.join(','),
    daily: DAILY.join(','),
    timezone: 'Asia/Shanghai',
    start_date: start,
    end_date: end,
    models: modelId,
  });
  const data = await getJson(`https://api.open-meteo.com/v1/forecast?${params}`, 35000);
  return {
    timezone: data.timezone || 'Asia/Shanghai',
    hourly: data.hourly || null,
    daily: data.daily || null,
  };
}

async function fetchMetar() {
  const url = 'https://aviationweather.gov/api/data/metar?ids=VMMC,VHHH,ZGSZ&format=json&hours=4';
  const arr = await getJson(url, 20000);
  const latest = new Map();
  for (const report of Array.isArray(arr) ? arr : []) {
    if (!report?.icaoId) continue;
    const prev = latest.get(report.icaoId);
    if (!prev || String(report.reportTime || '') > String(prev.reportTime || '')) {
      latest.set(report.icaoId, report);
    }
  }
  return [...latest.values()].map((r) => ({
    icaoId: r.icaoId,
    name: r.name || r.icaoId,
    reportTime: r.reportTime,
    temp: r.temp,
    dewp: r.dewp,
    wdir: r.wdir,
    wspd: r.wspd,
    visib: r.visib,
    cover: r.cover,
    clouds: r.clouds || [],
    fltCat: r.fltCat || '—',
    rawOb: r.rawOb || '',
  }));
}

async function fetchTaf() {
  const url = 'https://aviationweather.gov/api/data/taf?ids=VMMC,VHHH,ZGSZ&format=json';
  const arr = await getJson(url, 20000);
  const latest = new Map();
  for (const report of Array.isArray(arr) ? arr : []) {
    if (!report?.icaoId) continue;
    const prev = latest.get(report.icaoId);
    if (!prev || String(report.issueTime || '') > String(prev.issueTime || '')) {
      latest.set(report.icaoId, report);
    }
  }
  return [...latest.values()].map((r) => ({
    icaoId: r.icaoId,
    name: r.name || r.icaoId,
    issueTime: r.issueTime,
    validTimeFrom: r.validTimeFrom,
    validTimeTo: r.validTimeTo,
    rawTAF: r.rawTAF || '',
  }));
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function round(value, digits = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function weekdayZh(date) {
  const value = new Date(`${date}T12:00:00+08:00`);
  if (Number.isNaN(value.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    weekday: 'short', timeZone: 'Asia/Shanghai',
  }).format(value);
}

function shanghaiTime(input) {
  if (!input) return '—';
  const value = new Date(input);
  if (Number.isNaN(value.getTime())) return String(input);
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(value).replace(/\//g, '-');
}

function shortDate(date) {
  return `${date.slice(5, 7)}/${date.slice(8, 10)}`;
}

function angleDiff(a, b) {
  let diff = Math.abs(a - b) % 360;
  if (diff > 180) diff = 360 - diff;
  return diff;
}

function crosswindKt(dir, speed, gust) {
  if (dir == null) return null;
  const runway = angleDiff(dir, 47) <= angleDiff(dir, 227) ? 47 : 227;
  const factor = Math.abs(Math.sin((angleDiff(dir, runway) * Math.PI) / 180));
  const value = gust ?? speed;
  if (value == null) return null;
  return round((value * factor) / 1.852, 1);
}

const WX_TEXT = {
  0: '晴', 1: '大部晴朗', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '小毛毛雨', 53: '毛毛雨', 55: '浓毛毛雨',
  56: '冻毛毛雨', 57: '浓冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
  80: '小阵雨', 81: '阵雨', 82: '强阵雨',
  85: '小阵雪', 86: '强阵雪',
  95: '雷暴', 96: '雷暴伴冰雹', 99: '强雷暴伴冰雹',
};

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

const COMPASS = {
  N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
  S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5,
};

function compassToDeg(direction) {
  return COMPASS[String(direction || '').toUpperCase()] ?? null;
}

function sevenTimerCode(weather, precipType) {
  const text = String(weather || '').toLowerCase();
  const precip = String(precipType || '').toLowerCase();
  if (text.includes('ts') || text.includes('thunder') || precip.includes('thunder')) return 95;
  if (text.includes('snow') || precip.includes('snow')) return 71;
  if (text.includes('rain') || precip.includes('rain')) return 61;
  if (text.includes('fog')) return 45;
  if (text.includes('pcloudy')) return 1;
  if (text.includes('mcloudy')) return 2;
  if (text.includes('cloudy')) return 3;
  if (text.includes('clear') || text.includes('sunny')) return 0;
  return 0;
}

function summarizeSevenTimer(series) {
  const byDate = new Map();
  for (const item of series) {
    byDate.set(item.date, byDate.get(item.date) || []);
    byDate.get(item.date).push(item);
  }

  const days = {};
  for (const [date, rows] of byDate) {
    const daytime = rows.filter((row) => row.hour >= AIRSHOW_HOUR_START && row.hour <= AIRSHOW_HOUR_END);
    const use = daytime.length ? daytime : rows;
    const clouds = use.map((row) => row.cloud).filter((value) => value != null);
    const winds = use.map((row) => row.wind).filter((value) => value != null);
    const precs = use.map((row) => row.precip).filter((value) => value != null);
    const temps = use.map((row) => row.temp).filter((value) => value != null);
    days[date] = {
      cloudMean: clouds.length ? Math.round(mean(clouds)) : null,
      windMax: winds.length ? Math.round(Math.max(...winds)) : null,
      precipSum: round(precs.reduce((sum, value) => sum + value, 0), 1),
      tempMin: temps.length ? Math.min(...temps) : null,
      tempMax: temps.length ? Math.max(...temps) : null,
      hours: use.length,
      weather: use.length ? WX_TEXT[use[0].code] || use[0].weather || '—' : '—',
    };
  }
  return days;
}

async function fetchSevenTimer(now = Date.now()) {
  const params = new URLSearchParams({
    lon: String(SITE.lon),
    lat: String(SITE.lat),
    ac: '0',
    unit: 'metric',
    output: 'json',
    tzshift: '0',
  });
  const data = await getJson(`https://www.7timer.info/bin/civil.php?${params}`, 25000);
  const init = String(data?.init || '');
  if (!/^\d{10}$/.test(init)) {
    return { source: '7Timer!', series: [], days: {}, error: 'init 格式异常' };
  }

  const base = Date.UTC(
    Number(init.slice(0, 4)),
    Number(init.slice(4, 6)) - 1,
    Number(init.slice(6, 8)),
    Number(init.slice(8, 10)),
  );

  const series = [];
  for (const item of Array.isArray(data.dataseries) ? data.dataseries : []) {
    const timepoint = Number(item.timepoint);
    if (!Number.isFinite(timepoint)) continue;
    const utcMs = base + timepoint * 3600 * 1000;
    if (utcMs < now - 60 * 60 * 1000) continue;
    const local = new Date(utcMs + 8 * 3600 * 1000);

    const cloudcover = Number(item.cloudcover);
    const precipAmount = Number(item.prec_amount);
    const windSpeed = Number(item.wind10m?.speed);
    const temp = Number(item.temp2m);
    const rh = item.rh2m ? Number(String(item.rh2m).replace('%', '')) : NaN;

    series.push({
      time: local.toISOString().slice(0, 16),
      date: local.toISOString().slice(0, 10),
      hour: local.getUTCHours(),
      cloud: Number.isFinite(cloudcover) ? Math.round((cloudcover / 9) * 100) : null,
      precip: Number.isFinite(precipAmount) ? round(precipAmount, 1) : null,
      precipType: item.prec_type || 'none',
      temp: Number.isFinite(temp) ? temp : null,
      humidity: Number.isFinite(rh) ? rh : null,
      wind: Number.isFinite(windSpeed) ? round(windSpeed * 3.6) : null,
      windDir: compassToDeg(item.wind10m?.direction),
      code: sevenTimerCode(item.weather, item.prec_type),
      weather: item.weather || '',
    });
  }

  return { source: '7Timer!', series, days: summarizeSevenTimer(series), error: null };
}

function modelCoverage(forecast) {
  const hourly = forecast?.hourly;
  if (!hourly || !Array.isArray(hourly.time)) return null;

  let first = null;
  let last = null;
  for (let index = 0; index < hourly.time.length; index += 1) {
    const has = ['visibility', 'cloud_cover_low', 'wind_gusts_10m', 'temperature_2m'].some(
      (key) => Array.isArray(hourly[key]) && hourly[key][index] != null,
    );
    if (!has) continue;
    if (!first) first = hourly.time[index].slice(0, 10);
    last = hourly.time[index].slice(0, 10);
  }
  return first ? { first, last } : null;
}

function summarizeRows(rows) {
  const collect = (key) => rows.map((row) => row[key]).filter((value) => value != null);
  const min = (values) => (values.length ? Math.min(...values) : null);
  const max = (values) => (values.length ? Math.max(...values) : null);
  return {
    baseMin: min(collect('ceiling')),
    visMin: min(collect('vis')),
    gustMax: max(collect('gust')),
    xwMax: max(collect('xw')),
    precipSum: round(rows.reduce((sum, row) => sum + (row.precip || 0), 0), 1),
    cloudMean: (() => {
      const values = collect('cloud');
      return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
    })(),
    tsHours: rows.filter((row) => [95, 96, 99].includes(row.code)).length,
  };
}

const CEILING_FLOOR = 60;
const CEILING_MIN_COVER = 15;
const CEILING_HUMID_VIS = 8;
const CONSENSUS_MODEL_KEYS = ['ecmwf', 'gfs', 'metno', 'ukmo', 'cma'];
const CONSENSUS_MIN_MODELS = 3;

function estimateCeiling(temp, dewp, lowCloud, visKm) {
  if (typeof temp !== 'number' || typeof dewp !== 'number') return null;
  if (typeof lowCloud !== 'number' || !Number.isFinite(lowCloud)) return null;
  const moist = lowCloud >= CEILING_MIN_COVER
    || (typeof visKm === 'number' && Number.isFinite(visKm) && visKm < CEILING_HUMID_VIS);
  if (!moist) return null;
  const lcl = 125 * Math.max(0, temp - dewp);
  return Math.round(Math.min(Math.max(CEILING_FLOOR, lcl), 5000));
}

function medianOf(values) {
  const valid = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
}

function smoothCeilings(values) {
  const mapped = values.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 5000));
  return mapped.map((v, i) => {
    const window = [mapped[i - 1], mapped[i], mapped[i + 1]].filter((x) => typeof x === 'number');
    if (window.length < 2) return v >= 4900 ? null : v;
    window.sort((a, b) => a - b);
    const med = window[Math.floor(window.length / 2)];
    return med >= 4900 ? null : med;
  });
}

function hourlyAt(hourly, key, time, index) {
  const values = hourly?.[key];
  if (!Array.isArray(values)) return null;
  if (values.length === hourly.time.length && hourly.time[index] === time) return values[index];
  const found = hourly.time.indexOf(time);
  return found >= 0 ? values[found] : null;
}

function circularMeanDeg(entries) {
  let sx = 0;
  let sy = 0;
  let total = 0;
  for (const entry of entries) {
    const weight = entry.weight > 0 ? entry.weight : 1;
    const rad = (entry.dir * Math.PI) / 180;
    sx += Math.cos(rad) * weight;
    sy += Math.sin(rad) * weight;
    total += weight;
  }
  if (!total) return null;
  return (Math.atan2(sy, sx) * 180 / Math.PI + 360) % 360;
}

function modeWeatherCode(codes) {
  if (!codes.length) return null;
  const severe = codes.filter((code) => [95, 96, 99].includes(code));
  if (severe.length >= 2) return Math.max(...severe);
  const rest = codes.filter((code) => ![95, 96, 99].includes(code));
  const pool = rest.length ? rest : severe;
  const counts = new Map();
  for (const code of pool) counts.set(code, (counts.get(code) || 0) + 1);
  let best = null;
  for (const [code, count] of counts) {
    if (!best || count > best.count || (count === best.count && code > best.code)) best = { code, count };
  }
  return best ? best.code : null;
}

function buildConsensusForecast(forecasts) {
  const sources = CONSENSUS_MODEL_KEYS
    .map((key) => forecasts?.[key]?.hourly)
    .filter((hourly) => hourly && Array.isArray(hourly.time));
  if (sources.length < CONSENSUS_MIN_MODELS) return null;

  const base = sources[0];
  const times = base.time.slice();
  const hourly = { time: times };
  const numericKeys = HOURLY.filter((key) => key !== 'wind_direction_10m' && key !== 'weather_code');

  for (const key of numericKeys) {
    hourly[key] = times.map((time, index) => {
      const values = [];
      for (const source of sources) {
        const value = hourlyAt(source, key, time, index);
        if (typeof value === 'number' && Number.isFinite(value)) values.push(value);
      }
      return medianOf(values);
    });
  }

  hourly.wind_direction_10m = times.map((time, index) => {
    const entries = [];
    for (const source of sources) {
      const dir = hourlyAt(source, 'wind_direction_10m', time, index);
      if (typeof dir !== 'number' || !Number.isFinite(dir)) continue;
      const speed = hourlyAt(source, 'wind_speed_10m', time, index);
      entries.push({ dir, weight: typeof speed === 'number' && speed > 0 ? speed : 1 });
    }
    return circularMeanDeg(entries);
  });

  hourly.weather_code = times.map((time, index) => {
    const codes = [];
    for (const source of sources) {
      const code = hourlyAt(source, 'weather_code', time, index);
      if (typeof code === 'number' && Number.isFinite(code)) codes.push(code);
    }
    return modeWeatherCode(codes);
  });

  const fallback = forecasts?.best?.hourly;
  if (fallback && Array.isArray(fallback.time)) {
    for (const key of [...numericKeys, 'wind_direction_10m', 'weather_code']) {
      hourly[key] = hourly[key].map((value, index) => (
        value == null ? hourlyAt(fallback, key, times[index], index) : value
      ));
    }
  }

  hourly.ceiling = times.map((time, index) => {
    const values = [];
    for (const source of sources) {
      const vis = hourlyAt(source, 'visibility', time, index);
      const value = estimateCeiling(
        hourlyAt(source, 'temperature_2m', time, index),
        hourlyAt(source, 'dew_point_2m', time, index),
        hourlyAt(source, 'cloud_cover_low', time, index),
        typeof vis === 'number' ? vis / 1000 : null,
      );
      if (typeof value === 'number' && Number.isFinite(value)) values.push(value);
    }
    const med = medianOf(values);
    if (med != null) return med;
    if (fallback && Array.isArray(fallback.time)) {
      const vis = hourlyAt(fallback, 'visibility', time, index);
      return estimateCeiling(
        hourlyAt(fallback, 'temperature_2m', time, index),
        hourlyAt(fallback, 'dew_point_2m', time, index),
        hourlyAt(fallback, 'cloud_cover_low', time, index),
        typeof vis === 'number' ? vis / 1000 : null,
      );
    }
    return null;
  });

  return { timezone: base.timezone, hourly };
}

function buildDigest(data) {
  const hourly = data.forecast?.consensus?.hourly || data.forecast?.best?.hourly;
  if (!hourly || !Array.isArray(hourly.time)) throw new Error('缺少逐小时预报');

  const value = (key, index) => (
    Array.isArray(hourly[key]) && typeof hourly[key][index] === 'number' ? hourly[key][index] : null
  );

  const byDate = new Map();
  for (let index = 0; index < hourly.time.length; index += 1) {
    const time = hourly.time[index];
    const date = time.slice(0, 10);
    const hour = Number(time.slice(11, 13));
    if (hour < AIRSHOW_HOUR_START || hour > AIRSHOW_HOUR_END) continue;

    const temp = value('temperature_2m', index);
    const dewp = value('dew_point_2m', index);
    const lowCloud = value('cloud_cover_low', index);
    const visibility = value('visibility', index);
    const ceiling = value('ceiling', index) ?? estimateCeiling(temp, dewp, lowCloud, visibility == null ? null : visibility / 1000);
    const wind = value('wind_speed_10m', index);
    const gust = value('wind_gusts_10m', index);
    const direction = value('wind_direction_10m', index);

    byDate.set(date, byDate.get(date) || []);
    byDate.get(date).push({
      hour,
      code: value('weather_code', index),
      ceiling: round(ceiling),
      vis: visibility == null ? null : round(visibility / 1000, 1),
      dir: round(direction),
      wind: round(wind),
      gust: round(gust),
      xw: crosswindKt(direction, wind, gust),
      precip: round(value('precipitation', index), 1),
      cloud: round(value('cloud_cover', index)),
    });
  }

  for (const rows of byDate.values()) {
    const smoothed = smoothCeilings(rows.map((row) => row.ceiling));
    rows.forEach((row, index) => { row.ceiling = smoothed[index]; });
  }

  const lines = [];
  lines.push(`站点：${data.site.name}（${data.site.icao}），跑道 ${data.site.runway}，跑道方位约 047°/227°。`);
  lines.push(`预报窗口：${data.window.start} 至 ${data.window.end}（Asia/Shanghai）；数据生成时间 ${data.generatedAt}。`);
  lines.push('单位约定：云底 m（按温度露点差估算）；能见度 km；风速/阵风 km/h；侧风 kt；降水 mm/h；云量 %。');
  lines.push('判定口径按科目分级：特技 云底<450m/能见度<5km/阵风>40km/h/侧风>18kt；通场/编队 <300m/<3km/>50km/h/>22kt；非特技 <200m/<2km/>55km/h/>25kt。雷暴均为停飞项。');
  lines.push('请分科目评估：不要用特技阈值把整日判为不宜；通场、编队和非特技展示可适当放宽。');

  const coverageNotes = [];
  for (const model of MODELS) {
    const coverage = data.models?.find((item) => item.key === model.key)?.coverage;
    if (!coverage) continue;
    if (coverage.last < data.window.end) coverageNotes.push(`${model.label} 至 ${coverage.last}`);
  }
  if (coverageNotes.length) {
    lines.push(`模式覆盖提示：${coverageNotes.join('、')}；超出日期不参与结论。`);
  }

  lines.push('');
  const tsSlots = [];
  for (const [date, rows] of byDate) {
    const slots = rows
      .filter((row) => [95, 96, 99].includes(row.code))
      .map((row) => pad2(row.hour));
    if (slots.length) tsSlots.push(`- ${date}：${slots.join('、')} 时（${slots.length}h）`);
  }
  lines.push('雷暴清单（仅以下日期时段；未列出的日期均无雷暴）：');
  lines.push(...(tsSlots.length ? tsSlots : ['- 无']));

  lines.push('');
  lines.push(`核心期 12/07—12/13 给出 ${AIRSHOW_HOUR_START}–${AIRSHOW_HOUR_END} 时（航展时段 ${AIRSHOW_TIME_LABEL}）逐小时 CSV：时间,天气,TS,云底m,能见度km,风向°,风速,阵风,侧风kt,降水mm/h,云量%；其余日期仅给日汇总。`);

  for (const [date, rows] of byDate) {
    lines.push('');
    lines.push(`[${date}]`);
    if (date >= AIRSHOW_START && date <= AIRSHOW_END) {
      for (const row of rows) {
        lines.push([
          pad2(row.hour),
          WX_TEXT[row.code] || '—',
          [95, 96, 99].includes(row.code) ? 1 : 0,
          row.ceiling ?? '—',
          row.vis ?? '—',
          row.dir ?? '—',
          row.wind ?? '—',
          row.gust ?? '—',
          row.xw ?? '—',
          row.precip ?? '—',
          row.cloud ?? '—',
        ].join(','));
      }
    }

    const summary = summarizeRows(rows);
    lines.push(`日汇总：最低云底 ${summary.baseMin ?? '—'}m；最低能见度 ${summary.visMin ?? '—'}km；最大阵风 ${summary.gustMax ?? '—'}km/h；最大侧风 ${summary.xwMax ?? '—'}kt；平均云量 ${summary.cloudMean ?? '—'}%；降水合计 ${summary.precipSum ?? '—'}mm；雷暴 ${summary.tsHours}h。`);

    const spread = [];
    for (const key of ['ecmwf', 'gfs', 'metno', 'ukmo', 'cma']) {
      const model = MODELS.find((item) => item.key === key);
      const label = model?.label || key.toUpperCase();
      const other = data.forecast?.[key]?.hourly;
      if (!other || !Array.isArray(other.time)) continue;
      const otherRows = [];
      for (let index = 0; index < other.time.length; index += 1) {
        if (other.time[index].slice(0, 10) !== date) continue;
        const hour = Number(other.time[index].slice(11, 13));
        if (hour < AIRSHOW_HOUR_START || hour > AIRSHOW_HOUR_END) continue;
        const visibility = Array.isArray(other.visibility) ? other.visibility[index] : null;
        const gust = Array.isArray(other.wind_gusts_10m) ? other.wind_gusts_10m[index] : null;
        const cloud = Array.isArray(other.cloud_cover) ? other.cloud_cover[index] : null;
        const temp = Array.isArray(other.temperature_2m) ? other.temperature_2m[index] : null;
        const dewp = Array.isArray(other.dew_point_2m) ? other.dew_point_2m[index] : null;
        const lowCloud = Array.isArray(other.cloud_cover_low) ? other.cloud_cover_low[index] : null;
        const ceiling = estimateCeiling(temp, dewp, lowCloud, typeof visibility === 'number' ? visibility / 1000 : null);
        otherRows.push({
          vis: typeof visibility === 'number' ? visibility / 1000 : null,
          gust: typeof gust === 'number' ? gust : null,
          cloud: typeof cloud === 'number' ? cloud : null,
          ceiling: round(ceiling),
        });
      }
      if (!otherRows.length) {
        spread.push(`${label} 无数据`);
        continue;
      }
      const otherSummary = summarizeRows(otherRows);
      const gustDelta = otherSummary.gustMax != null && summary.gustMax != null
        ? round(otherSummary.gustMax - summary.gustMax) : null;
      const visDelta = otherSummary.visMin != null && summary.visMin != null
        ? round(otherSummary.visMin - summary.visMin, 1) : null;
      const cloudDelta = otherSummary.cloudMean != null && summary.cloudMean != null
        ? round(otherSummary.cloudMean - summary.cloudMean) : null;
      const baseDelta = otherSummary.baseMin != null && summary.baseMin != null
        ? round(otherSummary.baseMin - summary.baseMin) : null;
      spread.push(`${label} 阵风 ${gustDelta == null ? '—' : `${gustDelta > 0 ? '+' : ''}${gustDelta}`}km/h、能见度 ${visDelta == null ? '—' : `${visDelta > 0 ? '+' : ''}${visDelta}`}km、云量 ${cloudDelta == null ? '—' : `${cloudDelta > 0 ? '+' : ''}${cloudDelta}%`}、云底 ${baseDelta == null ? '—' : `${baseDelta > 0 ? '+' : ''}${baseDelta}m`}`);
    }
    if (spread.length) lines.push(`模式分歧（相对共识）：${spread.join('；')}。`);
  }

  lines.push('');
  lines.push('周边机场实况/预报（仅作区域参考，金湾本场不公开 METAR/TAF）：');
  const metars = Array.isArray(data.aviation?.metar) ? data.aviation.metar : [];
  const tafs = Array.isArray(data.aviation?.taf) ? data.aviation.taf : [];
  for (const metar of metars) {
    lines.push(`${metar.icaoId} ${metar.name}：METAR ${String(metar.rawOb || '').slice(0, 300)}（飞行类别 ${metar.fltCat || '—'}，${metar.reportTime || '—'}）`);
  }
  for (const taf of tafs) {
    lines.push(`${taf.icaoId} TAF：${String(taf.rawTAF || '').slice(0, 500)}`);
  }
  if (!metars.length) lines.push('（METAR 暂缺）');
  if (!tafs.length) lines.push('（TAF 暂缺）');

  const sevenDays = data.sevenTimer?.days || {};
  const sevenEntries = Object.entries(sevenDays)
    .filter(([date]) => date >= data.window.start && date <= data.window.end)
    .sort(([a], [b]) => a.localeCompare(b));
  if (sevenEntries.length) {
    lines.push('');
    lines.push('7Timer 参考（3 小时分辨率；仅云量/风/降水/天气，不含能见度与云底；权重低于国家级模式）：');
    for (const [date, day] of sevenEntries) {
      lines.push(`${date}：平均云量 ${day.cloudMean ?? '—'}%；最大风 ${day.windMax ?? '—'}km/h；3h 降水合计 ${day.precipSum ?? '—'}mm；天气 ${day.weather || '—'}。`);
    }
  }

  return lines.join('\n');
}

function buildBrief(data, ai, options = {}) {
  const full = Boolean(options.full);
  const days = Array.isArray(ai?.days) ? ai.days : [];
  const risks = Array.isArray(ai?.riskWindows) ? ai.riskWindows : [];
  const advice = Array.isArray(ai?.advice) ? ai.advice : [];
  const metars = Array.isArray(data.aviation?.metar) ? data.aviation.metar : [];
  const tafs = Array.isArray(data.aviation?.taf) ? data.aviation.taf : [];
  const hasAi = days.length > 0;
  const digest = hasAi && !full ? null : buildDigest(data);

  const lines = [];
  lines.push('珠海航展航空气象研判简报');
  lines.push(`生成时间：${shanghaiTime(data.generatedAt)}（Asia/Shanghai）`);
  lines.push(`站点：${data.site.name}（${data.site.icao}）｜跑道 ${data.site.runway}`);
  lines.push(`预报窗口：${data.window.start} 至 ${data.window.end}`);
  if (hasAi) {
    lines.push(`分析来源：AI 研判（${ai.model || 'AI'}，${shanghaiTime(ai.at)}）｜置信度：${ai.confidence || '—'}`);
    if (ai.refreshing) lines.push('分析状态：AI 研判正在更新，以下为上一次结果。');
  } else if (ai?.pending) {
    lines.push('分析状态：AI 研判生成中，以下先给出可用数据摘要。');
  } else if (ai?.enabled === false) {
    lines.push('分析状态：AI 研判未启用，以下为多源数据摘要。');
  } else if (ai?.error) {
    lines.push(`分析状态：AI 研判暂不可用（${ai.error}），以下为多源数据摘要。`);
  }
  lines.push('');

  if (hasAi) {
    lines.push('【总体结论】');
    lines.push(ai.summary || '—');
    lines.push('');
    lines.push('【逐日研判】');
    for (const day of days) {
      lines.push(`${shortDate(day.date)}（${weekdayZh(day.date)}）${day.level || ''}`);
      lines.push(day.text || '—');
      lines.push('');
    }
    if (risks.length) {
      lines.push('【风险窗口】');
      for (const item of risks) {
        const span = item.end != null ? `${pad2(item.start)}–${pad2(item.end)}` : pad2(item.start);
        lines.push(`${shortDate(item.date)} ${span} 时：${item.reason || '—'}`);
      }
      lines.push('');
    }
    if (advice.length) {
      lines.push('【运行建议】');
      advice.forEach((item, index) => lines.push(`${index + 1}. ${item}`));
      lines.push('');
    }
    lines.push('【不确定性】');
    lines.push(ai.uncertainty || '—');
    lines.push('');
  }

  if (metars.length) {
    lines.push('【当前实况 METAR】');
    for (const item of metars) {
      lines.push(`${item.icaoId}｜${item.fltCat || '—'}｜${item.rawOb || '—'}`);
    }
    lines.push('');
  }
  if (tafs.length) {
    lines.push('【机场预报 TAF】');
    for (const item of tafs) {
      lines.push(`${item.icaoId}｜${item.rawTAF || '—'}`);
    }
    lines.push('');
  }
  if (digest) {
    lines.push('【逐小时数据】');
    lines.push(digest);
    lines.push('');
  }

  lines.push('【使用说明】');
  lines.push('- 以上为截至数据时间的研判，写作时请勿编造未给出的数字。');
  lines.push('- ZGSD 金湾不发布公开 METAR/TAF；周边参考 VMMC、VHHH、ZGSZ。');
  lines.push('- 本简报仅供观展/内容参考，不作为飞行放行依据；以现场实况为准。');

  const payload = {
    generatedAt: data.generatedAt,
    aiAt: ai?.at || null,
    stale: Boolean(data.stale),
    site: data.site,
    window: data.window,
    analysis: {
      available: hasAi,
      model: ai?.model || null,
      summary: ai?.summary || null,
      confidence: ai?.confidence || null,
      days: days.map((day) => ({ ...day, weekday: weekdayZh(day.date) })),
      riskWindows: risks,
      advice,
      uncertainty: ai?.uncertainty || null,
      pending: Boolean(ai?.pending),
      refreshing: Boolean(ai?.refreshing),
      error: ai?.error || null,
    },
    observations: { metar: metars, taf: tafs },
    models: data.models,
    notes: [
      'ZGSD 金湾不发布公开 METAR/TAF，周边参考 VMMC、VHHH、ZGSZ。',
      'AI 研判与气象数据仅供观展与内容参考，不作为飞行放行依据。',
      '写作时请勿编造未提供的数字或结论，以现场实况为准。',
    ],
    brief: lines.join('\n'),
  };
  if (digest) payload.digest = digest;
  return payload;
}

const AI_SYSTEM = [
  '你是资深航空气象分析员，负责为珠海航展飞行表演保障做中文研判。',
  '只能使用用户提供的数值预报与机场实况/预报，不得编造数据、机场、时刻或结论。',
  '你会收到共识（五 模式中位数）、ECMWF、GFS、MET Norway、UKMO、CMA 以及 7Timer 的多源数据；注意各源覆盖范围、分辨率不同，7Timer 仅作参考。',
  '页面顶部的最高风险日由前端多模式共识规则计算；你的 summary/days 只做解读，不要另立「最差日」或改变日期排序。若你不同意规则结论，写入 uncertainty，不要改写结论。',
  '航展含特技、通场/编队、非特技展示，敏感度不同：特技最严，通场/编队次之，非特技最宽；不要用单一特技阈值一刀切，应分科目说明限制程度。雷暴仍为停飞项。',
  '雷暴只能依据数据中的“雷暴清单”和逐时 TS=1 判断；清单外的日期禁止写雷暴、雷雨或对流停飞，也不得把某日雷暴挪到另一日。',
  '明确区分“模式预报”和“实况”；对 12 月 7—13 日航展核心期给出可执行建议。',
  '结论中说明哪些源一致、哪些分歧、哪些时段证据不足；分歧大或时效远时主动降低置信度。',
  '只输出一个 JSON 对象，不要 Markdown、代码块或额外说明。',
].join('\n');

function buildPrompt(digest) {
  return [
    digest,
    '',
    '请基于以上数据输出 JSON，字段如下：',
    '{',
    '  "summary": "3-4 句总体结论，点出最有利时段与主要风险时段及主因；不要给单一「最差日」排名",',
    '  "confidence": "高|中|低",',
    '  "days": [{"date":"YYYY-MM-DD","level":"适宜|基本适宜|受限|明显受限|不宜","text":"1-2 句，含关键数值和对飞行表演的影响"}],',
    '  "riskWindows": [{"date":"YYYY-MM-DD","start":14,"end":18,"reason":"主要风险与机理"}],',
    '  "advice": ["3-5 条按优先级排序的运行建议"],',
    '  "uncertainty": "一句话说明主要不确定性"',
    '}',
    'summary 和 days 要体现多源一致性：指出主要分歧源与覆盖不足的日期；不要把 7Timer 与国家级模式等同。日期级的最高风险日以页面规则引擎为准，不要自行改选。',
    'days 的 text 要分别说明特技、通场/编队、非特技受到的影响；只有雷暴、强对流或多项同时超限时才用“不宜”。',
    'days 的 level 按最宽松可实施科目定级（优先非特技/通场），不要用特技口径把整日定为明显受限或不宜；特技限制写在 text 中。',
    '所有字符串内不要使用英文双引号，改用中文引号「」；不要在 JSON 前后输出任何说明。',
    '写雷暴时必须与“雷暴清单”的日期和时段完全一致。',
    'days 只覆盖 2026-12-07 至 2026-12-13；riskWindows 最多 6 条；数值使用公制。',
  ].join('\n');
}

function extractJson(text) {
  const cleaned = String(text || '').replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI 返回格式无法解析');
  return JSON.parse(cleaned.slice(start, end + 1));
}

function normalizeAi(raw) {
  const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
  const days = Array.isArray(raw.days) ? raw.days : [];
  const windows = Array.isArray(raw.riskWindows) ? raw.riskWindows : [];
  const advice = Array.isArray(raw.advice) ? raw.advice : (raw.advice ? [raw.advice] : []);
  return {
    summary: String(raw.summary || '').trim(),
    confidence: String(raw.confidence || '').trim(),
    days: days
      .map((day) => ({
        date: String(day.date || ''),
        level: String(day.level || ''),
        text: String(day.text || ''),
      }))
      .filter((day) => isDate(day.date) && day.text)
      .slice(0, 14),
    riskWindows: windows
      .map((window) => ({
        date: String(window.date || ''),
        start: Number(window.start),
        end: Number(window.end),
        reason: String(window.reason || ''),
      }))
      .filter((window) => isDate(window.date) && Number.isFinite(window.start) && Number.isFinite(window.end))
      .slice(0, 8),
    advice: advice.map((item) => String(item)).filter(Boolean).slice(0, 6),
    uncertainty: String(raw.uncertainty || '').trim(),
  };
}

async function callAI(digest) {
  if (!AI_ENABLED) throw new Error('未配置 AI 凭据');
  let lastError = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const response = await fetch(`${AI_BASE}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${AI_KEY}`,
        },
        body: JSON.stringify({
          model: AI_MODEL,
          temperature: 0.1,
          max_tokens: 16000,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: AI_SYSTEM },
            { role: 'user', content: buildPrompt(digest) },
          ],
        }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`AI 接口 ${response.status}${detail ? `：${detail.slice(0, 120)}` : ''}`);
      }
      const payload = await response.json();
      const choice = payload?.choices?.[0];
      const content = choice?.message?.content;
      if (!content) throw new Error(`AI 返回为空${choice?.finish_reason ? `（${choice.finish_reason}）` : ''}`);
      const result = normalizeAi(extractJson(content));
      if (!result.summary && !result.days.length) throw new Error('AI 返回内容为空');
      return result;
    } catch (error) {
      lastError = error;
      const message = String(error?.message || error);
      const retryable = /返回为空|格式无法解析|内容为空|Unexpected|JSON/.test(message);
      if (!retryable || attempt === 1) throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

async function currentAi(force) {
  if (!AI_ENABLED) {
    return { enabled: false, reason: 'not_configured', model: AI_MODEL, at: new Date().toISOString() };
  }

  const now = Date.now();
  if (!force) {
    if (aiCache.data) {
      return {
        ...aiCache.data,
        cached: true,
        stale: Boolean(aiCache.data.stale) || now - aiCache.at > AI_STALE_MS,
        refreshing: Boolean(aiInflight),
      };
    }
    if (aiInflight) {
      return {
        enabled: true,
        pending: true,
        generating: true,
        model: AI_MODEL,
        at: null,
      };
    }
    return { enabled: true, pending: true, generating: false, model: AI_MODEL, at: null };
  }
  if (aiInflight) return aiInflight;

  aiInflight = (async () => {
    try {
      const data = await currentData(false);
      const digest = buildDigest(data);
      const result = await callAI(digest);
      const payload = {
        enabled: true,
        model: AI_MODEL,
        at: new Date().toISOString(),
        ...result,
      };
      aiCache = { at: Date.now(), data: payload };
      return { ...payload, cached: false, refreshing: false };
    } catch (error) {
      if (aiCache.data) {
        return {
          ...aiCache.data,
          cached: true,
          stale: true,
          refreshing: false,
          error: String(error.message || error),
        };
      }
      const failure = {
        enabled: true,
        model: AI_MODEL,
        at: new Date().toISOString(),
        refreshing: false,
        error: String(error.message || error),
        stale: true,
      };
      aiCache = { data: failure, at: Date.now() };
      return failure;
    } finally {
      aiInflight = null;
    }
  })();

  return aiInflight;
}

async function buildData() {
  const today = shanghaiToday();
  const start = today < HISTORY_START ? today : HISTORY_START;

  const warnings = [];
  const forecasts = {};

  await Promise.all(MODELS.map(async (model) => {
    try {
      forecasts[model.key] = await fetchForecast(model.id, start, WINDOW_END);
    } catch (error) {
      warnings.push(`${model.label} 模式获取失败：${error.message || error}`);
    }
  }));

  if (!forecasts.best) throw new Error('核心预报源不可用');

  const consensus = buildConsensusForecast(forecasts);

  const [metar, taf, sevenTimer] = await Promise.all([
    fetchMetar().catch((error) => {
      warnings.push(`METAR 获取失败：${error.message || error}`);
      return [];
    }),
    fetchTaf().catch((error) => {
      warnings.push(`TAF 获取失败：${error.message || error}`);
      return [];
    }),
    fetchSevenTimer().catch((error) => {
      warnings.push(`7Timer 获取失败：${error.message || error}`);
      return { source: '7Timer!', series: [], days: {}, error: String(error.message || error) };
    }),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    window: { start, end: WINDOW_END },
    site: SITE,
    models: MODELS.map(({ key, label }) => ({
      key,
      label,
      coverage: forecasts[key] ? modelCoverage(forecasts[key]) : null,
    })),
    forecast: { ...forecasts, consensus },
    aviation: { metar, taf },
    sevenTimer,
    warnings,
    sources: [
      { label: 'Open-Meteo 多模式数值预报（ECMWF / GFS / MET Norway / UKMO / CMA）', type: 'api', ref: 'https://api.open-meteo.com' },
      { label: 'AviationWeather.gov METAR/TAF', type: 'api', ref: 'https://aviationweather.gov' },
      { label: '7Timer! 第三方参考预报', type: 'api', ref: 'https://www.7timer.info' },
    ],
  };
}

let cache = { at: 0, data: null, stale: false };
let weatherInflight = null;
let refreshTimer = null;

async function currentData(force) {
  const now = Date.now();
  if (!force && cache.data) {
    return {
      ...cache.data,
      cached: true,
      stale: cache.stale || now - cache.at > WEATHER_STALE_MS,
    };
  }
  if (weatherInflight) return weatherInflight;

  weatherInflight = (async () => {
    try {
      const data = await buildData();
      cache = { at: Date.now(), data, stale: false };
      return { ...data, cached: false, stale: false };
    } catch (error) {
      if (cache.data) {
        return {
          ...cache.data,
          cached: true,
          stale: true,
          warning: String(error.message || error),
        };
      }
      throw error;
    } finally {
      weatherInflight = null;
    }
  })();

  return weatherInflight;
}

function msUntilNextSlot(now = Date.now()) {
  return REFRESH_MS - (now % REFRESH_MS) + 2000;
}

async function scheduledRefresh() {
  try {
    const data = await currentData(true);
    if (!data?.stale) await currentAi(true);
  } catch (error) {
    console.error('定时更新失败：', error);
  } finally {
    scheduleRefresh();
  }
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(scheduledRefresh, msUntilNextSlot());
}

async function bootstrap() {
  try {
    await currentData(true);
  } catch (error) {
    console.error('启动天气更新失败：', error);
  }
  scheduleRefresh();
  currentAi(true).catch((error) => console.error('启动 AI 更新失败：', error));
}

function sendJson(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendText(res, code, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(code, {
    'content-type': contentType,
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(body);
}

/* ---------- visits & guestbook ---------- */

function shanghaiDate(ts = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts));
}

async function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function ensureStore() {
  if (!storeReady) {
    storeReady = (async () => {
      await mkdir(DATA_DIR, { recursive: true });
      const loadedStats = await readJsonSafe(STATS_FILE, null);
      if (loadedStats && typeof loadedStats === 'object') {
        stats = {
          total: Number(loadedStats.total) || 0,
          days: loadedStats.days && typeof loadedStats.days === 'object' ? loadedStats.days : {},
        };
      }
      const loadedMessages = await readJsonSafe(MESSAGES_FILE, []);
      messages = Array.isArray(loadedMessages) ? loadedMessages.slice(0, MESSAGE_LIMIT) : [];
    })();
  }
  return storeReady;
}

function queueWrite(file, getValue) {
  const task = writeChain.then(async () => {
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(getValue(), null, 2));
    await rename(tmp, file);
  });
  writeChain = task.catch((error) => {
    console.error(`写入失败：${file}`, error);
  });
  return task;
}

async function recordVisit() {
  await ensureStore();
  const day = shanghaiDate();
  stats.total = (Number(stats.total) || 0) + 1;
  stats.days[day] = (Number(stats.days[day]) || 0) + 1;
  const keys = Object.keys(stats.days).sort();
  if (keys.length > 90) {
    for (const key of keys.slice(0, keys.length - 90)) delete stats.days[key];
  }
  await queueWrite(STATS_FILE, () => stats);
  return { total: stats.total, today: stats.days[day] };
}

async function currentStats() {
  await ensureStore();
  return { total: Number(stats.total) || 0, today: Number(stats.days[shanghaiDate()]) || 0 };
}

function cleanText(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, max);
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        reject(Object.assign(new Error('内容过长'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

async function currentMessages(page = 1) {
  await ensureStore();
  const total = messages.length;
  const pages = Math.max(1, Math.ceil(total / MESSAGE_PAGE_SIZE));
  const requested = Math.floor(Number(page) || 1);
  const current = Math.min(Math.max(1, requested), pages);
  const start = (current - 1) * MESSAGE_PAGE_SIZE;
  return {
    messages: messages.slice(start, start + MESSAGE_PAGE_SIZE),
    page: current,
    pageSize: MESSAGE_PAGE_SIZE,
    total,
    pages,
  };
}

function isPrivateIp(ip) {
  const value = String(ip || '').replace(/^::ffff:/, '');
  if (!value || value === '::1' || value === '127.0.0.1' || value === 'localhost') return true;
  if (value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe80')) return true;
  const parts = value.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  if (parts[0] === 10 || parts[0] === 127) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  return false;
}

async function lookupRegion(ip) {
  const value = String(ip || '').replace(/^::ffff:/, '');
  if (isPrivateIp(value)) return '本机/内网';
  if (regionCache.has(value)) return regionCache.get(value);
  try {
    const response = await fetch(`https://ipwho.is/${encodeURIComponent(value)}?lang=zh-CN`, {
      signal: AbortSignal.timeout(2500),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return '未知地区';
    const data = await response.json();
    if (!data || data.success === false) return '未知地区';
    const parts = [data.country, data.region, data.city]
      .filter((part) => typeof part === 'string' && part.trim())
      .map((part) => part.trim());
    const label = [...new Set(parts)].join('·') || '未知地区';
    if (regionCache.size > 2000) regionCache.clear();
    regionCache.set(value, label);
    return label;
  } catch {
    return '未知地区';
  }
}

async function addMessage({ name, text, ip }) {
  await ensureStore();
  const now = Date.now();
  const last = postLog.get(ip) || 0;
  if (now - last < POST_INTERVAL_MS) {
    const wait = Math.ceil((POST_INTERVAL_MS - (now - last)) / 1000);
    throw Object.assign(new Error(`留言太快了，请 ${wait} 秒后再试。`), { status: 429 });
  }
  const cleanName = cleanText(name, NAME_MAX) || '匿名';
  const cleanBody = cleanText(text, MESSAGE_MAX);
  if (!cleanBody) {
    throw Object.assign(new Error('留言内容不能为空。'), { status: 400 });
  }
  if (postLog.size > 5000) {
    for (const [key, ts] of postLog) {
      if (now - ts > 60 * 60 * 1000) postLog.delete(key);
    }
  }
  postLog.set(ip, now);
  const region = await lookupRegion(ip);
  const item = {
    id: randomUUID(),
    name: cleanName,
    text: cleanBody,
    region,
    at: new Date().toISOString(),
  };
  messages.unshift(item);
  if (messages.length > MESSAGE_LIMIT) messages.length = MESSAGE_LIMIT;
  await queueWrite(MESSAGES_FILE, () => messages);
  return item;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }

  if (url.pathname === '/api/brief') {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '86400',
      });
      res.end();
      return;
    }
    if (req.method !== 'GET') {
      res.setHeader('access-control-allow-origin', '*');
      sendJson(res, 405, { error: 'method_not_allowed', message: '仅支持 GET。' });
      return;
    }
    try {
      const data = await currentData(false);
      const ai = await currentAi(false);
      const brief = buildBrief(data, ai, { full: url.searchParams.get('full') === '1' });
      if ((url.searchParams.get('format') || '').toLowerCase() === 'text') {
        sendText(res, 200, brief.brief);
      } else {
        res.setHeader('access-control-allow-origin', '*');
        sendJson(res, 200, brief);
      }
    } catch (error) {
      res.setHeader('access-control-allow-origin', '*');
      sendJson(res, 502, { error: 'brief_unavailable', message: String(error.message || error) });
    }
    return;
  }

  if (url.pathname === '/api/weather') {
    try {
      const data = await currentData(url.searchParams.get('force') === '1');
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 502, { error: 'weather_unavailable', message: String(error.message || error) });
    }
    return;
  }

  if (url.pathname === '/api/ai') {
    try {
      const data = await currentAi(url.searchParams.get('force') === '1');
      sendJson(res, 200, data);
    } catch (error) {
      sendJson(res, 200, {
        enabled: true,
        model: AI_MODEL,
        at: new Date().toISOString(),
        error: String(error.message || error),
      });
    }
    return;
  }

  if (url.pathname === '/api/health') {
    sendJson(res, 200, { ok: true, at: new Date().toISOString(), ai: AI_ENABLED ? AI_MODEL : false });
    return;
  }

  if (url.pathname === '/api/stats' && req.method === 'GET') {
    try {
      sendJson(res, 200, await currentStats());
    } catch (error) {
      sendJson(res, 500, { error: 'stats_unavailable', message: String(error.message || error) });
    }
    return;
  }

  if (url.pathname === '/api/visit' && req.method === 'POST') {
    try {
      sendJson(res, 200, await recordVisit());
    } catch (error) {
      sendJson(res, 500, { error: 'visit_failed', message: String(error.message || error) });
    }
    return;
  }

  if (url.pathname === '/api/messages') {
    if (req.method === 'GET') {
      try {
        sendJson(res, 200, await currentMessages(url.searchParams.get('page') || 1));
      } catch (error) {
        sendJson(res, 500, { error: 'messages_unavailable', message: String(error.message || error) });
      }
      return;
    }
    if (req.method === 'POST') {
      try {
        const raw = await readBody(req);
        let payload;
        try {
          payload = JSON.parse(raw || '{}');
        } catch {
          sendJson(res, 400, { error: 'bad_json', message: '留言格式不正确。' });
          return;
        }
        const item = await addMessage({
          name: payload?.name,
          text: payload?.text,
          ip: clientIp(req),
        });
        sendJson(res, 201, { ok: true, message: item, ...(await currentMessages(1)) });
      } catch (error) {
        sendJson(res, error.status || 500, { error: 'message_failed', message: String(error.message || error) });
      }
      return;
    }
    sendJson(res, 405, { error: 'method_not_allowed', message: '不支持的请求方法。' });
    return;
  }

  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';

  const hiddenPath = rel.split('/').some((part) => part.startsWith('.') && part !== '');
  const privatePath =
    rel === '/data' ||
    rel.startsWith('/data/') ||
    rel === '/server.mjs' ||
    rel === '/package.json' ||
    rel === '/package-lock.json';
  if (hiddenPath || privatePath) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const abs = path.resolve(ROOT, '.' + rel);
  if (!(abs === ROOT || abs.startsWith(ROOT + path.sep))) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    const buf = await readFile(abs);
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(buf);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

server.listen(PORT, () => {
  console.log(`珠海航展航空气象研判台已启动：http://localhost:${PORT}`);
  bootstrap();
});
