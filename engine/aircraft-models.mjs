import {
  AIRSHOW_HOUR_END,
  AIRSHOW_HOUR_START,
  clamp,
  extractShowWindowMetrics,
  parseHourlySeries,
  round,
} from './meteo.mjs';
import { getScheduleForDate } from './schedule.mjs';
import { applyNowcastCalibration } from './nowcast.mjs';
import { CONSENSUS_MODEL_KEYS, buildWeightedConsensus } from './consensus.mjs';

export const RISK_LOW = { key: 'low', label: '低', suit: '适宜' };
export const RISK_FAIR = { key: 'fair', label: '较低', suit: '基本适宜' };
export const RISK_MID = { key: 'mid', label: '中', suit: '部分受限' };
export const RISK_HIGH = { key: 'high', label: '较高', suit: '明显受限' };
export const RISK_SEVERE = { key: 'severe', label: '高', suit: '不宜' };

export const SHOW_LEVELS = [
  { key: 'green', cls: 'rk-low', label: '适飞', word: '绿', action: '按计划' },
  { key: 'yellow', cls: 'rk-fair', label: '降级/注意', word: '黄绿', action: '降级/注意窗口' },
  { key: 'orange', cls: 'rk-mid', label: '受限', word: '橙', action: '压缩/顺延' },
  { key: 'red', cls: 'rk-severe', label: '不宜', word: '红', action: '取消/改期' },
];

export const FACTOR_LABELS = {
  ts: '雷暴',
  ceiling: '低云底',
  vis: '低能见度',
  gust: '强阵风',
  wind: '强持续风',
  crosswind: '跑道侧风',
  gustSpread: '阵风突增/湍流',
  shearLow: '低空风切变',
  highWind: '高空风/切变',
  precip: '降水/湿滑',
  convection: '强对流潜势',
  taf: '区域TAF预警',
};

/**
 * 10 类专属机型影响模型
 * 每类均基于其真实气动布局、翼载荷、编队密度与飞行包线定义：
 * - hasVertical: 是否包含高空垂直特技（若为 true，自动同时评估「全套垂直方案」与「降级水平方案」）
 * - usesRunwayCrosswind: 是否受跑道 05/23 固定方位侧风约束（直升机为 false！）
 * - onCrowdMultiplier: 东南向观众线侧风等效放大系数
 * - wetCrosswindFactor / heavyWetCrosswindFactor: 湿滑跑道侧风容限折减
 * - fullEnvelope / flatEnvelope: 各因子的 { ideal, limit, abort } 连续平滑映射区间
 */
