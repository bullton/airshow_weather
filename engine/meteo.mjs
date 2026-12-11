export const AIRSHOW_START = '2026-12-07';
export const AIRSHOW_END = '2026-12-13';
export const AIRSHOW_HOUR_START = 10;
export const AIRSHOW_HOUR_END = 15;
export const AIRSHOW_TIME_LABEL = '10:30–15:30';
export const RUNWAY_HEADING = 47;

export const HOURLY_CORE = [
  'temperature_2m', 'dew_point_2m', 'relative_humidity_2m', 'precipitation',
  'precipitation_probability', 'weather_code', 'cloud_cover', 'cloud_cover_low',
  'cloud_cover_mid', 'cloud_cover_high', 'visibility', 'wind_speed_10m',
  'wind_direction_10m', 'wind_gusts_10m', 'cape', 'pressure_msl',
];

export const HOURLY_BOUNDARY = [
  'wind_speed_80m', 'wind_direction_80m', 'wind_speed_120m', 'wind_direction_120m',
  'boundary_layer_height', 'convective_inhibition', 'showers',
];

export const HOURLY_PRESSURE = [
  'relative_humidity_975hPa', 'relative_humidity_950hPa', 'relative_humidity_925hPa',
  'relative_humidity_900hPa', 'relative_humidity_850hPa',
  'geopotential_height_975hPa', 'geopotential_height_950hPa', 'geopotential_height_925hPa',
  'geopotential_height_900hPa', 'geopotential_height_850hPa',
  'wind_speed_925hPa', 'wind_direction_925hPa', 'wind_speed_850hPa', 'wind_direction_850hPa',
];

export const HOURLY_ALL = [...HOURLY_CORE, ...HOURLY_BOUNDARY, ...HOURLY_PRESSURE];

