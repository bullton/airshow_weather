import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyMarineFogAdjustment,
  computeWindMetrics,
  deriveCeiling,
  parseHourlySeries,
} from '../engine/meteo.mjs';
import { applyNowcastCalibration, parseMetar, parseTaf } from '../engine/nowcast.mjs';
import { buildWeightedConsensus } from '../engine/consensus.mjs';
import {
  AIRCRAFT_MODEL_ORDER,
  analyzeAllModels,
  evaluateDayComprehensive,
  evaluateHourAllViews,
  evaluateMetricsForModel,
} from '../engine/aircraft-models.mjs';

function makeDayForecast(date, hourOverrides = {}) {
  const times = [];
  const fields = {
    temperature_2m: [],
    dew_point_2m: [],
    relative_humidity_2m: [],
    precipitation: [],
    weather_code: [],
    cloud_cover: [],
    cloud_cover_low: [],
    cloud_cover_mid: [],
    cloud_cover_high: [],
    visibility: [],
    wind_speed_10m: [],
    wind_direction_10m: [],
    wind_gusts_10m: [],
    cape: [],
    pressure_msl: [],
    wind_speed_80m: [],
    wind_direction_80m: [],
    wind_speed_925hPa: [],
    wind_direction_925hPa: [],
    wind_speed_850hPa: [],
    relative_humidity_975hPa: [],
    relative_humidity_950hPa: [],
    relative_humidity_925hPa: [],
    relative_humidity_900hPa: [],
    relative_humidity_850hPa: [],
    geopotential_height_975hPa: [],
    geopotential_height_950hPa: [],
    geopotential_height_925hPa: [],
    geopotential_height_900hPa: [],
    geopotential_height_850hPa: [],
  };

  for (let h = 0; h < 24; h += 1) {
    times.push(`${date}T${String(h).padStart(2, '0')}:00`);
    const ov = typeof hourOverrides === 'function' ? hourOverrides(h) : (hourOverrides[h] || hourOverrides.default || {});
    const def = {
      temperature_2m: 20,
      dew_point_2m: 10,
      relative_humidity_2m: 55,
      precipitation: 0,
      weather_code: 0,
      cloud_cover: 10,
      cloud_cover_low: 5,
      cloud_cover_mid: 5,
      cloud_cover_high: 5,
      visibility: 15000,
      wind_speed_10m: 12,
      wind_direction_10m: 45,
      wind_gusts_10m: 16,
      cape: 100,
      pressure_msl: 1016,
      wind_speed_80m: 16,
      wind_direction_80m: 50,
      wind_speed_925hPa: 22,
      wind_direction_925hPa: 60,
      wind_speed_850hPa: 25,
      relative_humidity_975hPa: 55,
      relative_humidity_950hPa: 52,
      relative_humidity_925hPa: 50,
      relative_humidity_900hPa: 45,
      relative_humidity_850hPa: 40,
      geopotential_height_975hPa: 320,
      geopotential_height_950hPa: 540,
      geopotential_height_925hPa: 760,
      geopotential_height_900hPa: 990,
      geopotential_height_850hPa: 1460,
      ...ov,
    };
    for (const k of Object.keys(fields)) {
      fields[k].push(def[k]);
    }
  }

  return { timezone: 'Asia/Shanghai', hourly: { time: times, ...fields } };
}

function buildAnalyzedHours(forecast) {
  const hours = parseHourlySeries(forecast);
  for (const h of hours) {
    const all = evaluateHourAllViews(h);
    h.perModel = all.perModel;
    h.views = all.views;
    h.score = all.views.mixed.score;
  }
  return hours;
}

/* ==================== 1. Physics & Core Engine Tests ==================== */

test('deriveCeiling: does NOT fabricate low ceiling from 15% FEW cloud', () => {
  const few = deriveCeiling({
    temp: 20, dewp: 18, lowCloud: 15, midCloud: 5, visKm: 12, code: 1,
  });
  assert.equal(few.ceilingM, null);
  assert.equal(few.ceilingType, 'FEW');

  const sct = deriveCeiling({
    temp: 20, dewp: 16, lowCloud: 35, midCloud: 10, visKm: 12, code: 2,
  });
  assert.equal(sct.ceilingM, null);
  assert.equal(sct.ceilingType, 'SCT');
  assert.ok(sct.scatteredBaseM >= 400 && sct.scatteredBaseM <= 600);
});

