// Regina pipeline corridor dashboard: building change 2016 -> 2024 near pipelines.
// Static data in data/ comes from build_data.py; air photos come live from the City of Regina WMS.
'use strict';

const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const fmt = (n) => n.toLocaleString('en-CA');
const $ = (id) => document.getElementById(id);

const CLASSES = [
  { key: 'N', label: 'New', color: css('--c-new'), desc: 'in 2024, not in 2016' },
  { key: 'R', label: 'Removed', color: css('--c-removed'), desc: 'in 2016, not in 2024' },
  { key: 'M', label: 'Modified', color: css('--c-modified'), desc: 'footprint changed' },
  { key: 'U', label: 'Unchanged', color: css('--c-unchanged'), desc: 'same in both years' },
];
const CLS = Object.fromEntries(CLASSES.map((c) => [c.key, c]));
const VERDICTS = [
  { key: 'real', label: 'Confirmed real', dash: null, weight: 2.5 },
  { key: 'unsure', label: 'Unsure', dash: '1 4', weight: 2 },
  { key: 'false', label: 'False detection', dash: '5 4', weight: 2 },
  { key: 'none', label: 'Not reviewed', dash: null, weight: 1 },
];
const SUB_COLOR = { gas: css('--p-gas'), oil: css('--p-oil'), hvp: css('--p-liquid'), lvp: css('--p-liquid'),
  misc: css('--p-liquid'), unk: css('--p-unk') };
const STATUS_DASH = { op: null, uc: '10 6', disc: '7 6', aban: '1 6' };
const BANDS = [0, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
const WMS = (y) => `https://opengis.regina.ca/arcgis/services/Imagery/Airphoto_Regina_${y}_7_5cm/ImageServer/WMSServer`;

const state = {
  classOn: { N: true, R: true, M: true, U: true },
  verdictOn: { real: true, unsure: true, false: true, none: true },
  reliable: true, opacity: 0.8, dmin: 0, dmax: 1000,
  subOn: {}, statusOn: {}, swipeX: 0.5, swipe: false,
  colorBy: 'class', sarOnly: false, sarY0: 2016, sarY1: 2024,
};
// Sentinel-1 step year (first acquisition after the change), one teal step per year, light -> dark
const SAR_YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024];
const SAR_RAMP = ['#C8E3DF', '#A6D3CD', '#84C3BB', '#5FB4A9', '#3A9E90', '#2E8578', '#286C61', '#22534A', '#1B3B35'];
const sarYear = (b) => (b.p.sh ? +b.p.sh.slice(0, 4) : null);
const fmtDate = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('en-CA', { day: 'numeric', month: 'short', year: 'numeric' });
let meta, buildings = [], pipeFeatures = [], pipeById = {}, groupOn = [];

// ---------------------------------------------------------------- map
const map = L.map('map', { zoomControl: true, maxZoom: 21, preferCanvas: true }).setView([50.45, -104.6], 11);
L.control.scale({ imperial: false }).addTo(map);
const bases = {
  osm: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    { maxZoom: 21, maxNativeZoom: 19, attribution: '© OpenStreetMap contributors' }),
  // Esri Light Gray has detail to zoom 16 only; tiles are scaled up beyond that
  gray: L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 21, maxNativeZoom: 16, attribution: 'Basemap © Esri, HERE, Garmin, © OpenStreetMap contributors' }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 21, maxNativeZoom: 16 }),
  ]),
  topo: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 21, maxNativeZoom: 19, attribution: 'Basemap © Esri, HERE, Garmin, USGS, © OpenStreetMap contributors' }),
  esri: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 21, maxNativeZoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' }),
};
let base = bases.osm.addTo(map);
document.querySelectorAll('#basemaps button').forEach((b) => b.addEventListener('click', () => {
  map.removeLayer(base); base = bases[b.dataset.base].addTo(map);
  document.querySelectorAll('#basemaps button').forEach((x) => x.classList.toggle('active', x === b));
}));

for (const [name, z] of [['img2016', 210], ['img2024', 220], ['corridorPane', 390], ['bldgPane', 410], ['pipePane', 450]]) {
  map.createPane(name).style.zIndex = z;
}
const imagery = {};
for (const y of ['2016', '2024']) {
  imagery[y] = L.tileLayer.wms(WMS(y), {
    layers: '0', styles: '', format: 'image/png', transparent: true, version: '1.3.0', tileSize: 512,
    maxZoom: 21, minZoom: 12, pane: `img${y}`, attribution: `${y} air photo © City of Regina`,
  });
}