export const AIRCRAFT_MODELS = {
  heavy_jet_team: {
    id: 'heavy_jet_team',
    group: 'jet_team',
    label: '重型多机特技队',
    short: '勇士·重型队',
    aircraft: 'Su-35S / Su-30SM（6架）',
    note: '重型双发推力矢量编队；大惯性垂直机动对云底与高空风切变要求最高，地面抗侧风优于轻型机',
    importance: 1.5,
    hasVertical: true,
    usesRunwayCrosswind: true,
    onCrowdMultiplier: 1.10,
    wetCrosswindFactor: 0.84,
    heavyWetCrosswindFactor: 0.74,
    hasSmoke: true,
    hasVaporEffect: true,
    scudSensitivity: 0.18,
    fullEnvelope: {
      ceiling: { ideal: 1500, limit: 1100, abort: 780 },
      vis: { ideal: 9.5, limit: 7.5, abort: 4.5 },
      gust: { ideal: 34, limit: 44, abort: 56 },
      crosswind: { ideal: 16, limit: 22, abort: 28 },
      gustSpread: { ideal: 18, limit: 25, abort: 35 },
      shearLow: { ideal: 12, limit: 18, abort: 25 },
      highWind: { ideal: 28, limit: 38, abort: 50 }, // 925/850hPa wind or shear (kt)
      precip: { ideal: 0.2, limit: 1.2, abort: 4.0 },
    },
    flatEnvelope: {
      ceiling: { ideal: 700, limit: 500, abort: 320 },
      vis: { ideal: 6.5, limit: 5.0, abort: 3.0 },
      gust: { ideal: 38, limit: 48, abort: 58 },
      crosswind: { ideal: 16, limit: 22, abort: 28 },
      gustSpread: { ideal: 19, limit: 26, abort: 36 },
      shearLow: { ideal: 13, limit: 19, abort: 26 },
      highWind: { ideal: 36, limit: 46, abort: 60 },
      precip: { ideal: 0.3, limit: 1.8, abort: 4.5 },
    },
    thresholdSummary: '全套云底≥1500m(水平≥500m) · 能见≥7.5km(水平≥5km) · 阵风≤44 · 侧风≤22kt · 重视高空切变',
  },

  fighter_jet_team: {
    id: 'fighter_jet_team',
    group: 'jet_team',
    label: '主力战机密集特技队',
    short: '八一·歼10C',
    aircraft: '歼-10C（7架）',
    note: '7机超密集鸭式编队与剪刀交叉；对水平能见度、清晰云底和阵风差极敏感',
    importance: 1.5,
    hasVertical: true,
    usesRunwayCrosswind: true,
    onCrowdMultiplier: 1.12,
    wetCrosswindFactor: 0.82,
    heavyWetCrosswindFactor: 0.72,
    hasSmoke: true,
    hasVaporEffect: true,
    scudSensitivity: 0.18,
    fullEnvelope: {
      ceiling: { ideal: 1350, limit: 1000, abort: 700 },
      vis: { ideal: 9.5, limit: 7.5, abort: 4.5 },
      gust: { ideal: 30, limit: 40, abort: 52 },
      crosswind: { ideal: 14, limit: 19, abort: 25 },
      gustSpread: { ideal: 17, limit: 24, abort: 33 },
      shearLow: { ideal: 11, limit: 16, abort: 23 },
      highWind: { ideal: 26, limit: 35, abort: 46 },
      precip: { ideal: 0.2, limit: 1.0, abort: 3.5 },
    },
    flatEnvelope: {
      ceiling: { ideal: 620, limit: 450, abort: 280 },
      vis: { ideal: 6.5, limit: 5.0, abort: 3.0 },
      gust: { ideal: 34, limit: 44, abort: 54 },
      crosswind: { ideal: 14, limit: 19, abort: 25 },
      gustSpread: { ideal: 18, limit: 25, abort: 34 },
      shearLow: { ideal: 12, limit: 17, abort: 24 },
      highWind: { ideal: 34, limit: 44, abort: 56 },
      precip: { ideal: 0.3, limit: 1.5, abort: 4.0 },
    },
    thresholdSummary: '全套云底≥1200m(水平≥450m) · 能见≥7.5km(水平≥5km) · 阵风≤40 · 侧风≤19kt · 阵风差≤24',
  },

  trainer_jet_team: {
    id: 'trainer_jet_team',
    group: 'jet_team',
    label: '轻中型高教特技队',
    short: '骑士·L-15E',
    aircraft: 'L-15E 高教机（7架）',
    note: '轻中型双发高教机7机编队+彩烟；翼载荷与重量较小，对地面阵风、侧风与阵风差最敏感',
    importance: 1.4,
    hasVertical: true,
    usesRunwayCrosswind: true,
    onCrowdMultiplier: 1.15,
    wetCrosswindFactor: 0.80,
    heavyWetCrosswindFactor: 0.70,
    hasSmoke: true,
    hasVaporEffect: false,
    scudSensitivity: 0.70,
    tafSensitivity: 1.15,
    fullEnvelope: {
      ceiling: { ideal: 1400, limit: 1100, abort: 750 },
      vis: { ideal: 9.0, limit: 7.0, abort: 4.2 },
      gust: { ideal: 26, limit: 35, abort: 46 },
      crosswind: { ideal: 11, limit: 15, abort: 21 },
      gustSpread: { ideal: 15, limit: 21, abort: 30 },
      shearLow: { ideal: 10, limit: 15, abort: 21 },
      highWind: { ideal: 24, limit: 32, abort: 42 },
      precip: { ideal: 0.1, limit: 0.9, abort: 3.0 },
    },
    flatEnvelope: {
      ceiling: { ideal: 600, limit: 430, abort: 270 },
      vis: { ideal: 6.0, limit: 4.5, abort: 2.8 },
      gust: { ideal: 29, limit: 38, abort: 48 },
      crosswind: { ideal: 11, limit: 15, abort: 21 },
      gustSpread: { ideal: 16, limit: 22, abort: 31 },
      shearLow: { ideal: 11, limit: 16, abort: 22 },
      highWind: { ideal: 30, limit: 40, abort: 52 },
      precip: { ideal: 0.2, limit: 1.3, abort: 3.5 },
    },
    thresholdSummary: '全套云底≥1100m(水平≥430m) · 能见≥7km · 阵风≤35 · 侧风≤15kt(极敏感) · 彩烟易散',
  },

  solo_fighter_af: {
    id: 'solo_fighter_af',
    group: 'solo_fighter',
    label: '空军单/双机特技',
    short: '空军战机',
    aircraft: '高性能军机（单/双机）',
    note: '无大型多机编队视觉束缚，能见度门槛宽于表演队；大过载垂直拉升受云底与切变约束',
    importance: 1.2,
    hasVertical: true,
    usesRunwayCrosswind: true,
    onCrowdMultiplier: 1.08,
    wetCrosswindFactor: 0.82,
    heavyWetCrosswindFactor: 0.72,
    hasSmoke: false,
    hasVaporEffect: true,
    scudSensitivity: 0.55,
    tafSensitivity: 1.15,
    fullEnvelope: {
      ceiling: { ideal: 1300, limit: 1000, abort: 650 },
      vis: { ideal: 7.5, limit: 5.5, abort: 3.2 },
      gust: { ideal: 35, limit: 45, abort: 58 },
      crosswind: { ideal: 16, limit: 21, abort: 27 },
      gustSpread: { ideal: 18, limit: 25, abort: 35 },
      shearLow: { ideal: 12, limit: 18, abort: 25 },
      highWind: { ideal: 28, limit: 38, abort: 50 },
      precip: { ideal: 0.3, limit: 1.5, abort: 4.5 },
    },
    flatEnvelope: {
      ceiling: { ideal: 550, limit: 400, abort: 240 },
      vis: { ideal: 5.0, limit: 3.5, abort: 2.0 },
      gust: { ideal: 38, limit: 49, abort: 62 },
      crosswind: { ideal: 16, limit: 21, abort: 27 },
      gustSpread: { ideal: 19, limit: 27, abort: 37 },
      shearLow: { ideal: 13, limit: 20, abort: 27 },
      highWind: { ideal: 36, limit: 48, abort: 62 },
      precip: { ideal: 0.5, limit: 2.5, abort: 5.5 },
    },
    thresholdSummary: '全套云底≥1000m(通场≥400m) · 能见≥5.5km(通场≥3.5km) · 阵风≤45 · 侧风≤21kt',
  },

  naval_fighter: {
    id: 'naval_fighter',
    group: 'solo_fighter',
    label: '海军舰载战机',
    short: '海军战机',
    aircraft: '舰载战机（如歼-15T/D）',
    note: '舰载强化机体与起落架，抗强阵风与大侧风能力显著优于陆基轻型机',
    importance: 1.2,
    hasVertical: true,
    usesRunwayCrosswind: true,
    onCrowdMultiplier: 1.06,
    wetCrosswindFactor: 0.85,
    heavyWetCrosswindFactor: 0.76,
    hasSmoke: false,
    hasVaporEffect: true,
    scudSensitivity: 0.55,
    tafSensitivity: 1.15,
    fullEnvelope: {
      ceiling: { ideal: 1300, limit: 1000, abort: 650 },
      vis: { ideal: 7.5, limit: 5.5, abort: 3.2 },
      gust: { ideal: 40, limit: 52, abort: 65 },
      crosswind: { ideal: 18, limit: 24, abort: 31 },
      gustSpread: { ideal: 19, limit: 27, abort: 37 },
      shearLow: { ideal: 13, limit: 19, abort: 27 },
      highWind: { ideal: 30, limit: 40, abort: 52 },
      precip: { ideal: 0.4, limit: 2.0, abort: 5.0 },
    },
    flatEnvelope: {
      ceiling: { ideal: 550, limit: 400, abort: 240 },
      vis: { ideal: 5.0, limit: 3.5, abort: 2.0 },
      gust: { ideal: 44, limit: 56, abort: 68 },
      crosswind: { ideal: 18, limit: 24, abort: 31 },
      gustSpread: { ideal: 20, limit: 28, abort: 38 },
      shearLow: { ideal: 14, limit: 21, abort: 29 },
      highWind: { ideal: 38, limit: 50, abort: 65 },
      precip: { ideal: 0.6, limit: 3.0, abort: 6.5 },
    },
    thresholdSummary: '全套云底≥1000m(通场≥400m) · 能见≥5.5km · 阵风≤52 · 侧风≤24kt(舰载抗风强)',
  },

  naval_mixed_formation: {
    id: 'naval_mixed_formation',
    group: 'transport_special',
    label: '海军混合编队',
    short: '海军混编',
    aircraft: '异型机混合编队（5架）',
    note: '异型机速度包线协同编队通场，不做高空垂直筋斗；核心受限项为能见度、阵风平稳度与降水视界',
    importance: 1.0,
    hasVertical: false,
    usesRunwayCrosswind: true,
    onCrowdMultiplier: 1.08,
    wetCrosswindFactor: 0.84,
    heavyWetCrosswindFactor: 0.74,
    hasSmoke: false,
    hasVaporEffect: false,
    scudSensitivity: 0.55,
    tafSensitivity: 1.15,
    flatEnvelope: {
      ceiling: { ideal: 600, limit: 450, abort: 240 },
      vis: { ideal: 6.5, limit: 5.0, abort: 2.5 },
      gust: { ideal: 34, limit: 44, abort: 56 },
      crosswind: { ideal: 15, limit: 20, abort: 26 },
      gustSpread: { ideal: 16, limit: 23, abort: 32 },
      shearLow: { ideal: 11, limit: 16, abort: 23 },
      highWind: { ideal: 38, limit: 50, abort: 65 },
      precip: { ideal: 0.3, limit: 1.5, abort: 4.5 },
    },
    thresholdSummary: '云底≥450m · 能见≥5km · 阵风≤44 · 侧风≤20kt · 阵风差≤23(编队稳态)',
  },

  heli_formation: {
    id: 'heli_formation',
    group: 'helicopter',
    label: '直升机旋翼编队',
    short: '直升机',
    aircraft: '海军/陆军旋翼编队（4–5架）',
    note: '50–300m 超低空悬停与机动，可迎风起降不受跑道 05/23 侧风限；高度敏感于阵风突增、低空切变与海雾低能见度',
    importance: 1.1,
    hasVertical: false,
    usesRunwayCrosswind: false, // 关键修正：直升机不受固定跑道方位角侧风限制！
    onCrowdMultiplier: 1.0,
    wetCrosswindFactor: 1.0,
    heavyWetCrosswindFactor: 1.0,
    hasSmoke: false,
    hasVaporEffect: false,
    scudSensitivity: 0.55,
    tafSensitivity: 1.15,
    flatEnvelope: {
      ceiling: { ideal: 320, limit: 220, abort: 120 },
      vis: { ideal: 5.5, limit: 4.0, abort: 1.8 },
      wind: { ideal: 28, limit: 38, abort: 50 }, // 全向持续风
      gust: { ideal: 36, limit: 48, abort: 60 },
      gustSpread: { ideal: 15, limit: 21, abort: 30 }, // 悬停/编队极怕阵风突变
      shearLow: { ideal: 9, limit: 14, abort: 20 }, // 10m->80m 低空风切变极敏感
      precip: { ideal: 0.4, limit: 2.2, abort: 6.0 },
    },
    thresholdSummary: '云底≥220m · 能见≥4km · 全向风≤38/阵风≤48 · 阵风差≤21 · 无跑道侧风限',
  },

  amphibious_heavy: {
    id: 'amphibious_heavy',
    group: 'transport_special',
    label: 'AG600 水陆两栖',
    short: 'AG600',
    aircraft: '航空工业 AG600“鲲龙”',
    note: '四发大展弦比上单翼+高大船体机身，侧风受风面积大，抗侧风明显弱于常规客机；低空通场/模拟投水',
    importance: 1.0,
    hasVertical: false,
    usesRunwayCrosswind: true,
    onCrowdMultiplier: 1.10,
    wetCrosswindFactor: 0.84,
    heavyWetCrosswindFactor: 0.74,
    hasSmoke: false,
    hasVaporEffect: false,
    scudSensitivity: 0.55,
    tafSensitivity: 1.15,
    flatEnvelope: {
      ceiling: { ideal: 500, limit: 350, abort: 180 },
      vis: { ideal: 6.0, limit: 4.5, abort: 2.0 },
      gust: { ideal: 36, limit: 46, abort: 58 },
      crosswind: { ideal: 13, limit: 18, abort: 24 }, // 船体大侧面积导致侧风敏感
      gustSpread: { ideal: 17, limit: 24, abort: 34 },
      shearLow: { ideal: 11, limit: 17, abort: 24 },
      precip: { ideal: 0.5, limit: 2.5, abort: 6.0 },
    },
    thresholdSummary: '云底≥350m · 能见≥4.5km · 阵风≤46 · 侧风≤18kt(船体侧面积大)',
  },

  regional_jet: {
    id: 'regional_jet',
    group: 'transport_special',
    label: 'C909 喷气支线客机',
    short: 'C909',
    aircraft: '中国商飞 C909',
    note: '民航适航级双发喷气客机，高翼载荷抗风抗阵风能力强；大仰角起飞与低空水平通场',
    importance: 0.9,
    hasVertical: false,
    usesRunwayCrosswind: true,
    onCrowdMultiplier: 1.04,
    wetCrosswindFactor: 0.80,
    heavyWetCrosswindFactor: 0.70,
    hasSmoke: false,
    hasVaporEffect: false,
    scudSensitivity: 0.55,
    tafSensitivity: 1.15,
    flatEnvelope: {
      ceiling: { ideal: 420, limit: 300, abort: 140 },
      vis: { ideal: 5.0, limit: 3.5, abort: 1.5 },
      gust: { ideal: 45, limit: 58, abort: 72 },
      crosswind: { ideal: 19, limit: 26, abort: 33 },
      gustSpread: { ideal: 20, limit: 28, abort: 38 },
      shearLow: { ideal: 14, limit: 20, abort: 28 },
      precip: { ideal: 0.8, limit: 3.5, abort: 8.0 },
    },
    thresholdSummary: '云底≥300m · 能见≥3.5km · 阵风≤58 · 侧风≤26kt(民航级强抗风)',
  },

  turboprop_sar: {
    id: 'turboprop_sar',
    group: 'transport_special',
    label: '新舟60 涡桨搜救机',
    short: '新舟60',
    aircraft: '航空工业新舟60搜救机',
    note: '双发上单翼低速涡桨，翼载荷低于喷气客机，低速通场与盘旋对阵风和侧风的敏感度高于 C909',
    importance: 0.9,
    hasVertical: false,
    usesRunwayCrosswind: true,
    onCrowdMultiplier: 1.08,
    wetCrosswindFactor: 0.82,
    heavyWetCrosswindFactor: 0.72,
    hasSmoke: false,
    hasVaporEffect: false,
    scudSensitivity: 0.55,
    tafSensitivity: 1.15,
    flatEnvelope: {
      ceiling: { ideal: 420, limit: 300, abort: 150 },
      vis: { ideal: 5.5, limit: 4.0, abort: 1.8 },
      gust: { ideal: 35, limit: 46, abort: 58 },
      crosswind: { ideal: 15, limit: 20, abort: 26 },
      gustSpread: { ideal: 17, limit: 24, abort: 34 },
      shearLow: { ideal: 11, limit: 17, abort: 24 },
      precip: { ideal: 0.6, limit: 2.8, abort: 6.5 },
    },
    thresholdSummary: '云底≥300m · 能见≥4km · 阵风≤46 · 侧风≤20kt(涡桨抗风弱于C909)',
  },
};