test('deriveCeiling: detects pressure-level BKN stratus even when surface air is dry', () => {
  const stratus = deriveCeiling({
    temp: 22, dewp: 12, // Surface LCL = 1250m
    lowCloud: 80, midCloud: 20, visKm: 12, code: 3,
    rh975: 65, gh975: 320,
    rh950: 78, gh950: 540,
    rh925: 93, gh925: 760, // Saturated at 925 hPa (~700-760m)
    rh900: 95, gh900: 990,
    rh850: 70, gh850: 1460,
  });
  assert.equal(stratus.ceilingSource, 'pressure-level');
  assert.equal(stratus.ceilingType, 'BKN');
  assert.ok(stratus.ceilingM >= 650 && stratus.ceilingM <= 760, `Expected ~700m, got ${stratus.ceilingM}`);
});

test('parseHourlySeries: aligns Open-Meteo past-1h precip/gust and preserves 1h ceiling spikes', () => {
  const fc = makeDayForecast('2026-12-08', (h) => {
    // Open-Meteo reports 11:00-12:00 rain & gust at timestamp 12:00
    if (h === 12) return { precipitation: 5.2, wind_gusts_10m: 48, lowCloud: 5 };
    if (h === 13) return { cloud_cover_low: 90, temperature_2m: 18, dew_point_2m: 15.5, weather_code: 3 }; // 1h low cloud spike
    return {};
  });
  const hours = parseHourlySeries(fc);
  const h11 = hours.find((x) => x.hour === 11);
  const h12 = hours.find((x) => x.hour === 12);
  const h13 = hours.find((x) => x.hour === 13);

  assert.equal(h11.precip, 5.2, '12:00 past-1h precip should align to 11:00–12:00 slot');
  assert.equal(h11.gust, 48, '12:00 past-1h gust should align to 11:00–12:00 slot');
  assert.equal(h12.wetRunway, true, '12:00 slot should detect wet runway from preceding hour rain');
  assert.ok(h13.ceilingM != null && h13.ceilingM <= 350, '1-hour low ceiling spike must NOT be erased by median filter');
});

test('computeWindMetrics: identifies SE on-crowd wind and non-zero gust crosswind swing', () => {
  const se = computeWindMetrics({ wind: 28, gust: 44, windDir: 137 });
  assert.equal(se.onCrowdWind, true);
  assert.ok(se.xwGustKt >= 18, `Expected effective xw >= 18kt for 28G44 SE wind, got ${se.xwGustKt}`);

  const gentle = computeWindMetrics({ wind: 17, gust: 37, windDir: 172 });
  assert.ok(gentle.xwGustKt <= 14, `Gentle 17km/h breeze with NWP 37km/h gust should NOT fabricate >14kt crosswind, got ${gentle.xwGustKt}`);

  const nw = computeWindMetrics({ wind: 28, gust: 44, windDir: 317 });
  assert.equal(nw.onCrowdWind, false);

  const aligned = computeWindMetrics({ wind: 25, gust: 42, windDir: 47 });
  assert.ok(aligned.xwGustKt > 1.5, 'Gust wind-direction swing should produce conservative non-zero crosswind');
});

test('buildWeightedConsensus: blends five independent models and enforces gust >= wind & dewp <= temp', () => {
  const ecmwf = makeDayForecast('2026-12-08', { default: { wind_speed_10m: 20, wind_gusts_10m: 30, temperature_2m: 18, dew_point_2m: 16 } });
  const icon = makeDayForecast('2026-12-08', { default: { wind_speed_10m: 34, wind_gusts_10m: 45, temperature_2m: 18, dew_point_2m: 15 } });
  const gfs = makeDayForecast('2026-12-08', { default: { wind_speed_10m: 36, wind_gusts_10m: 28, temperature_2m: 17, dew_point_2m: 19 } }); // intentionally inconsistent gust<wind & td>t
  const ukmo = makeDayForecast('2026-12-08', { default: { wind_speed_10m: 34, wind_gusts_10m: 44, temperature_2m: 18, dew_point_2m: 15 } });
  const cma = makeDayForecast('2026-12-08', { default: { wind_speed_10m: 22, wind_gusts_10m: 32, temperature_2m: 18, dew_point_2m: 15 } });

  const consensus = buildWeightedConsensus({ ecmwf, icon, gfs, ukmo, cma, best: ecmwf });
  assert.ok(consensus?.hourly);
  for (let i = 0; i < 24; i += 1) {
    assert.ok(consensus.hourly.wind_gusts_10m[i] >= consensus.hourly.wind_speed_10m[i], 'gust must be >= wind');
    assert.ok(consensus.hourly.dew_point_2m[i] <= consensus.hourly.temperature_2m[i], 'dew_point must be <= temp');
  }
  // UKMO(0.24)+GFS(0.20)+ICON(0.18) = 0.62 > ECMWF(0.24)+CMA(0.14)=0.38, so weighted median sides with 34-36 km/h!
  assert.ok(consensus.hourly.wind_speed_10m[12] >= 30, `Expected weighted median >= 30, got ${consensus.hourly.wind_speed_10m[12]}`);
});