// ---------------------------------------------------------------- swipe
const swipeBar = $('swipe-bar');
function clipImagery() {
  const p16 = map.getPane('img2016'), p24 = map.getPane('img2024');
  if (!state.swipe) { p16.style.clip = p24.style.clip = ''; return; }
  const size = map.getSize();
  const x = Math.round(size.x * state.swipeX);
  const nw = map.containerPointToLayerPoint([0, 0]), se = map.containerPointToLayerPoint(size);
  const cx = map.containerPointToLayerPoint([x, 0]).x;
  p16.style.clip = `rect(${nw.y}px, ${cx}px, ${se.y}px, ${nw.x}px)`;
  p24.style.clip = `rect(${nw.y}px, ${se.x}px, ${se.y}px, ${cx}px)`;
  swipeBar.style.left = `${x}px`;
}
map.on('move zoom resize', clipImagery);
(() => {
  const handle = swipeBar.querySelector('.swipe-handle');
  let dragging = false;
  handle.addEventListener('pointerdown', (e) => { dragging = true; handle.setPointerCapture(e.pointerId); map.dragging.disable(); e.stopPropagation(); });
  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const r = map.getContainer().getBoundingClientRect();
    state.swipeX = Math.min(0.98, Math.max(0.02, (e.clientX - r.left) / r.width));
    clipImagery();
  });
  const stop = () => { dragging = false; map.dragging.enable(); };
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
  L.DomEvent.disableClickPropagation(swipeBar);
})();

function setImagery() {
  for (const y of ['2016', '2024']) {
    const on = $(`img${y}`).checked;
    if (on && !map.hasLayer(imagery[y])) imagery[y].addTo(map);
    if (!on && map.hasLayer(imagery[y])) map.removeLayer(imagery[y]);
  }
  swipeBar.hidden = !state.swipe;
  clipImagery();
}
$('img2016').addEventListener('change', () => { if (!$('img2016').checked) { $('swipe').checked = state.swipe = false; } setImagery(); });
$('img2024').addEventListener('change', () => { if (!$('img2024').checked) { $('swipe').checked = state.swipe = false; } setImagery(); });
$('swipe').addEventListener('change', () => {
  state.swipe = $('swipe').checked;
  if (state.swipe) { $('img2016').checked = $('img2024').checked = true; if (map.getZoom() < 15) map.setZoom(16); }
  setImagery();
});

// ---------------------------------------------------------------- buildings
const bRenderer = L.canvas({ pane: 'bldgPane', padding: 0.3, tolerance: 2 });
const bGroup = L.layerGroup().addTo(map);

function bStyle(b) {
  const v = VERDICTS.find((x) => x.key === (b.p.v || 'none'));
  if (state.colorBy === 'sar') {
    const y = sarYear(b);
    if (y === null) return { renderer: bRenderer, color: '#A6A6A6', weight: 0.8, dashArray: v.dash, opacity: state.opacity * 0.6,
      fillColor: '#D9D9D9', fillOpacity: state.opacity * 0.2 };
    const c = SAR_RAMP[y - SAR_YEARS[0]];
    return { renderer: bRenderer, color: c, weight: Math.max(v.weight, 1.5), dashArray: v.dash, opacity: state.opacity,
      fillColor: c, fillOpacity: state.opacity * 0.75 };
  }
  const c = CLS[b.p.s].color;
  return { renderer: bRenderer, color: c, weight: v.weight, dashArray: v.dash, opacity: state.opacity,
    fillColor: c, fillOpacity: state.opacity * 0.45 };
}

function distanceOf(b) {
  let m = Infinity;
  const d = b.p.d;
  for (let i = 0; i < d.length; i++) if (groupOn[i] && d[i] >= 0 && d[i] < m) m = d[i];
  return m;
}
function passesAttr(b) {
  if (state.sarOnly) {
    const y = sarYear(b);
    if (y === null || y < state.sarY0 || y > state.sarY1) return false;
  }
  return (!state.reliable || b.p.r === 1) && state.verdictOn[b.p.v || 'none'];
}
function inRange(dist) {
  return dist >= state.dmin && (dist < state.dmax || (state.dmax >= 1000 && dist <= 1000));
}