export const WX_TEXT = {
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

export const PRESSURE_LEVELS = [
  { hpa: 975, rhKey: 'rh975', ghKey: 'gh975', rhCrit: 96, stdAlt: 320 },
  { hpa: 950, rhKey: 'rh950', ghKey: 'gh950', rhCrit: 95, stdAlt: 540 },
  { hpa: 925, rhKey: 'rh925', ghKey: 'gh925', rhCrit: 92, stdAlt: 760 },
  { hpa: 900, rhKey: 'rh900', ghKey: 'gh900', rhCrit: 90, stdAlt: 990 },
  { hpa: 850, rhKey: 'rh850', ghKey: 'gh850', rhCrit: 88, stdAlt: 1460 },
];

export function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function round(value, digits = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function angleDiff(a, b) {
  let diff = Math.abs(a - b) % 360;
  if (diff > 180) diff = 360 - diff;
  return diff;
}

export function circularMeanDeg(entries) {
  let sx = 0;
  let sy = 0;
  let total = 0;
  for (const entry of entries) {
    if (typeof entry.dir !== 'number' || !Number.isFinite(entry.dir)) continue;
    const weight = entry.weight > 0 ? entry.weight : 1;
    const rad = (entry.dir * Math.PI) / 180;
    sx += Math.sin(rad) * weight;
    sy += Math.cos(rad) * weight;
    total += weight;
  }
  if (!total) return null;
  return ((Math.atan2(sx, sy) * 180) / Math.PI + 360) % 360;
}

export function vectorDiffKt(speedA, dirA, speedB, dirB) {
  if (speedA == null || dirA == null || speedB == null || dirB == null) return null;
  const radA = (dirA * Math.PI) / 180;
  const radB = (dirB * Math.PI) / 180;
  const uA = speedA * Math.sin(radA);
  const vA = speedA * Math.cos(radA);
  const uB = speedB * Math.sin(radB);
  const vB = speedB * Math.cos(radB);
  return Math.hypot(uB - uA, vB - vA) / 1.852;
}

export function hypsometricAlt(hpa, pressureMsl) {
  const p0 = pressureMsl != null && pressureMsl >= 950 && pressureMsl <= 1050 ? pressureMsl : 1013.25;
  if (hpa >= p0) return 60;
  return Math.max(60, 44330 * (1 - (hpa / p0) ** 0.1903));
}

export function deriveCeiling(row) {
  const temp = num(row.temp);
  const dewp = num(row.dewp);
  const lowCloud = num(row.lowCloud);
  const midCloud = num(row.midCloud);
  const totalCloud = num(row.cloud);
  const visKm = num(row.visKm);
  const code = num(row.code) ?? 0;
  const pblHeight = num(row.pblHeight);
  const pressureMsl = num(row.pressureMsl);
  const cape = num(row.cape) ?? 0;
  const windDir = num(row.windDir);
  const isColdNortherly = temp != null && temp < 20.5 && windDir != null && (windDir >= 315 || windDir <= 45);

  const lcl = temp != null && dewp != null
    ? clamp(Math.round(125 * Math.max(0, temp - dewp)), 60, 4500)
    : null;

  const pack = (res) => {
    const hasLowScud = Boolean(
      res.scatteredBaseM != null
      && res.scatteredBaseM <= 450
      && (res.ceilingM == null || res.ceilingM >= res.scatteredBaseM + 180),
    );
    return { ...res, hasLowScud };
  };

  if ([45, 48].includes(code) || (visKm != null && visKm < 1.2)) {
    const fogCeiling = clamp(Math.round((visKm ?? 0.8) * 110), 60, 180);
    return pack({
      ceilingM: fogCeiling,
      scatteredBaseM: fogCeiling,
      ceilingType: 'OVC',
      ceilingSource: 'fog-cap',
      lcl,
    });
  }

  // Scan pressure levels for BKN/OVC saturation base.
  // Distinguish shallow sub-cloud rain-evaporation scud (975/950 hPa wet while 925/900 hPa are dry, e.g. Dec 11
  // VMMC FEW006 SCT015 BKN045) from a genuine deep stratus deck!
  const rh925 = num(row.rh925);
  const rh900 = num(row.rh900);
  const upperDry = rh925 != null && rh925 < 88 && (rh900 == null || rh900 < 86);
  let plBase = null;
  let plMidLowBase = null;
  let scudPlBase = null;
  let plSamples = 0;
  let prev = null;
  for (const level of PRESSURE_LEVELS) {
    const rh = num(row[level.rhKey]);
    if (rh == null) continue;
    plSamples += 1;
    const alt = num(row[level.ghKey]) ?? hypsometricAlt(level.hpa, pressureMsl) ?? level.stdAlt;
    if (rh >= level.rhCrit) {
      let crossing = Math.round(alt);
      if (prev && prev.rh < prev.rhCrit && rh > prev.rh) {
        const ratio = (level.rhCrit - prev.rh) / (rh - prev.rh);
        crossing = Math.round(prev.alt + (alt - prev.alt) * clamp(ratio, 0, 1));
      }
      if (level.hpa >= 950 && upperDry && (visKm == null || visKm >= 3.0)) {
        if (scudPlBase == null) scudPlBase = crossing;
      } else if (level.hpa >= 975) {
        if ((lowCloud != null && lowCloud >= 65) || (lcl != null && lcl <= 320 && !isColdNortherly)) {
          if (plBase == null) plBase = crossing;
        } else if (scudPlBase == null) {
          scudPlBase = crossing;
        }
      } else if (plBase == null) {
        plBase = crossing;
      }
      if (level.hpa <= 925 && plMidLowBase == null) {
        plMidLowBase = crossing;
      }
    }
    prev = { alt, rh, rhCrit: level.rhCrit };
  }

  // 1. Sub-grid convective / active shower cloud base ("天开阳但云底极低" — e.g., Dec 8 warm-sector showers!)
  // IMPORTANT: Distinguish warm-sector surface-based convection (CAPE >= 80 or warm air >= 21C) & heavy downpours
  // from post-frontal cold-air stratiform rain (e.g., Dec 11: 17/16C, CAPE ~0, northerly flow), where sub-cloud
  // rain evaporation collapses surface T-Td to 1C (creating FEW/SCT scud at 150-450m) while the real BKN/OVC deck
  // sits up at 1000-1400m!
  const precip = num(row.precip) ?? 0;
  const showers = num(row.showers) ?? 0;
  const isConvectiveShower = [80, 81, 82, 95, 96, 99].includes(code) || showers >= 0.25;
  const isSurfaceConvective = [95, 96, 99].includes(code)
    || (isConvectiveShower && (cape >= 80 || (temp != null && temp >= 21 && !isColdNortherly)));
  const isHeavyDownpour = precip >= 3.5 || ([65, 67, 82].includes(code) && precip >= 2.0);
  const isColdStratiformRain = !isSurfaceConvective && !isHeavyDownpour
    && (precip >= 0.3 || [51, 53, 55, 61, 63, 80, 81].includes(code));

  if ((isSurfaceConvective || isHeavyDownpour) && lcl != null) {
    const convBase = clamp(
      pblHeight != null && pblHeight >= 100 && pblHeight < lcl + 120
        ? Math.round(lcl * 0.7 + pblHeight * 0.3)
        : lcl,
      80,
      1600,
    );
    const hasSignificantCloud = (totalCloud == null || totalCloud >= 25) || precip >= 0.7 || isConvectiveShower;
    if (hasSignificantCloud) {
      return pack({
        ceilingM: convBase,
        scatteredBaseM: convBase,
        ceilingType: isSurfaceConvective ? 'CU/CB' : 'BKN',
        ceilingSource: 'convective-lcl',
        lcl,
      });
    }
  }

  // 1b. Cold-air / stratiform sub-cloud rain evaporation regime (e.g., Dec 11: real BKN deck 1000m+, low scud 150-450m)
  if (isColdStratiformRain && isColdNortherly) {
    const scudBase = lcl != null ? clamp(Math.min(lcl, scudPlBase ?? lcl), 100, 500) : scudPlBase;
    if (visKm != null && visKm < 2.5) {
      const cap = clamp(Math.round(visKm * 140), 80, 340);
      return pack({
        ceilingM: cap,
        scatteredBaseM: Math.min(scudBase ?? cap, cap),
        ceilingType: 'OVC',
        ceilingSource: 'vis-cap',
        lcl,
      });
    }
    const trueDeck = plMidLowBase
      ?? plBase
      ?? (lowCloud != null && lowCloud >= 75 ? (visKm != null && visKm < 5 ? 650 : 900) : (totalCloud != null && totalCloud >= 80 ? 1100 : null));
    return pack({
      ceilingM: trueDeck != null ? clamp(Math.round(trueDeck), 450, 2400) : null,
      scatteredBaseM: scudBase,
      ceilingType: trueDeck != null ? (lowCloud != null && lowCloud >= 85 ? 'OVC' : 'BKN') : 'SCT',
      ceilingSource: plMidLowBase != null || plBase != null ? 'stratiform-scud' : 'cold-rain-scud',
      lcl,
    });
  }

  // 2. Low-cloud BKN / OVC (>= 50% coverage) => genuine stratiform aviation ceiling
  if (lowCloud != null && lowCloud >= 50) {
    let ceilingM = null;
    let source = 'lcl-bkn';
    let scudBase = null;

    if (plBase != null) {
      source = 'pressure-level';
      if (lcl != null && lcl < plBase && lowCloud >= 65 && (visKm == null || visKm < 12) && !(isColdNortherly && precip >= 0.2)) {
        ceilingM = Math.round(plBase * 0.65 + lcl * 0.35);
      } else {
        ceilingM = plBase;
        if (lcl != null && lcl < plBase - 180) scudBase = lcl;
      }
    } else if (plSamples >= 2 && upperDry && scudPlBase != null && (visKm == null || visKm >= 3.0)) {
      // Shallow boundary moisture under dry 925/900hPa => high BKN/mid deck with low scud, not solid 300m ceiling
      ceilingM = midCloud != null && midCloud >= 50 ? 1400 : 1100;
      scudBase = Math.min(scudPlBase, lcl ?? scudPlBase);
      source = 'pressure-scud';
    } else if (lcl != null) {
      if (isColdStratiformRain && lcl < 300 && (visKm == null || visKm >= 4.0)) {
        ceilingM = 850;
        scudBase = lcl;
        source = 'stratiform-scud';
      } else if (pblHeight != null && pblHeight >= 120 && pblHeight < lcl && lowCloud >= 65) {
        ceilingM = Math.round(lcl * 0.55 + pblHeight * 0.45);
        source = 'lcl-pbl';
      } else {
        ceilingM = lcl;
      }
    } else {
      ceilingM = lowCloud >= 85 ? 450 : 750;
      source = 'cloud-fallback';
    }

    if (visKm != null && visKm < 2.5) {
      ceilingM = Math.min(ceilingM, Math.max(80, Math.round(visKm * 140)));
      source = 'vis-cap';
    }

    ceilingM = clamp(Math.round(ceilingM), 60, 3200);
    return pack({
      ceilingM,
      scatteredBaseM: scudBase != null ? clamp(Math.round(scudBase), 80, ceilingM) : ceilingM,
      ceilingType: lowCloud >= 85 ? 'OVC' : 'BKN',
      ceilingSource: source,
      lcl,
    });
  }

  // 3. Overcast total sky (>= 85%) with light trace drizzle but lowCloud < 50% (e.g., Dec 7 mid-low BKN025-040 = 750-1200m!)
  if (totalCloud != null && totalCloud >= 85 && (code >= 51 || (lowCloud != null && lowCloud >= 20))) {
    const deckBase = plMidLowBase ?? (lcl != null ? clamp(Math.round(Math.max(lcl, 680)), 650, 1400) : 900);
    return pack({
      ceilingM: clamp(deckBase, 450, 2400),
      scatteredBaseM: lcl != null && lowCloud != null && lowCloud >= 20 ? clamp(lcl, 120, deckBase) : null,
      ceilingType: 'BKN',
      ceilingSource: plMidLowBase != null ? 'pressure-stratiform' : 'overcast-deck',
      lcl,
    });
  }

  // Heavy mist / low visibility without high lowCloud report
  if (visKm != null && visKm < 2.5) {
    const visCap = clamp(Math.round(Math.min(lcl ?? 320, visKm * 150)), 80, 360);
    return pack({
      ceilingM: visCap,
      scatteredBaseM: visCap,
      ceilingType: 'BKN',
      ceilingSource: 'vis-cap',
      lcl,
    });
  }

  // Scattered low cloud (25% - 49%): SCT base affects viewing & vertical penetration, not a hard BKN ceiling
  if (lowCloud != null && lowCloud >= 25) {
    const sctBase = clamp(Math.round(scudPlBase ?? plBase ?? lcl ?? 900), 120, 2600);
    const hasMidCeiling = midCloud != null && midCloud >= 60;
    return pack({
      ceilingM: hasMidCeiling ? 2400 : null,
      scatteredBaseM: sctBase,
      ceilingType: hasMidCeiling ? 'BKN-MID' : 'SCT',
      ceilingSource: plBase != null ? 'pressure-sct' : 'lcl-sct',
      lcl,
    });
  }

  // Few / Clear low cloud (< 25%): do NOT fabricate a low ceiling from LCL!
  if (plSamples >= 2 && plBase != null && plBase <= 1600 && (lowCloud == null || lowCloud >= 18)) {
    const rhLowSat = PRESSURE_LEVELS.some((lv) => (num(row[lv.rhKey]) ?? 0) >= 97);
    if (rhLowSat) {
      return pack({
        ceilingM: clamp(plBase, 120, 2000),
        scatteredBaseM: clamp(plBase, 120, 2000),
        ceilingType: 'BKN',
        ceilingSource: 'pressure-sat',
        lcl,
      });
    }
  }

  if (midCloud != null && midCloud >= 65) {
    return pack({
      ceilingM: 2400,
      scatteredBaseM: null,
      ceilingType: 'BKN-MID',
      ceilingSource: 'mid-cloud',
      lcl,
    });
  }

  return pack({
    ceilingM: null,
    scatteredBaseM: null,
    ceilingType: lowCloud != null && lowCloud >= 10 ? 'FEW' : 'CLR',
    ceilingSource: 'clear',
    lcl,
  });
}

export function computeWindMetrics(row, runwayHeading = RUNWAY_HEADING) {
  const wind = num(row.wind);
  const rawGust = num(row.gust);
  const gust = rawGust != null && wind != null ? Math.max(rawGust, wind) : (rawGust ?? wind);
  const windDir = num(row.windDir);
  const gustSpread = wind != null && gust != null ? round(Math.max(0, gust - wind), 1) : null;

  let runway = '—';
  let xwSustainedKt = null;
  let xwGustKt = null;
  let onCrowdWind = false;

  if (windDir != null) {
    const rwyA = ((runwayHeading % 360) + 360) % 360;
    const rwyB = (rwyA + 180) % 360;
    const d1 = angleDiff(windDir, rwyA);
    const d2 = angleDiff(windDir, rwyB);
    runway = d1 <= d2 ? '05' : '23';
    const heading = runway === '05' ? rwyA : rwyB;
    const rawAngle = angleDiff(windDir, heading);
    // Standard aviation crosswind uses mean wind + ~half gust factor (prevents NWP 1h peak gust from tripling gentle breezes)
    const swing = (wind ?? 0) >= 10 ? Math.min(12, 4 + Math.max(0, (gustSpread ?? 0) - 8) * 0.35) : 0;
    const effAngle = Math.min(90, rawAngle + swing);

    if (wind != null) {
      xwSustainedKt = round((wind * Math.abs(Math.sin((rawAngle * Math.PI) / 180))) / 1.852, 1);
    }
    if (gust != null) {
      const effWindForXw = wind != null ? wind + 0.45 * Math.max(0, gust - wind) : gust;
      xwGustKt = round((effWindForXw * Math.abs(Math.sin((effAngle * Math.PI) / 180))) / 1.852, 1);
    }
    // Zhuhai Jinwan crowd line lies NW of RWY 05/23 -> SE winds (055°–220°) push aircraft toward crowd line
    const normDir = ((windDir % 360) + 360) % 360;
    onCrowdWind = normDir >= 55 && normDir <= 220 && (xwGustKt ?? 0) >= 8;
  }

  const w80 = num(row.wind80);
  const d80 = num(row.windDir80);
  const w120 = num(row.wind120);
  const d120 = num(row.windDir120);
  const w925 = num(row.wind925);
  const d925 = num(row.windDir925);
  const w850 = num(row.wind850);

  const shear80 = vectorDiffKt(wind, windDir, w80, d80);
  const shear120 = vectorDiffKt(wind, windDir, w120, d120);
  let shearLowKt = null;
  let shearEstimated = false;
  if (shear80 != null || shear120 != null) {
    shearLowKt = round(Math.max(shear80 ?? 0, (shear120 ?? 0) * 0.88), 1);
  } else if (gustSpread != null) {
    shearLowKt = round(gustSpread * 0.42, 1);
    shearEstimated = true;
  }

  const shearDisplayKt = round(vectorDiffKt(wind, windDir, w925, d925), 1);
  const wind925Kt = w925 != null ? round(w925 / 1.852, 1) : null;
  const wind850Kt = w850 != null ? round(w850 / 1.852, 1) : null;

  return {
    runway,
    wind,
    gust,
    windDir,
    gustSpread,
    xwSustainedKt,
    xwGustKt,
    xw: xwSustainedKt,
    xwGust: xwGustKt,
    onCrowdWind,
    shearLowKt,
    shearDisplayKt,
    shearEstimated,
    wind925Kt,
    wind850Kt,
  };
}

export function applyMarineFogAdjustment(row) {
  const temp = num(row.temp);
  const dewp = num(row.dewp);
  const humidity = num(row.humidity);
  const windDir = num(row.windDir);
  const wind = num(row.wind);
  const visKm = num(row.visKm);

  if (temp == null || dewp == null) {
    return { visKm, rawVisKm: visKm, marineFogRisk: false, marineFogNote: null };
  }

  const spread = Math.max(0, temp - dewp);
  const onshore = windDir != null && windDir >= 65 && windDir <= 215;
  const lightWind = wind == null || wind <= 24;
  const humid = humidity == null ? spread <= 1.6 : humidity >= 91;

  if (spread <= 1.6 && humid && onshore && lightWind) {
    const fogCap = round(2.4 + spread * 2.2, 1);
    const adjusted = visKm != null ? Math.min(visKm, fogCap) : fogCap;
    const triggered = visKm == null || adjusted < visKm - 0.3;
    return {
      visKm: adjusted,
      rawVisKm: visKm,
      marineFogRisk: true,
      marineFogNote: triggered
        ? `珠江口海雾隐患（温露差 ${spread.toFixed(1)}°C，海风偏弱，能见度保守下调至 ${adjusted.toFixed(1)}km）`
        : `珠江口海雾/轻雾高发组合（温露差 ${spread.toFixed(1)}°C）`,
    };
  }

  // Sub-cloud rain-evaporation / near-saturated boundary mist cap (e.g., Dec 11: 17/16°C northerly rain where
  // GFS/UKMO still report 18-24km visibility while real coastal METAR visibility sits at 6-9km with hazy air).
  const precip = num(row.precip) ?? 0;
  const code = num(row.code) ?? 0;
  if (spread <= 1.8 && (humidity == null || humidity >= 90) && (precip >= 0.1 || code >= 51)) {
    const mistCap = round(4.8 + spread * 2.4, 1);
    if (visKm != null && visKm > mistCap) {
      return {
        visKm: mistCap,
        rawVisKm: visKm,
        marineFogRisk: false,
        marineFogNote: `底层高湿雨雾修正（温露差 ${spread.toFixed(1)}°C，能见度下调至 ${mistCap.toFixed(1)}km）`,
      };
    }
  }

  return { visKm, rawVisKm: visKm, marineFogRisk: false, marineFogNote: null };
}

export function flightCategory(visKm, ceilingM) {
  const visSm = visKm == null ? null : visKm / 1.609;
  const ceilFt = ceilingM == null ? null : ceilingM / 0.3048;
  if ((ceilFt != null && ceilFt < 500) || (visSm != null && visSm < 1)) return 'LIFR';
  if ((ceilFt != null && ceilFt < 1000) || (visSm != null && visSm < 3)) return 'IFR';
  if ((ceilFt != null && ceilFt <= 3000) || (visSm != null && visSm <= 5)) return 'MVFR';
  return 'VFR';
}

export function weatherSeverity(code) {
  if ([95, 96, 99].includes(code)) return 5;
  if ([66, 67].includes(code)) return 4.5;
  if ([65, 82].includes(code)) return 4;
  if ([45, 48].includes(code)) return 3.5;
  if ([80, 81].includes(code)) return 3;
  if ([63].includes(code)) return 2.5;
  if ([55, 61].includes(code)) return 2;
  if (code >= 51) return 1.5;
  return 0;
}

export function estimateVisibilityKm(row) {
  const code = num(row.code) ?? 0;
  const precip = num(row.precip) ?? 0;
  const humidity = num(row.humidity);
  const temp = num(row.temp);
  const dewp = num(row.dewp);
  const spread = temp != null && dewp != null ? Math.max(0, temp - dewp) : null;

  if ([45, 48].includes(code)) return 0.8;
  if ([95, 96, 99].includes(code) || precip >= 8) return 2.5;
  if ([65, 67, 82].includes(code) || precip >= 4) return 3.8;
  if ([63, 81].includes(code) || precip >= 1.5) return 5.5;
  if ([51, 53, 55, 61, 80].includes(code) || precip >= 0.2) return 7.5;
  if (spread != null && spread <= 1.2 && (humidity == null || humidity >= 94)) return 4.5;
  if (spread != null && spread <= 2.2 && (humidity == null || humidity >= 88)) return 7.5;
  return 12.0;
}

export function parseHourlySeries(forecast) {
  const hourly = forecast?.hourly;
  if (!hourly || !Array.isArray(hourly.time)) return [];

  const pick = (key, idx) => (Array.isArray(hourly[key]) ? num(hourly[key][idx]) : null);
  const raw = [];

  for (let i = 0; i < hourly.time.length; i += 1) {
    const time = hourly.time[i];
    const date = time.slice(0, 10);
    const hour = Number(time.slice(11, 13));
    const visRaw = pick('visibility', i);
    const wind = pick('wind_speed_10m', i);
    const rawGust = pick('wind_gusts_10m', i);

    raw.push({
      time,
      date,
      hour,
      temp: pick('temperature_2m', i),
      dewp: pick('dew_point_2m', i),
      humidity: pick('relative_humidity_2m', i),
      rawPrecip: pick('precipitation', i) ?? 0,
      precipProb: pick('precipitation_probability', i),
      showers: pick('showers', i) ?? 0,
      code: pick('weather_code', i) ?? 0,
      cloud: pick('cloud_cover', i),
      lowCloud: pick('cloud_cover_low', i),
      midCloud: pick('cloud_cover_mid', i),
      highCloud: pick('cloud_cover_high', i),
      visKm: visRaw != null ? round(visRaw / 1000, 2) : null,
      wind,
      rawGust,
      windDir: pick('wind_direction_10m', i),
      cape: pick('cape', i),
      cin: pick('convective_inhibition', i),
      pressureMsl: pick('pressure_msl', i),
      pblHeight: pick('boundary_layer_height', i),
      wind80: pick('wind_speed_80m', i),
      windDir80: pick('wind_direction_80m', i),
      wind120: pick('wind_speed_120m', i),
      windDir120: pick('wind_direction_120m', i),
      wind925: pick('wind_speed_925hPa', i),
      windDir925: pick('wind_direction_925hPa', i),
      wind850: pick('wind_speed_850hPa', i),
      windDir850: pick('wind_direction_850hPa', i),
      rh975: pick('relative_humidity_975hPa', i),
      rh950: pick('relative_humidity_950hPa', i),
      rh925: pick('relative_humidity_925hPa', i),
      rh900: pick('relative_humidity_900hPa', i),
      rh850: pick('relative_humidity_850hPa', i),
      gh975: pick('geopotential_height_975hPa', i),
      gh950: pick('geopotential_height_950hPa', i),
      gh925: pick('geopotential_height_925hPa', i),
      gh900: pick('geopotential_height_900hPa', i),
      gh850: pick('geopotential_height_850hPa', i),
      modelCount: pick('model_count', i),
      spreadGust: pick('spread_gust', i),
      spreadVis: pick('spread_vis', i),
      spreadCeiling: pick('spread_ceiling', i),
    });
  }

  // Align Open-Meteo past-1h interval fields (precipitation & wind_gusts_10m at H+1 belong to [H, H+1])
  const hours = raw.map((row, idx) => {
    const next = raw[idx + 1];
    const nextIsAdjacent = next && isNextHour(row.time, next.time);
    const alignedPrecip = nextIsAdjacent ? next.rawPrecip : row.rawPrecip;
    const alignedShowers = nextIsAdjacent ? next.showers : row.showers;
    const prevPrecip = row.rawPrecip;
    const alignedGustRaw = nextIsAdjacent && next.rawGust != null ? next.rawGust : row.rawGust;
    const alignedGust = alignedGustRaw != null && row.wind != null
      ? Math.max(alignedGustRaw, row.wind)
      : (alignedGustRaw ?? row.wind);

    const visMissing = row.visKm == null;
    const baseVis = visMissing ? estimateVisibilityKm({ ...row, precip: alignedPrecip }) : row.visKm;
    const fog = applyMarineFogAdjustment({ ...row, visKm: baseVis });
    const enriched = {
      ...row,
      precip: round(alignedPrecip, 2) ?? 0,
      showers: round(alignedShowers, 2) ?? 0,
      prevPrecip: round(prevPrecip, 2) ?? 0,
      gust: alignedGust != null ? round(alignedGust, 1) : null,
      visKm: fog.visKm,
      rawVisKm: fog.rawVisKm,
      visEstimated: visMissing,
      marineFogRisk: fog.marineFogRisk,
      marineFogNote: fog.marineFogNote,
      wetRunway: alignedPrecip >= 0.8 || prevPrecip >= 1.5,
      heavyWetRunway: alignedPrecip >= 3.0 || prevPrecip >= 4.0,
    };

    const ceil = deriveCeiling(enriched);
    const windMetrics = computeWindMetrics(enriched);
    return {
      ...enriched,
      ceiling: ceil.ceilingM,
      ceilingM: ceil.ceilingM,
      scatteredBaseM: ceil.scatteredBaseM,
      ceilingType: ceil.ceilingType,
      ceilingSource: ceil.ceilingSource,
      lcl: ceil.lcl,
      cw: windMetrics,
      gustSpread: windMetrics.gustSpread,
      onCrowdWind: windMetrics.onCrowdWind,
      shearLowKt: windMetrics.shearLowKt,
      shearDisplayKt: windMetrics.shearDisplayKt,
      shearEstimated: windMetrics.shearEstimated,
      wind925Kt: windMetrics.wind925Kt,
      wind850Kt: windMetrics.wind850Kt,
      flight: flightCategory(enriched.visKm, ceil.ceilingM),
      nowcastApplied: false,
      tafAlerts: [],
    };
  });

  return hours;
}

function isNextHour(t1, t2) {
  const ms1 = Date.parse(`${t1}:00+08:00`);
  const ms2 = Date.parse(`${t2}:00+08:00`);
  return Number.isFinite(ms1) && Number.isFinite(ms2) && (ms2 - ms1) === 3600 * 1000;
}

export function recomputeDerivedHour(hour) {
  const ceil = hour.ceilingOverrideM != null
    ? {
      ceilingM: hour.ceilingOverrideM,
      scatteredBaseM: hour.scatteredBaseM ?? hour.ceilingOverrideM,
      ceilingType: hour.ceilingType === 'CLR' || hour.ceilingType === 'FEW' ? 'BKN' : hour.ceilingType,
      ceilingSource: 'nowcast',
      lcl: hour.lcl,
    }
    : deriveCeiling(hour);
  const windMetrics = computeWindMetrics(hour);
  hour.ceiling = ceil.ceilingM;
  hour.ceilingM = ceil.ceilingM;
  hour.scatteredBaseM = ceil.scatteredBaseM;
  hour.hasLowScud = Boolean(ceil.hasLowScud);
  hour.ceilingType = ceil.ceilingType;
  hour.ceilingSource = ceil.ceilingSource;
  hour.cw = windMetrics;
  hour.gustSpread = windMetrics.gustSpread;
  hour.onCrowdWind = windMetrics.onCrowdWind;
  hour.shearLowKt = windMetrics.shearLowKt;
  hour.shearDisplayKt = windMetrics.shearDisplayKt;
  hour.shearEstimated = windMetrics.shearEstimated;
  hour.wind925Kt = windMetrics.wind925Kt;
  hour.wind850Kt = windMetrics.wind850Kt;
  hour.wetRunway = (hour.precip ?? 0) >= 0.8 || (hour.prevPrecip ?? 0) >= 1.5;
  hour.heavyWetRunway = (hour.precip ?? 0) >= 3.0 || (hour.prevPrecip ?? 0) >= 4.0;
  hour.flight = flightCategory(hour.visKm, ceil.ceilingM);
  return hour;
}

function interpNumeric(a, b, t) {
  if (a == null && b == null) return null;
  if (a == null) return b;
  if (b == null) return a;
  return a + (b - a) * t;
}

function interpAngle(a, b, t) {
  if (a == null && b == null) return null;
  if (a == null) return b;
  if (b == null) return a;
  return circularMeanDeg([
    { dir: a, weight: Math.max(0.001, 1 - t) },
    { dir: b, weight: Math.max(0.001, t) },
  ]);
}

function sampleInstant(dayHours, minuteOfDay) {
  if (!dayHours.length) return null;
  const h = Math.floor(minuteOfDay / 60);
  const frac = (minuteOfDay - h * 60) / 60;
  const cur = dayHours.find((item) => item.hour === h) || dayHours[dayHours.length - 1];
  const next = dayHours.find((item) => item.hour === h + 1) || cur;

  const ceilingA = cur.ceilingM;
  const ceilingB = next.ceilingM;
  let ceilingM = null;
  if (ceilingA != null && ceilingB != null) ceilingM = Math.round(interpNumeric(ceilingA, ceilingB, frac));
  else if (ceilingA != null && frac < 0.75) ceilingM = ceilingA;
  else if (ceilingB != null && frac > 0.25) ceilingM = ceilingB;

  const sctA = cur.scatteredBaseM;
  const sctB = next.scatteredBaseM;
  let scatteredBaseM = null;
  if (sctA != null && sctB != null) scatteredBaseM = Math.round(interpNumeric(sctA, sctB, frac));
  else if (sctA != null && frac < 0.75) scatteredBaseM = sctA;
  else if (sctB != null && frac > 0.25) scatteredBaseM = sctB;

  return {
    ceilingM,
    scatteredBaseM,
    hasLowScud: Boolean(cur.hasLowScud || (frac > 0.35 && next.hasLowScud)),
    visKm: round(interpNumeric(cur.visKm, next.visKm, frac), 2),
    wind: round(interpNumeric(cur.wind, next.wind, frac), 1),
    windDir: round(interpAngle(cur.windDir, next.windDir, frac), 1),
    temp: round(interpNumeric(cur.temp, next.temp, frac), 1),
    dewp: round(interpNumeric(cur.dewp, next.dewp, frac), 1),
    humidity: round(interpNumeric(cur.humidity, next.humidity, frac), 0),
    cloud: round(interpNumeric(cur.cloud, next.cloud, frac), 0),
    lowCloud: round(interpNumeric(cur.lowCloud, next.lowCloud, frac), 0),
    cape: round(interpNumeric(cur.cape, next.cape, frac), 0),
    shearLowKt: round(interpNumeric(cur.shearLowKt, next.shearLowKt, frac), 1),
    shearDisplayKt: round(interpNumeric(cur.shearDisplayKt, next.shearDisplayKt, frac), 1),
    wind925Kt: round(interpNumeric(cur.wind925Kt, next.wind925Kt, frac), 1),
    wind850Kt: round(interpNumeric(cur.wind850Kt, next.wind850Kt, frac), 1),
    marineFogRisk: Boolean(cur.marineFogRisk || (frac > 0.35 && next.marineFogRisk)),
    nowcastApplied: Boolean(cur.nowcastApplied || next.nowcastApplied),
  };
}

export function extractShowWindowMetrics(dayHours, startMin, endMin) {
  if (!Array.isArray(dayHours) || !dayHours.length) return null;
  const midMin = (startMin + endMin) / 2;
  const s = sampleInstant(dayHours, startMin);
  const m = sampleInstant(dayHours, midMin);
  const e = sampleInstant(dayHours, endMin);
  if (!m) return null;

  const blendMin = (key) => {
    const vals = [s?.[key], m?.[key], e?.[key]].filter((v) => v != null);
    if (!vals.length) return null;
    const worst = Math.min(...vals);
    const center = m[key] ?? worst;
    return center * 0.65 + worst * 0.35;
  };
  const blendMax = (key) => {
    const vals = [s?.[key], m?.[key], e?.[key]].filter((v) => v != null);
    if (!vals.length) return null;
    const worst = Math.max(...vals);
    const center = m[key] ?? worst;
    return center * 0.65 + worst * 0.35;
  };

  // Overlapping aligned hourly intervals [h*60, (h+1)*60)
  const overlaps = [];
  for (const hour of dayHours) {
    const ovStart = Math.max(startMin, hour.hour * 60);
    const ovEnd = Math.min(endMin, (hour.hour + 1) * 60);
    if (ovEnd > ovStart) {
      overlaps.push({ hour, weight: (ovEnd - ovStart) / Math.max(1, endMin - startMin) });
    }
  }
  if (!overlaps.length) {
    const nearest = dayHours.reduce((best, h) => (
      Math.abs(h.hour * 60 + 30 - midMin) < Math.abs(best.hour * 60 + 30 - midMin) ? h : best
    ), dayHours[0]);
    overlaps.push({ hour: nearest, weight: 1 });
  }

  let precipWeighted = 0;
  let precipPeak = 0;
  let gustWeighted = 0;
  let gustWeightSum = 0;
  let gustPeak = null;
  let wetRunway = false;
  let heavyWetRunway = false;
  let worstCode = 0;
  let worstSeverity = -1;
  const tafAlerts = [];
  let ceilingType = 'CLR';

  for (const { hour, weight } of overlaps) {
    const p = hour.precip ?? 0;
    precipWeighted += p * weight;
    if (p > precipPeak) precipPeak = p;
    if (hour.gust != null) {
      gustWeighted += hour.gust * weight;
      gustWeightSum += weight;
      gustPeak = gustPeak == null ? hour.gust : Math.max(gustPeak, hour.gust);
    }
    if (hour.wetRunway) wetRunway = true;
    if (hour.heavyWetRunway) heavyWetRunway = true;
    const sev = weatherSeverity(hour.code ?? 0);
    if (sev > worstSeverity) {
      worstSeverity = sev;
      worstCode = hour.code ?? 0;
    }
    for (const alert of hour.tafAlerts || []) {
      if (!tafAlerts.some((a) => a.type === alert.type && a.station === alert.station)) {
        tafAlerts.push(alert);
      }
    }
    if (hour.ceilingType === 'OVC') ceilingType = 'OVC';
    else if (hour.ceilingType === 'CU/CB' && ceilingType !== 'OVC') ceilingType = 'CU/CB';
    else if (hour.ceilingType === 'BKN' && !['OVC', 'CU/CB'].includes(ceilingType)) ceilingType = 'BKN';
    else if (hour.ceilingType === 'SCT' && !['OVC', 'CU/CB', 'BKN'].includes(ceilingType)) ceilingType = 'SCT';
    else if (hour.ceilingType === 'BKN-MID' && ceilingType === 'CLR') ceilingType = 'BKN-MID';
  }

  const wind = round(blendMax('wind'), 1);
  const gustAvg = gustWeightSum > 0 ? gustWeighted / gustWeightSum : null;
  const gustBlended = gustPeak != null && gustAvg != null
    ? gustAvg * 0.6 + gustPeak * 0.4
    : (gustPeak ?? wind);
  const gust = gustBlended != null && wind != null
    ? round(Math.max(gustBlended, wind), 1)
    : round(gustBlended, 1);

  const windDir = m.windDir;
  const windMetrics = computeWindMetrics({
    wind,
    gust,
    windDir,
    wind80: null,
    windDir80: null,
    wind120: null,
    windDir120: null,
    wind925: null,
    windDir925: null,
    wind850: null,
  });

  const ceilingM = blendMin('ceilingM');
  const scatteredBaseM = blendMin('scatteredBaseM');
  const visKm = blendMin('visKm');
  const precip = round(precipWeighted * 0.6 + precipPeak * 0.4, 2);

  return {
    ceilingM: ceilingM != null ? Math.round(ceilingM) : null,
    scatteredBaseM: scatteredBaseM != null ? Math.round(scatteredBaseM) : null,
    hasLowScud: Boolean(s?.hasLowScud || m.hasLowScud || e?.hasLowScud),
    ceilingType,
    visKm: visKm != null ? round(visKm, 1) : null,
    wind,
    gust,
    windDir: windDir != null ? Math.round(windDir) : null,
    gustSpread: windMetrics.gustSpread,
    runway: windMetrics.runway,
    xwSustainedKt: windMetrics.xwSustainedKt,
    xwGustKt: windMetrics.xwGustKt,
    onCrowdWind: windMetrics.onCrowdWind,
    shearLowKt: round(blendMax('shearLowKt'), 1),
    shearDisplayKt: round(blendMax('shearDisplayKt'), 1),
    wind925Kt: round(blendMax('wind925Kt'), 1),
    wind850Kt: round(blendMax('wind850Kt'), 1),
    precip,
    wetRunway,
    heavyWetRunway,
    code: worstCode,
    cape: round(blendMax('cape'), 0),
    temp: m.temp,
    dewp: m.dewp,
    humidity: m.humidity,
    cloud: m.cloud,
    lowCloud: m.lowCloud,
    marineFogRisk: Boolean(s?.marineFogRisk || m.marineFogRisk || e?.marineFogRisk),
    nowcastApplied: Boolean(s?.nowcastApplied || m.nowcastApplied || e?.nowcastApplied),
    tafAlerts,
    hoursUsed: overlaps.map((o) => o.hour.hour),
  };
}