test('nowcast: parses VMMC METAR/TAF and calibrates 0-6h forecast with linear decay', () => {
  const metar = parseMetar({
    icaoId: 'VMMC',
    reportTime: '2026-12-08T03:00:00Z', // 11:00 Asia/Shanghai
    temp: 18,
    dewp: 17,
    wdir: 140,
    wspd: 14,
    wgst: 22,
    visib: 2.5, // ~4.0 km
    clouds: [{ cover: 'BKN', base: 1200 }], // ~366m
    rawOb: 'METAR VMMC 080300Z 14014G22KT 4000 BR BKN012 18/17 Q1016',
  });
  assert.equal(metar.ceilingM, 366);
  assert.ok(metar.visKm >= 3.9 && metar.visKm <= 4.1);
  assert.equal(metar.hasFog, true);

  const tafAlerts = parseTaf({
    icaoId: 'VMMC',
    issueTime: '2026-12-08T02:00:00Z',
    rawTAF: 'TAF VMMC 080200Z 0803/0903 14012KT 6000 SCT015 TEMPO 0805/0808 2500 TSRA BKN010',
  }, Date.parse('2026-12-08T03:00:00Z'));
  assert.ok(tafAlerts.some((a) => a.type === 'ts'));
  assert.ok(tafAlerts.some((a) => a.type === 'lowCeiling'));

  const fc = makeDayForecast('2026-12-08', { default: { visibility: 14000, wind_gusts_10m: 18 } });
  const hours = parseHourlySeries(fc);
  const summary = applyNowcastCalibration(
    hours,
    {
      metar: [{
        icaoId: 'VMMC',
        reportTime: '2026-12-08T03:00:00Z',
        temp: 18,
        dewp: 17,
        wdir: 140,
        wspd: 14,
        wgst: 22,
        visib: 2.5,
        clouds: [{ cover: 'BKN', base: 1200 }],
        rawOb: 'METAR VMMC 080300Z 14014G22KT 4000 BR BKN012 18/17 Q1016',
      }],
      taf: [{
        icaoId: 'VMMC',
        issueTime: '2026-12-08T02:00:00Z',
        rawTAF: 'TAF VMMC 080200Z 0803/0903 14012KT 6000 SCT015 TEMPO 0805/0808 2500 TSRA BKN010',
      }],
    },
    '2026-12-08T11:00:00+08:00',
  );
  assert.equal(summary.applied, true);
  const h11 = hours.find((h) => h.hour === 11);
  const h14 = hours.find((h) => h.hour === 14); // 14:00 CST = 06:00Z, inside TEMPO 0805/0808
  const h20 = hours.find((h) => h.hour === 20); // >6h lead -> untouched
  assert.ok(h11.visKm < 10, 'Near-term visibility should be pulled down by VMMC observation');
  assert.ok(h11.nowcastApplied);
  assert.ok(h14.tafAlerts.some((a) => a.type === 'ts'), 'TAF TS alert should attach to 14:00 CST');
  assert.equal(h20.nowcastApplied, false, 'Hours beyond 6h lead must not be altered by METAR bias');
});