function popupHtml(b) {
  const p = b.p, c = CLS[p.s];
  const pipe = pipeById[p.pid];
  const v = p.v ? `${VERDICTS.find((x) => x.key === p.v).label}${p.n ? ` – ${p.n}` : ''} (sheet #${p.rid})` : 'Not reviewed';
  const dist = Number.isFinite(b.dist) ? `${fmt(b.dist)} m` : 'no shown pipeline within 1.5 km';
  const ll = b.layer.getBounds().getCenter();
  return `<div class="pop"><h4><span class="sw" style="border-color:${c.color};background:${c.color}66"></span>${c.label} building</h4>
    ${thumbsHtml(b)}
    ${p.sh ? `<div class="sar-chart" data-bid="${b.i}">${b.chart || '<div class="muted small">Loading radar series…</div>'}</div>` : ''}
    <dl>
    <dt>Area</dt><dd>${fmt(p.a)} m²</dd>
    <dt>Reliable</dt><dd>${p.r ? 'Yes' : 'No – one year lacks imagery or < 40 m²'}</dd>
    <dt>Overlap / IoU</dt><dd>${p.ov} / ${p.iou}</dd>
    <dt>Nearest shown pipeline</dt><dd>${dist}</dd>
    <dt>Nearest pipeline</dt><dd>${pipe ? `${esc(pipe.PIPELINENAME || pipe.LICENCENUMBER)} (${esc(pipe.SUBSTANCE || 'substance not recorded')}, ${esc(pipe.SEGMENTSTATUS)}) – ${p.pm} m` : '–'}</dd>
    <dt>Visual review</dt><dd>${esc(v)}</dd>
    <dt>Sentinel-1 change</dt><dd>${sarText(p)}</dd>${p.pc ? `
    <dt>Photo check of date</dt><dd>${esc(PC_TEXT[p.pc] || p.pc)}${p.pb ? ` (photos: ${p.pb.startsWith('2015-') ? `under way in 2016, built by ${esc(p.pb.slice(5))}` : `empty in ${esc(p.pb.slice(0, 4))}, built by ${esc(p.pb.slice(5))}`})` : ''}</dd>` : ''}
    <dt>Location</dt><dd>${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}</dd></dl></div>`;
}
// ---------------------------------------------------------------- popup: before/after photos + radar step chart
const PHOTO_YEARS = [2014, 2016, 2018, 2020, 2023, 2024];   // City air photos on opengis.regina.ca
function photoPair(b) {
  const y = sarYear(b);
  if (y === null) return [2016, 2024];
  const before = PHOTO_YEARS.filter((x) => x < y), after = PHOTO_YEARS.filter((x) => x > y);
  return [before.length ? before[before.length - 1] : PHOTO_YEARS[0], after.length ? after[0] : 2024];
}
function rings(ll) { return Array.isArray(ll[0]) ? ll.flatMap(rings) : [ll]; }
function thumbsHtml(b) {
  const PX = 400;   // requested size; shown at half for sharpness on high-DPI screens
  const bounds = b.layer.getBounds();
  const pr = (ll) => L.CRS.EPSG3857.project(ll);
  const sw = pr(bounds.getSouthWest()), ne = pr(bounds.getNorthEast());
  const cx = (sw.x + ne.x) / 2, cy = (sw.y + ne.y) / 2;
  // square window: building plus margin, at least ~60 m on the ground (3857 metres are stretched by 1/cos(lat))
  const k = 1 / Math.cos(bounds.getCenter().lat * Math.PI / 180);
  const half = Math.max((ne.x - sw.x) / 2, (ne.y - sw.y) / 2, 30 * k) + 18 * k;
  const bbox = [cx - half, cy - half, cx + half, cy + half];
  const toPx = (ll) => { const q = pr(ll); return `${((q.x - bbox[0]) / (2 * half) * PX).toFixed(1)},${((bbox[3] - q.y) / (2 * half) * PX).toFixed(1)}`; };
  const outline = rings(b.layer.getLatLngs()).map((r) => `<polygon points="${r.map(toPx).join(' ')}"/>`).join('');
  const [y0, y1] = photoPair(b);
  const dated = sarYear(b) !== null;
  const fig = (y, label) => `<figure class="thumb">
      <div class="img"><img alt="${y} air photo" loading="lazy"
        src="${WMS(y)}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=0&STYLES=&CRS=EPSG:3857&BBOX=${bbox.map((v) => v.toFixed(1)).join(',')}&WIDTH=${PX}&HEIGHT=${PX}&FORMAT=image/jpeg">
        <svg viewBox="0 0 ${PX} ${PX}" aria-hidden="true">${outline}</svg></div>
      <figcaption><b>${label}</b> ${y} air photo</figcaption></figure>`;
  return `<div class="thumbs">${fig(y0, 'Before')}${fig(y1, 'After')}</div>
    <div class="muted small thumbs-note">${dated ? `Photos either side of the radar date (${sarYear(b)})` : 'First and last photo of the study period'}</div>`;
}