export const AIRCRAFT_MODEL_ORDER = [
  'heavy_jet_team',
  'fighter_jet_team',
  'trainer_jet_team',
  'solo_fighter_af',
  'naval_fighter',
  'heli_formation',
  'naval_mixed_formation',
  'amphibious_heavy',
  'regional_jet',
  'turboprop_sar',
];

/**
 * 顶部视角切换器（完全与 10 类机型模型对齐，彻底消除双轨冲突）
 */
export const VIEW_PROFILES = {
  mixed: {
    key: 'mixed',
    label: '全日程综合',
    short: '综',
    note: '按当日实际表演时刻表与各机型权重综合评估，反映整体可观演成色',
    modelIds: AIRCRAFT_MODEL_ORDER,
    repModelId: 'fighter_jet_team',
  },
  jet_team: {
    key: 'jet_team',
    label: '特技表演队',
    short: '表演队',
    note: '八一(歼-10C) · 勇士(Su-35S) · 骑士(L-15E) 多机特技编队',
    modelIds: ['heavy_jet_team', 'fighter_jet_team', 'trainer_jet_team'],
    repModelId: 'fighter_jet_team',
  },
  solo_fighter: {
    key: 'solo_fighter',
    label: '单机军机',
    short: '单机',
    note: '空军高性能军机与海军舰载战机单/双机特技机动',
    modelIds: ['solo_fighter_af', 'naval_fighter'],
    repModelId: 'solo_fighter_af',
  },
  helicopter: {
    key: 'helicopter',
    label: '直升机编队',
    short: '直升机',
    note: '海军/陆军旋翼编队低空悬停与机动（无跑道侧风限，重全向风/切变/能见度）',
    modelIds: ['heli_formation'],
    repModelId: 'heli_formation',
  },
  transport_special: {
    key: 'transport_special',
    label: '大型/特种机',
    short: '大/特种',
    note: 'AG600 · C909 · 新舟60 · 海军混合编队等通场与展示',
    modelIds: ['naval_mixed_formation', 'amphibious_heavy', 'regional_jet', 'turboprop_sar'],
    repModelId: 'amphibious_heavy',
  },
};

export const VIEW_PROFILE_LIST = [
  VIEW_PROFILES.mixed,
  VIEW_PROFILES.jet_team,
  VIEW_PROFILES.solo_fighter,
  VIEW_PROFILES.helicopter,
  VIEW_PROFILES.transport_special,
];

export function riskOf(score) {
  if (score >= 85) return RISK_LOW;
  if (score >= 70) return RISK_FAIR;
  if (score >= 52) return RISK_MID;
  if (score >= 38) return RISK_HIGH;
  return RISK_SEVERE;
}

function lowLimitStress(value, band) {
  if (value == null || !band) return 0;
  const { ideal, limit, abort } = band;
  if (value >= ideal) return 0;
  if (value >= limit) {
    return ((ideal - value) / Math.max(1e-6, ideal - limit)) * 0.44;
  }
  if (value >= abort) {
    return 0.44 + ((limit - value) / Math.max(1e-6, limit - abort)) * 0.40;
  }
  return clamp(0.84 + ((abort - value) / Math.max(1e-6, abort)) * 0.16, 0.84, 1);
}

function highLimitStress(value, band) {
  if (value == null || !band) return 0;
  const { ideal, limit, abort } = band;
  if (value <= ideal) return 0;
  if (value <= limit) {
    return ((value - ideal) / Math.max(1e-6, limit - ideal)) * 0.44;
  }
  if (value <= abort) {
    return 0.44 + ((value - limit) / Math.max(1e-6, abort - limit)) * 0.40;
  }
  return clamp(0.84 + ((value - abort) / Math.max(1e-6, abort * 0.35)) * 0.16, 0.84, 1);
}