test('nowcast: low FEW/SCT and CB block optimistic ceiling bias', () => {
  const metar = parseMetar({
    icaoId: 'VMMC',
    reportTime: '2026-12-09T04:00:00Z',
    temp: 17,
    dewp: 16,
    wdir: 140,
    wspd: 12,
    wgst: 22,
    visib: 6,
    clouds: [
      { cover: 'FEW', base: 400 },
      { cover: 'SCT', base: 1500, type: 'CB' },
      { cover: 'BKN', base: 4500 },
    ],
    rawOb: 'METAR VMMC 090400Z 14012G22KT 6000 -SHRA FEW004 SCT015CB BKN045 17/16 Q1014',
  });
  assert.equal(metar.lowestCloudBaseM, 122);
  assert.equal(metar.cbBaseM, 457);
  assert.equal(metar.hasCb, true);
  assert.equal(metar.ceilingM, 1372);

  // Numerical forecast with a mid-level (~760m) ceiling: a naive +600m bias
  // would paint a false 1300m+ VFR afternoon.
  const fc = makeDayForecast('2026-12-09', {
    default: {
      temperature_2m: 20,
      dew_point_2m: 12,
      cloud_cover: 25,
      cloud_cover_low: 5,
      relative_humidity_925hPa: 90,
      visibility: 20000,
    },
  });
  const hours = parseHourlySeries(fc);
  const summary = applyNowcastCalibration(
    hours,
    {
      metar: [{
        icaoId: 'VMMC',
        reportTime: '2026-12-09T04:00:00Z',
        temp: 17,
        dewp: 16,
        wdir: 140,
        wspd: 12,
        wgst: 22,
        visib: 6,
        clouds: [
          { cover: 'FEW', base: 400 },
          { cover: 'SCT', base: 1500, type: 'CB' },
          { cover: 'BKN', base: 4500 },
        ],
        rawOb: 'METAR VMMC 090400Z 14012G22KT 6000 -SHRA FEW004 SCT015CB BKN045 17/16 Q1014',
      }],
      taf: [],
    },
    '2026-12-09T12:00:00+08:00',
  );

  assert.equal(summary.obsHasCb, true);
  assert.equal(summary.ceilingBiasM, null, 'CB/low scud must never trigger a positive ceiling bias');
  assert.ok(summary.ceilingCapM != null && summary.ceilingCapM <= 700);
  const h12 = hours.find((h) => h.hour === 12);
  assert.ok(h12.ceilingOverrideM != null);
  assert.ok(h12.ceilingOverrideM <= summary.ceilingCapM + 1, 'Ceiling must be capped, not raised');
});

/* ==================== 2. Eight Typical Zhuhai Airshow Scenarios ==================== */

test('Scenario A (Clear & Calm): all 10 aircraft models are green / full plan', () => {
  const fc = makeDayForecast('2026-12-08');
  const hours = buildAnalyzedHours(fc);
  const h12 = hours.find((h) => h.hour === 12);

  for (const id of AIRCRAFT_MODEL_ORDER) {
    const res = evaluateMetricsForModel(h12, id);
    assert.equal(res.level, 0, `${id} should be level 0 in clear calm weather, got ${res.level}`);
    assert.ok(res.score >= 90, `${id} score should be >= 90, got ${res.score}`);
  }
});

test('Scenario B (700m BKN Stratus, 10km Vis, Calm): teams downgrade to flat/horizontal, helis & C909 stay green', () => {
  const metrics = {
    ceilingM: 700,
    scatteredBaseM: 700,
    ceilingType: 'BKN',
    visKm: 10,
    wind: 14,
    gust: 18,
    gustSpread: 4,
    xwGustKt: 6,
    onCrowdWind: false,
    shearLowKt: 5,
    shearDisplayKt: 8,
    wind925Kt: 12,
    wind850Kt: 16,
    precip: 0,
    wetRunway: false,
    heavyWetRunway: false,
    code: 3,
    cape: 100,
    tafAlerts: [],
  };

  for (const teamId of ['heavy_jet_team', 'fighter_jet_team', 'trainer_jet_team']) {
    const res = evaluateMetricsForModel(metrics, teamId);
    assert.equal(res.level, 1, `${teamId} should downgrade to level 1 (flat routine) at 700m ceiling`);
    assert.equal(res.action, '改飞水平方案');
  }

  for (const lowAltId of ['heli_formation', 'amphibious_heavy', 'regional_jet', 'turboprop_sar']) {
    const res = evaluateMetricsForModel(metrics, lowAltId);
    assert.equal(res.level, 0, `${lowAltId} should remain level 0 at 700m ceiling`);
  }
});

