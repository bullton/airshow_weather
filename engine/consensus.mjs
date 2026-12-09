import {
  HOURLY_ALL,
  circularMeanDeg,
  deriveCeiling,
  num,
  round,
  weatherSeverity,
} from './meteo.mjs';

export const CONSENSUS_MODEL_WEIGHTS = {
  ecmwf: 0.24, // ECMWF IFS 9km (0.1°) hourly surface/cloud/vis/precip
  ukmo: 0.24,  // UK Met Office Unified Model (strong coastal low-cloud & pressure levels)
  gfs: 0.20,   // NOAA GFS Seamless (complete 975–850hPa & boundary layer)
  icon: 0.18,  // DWD ICON Seamless (independent European high-res + full pressure levels)
  cma: 0.14,   // CMA GRAPES Global (regional tuning; 3h stepped)
};

export const CONSENSUS_MODEL_KEYS = Object.keys(CONSENSUS_MODEL_WEIGHTS);
export const CONSENSUS_MIN_MODELS = 3;

export function weightedQuantile(entries, quantile = 0.5) {
  const valid = entries
    .filter((e) => typeof e.value === 'number' && Number.isFinite(e.value) && e.weight > 0)
    .sort((a, b) => a.value - b.value);
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0].value;

  const totalW = valid.reduce((sum, e) => sum + e.weight, 0);
  // Symmetric midpoint CDF: p_i = (cumW_i - w_i / 2) / totalW
  const points = [];
  let cum = 0;
  for (const item of valid) {
    const mid = (cum + item.weight * 0.5) / totalW;
    points.push({ p: mid, value: item.value });
    cum += item.weight;
  }

  if (quantile <= points[0].p) return points[0].value;
  if (quantile >= points[points.length - 1].p) return points[points.length - 1].value;

  for (let i = 1; i < points.length; i += 1) {
    if (points[i].p >= quantile) {
      const prev = points[i - 1];
      const curr = points[i];
      const span = curr.p - prev.p;
      const frac = span > 0 ? (quantile - prev.p) / span : 0;
      return prev.value + (curr.value - prev.value) * frac;
    }
  }
  return points[points.length - 1].value;
}

export function weightedSpread(entries) {
  const valid = entries.filter((e) => typeof e.value === 'number' && Number.isFinite(e.value) && e.weight > 0);
  if (valid.length < 2) return null;
  const q75 = weightedQuantile(valid, 0.75);
  const q25 = weightedQuantile(valid, 0.25);
  return q75 != null && q25 != null ? round(Math.max(0, q75 - q25), 2) : null;
}

function hourlyAt(hourly, key, time, index) {
  const values = hourly?.[key];
  if (!Array.isArray(values)) return null;
  if (values.length === hourly.time.length && hourly.time[index] === time) return values[index];
  const found = hourly.time.indexOf(time);
  return found >= 0 ? values[found] : null;
}

export function weightedModeWeatherCode(entries) {
  if (!entries.length) return null;
  const severe = entries.filter((e) => [95, 96, 99].includes(e.code));
  const severeWeight = severe.reduce((sum, e) => sum + e.weight, 0);
  const totalWeight = entries.reduce((sum, e) => sum + e.weight, 0);

  if (severe.length >= 2 || (severeWeight >= totalWeight * 0.35 && severe.length >= 1)) {
    return severe.sort((a, b) => b.code - a.code)[0].code;
  }

  const rest = entries.filter((e) => ![95, 96, 99].includes(e.code));
  const pool = rest.length ? rest : severe;
  const weightByCode = new Map();
  for (const item of pool) {
    weightByCode.set(item.code, (weightByCode.get(item.code) || 0) + item.weight);
  }
  let best = null;
  for (const [code, weight] of weightByCode) {
    if (
      !best
      || weight > best.weight + 1e-6
      || (Math.abs(weight - best.weight) <= 1e-6 && weatherSeverity(code) > weatherSeverity(best.code))
    ) {
      best = { code, weight };
    }
  }
  return best ? best.code : null;
}

const DIRECTION_KEYS = new Set([
  'wind_direction_10m',
  'wind_direction_80m',
  'wind_direction_120m',
  'wind_direction_925hPa',
  'wind_direction_850hPa',
]);

const SPEED_PAIR_FOR_DIR = {
  wind_direction_10m: 'wind_speed_10m',
  wind_direction_80m: 'wind_speed_80m',
  wind_direction_120m: 'wind_speed_120m',
  wind_direction_925hPa: 'wind_speed_925hPa',
  wind_direction_850hPa: 'wind_speed_850hPa',
};