let sarSeries = null;
async function loadSeries() {
  if (!sarSeries) sarSeries = getJSON('data/sar_series.json');
  return sarSeries;
}
function sarChart(b, ser) {
  const rec = ser.b[b.i];
  if (!rec) return '<div class="muted small">No radar series for this building.</div>';
  const [tr, vals] = rec;
  const pts = ser.dates[tr].map((d, i) => [new Date(`${d}T00:00:00`).getTime(), vals[i], d]).filter((q) => q[1] !== null);
  const W = 400, H = 110, m = { l: 30, r: 8, t: 8, b: 18 };
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
  const ys = pts.map((q) => q[1]).sort((a, c) => a - c);
  const lo = Math.floor(ys[Math.floor(ys.length * 0.02)] - 0.5), hi = Math.ceil(ys[Math.ceil(ys.length * 0.98) - 1] + 0.5);
  const X = (t) => m.l + (t - t0) / (t1 - t0) * (W - m.l - m.r);
  const Y = (v) => m.t + (hi - Math.min(hi, Math.max(lo, v))) / (hi - lo) * (H - m.t - m.b);
  const sl = new Date(`${b.p.sl}T00:00:00`).getTime(), sh = new Date(`${b.p.sh}T00:00:00`).getTime();
  const before = pts.filter((q) => q[0] <= sl), after = pts.filter((q) => q[0] >= sh);
  const mean = (a) => a.reduce((s, q) => s + q[1], 0) / a.length;
  const lvl = (a, x0, x1) => a.length ? `<line class="lvl" x1="${X(x0)}" x2="${X(x1)}" y1="${Y(mean(a))}" y2="${Y(mean(a))}"/>` : '';
  const yearTicks = [];
  for (let y = new Date(t0).getFullYear() + 1; y <= new Date(t1).getFullYear(); y++) {
    const x = X(new Date(`${y}-01-01T00:00:00`).getTime());
    yearTicks.push(`<line class="grid" x1="${x}" x2="${x}" y1="${m.t}" y2="${H - m.b}"/>`
      + (y % 2 === 0 ? `<text x="${x}" y="${H - 5}" text-anchor="middle">${y}</text>` : ''));
  }
  const yTicks = [lo, 0, hi].filter((v, i, a) => a.indexOf(v) === i)
    .map((v) => `<text x="${m.l - 4}" y="${Y(v) + 3}" text-anchor="end">${v > 0 ? '+' : ''}${v}</text>`).join('');
  const dots = pts.map((q) => `<circle cx="${X(q[0]).toFixed(1)}" cy="${Y(q[1]).toFixed(1)}" r="2"><title>${q[2]}: ${q[1] > 0 ? '+' : ''}${q[1]} dB</title></circle>`).join('');
  const dir = b.p.s === 'R' ? 'darkening' : 'brightening';
  return `<div class="chart-title">Radar backscatter, path ${tr} <span class="muted">(dB vs unchanged buildings, May–Oct)</span></div>
    <svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="Sentinel-1 backscatter over time with the detected ${dir} step">
      ${yearTicks.join('')}<line class="zero" x1="${m.l}" x2="${W - m.r}" y1="${Y(0)}" y2="${Y(0)}"/>${yTicks}
      <rect class="step" x="${X(sl) - 2}" width="${Math.max(4, X(sh) - X(sl) + 4)}" y="${m.t}" height="${H - m.t - m.b}"/>
      ${lvl(before, t0, sl)}${lvl(after, sh, t1)}<g class="pts">${dots}</g></svg>
    <div class="muted small">Shaded: detected ${dir} step. Lines: average level before and after. Hover a dot for its date.</div>`;
}
map.on('popupopen', async (e) => {
  const el = e.popup.getElement().querySelector('.sar-chart');
  if (!el) return;
  const b = buildings[+el.dataset.bid];
  if (b.chart) return;
  try {
    b.chart = sarChart(b, await loadSeries());
  } catch (err) { b.chart = `<div class="muted small">Radar series unavailable (${esc(err.message)})</div>`; }
  if (e.popup.isOpen()) e.popup.update();   // re-renders the popup content, now including the cached chart
});

const PC_TEXT = { consistent: 'Matches the City photos', 'SAR too late': 'SAR date later than the photos show',
  'SAR too early': 'SAR date earlier than the photos show', 'existed in 2016': 'Building already in the 2016 photo',
  'not a building': 'Not a building in the photos' };
function sarText(p) {
  if (p.sh) {
    const dir = p.s === 'R' ? 'Darkened' : 'Brightened';
    return `${dir} between ${fmtDate(p.sl)} and ${fmtDate(p.sh)} <span class="muted">(path ${p.sp}, t = ${p.st})</span>`;
  }
  return p.s === 'N' || p.s === 'R' ? 'No clear change detected' : '<span class="muted">Not dated (only new and removed buildings)</span>';
}
function esc(s) { return String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])); }

let mapPending = false;
function scheduleMap() {
  if (mapPending) return;
  mapPending = true;
  requestAnimationFrame(() => {
    mapPending = false;
    for (const b of buildings) {
      const show = state.classOn[b.p.s] && passesAttr(b) && inRange(b.dist);
      if (show !== b.on) { b.on = show; if (show) bGroup.addLayer(b.layer); else bGroup.removeLayer(b.layer); }
    }
  });
}