test('Scenario C (SE On-Crowd Crosswind 18kt, Gust 39km/h): L-15E & AG600 restricted, Helicopter & C909 flyable', () => {
  const metrics = {
    ceilingM: null,
    scatteredBaseM: null,
    ceilingType: 'CLR',
    visKm: 12,
    wind: 26,
    gust: 39,
    gustSpread: 13,
    xwGustKt: 18,
    onCrowdWind: true, // SE wind toward crowd line
    shearLowKt: 10,
    shearDisplayKt: 14,
    wind925Kt: 18,
    wind850Kt: 22,
    precip: 0,
    wetRunway: false,
    heavyWetRunway: false,
    code: 1,
    cape: 150,
    tafAlerts: [],
  };

  const knights = evaluateMetricsForModel(metrics, 'trainer_jet_team');
  const ag600 = evaluateMetricsForModel(metrics, 'amphibious_heavy');
  const heli = evaluateMetricsForModel(metrics, 'heli_formation');
  const c909 = evaluateMetricsForModel(metrics, 'regional_jet');
  const navalJet = evaluateMetricsForModel(metrics, 'naval_fighter');

  assert.ok(knights.level >= 2, `L-15E Knights should be restricted (>=2) in 18kt on-crowd crosswind + 39km/h gust, got ${knights.level}`);
  assert.ok(ag600.level >= 2, `AG600 should be restricted (>=2) due to large hull crosswind sensitivity, got ${ag600.level}`);
  assert.ok(!heli.factors.some((f) => f.key === 'crosswind'), 'Helicopter MUST NOT include runway crosswind factor');
  assert.ok(heli.level <= 1, `Helicopter should stay flyable (<=1), got ${heli.level}`);
  assert.equal(c909.level, 0, `C909 should handle 18kt crosswind cleanly (level 0), got ${c909.level}`);
  assert.ok(navalJet.level <= 1, `Naval fighter should handle strong wind well (<=1), got ${navalJet.level}`);
  assert.ok(c909.score > ag600.score, 'C909 must outscore AG600 in strong crosswind');
});

test('Scenario D (Strong Gust Spread + 80m Wind Shear): Helicopters and L-15E trigger restriction', () => {
  const metrics = {
    ceilingM: null,
    scatteredBaseM: null,
    ceilingType: 'CLR',
    visKm: 12,
    wind: 20,
    gust: 45,
    gustSpread: 25,
    xwGustKt: 10,
    onCrowdWind: false,
    shearLowKt: 21,
    shearDisplayKt: 24,
    wind925Kt: 25,
    wind850Kt: 28,
    precip: 0,
    wetRunway: false,
    heavyWetRunway: false,
    code: 2,
    cape: 200,
    tafAlerts: [],
  };

  const heli = evaluateMetricsForModel(metrics, 'heli_formation');
  const knights = evaluateMetricsForModel(metrics, 'trainer_jet_team');
  assert.ok(heli.level >= 2, `Helicopter must flag strong gust spread + 80m shear (>=2), got ${heli.level}`);
  assert.ok(heli.factors.some((f) => f.key === 'gustSpread' || f.key === 'shearLow'));
  assert.ok(knights.level >= 2, `L-15E Knights must flag strong gust spread + shear (>=2), got ${knights.level}`);
});

test('Scenario E (Pearl River Marine Fog): T-Td=0.8C SE light wind caps over-optimistic NWP visibility', () => {
  const fog = applyMarineFogAdjustment({
    temp: 18.0,
    dewp: 17.2,
    humidity: 95,
    windDir: 135,
    wind: 14,
    visKm: 9.5,
  });
  assert.equal(fog.marineFogRisk, true);
  assert.ok(fog.visKm < 5.0, `Marine fog adjustment should pull 9.5km down below 5km, got ${fog.visKm}`);
});

test('Scenario F (Wet Runway + Crosswind Coupling): wet runway raises crosswind stress for fixed-wing', () => {
  const base = {
    ceilingM: null, scatteredBaseM: null, ceilingType: 'CLR',
    visKm: 10, wind: 22, gust: 32, gustSpread: 10,
    xwGustKt: 16, onCrowdWind: false, shearLowKt: 7,
    precip: 0, wetRunway: false, heavyWetRunway: false, code: 1, cape: 100, tafAlerts: [],
  };
  const dryRes = evaluateMetricsForModel(base, 'fighter_jet_team');
  const wetRes = evaluateMetricsForModel({ ...base, precip: 2.0, wetRunway: true, code: 61 }, 'fighter_jet_team');
  assert.ok(wetRes.riskValue > dryRes.riskValue, 'Wet runway must increase crosswind + total risk');
  const dryXw = dryRes.factors.find((f) => f.key === 'crosswind')?.stress ?? 0;
  const wetXw = wetRes.factors.find((f) => f.key === 'crosswind')?.stress ?? 0;
  assert.ok(wetXw > dryXw, 'Crosswind stress itself must be higher on wet runway due to reduced limit');
});