function evaluateEnvelope(metrics, model, envelope, isFullVertical) {
  const factors = [];
  const pushFactor = (key, stress, detail, valueText) => {
    const s = round(clamp(stress, 0, 1), 3);
    if (s <= 0) return;
    factors.push({
      key,
      label: FACTOR_LABELS[key] || key,
      stress: s,
      detail,
      valueText,
    });
  };

  // 1. Thunderstorm hard abort
  if ([95, 96, 99].includes(metrics.code)) {
    pushFactor('ts', 1.0, '本场预报雷暴，所有飞行展示停飞', '雷暴');
  }

  // 2. Ceiling (BKN/OVC effective ceiling) + Scattered low cloud partial penetration penalty
  if (metrics.ceilingM != null && envelope.ceiling) {
    const s = lowLimitStress(metrics.ceilingM, envelope.ceiling);
    if (s > 0) {
      pushFactor(
        'ceiling',
        s,
        `有效云底 ${Math.round(metrics.ceilingM)}m（${metrics.ceilingType || 'BKN'}，门槛 ≥${envelope.ceiling.limit}m）`,
        `${Math.round(metrics.ceilingM)}m`,
      );
    }
  } else if (isFullVertical && metrics.scatteredBaseM != null && envelope.ceiling && metrics.scatteredBaseM < envelope.ceiling.limit) {
    // SCT scattered cloud below vertical ceiling causes mild caution / penetration risk, not hard abort
    const sctStress = lowLimitStress(metrics.scatteredBaseM, envelope.ceiling) * 0.45;
    if (sctStress >= 0.15) {
      pushFactor(
        'ceiling',
        sctStress,
        `疏云底 ${Math.round(metrics.scatteredBaseM)}m（SCT，垂直机动易穿云）`,
        `SCT ${Math.round(metrics.scatteredBaseM)}m`,
      );
    }
  }

  // 2b. Sub-cloud low scud / fractus under a higher true ceiling (e.g., Dec 11: BKN 1000m+ with 150-450m scud & high humidity)
  // Heavy/fighter teams can still climb through gaps for vertical maneuvers, whereas foreign light teams (Knights)
  // and external-base naval transit flights are significantly more conservative when low scud + high moisture coexist.
  if (metrics.hasLowScud && metrics.scatteredBaseM != null && metrics.scatteredBaseM <= 450) {
    const spread = metrics.temp != null && metrics.dewp != null ? Math.max(0, metrics.temp - metrics.dewp) : null;
    const dampMul = spread != null && spread <= 2.2 ? 1.0 : 0.72;
    const scudSens = model.scudSensitivity ?? 0.20;
    const baseDepthStress = clamp((450 - metrics.scatteredBaseM) / 300, 0.25, 1.0);
    const scudStress = round(baseDepthStress * scudSens * dampMul, 3);
    if (scudStress >= 0.16) {
      pushFactor(
        'ceiling',
        scudStress,
        `底层碎云 ${Math.round(metrics.scatteredBaseM)}m + 高湿水汽（对编队/转场能见窗口有扰动）`,
        `碎云 ${Math.round(metrics.scatteredBaseM)}m`,
      );
    }
  }

  // 3. Visibility
  if (metrics.visKm != null && envelope.vis) {
    const s = lowLimitStress(metrics.visKm, envelope.vis);
    if (s > 0) {
      pushFactor(
        'vis',
        s,
        `能见度 ${metrics.visKm.toFixed(1)}km${metrics.marineFogRisk ? '(含海雾修正)' : ''}（门槛 ≥${envelope.vis.limit}km）`,
        `${metrics.visKm.toFixed(1)}km`,
      );
    }
  } else if (metrics.visKm == null) {
    pushFactor('vis', 0.46, '能见度数据缺失，保守按受限处理', '缺失');
  }

  // 4. Sustained omnidirectional wind (critical for helicopters)
  if (envelope.wind && metrics.wind != null) {
    const s = highLimitStress(metrics.wind, envelope.wind);
    if (s > 0) {
      pushFactor(
        'wind',
        s,
        `全向持续风 ${Math.round(metrics.wind)}km/h（门槛 ≤${envelope.wind.limit}km/h）`,
        `${Math.round(metrics.wind)}km/h`,
      );
    }
  }

  // 5. Wind gusts
  const gustVal = metrics.gust ?? metrics.wind;
  if (gustVal != null && envelope.gust) {
    const s = highLimitStress(gustVal, envelope.gust);
    if (s > 0) {
      pushFactor(
        'gust',
        s,
        `阵风 ${Math.round(gustVal)}km/h（门槛 ≤${envelope.gust.limit}km/h）`,
        `${Math.round(gustVal)}km/h`,
      );
    }
  }

  // 6. Runway 05/23 crosswind (ONLY for fixed-wing aircraft; NEVER for helicopters!)
  if (model.usesRunwayCrosswind && envelope.crosswind && metrics.xwGustKt != null) {
    const wetFactor = metrics.heavyWetRunway
      ? model.heavyWetCrosswindFactor
      : (metrics.wetRunway ? model.wetCrosswindFactor : 1.0);
    const onCrowdMul = metrics.onCrowdWind ? model.onCrowdMultiplier : 1.0;
    const effXw = round(metrics.xwGustKt * onCrowdMul, 1);
    const adjBand = {
      ideal: round(envelope.crosswind.ideal * wetFactor, 1),
      limit: round(envelope.crosswind.limit * wetFactor, 1),
      abort: round(envelope.crosswind.abort * wetFactor, 1),
    };
    const s = highLimitStress(effXw, adjBand);
    if (s > 0) {
      const tags = [];
      if (metrics.onCrowdWind) tags.push('向观众线');
      if (metrics.wetRunway) tags.push('湿滑折减');
      pushFactor(
        'crosswind',
        s,
        `侧风 ${metrics.xwGustKt.toFixed(0)}kt${tags.length ? `(${tags.join('+')})` : ''}，有效门槛 ≤${adjBand.limit}kt`,
        `${Math.round(metrics.xwGustKt)}kt`,
      );
    }
  }

  // 7. Gust spread (turbulence / sudden jump; gated by absolute gust intensity so light 8G16kt breezes don't false-alarm)
  if (metrics.gustSpread != null && envelope.gustSpread) {
    const absGust = gustVal ?? 0;
    const gustGate = clamp((absGust - 30) / 12, 0, 1);
    const s = highLimitStress(metrics.gustSpread, envelope.gustSpread) * gustGate;
    if (s >= 0.08) {
      pushFactor(
        'gustSpread',
        s,
        `阵风突增 +${Math.round(metrics.gustSpread)}km/h（阵风 ${Math.round(absGust)}，门槛 ≤+${envelope.gustSpread.limit}）`,
        `+${Math.round(metrics.gustSpread)}`,
      );
    }
  }

  // 8. Low-level wind shear (10m -> 80/120m)
  if (metrics.shearLowKt != null && envelope.shearLow) {
    const s = highLimitStress(metrics.shearLowKt, envelope.shearLow);
    if (s > 0) {
      pushFactor(
        'shearLow',
        s,
        `低空风切变 ${Math.round(metrics.shearLowKt)}kt（门槛 ≤${envelope.shearLow.limit}kt）`,
        `${Math.round(metrics.shearLowKt)}kt`,
      );
    }
  }

  // 9. Upper-air display wind / shear (925hPa / 850hPa, vital for vertical aerobatics)
  if (envelope.highWind) {
    const upperMetric = Math.max(
      metrics.shearDisplayKt ?? 0,
      isFullVertical ? (metrics.wind850Kt ?? 0) * 0.85 : (metrics.wind925Kt ?? 0) * 0.75,
    );
    if (upperMetric > 0) {
      const s = highLimitStress(upperMetric, envelope.highWind);
      if (s > 0) {
        pushFactor(
          'highWind',
          s,
          `表演空域高空风/切变 ${Math.round(upperMetric)}kt（门槛 ≤${envelope.highWind.limit}kt）`,
          `${Math.round(upperMetric)}kt`,
        );
      }
    }
  }

  // 10. Precipitation & convective weather codes
  if (metrics.precip != null && envelope.precip) {
    let s = highLimitStress(metrics.precip, envelope.precip);
    if ([65, 67, 82].includes(metrics.code)) s = Math.max(s, 0.72);
    else if ([63, 81].includes(metrics.code)) s = Math.max(s, 0.45);
    else if ([51, 53, 55, 61, 80].includes(metrics.code)) s = Math.max(s, 0.25);
    if (s > 0) {
      pushFactor(
        'precip',
        s,
        `降水 ${metrics.precip.toFixed(1)}mm/h（门槛 ≤${envelope.precip.limit}mm/h）`,
        `${metrics.precip.toFixed(1)}mm`,
      );
    }
  }

  // 11. Convective potential (CAPE): in humid subtropical South China, CAPE alone is only potential energy;
  // only escalate significantly when paired with active showers/convection trigger!
  if (metrics.cape != null && metrics.cape >= 1000) {
    const activeConvection = [80, 81, 82, 95, 96, 99].includes(metrics.code) || (metrics.precip ?? 0) >= 1.0;
    let convStress = 0;
    if (metrics.cape >= 1600 && activeConvection) convStress = 0.78;
    else if (metrics.cape >= 1200 && activeConvection) convStress = 0.48;
    else if (metrics.cape >= 1800) convStress = 0.35;
    else if (metrics.cape >= 1300) convStress = 0.16;
    if (convStress > 0) {
      pushFactor('convection', convStress, `对流有效位能 CAPE ${Math.round(metrics.cape)} J/kg`, `CAPE ${Math.round(metrics.cape)}`);
    }
  }

  // 12. Regional TAF alert overlay (distance-weighted: VMMC 23km near-field vs VHHH/ZGSZ 60-65km east downstream)
  const tafSens = model.tafSensitivity ?? 1.0;
  let bestTaf = null;
  for (const alert of metrics.tafAlerts || []) {
    const isNear = alert.station === 'VMMC';
    const distScale = isNear ? 0.88 : 0.48; // Prevent 60km-east VHHH/ZGSZ downstream rainband from falsely grounding Jinwan
    const tagPrefix = isNear ? 'VMMC' : '远场';
    let candidate = null;
    if (alert.type === 'ts') {
      candidate = { stress: round(clamp(0.62 * distScale * tafSens, 0, 0.95), 2), detail: alert.label, valueText: `${tagPrefix}TAF雷暴` };
    } else if (alert.type === 'heavyRain') {
      candidate = { stress: round(clamp(0.42 * distScale * tafSens, 0, 0.85), 2), detail: alert.label, valueText: `${tagPrefix}TAF强雨` };
    } else if (alert.type === 'lowCeiling' && envelope.ceiling && alert.ceilingM < envelope.ceiling.limit) {
      candidate = { stress: round(clamp(0.44 * distScale * tafSens, 0, 0.85), 2), detail: alert.label, valueText: `${tagPrefix}TAF低云` };
    } else if (alert.type === 'lowVis' && envelope.vis && alert.visKm < envelope.vis.limit) {
      candidate = { stress: round(clamp(0.44 * distScale * tafSens, 0, 0.85), 2), detail: alert.label, valueText: `${tagPrefix}TAF低能见` };
    }
    if (candidate && (!bestTaf || candidate.stress > bestTaf.stress)) bestTaf = candidate;
  }
  if (bestTaf) pushFactor('taf', bestTaf.stress, bestTaf.detail, bestTaf.valueText);

  factors.sort((a, b) => b.stress - a.stress);
  const maxStress = factors.length ? factors[0].stress : 0;

  // Compound marginal risk penalty: >=2 independent factors simultaneously in marginal/exceeded zone (>=0.34)
  const marginal = factors.filter((f) => f.stress >= 0.34);
  let compoundBoost = 0;
  if (marginal.length >= 2 && maxStress < 1) {
    const avgMarginal = marginal.reduce((sum, f) => sum + f.stress, 0) / marginal.length;
    compoundBoost = Math.min(0.28, 0.11 * (marginal.length - 1) * avgMarginal);
  }
  const risk = round(clamp(maxStress + compoundBoost, 0, 1), 3);

  return {
    risk,
    maxStress: round(maxStress, 3),
    compoundBoost: round(compoundBoost, 3),
    compoundCount: marginal.length,
    factors,
  };
}