function restyleBuildings() {
  for (const b of buildings) b.layer.setStyle(bStyle(b));
}

// ---------------------------------------------------------------- pipelines
let pipeCasing, pipeLines;
function pipeVisible(f) { return state.subOn[f.properties.substance] && state.statusOn[f.properties.status]; }
function drawPipes() {
  if (pipeCasing) { map.removeLayer(pipeCasing); map.removeLayer(pipeLines); }
  const feats = pipeFeatures.filter(pipeVisible);
  const renderer = L.svg({ pane: 'pipePane' });
  pipeCasing = L.geoJSON(feats, { renderer, interactive: false,
    style: () => ({ color: '#ffffff', weight: 6.5, opacity: 0.9, lineCap: 'round' }) }).addTo(map);
  pipeLines = L.geoJSON(feats, {
    renderer,
    style: (f) => ({ color: SUB_COLOR[f.properties.substance], weight: 3.5, opacity: 1,
      dashArray: STATUS_DASH[f.properties.status], lineCap: STATUS_DASH[f.properties.status] ? 'butt' : 'round' }),
    onEachFeature: (f, layer) => {
      const p = f.properties;
      layer.bindTooltip(`${esc(p.PIPELINENAME || p.LICENCENUMBER)} · ${esc(p.SUBSTANCE || 'not recorded')} · ${esc(p.SEGMENTSTATUS)}`,
        { sticky: true, className: 'pipe-tip' });
      layer.bindPopup(() => `<div class="pop"><h4><span class="ln" style="border-color:${SUB_COLOR[p.substance]}"></span>${esc(p.PIPELINENAME || 'Unnamed pipeline')}</h4><dl>
        <dt>Substance</dt><dd>${esc(p.SUBSTANCE || 'Not recorded')}${p.SUBSTANCEQUALIFIER ? ` (${esc(p.SUBSTANCEQUALIFIER)})` : ''}</dd>
        <dt>Status</dt><dd>${esc(p.SEGMENTSTATUS)}</dd>
        <dt>Owner</dt><dd>${esc(p.OWNERNAME)}</dd>
        <dt>Licence</dt><dd>${esc(p.LICENCENUMBER)} (issued ${esc(p.LICENCEISSUEDATE || '–')})</dd>
        <dt>Segment</dt><dd>${esc(p.SEGMENTIDENTIFIER)} #${esc(p.SEGMENTNUMBER)}</dd>
        <dt>Constructed</dt><dd>${esc(p.SEGMENTCONSTRUCTIONDATE || '–')}</dd>
        <dt>Object ID</dt><dd>${esc(p.OBJECTID)}</dd></dl></div>`);
    },
  }).addTo(map);
}

function updateGroups() {
  groupOn = meta.groups.map((g) => !!(state.subOn[g.substance] && state.statusOn[g.status]));
  for (const b of buildings) b.dist = distanceOf(b);
}

// ---------------------------------------------------------------- stats
function computeStats() {
  const nb = BANDS.length - 1;
  const bands = Array.from({ length: nb }, () => ({ N: 0, R: 0, M: 0, U: 0, aN: 0, aR: 0, aM: 0, aU: 0 }));
  const tot = { N: 0, R: 0, M: 0, U: 0, aN: 0, aR: 0, aM: 0, aU: 0 };
  for (const b of buildings) {
    if (!passesAttr(b) || !Number.isFinite(b.dist) || b.dist > 1000) continue;
    let i = 0;
    while (i < nb - 1 && b.dist >= BANDS[i + 1]) i++;
    const s = b.p.s;
    bands[i][s]++; bands[i]['a' + s] += b.p.a;
    if (inRange(b.dist)) { tot[s]++; tot['a' + s] += b.p.a; }
  }
  return { bands, tot };
}