test('Scenario G (Compound Marginal Risk): 4 simultaneous borderline factors raise risk above single-factor max', () => {
  // Each factor alone is just at the boundary (~0.40-0.44 stress), but together they create a hazardous marginal day
  const marginal = {
    ceilingM: 400, // at flat limit for trainer_jet_team (380)
    scatteredBaseM: 400,
    ceilingType: 'BKN',
    visKm: 4.6, // just above flat limit (4.5)
    wind: 24,
    gust: 37, // near flat limit (38)
    gustSpread: 13.5, // near flat limit (14)
    xwGustKt: 14.5, // near flat limit (15)
    onCrowdWind: false,
    shearLowKt: 15, // near flat limit (16)
    precip: 0.8,
    wetRunway: true,
    heavyWetRunway: false,
    code: 61,
    cape: 200,
    tafAlerts: [],
  };
  const res = evaluateMetricsForModel(marginal, 'trainer_jet_team');
  assert.ok(res.compoundCount >= 3, `Expected >=3 marginal factors, got ${res.compoundCount}`);
  assert.ok(res.level >= 2, `Compound marginal hazard should elevate to restricted (>=2), got ${res.level}`);
});

test('Scenario H (1h Thunderstorm Spike & Schedule-Weighted Day Score): no optimism masking', () => {
  // Thunderstorm only at 12:00; rest of day is foggy/low ceiling (200m) + strong wind (46km/h, 21kt SE)
  const fc = makeDayForecast('2026-12-08', (h) => {
    if (h === 12) return { weather_code: 95, precipitation: 8, wind_gusts_10m: 55, wind_speed_10m: 30, wind_direction_10m: 140, visibility: 3000, cloud_cover_low: 95, temperature_2m: 19, dew_point_2m: 18 };
    return { weather_code: 3, cloud_cover_low: 85, temperature_2m: 19, dew_point_2m: 16.5, visibility: 3800, wind_speed_10m: 28, wind_gusts_10m: 44, wind_direction_10m: 140 };
  });
  const hours = buildAnalyzedHours(fc);
  const day = evaluateDayComprehensive('2026-12-08', hours, 'mixed');

  const tsItem = day.itemEvals.find((e) => e.item.start === '12:00');
  assert.equal(tsItem.level, 3, 'Item overlapping 12:00 thunderstorm must be level 3 (cancel)');
  assert.ok(day.score < 55, `Schedule-weighted mixed day score must reflect severe impact (<55), got ${day.score}`);
});

test('Ground-Truth Replay: Dec 7 (overcast 800m BKN + light wind) vs Dec 8 morning (brighter 40% sky + 320m convective shower base)', () => {
  // Dec 7: overcast high/mid deck (99% total cloud, 20% low cloud), 925hPa saturated (~800m), 17km/h breeze gusting 39 in afternoon
  const dec7 = makeDayForecast('2026-12-07', (h) => ({
    weather_code: 51,
    precipitation: 0.2,
    temperature_2m: 27.5,
    dew_point_2m: 23.8, // LCL ~462m
    cloud_cover: 99,
    cloud_cover_low: 20,
    cloud_cover_mid: 40,
    relative_humidity_975hPa: 94,
    relative_humidity_950hPa: 91,
    relative_humidity_925hPa: 95, // BKN deck ~760-800m
    geopotential_height_925hPa: 790,
    visibility: 15000,
    wind_speed_10m: 17,
    wind_gusts_10m: h >= 14 ? 39.5 : 35,
    wind_direction_10m: 172,
    cape: 1450,
  }));
  // Dec 8: brighter sky (42% total cloud, 12% low cloud), but morning 11-12h convective showers (code 80, 0.9mm) with low LCL (~290m)
  const dec8 = makeDayForecast('2026-12-08', (h) => ({
    weather_code: h <= 12 ? 80 : 1,
    precipitation: h <= 13 ? 0.9 : 0.1,
    temperature_2m: h <= 12 ? 26.0 : 28.5,
    dew_point_2m: 23.7, // morning LCL ~288m, afternoon LCL ~600m
    cloud_cover: 42,
    cloud_cover_low: 12,
    cloud_cover_mid: 20,
    visibility: 16000,
    wind_speed_10m: 14,
    wind_gusts_10m: 31,
    wind_direction_10m: 180,
    cape: 1100,
  }));

  const day7 = evaluateDayComprehensive('2026-12-07', buildAnalyzedHours(dec7), 'mixed');
  const day8 = evaluateDayComprehensive('2026-12-08', buildAnalyzedHours(dec8), 'mixed');

  assert.ok(day7.score > day8.score, `Dec 7 (${day7.score}) should outscore Dec 8 (${day8.score})`);
  const knights7 = day7.itemEvals.find((e) => e.modelId === 'trainer_jet_team');
  const bayi7 = day7.itemEvals.find((e) => e.modelId === 'fighter_jet_team');
  assert.ok(bayi7.level <= 1, `Dec 7 Bayi should be flyable (<=1), got ${bayi7.level}`);
  assert.ok(knights7.level >= 2, `Dec 7 Knights (afternoon gust peak) should be restricted (>=2), got ${knights7.level}`);

  const morning8 = day8.itemEvals.filter((e) => e.item.startMin < 12 * 60 + 30);
  const restrictedMorning8 = morning8.filter((e) => e.level >= 2).length;
  assert.ok(restrictedMorning8 >= Math.ceil(morning8.length * 0.7), `Dec 8 morning should flag heavy cancellations, got ${restrictedMorning8}/${morning8.length}`);
  const afternoon8C909 = day8.itemEvals.find((e) => e.modelId === 'regional_jet');
  assert.equal(afternoon8C909.level, 0, 'Dec 8 afternoon C909 should recover to green');
});