function buildViewingNotes(metrics, model, level) {
  const notes = [];
  const spread = metrics.temp != null && metrics.dewp != null ? Math.max(0, metrics.temp - metrics.dewp) : null;
  if (metrics.hasLowScud && metrics.scatteredBaseM != null) {
    notes.push(`底层碎云 ${Math.round(metrics.scatteredBaseM)}m 多，易遮挡拍摄`);
  } else if (model.hasVertical && metrics.ceilingType === 'SCT' && metrics.scatteredBaseM != null && metrics.scatteredBaseM < 1300) {
    notes.push(`疏云 ${Math.round(metrics.scatteredBaseM)}m 易短时穿云`);
  }
  if (spread != null && spread <= 2.0 && (metrics.humidity == null || metrics.humidity >= 88)) {
    notes.push('底层水汽厚重，通透度差、出片发灰');
  }
  if (model.hasSmoke && ((metrics.wind ?? 0) >= 28 || (metrics.gust ?? 0) >= 36)) {
    notes.push('风速偏大，彩烟易散');
  }
  if (
    model.hasVaporEffect
    && level <= 1
    && metrics.humidity != null
    && metrics.humidity >= 72
    && metrics.temp != null
    && metrics.dewp != null
    && (metrics.temp - metrics.dewp) <= 5.5
  ) {
    notes.push('湿度偏高，易现脱体涡/凝结云');
  }
  if (metrics.marineFogRisk) {
    notes.push('海雾隐患，远距对比度偏低');
  }
  if (model.usesRunwayCrosswind && metrics.onCrowdWind) {
    notes.push('东南向观众风，侧偏管控严');
  }
  if (metrics.nowcastApplied) {
    notes.push('已融合实况校准');
  }
  return notes.slice(0, 3);
}

/**
 * 独立评估“观演/摄影出片质量”（0–100）：与“能否安全起飞”解耦。
 * 区分“飞了垂直科目但底层水汽重+碎云挡机、拍照很差”（如 12/11）与“开阳通透但云底偏低砍半”（如 12/08）。
 */
export function computePhotoQuality(hours) {
  if (!Array.isArray(hours) || !hours.length) {
    return { score: null, label: '无数据', reasons: [] };
  }
  let scoreSum = 0;
  let hazeHits = 0;
  let scudHits = 0;
  let overcastHits = 0;
  let rainHits = 0;
  let smokeWindHits = 0;

  for (const h of hours) {
    let s = 100;
    const vis = h.visKm;
    const spread = h.temp != null && h.dewp != null ? Math.max(0, h.temp - h.dewp) : null;
    const rh = h.humidity;
    const cloud = h.cloud;
    const lowCloud = h.lowCloud;
    const precip = h.precip ?? 0;
    const gust = h.gust ?? h.wind ?? 0;

    // 1. Visibility & atmospheric clarity (most important for telephoto airshow photography)
    if (vis != null) {
      if (vis < 3) s -= 42;
      else if (vis < 5) s -= 30;
      else if (vis < 8) s -= 18;
      else if (vis < 12) s -= 9;
      else if (vis < 16) s -= 3;
    }

    // 2. Near-surface moisture / haze (T - Td <= 2C makes long-lens shots milky gray even if vis ~8-10km!)
    if ((spread != null && spread <= 1.5) || (rh != null && rh >= 92)) {
      s -= 22;
      hazeHits += 1;
    } else if ((spread != null && spread <= 2.5) || (rh != null && rh >= 85)) {
      s -= 12;
      hazeHits += 1;
    } else if (spread != null && spread <= 3.5) {
      s -= 5;
    }

    // 3. Low scud / scattered cloud obstruction (150-450m fractus blocking aircraft)
    if (h.hasLowScud || (h.scatteredBaseM != null && h.scatteredBaseM <= 420 && (lowCloud ?? 0) >= 25)) {
      s -= 16;
      scudHits += 1;
    } else if (h.ceilingM != null && h.ceilingM <= 450) {
      s -= 10;
    }

    // 4. Sky brightness / sunlight contrast (clear/partly sunny >> solid gray overcast)
    if (cloud != null) {
      if (cloud >= 92) {
        s -= 14;
        overcastHits += 1;
      } else if (cloud >= 75) {
        s -= 8;
      } else if (cloud <= 45) {
        s += 4;
      }
    }

    // 5. Rain & strong wind dispersing display smoke
    if (precip >= 1.5) {
      s -= 24;
      rainHits += 1;
    } else if (precip >= 0.3) {
      s -= 12;
      rainHits += 1;
    } else if (precip > 0) {
      s -= 5;
    }
    if (gust >= 42) {
      s -= 10;
      smokeWindHits += 1;
    } else if (gust >= 34) {
      s -= 4;
    }

    scoreSum += clamp(Math.round(s), 0, 100);
  }

  const score = Math.round(scoreSum / hours.length);
  const label = score >= 82 ? '出片极佳'
    : score >= 68 ? '出片良好'
      : score >= 52 ? '出片一般'
        : score >= 36 ? '出片偏差'
          : '出片极差';

  const reasons = [];
  const half = Math.ceil(hours.length * 0.4);
  if (hazeHits >= half) reasons.push('底层水汽重/发灰');
  if (scudHits >= half) reasons.push('低碎云多易挡机');
  if (rainHits >= half) reasons.push('降水影响通透度');
  if (overcastHits >= Math.ceil(hours.length * 0.7)) reasons.push('全阴无阳光反差');
  if (smokeWindHits >= half) reasons.push('大风彩烟易散');

  return { score, label, reasons };
}

