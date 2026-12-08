'use strict';

const REFRESH_MS = 30 * 60 * 1000;
const AIRSHOW_START = '2026-12-07';
const AIRSHOW_END = '2026-12-13';
const AIRSHOW_HOUR_START = 10;
const AIRSHOW_HOUR_END = 15;
const AIRSHOW_TIME_LABEL = '10:30–15:30';
const DETAIL_HOUR_START = 6;
const DETAIL_HOUR_END = 18;

const MODELS = [
  { key: 'consensus', label: '共识' },
  { key: 'best', label: 'Best-match' },
  { key: 'ecmwf', label: 'ECMWF' },
  { key: 'gfs', label: 'GFS' },
  { key: 'metno', label: 'MET Norway' },
  { key: 'ukmo', label: 'UKMO' },
  { key: 'cma', label: 'CMA' },
];
const CONSENSUS_MODELS = ['ecmwf', 'gfs', 'metno', 'ukmo', 'cma'];
const CONSENSUS_MIN_MODELS = 3;
const WORST_MARGIN = 5;

const RISK_LOW = { key: 'low', label: '低', suit: '适宜' };
const RISK_FAIR = { key: 'fair', label: '较低', suit: '基本适宜' };
const RISK_MID = { key: 'mid', label: '中', suit: '部分受限' };
const RISK_HIGH = { key: 'high', label: '较高', suit: '明显受限' };
const RISK_SEVERE = { key: 'severe', label: '高', suit: '不宜' };

const PROFILES = {
  mixed: {
    key: 'mixed',
    label: '综合',
    short: '综',
    note: '综合取最宽松可实施科目，特技限制另列',
    thresholds: { ceiling: 200, vis: 2, gust: 55, xw: 25 },
  },
  aerobatic: {
    key: 'aerobatic',
    label: '特技',
    short: '特',
    note: '特技机动、单机或小编队',
    thresholds: { ceiling: 450, vis: 5, gust: 40, xw: 18 },
    scoring: {
      ceiling: [[150, 50], [300, 35], [450, 20], [600, 8]],
      vis: [[1.5, 45], [3, 35], [5, 25], [8, 12]],
      gust: [[55, 28], [45, 18], [35, 9]],
      xw: [[25, 25], [18, 12], [12, 4]],
      precip: [[4, 18], [1, 10], [0.1, 4]],
      cape: [[1200, 12], [600, 5]],
    },
  },
  flyby: {
    key: 'flyby',
    label: '通场/编队',
    short: '通',
    note: '通场、编队与低空展示',
    thresholds: { ceiling: 300, vis: 3, gust: 50, xw: 22 },
    scoring: {
      ceiling: [[100, 45], [200, 30], [300, 15], [450, 6]],
      vis: [[1, 40], [2, 30], [3.5, 18], [6, 8]],
      gust: [[65, 25], [50, 15], [40, 7]],
      xw: [[30, 22], [22, 10], [15, 3]],
      precip: [[6, 16], [2, 8], [0.2, 3]],
      cape: [[1500, 10], [800, 4]],
    },
  },
  nonAero: {
    key: 'nonAero',
    label: '非特技',
    short: '非',
    note: '运输机、直升机与非机动展示',
    thresholds: { ceiling: 200, vis: 2, gust: 55, xw: 25 },
    scoring: {
      ceiling: [[80, 45], [150, 30], [250, 15], [400, 6]],
      vis: [[0.8, 40], [1.5, 30], [3, 18], [5, 8]],
      gust: [[70, 22], [55, 14], [45, 6]],
      xw: [[35, 20], [25, 9], [18, 3]],
      precip: [[8, 14], [3, 7], [0.3, 3]],
      cape: [[1800, 8], [1000, 4]],
    },
  },
};

const PROFILE_LIST = [PROFILES.mixed, PROFILES.aerobatic, PROFILES.flyby, PROFILES.nonAero];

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

const FACTOR_TEXT = {
  ceiling: '低云',
  vis: '低能见度',
  gust: '强阵风',
  crosswind: '侧风',
  precip: '降水',
  ts: '雷暴',
};

const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/* ---------- show schedule (第十六届中国航展飞行表演时刻表) ---------- */
/* item: [开始, 结束, 表演单位/项目, 规模, 科目类型] */

const SCHEDULE = {
  '2026-12-07': {
    label: '开幕日',
    items: [
      ['10:20', '10:50', '中国空军“八一”飞行表演队', '7架', 'aerobatic'],
      ['10:50', '10:58', '中国空军军机表演', '', 'aerobatic'],
      ['10:58', '11:08', '中国空军军机表演', '', 'aerobatic'],
      ['11:08', '11:20', '中国空军军机表演', '', 'aerobatic'],
      ['11:20', '11:28', '中国空军军机表演', '', 'aerobatic'],
      ['11:28', '11:40', '中国空军军机表演', '', 'aerobatic'],
      ['11:40', '11:50', '中国空军军机表演', '', 'aerobatic'],
      ['11:50', '12:20', '俄罗斯空军“勇士”表演队', '6架', 'aerobatic'],
      ['12:20', '12:35', '海军直升机编队表演', '4架', 'nonAero'],
      ['12:35', '12:45', '海军军机表演', '', 'aerobatic'],
      ['12:45', '12:55', '海军混合编队飞行表演', '5架', 'flyby'],
      ['12:55', '13:10', '陆军直升机编队表演', '5架', 'nonAero'],
      ['13:10', '13:23', '商飞C909', '', 'nonAero'],
      ['13:23', '13:38', '航空工业AG600', '', 'flyby'],
      ['13:38', '13:50', '航空工业新舟60搜救机', '', 'nonAero'],
      ['13:50', '14:20', '阿联酋空军“骑士”表演队', '7架', 'aerobatic'],
    ],
  },
  '2026-12-08': {
    label: '专业日',
    items: [
      ['11:00', '11:30', '中国空军“八一”飞行表演队', '7架', 'aerobatic'],
      ['11:30', '11:38', '中国空军军机表演', '', 'aerobatic'],
      ['11:38', '11:48', '中国空军军机表演', '', 'aerobatic'],
      ['11:48', '12:00', '中国空军军机表演', '', 'aerobatic'],
      ['12:00', '12:08', '中国空军军机表演', '', 'aerobatic'],
      ['12:08', '12:20', '中国空军军机表演', '', 'aerobatic'],
      ['12:20', '12:30', '中国空军军机表演', '', 'aerobatic'],
      ['12:30', '12:45', '海军直升机编队表演', '4架', 'nonAero'],
      ['12:45', '13:15', '俄罗斯空军“勇士”表演队', '6架', 'aerobatic'],
      ['13:15', '13:45', '阿联酋空军“骑士”表演队', '7架', 'aerobatic'],
      ['13:45', '13:55', '海军军机表演', '', 'aerobatic'],
      ['13:55', '14:05', '海军混合编队飞行表演', '5架', 'flyby'],
      ['14:05', '14:20', '陆军直升机编队表演', '5架', 'nonAero'],
      ['14:20', '14:33', '商飞C909', '', 'nonAero'],
      ['14:33', '14:48', '航空工业AG600', '', 'flyby'],
      ['14:48', '15:00', '航空工业新舟60搜救机', '', 'nonAero'],
    ],
  },
  '2026-12-09': {
    label: '专业日',
    items: [
      ['11:00', '11:30', '中国空军“八一”飞行表演队', '7架', 'aerobatic'],
      ['11:30', '11:38', '中国空军军机表演', '', 'aerobatic'],
      ['11:38', '11:48', '中国空军军机表演', '', 'aerobatic'],
      ['11:48', '12:00', '中国空军军机表演', '', 'aerobatic'],
      ['12:00', '12:08', '中国空军军机表演', '', 'aerobatic'],
      ['12:08', '12:20', '中国空军军机表演', '', 'aerobatic'],
      ['12:20', '12:30', '中国空军军机表演', '', 'aerobatic'],
      ['12:30', '12:45', '海军直升机编队表演', '4架', 'nonAero'],
      ['12:45', '13:15', '俄罗斯空军“勇士”表演队', '6架', 'aerobatic'],
      ['13:15', '13:25', '海军军机表演', '', 'aerobatic'],
      ['13:25', '13:35', '海军混合编队飞行表演', '5架', 'flyby'],
      ['13:35', '13:50', '陆军直升机编队表演', '5架', 'nonAero'],
      ['13:50', '14:05', '商飞C909', '', 'nonAero'],
      ['14:05', '14:20', '航空工业AG600', '', 'flyby'],
    ],
  },
  '2026-12-10': {
    label: '专业日',
    items: [
      ['11:00', '11:30', '中国空军“八一”飞行表演队', '7架', 'aerobatic'],
      ['11:30', '11:38', '中国空军军机表演', '', 'aerobatic'],
      ['11:38', '11:48', '中国空军军机表演', '', 'aerobatic'],
      ['11:48', '12:00', '中国空军军机表演', '', 'aerobatic'],
      ['12:00', '12:08', '中国空军军机表演', '', 'aerobatic'],
      ['12:08', '12:20', '中国空军军机表演', '', 'aerobatic'],
      ['12:20', '12:30', '中国空军军机表演', '', 'aerobatic'],
      ['12:30', '12:45', '海军直升机编队表演', '4架', 'nonAero'],
      ['12:45', '13:15', '俄罗斯空军“勇士”表演队', '6架', 'aerobatic'],
      ['13:15', '13:45', '阿联酋空军“骑士”表演队', '7架', 'aerobatic'],
      ['13:45', '13:55', '海军军机表演', '', 'aerobatic'],
      ['13:55', '14:05', '海军混合编队飞行表演', '5架', 'flyby'],
      ['14:05', '14:20', '陆军直升机编队表演', '5架', 'nonAero'],
      ['14:20', '14:35', '航空工业AG600', '', 'flyby'],
      ['14:35', '14:47', '航空工业新舟60搜救机', '', 'nonAero'],
    ],
  },
  '2026-12-11': {
    label: '公众日',
    items: [
      ['11:00', '11:30', '中国空军“八一”飞行表演队', '7架', 'aerobatic'],
      ['11:30', '11:38', '中国空军军机表演', '', 'aerobatic'],
      ['11:38', '11:48', '中国空军军机表演', '', 'aerobatic'],
      ['11:48', '12:00', '中国空军军机表演', '', 'aerobatic'],
      ['12:00', '12:08', '中国空军军机表演', '', 'aerobatic'],
      ['12:08', '12:20', '中国空军军机表演', '', 'aerobatic'],
      ['12:20', '12:30', '中国空军军机表演', '', 'aerobatic'],
      ['12:30', '12:45', '海军直升机编队表演', '4架', 'nonAero'],
      ['12:45', '13:15', '俄罗斯空军“勇士”表演队', '6架', 'aerobatic'],
      ['13:15', '13:45', '阿联酋空军“骑士”表演队', '7架', 'aerobatic'],
      ['13:45', '13:55', '海军军机表演', '', 'aerobatic'],
      ['13:55', '14:05', '海军混合编队飞行表演', '5架', 'flyby'],
      ['14:05', '14:20', '陆军直升机编队表演', '5架', 'nonAero'],
      ['14:20', '14:32', '航空工业新舟60搜救机', '', 'nonAero'],
    ],
  },
  '2026-12-12': {
    label: '公众日',
    items: [
      ['11:00', '11:30', '中国空军“八一”飞行表演队', '7架', 'aerobatic'],
      ['11:30', '11:38', '中国空军军机表演', '', 'aerobatic'],
      ['11:38', '11:48', '中国空军军机表演', '', 'aerobatic'],
      ['11:48', '12:00', '中国空军军机表演', '', 'aerobatic'],
      ['12:00', '12:08', '中国空军军机表演', '', 'aerobatic'],
      ['12:08', '12:20', '中国空军军机表演', '', 'aerobatic'],
      ['12:20', '12:30', '中国空军军机表演', '', 'aerobatic'],
      ['12:30', '12:45', '海军直升机编队表演', '4架', 'nonAero'],
      ['12:45', '13:15', '俄罗斯空军“勇士”表演队', '6架', 'aerobatic'],
      ['13:15', '13:45', '阿联酋空军“骑士”表演队', '7架', 'aerobatic'],
      ['13:45', '13:55', '海军军机表演', '', 'aerobatic'],
      ['13:55', '14:05', '海军混合编队飞行表演', '5架', 'flyby'],
      ['14:05', '14:20', '陆军直升机编队表演', '5架', 'nonAero'],
      ['14:20', '14:35', '航空工业AG600', '', 'flyby'],
    ],
  },
  '2026-12-13': {
    label: '公众日',
    items: [
      ['11:00', '11:30', '中国空军“八一”飞行表演队', '7架', 'aerobatic'],
      ['11:30', '11:38', '中国空军军机表演', '', 'aerobatic'],
      ['11:38', '11:48', '中国空军军机表演', '', 'aerobatic'],
      ['11:48', '12:00', '中国空军军机表演', '', 'aerobatic'],
      ['12:00', '12:08', '中国空军军机表演', '', 'aerobatic'],
      ['12:08', '12:20', '中国空军军机表演', '', 'aerobatic'],
      ['12:20', '12:30', '中国空军军机表演', '', 'aerobatic'],
      ['12:30', '12:45', '海军直升机编队表演', '4架', 'nonAero'],
      ['12:45', '13:15', '俄罗斯空军“勇士”表演队', '6架', 'aerobatic'],
      ['13:15', '13:45', '阿联酋空军“骑士”表演队', '7架', 'aerobatic'],
      ['13:45', '13:55', '海军军机表演', '', 'aerobatic'],
      ['13:55', '14:05', '海军混合编队飞行表演', '5架', 'flyby'],
      ['14:05', '14:20', '陆军直升机编队表演', '5架', 'nonAero'],
    ],
  },
};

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
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