function renderStats() {
  const { bands, tot } = computeStats();
  const on = CLASSES.filter((c) => state.classOn[c.key]);
  const sumOn = (o) => on.reduce((s, c) => s + o[c.key], 0);
  const range = `${fmt(state.dmin)}–${fmt(state.dmax)} m`;
  $('totals').innerHTML = CLASSES.map((c) => `<div class="tile${state.classOn[c.key] ? '' : ' off'}">
      <div class="k"><span class="sw" style="border-color:${c.color};background:${c.color}66"></span>${c.label}</div>
      <div class="v">${fmt(tot[c.key])}</div><div class="s">${fmt(Math.round(tot['a' + c.key]))} m² roof area</div></div>`).join('')
    + `<div class="tile all"><span class="k">Shown classes, ${range}</span><span class="v">${fmt(sumOn(tot))}</span></div>`;

  const bandOut = (i) => BANDS[i + 1] <= state.dmin || BANDS[i] >= state.dmax;
  const label = (i) => `${fmt(BANDS[i])}–${fmt(BANDS[i + 1])} m`;
  const max = Math.max(1, ...bands.map(sumOn));
  $('bands-chart').innerHTML = bands.map((b, i) => `<div class="bar-row${bandOut(i) ? ' out' : ''}" data-i="${i}">
      <span class="lab">${label(i)}</span>
      <span class="bar">${on.filter((c) => b[c.key]).map((c) => `<i style="background:${c.color};width:${(b[c.key] / max) * 100}%"></i>`).join('')}</span>
      <span class="tot">${fmt(sumOn(b))}</span></div>`).join('');

  $('bands-table').tHead.innerHTML = `<tr><th>Band</th>${CLASSES.map((c) =>
    `<th class="${state.classOn[c.key] ? '' : 'off'}"><span class="sw" style="border-color:${c.color};background:${c.color}"></span>${c.label}</th>`).join('')}<th>Total</th></tr>`;
  const tb = $('bands-table').tBodies[0];
  tb.innerHTML = bands.map((b, i) => `<tr data-i="${i}" class="${bandOut(i) ? 'out' : ''}"><td>${label(i)}</td>${CLASSES.map((c) =>
    `<td class="${state.classOn[c.key] ? '' : 'off'}">${fmt(b[c.key])}</td>`).join('')}<td>${fmt(sumOn(b))}</td></tr>`).join('');
  let foot = $('bands-table').tFoot || $('bands-table').createTFoot();
  const all = CLASSES.map((c) => bands.reduce((s, b) => s + b[c.key], 0));
  foot.innerHTML = `<tr><td>0–1,000 m</td>${all.map((n, k) => `<td class="${state.classOn[CLASSES[k].key] ? '' : 'off'}">${fmt(n)}</td>`).join('')}<td>${fmt(bands.reduce((s, b) => s + sumOn(b), 0))}</td></tr>`;
  renderSideCounts();
  lastBands = bands;
}
let lastBands = null;

function renderSideCounts() {
  for (const c of CLASSES) {
    const n = buildings.reduce((s, b) => s + (b.p.s === c.key && passesAttr(b) && inRange(b.dist) ? 1 : 0), 0);
    const el = document.querySelector(`#classes [data-count="${c.key}"]`);
    if (el) el.textContent = fmt(n);
  }
}

// band hover tooltip + click to select
const tip = $('tooltip');
function bandTip(e) {
  const row = e.target.closest('[data-i]');
  if (!row || !lastBands) { tip.hidden = true; return; }
  const i = +row.dataset.i, b = lastBands[i];
  tip.innerHTML = `<div><b>${fmt(BANDS[i])}–${fmt(BANDS[i + 1])} m from a shown pipeline</b></div>` + CLASSES.map((c) =>
    `<div class="tt-row"><span class="sw" style="border-color:${c.color};background:${c.color}66"></span>${c.label}<b>${fmt(b[c.key])}</b></div>`).join('')
    + `<div class="muted small">Click to select this band</div>`;
  tip.hidden = false;
  tip.style.left = `${Math.min(e.clientX + 14, innerWidth - 270)}px`;
  tip.style.top = `${e.clientY + 12}px`;
}
for (const id of ['bands-chart', 'bands-table']) {
  $(id).addEventListener('mousemove', bandTip);
  $(id).addEventListener('mouseleave', () => { tip.hidden = true; });
  $(id).addEventListener('click', (e) => {
    const row = e.target.closest('[data-i]');
    if (row) setRange(BANDS[+row.dataset.i], BANDS[+row.dataset.i + 1]);
  });
}

// ---------------------------------------------------------------- distance slider
const dmin = $('dmin'), dmax = $('dmax');
const fill = document.createElement('div'); fill.className = 'fill'; $('dual').prepend(fill);
function setRange(lo, hi) { dmin.value = lo; dmax.value = hi; onRange(); }
function onRange(e) {
  let lo = +dmin.value, hi = +dmax.value;
  if (lo > hi - 10) { if (e && e.target === dmin) lo = hi - 10; else hi = lo + 10; }
  dmin.value = lo; dmax.value = hi;
  state.dmin = lo; state.dmax = hi;
  $('dmin-out').textContent = `${fmt(lo)} m`; $('dmax-out').textContent = `${fmt(hi)} m`;
  fill.style.left = `calc(8px + (100% - 16px) * ${lo / 1000})`;
  fill.style.width = `calc((100% - 16px) * ${(hi - lo) / 1000})`;
  document.querySelectorAll('#quick button').forEach((b) => b.classList.toggle('active', b.dataset.r === `${lo},${hi}`));
  dmin.style.zIndex = lo > 900 ? 3 : 1;
  if (buildings.length) { renderStats(); scheduleMap(); }
}
dmin.addEventListener('input', onRange); dmax.addEventListener('input', onRange);
document.querySelectorAll('#quick button').forEach((b) => b.addEventListener('click', () => {
  const [lo, hi] = b.dataset.r.split(',').map(Number); setRange(lo, hi);
}));

