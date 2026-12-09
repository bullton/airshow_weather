#!/usr/bin/env node
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const opts = {
    date: 'today',
    format: 'text',
    url: (process.env.ZH_WEATHER_URL || 'http://127.0.0.1:8787').replace(/\/+$/, ''),
    force: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--date' && argv[i + 1]) opts.date = argv[++i];
    else if (arg === '--format' && argv[i + 1]) opts.format = argv[++i].toLowerCase();
    else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i].replace(/\/+$/, '');
    else if (arg === '--force') opts.force = true;
    else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node fetch-brief.mjs [--date today|tomorrow|all|YYYY-MM-DD] [--format text|json] [--url http://127.0.0.1:8787] [--force]');
      process.exit(0);
    }
  }
  return opts;
}

async function fetchFromLocalServer(opts) {
  const params = new URLSearchParams({
    date: opts.date,
    format: opts.format === 'json' ? 'json' : 'text',
  });
  if (opts.force) params.set('force', '1');
  const endpoint = `${opts.url}/api/broadcast?${params}`;
  const res = await fetch(endpoint, {
    signal: AbortSignal.timeout(8000),
    headers: { accept: opts.format === 'json' ? 'application/json' : 'text/plain' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return opts.format === 'json' ? JSON.stringify(await res.json(), null, 2) : await res.text();
}

function findEngineDir() {
  const candidates = [
    process.env.ZH_WEATHER_DIR ? path.join(process.env.ZH_WEATHER_DIR, 'engine') : null,
    path.resolve(__dirname, '../../../engine'),
    '/Users/bullton/Documents/Coding/zh_weather/engine',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'broadcast.mjs'))) return dir;
  }
  return null;
}

async function getJson(url, timeout = 25000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    headers: { accept: 'application/json', 'user-agent': 'zhuhai-airshow-openclaw-skill/1.0' },
  });
  if (!res.ok) {
    const err = new Error(`${res.status} ${res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function fallbackDirectCompute(opts) {
  const engineDir = findEngineDir();
  if (!engineDir) {
    throw new Error(
      `无法连接研判台服务 (${opts.url})，且未找到本地 engine/ 目录。请先启动 node server.mjs 或设置环境变量 ZH_WEATHER_URL / ZH_WEATHER_DIR。`,
    );
  }

  const meteo = await import(pathToFileURL(path.join(engineDir, 'meteo.mjs')).href);
  const consensusMod = await import(pathToFileURL(path.join(engineDir, 'consensus.mjs')).href);
  const broadcastMod = await import(pathToFileURL(path.join(engineDir, 'broadcast.mjs')).href);

  const site = { name: '珠海金湾机场', icao: 'ZGSD', lat: 22.006, lon: 113.376, runway: '05/23', runwayHeading: 47 };
  const models = [
    { key: 'best', id: 'best_match' },
    { key: 'ecmwf', id: 'ecmwf_ifs025' },
    { key: 'gfs', id: 'gfs_seamless' },
    { key: 'metno', id: 'metno_seamless' },
    { key: 'ukmo', id: 'ukmo_seamless' },
    { key: 'cma', id: 'cma_grapes_global' },
  ];
  const tiers = [meteo.HOURLY_ALL, [...meteo.HOURLY_CORE, ...meteo.HOURLY_BOUNDARY], meteo.HOURLY_CORE];

  const forecasts = {};
  await Promise.all(models.map(async (m) => {
    for (let t = 0; t < tiers.length; t += 1) {
      const p = new URLSearchParams({
        latitude: String(site.lat),
        longitude: String(site.lon),
        hourly: tiers[t].join(','),
        timezone: 'Asia/Shanghai',
        start_date: '2026-12-06',
        end_date: '2026-12-15',
        models: m.id,
      });
      try {
        const d = await getJson(`https://api.open-meteo.com/v1/forecast?${p}`, 30000);
        forecasts[m.key] = { timezone: d.timezone || 'Asia/Shanghai', hourly: d.hourly || null };
        break;
      } catch (err) {
        if (err?.status !== 400 || t === tiers.length - 1) break;
      }
    }
  }));

  if (!forecasts.best && !forecasts.ecmwf) {
    throw new Error('直接拉取 Open-Meteo 失败，请检查网络连接。');
  }
  forecasts.consensus = consensusMod.buildWeightedConsensus(forecasts);

  const [metarRaw, tafRaw] = await Promise.all([
    getJson('https://aviationweather.gov/api/data/metar?ids=VMMC,VHHH,ZGSZ&format=json&hours=4', 20000).catch(() => []),
    getJson('https://aviationweather.gov/api/data/taf?ids=VMMC,VHHH,ZGSZ&format=json', 20000).catch(() => []),
  ]);

  const dedupe = (arr, keyField) => {
    const map = new Map();
    for (const r of Array.isArray(arr) ? arr : []) {
      if (!r?.icaoId) continue;
      const prev = map.get(r.icaoId);
      if (!prev || String(r[keyField] || '') > String(prev[keyField] || '')) map.set(r.icaoId, r);
    }
    return [...map.values()];
  };

  const data = {
    generatedAt: new Date().toISOString(),
    site,
    forecast: forecasts,
    aviation: {
      metar: dedupe(metarRaw, 'reportTime').map((r) => ({
        icaoId: r.icaoId,
        name: r.name || r.icaoId,
        reportTime: r.reportTime,
        temp: r.temp,
        dewp: r.dewp,
        wdir: r.wdir,
        wspd: r.wspd,
        wgst: r.wgst ?? null,
        visib: r.visib,
        cover: r.cover,
        clouds: r.clouds || [],
        fltCat: r.fltCat || '—',
        rawOb: r.rawOb || '',
      })),
      taf: dedupe(tafRaw, 'issueTime'),
    },
  };

  const payload = broadcastMod.buildBroadcastPayload(data, { dateSpec: opts.date, nowIso: data.generatedAt });
  return opts.format === 'json' ? JSON.stringify(payload, null, 2) : payload.text;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  try {
    const out = await fetchFromLocalServer(opts);
    process.stdout.write(out.endsWith('\n') ? out : `${out}\n`);
  } catch {
    try {
      const out = await fallbackDirectCompute(opts);
      process.stdout.write(out.endsWith('\n') ? out : `${out}\n`);
    } catch (err) {
      console.error(`[zhuhai-airshow-weather] 获取数据失败：${err.message || err}`);
      process.exit(1);
    }
  }
}

main();