/* ---------- small helpers ---------- */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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

function mean(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function median(values) {
  const sorted = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(values, fraction) {
  const sorted = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function wxText(code) {
  return WX_TEXT[code] ?? '—';
}

/* ---------- aviation math ---------- */

function angleDiff(a, b) {
  let diff = Math.abs(a - b) % 360;
  if (diff > 180) diff = 360 - diff;
  return diff;
}

function crosswind(windDir, speed, gust) {
  if (windDir == null) return { runway: '—', xw: null, xwGust: null };
  const d1 = angleDiff(windDir, 47);
  const d2 = angleDiff(windDir, 227);
  const runway = d1 <= d2 ? '05' : '23';
  const heading = runway === '05' ? 47 : 227;
  const factor = Math.abs(Math.sin((angleDiff(windDir, heading) * Math.PI) / 180));
  const speedValue = speed != null ? (speed * factor) / 1.852 : null;
  const gustValue = (gust ?? speed) != null ? ((gust ?? speed) * factor) / 1.852 : null;
  return { runway, xw: speedValue, xwGust: gustValue };
}

function flightCategory(visKm, ceilingM) {
  const visSm = visKm == null ? null : visKm / 1.609;
  const ceilFt = ceilingM == null ? null : ceilingM / 0.3048;
  if ((ceilFt != null && ceilFt < 500) || (visSm != null && visSm < 1)) return 'LIFR';
  if ((ceilFt != null && ceilFt < 1000) || (visSm != null && visSm < 3)) return 'IFR';
  if ((ceilFt != null && ceilFt <= 3000) || (visSm != null && visSm <= 5)) return 'MVFR';
  return 'VFR';
}

function scoreHour(metrics, profileKey = 'mixed') {
  if (profileKey === 'mixed') {
    return Math.max(
      scoreHour(metrics, 'aerobatic'),
      scoreHour(metrics, 'flyby'),
      scoreHour(metrics, 'nonAero'),
    );
  }

  const profile = PROFILES[profileKey] || PROFILES.flyby;
  const { ceiling, visKm, gust, wind, xwGust, precip, code, cape } = metrics;
  const tiers = profile.scoring;
  let score = 100;

  if (ceiling != null) {
    for (const [limit, penalty] of tiers.ceiling) {
      if (ceiling < limit) {
        score -= penalty;
        break;
      }
    }
  }

  if (visKm != null) {
    for (const [limit, penalty] of tiers.vis) {
      if (visKm < limit) {
        score -= penalty;
        break;
      }
    }
  }

  const g = gust ?? wind;
  if (g != null) {
    for (const [limit, penalty] of tiers.gust) {
      if (g > limit) {
        score -= penalty;
        break;
      }
    }
  }

  if (xwGust != null) {
    for (const [limit, penalty] of tiers.xw) {
      if (xwGust > limit) {
        score -= penalty;
        break;
      }
    }
  }

  if (precip != null) {
    for (const [limit, penalty] of tiers.precip) {
      if (precip >= limit) {
        score -= penalty;
        break;
      }
    }
  }

  if ([95, 96, 99].includes(code)) score -= 45;
  else if ([80, 81, 82].includes(code)) score -= 8;

  if (cape != null) {
    for (const [limit, penalty] of tiers.cape) {
      if (cape > limit) {
        score -= penalty;
        break;
      }
    }
  }

  if ([95, 96, 99].includes(code)) score = Math.min(score, 20);

  return Math.max(0, Math.min(100, Math.round(score)));
}

function profileScores(metrics) {
  const scores = {};
  for (const profile of PROFILE_LIST) scores[profile.key] = scoreHour(metrics, profile.key);
  return scores;
}

function riskOf(score) {
  if (score >= 85) return RISK_LOW;
  if (score >= 70) return RISK_FAIR;
  if (score >= 55) return RISK_MID;
  if (score >= 40) return RISK_HIGH;
  return RISK_SEVERE;
}

function cellClass(kind, value, profileKey = STATE.profile) {
  if (value == null) return '';
  const profile = PROFILES[profileKey] || PROFILES.flyby;
  const tiers = profile.scoring || PROFILES.nonAero.scoring;

  if (kind === 'ceiling') {
    const [severe, high, mid, fair] = tiers.ceiling.map(([limit]) => limit);
    if (value < severe) return 'rv-severe';
    if (value < high) return 'rv-high';
    if (value < mid) return 'rv-mid';
    if (value < fair) return 'rv-fair';
    return 'rv-low';
  }
  if (kind === 'vis') {
    const [severe, high, mid, fair] = tiers.vis.map(([limit]) => limit);
    if (value < severe) return 'rv-severe';
    if (value < high) return 'rv-high';
    if (value < mid) return 'rv-mid';
    if (value < fair) return 'rv-fair';
    return 'rv-low';
  }
  if (kind === 'gust') {
    const [severe, high, mid] = tiers.gust.map(([limit]) => limit);
    if (value > severe) return 'rv-severe';
    if (value > high) return 'rv-high';
    if (value > mid) return 'rv-mid';
    return 'rv-low';
  }
  if (kind === 'xw') {
    const [severe, high, mid] = tiers.xw.map(([limit]) => limit);
    if (value > severe) return 'rv-severe';
    if (value > high) return 'rv-high';
    if (value > mid) return 'rv-mid';
    return 'rv-low';
  }
  if (kind === 'precip') {
    const [severe, high, mid] = tiers.precip.map(([limit]) => limit);
    if (value >= severe) return 'rv-severe';
    if (value >= high) return 'rv-high';
    if (value >= mid) return 'rv-mid';
    return 'rv-low';
  }
  if (kind === 'ts') {
    return value > 0 ? 'rv-high' : 'rv-low';
  }
  return '';
}

/* ---------- analysis ---------- */

const CONSENSUS_VARIABLES = [
  'temperature_2m', 'dew_point_2m', 'relative_humidity_2m', 'precipitation',
  'cloud_cover', 'cloud_cover_low', 'visibility', 'wind_speed_10m',
  'wind_gusts_10m', 'cape',
];

function hourlyValueAt(hourly, key, time, index) {
  const values = hourly?.[key];
  if (!Array.isArray(values)) return null;
  if (values.length === hourly.time.length && hourly.time[index] === time) return values[index];
  const found = hourly.time.indexOf(time);
  return found >= 0 ? values[found] : null;
}

function circularMean(entries) {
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

function weatherSeverity(code) {
  if ([95, 96, 99].includes(code)) return 4;
  if ([80, 81, 82].includes(code)) return 3;
  if ([45, 48].includes(code)) return 2;
  if ([65, 67, 75, 86].includes(code)) return 1.5;
  if (code >= 51) return 1;
  return 0;
}

function modeWeatherCode(codes) {
  if (!codes.length) return null;
  const severe = codes.filter((code) => [95, 96, 99].includes(code));
  if (severe.length >= 2) {
    return severe.sort((a, b) => weatherSeverity(b) - weatherSeverity(a))[0];
  }
  const rest = codes.filter((code) => ![95, 96, 99].includes(code));
  if (!rest.length) return severe[0] ?? null;
  const counts = new Map();
  for (const code of rest) counts.set(code, (counts.get(code) || 0) + 1);
  let best = null;
  for (const [code, count] of counts) {
    if (!best || count > best.count || (count === best.count && weatherSeverity(code) > weatherSeverity(best.code))) {
      best = { code, count };
    }
  }
  return best.code;
}

function buildConsensusForecast(forecasts) {
  const sources = CONSENSUS_MODELS
    .map((key) => forecasts?.[key]?.hourly)
    .filter((hourly) => hourly && Array.isArray(hourly.time));
  if (sources.length < CONSENSUS_MIN_MODELS) return null;

  const base = sources[0];
  const times = base.time.slice();
  const hourly = { time: times };

  for (const key of CONSENSUS_VARIABLES) {
    hourly[key] = times.map((time, index) => {
      const values = [];
      for (const source of sources) {
        const value = hourlyValueAt(source, key, time, index);
        if (typeof value === 'number' && Number.isFinite(value)) values.push(value);
      }
      if (!values.length) return null;
      return median(values);
    });
  }

  hourly.wind_direction_10m = times.map((time, index) => {
    const entries = [];
    for (const source of sources) {
      const dir = hourlyValueAt(source, 'wind_direction_10m', time, index);
      if (typeof dir !== 'number' || !Number.isFinite(dir)) continue;
      const speed = hourlyValueAt(source, 'wind_speed_10m', time, index);
      entries.push({ dir, weight: typeof speed === 'number' && speed > 0 ? speed : 1 });
    }
    return circularMean(entries);
  });

  hourly.weather_code = times.map((time, index) => {
    const codes = [];
    for (const source of sources) {
      const code = hourlyValueAt(source, 'weather_code', time, index);
      if (typeof code === 'number' && Number.isFinite(code)) codes.push(code);
    }
    return modeWeatherCode(codes);
  });

  const fallback = forecasts?.best?.hourly;
  if (fallback && Array.isArray(fallback.time)) {
    for (const key of [...CONSENSUS_VARIABLES, 'wind_direction_10m', 'weather_code']) {
      hourly[key] = hourly[key].map((value, index) => (
        value == null ? hourlyValueAt(fallback, key, times[index], index) : value
      ));
    }
  }

  hourly.ceiling = times.map((time, index) => {
    const values = [];
    for (const source of sources) {
      const vis = hourlyValueAt(source, 'visibility', time, index);
      const value = estimateCeiling(
        hourlyValueAt(source, 'temperature_2m', time, index),
        hourlyValueAt(source, 'dew_point_2m', time, index),
        hourlyValueAt(source, 'cloud_cover_low', time, index),
        typeof vis === 'number' ? vis / 1000 : null,
      );
      if (typeof value === 'number' && Number.isFinite(value)) values.push(value);
    }
    const med = median(values);
    if (med != null) return med;
    if (fallback && Array.isArray(fallback.time)) {
      const vis = hourlyValueAt(fallback, 'visibility', time, index);
      return estimateCeiling(
        hourlyValueAt(fallback, 'temperature_2m', time, index),
        hourlyValueAt(fallback, 'dew_point_2m', time, index),
        hourlyValueAt(fallback, 'cloud_cover_low', time, index),
        typeof vis === 'number' ? vis / 1000 : null,
      );
    }
    return null;
  });

  return { timezone: base.timezone, hourly };
}

const CEILING_FLOOR = 60;
const CEILING_MIN_COVER = 15;
const CEILING_HUMID_VIS = 8;

function estimateCeiling(temp, dewp, lowCloud, visKm) {
  if (typeof temp !== 'number' || typeof dewp !== 'number') return null;
  if (typeof lowCloud !== 'number' || !Number.isFinite(lowCloud)) return null;
  const moist = lowCloud >= CEILING_MIN_COVER
    || (typeof visKm === 'number' && Number.isFinite(visKm) && visKm < CEILING_HUMID_VIS);
  if (!moist) return null;
  const lcl = 125 * Math.max(0, temp - dewp);
  return Math.round(Math.min(Math.max(CEILING_FLOOR, lcl), 5000));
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

function analyzeModel(forecast, profileKey = STATE.profile) {
  const hourly = forecast?.hourly;
  if (!hourly || !Array.isArray(hourly.time)) return { hours: [], days: new Map() };

  const pick = (key, index) => (Array.isArray(hourly[key]) ? num(hourly[key][index]) : null);
  const hours = [];

  for (let i = 0; i < hourly.time.length; i += 1) {
    const time = hourly.time[i];
    const date = time.slice(0, 10);
    const hour = Number(time.slice(11, 13));

    const temp = pick('temperature_2m', i);
    const dewp = pick('dew_point_2m', i);
    const lcl = temp != null && dewp != null ? 125 * Math.max(0, temp - dewp) : null;
    const lowCloud = pick('cloud_cover_low', i);
    const visRaw = pick('visibility', i);
    const visKm = visRaw != null ? visRaw / 1000 : null;
    const ceiling = Array.isArray(hourly.ceiling) && typeof hourly.ceiling[i] === 'number'
      ? hourly.ceiling[i]
      : estimateCeiling(temp, dewp, lowCloud, visKm);

    hours.push({
      time, date, hour, temp, dewp, lcl, lowCloud, ceiling,
      visKm,
      wind: pick('wind_speed_10m', i),
      gust: pick('wind_gusts_10m', i),
      windDir: pick('wind_direction_10m', i),
      precip: pick('precipitation', i) ?? 0,
      code: pick('weather_code', i) ?? 0,
      cape: pick('cape', i),
      humidity: pick('relative_humidity_2m', i),
      cloud: pick('cloud_cover', i),
    });
  }

  const byDate = new Map();
  for (const hour of hours) {
    if (!byDate.has(hour.date)) byDate.set(hour.date, []);
    byDate.get(hour.date).push(hour);
  }

  for (const dayHours of byDate.values()) {
    const smoothed = smoothCeilings(dayHours.map((hour) => hour.ceiling));
    dayHours.forEach((hour, index) => { hour.ceiling = smoothed[index]; });
  }

  for (const hour of hours) {
    const cw = crosswind(hour.windDir, hour.wind, hour.gust);
    const metrics = {
      ceiling: hour.ceiling, visKm: hour.visKm, gust: hour.gust, wind: hour.wind,
      xwGust: cw.xwGust, precip: hour.precip, code: hour.code, cape: hour.cape,
    };
    const scores = profileScores(metrics);
    hour.cw = cw;
    hour.flight = flightCategory(hour.visKm, hour.ceiling);
    hour.scores = scores;
    hour.score = scores[profileKey] ?? scores.flyby;
    hour.risk = riskOf(hour.score);
  }

  const days = new Map();
  for (const [date, dayHours] of byDate) {
    days.set(date, aggregateDay(date, dayHours, profileKey));
  }

  return { hours, days };
}

function aggregateDay(date, hours, profileKey = STATE.profile) {
  const display = hours.filter((h) => h.hour >= AIRSHOW_HOUR_START && h.hour <= AIRSHOW_HOUR_END);
  const use = display.length ? display : hours;
  const scores = use.map((h) => h.score);
  const avg = mean(scores);
  const min = scores.length ? Math.min(...scores) : 0;
  const lowBand = percentile(scores, 0.25) ?? min;
  const score = Math.round(avg * 0.7 + lowBand * 0.3);
  let risk = riskOf(score);

  const bases = use.map((h) => h.ceiling).filter((v) => v != null);
  const viss = use.map((h) => h.visKm).filter((v) => v != null);
  const gusts = use.map((h) => h.gust ?? h.wind).filter((v) => v != null);
  const xws = use.map((h) => h.cw.xwGust).filter((v) => v != null);
  const precs = use.map((h) => h.precip).filter((v) => v != null);
  const clouds = use.map((h) => h.cloud).filter((v) => v != null);
  const tsHours = use.filter((h) => [95, 96, 99].includes(h.code)).length;
  if (tsHours >= 2) risk = RISK_SEVERE;
  else if (tsHours > 0 && !['high', 'severe'].includes(risk.key)) risk = RISK_HIGH;

  const thresholds = (PROFILES[profileKey] || PROFILES.flyby).thresholds;
  const keyFactors = {
    ceiling: use.filter((h) => h.ceiling != null && h.ceiling < thresholds.ceiling).length,
    vis: use.filter((h) => h.visKm != null && h.visKm < thresholds.vis).length,
    gust: use.filter((h) => (h.gust ?? h.wind) != null && (h.gust ?? h.wind) > thresholds.gust).length,
    crosswind: use.filter((h) => h.cw.xwGust != null && h.cw.xwGust > thresholds.xw).length,
    precip: use.filter((h) => h.precip >= (profileKey === 'aerobatic' ? 1 : 2)).length,
    ts: tsHours,
  };

  let bestWindow = null;
  for (let start = AIRSHOW_HOUR_START; start < AIRSHOW_HOUR_END; start += 1) {
    const window = use.filter((h) => h.hour >= start && h.hour <= start + 1);
    if (!window.length) continue;
    const windowScore = Math.round(mean(window.map((h) => h.score)));
    if (!bestWindow || windowScore > bestWindow.score) {
      bestWindow = { start, end: start + 1, score: windowScore };
    }
  }

  return {
    date,
    hours,
    score,
    risk,
    avg: Math.round(avg),
    min,
    baseMin: bases.length ? Math.min(...bases) : null,
    baseMax: bases.length ? Math.max(...bases) : null,
    visMin: viss.length ? Math.min(...viss) : null,
    visMax: viss.length ? Math.max(...viss) : null,
    gustMax: gusts.length ? Math.max(...gusts) : null,
    xwMax: xws.length ? Math.max(...xws) : null,
    precipSum: precs.reduce((a, b) => a + b, 0),
    cloudMean: clouds.length ? Math.round(mean(clouds)) : null,
    tsHours,
    keyFactors,
    bestWindow,
    dominant: dominantFactor(keyFactors),
  };
}

function profileBreakdown(day) {
  const use = day.hours.filter((h) => h.hour >= AIRSHOW_HOUR_START && h.hour <= AIRSHOW_HOUR_END);
  return ['aerobatic', 'flyby', 'nonAero'].map((key) => {
    const scores = use.map((h) => h.scores?.[key] ?? scoreHour({ ...h, xwGust: h.cw?.xwGust }, key));
    const avg = scores.length ? mean(scores) : 0;
    const lowBand = percentile(scores, 0.25) ?? 0;
    const score = Math.round(avg * 0.7 + lowBand * 0.3);
    const ts = use.some((h) => [95, 96, 99].includes(h.code));
    let risk = riskOf(score);
    if (ts && !['high', 'severe'].includes(risk.key)) risk = RISK_HIGH;
    if (ts && use.filter((h) => [95, 96, 99].includes(h.code)).length >= 2) risk = RISK_SEVERE;
    return { key, label: PROFILES[key].label, score, risk };
  });
}

function dominantFactor(keyFactors) {
  if (keyFactors.ts > 0) return 'ts';
  let best = null;
  for (const [key, value] of Object.entries(keyFactors)) {
    if (value > 0 && (!best || value > best.value)) best = { key, value };
  }
  return best ? best.key : null;
}

function dominantText(key) {
  return key ? FACTOR_TEXT[key] : '综合气象条件';
}

function riskSentence(key, profileKey = STATE.profile) {
  const label = PROFILES[profileKey]?.label || '综合';
  if (key === 'low') return `${label}标准下条件良好，各类展示均可安排。`;
  if (key === 'fair') return `${label}标准下基本可用，个别时段可微调高度或编队。`;
  if (key === 'mid') return `${label}标准下部分科目受限，低云、能见度或阵风是主要变量。`;
  if (key === 'high') return `${label}标准下多数科目明显受限，建议压缩或顺延高敏感科目。`;
  return `${label}标准下不宜安排飞行展示，取消或大幅调整概率高。`;
}

function adviceFor(day) {
  const map = {
    ceiling: '优先关注云底；低云会直接压缩特技与编队高度。',
    vis: '优先关注能见度；轻雾或降水会拉大目视间隔。',
    gust: '优先关注阵风与湍流；编队和低空动作更敏感。',
    crosswind: '优先关注侧风；起降方向与低空通场会受限。',
    precip: '优先关注降水；跑道湿滑并伴随能见度下降。',
    ts: '优先关注雷暴；雷雨、下击暴流和风切变是停飞项。',
  };
  return map[day.dominant] || '关注云底、能见度、阵风三项核心指标。';
}

function dayNarrative(day) {
  const bits = [];
  const midday = day.hours.find((h) => h.hour === 12) || day.hours[0];
  bits.push(`天气以${wxText(midday?.code ?? 0)}为主。`);
  if (day.baseMin != null) {
    bits.push(`航展时段估算云底约 ${Math.round(day.baseMin)}–${Math.round(day.baseMax)} m。`);
  }
  if (day.visMin != null) {
    bits.push(`能见度 ${day.visMin.toFixed(1)}–${day.visMax.toFixed(1)} km。`);
  }
  if (day.gustMax != null) {
    bits.push(`阵风最高约 ${Math.round(day.gustMax)} km/h。`);
  }
  if (day.xwMax != null) {
    bits.push(`侧风峰值约 ${Math.round(day.xwMax)} kt。`);
  }
  bits.push(`时段降水合计约 ${day.precipSum.toFixed(1)} mm${day.tsHours ? `，${day.tsHours} 个小时可能出现雷暴` : ''}。`);
  bits.push(riskSentence(day.risk.key, STATE.profile));
  if (STATE.profile === 'mixed') {
    const rows = profileBreakdown(day);
    const aero = rows.find((item) => item.key === 'aerobatic');
    const non = rows.find((item) => item.key === 'nonAero');
    if (aero && non && aero.risk.key !== non.risk.key) {
      bits.push(`分科目看，特技${aero.risk.suit}，非特技${non.risk.suit}。`);
    }
  }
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
    const startLabel = pad2(highlight.start);
    const endLabel = pad2(highlight.end);
    const startIndex = labels.indexOf(startLabel);
    const endIndex = labels.lastIndexOf(endLabel);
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
    paths += `<path d="${d.trim()}" fill="none" stroke="${item.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;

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
    wrap.title = `当前风：${String(dir).padStart(3, '0')}° ${speed ?? '--'} km/h${gust ? `，阵风 ${Math.round(hour.gust)} km/h` : ''}`;
  }
}

function renderHeader() {
  const data = STATE.data;
  if (!data) return;

  const profileSwitch = $('#profileSwitch');
  if (profileSwitch) {
    profileSwitch.innerHTML = PROFILE_LIST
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
    modelSwitch.innerHTML = MODELS
      .filter((model) => STATE.analysis[model.key])
      .map((model) => `<button type="button" class="chip ${STATE.model === model.key ? 'active' : ''}" data-model="${model.key}" aria-pressed="${STATE.model === model.key}">${model.label}</button>`)
      .join('');
    modelSwitch.querySelectorAll('[data-model]').forEach((button) => {
      button.addEventListener('click', () => {
        STATE.model = button.dataset.model;
        renderAll();
      });
    });
  }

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
    ? `多模式共识 ${stats.count}/${stats.total}，分歧 ${stats.spread} 分，置信度${stats.confidence}。`
    : '';
  const worstNote = close
    ? `${dominantText(worst.dominant)}为主 · 分差 ${gap} 分${stats ? ` · 共识 ${stats.count}/${stats.total}` : ''}`
    : `${dominantText(worst.dominant)}为主 · 适配分 ${worst.score}${stats ? ` · 共识 ${stats.count}/${stats.total} · 分歧 ${stats.spread} 分` : ''}`;
  const worstValue = close ? riskPairText : `${monthDay(worst.date)} ${weekday(worst.date)}`;

  el.innerHTML = `
    <div class="eyebrow">航展核心期研判 · 12 月 7—13 日 · ${esc(PROFILES[STATE.profile].label)}标准${isConsensus ? ' · 多模式共识' : ''}</div>
    <h2>${monthDay(best.date)} 相对最有利，${riskPairText} 风险最高${close ? '（接近）' : ''}</h2>
    <p>评估口径：${esc(PROFILES[STATE.profile].note)}。${monthDay(best.date)}（${weekday(best.date)}）条件相对最好，适配分 ${best.score}；${monthDay(worst.date)}（${weekday(worst.date)}）受${dominantText(worst.dominant)}影响，适配分 ${worst.score}${closeNote}。${consensusNote}${['high', 'severe'].includes(worst.risk.key) ? '高风险时段建议提前准备顺延或缩减方案。' : '整体可按计划安排，临近再跟踪短时变化。'}</p>
    <div class="verdict-chips">
      <span class="badge rk-${best.risk.key}">最有利 · ${monthDay(best.date)}</span>
      <span class="badge rk-${worst.risk.key}">最高风险 · ${riskPairText}</span>
      ${stats && stats.spread != null ? `<span class="badge rk-na">共识 ${stats.count}/${stats.total} · 分歧 ${stats.spread} 分 · ${stats.confidence}置信度</span>` : ''}
      <span class="badge rk-na">${today ? `今日 · ${today.risk.label}风险` : '今日不在窗口内'}</span>
    </div>
  `;

  if (factsEl) {
    factsEl.innerHTML = `
      ${factCard('最有利窗口', `${monthDay(best.date)} ${weekday(best.date)}`, `${best.risk.suit} · 适配分 ${best.score}`, best.risk.key, 'runway')}
      ${factCard('最高风险日', worstValue, worstNote, worst.risk.key, 'alert')}
      ${factCard('当前状态', today ? `${monthDay(today.date)} ${weekday(today.date)}` : '不在窗口', today ? `${today.risk.label}风险 · ${today.risk.suit}` : '—', today ? today.risk.key : 'na', 'clock')}
      ${factCard('评估标准', PROFILES[STATE.profile].label, PROFILES[STATE.profile].note, 'na', 'gauge')}
    `;
  }
}

function consensusStats(date) {
  const scores = [];
  for (const key of CONSENSUS_MODELS) {
    const day = STATE.analysis[key]?.days?.get(date);
    if (day && Number.isFinite(day.score)) scores.push(day.score);
  }
  const count = scores.length;
  if (!count) return { count: 0, total: CONSENSUS_MODELS.length, spread: null, confidence: '低' };
  const spread = Math.max(...scores) - Math.min(...scores);
  const confidence = count < 3 ? '低' : spread <= 8 ? '高' : spread <= 18 ? '中' : '低';
  return { count, total: CONSENSUS_MODELS.length, spread: Math.round(spread), confidence };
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

function renderStrip() {
  const analysis = STATE.analysis[STATE.model];
  const data = STATE.data;
  const el = $('#daystrip');
  if (!analysis || !data || !el) return;

  const dates = dateRange(data.window.start, data.window.end);
  const now = shanghaiNow();
  const title = $('#stripTitle');
  if (title) title.textContent = `逐日总览 · ${PROFILES[STATE.profile].label}标准`;

  el.innerHTML = dates.map((date) => {
    const day = analysis.days.get(date);
    const risk = day ? day.risk : { key: 'na', label: '—', suit: '无数据' };
    const selected = STATE.selectedDate === date;
    const isPast = date < now.date;
    const score = day ? day.score : 0;
    let catMarkup = '';
    if (day) {
      const breakdown = profileBreakdown(day);
      const suitable = breakdown.filter((item) => ['low', 'fair'].includes(item.risk.key));
      const catTitle = breakdown.map((item) => `${item.label}：${item.risk.suit}`).join('；');
      catMarkup = suitable.length
        ? `<span class="day-cats ok" title="${esc(catTitle)}">适宜 ${esc(suitable.map((item) => PROFILES[item.key].short).join('/'))}</span>`
        : `<span class="day-cats none" title="${esc(catTitle)}">无适宜科目</span>`;
    }
    return `<button type="button" class="day rk-${risk.key} ${selected ? 'selected' : ''} ${isPast ? 'past' : ''}" data-date="${date}" aria-pressed="${selected}" aria-label="${date} ${risk.label}风险 ${risk.suit}">
      <span class="day-top">
        <span class="day-date">${monthDay(date)}</span>
        ${date === now.date ? '<span class="today">今天</span>' : ''}
      </span>
      <span class="day-wd">${weekday(date)}${isPast ? ' · 已过' : ''}</span>
      <span class="day-risk"><span class="risk-dot"></span>${risk.label}风险</span>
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

  dayview.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="eyebrow">WX · ${weekday(day.date)} · ${day.date}${isToday ? ' · 今天' : isPast ? ' · 历史' : ''} · ${esc(PROFILES[STATE.profile].label)}标准</div>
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
      ${statCard('估算云底', day.baseMin != null ? `${Math.round(day.baseMin)}–${Math.round(day.baseMax)}` : '—', 'm', cellClass('ceiling', day.baseMin, STATE.profile))}
      ${statCard('能见度', day.visMin != null ? `${day.visMin.toFixed(1)}–${day.visMax.toFixed(1)}` : '—', 'km', cellClass('vis', day.visMin, STATE.profile))}
      ${statCard('最大阵风', day.gustMax != null ? `${Math.round(day.gustMax)}` : '—', 'km/h', cellClass('gust', day.gustMax, STATE.profile))}
      ${statCard('侧风峰值', day.xwMax != null ? `${Math.round(day.xwMax)}` : '—', 'kt', cellClass('xw', day.xwMax, STATE.profile))}
      ${statCard('时段降水', day.precipSum.toFixed(1), 'mm', day.keyFactors.precip > 0 ? 'rv-high' : 'rv-low')}
      ${statCard('雷暴小时', `${day.tsHours}`, 'h', day.tsHours > 0 ? 'rv-high' : 'rv-low')}
    </div>
    <p class="trend-note">曲线覆盖全天 00–23 时，阴影为航展评估时段 ${AIRSHOW_TIME_LABEL}；明细表默认列 06–18 时，可切换航展时段。</p>
    <div class="chart-grid">
      <div class="chart" id="chart-a"></div>
      <div class="chart" id="chart-b"></div>
    </div>
    <div class="table-head">
      <h3>逐小时明细</h3>
      <div class="switch small" role="group" aria-label="时段范围">
        <button type="button" class="chip ${STATE.hourMode === 'day' ? 'active' : ''}" data-hour="day" aria-pressed="${STATE.hourMode === 'day'}">白天 06–18</button>
        <button type="button" class="chip ${STATE.hourMode === 'display' ? 'active' : ''}" data-hour="display" aria-pressed="${STATE.hourMode === 'display'}">航展时段 ${AIRSHOW_TIME_LABEL}</button>
      </div>
    </div>
    <div class="table-scroll" id="hourTable"></div>
    <p class="hint">当前口径：${esc(PROFILES[STATE.profile].note)}；切换上方表演类型可查看不同科目。表格可左右滑动，风险以文字标签为准。</p>
  `;

  dayview.querySelectorAll('[data-hour]').forEach((button) => {
    button.addEventListener('click', () => {
      STATE.hourMode = button.dataset.hour;
      renderDay();
    });
  });

  renderCharts(day);
  renderTable(day);
  renderSide(day);
}

function statCard(label, value, unit, cls) {
  return `<div class="stat ${cls || ''}">
    <span class="stat-label">${esc(label)}</span>
    <span class="stat-value">${esc(value)}<small>${esc(unit)}</small></span>
  </div>`;
}

function renderCharts(day) {
  const hours = day.hours;
  const labels = hours.map((hour) => pad2(hour.hour));
  const baseValues = hours.map((hour) => hour.ceiling);
  const visValues = hours.map((hour) => hour.visKm);
  const gustValues = hours.map((hour) => hour.gust ?? hour.wind);
  const xwValues = hours.map((hour) => hour.cw.xwGust);

  const basePeak = Math.max(0, ...baseValues.filter((value) => value != null));
  const baseMax = Math.max(600, Math.ceil(basePeak / 300) * 300);

  createChart($('#chart-a'), {
    title: '云底与能见度 · 全天趋势',
    labels,
    highlight: { start: AIRSHOW_HOUR_START, end: AIRSHOW_HOUR_END },
    series: [
      { label: '估算云底', unit: 'm', color: '#63b3ff', values: baseValues, axis: 'left' },
      { label: '能见度', unit: 'km', color: '#5fe3c0', values: visValues, axis: 'right' },
    ],
    leftMax: baseMax,
    rightMax: 20,
    leftUnit: '云底 m',
    rightUnit: '能见度 km',
  });

  createChart($('#chart-b'), {
    title: '阵风与侧风 · 全天趋势',
    labels,
    highlight: { start: AIRSHOW_HOUR_START, end: AIRSHOW_HOUR_END },
    series: [
      { label: '阵风', unit: 'km/h', color: '#e3b04b', values: gustValues, axis: 'left' },
      { label: '侧风', unit: 'kt', color: '#e8834a', values: xwValues, axis: 'right' },
    ],
    leftMax: 60,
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
    rows = rows.filter((hour) => hour.hour >= AIRSHOW_HOUR_START && hour.hour <= AIRSHOW_HOUR_END);
  } else {
    rows = rows.filter((hour) => hour.hour >= DETAIL_HOUR_START && hour.hour <= DETAIL_HOUR_END);
  }

  if (!rows.length) {
    container.innerHTML = '<p class="empty">暂无逐小时数据。</p>';
    return;
  }

  let markup = '<table><caption class="sr-only">逐小时航空气象与表演适配度</caption><thead><tr>';
  markup += '<th>时间</th><th>天气</th><th>云底<small>m</small></th><th>能见度<small>km</small></th><th>风<small>km/h</small></th><th>阵风<small>km/h</small></th><th>侧风<small>kt</small></th><th>降水<small>mm</small></th><th>飞行类别</th><th>适配</th>';
  markup += '</tr></thead><tbody>';

  for (const hour of rows) {
    const isNow = hour.date === now.date && hour.hour === now.hour;
    const inAirshow = hour.hour >= AIRSHOW_HOUR_START && hour.hour <= AIRSHOW_HOUR_END;
    const windText = hour.windDir == null
      ? '—'
      : `${Math.round(hour.windDir)}° ${hour.wind == null ? '' : Math.round(hour.wind)}`;
    const gustValue = hour.gust ?? hour.wind;
    markup += `<tr class="${isNow ? 'is-now' : ''} ${inAirshow ? 'in-airshow' : 'trend'}">
      <td class="t">${pad2(hour.hour)}:00${inAirshow ? '' : '<span class="trend-tag">趋势</span>'}${isNow ? '<span class="now">现在</span>' : ''}</td>
      <td>${esc(wxText(hour.code))}</td>
      <td class="num ${cellClass('ceiling', hour.ceiling)}">${hour.ceiling == null ? '—' : Math.round(hour.ceiling)}</td>
      <td class="num ${cellClass('vis', hour.visKm)}">${hour.visKm == null ? '—' : hour.visKm.toFixed(1)}</td>
      <td class="num">${esc(windText)}</td>
      <td class="num ${cellClass('gust', gustValue)}">${gustValue == null ? '—' : Math.round(gustValue)}</td>
      <td class="num ${cellClass('xw', hour.cw.xwGust)}">${hour.cw.xwGust == null ? '—' : Math.round(hour.cw.xwGust)}</td>
      <td class="num ${cellClass('precip', hour.precip)}">${hour.precip == null ? '—' : hour.precip.toFixed(1)}</td>
      <td><span class="badge fc-${hour.flight.toLowerCase()}">${hour.flight}</span></td>
      <td><span class="badge rk-${hour.risk.key}">${hour.risk.suit}</span></td>
    </tr>`;
  }

  markup += '</tbody></table>';
  container.innerHTML = markup;
}

function renderSide(day) {
  const side = $('#side');
  if (!side) return;

  const profile = PROFILES[STATE.profile];
  const thresholds = profile.thresholds;
  const precipLimit = STATE.profile === 'aerobatic' ? 1 : 2;
  const factors = [
    [`低云（<${thresholds.ceiling} m）`, day.keyFactors.ceiling],
    [`低能见度（<${thresholds.vis} km）`, day.keyFactors.vis],
    [`强阵风（>${thresholds.gust} km/h）`, day.keyFactors.gust],
    [`强侧风（>${thresholds.xw} kt）`, day.keyFactors.crosswind],
    [`降水（≥${precipLimit} mm/h）`, day.keyFactors.precip],
    ['雷暴', day.keyFactors.ts],
  ];
  const breakdown = profileBreakdown(day);

  side.innerHTML = `
    <div class="panel-head">
      <h3>智能研判</h3>
      <span class="badge rk-${day.risk.key}">${day.risk.label}风险</span>
    </div>
    <p class="narr">${esc(dayNarrative(day))}</p>
    <div class="advice">
      <span class="advice-label">时段建议</span>
      <p>${esc(adviceFor(day))}${day.bestWindow ? ` 相对最佳窗口约 ${pad2(day.bestWindow.start)}–${pad2(day.bestWindow.end + 1)} 时（适配分 ${day.bestWindow.score}）。` : ''}</p>
    </div>
    <div class="factors">
      <h4>科目敏感度（当日）</h4>
      <ul class="factor-list">
        ${breakdown.map((item) => `<li><span>${esc(item.label)} · ${item.score} 分</span><span class="badge rk-${item.risk.key}">${item.risk.suit}</span></li>`).join('')}
      </ul>
    </div>
    <div class="factors">
      <h4>主要风险因子（${STATE.profile === 'mixed' ? '非特技口径' : esc(profile.label)}）</h4>
      <ul class="factor-list">
        ${factors.map(([label, value]) => `<li><span>${esc(label)}</span><span class="fv ${value ? 'on' : ''}">${value ? `${value} 小时` : '—'}</span></li>`).join('')}
      </ul>
    </div>
    <div class="legend-block">
      <h4>判定阈值 · ${STATE.profile === 'mixed' ? '分级' : esc(profile.label)}</h4>
      <ul class="thresholds">
        ${STATE.profile === 'mixed' ? `
          <li><span>特技</span><b>&lt;450m · &lt;5km · &gt;40km/h · &gt;18kt</b></li>
          <li><span>通场/编队</span><b>&lt;300m · &lt;3km · &gt;50km/h · &gt;22kt</b></li>
          <li><span>非特技</span><b>&lt;200m · &lt;2km · &gt;55km/h · &gt;25kt</b></li>
          <li><span>雷暴</span><b>所有科目停飞</b></li>
        ` : `
          <li><span>云底</span><b>&lt;${thresholds.ceiling} m 受限</b></li>
          <li><span>能见度</span><b>&lt;${thresholds.vis} km 受限</b></li>
          <li><span>阵风</span><b>&gt;${thresholds.gust} km/h 受限</b></li>
          <li><span>侧风</span><b>&gt;${thresholds.xw} kt 受限</b></li>
          <li><span>雷暴</span><b>直接停飞项</b></li>
        `}
      </ul>
      ${STATE.profile === 'mixed' ? '<p class="hint">综合风险取最宽松可实施科目；特技限制见上方科目敏感度。</p>' : ''}
    </div>
  `;
}

/* ---------- show schedule categories & risk model ---------- */

const SHOW_LEVELS = [
  { key: 'green',  cls: 'rk-low',    label: '适飞',     word: '绿',   action: '按计划' },
  { key: 'yellow', cls: 'rk-fair',   label: '基本适飞', word: '黄绿', action: '注意窗口' },
  { key: 'orange', cls: 'rk-mid',    label: '受限',     word: '橙',   action: '压缩/顺延' },
  { key: 'red',    cls: 'rk-severe', label: '不宜',     word: '红',   action: '取消/改期' },
];

const SHOW_CATEGORIES = {
  vertical: {
    key: 'vertical', label: '垂直特技', short: '垂直', note: '筋斗、垂直滚转、尾滑、垂直开花',
    thresholds: { ceiling: 900, vis: 8, gust: 35, xw: 15 },
  },
  horizontal: {
    key: 'horizontal', label: '水平特技', short: '水平', note: '横滚、水平盘旋、低空通场',
    thresholds: { ceiling: 300, vis: 5, gust: 45, xw: 20 },
  },
  helicopter: {
    key: 'helicopter', label: '直升机', short: '直升机', note: '旋翼编队、低空机动',
    thresholds: { ceiling: 300, vis: 4, gust: 50, xw: 25 },
  },
  heavy: {
    key: 'heavy', label: '重型机', short: '重型', note: '运输机、大型水上飞机、涡桨',
    thresholds: { ceiling: 300, vis: 4, gust: 55, xw: 25 },
  },
  light: {
    key: 'light', label: '轻型机', short: '轻型', note: '教练机、轻型表演机',
    thresholds: { ceiling: 450, vis: 6, gust: 40, xw: 18 },
  },
  formation: {
    key: 'formation', label: '通场/编队', short: '编队', note: '混合编队、通场展示',
    thresholds: { ceiling: 350, vis: 5, gust: 50, xw: 22 },
  },
  nonAero: {
    key: 'nonAero', label: '非特技', short: '非特技', note: '地面展示、滑行、低空通场',
    thresholds: { ceiling: 200, vis: 3, gust: 60, xw: 30 },
  },
};

const SHOW_CATEGORY_ORDER = ['vertical', 'horizontal', 'helicopter', 'heavy', 'light', 'formation', 'nonAero'];

const SHOW_ITEM_CATEGORIES = {
  '中国空军“八一”飞行表演队': ['horizontal', 'vertical'],
  '俄罗斯空军“勇士”表演队': ['horizontal', 'vertical'],
  '阿联酋空军“骑士”表演队': ['horizontal', 'vertical'],
  '中国空军军机表演': ['horizontal', 'vertical'],
  '海军军机表演': ['horizontal', 'vertical'],
  '海军直升机编队表演': ['helicopter'],
  '陆军直升机编队表演': ['helicopter'],
  '海军混合编队飞行表演': ['formation'],
  '商飞C909': ['heavy'],
  '航空工业AG600': ['heavy', 'formation'],
  '航空工业新舟60搜救机': ['heavy'],
};

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function defaultScheduleDate() {
  const today = shanghaiNow().date;
  const tomorrow = addDays(today, 1);
  if (tomorrow >= AIRSHOW_START && tomorrow <= AIRSHOW_END) return tomorrow;
  if (today >= AIRSHOW_START && today <= AIRSHOW_END) return today;
  return AIRSHOW_START;
}

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
}

function thresholdText(cat) {
  const t = cat.thresholds;
  return `云底≥${t.ceiling}m · 能见≥${t.vis}km · 阵风≤${t.gust} · 侧风≤${t.xw}kt`;
}

function showHourLevel(hour, cat) {
  const th = cat.thresholds;
  let level = 0;
  const reasons = [];
  const raise = (next, reason) => {
    if (next > level) {
      level = next;
      reasons.length = 0;
    }
    if (next >= level && reason && !reasons.includes(reason)) reasons.push(reason);
  };

  if ([95, 96, 99].includes(hour.code)) return { level: 3, reasons: ['雷暴'] };

  if (hour.ceiling != null) {
    if (hour.ceiling < th.ceiling * 0.6) raise(3, `云底 ${Math.round(hour.ceiling)}m`);
    else if (hour.ceiling < th.ceiling) raise(2, `云底 ${Math.round(hour.ceiling)}m`);
    else if (hour.ceiling < th.ceiling * 1.15) raise(1, `云底 ${Math.round(hour.ceiling)}m`);
  }

  if (hour.visKm != null) {
    if (hour.visKm < th.vis * 0.5) raise(3, `能见 ${hour.visKm.toFixed(1)}km`);
    else if (hour.visKm < th.vis) raise(2, `能见 ${hour.visKm.toFixed(1)}km`);
    else if (hour.visKm < th.vis * 1.15) raise(1, `能见 ${hour.visKm.toFixed(1)}km`);
  } else {
    raise(2, '能见度数据缺失');
  }

  const gust = hour.gust ?? hour.wind;
  if (gust != null) {
    if (gust > th.gust * 1.25) raise(3, `阵风 ${Math.round(gust)}`);
    else if (gust > th.gust) raise(2, `阵风 ${Math.round(gust)}`);
    else if (gust > th.gust * 0.9) raise(1, `阵风 ${Math.round(gust)}`);
  } else {
    raise(1, '阵风数据缺失');
  }

  const xw = hour.cw?.xwGust;
  if (xw != null) {
    if (xw > th.xw * 1.3) raise(3, `侧风 ${Math.round(xw)}kt`);
    else if (xw > th.xw) raise(2, `侧风 ${Math.round(xw)}kt`);
    else if (xw > th.xw * 0.9) raise(1, `侧风 ${Math.round(xw)}kt`);
  } else {
    raise(1, '侧风数据缺失');
  }

  if (hour.precip != null) {
    if (hour.precip >= 2) raise(2, `降水 ${hour.precip.toFixed(1)}mm`);
    else if (hour.precip >= 0.5) raise(1, `降水 ${hour.precip.toFixed(1)}mm`);
  }

  if ([65, 67, 82].includes(hour.code)) raise(2, '强降水');
  else if ([51, 53, 55, 61, 63, 80, 81].includes(hour.code)) raise(1, '弱降水');

  return { level, reasons };
}

function evalCategory(hours, cat) {
  if (!hours.length) {
    return {
      cat, level: null, bestHour: null, bestLevel: null, bestReasons: [],
      worstHour: null, worstLevel: null, worstReasons: [], flyable: 0, total: 0, note: '无数据',
    };
  }
  const evals = hours.map((hour) => ({ hour, ...showHourLevel(hour, cat) }));
  const best = evals.reduce((a, b) => (b.level < a.level ? b : a));
  const worst = evals.reduce((a, b) => (b.level > a.level ? b : a));
  const flyable = evals.filter((item) => item.level <= 1).length;
  let level = best.level;
  let note = '';
  if (flyable === 0) {
    if (best.level === 3) {
      level = 3;
      note = '无适飞窗口';
    } else {
      level = 2;
      note = '仅受限窗口';
    }
  } else if (best.level === 0 && flyable < Math.ceil(evals.length / 2)) {
    level = 1;
    note = '窗口有限';
  }
  return {
    cat, level,
    bestHour: best.level <= 2 ? best.hour.hour : null,
    bestLevel: best.level,
    bestReasons: best.level <= 2 ? best.reasons : worst.reasons,
    worstHour: worst.hour.hour, worstLevel: worst.level, worstReasons: worst.reasons,
    flyable, total: evals.length, note,
  };
}

function categoriesForItem(item) {
  const [, , team, , profileKey] = item;
  if (SHOW_ITEM_CATEGORIES[team]) return SHOW_ITEM_CATEGORIES[team];
  if (team.includes('直升机')) return ['helicopter'];
  if (team.includes('AG600') || team.includes('C909') || team.includes('新舟')) return ['heavy'];
  if (team.includes('表演队')) return ['horizontal', 'vertical'];
  if (profileKey === 'flyby') return ['formation'];
  if (profileKey === 'nonAero') return ['nonAero'];
  return ['horizontal'];
}

function evalItem(date, item) {
  const analysis = STATE.analysis[STATE.model];
  const day = analysis?.days.get(date);
  const [start, end] = item;
  const s = toMinutes(start);
  const e = toMinutes(end);
  const hours = day ? day.hours.filter((h) => h.hour * 60 < e && h.hour * 60 + 60 > s) : [];
  const cats = categoriesForItem(item).map((key) => {
    const cat = SHOW_CATEGORIES[key];
    const evals = hours.map((hour) => ({ hour, ...showHourLevel(hour, cat) }));
    const worst = evals.length ? evals.reduce((a, b) => (b.level > a.level ? b : a)) : null;
    return {
      key, cat,
      level: worst ? worst.level : null,
      worstHour: worst ? worst.hour.hour : null,
      reasons: worst ? worst.reasons : [],
    };
  });
  const levels = cats.map((c) => c.level).filter((v) => v != null);
  const verticalBlocked = cats.some((c) => c.key === 'vertical' && c.level === 3);
  const horizontalUsable = cats.some((c) => c.key === 'horizontal' && c.level != null && c.level <= 1);
  let level = null;
  if (levels.length) {
    const min = Math.min(...levels);
    const max = Math.max(...levels);
    if (min === 3 || (verticalBlocked && !horizontalUsable)) level = 3;
    else if (max >= 2 && min <= 1) level = 1;
    else if (min === 2) level = 2;
    else level = max;
  }
  const bases = hours.map((h) => h.ceiling).filter((v) => v != null);
  const viss = hours.map((h) => h.visKm).filter((v) => v != null);
  const gusts = hours.map((h) => h.gust ?? h.wind).filter((v) => v != null);
  const xws = hours.map((h) => h.cw?.xwGust).filter((v) => v != null);
  const baseMin = bases.length ? Math.min(...bases) : null;
  const visMin = viss.length ? Math.min(...viss) : null;
  const gustMax = gusts.length ? Math.max(...gusts) : null;
  const xwMax = xws.length ? Math.max(...xws) : null;
  const parts = [];
  if (baseMin != null) parts.push(`云 ${Math.round(baseMin)}m`);
  if (visMin != null) parts.push(`能见 ${visMin.toFixed(1)}km`);
  if (gustMax != null) parts.push(`阵风 ${Math.round(gustMax)}`);
  if (xwMax != null) parts.push(`侧风 ${Math.round(xwMax)}kt`);
  const reasons = [];
  for (const c of cats) for (const reason of c.reasons) if (!reasons.includes(reason)) reasons.push(reason);
  const why = reasons.length ? reasons.slice(0, 4).join('、') : (level == null ? '无数据' : '阈值内');
  const feasible = cats.filter((c) => c.level != null && c.level <= 1).map((c) => c.cat.short);
  const blocked = cats.filter((c) => c.level != null && c.level >= 2).map((c) => c.cat.short);
  let action = '—';
  if (level != null) {
    if (level === 0) action = '按计划';
    else if (level === 1) action = feasible.length && blocked.length ? `保留${feasible.join('/')}科目` : '注意窗口';
    else if (level === 2) {
      const restrictable = cats.filter((c) => c.level === 2).map((c) => c.cat.short);
      action = restrictable.length && blocked.length ? `仅${restrictable.join('/')}待窗口` : '压缩/顺延';
    }
    else action = '取消/改期';
  }
  return { level, cats, cond: parts.join(' · ') || '—', why, action, feasible, blocked };
}

function evalDay(date) {
  const analysis = STATE.analysis[STATE.model];
  const day = analysis?.days.get(date);
  if (!day) return null;
  const items = SCHEDULE[date]?.items ?? [];
  let hours;
  if (items.length) {
    const showStart = Math.min(...items.map((item) => toMinutes(item[0])));
    const showEnd = Math.max(...items.map((item) => toMinutes(item[1])));
    hours = day.hours.filter((h) => h.hour * 60 < showEnd && h.hour * 60 + 60 > showStart);
  } else {
    hours = day.hours.filter((h) => h.hour >= AIRSHOW_HOUR_START && h.hour <= AIRSHOW_HOUR_END);
  }
  if (!hours.length) return null;
  const cats = {};
  for (const key of SHOW_CATEGORY_ORDER) cats[key] = evalCategory(hours, SHOW_CATEGORIES[key]);
  if (SHOW_CATEGORY_ORDER.every((key) => cats[key].level == null)) {
    return { cats, overall: { level: null, text: '该日模式数据不足，暂无法综合评定。' } };
  }
  const lv = (key) => (cats[key].level == null ? 3 : cats[key].level);
  let level;
  let text;
  if (lv('vertical') === 0) {
    level = 0;
    text = '垂直与水平特技窗口良好，直升机/重型机可执行。';
  } else if (lv('horizontal') <= 1 || lv('helicopter') <= 1) {
    level = 1;
    const names = [];
    if (lv('horizontal') <= 1) names.push('水平特技');
    if (lv('helicopter') <= 1) names.push('直升机');
    const notes = [];
    if (lv('horizontal') <= 1 && cats.horizontal.bestHour != null) notes.push(`水平最佳 ${pad2(cats.horizontal.bestHour)}:00 前后`);
    else if (lv('helicopter') <= 1 && cats.helicopter.bestHour != null) notes.push(`直升机最佳 ${pad2(cats.helicopter.bestHour)}:00 前后`);
    text = `${names.join('、')}有可飞窗口；垂直特技${lv('vertical') >= 2 ? '不宜' : '窗口有限'}。${notes.length ? notes.join('；') + '。' : ''}`;
  } else if ([lv('heavy'), lv('light'), lv('formation'), lv('nonAero')].some((value) => value <= 1)) {
    level = 2;
    const names = [];
    if (lv('heavy') <= 1) names.push('重型机');
    if (lv('light') <= 1) names.push('轻型机');
    if (lv('formation') <= 1) names.push('通场/编队');
    if (lv('nonAero') <= 1) names.push('非特技');
    const restricted = SHOW_CATEGORY_ORDER.filter((key) => lv(key) === 2).map((key) => SHOW_CATEGORIES[key].label);
    const blocked = SHOW_CATEGORY_ORDER.filter((key) => lv(key) === 3).map((key) => SHOW_CATEGORIES[key].label);
    const parts = [`仅${names.join('、') || '有限科目'}可执行`];
    if (restricted.length) parts.push(`${restricted.join('、')}受限`);
    if (blocked.length) parts.push(`${blocked.join('、')}不宜`);
    text = `${parts.join('；')}。`;
  } else if (SHOW_CATEGORY_ORDER.some((key) => lv(key) === 2)) {
    level = 2;
    text = '各科目普遍受限，仅短暂窗口，建议压缩或顺延。';
  } else {
    level = 3;
    text = '云底/能见度/雷暴等限制明显，建议取消或改期。';
  }
  return { cats, overall: { level, text } };
}

function scheduleDateLabel(date, today, tomorrow) {
  if (date === tomorrow) return '明日适飞条件';
  if (date === today) return '今日适飞条件';
  return '当日适飞条件';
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
  const entry = SCHEDULE[sel];
  const items = entry ? entry.items : [];
  const showStart = items.length ? items.map((item) => item[0]).reduce((a, b) => (a < b ? a : b)) : `${pad2(AIRSHOW_HOUR_START)}:00`;
  const showEnd = items.length ? items.map((item) => item[1]).reduce((a, b) => (a > b ? a : b)) : `${pad2(AIRSHOW_HOUR_END)}:00`;
  const dayEvals = new Map(dates.map((date) => [date, evalDay(date)]));
  const dayEval = dayEvals.get(sel) || null;
  const overall = dayEval?.overall ?? { level: null, text: '该日模式数据不足，暂无法综合评定。' };
  const overallCls = overall.level == null ? 'rk-na' : SHOW_LEVELS[overall.level].cls;
  const overallLabel = overall.level == null ? '暂无数据' : `${SHOW_LEVELS[overall.level].word} · ${SHOW_LEVELS[overall.level].label}`;
  const modelLabel = MODELS.find((model) => model.key === STATE.model)?.label || STATE.model;

  const tabs = dates.map((date) => {
    const e = dayEvals.get(date);
    const lvl = e?.overall.level;
    const cls = lvl == null ? 'rk-na' : SHOW_LEVELS[lvl].cls;
    const word = lvl == null ? '—' : SHOW_LEVELS[lvl].word;
    const active = date === sel;
    return `<button type="button" class="chip sched-tab ${active ? 'active' : ''}" data-sched-date="${date}" aria-pressed="${active}">
      <b>${monthDay(date)}</b>
      <span>${weekday(date)}</span>
      <i class="${cls}">${word}</i>
    </button>`;
  }).join('');

  const entries = items.map((item) => ({ item, result: evalItem(sel, item) }));
  const counts = [0, 0, 0, 0];
  let naCount = 0;
  for (const { result } of entries) {
    if (result.level == null) naCount += 1;
    else counts[result.level] += 1;
  }

  const catCards = SHOW_CATEGORY_ORDER.map((key) => {
    const e = dayEval?.cats[key] ?? {
      cat: SHOW_CATEGORIES[key], level: null, bestHour: null, bestLevel: null,
      bestReasons: [], flyable: 0, total: 0, note: '无数据',
    };
    const lvl = e.level;
    const cls = lvl == null ? 'rk-na' : SHOW_LEVELS[lvl].cls;
    const label = lvl == null ? '无数据' : `${SHOW_LEVELS[lvl].word} · ${SHOW_LEVELS[lvl].label}`;
    const bestText = e.bestHour == null ? '—' : `${pad2(e.bestHour)}:00–${pad2((e.bestHour + 1) % 24)}:00`;
    const bestLabel = e.bestHour != null && lvl != null && lvl > 1 ? '相对最佳' : '最佳';
    let limit = '阈值内';
    if (lvl == null) limit = '无数据';
    else if (e.note === '无适飞窗口' || e.note === '仅受限窗口') limit = e.bestReasons.length ? `${e.note} · ${e.bestReasons.join('、')}` : e.note;
    else if (e.note) limit = e.note;
    else if (e.bestReasons.length) limit = e.bestReasons.join('、');
    return `<div class="sched-cat ${cls}">
      <div class="cat-head"><b>${esc(e.cat.label)}</b><span class="badge ${cls}">${esc(label)}</span></div>
      <p class="cat-note">${esc(e.cat.note)}</p>
      <div class="cat-threshold">${esc(thresholdText(e.cat))}</div>
      <div class="cat-meta"><span>${bestLabel} ${bestText}</span><span>适飞 ${e.flyable}/${e.total}h</span></div>
      <div class="cat-limit">${esc(limit)}</div>
    </div>`;
  }).join('');

  const rows = entries.map(({ item, result }) => {
    const [start, end, team, fleet] = item;
    const mins = toMinutes(end) - toMinutes(start);
    const isNow = sel === now.date && now.hour * 60 >= toMinutes(start) && now.hour * 60 < toMinutes(end);
    const badges = result.cats.map((c) => {
      const lvl = c.level;
      const cls = lvl == null ? 'rk-na' : SHOW_LEVELS[lvl].cls;
      const label = lvl == null ? '—' : SHOW_LEVELS[lvl].label;
      return `<span class="badge ${cls} cat-tag">${esc(c.cat.short)} ${esc(label)}</span>`;
    }).join('');
    const actionCls = result.level == null ? 'rk-na' : SHOW_LEVELS[result.level].cls;
    return `<tr class="sched-row ${actionCls} ${isNow ? 'is-now' : ''}">
      <td class="num">${start}–${end}${isNow ? '<span class="now">现在</span>' : ''}</td>
      <td class="team">${esc(team)}${fleet ? ` <span class="fleet">${esc(fleet)}</span>` : ''}</td>
      <td class="num">${mins} 分</td>
      <td class="cond">${esc(result.cond)}<br><span class="why">${esc(result.why)}</span></td>
      <td><div class="sched-risk-badges">${badges}</div></td>
      <td class="act ${actionCls}">${esc(result.action)}</td>
    </tr>`;
  }).join('');

  el.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="eyebrow">SHOW · ${entry ? esc(entry.label) : '日程'} · ${monthDay(sel)} ${weekday(sel)}${sel === tomorrow ? ' · 明日' : ''}</div>
        <h2>每日表演日程与风险</h2>
      </div>
      <div class="sched-head-actions">
        ${tomorrowInRange ? `<button type="button" class="chip ${sel === tomorrow ? 'active' : ''}" data-sched-tomorrow aria-pressed="${sel === tomorrow}">明日 ${monthDay(tomorrow)}</button>` : ''}
        <div class="switch small sched-tabs" role="group" aria-label="选择日期">${tabs}</div>
      </div>
    </div>
    <div class="sched-overall ${overallCls}">
      <div class="sched-overall-main">
        <div class="eyebrow">${esc(scheduleDateLabel(sel, today, tomorrow))} · ${monthDay(sel)} ${weekday(sel)} · 日程 ${showStart}–${showEnd}</div>
        <div class="sched-grade">${esc(overallLabel)}</div>
        <p>${esc(overall.text)}</p>
      </div>
      <div class="sched-overall-side">
        <div class="sched-legend">
          ${SHOW_LEVELS.map((level) => `<span class="badge ${level.cls}">${level.word} · ${level.label}</span>`).join('')}
        </div>
        <div class="sched-model">模式 ${esc(modelLabel)}</div>
      </div>
    </div>
    <div class="sched-cats">${catCards}</div>
    <div class="sched-summary">
      <span class="sched-summary-label">逐项处置</span>
      ${SHOW_LEVELS.map((level, index) => `<span class="badge ${level.cls}">${level.word} · ${level.label} ${counts[index]} 项</span>`).join('')}
      ${naCount ? `<span class="badge rk-na">无数据 ${naCount} 项</span>` : ''}
    </div>
    <div class="table-scroll">
      <table class="sched-table">
        <caption class="sr-only">表演日程与逐项风险</caption>
        <thead><tr><th>时间</th><th>表演项目</th><th>时长</th><th>关键气象</th><th>科目 · 风险</th><th>处置</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="empty">该日暂无日程数据。</td></tr>'}</tbody>
      </table>
    </div>
    <p class="hint">综合等级与科目矩阵按当日日程时段（${showStart}–${showEnd}）评估，窗口外整点不计入。绿=适飞，黄绿=基本适飞/窗口有限，橙=受限（压缩/顺延），红=不宜（取消/改期）。垂直特技对云底要求最高，水平特技与直升机其次，重型机比轻型机更耐风。能见度数据缺失时按「受限」保守处理；基于当前所选模式，模式间存在差异，以当日实况为准。</p>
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
}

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
  if (gustRange <= 6 && visRange <= 1.5 && cloudRange <= 15 && baseRange <= 100) return { key: 'low', label: '一致' };
  if (gustRange <= 14 && visRange <= 3 && cloudRange <= 35 && baseRange <= 300) return { key: 'mid', label: '基本一致' };
  return { key: 'high', label: '分歧较大' };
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

  const models = MODELS.filter((model) => CONSENSUS_MODELS.includes(model.key) && STATE.analysis[model.key]);
  const coverageByKey = new Map((data.models || []).map((item) => [item.key, item.coverage]));

  const head = models.map((model) => {
    const coverage = coverageByKey.get(model.key);
    return `<th scope="col"><span>${esc(model.label)}</span><small>${coverage ? `至 ${esc(monthDay(coverage.last))}` : '无数据'}</small></th>`;
  }).join('');

  const rows = dates.map((date) => {
    const cells = models.map((model) => {
      const day = STATE.analysis[model.key].days.get(date);
      const coverage = coverageByKey.get(model.key);
      if (!day || (coverage && date > coverage.last)) {
        const title = coverage ? `该模式仅覆盖至 ${coverage.last}` : '无数据';
        return `<td class="ms-cell ms-na" title="${esc(title)}">—</td>`;
      }
      const gust = day.gustMax != null ? Math.round(day.gustMax) : null;
      const vis = day.visMin != null ? day.visMin.toFixed(1) : null;
      const cloud = day.cloudMean != null ? Math.round(day.cloudMean) : null;
      const base = day.baseMin != null ? Math.round(day.baseMin) : null;
      const bad = (gust != null && gust > 40) || (vis != null && Number(vis) < 5);
      return `<td class="ms-cell ${bad ? 'ms-bad' : ''}"><b>${gust ?? '—'}</b><span>${vis ?? '—'}</span><em>云 ${cloud ?? '—'}%</em><em>云底 ${base ?? '—'}m</em></td>`;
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
      <span class="badge rk-na">单元格：最大阵风 km/h / 最低能见度 km / 平均云量 % / 最低云底 m</span>
    </div>
    <p class="ms-note">取各日 ${AIRSHOW_HOUR_START}–${AIRSHOW_HOUR_END} 时（航展时段 ${AIRSHOW_TIME_LABEL}）；混合为 Open-Meteo best_match，共识为 5 个显式模式的逐时共识（云量取偏保守分位）。右列「分歧」按各模式阵风、能见度、云量与云底极差评定，分歧越大越应降低置信度。</p>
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
  const names = { VMMC: '澳门国际机场', VHHH: '香港国际机场', ZGSZ: '深圳宝安机场' };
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
      .map((cloud) => `${cloud.cover} ${cloud.base != null ? Math.round(cloud.base) : '—'}ft`)
      .join(' / ') || '—';
    const wind = metar?.wdir != null
      ? `${String(Math.round(metar.wdir)).padStart(3, '0')}° ${metar.wspd ?? '—'} kt`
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
        <div><span>云</span><strong>${esc(clouds)}</strong></div>
        <div><span>温度 / 露点</span><strong>${esc(metar?.temp ?? '—')} / ${esc(metar?.dewp ?? '—')} °C</strong></div>
      </div>
      ${taf ? `<details class="taf"><summary>TAF 预报</summary><pre>${esc(taf.rawTAF || '')}</pre></details>` : ''}
      ${metar ? `<details class="raw"><summary>原始 METAR</summary><pre>${esc(metar.rawOb || '')}</pre></details>` : ''}
    </article>`;
  }).join('');

  el.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="eyebrow">METAR · 周边航空系统 · 实况与预报</div>
        <h2>区域机场 METAR / TAF</h2>
      </div>
      <span class="badge rk-na">ZGSD 本场不公开 METAR/TAF</span>
    </div>
    <p class="aviation-note">珠海金湾（ZGSD）不发布公开 METAR/TAF；下表用澳门 VMMC、香港 VHHH、深圳 ZGSZ 的航空实况与预报作区域参考，本场分析以上方数值预报为准。</p>
    <div class="metar-grid-list">${cards || '<p class="empty">暂无周边机场实况。</p>'}</div>
  `;
}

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
        <div class="eyebrow">AI OPS · 模型综合解读 · 规则核算之上</div>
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
          <p>下方规则研判仍正常显示；稍后刷新或检查 AI 配置即可恢复。</p>
        </div>`;
      return;
    }
    return;
  }

  if (ai.enabled === false) {
    el.innerHTML = `${aiHeader(ai, '未启用')}
      <div class="ai-disabled">
        <p>未检测到 AI 凭据，当前仅展示规则研判。</p>
        <p>在服务端配置 <code>AI_BASE_URL</code>、<code>AI_API_KEY</code> 与 <code>AI_MODEL</code> 后重启服务即可启用 AI 解读。</p>
      </div>`;
    return;
  }

  if (ai.pending) {
    el.innerHTML = `${aiHeader(ai, ai.generating ? '生成中' : '等待定时更新')}
      <div class="ai-disabled">
        <p>${ai.generating ? 'AI 研判正在按定时任务生成，完成后会自动显示。' : 'AI 研判将在下一次定时更新时生成，也可点击右上角「立即刷新」手动更新。'}</p>
        <p>刷新页面不会触发重新分析；规则研判不受影响。</p>
      </div>`;
    return;
  }

  if (!ai.summary && !Array.isArray(ai.days)) {
    el.innerHTML = `${aiHeader(ai, '不可用')}
      <div class="ai-error">
        <p>AI 研判暂不可用：${esc(ai.error || 'AI 返回内容为空')}</p>
        <p>下方规则研判仍正常显示；稍后刷新即可重试。</p>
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
    <p class="ai-disclaimer">AI 生成内容仅供参考；放行与表演安排以实况观测、现场气象保障和官方决定为准。</p>
  `;
}

function renderFooter() {
  const el = $('#footer');
  const data = STATE.data;
  if (!el || !data) return;

  const warnings = Array.isArray(data.warnings) ? data.warnings : [];
  el.innerHTML = `
    <div class="src">
      <strong>数据来源</strong>
      <p>金湾本场：Open-Meteo 多模式数值预报（共识 / 混合 / ECMWF / GFS / MET Norway / UKMO / CMA），覆盖 ${esc(data.window.start)} 至 ${esc(data.window.end)}。</p>
      <p>区域航空实况与预报：AviationWeather.gov（METAR / TAF，澳门 VMMC、香港 VHHH、深圳 ZGSZ）；7Timer! 作为第三方参考。</p>
      <p>各模式覆盖面不同（CMA、UKMO 时效较短），超出覆盖日期不参与结论；多源一致性见上方核对表。</p>
      <p>珠海关场 ZGSD 不公开 METAR/TAF；本场云底由温度露点差估算，仅供观展与保障参考，不作为飞行依据。</p>
      ${warnings.length ? `<p class="warn">数据提示：${warnings.map((item) => esc(item)).join('；')}</p>` : ''}
    </div>
    <div class="src">
      <strong>更新机制</strong>
      <p>服务端按整点 / 半点每 30 分钟定时更新天气与 AI；刷新页面只读取当前快照，不会触发重新分析；手动刷新按钮会立即更新。最后成功更新：${STATE.lastUpdate ? esc(formatDateTime(STATE.lastUpdate)) : '—'}。</p>
      <p>逐时适配分由内置规则引擎计算，并按特技、通场/编队、非特技三档阈值分别评估；综合标准兼顾三类科目。「AI 综合研判」由外部大模型基于同一批数据生成，用于解读与建议。两者均不替代实况观测、现场气象保障与官方安排。</p>
    </div>
    <div class="stamp">
      <b>REFERENCE ONLY</b>
      <span>非飞行运行依据 · NOT FOR FLIGHT OPS</span>
    </div>
  `;
}

/* ---------- states ---------- */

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
  if (strip) strip.innerHTML = '<div class="loading-strip">正在获取金湾本场预报与周边机场实况…</div>';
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
  const retry = $('#retryBtn');
  if (retry) retry.addEventListener('click', () => load(true));
}

function renderFileProtocolNotice() {
  const verdict = $('#verdictMain');
  if (!verdict) return;
  verdict.innerHTML = `<div class="error">
    <h2>请通过本地服务打开</h2>
    <p>该页面需要实时读取天气数据，直接双击文件无法获取。请在项目目录运行 <code>node server.mjs</code>，然后访问 <code>http://localhost:8787</code>。</p>
  </div>`;
}

/* ---------- visits & guestbook ---------- */

function fmtCount(value) {
  return Number(value || 0).toLocaleString('zh-CN');
}

function fmtMessageTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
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

function pickDefaultDate(data, dates) {
  const today = shanghaiNow().date;
  if (dates.includes(today)) return today;
  if (dates.length && today > dates[dates.length - 1]) return dates[dates.length - 1];
  if (dates.includes(AIRSHOW_START)) return AIRSHOW_START;
  return dates[0];
}

function buildAnalyses() {
  STATE.analysis = {};
  const consensus = buildConsensusForecast(STATE.data?.forecast);
  if (consensus) STATE.analysis.consensus = analyzeModel(consensus, STATE.profile);
  for (const model of MODELS) {
    if (model.key === 'consensus') continue;
    const forecast = STATE.data?.forecast?.[model.key];
    if (forecast) STATE.analysis[model.key] = analyzeModel(forecast, STATE.profile);
  }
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
    STATE.selectedDate = pickDefaultDate(data, dates);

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
  const refreshButton = $('#refreshBtn');
  if (refreshButton) {
    refreshButton.addEventListener('click', () => {
      load(true).then(() => loadAI(true));
    });
  }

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