test('nowcast: fair-weather FEW005 VFR does NOT fabricate hard BKN ceiling onto clear sky (only blocks upward bias)', () => {
  const fc = makeDayForecast('2026-12-08', {
    default: {
      temperature_2m: 26,
      dew_point_2m: 20,
      cloud_cover: 15,
      cloud_cover_low: 10,
      visibility: 15000,
    },
  });
  const hours = parseHourlySeries(fc);
  const summary = applyNowcastCalibration(
    hours,
    {
      metar: [{
        icaoId: 'VMMC',
        reportTime: '2026-12-08T04:00:00Z',
        temp: 26,
        dewp: 24,
        wdir: 160,
        wspd: 8,
        visib: 10,
        clouds: [{ cover: 'FEW', base: 500 }, { cover: 'SCT', base: 1800 }],
        rawOb: 'METAR VMMC 080400Z 16008KT 9999 FEW005 SCT018 26/24 Q1013 NOSIG',
      }],
      taf: [],
    },
    '2026-12-08T12:00:00+08:00',
  );
  assert.equal(summary.ceilingCapM, null, 'Fair-weather FEW005 without CB must not set a hard ceiling cap');
  const h12 = hours.find((h) => h.hour === 12);
  assert.equal(h12.ceilingM, null, 'Clear sky must remain without a fabricated BKN ceiling');
});

test('nowcast: distant single-station VHHH severe TAF does not block VMMC visibility recovery and note reflects applied items only', () => {
  const fc = makeDayForecast('2026-12-09', {
    default: { visibility: 4000, wind_gusts_10m: 36, cloud_cover: 10, cloud_cover_low: 5 },
  });
  const hours = parseHourlySeries(fc);
  const summary = applyNowcastCalibration(
    hours,
    {
      metar: [{
        icaoId: 'VMMC',
        reportTime: '2026-12-09T04:00:00Z',
        temp: 22,
        dewp: 18,
        wdir: 10,
        wspd: 10,
        visib: 6.2, // ~10 km -> +6km positive bias vs 4km forecast
        clouds: [],
        rawOb: 'METAR VMMC 090400Z 01010KT 9999 22/18 Q1015 NOSIG',
      }],
      taf: [{
        icaoId: 'VHHH',
        issueTime: '2026-12-09T02:00:00Z',
        rawTAF: 'TAF VHHH 090200Z 0903/1003 14010KT 9999 TEMPO 0904/0908 2000 TSRA',
      }],
    },
    '2026-12-09T12:00:00+08:00',
  );
  const h12 = hours.find((h) => h.hour === 12);
  assert.ok(h12.visKm > 6, `Distant VHHH-only TAF must not block VMMC visibility improvement, got ${h12.visKm}`);
  assert.ok(summary.note.includes('能见度'), 'Applied visibility bias should appear in note');
});

test('Spatial Gradient Protection: 60km-east VHHH TAF TS does not falsely ground Jinwan, and active TS damps cross-station extrapolation', () => {
  const cleanMetrics = {
    ceilingM: 700, scatteredBaseM: 700, ceilingType: 'BKN',
    visKm: 10, wind: 16, gust: 26, gustSpread: 10, xwGustKt: 8,
    onCrowdWind: false, shearLowKt: 6, precip: 0.2, wetRunway: false, heavyWetRunway: false,
    code: 3, cape: 200,
    tafAlerts: [{ station: 'VHHH', type: 'ts', label: 'VHHH TAF 雷暴(TEMPO)' }],
  };
  const withVhhh = evaluateMetricsForModel(cleanMetrics, 'regional_jet');
  const withVmmc = evaluateMetricsForModel(
    { ...cleanMetrics, tafAlerts: [{ station: 'VMMC', type: 'ts', label: 'VMMC TAF 雷暴(TEMPO)' }] },
    'regional_jet',
  );
  assert.ok(withVhhh.level <= 1, `Distant 60km VHHH TAF TS alone must not ground C909 (got level ${withVhhh.level})`);
  assert.ok(withVmmc.riskValue > withVhhh.riskValue, 'Near-field VMMC TAF must outweigh distant 60km VHHH TAF');
});