// ---------------------------------------------------------------- side panel controls
function buildControls() {
  $('classes').innerHTML = CLASSES.map((c) => `<label class="row" title="${c.desc}"><input type="checkbox" data-cls="${c.key}" checked>
    <span class="sw" style="border-color:${c.color};background:${c.color}66"></span>${c.label}
    <span class="count" data-count="${c.key}"></span></label>`).join('');
  $('classes').addEventListener('change', (e) => {
    state.classOn[e.target.dataset.cls] = e.target.checked; renderStats(); scheduleMap();
  });
  const vc = {};
  for (const b of buildings) { const k = b.p.v || 'none'; vc[k] = (vc[k] || 0) + 1; }
  $('verdicts').innerHTML = VERDICTS.map((v) => `<label class="row"><input type="checkbox" data-v="${v.key}" checked>
    <span class="vs ${v.key}"></span>${v.label}<span class="count">${fmt(vc[v.key] || 0)}</span></label>`).join('');
  $('verdicts').addEventListener('change', (e) => {
    state.verdictOn[e.target.dataset.v] = e.target.checked; renderStats(); scheduleMap();
  });
  $('reliable').addEventListener('change', () => { state.reliable = $('reliable').checked; renderStats(); scheduleMap(); });
  $('opacity').addEventListener('input', () => {
    state.opacity = $('opacity').value / 100; $('opacity-out').textContent = `${$('opacity').value}%`;
    restyleBuildings();
  });

  // Sentinel-1 dating
  const opts = SAR_YEARS.map((y) => `<option value="${y}">${y}</option>`).join('');
  $('sar-y0').innerHTML = opts; $('sar-y1').innerHTML = opts;
  $('sar-y0').value = state.sarY0; $('sar-y1').value = state.sarY1;
  $('sar-count').textContent = fmt(buildings.filter((b) => sarYear(b) !== null).length);
  $('sar-legend').innerHTML = SAR_YEARS.map((y, i) => `<span title="${y}"><i style="background:${SAR_RAMP[i]}"></i>${i % 2 ? '' : `'${String(y).slice(2)}`}</span>`).join('')
    + '<span class="none" title="No SAR date"><i></i>none</span>';
  document.querySelectorAll('#colorby button').forEach((btn) => btn.addEventListener('click', () => {
    state.colorBy = btn.dataset.c;
    document.querySelectorAll('#colorby button').forEach((x) => x.classList.toggle('active', x === btn));
    $('sar-legend').hidden = state.colorBy !== 'sar';
    restyleBuildings();
  }));
  $('sar-only').addEventListener('change', () => { state.sarOnly = $('sar-only').checked; renderStats(); scheduleMap(); });
  const onYears = (e) => {
    let y0 = +$('sar-y0').value, y1 = +$('sar-y1').value;
    if (y0 > y1) { if (e.target.id === 'sar-y0') y1 = y0; else y0 = y1; }
    $('sar-y0').value = state.sarY0 = y0; $('sar-y1').value = state.sarY1 = y1;
    $('sar-only').checked = state.sarOnly = true;   // choosing years implies the SAR filter
    renderStats(); scheduleMap();
  };
  $('sar-y0').addEventListener('change', onYears); $('sar-y1').addEventListener('change', onYears);

  // pipelines: substances share colours where they are minor liquid products (see legend)
  const segs = {};
  for (const f of pipeFeatures) {
    const p = f.properties;
    segs[p.substance] = (segs[p.substance] || 0) + 1; segs[p.status] = (segs[p.status] || 0) + 1;
  }
  $('substances').innerHTML = meta.substances.filter((s) => segs[s.key]).map((s) => `<label class="row">
    <input type="checkbox" data-sub="${s.key}" checked><span class="ln" style="border-color:${SUB_COLOR[s.key]}"></span>${s.label}
    <span class="count">${segs[s.key]} seg.</span></label>`).join('');
  $('statuses').innerHTML = meta.statuses.filter((s) => segs[s.key]).map((s) => `<label class="row">
    <input type="checkbox" data-st="${s.key}" checked><span class="ln dash-${s.key}" style="border-color:var(--text)"></span>${s.label}
    <span class="count">${segs[s.key]} seg.</span></label>`).join('');
  for (const s of meta.substances) state.subOn[s.key] = true;
  for (const s of meta.statuses) state.statusOn[s.key] = true;
  const onPipe = (e) => {
    if (e.target.dataset.sub) state.subOn[e.target.dataset.sub] = e.target.checked;
    if (e.target.dataset.st) state.statusOn[e.target.dataset.st] = e.target.checked;
    drawPipes(); updateGroups(); renderStats(); scheduleMap();
  };
  $('substances').addEventListener('change', onPipe);
  $('statuses').addEventListener('change', onPipe);
}

// ---------------------------------------------------------------- load
async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}
(async () => {
  try {
    const [m, pipes, corr, bl] = await Promise.all([
      getJSON('data/meta.json'), getJSON('data/pipelines.geojson'), getJSON('data/corridor.geojson'), getJSON('data/buildings.geojson'),
    ]);
    meta = m;
    pipeFeatures = pipes.features;
    for (const f of pipeFeatures) pipeById[f.properties.OBJECTID] = f.properties;

    const corridor = L.geoJSON(corr, { pane: 'corridorPane', interactive: false,
      style: { color: css('--brand-navy'), weight: 2, dashArray: '6 5', fill: false, opacity: 0.85 } }).addTo(map);
    map.fitBounds(corridor.getBounds(), { padding: [10, 10] });
    $('corridor').addEventListener('change', () => { if ($('corridor').checked) corridor.addTo(map); else map.removeLayer(corridor); });

    buildings = bl.features.map((f, i) => {
      const b = { i, p: f.properties, on: false, dist: Infinity };
      b.layer = L.polygon(L.GeoJSON.coordsToLatLngs(f.geometry.coordinates, 1), bStyle(b));
      b.layer.bindPopup(() => popupHtml(b), { maxWidth: 440, minWidth: 420, autoPanPadding: [20, 20] });
      return b;
    });
    buildControls();
    updateGroups();
    drawPipes();
    onRange();
    $('status').textContent = `${fmt(buildings.length)} buildings · ${pipeFeatures.length} pipeline segments · data ${meta.generated}`;
  } catch (err) {
    console.error(err);
    $('status').textContent = `Failed to load data: ${err.message}`;
  }
})();