/**
 * 使用指定机型模型评估一组气象指标（可为单小时，也可为亚小时表演时间窗）
 */
export function evaluateMetricsForModel(metrics, modelId) {
  const model = AIRCRAFT_MODELS[modelId] || AIRCRAFT_MODELS.solo_fighter_af;
  if (!metrics) {
    return {
      modelId: model.id,
      model,
      level: null,
      score: null,
      risk: null,
      planLabel: '数据不足',
      action: '无数据',
      factors: [],
      compoundCount: 0,
      viewingNotes: [],
      fullRisk: null,
      flatRisk: null,
    };
  }

  const hasTs = [95, 96, 99].includes(metrics.code);
  const flatEval = evaluateEnvelope(metrics, model, model.flatEnvelope, false);
  const fullEval = model.hasVertical
    ? evaluateEnvelope(metrics, model, model.fullEnvelope, true)
    : flatEval;

  let level;
  let planLabel;
  let action;
  let activeFactors;
  let compoundCount;
  let effectiveRisk;

  if (model.hasVertical) {
    if (hasTs || flatEval.risk >= 0.74) {
      level = 3;
      planLabel = hasTs ? '雷暴停飞' : '水平底线超限·高概率取消';
      action = '取消/改期';
      activeFactors = flatEval.factors;
      compoundCount = flatEval.compoundCount;
      effectiveRisk = Math.max(flatEval.risk, hasTs ? 1 : 0.74);
    } else if (flatEval.risk >= 0.45) {
      level = 2;
      planLabel = '垂直取消·水平方案亦受限';
      action = '压缩/顺延';
      activeFactors = flatEval.factors;
      compoundCount = flatEval.compoundCount;
      effectiveRisk = flatEval.risk;
    } else if (fullEval.risk >= 0.45) {
      level = 1;
      planLabel = '取消垂直·改飞水平/低空方案';
      action = '改飞水平方案';
      activeFactors = fullEval.factors;
      compoundCount = fullEval.compoundCount;
      effectiveRisk = clamp(0.32 + (fullEval.risk - 0.45) * 0.25 + flatEval.risk * 0.25, 0.32, 0.50);
    } else if (fullEval.risk >= 0.30) {
      level = 1;
      planLabel = '全套基本适飞·关注边缘因子';
      action = '全套·注意窗口';
      activeFactors = fullEval.factors;
      compoundCount = fullEval.compoundCount;
      effectiveRisk = fullEval.risk;
    } else {
      level = 0;
      planLabel = '全套垂直+水平方案适飞';
      action = '全套方案';
      activeFactors = fullEval.factors;
      compoundCount = fullEval.compoundCount;
      effectiveRisk = fullEval.risk;
    }
  } else {
    activeFactors = flatEval.factors;
    compoundCount = flatEval.compoundCount;
    effectiveRisk = flatEval.risk;
    if (hasTs || flatEval.risk >= 0.74) {
      level = 3;
      planLabel = hasTs ? '雷暴停飞' : '超出安全底线·不宜飞行';
      action = '取消/改期';
    } else if (flatEval.risk >= 0.45) {
      level = 2;
      planLabel = '条件受限·建议压缩或顺延';
      action = '压缩/顺延';
    } else if (flatEval.risk >= 0.30) {
      level = 1;
      planLabel = '基本适飞·注意窗口变化';
      action = '注意窗口';
    } else {
      level = 0;
      planLabel = '条件良好·按计划执行';
      action = '按计划';
    }
  }

  // Monotonic score strictly aligned with operational level
  let score;
  if (level === 0) {
    score = Math.round(85 + (1 - clamp(effectiveRisk / 0.30, 0, 1)) * 15);
  } else if (level === 1) {
    score = Math.round(70 + (1 - clamp((effectiveRisk - 0.30) / 0.22, 0, 1)) * 14);
  } else if (level === 2) {
    score = Math.round(42 + (1 - clamp((effectiveRisk - 0.45) / 0.29, 0, 1)) * 25);
  } else {
    score = hasTs
      ? Math.min(18, Math.round((1 - clamp(effectiveRisk, 0.74, 1)) * 40))
      : Math.round((1 - clamp((effectiveRisk - 0.74) / 0.26, 0, 1)) * 37);
  }

  score = clamp(score, 0, 100);
  const viewingNotes = buildViewingNotes(metrics, model, level);

  return {
    modelId: model.id,
    model,
    level,
    score,
    risk: riskOf(score),
    riskValue: effectiveRisk,
    fullRisk: fullEval.risk,
    flatRisk: flatEval.risk,
    planLabel,
    action,
    factors: activeFactors,
    topFactors: activeFactors.slice(0, 4),
    compoundCount,
    viewingNotes,
  };
}

/**
 * 评估单小时在各个顶部视角下的适配分（用于逐小时明细表、曲线与日历聚合）
 */
export function evaluateHourAllViews(hour) {
  const perModel = {};
  for (const id of AIRCRAFT_MODEL_ORDER) {
    perModel[id] = evaluateMetricsForModel(hour, id);
  }

  const views = {};
  for (const profile of VIEW_PROFILE_LIST) {
    let wSum = 0;
    let sSum = 0;
    let worstLevel = 0;
    for (const id of profile.modelIds) {
      const res = perModel[id];
      const w = AIRCRAFT_MODELS[id].importance || 1;
      if (res.score != null) {
        sSum += res.score * w;
        wSum += w;
        if (res.level > worstLevel) worstLevel = res.level;
      }
    }
    const score = wSum > 0 ? Math.round(sSum / wSum) : 0;
    views[profile.key] = {
      score,
      risk: riskOf(score),
      worstLevel,
    };
  }

  return { perModel, views };
}

/**
 * 评估时刻表中的单个表演项目（支持亚小时时间窗插值 + 多模式一致度）
 */
export function evaluateScheduleItem(item, dayHours, allModelDayHours = null) {
  const metrics = extractShowWindowMetrics(dayHours, item.startMin, item.endMin);
  const res = evaluateMetricsForModel(metrics, item.modelId);

  let agreement = null;
  if (allModelDayHours && Object.keys(allModelDayHours).length >= 2) {
    const modelLevels = [];
    for (const [mKey, mHours] of Object.entries(allModelDayHours)) {
      if (!Array.isArray(mHours) || !mHours.length) continue;
      const mMetrics = extractShowWindowMetrics(mHours, item.startMin, item.endMin);
      const mRes = evaluateMetricsForModel(mMetrics, item.modelId);
      if (mRes.level != null) modelLevels.push({ key: mKey, level: mRes.level, score: mRes.score });
    }
    if (modelLevels.length >= 2) {
      const flyableCount = modelLevels.filter((m) => m.level <= 1).length;
      const fullCount = modelLevels.filter((m) => m.level === 0).length;
      const scores = modelLevels.map((m) => m.score);
      const spread = Math.max(...scores) - Math.min(...scores);
      const confidence = modelLevels.length < 3 ? '低' : spread <= 12 ? '高' : spread <= 24 ? '中' : '低';
      agreement = {
        total: modelLevels.length,
        flyableCount,
        fullCount,
        spread,
        confidence,
        text: res.level === 0
          ? `${fullCount}/${modelLevels.length} 模式支持全套`
          : `${flyableCount}/${modelLevels.length} 模式可飞`,
      };
    }
  }

  const condParts = [];
  if (metrics?.ceilingM != null) condParts.push(`云底 ${Math.round(metrics.ceilingM)}m(${metrics.ceilingType})`);
  else if (metrics?.scatteredBaseM != null) condParts.push(`疏云 ${Math.round(metrics.scatteredBaseM)}m`);
  else condParts.push('无低云底');
  if (metrics?.visKm != null) condParts.push(`能见 ${metrics.visKm.toFixed(1)}km`);
  if (metrics?.gust != null) {
    const sp = metrics.gustSpread != null && metrics.gustSpread >= 8 ? `(+${Math.round(metrics.gustSpread)})` : '';
    condParts.push(`阵风 ${Math.round(metrics.gust)}${sp}`);
  }
  if (res.model.usesRunwayCrosswind && metrics?.xwGustKt != null) {
    condParts.push(`侧风 ${Math.round(metrics.xwGustKt)}kt${metrics.onCrowdWind ? '↗观' : ''}`);
  } else if (!res.model.usesRunwayCrosswind && metrics?.wind != null) {
    condParts.push(`全向风 ${Math.round(metrics.wind)}`);
  }
  if (metrics?.shearLowKt != null && metrics.shearLowKt >= 10) {
    condParts.push(`切变 ${Math.round(metrics.shearLowKt)}kt`);
  }

  const why = res.topFactors.length
    ? res.topFactors.slice(0, 3).map((f) => `${f.label} ${f.valueText}`).join(' · ')
      + (res.compoundCount >= 2 ? `（${res.compoundCount}项复合压线）` : '')
    : (res.level == null ? '无数据' : '各项均在安全裕度内');

  return {
    item,
    metrics,
    ...res,
    agreement,
    cond: condParts.join(' · ') || '—',
    why,
  };
}

