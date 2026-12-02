#!/usr/bin/env node
// Downloads the open wildfire data behind /incendios-forestales-hoy/ and
// /en/wildfires-today/ into data/fires.json; build/generate.js then renders
// both pages from it. Run every day by .github/workflows/fires.yml.
//
// Sources (both public, no key):
// - EFFIS current burnt areas (European Forest Fire Information System,
//   Copernicus): satellite-mapped burnt area of each fire, with municipality,
//   province and date. It sends no CORS headers, so a browser cannot read it:
//   that is why the pages are built from a daily snapshot instead of live.
//   https://api.effis.emergency.copernicus.eu/rest/2/burntareas/current/
// - NIFC WFIGS current incident locations (US National Interagency Fire
//   Center): size in acres, containment and point of origin of each US fire.
//   https://data-nifc.opendata.arcgis.com/
//
// A source that fails keeps its previous data, so a bad day never empties a
// page; the script always exits 0 so the scheduled job does not go red for a
// third-party outage (it prints what failed).
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'data', 'fires.json');
const EFFIS = 'https://api.effis.emergency.copernicus.eu/rest/2/burntareas/current/';
const NIFC = 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Incident_Locations_Current/FeatureServer/0/query';
const ACRE_HA = 0.40468564224;

const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan',
  MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire',
  NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio',
  OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia',
  WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia', PR: 'Puerto Rico',
};

function isoDay(d) {
  return d.toISOString().slice(0, 10);
}

async function getJson(url, attempts = 3) {
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'hectareometro.com fires snapshot' }, signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (i === attempts) throw err;
      await new Promise(r => setTimeout(r, 3000 * i));
    }
  }
}

// "0445 CROSSWHITE" → "Crosswhite"; names already in mixed case stay as they are.
function fireName(raw) {
  const s = String(raw || '').replace(/^\d{2,5}\s+/, '').replace(/\s*\([^)]*\d[^)]*\)/g, '').trim();
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s\-'(])([a-z])/g, (m, a, b) => a + b.toUpperCase());
}

function round(v, d) {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

// EFFIS writes «Mierla, La»; outside the EU it has no names at all («N.A.»).
function effisPlace(raw) {
  const s = String(raw || '').trim();
  if (!s || s === 'N.A.') return '';
  const m = s.match(/^(.+), (La|El|Los|Las|L'|O|A|Os|As|Le|Les|Il|Lo|Les)$/);
  return m ? `${m[2]}${m[2].endsWith("'") ? '' : ' '}${m[1]}` : s;
}

async function effis(params) {
  const qs = new URLSearchParams(params).toString();
  const data = await getJson(`${EFFIS}?${qs}`);
  return (data.results || []).map(r => ({
    name: effisPlace(r.commune),
    place: effisPlace(r.province),
    country: r.countryful || r.country || '',
    cc: r.country || '',
    date: String(r.firedate || '').slice(0, 10),
    ha: Math.round(Number(r.area_ha) || 0),
    lat: round(r.centroid.coordinates[1], 4),
    lon: round(r.centroid.coordinates[0], 4),
  })).filter(f => f.ha > 0);
}

async function nifc(where, count) {
  const qs = new URLSearchParams({
    where,
    outFields: 'IncidentName,IncidentSize,PercentContained,FireDiscoveryDateTime,POOState,POOCounty',
    orderByFields: 'IncidentSize DESC',
    resultRecordCount: String(count),
    returnGeometry: 'true',
    outSR: '4326',
    f: 'json',
  }).toString();
  const data = await getJson(`${NIFC}?${qs}`);
  if (data.error) throw new Error(JSON.stringify(data.error));
  return (data.features || []).filter(f => f.geometry && f.attributes.IncidentSize > 0).map(f => {
    const a = f.attributes;
    const st = String(a.POOState || '').replace(/^US-/, '');
    const county = a.POOCounty ? `${a.POOCounty} County` : '';
    return {
      name: fireName(a.IncidentName),
      place: [county, US_STATES[st] || st].filter(Boolean).join(', '),
      country: 'United States',
      cc: 'US',
      date: a.FireDiscoveryDateTime ? isoDay(new Date(a.FireDiscoveryDateTime)) : '',
      acres: Math.round(a.IncidentSize),
      ha: Math.round(a.IncidentSize * ACRE_HA),
      contained: a.PercentContained === null || a.PercentContained === undefined ? null : Math.round(a.PercentContained),
      lat: round(f.geometry.y, 4),
      lon: round(f.geometry.x, 4),
    };
  });
}

async function main() {
  const now = new Date();
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) { /* first run */ }
  // Before March the year has barely started: rank last year's fires instead.
  const year = now.getUTCMonth() < 2 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const monthAgo = isoDay(new Date(now.getTime() - 30 * 864e5));
  const twoMonthsAgo = new Date(now.getTime() - 60 * 864e5).toISOString().replace('T', ' ').slice(0, 19);

  const out = { fetchedAt: now.toISOString(), year, es: {}, eu: {}, us: {} };
  const failures = [];
  const keep = (key, sub) => (previous[key] && previous[key][sub]) || [];

  try {
    out.es.recent = await effis({ country: 'ES', firedate__gte: monthAgo, area_ha__gte: '10', ordering: '-firedate', limit: '15' });
    out.es.top = await effis({ country: 'ES', firedate__gte: yearStart, firedate__lte: yearEnd, ordering: '-area_ha', limit: '10' });
    const eu = await effis({ firedate__gte: yearStart, firedate__lte: yearEnd, ordering: '-area_ha', limit: '16' });
    out.eu.top = eu.filter(f => f.cc !== 'ES').slice(0, 8);
    out.effisOk = true;
  } catch (err) {
    failures.push(`EFFIS: ${err.message}`);
    out.es.recent = keep('es', 'recent');
    out.es.top = keep('es', 'top');
    out.eu.top = keep('eu', 'top');
    out.effisOk = false;
  }

  try {
    out.us.active = await nifc(`IncidentTypeCategory='WF' AND IncidentSize >= 100 AND FireOutDateTime IS NULL AND (PercentContained IS NULL OR PercentContained < 100) AND FireDiscoveryDateTime >= TIMESTAMP '${twoMonthsAgo}'`, 15);
    out.us.top = await nifc(`IncidentTypeCategory='WF' AND FireDiscoveryDateTime >= TIMESTAMP '${yearStart} 00:00:00' AND FireDiscoveryDateTime <= TIMESTAMP '${yearEnd} 23:59:59'`, 10);
    out.nifcOk = true;
  } catch (err) {
    failures.push(`NIFC: ${err.message}`);
    out.us.active = keep('us', 'active');
    out.us.top = keep('us', 'top');
    out.nifcOk = false;
  }

  // Nothing new since the last run (same fires, same areas): leave the file
  // untouched so the daily job does not commit a timestamp-only change.
  const strip = o => JSON.stringify({ ...o, fetchedAt: null });
  if (previous.fetchedAt && strip(previous) === strip(out)) {
    console.log('fires: no changes');
  } else {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
    console.log(`fires: written (ES recent ${out.es.recent.length}, ES ${year} ${out.es.top.length}, EU ${out.eu.top.length}, US active ${out.us.active.length}, US ${year} ${out.us.top.length})`);
  }
  failures.forEach(f => console.log(`fires: kept previous data, ${f}`));
}

main().catch(err => {
  console.log(`fires: unexpected error, nothing written: ${err.message}`);
});