// ---------------------------------------------------------------- collapsible side panels
document.querySelectorAll('.panel-toggle').forEach((btn) => {
  const panel = $(btn.dataset.panel);
  const left = btn.classList.contains('left');
  const name = left ? 'layers' : 'counts';
  const set = (collapsed) => {
    panel.classList.toggle('collapsed', collapsed);
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.textContent = collapsed === left ? '›' : '‹';
    btn.title = `${collapsed ? 'Show' : 'Hide'} ${name} panel`;
    try { localStorage.setItem(`panel-${btn.dataset.panel}`, collapsed ? '1' : '0'); } catch { /* private mode */ }
  };
  let saved = null;
  try { saved = localStorage.getItem(`panel-${btn.dataset.panel}`); } catch { /* private mode */ }
  set(saved === '1');
  btn.addEventListener('click', () => set(!panel.classList.contains('collapsed')));
  L.DomEvent.disableClickPropagation(btn);
  panel.addEventListener('transitionend', (e) => { if (e.propertyName === 'width') map.invalidateSize(); });
});

// ---------------------------------------------------------------- help guide
(() => {
  const dlg = $('help');
  const hide = $('help-hide');
  const KEY = 'help-hide-at-start';
  let hidden = false;
  try { hidden = localStorage.getItem(KEY) === '1'; } catch { /* private mode */ }
  hide.checked = hidden;
  hide.addEventListener('change', () => { try { localStorage.setItem(KEY, hide.checked ? '1' : '0'); } catch { /* ignore */ } });

  const open = () => { if (!dlg.open) dlg.showModal(); };
  $('help-open').addEventListener('click', open);
  dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dlg.close()));
  // click on the dimmed backdrop closes it
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === '?' && !dlg.open && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) { e.preventDefault(); open(); }
  });

  // table of contents: scroll within the dialog and highlight the section in view
  const content = dlg.querySelector('.help-content');
  const links = [...dlg.querySelectorAll('.help-toc a')];
  links.forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const t = dlg.querySelector(a.getAttribute('href'));
    content.scrollTo({ top: t.offsetTop - content.offsetTop, behavior: 'smooth' });
  }));
  const mark = () => {
    let cur = links[0];
    for (const a of links) {
      const t = dlg.querySelector(a.getAttribute('href'));
      if (t.offsetTop - content.offsetTop - 40 <= content.scrollTop) cur = a;
    }
    if (content.scrollTop + content.clientHeight >= content.scrollHeight - 4) cur = links[links.length - 1];
    links.forEach((a) => a.classList.toggle('active', a === cur));
  };
  content.addEventListener('scroll', mark, { passive: true });
  dlg.addEventListener('close', () => { content.scrollTop = 0; });

  if (!hidden) { open(); mark(); }
})();