test('analyzeAllModels: produces consensus with multi-model agreement on schedule items', () => {
  const ecmwf = makeDayForecast('2026-12-08');
  const gfs = makeDayForecast('2026-12-08');
  const ukmo = makeDayForecast('2026-12-08');
  const cma = makeDayForecast('2026-12-08');
  const icon = makeDayForecast('2026-12-08');
  const data = {
    generatedAt: '2026-12-08T08:00:00+08:00',
    forecast: { best: ecmwf, ecmwf, gfs, ukmo, icon, cma },
    aviation: { metar: [], taf: [] },
  };
  const analyzed = analyzeAllModels(data, { viewKey: 'mixed' });
  assert.ok(analyzed.consensus);
  const day = analyzed.consensus.days.get('2026-12-08');
  assert.ok(day.itemEvals.length > 10);
  const bayi = day.itemEvals.find((e) => e.item.team.includes('八一'));
  assert.ok(bayi.agreement);
  assert.equal(bayi.agreement.total, 5);
  assert.equal(bayi.agreement.fullCount, 5);
});

test('Ground-Truth Replay: Dec 11 cold-air sub-cloud scud keeps 1000m+ ceiling for vertical jets while penalizing photo quality & Knights/Navy', () => {
  // Dec 11 real weather: cool northerly 17.5/16.2C (T-Td=1.3C), CAPE=0, light rain evaporation scud FEW006/SCT015,
  // dry 925/900hPa layer with true BKN deck >1000m (VMMC BKN045 = 1372m).
  const dec11Ceil = deriveCeiling({
    temp: 17.5,
    dewp: 16.2,
    humidity: 92,
    windDir: 360,
    precip: 0.4,
    showers: 0.4,
    code: 80,
    cape: 0,
    cloud: 100,
    lowCloud: 75,
    midCloud: 80,
    visKm: 8.0,
    rh975: 96, gh975: 320,
    rh950: 94, gh950: 540,
    rh925: 81, gh925: 760,
    rh900: 72, gh900: 990,
    rh850: 90, gh850: 1460,
  });
  assert.ok(dec11Ceil.ceilingM == null || dec11Ceil.ceilingM >= 1000, `Dec 11 true ceiling must be >=1000m, got ${dec11Ceil.ceilingM}m`);
  assert.equal(dec11Ceil.hasLowScud, true, 'Dec 11 must flag low evaporative scud');
  assert.ok(dec11Ceil.scatteredBaseM <= 350, `Expected low scud base <=350m, got ${dec11Ceil.scatteredBaseM}m`);

  const dec11Fc = makeDayForecast('2026-12-11', {
    default: {
      temperature_2m: 17.5,
      dew_point_2m: 16.2,
      relative_humidity_2m: 92,
      precipitation: 0.3,
      weather_code: 80,
      cape: 0,
      cloud_cover: 100,
      cloud_cover_low: 75,
      cloud_cover_mid: 85,
      visibility: 18000, // NWP over-optimistic visibility should be capped by high-humidity rain mist
      wind_speed_10m: 20,
      wind_gusts_10m: 34,
      wind_direction_10m: 5,
      relative_humidity_975hPa: 96,
      relative_humidity_950hPa: 94,
      relative_humidity_925hPa: 81,
      relative_humidity_900hPa: 72,
      relative_humidity_850hPa: 90,
    },
  });
  const dec11Day = evaluateDayComprehensive('2026-12-11', buildAnalyzedHours(dec11Fc), { viewKey: 'mixed' });
  const warriors = dec11Day.modelSummaries.heavy_jet_team;
  const knights = dec11Day.modelSummaries.trainer_jet_team;
  assert.ok(warriors.score >= 70, `Warriors should be flyable/vertical on Dec 11 (got ${warriors.score})`);
  assert.ok(knights.score < warriors.score, `Knights (${knights.score}) should be more restricted by low scud/mist than Warriors (${warriors.score})`);
  assert.ok(dec11Day.photoScore <= 55, `Dec 11 hazy scud photoScore should be poor (<=55), got ${dec11Day.photoScore}`);
});