/**
 * 基于真实表演时刻表与 10 类机型模型综合评估整日状况
 */
export function evaluateDayComprehensive(date, dayHours, viewKey = 'mixed', allModelDayHours = null) {
  const sched = getScheduleForDate(date);
  const items = sched?.items || [];

  // Filter hours to actual display window if schedule exists, else default 10-15h
  let displayHours;
  if (items.length) {
    const sMin = Math.min(...items.map((it) => it.startMin));
    const eMin = Math.max(...items.map((it) => it.endMin));
    displayHours = dayHours.filter((h) => h.hour * 60 < eMin && (h.hour + 1) * 60 > sMin);
  } else {
    displayHours = dayHours.filter((h) => h.hour >= AIRSHOW_HOUR_START && h.hour <= AIRSHOW_HOUR_END);
  }
  if (!displayHours.length) displayHours = dayHours;

  const itemEvals = items.map((item) => evaluateScheduleItem(item, dayHours, allModelDayHours));

  // Compute per-model category summary ONLY for models appearing in this day's schedule (or all 10 on non-show days)
  const activeModelIds = items.length
    ? AIRCRAFT_MODEL_ORDER.filter((id) => items.some((it) => it.modelId === id))
    : AIRCRAFT_MODEL_ORDER;

  const modelSummaries = {};
  for (const id of activeModelIds) {
    const model = AIRCRAFT_MODELS[id];
    const hourEvals = displayHours.map((h) => ({
      hour: h.hour,
      eval: h.perModel?.[id] || evaluateMetricsForModel(h, id),
    }));
    const valid = hourEvals.filter((e) => e.eval.level != null);
    if (!valid.length) {
      modelSummaries[id] = { model, level: null, score: null, bestHour: null, flyable: 0, total: 0, reasons: [] };
      continue;
    }
    const best = valid.reduce((a, b) => (b.eval.score > a.eval.score ? b : a));
    const worst = valid.reduce((a, b) => (b.eval.score < a.eval.score ? b : a));
    const flyable = valid.filter((e) => e.eval.level <= 1).length;
    const matchingItems = itemEvals.filter((ev) => ev.modelId === id && ev.level != null);
    const repScore = matchingItems.length
      ? Math.round(matchingItems.reduce((sum, ev) => sum + ev.score, 0) / matchingItems.length)
      : Math.round(valid.reduce((sum, e) => sum + e.eval.score, 0) / valid.length);
    const repLevel = matchingItems.length
      ? Math.max(...matchingItems.map((ev) => ev.level))
      : best.eval.level;

    modelSummaries[id] = {
      model,
      level: repLevel,
      score: repScore,
      risk: riskOf(repScore),
      bestHour: best.hour,
      bestScore: best.eval.score,
      worstHour: worst.hour,
      flyable,
      total: valid.length,
      planLabel: matchingItems.length ? matchingItems[0].planLabel : best.eval.planLabel,
      reasons: (matchingItems[0]?.topFactors || best.eval.topFactors || []).slice(0, 2).map((f) => `${f.label} ${f.valueText}`),
    };
  }

  // Compute day score according to viewKey using schedule-weighted aggregation (fixes Math.max optimism!)
  const viewProfile = VIEW_PROFILES[viewKey] || VIEW_PROFILES.mixed;
  let score;
  const relevantItems = itemEvals.filter(
    (ev) => ev.score != null && (viewKey === 'mixed' || viewProfile.modelIds.includes(ev.modelId)),
  );

  if (relevantItems.length) {
    let wSum = 0;
    let sSum = 0;
    for (const ev of relevantItems) {
      const w = (ev.item.duration / 15) * (ev.model.importance || 1);
      sSum += ev.score * w;
      wSum += w;
    }
    const avgWeighted = sSum / Math.max(1e-6, wSum);
    const sortedScores = relevantItems.map((e) => e.score).sort((a, b) => a - b);
    const p25 = sortedScores[Math.floor((sortedScores.length - 1) * 0.25)];
    score = Math.round(avgWeighted * 0.78 + p25 * 0.22);
  } else {
    const hScores = displayHours.map((h) => h.views?.[viewKey]?.score ?? 0);
    const avg = hScores.length ? hScores.reduce((a, b) => a + b, 0) / hScores.length : 0;
    const sorted = [...hScores].sort((a, b) => a - b);
    const p25 = sorted.length ? sorted[Math.floor((sorted.length - 1) * 0.25)] : 0;
    score = Math.round(avg * 0.72 + p25 * 0.28);
  }

  const tsHours = displayHours.filter((h) => [95, 96, 99].includes(h.code)).length;
  let risk = riskOf(score);
  if (tsHours >= 2) {
    risk = RISK_SEVERE;
    score = Math.min(score, 32);
  } else if (tsHours > 0 && !['high', 'severe'].includes(risk.key)) {
    risk = RISK_HIGH;
    score = Math.min(score, 48);
  }

  // Aggregate factor counts across relevant items or display hours
  const factorScoreTotals = { ceiling: 0, vis: 0, gust: 0, crosswind: 0, gustSpread: 0, shearLow: 0, precip: 0, ts: 0 };
  const factorHours = { ceiling: 0, vis: 0, gust: 0, crosswind: 0, gustSpread: 0, shearLow: 0, precip: 0, ts: tsHours };

  const repModel = AIRCRAFT_MODELS[viewProfile.repModelId];
  const repEnv = repModel.fullEnvelope || repModel.flatEnvelope;
  for (const h of displayHours) {
    if (h.ceilingM != null && repEnv.ceiling && h.ceilingM < repEnv.ceiling.limit) factorHours.ceiling += 1;
    if (h.visKm != null && repEnv.vis && h.visKm < repEnv.vis.limit) factorHours.vis += 1;
    if ((h.gust ?? h.wind) != null && repEnv.gust && (h.gust ?? h.wind) > repEnv.gust.limit) factorHours.gust += 1;
    if (repModel.usesRunwayCrosswind && h.cw?.xwGustKt != null && repEnv.crosswind && h.cw.xwGustKt > repEnv.crosswind.limit) {
      factorHours.crosswind += 1;
    }
    if (h.gustSpread != null && repEnv.gustSpread && h.gustSpread > repEnv.gustSpread.limit) factorHours.gustSpread += 1;
    if (h.shearLowKt != null && repEnv.shearLow && h.shearLowKt > repEnv.shearLow.limit) factorHours.shearLow += 1;
    if ((h.precip ?? 0) >= (repEnv.precip?.limit ?? 1.5)) factorHours.precip += 1;
  }

  for (const ev of (relevantItems.length ? relevantItems : displayHours.map((h) => h.perModel?.[viewProfile.repModelId]).filter(Boolean))) {
    for (const f of ev.factors || []) {
      const k = f.key === 'wind' ? 'gust' : (f.key === 'highWind' ? 'shearLow' : f.key);
      if (factorScoreTotals[k] != null) factorScoreTotals[k] += f.stress;
    }
  }

  let dominant = null;
  if (tsHours > 0) dominant = 'ts';
  else {
    let bestVal = 0.25;
    for (const [k, v] of Object.entries(factorScoreTotals)) {
      if (v > bestVal) {
        bestVal = v;
        dominant = k;
      }
    }
  }

  // Group breakdown for quick cards
  const groupBreakdown = ['jet_team', 'solo_fighter', 'helicopter', 'transport_special'].map((gKey) => {
    const prof = VIEW_PROFILES[gKey];
    const gItems = itemEvals.filter((e) => prof.modelIds.includes(e.modelId) && e.score != null);
    const gScore = gItems.length
      ? Math.round(gItems.reduce((sum, e) => sum + e.score, 0) / gItems.length)
      : Math.round(displayHours.reduce((sum, h) => sum + (h.views?.[gKey]?.score ?? 0), 0) / Math.max(1, displayHours.length));
    return { key: gKey, label: prof.label, short: prof.short, score: gScore, risk: riskOf(gScore) };
  });

  // Best 2-hour window
  let bestWindow = null;
  for (let start = AIRSHOW_HOUR_START; start < AIRSHOW_HOUR_END; start += 1) {
    const win = dayHours.filter((h) => h.hour >= start && h.hour <= start + 1);
    if (!win.length) continue;
    const wScore = Math.round(win.reduce((sum, h) => sum + (h.views?.[viewKey]?.score ?? 0), 0) / win.length);
    if (!bestWindow || wScore > bestWindow.score) bestWindow = { start, end: start + 1, score: wScore };
  }

  const collect = (fn) => displayHours.map(fn).filter((v) => v != null);
  const bases = collect((h) => h.ceilingM);
  const viss = collect((h) => h.visKm);
  const gusts = collect((h) => h.gust ?? h.wind);
  const xws = collect((h) => h.cw?.xwGustKt);
  const shears = collect((h) => h.shearLowKt);
  const clouds = collect((h) => h.cloud);

  const levelCounts = [0, 0, 0, 0];
  for (const ev of itemEvals) {
    if (ev.level != null) levelCounts[ev.level] += 1;
  }

  // Overall schedule operational grade
  let overallLevel = 0;
  let overallText = '';
  if (!itemEvals.length) {
    overallLevel = score >= 85 ? 0 : score >= 70 ? 1 : score >= 45 ? 2 : 3;
    overallText = score >= 85
      ? '各项气象条件良好，适合开展全套飞行展示。'
      : score >= 70
        ? '整体基本适飞，高空垂直科目注意云底与阵风波动。'
        : score >= 45
          ? '气象条件受限，建议压缩高敏感特技或顺延等待窗口。'
          : '气象条件不利，飞行展示取消或大幅调整风险高。';
  } else {
    const total = itemEvals.length;
    const okCount = levelCounts[0];
    const degCount = levelCounts[1];
    const restCount = levelCounts[2];
    const badCount = levelCounts[3];
    if (badCount >= Math.ceil(total * 0.5) || tsHours >= 2) {
      overallLevel = 3;
      overallText = `${badCount}/${total} 项表演触及停飞底线，建议做好取消或改期预案。`;
    } else if (okCount >= Math.ceil(total * 0.75) && restCount === 0 && badCount === 0) {
      overallLevel = 0;
      overallText = `${okCount}/${total} 项表演全套方案适飞，三大特技队与各类机型均可按计划展开。`;
    } else if (okCount + degCount >= Math.ceil(total * 0.65) && badCount === 0) {
      overallLevel = 1;
      const downgradedTeams = itemEvals
        .filter((e) => e.level === 1 && e.model.hasVertical)
        .map((e) => e.model.short);
      const uniqueTeams = [...new Set(downgradedTeams)];
      overallText = uniqueTeams.length
        ? `${okCount + degCount}/${total} 项可飞；${uniqueTeams.slice(0, 3).join('、')}建议启用水平/降级方案，直升机与常规展示机受影响较小。`
        : `${okCount + degCount}/${total} 项可飞，部分时段存在边缘气象因子，需关注窗口变化。`;
    } else {
      overallLevel = 2;
      const flyableNames = [...new Set(itemEvals.filter((e) => e.level <= 1).map((e) => e.model.short))];
      const blockedNames = [...new Set(itemEvals.filter((e) => e.level >= 2).map((e) => e.model.short))];
      overallText = `${flyableNames.length ? `${flyableNames.slice(0, 3).join('、')}等有可飞窗口；` : ''}${blockedNames.slice(0, 3).join('、')}受限或不宜，建议顺延或缩减科目。`;
    }
  }

  const photo = computePhotoQuality(displayHours);

  return {
    date,
    hours: dayHours,
    displayHours,
    score,
    risk,
    photoScore: photo.score,
    photoLabel: photo.label,
    photoReasons: photo.reasons,
    baseMin: bases.length ? Math.min(...bases) : null,
    baseMax: bases.length ? Math.max(...bases) : null,
    visMin: viss.length ? Math.min(...viss) : null,
    visMax: viss.length ? Math.max(...viss) : null,
    gustMax: gusts.length ? Math.max(...gusts) : null,
    xwMax: xws.length ? Math.max(...xws) : null,
    shearMax: shears.length ? Math.max(...shears) : null,
    precipSum: round(displayHours.reduce((sum, h) => sum + (h.precip || 0), 0), 1),
    cloudMean: clouds.length ? Math.round(clouds.reduce((a, b) => a + b, 0) / clouds.length) : null,
    tsHours,
    keyFactors: factorHours,
    dominant,
    bestWindow,
    groupBreakdown,
    itemEvals,
    activeModelIds,
    modelSummaries,
    levelCounts,
    overall: { level: overallLevel, text: overallText },
    nowcastApplied: displayHours.some((h) => h.nowcastApplied),
    tafAlerts: displayHours.flatMap((h) => h.tafAlerts || []),
  };
}