export function buildWeightedConsensus(forecasts, weights = CONSENSUS_MODEL_WEIGHTS) {
  const sources = Object.entries(weights)
    .map(([key, weight]) => ({ key, weight, hourly: forecasts?.[key]?.hourly }))
    .filter((item) => item.hourly && Array.isArray(item.hourly.time));

  if (sources.length < CONSENSUS_MIN_MODELS) return null;

  const base = sources[0].hourly;
  const times = base.time.slice();
  const hourly = { time: times };

  const numericKeys = HOURLY_ALL.filter((key) => !DIRECTION_KEYS.has(key) && key !== 'weather_code');

  for (const key of numericKeys) {
    hourly[key] = times.map((time, index) => {
      const entries = [];
      for (const source of sources) {
        const value = hourlyAt(source.hourly, key, time, index);
        if (typeof value === 'number' && Number.isFinite(value)) {
          entries.push({ value, weight: source.weight });
        }
      }
      return weightedQuantile(entries, 0.5);
    });
  }

  for (const dirKey of DIRECTION_KEYS) {
    const speedKey = SPEED_PAIR_FOR_DIR[dirKey];
    hourly[dirKey] = times.map((time, index) => {
      const entries = [];
      for (const source of sources) {
        const dir = hourlyAt(source.hourly, dirKey, time, index);
        if (typeof dir !== 'number' || !Number.isFinite(dir)) continue;
        const speed = hourlyAt(source.hourly, speedKey, time, index);
        const speedWeight = typeof speed === 'number' && speed > 0 ? Math.min(speed, 80) : 5;
        entries.push({ dir, weight: source.weight * speedWeight });
      }
      return circularMeanDeg(entries);
    });
  }

  hourly.weather_code = times.map((time, index) => {
    const entries = [];
    for (const source of sources) {
      const code = hourlyAt(source.hourly, 'weather_code', time, index);
      if (typeof code === 'number' && Number.isFinite(code)) {
        entries.push({ code, weight: source.weight });
      }
    }
    return weightedModeWeatherCode(entries);
  });

  // Track model count & weighted IQR uncertainty per hour
  hourly.model_count = times.map((time, index) => {
    let count = 0;
    for (const source of sources) {
      const hasCore = ['temperature_2m', 'wind_speed_10m', 'cloud_cover'].some((k) => num(hourlyAt(source.hourly, k, time, index)) != null);
      if (hasCore) count += 1;
    }
    return count;
  });

  hourly.spread_gust = times.map((time, index) => {
    const entries = sources.map((s) => ({
      value: num(hourlyAt(s.hourly, 'wind_gusts_10m', time, index)),
      weight: s.weight,
    }));
    return weightedSpread(entries);
  });

  hourly.spread_vis = times.map((time, index) => {
    const entries = sources.map((s) => {
      const v = num(hourlyAt(s.hourly, 'visibility', time, index));
      return { value: v != null ? v / 1000 : null, weight: s.weight };
    });
    return weightedSpread(entries);
  });

  hourly.spread_ceiling = times.map((time, index) => {
    const entries = [];
    for (const s of sources) {
      const vis = num(hourlyAt(s.hourly, 'visibility', time, index));
      const c = deriveCeiling({
        temp: hourlyAt(s.hourly, 'temperature_2m', time, index),
        dewp: hourlyAt(s.hourly, 'dew_point_2m', time, index),
        lowCloud: hourlyAt(s.hourly, 'cloud_cover_low', time, index),
        midCloud: hourlyAt(s.hourly, 'cloud_cover_mid', time, index),
        visKm: vis != null ? vis / 1000 : null,
        code: hourlyAt(s.hourly, 'weather_code', time, index),
        pblHeight: hourlyAt(s.hourly, 'boundary_layer_height', time, index),
        pressureMsl: hourlyAt(s.hourly, 'pressure_msl', time, index),
        rh975: hourlyAt(s.hourly, 'relative_humidity_975hPa', time, index),
        rh950: hourlyAt(s.hourly, 'relative_humidity_950hPa', time, index),
        rh925: hourlyAt(s.hourly, 'relative_humidity_925hPa', time, index),
        rh900: hourlyAt(s.hourly, 'relative_humidity_900hPa', time, index),
        rh850: hourlyAt(s.hourly, 'relative_humidity_850hPa', time, index),
        gh975: hourlyAt(s.hourly, 'geopotential_height_975hPa', time, index),
        gh950: hourlyAt(s.hourly, 'geopotential_height_950hPa', time, index),
        gh925: hourlyAt(s.hourly, 'geopotential_height_925hPa', time, index),
        gh900: hourlyAt(s.hourly, 'geopotential_height_900hPa', time, index),
        gh850: hourlyAt(s.hourly, 'geopotential_height_850hPa', time, index),
      });
      if (c.ceilingM != null) entries.push({ value: c.ceilingM, weight: s.weight });
    }
    return weightedSpread(entries);
  });

  // Fallback gaps to best_match when all explicit models return null
  const fallback = forecasts?.best?.hourly;
  if (fallback && Array.isArray(fallback.time)) {
    for (const key of [...numericKeys, ...DIRECTION_KEYS, 'weather_code']) {
      hourly[key] = hourly[key].map((value, index) => (
        value == null ? hourlyAt(fallback, key, times[index], index) : value
      ));
    }
  }

  // Enforce physical consistency constraints across independently-aggregated variables
  for (let i = 0; i < times.length; i += 1) {
    const t = num(hourly.temperature_2m[i]);
    const td = num(hourly.dew_point_2m[i]);
    if (t != null && td != null && td > t) hourly.dew_point_2m[i] = t;

    const w = num(hourly.wind_speed_10m[i]);
    const g = num(hourly.wind_gusts_10m[i]);
    if (w != null && g != null && g < w) hourly.wind_gusts_10m[i] = w;

    const cLow = num(hourly.cloud_cover_low[i]) ?? 0;
    const cMid = num(hourly.cloud_cover_mid[i]) ?? 0;
    const cHigh = num(hourly.cloud_cover_high[i]) ?? 0;
    const cTotal = num(hourly.cloud_cover[i]);
    const minTotal = Math.round(Math.max(cLow, cMid, cHigh) * 0.9);
    if (cTotal != null && cTotal < minTotal) hourly.cloud_cover[i] = minTotal;
  }

  return { timezone: base.timezone || 'Asia/Shanghai', hourly, weights };
}