/**
 * 统一分析入口：将某个数值模式（或共识）的预报转为带物理派生、实况校准、分机型/分视角评分的完整结构
 */
export function analyzeSingleForecast(forecast, options = {}) {
  const {
    viewKey = 'mixed',
    aviation = null,
    nowIso = new Date().toISOString(),
    applyNowcast = false,
    allModelHoursByDate = null,
  } = options;

  const hours = parseHourlySeries(forecast);
  const nowcast = applyNowcast && aviation
    ? applyNowcastCalibration(hours, aviation, nowIso)
    : null;

  for (const hour of hours) {
    const evalAll = evaluateHourAllViews(hour);
    hour.perModel = evalAll.perModel;
    hour.views = evalAll.views;
    hour.score = evalAll.views[viewKey]?.score ?? evalAll.views.mixed.score;
    hour.risk = riskOf(hour.score);
  }

  const byDate = new Map();
  for (const hour of hours) {
    if (!byDate.has(hour.date)) byDate.set(hour.date, []);
    byDate.get(hour.date).push(hour);
  }

  const days = new Map();
  for (const [date, dayHours] of byDate) {
    const modelDayMap = allModelHoursByDate?.get(date) || null;
    days.set(date, evaluateDayComprehensive(date, dayHours, viewKey, modelDayMap));
  }

  return { hours, days, nowcast };
}

/**
 * 统一多模式分析入口：先解析各独立模式，再以各独立模式小时序列为交叉核对底座计算加权共识与多模式一致度
 */
export function analyzeAllModels(data, options = {}) {
  const {
    viewKey = 'mixed',
    nowIso = data?.generatedAt || new Date().toISOString(),
  } = options;

  const forecasts = data?.forecast || {};
  const aviation = data?.aviation || null;
  const results = {};

  // 1. Analyze each individual model first
  const explicitHoursByDate = new Map(); // date -> { [modelKey]: dayHours }
  for (const [key, fc] of Object.entries(forecasts)) {
    if (key === 'consensus' || !fc?.hourly) continue;
    const analyzed = analyzeSingleForecast(fc, {
      viewKey,
      aviation,
      nowIso,
      applyNowcast: key === 'best',
    });
    results[key] = analyzed;
    if (CONSENSUS_MODEL_KEYS.includes(key)) {
      for (const [date, dayObj] of analyzed.days) {
        if (!explicitHoursByDate.has(date)) explicitHoursByDate.set(date, {});
        explicitHoursByDate.get(date)[key] = dayObj.hours;
      }
    }
  }

  // 2. Build (or reuse) weighted consensus and apply VMMC/VHHH/ZGSZ nowcast calibration
  const consensusForecast = forecasts.consensus?.hourly
    ? forecasts.consensus
    : buildWeightedConsensus(forecasts);

  if (consensusForecast?.hourly) {
    results.consensus = analyzeSingleForecast(consensusForecast, {
      viewKey,
      aviation,
      nowIso,
      applyNowcast: true,
      allModelHoursByDate: explicitHoursByDate,
    });
  }

  return results;
}
