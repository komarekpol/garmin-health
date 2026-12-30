'use strict';
// ══════════ GARMIN HEALTH — aplikace (vkládá se do garmin-dashboard.html, viz tools/build.py) ══════════
// Data: cloud (Apps Script: window.__GH_CLOUD__ → google.script.run ghGet / ghSync / ghSet / ghJournalSet / ghJournalCfg)
// nebo volitelně lokální server (file:// → http://localhost:8765 /data /settings /journal /sync).
// Tvar dat = buildData_ (Apps Script) = load_data (local/garmin_data.py); `days` (kompaktní dny + aktivity) má jen cloud.

const API = 'http://localhost:8765';
const CLOUD = window.__GH_CLOUD__ || null;
const ST_KEYS = ['garmin_thresholds', 'garmin_vst_zones', 'garmin_hr_zones', 'garmin_bb_zones', 'garmin_resp_zones', 'garmin_ui'];
const STALE_H = 30;
let DATA = null, META = null, JR = { days: {}, cfg: {}, food: {} }, DAYS = [], BYD = {}, PAGE = 'dnes';
const UI = { trend: 'hrv', range: 30, out: 'hrv', jday: null, fmeal: null, fq: '', fed: null, fnew: '' };

// ── drobnosti ──
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tok = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const num = v => (typeof v === 'number' && isFinite(v)) ? v : (v != null && v !== '' && isFinite(+v) ? +v : null);
const fmt = (v, d) => { v = num(v); return v == null ? '—' : v.toLocaleString('cs-CZ', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); };
const sgn = (v, d) => { const p = Math.pow(10, d || 0), r = Math.round(v * p) / p; return r === 0 ? '±0' : (r > 0 ? '+' : '−') + fmt(Math.abs(r), d); };
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const vr = a => { const m = avg(a); return a.length > 1 ? a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1) : 0; };
const ymd = d => { const z = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()); };
const addD = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const TODAY = () => ymd(new Date());
const DOW = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];
const MON = ['ledna', 'února', 'března', 'dubna', 'května', 'června', 'července', 'srpna', 'září', 'října', 'listopadu', 'prosince'];
const dLong = s => { const d = new Date(s + 'T12:00:00'); return DOW[d.getDay()] + ' ' + d.getDate() + '. ' + MON[d.getMonth()]; };
const dShort = s => s ? (+s.slice(8, 10)) + '. ' + (+s.slice(5, 7)) + '.' : '';
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const hm = h => { if (h == null) return '—'; const m = Math.round(h * 60); return Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' min'; };
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('on'), 2600); }
function note(msg, kind) {
  const el = $('note'); if (!msg) { el.className = 'card'; el.innerHTML = ''; return; }
  el.className = 'card on'; el.style.borderLeft = '3px solid ' + tok(kind === 'warn' ? '--amber' : '--crit');
  el.innerHTML = '<div class="sm">' + msg + '</div>';
}

// ── nastavení (prahy, zóny, vzhled): v paměti, localStorage = kopie, trvale na Disku (garmin-settings.json) ──
const ST = {};
function stGet(k) { if (k in ST) return ST[k]; try { return localStorage.getItem(k); } catch (e) { return null; } }
function stSet(k, v) { ST[k] = v; try { localStorage.setItem(k, v); } catch (e) {} stQueue(k, v); }
function stDel(k) { ST[k] = null; try { localStorage.removeItem(k); } catch (e) {} stQueue(k, null); }
let stPend = {}, stTimer = null;
function stQueue(k, v) { stPend[k] = v; clearTimeout(stTimer); stTimer = setTimeout(stFlush, 500); }
async function stFlush() {
  const b = stPend; stPend = {}; if (!Object.keys(b).length) return;
  try {
    const r = CLOUD ? await gsRun('ghSet', CLOUD.key, JSON.stringify(b))
      : await (await fetch(`${API}/settings`, { method: 'POST', body: JSON.stringify(b), headers: { 'Content-Type': 'text/plain' } })).json();
    if (!r.ok) throw new Error(r.error || 'neznámá chyba');
  } catch (e) { note('Nastavení se neuložilo na Disk (' + esc(e.message || e) + ') — platí jen v tomto prohlížeči.', 'warn'); }
}
function stApply(s) {
  if (!s || typeof s !== 'object') return;
  ST_KEYS.forEach(k => { if (k in s && s[k] != null) { ST[k] = String(s[k]); try { localStorage.setItem(k, ST[k]); } catch (e) {} } });
  T = loadT();
}
function gsRun(fn, ...a) {
  return new Promise((res, rej) => {
    if (!window.google || !google.script || !google.script.run) return rej(new Error('google.script.run není k dispozici'));
    google.script.run.withSuccessHandler(t => { try { res(typeof t === 'string' ? JSON.parse(t) : t); } catch (e) { rej(e); } })
      .withFailureHandler(e => rej(e instanceof Error ? e : new Error(String(e && e.message || e))))[fn](...a);
  });
}

// ── prahy (Pavlovy, editovatelné v Nastavení) ──
const THRESH_DEF = {
  hrv_ok:     { val: 28, label: 'HRV normál ≥',        unit: 'ms',  stav: 'ok',     badge: 'normál', akce: 'trénink OK' },
  hrv_warn:   { val: 20, label: 'HRV pozor ≥',          unit: 'ms',  stav: 'warn',   badge: 'pozor',  akce: 'lehčí trénink nebo chůze' },
  hrv_danger: { val: 0,  label: 'HRV alarm < (min)',    unit: 'ms',  stav: 'danger', badge: 'alarm',  akce: 'žádný trénink · zvážit lékaře' },
  hr_ok:      { val: 54, label: 'Klidový TF normál ≤',  unit: 'bpm', stav: 'ok',     badge: 'normál', akce: 'trénink OK' },
  hr_warn:    { val: 57, label: 'Klidový TF pozor >',   unit: 'bpm', stav: 'warn',   badge: 'pozor',  akce: 'sledovat příznaky' },
  hr_danger:  { val: 62, label: 'Klidový TF alarm >',   unit: 'bpm', stav: 'danger', badge: 'alarm',  akce: 'lékař / hematolog' },
  bb_ok:      { val: 45, label: 'Body Battery dobrý ≥', unit: '',    stav: 'ok',     badge: 'normál', akce: 'trénink OK' },
  bb_warn:    { val: 35, label: 'Body Battery pozor ≥', unit: '',    stav: 'warn',   badge: 'pozor',  akce: 'nahradit chůzí' },
  sleep_warn: { val: 50, label: 'Skóre spánku pozor <', unit: '',    stav: 'warn',   badge: 'pozor',  akce: 'snížit intenzitu tréninku' },
  ready_ok:   { val: 80, label: 'Připravenost normál ≥', unit: '%',  stav: 'ok',     badge: 'normál', akce: 'trénink OK' },
  ready_warn: { val: 60, label: 'Připravenost pozor ≥', unit: '%',   stav: 'warn',   badge: 'pozor',  akce: 'lehčí pohyb' },
  sleep_need: { val: 0,  label: 'Potřeba spánku (0 = odhad)', unit: 'h', stav: 'ok', badge: 'info', akce: 'základ spánkového dluhu' },
};
function loadT() {
  try { const s = stGet('garmin_thresholds'); if (s) { const p = JSON.parse(s), m = {}; for (const k in THRESH_DEF) m[k] = { ...THRESH_DEF[k], ...(p[k] || {}) }; return m; } } catch (e) {}
  return JSON.parse(JSON.stringify(THRESH_DEF));
}
let T = loadT();
function saveT() { const o = {}; for (const k in T) o[k] = { val: T[k].val }; stSet('garmin_thresholds', JSON.stringify(o)); }

// zóny grafů (stejné klíče jako původní dashboard): z1 / z2 + okno klouzavého průměru
const ZDEF = {
  hrv:  { key: 'garmin_vst_zones',  z1: 26, z2: 30, avgDays: 7, up: true,  l: 'HRV', u: 'ms' },
  rhr:  { key: 'garmin_hr_zones',   z1: 54, z2: 57, avgDays: 7, up: false, l: 'Klidová TF', u: 'bpm' },
  bb:   { key: 'garmin_bb_zones',   z1: 35, z2: 50, avgDays: 7, up: true,  l: 'Body Battery ráno', u: '' },
  resp: { key: 'garmin_resp_zones', z1: 16, z2: 19, avgDays: 7, up: false, l: 'Dýchání', u: 'dech/min' },
};
function zones(m) { const z = ZDEF[m]; if (!z) return null; try { const p = JSON.parse(stGet(z.key) || 'null'); if (p) return { ...z, z1: +p.z1 || z.z1, z2: +p.z2 || z.z2, avgDays: +p.avgDays || z.avgDays }; } catch (e) {} return { ...z }; }
function zoneSave(m, z) { stSet(ZDEF[m].key, JSON.stringify({ z1: z.z1, z2: z.z2, avgDays: z.avgDays })); }
// barva podle zóny: up = vyšší je lepší (HRV, BB), jinak nižší je lepší (TF, dýchání)
function zoneCol(m, v) { const z = zones(m); if (!z || v == null) return tok('--blue'); if (z.up) return v < z.z1 ? tok('--red') : v < z.z2 ? tok('--amber') : tok('--green'); return v <= z.z1 ? tok('--green') : v <= z.z2 ? tok('--amber') : tok('--red'); }

// ── vzhled ──
function uiGet() { try { return JSON.parse(stGet('garmin_ui') || '{}') || {}; } catch (e) { return {}; } }
// garmin_ui se na Disku ukládá nejvýš 10 000 znaků (ghSet) → hlídat tady, nikdy neuložit useknutý JSON
const UI_MAX = 9500;
function uiSet(o) { const j = JSON.stringify(o); if (j.length > UI_MAX) { toast('Neuloženo — data rozhraní by přesáhla ' + UI_MAX + ' znaků'); return false; } stSet('garmin_ui', j); return true; }
function themeSet(t) { document.documentElement.toggleAttribute('data-theme', t === 'graphite'); if (t === 'graphite') document.documentElement.setAttribute('data-theme', 'graphite'); try { localStorage.setItem('gh_theme', t); } catch (e) {} renderAll(); }

// ══════════ DATA ══════════
async function fetchData() {
  if (CLOUD) return take(await gsRun('ghGet', CLOUD.key), 'cloud');
  const r = await fetch(`${API}/data`, { cache: 'no-store' });
  if (!r.ok) throw new Error('Lokální server: HTTP ' + r.status);
  try { const s = await fetch(`${API}/settings`, { cache: 'no-store' }); if (s.ok) { const st = await s.json(); migrateLocal(st); stApply(st); } } catch (e) {}
  let journal = null; try { const j = await (await fetch(`${API}/journal`, { cache: 'no-store' })).json(); if (j.ok) journal = j.journal; } catch (e) {}
  return take({ ok: true, data: await r.json(), journal: journal, at: new Date().toISOString(), ageH: 0 }, 'local');
}
// stará lokální verze měla prahy jen v localStorage prohlížeče → jednorázově na Disk
function migrateLocal(st) { ST_KEYS.forEach(k => { if (!(k in st)) { let v = null; try { v = localStorage.getItem(k); } catch (e) {} if (v != null) stQueue(k, v); } }); }
function take(r, src) {
  stApply(r.settings);
  if (r.journal) { JR = { days: r.journal.days || {}, cfg: r.journal.cfg || {}, food: r.journal.food || {} }; try { mregApply(); } catch (e) {} }
  zdInit(r);   // Zdraví: osobní data z Disku (garmin-zdravi.json), offline chybí
  if (!r.ok || !r.data) throw new Error(r.error || 'Data se nepodařilo načíst');
  if (r.data.error) throw new Error(r.data.error);
  DATA = r.data;
  const se = r.sync && !r.sync.ok ? r.sync.error : (r.sync && r.sync.errs && r.sync.errs.length ? r.sync.errs.join(' · ') : null);
  META = { src: src, at: r.at || DATA.exported_at, ageH: r.ageH || 0, stale: !!r.stale, warn: se ? 'Sync z Garminu: ' + se : (DATA.warn || null), jerr: r.journalErr || null, ierr: r.inboxErr || null };
  buildDays();
  return DATA;
}
// jednotná tabulka dní: cloud dává `days`, lokální režim se skládá z nocí a HRV historie
function buildDays() {
  let rows = Array.isArray(DATA.days) && DATA.days.length ? DATA.days.map(x => ({ ...x, a: x.a || [] })) : null;
  if (!rows) {
    const m = {};
    (DATA.nights || []).forEach(n => { const d = n.date || n.calendar_date; if (!d) return; m[d] = { d: d, sc: num(n.score), sh: num(n.hours), rhr: num(n.hr), bb: num(n.bb), rs: num(n.resp), st: null, stp: null, hrv: num(n.hrv), a: [] }; });
    (DATA.hrv_history || []).forEach(h => { if (!h.date) return; (m[h.date] = m[h.date] || { d: h.date, a: [] }).hrv = num(h.hrv); });
    rows = Object.values(m);
  }
  const nm = {}; (DATA.nights || []).forEach(n => { nm[n.date || n.calendar_date] = n; });
  const hm_ = {}; (DATA.hrv_history || []).forEach(h => { hm_[h.date] = h; });
  rows.forEach(x => { const n = nm[x.d]; if (n) { x.deep = num(n.deep_min); x.rem = num(n.rem_min); x.light = num(n.light_min); x.awake = num(n.awake_min); x.bt = num(n.bt); x.wt = num(n.wt); if (x.rs == null) x.rsN = num(n.resp); else x.rsN = num(n.resp); }
    const h = hm_[x.d]; if (h) { x.bl = num(h.baseline_low); x.bu = num(h.baseline_upper); } });
  DAYS = rows.sort((a, b) => a.d < b.d ? -1 : 1); BYD = {}; DAYS.forEach(x => { BYD[x.d] = x; });
}

async function doSync() {
  const b = $('syncBtn'); b.disabled = true; b.classList.add('loading'); b.querySelector('span').textContent = 'Stahuji…';
  try {
    if (CLOUD) take(await gsRun('ghSync', CLOUD.key), 'cloud');
    else { await fetch(`${API}/sync`, { cache: 'no-store' }); await new Promise(r => setTimeout(r, 28000)); await fetchData(); }
    dataNote(); renderAll(); toast('Data z Garminu aktualizována');
  } catch (e) { note(esc(e.message || e), 'err'); }
  finally { b.disabled = false; b.classList.remove('loading'); b.querySelector('span').textContent = 'Sync'; }
}
function dataNote() {
  if (META && META.stale) note(`Data jsou stará ${Math.round(META.ageH)} h — sync z Garminu neprobíhá. Zkontroluj synchronizaci hodinek s telefonem a klíč Personal API (vyprší nejvýš za rok).`, 'warn');
  else if (META && META.warn) note(esc(META.warn), 'warn');
  else if (META && META.jerr) note('Deník se nepodařilo načíst: ' + esc(META.jerr), 'warn');
  else if (META && META.ierr) note('Záznam z chatu se nepodařilo převzít do deníku: ' + esc(META.ierr), 'warn');
  else note(null);
}
function ageText() {
  if (!META) return '—';
  const t = new Date(META.at), s = t.toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (META.src === 'cloud' ? 'sync ' : 'načteno ') + s + (META.src === 'cloud' && META.ageH >= 1 ? ` · před ${Math.round(META.ageH)} h` : '');
}

// ══════════ PŘIPRAVENOST ══════════
// Garmin Personal API Training Readiness nevrací → odhad z dostupných složek (vážený průměr 0–100):
// HRV 35 % (poslední noc v pásmu baseline: dolní mez = 50, horní = 100), skóre spánku 30 %, Body Battery při probuzení 20 %,
// klidová TF 15 % (každý tep nad 7denním průměrem −10). Orientační — není to Garminův algoritmus.
const clamp100 = v => Math.max(0, Math.min(100, v));
function readinessOf() {
  const r = DATA.readiness || {};
  if (r.score != null) return { score: r.score, est: false, parts: [] };
  const h = DATA.hrv || {}, d = DATA.daily || {}, sl = DATA.sleep_latest || {}, parts = [];
  const hv = h.last_night_avg, lo = h.baseline_low, up = h.baseline_upper;
  if (hv != null && lo != null && up != null && up > lo) parts.push(['HRV', 35, clamp100(50 + 50 * (hv - lo) / (up - lo))]);
  if (sl.sleep_score_overall != null) parts.push(['Spánek', 30, clamp100(sl.sleep_score_overall)]);
  if (d.body_battery_at_wake != null) parts.push(['Body Battery', 20, clamp100(d.body_battery_at_wake)]);
  const rhr = d.resting_heart_rate ?? sl.resting_heart_rate, r7 = d.avg_resting_heart_rate_7day;
  if (rhr != null && r7 != null) parts.push(['Klidová TF', 15, clamp100(100 - 10 * (rhr - r7))]);
  if (!parts.length) return { score: null, est: true, parts };
  const w = parts.reduce((a, p) => a + p[1], 0);
  return { score: Math.round(parts.reduce((a, p) => a + p[1] * p[2], 0) / w), est: true, parts };
}
function alertsOf() {
  const h = DATA.hrv || {}, d = DATA.daily || {}, sl = DATA.sleep_latest || {}, al = [];
  const hrv = h.last_night_avg ?? sl.avg_overnight_hrv ?? 0, hr = d.resting_heart_rate ?? sl.resting_heart_rate ?? 0;
  const bb = d.body_battery_at_wake ?? d.body_battery_most_recent ?? 0, sc = sl.sleep_score_overall ?? 0;
  if (hrv > 0 && hrv < T.hrv_warn.val) al.push({ t: 'crit', h: `HRV kritická: ${hrv} ms`, b: 'Žádný trénink. Při příznacích kontaktovat lékaře.' });
  else if (hrv > 0 && hrv < T.hrv_ok.val) al.push({ t: 'warn', h: `HRV nízká: ${hrv} ms`, b: `Pod baselineem (${h.baseline_low ?? T.hrv_ok.val}–${h.baseline_upper ?? '—'} ms). Lehčí pohyb.` });
  else if (hrv > 0) al.push({ t: 'ok', h: `HRV v normálu: ${hrv} ms`, b: 'Nervový systém se dobře regeneruje.' });
  if (hr > T.hr_danger.val) al.push({ t: 'crit', h: `Klidová TF kritická: ${hr} bpm`, b: 'Lékař nebo hematolog.' });
  else if (hr > T.hr_warn.val) al.push({ t: 'warn', h: `Klidová TF zvýšená: ${hr} bpm`, b: 'Sledovat 2–3 dny.' });
  if (bb > 0 && bb < T.bb_warn.val) al.push({ t: 'warn', h: `Body Battery nízká: ${bb}`, b: 'Náročný trénink dnes nevhodný.' });
  const ill = DATA && BYD ? illOf() : null;
  if (ill) al.unshift({ t: ill.lvl, h: (ill.lvl === 'crit' ? 'Výrazné' : 'Drobné') + ' známky zátěže těla — možná nemoc', b: ill.devs.map(x => x.l + ' ' + (x.d > 0 ? '+' : '−') + fmt(Math.abs(x.d), x.dec) + ' ' + x.u + ' proti Ø 30 dní').join(' · ') + (ill.two ? ' · už druhé ráno' : '') + '. Uber, dospi, pij. Orientační, ne diagnóza.' });
  if (sc > 0 && sc < T.sleep_warn.val) al.push({ t: 'warn', h: `Skóre spánku nízké: ${sc}`, b: 'Snížit intenzitu tréninku. Priorita: spánek a regenerace.' });
  return al;
}

// ══════════ DENÍK ══════════
const TAGS = [
  { g: 'Jídlo a pití', items: [
    { id: 'alk', l: 'Alkohol', c: 1, u: 'skl.' }, { id: 'kava', l: 'Káva', c: 1, u: '×' }, { id: 'kava_pozde', l: 'Káva po 14 h' },
    { id: 'vecere_pozde', l: 'Pozdní večeře' }, { id: 'tezke', l: 'Těžké / tučné jídlo' }, { id: 'sladke', l: 'Sladké' },
    { id: 'malo_vody', l: 'Málo vody' }, { id: 'hodne_vody', l: 'Hodně vody' } ] },
  { g: 'Pohyb a regenerace', items: [
    { id: 'otuz', l: 'Otužování' }, { id: 'sauna', l: 'Sauna' }, { id: 'med', l: 'Meditace', c: 5, u: 'min' }, { id: 'dech', l: 'Dechová cvičení' },
    { id: 'strecink', l: 'Strečink / jóga' }, { id: 'venku', l: 'Procházka venku' } ] },
  { g: 'Stres a zdraví', items: [
    { id: 'stres', l: 'Pracovní stres' }, { id: 'cesta', l: 'Cestování' }, { id: 'nemoc', l: 'Nemoc / nachlazení' }, { id: 'bolest', l: 'Bolest' },
    { id: 'nalada', l: 'Špatná nálada' }, { id: 'pozde_spat', l: 'Pozdě do postele' }, { id: 'obrazovka', l: 'Obrazovka před spaním' } ] },
  // Příznaky (9.11.2026, záložka Zdraví): klikají se jen dny, kdy něco je; Zdraví → Imunita a CLL je počítají (infekce, kritéria iwCLL)
  { g: 'Příznaky', items: [
    { id: 'ryma', l: 'Rýma' }, { id: 'krk', l: 'Bolest v krku' }, { id: 'kasel', l: 'Kašel' }, { id: 'teplota', l: 'Teplota ≥ 37,5 °C' },
    { id: 'poceni', l: 'Noční pocení' }, { id: 'unava', l: 'Výrazná únava' } ] },
];
// Rychlé štítky na Dnes: VČERA (zpětně — večer a noc, co ovlivní dnešní ráno) a DNES (během dne)
const QUICK_Y = ['alk', 'vecere_pozde', 'kava_pozde', 'stres', 'pozde_spat', 'obrazovka'];
const QUICK = ['alk', 'kava_pozde', 'stres', 'otuz', 'med', 'nemoc'];
const MEAL_S = [['sn', 'Snídaně'], ['ob', 'Oběd'], ['ve', 'Večeře'], ['sv', 'Svačina']];
const tagById = id => { for (const g of TAGS) for (const t of g.items) if (t.id === id) return t; const c = (JR.cfg.tags || []).find(x => x.id === id); return c ? { id: c.id, l: c.l } : null; };
const jDay = d => JR.days[d] || null;
function jEdit(d) { const j = JR.days[d] ? JSON.parse(JSON.stringify(JR.days[d])) : {}; j.t = j.t || {}; j.m = j.m || []; j.sup = j.sup || []; return j; }
// pravidelné doplňky (I-007): cfg.sup[].reg = { from: 'RRRR-MM-DD', h: 'text s časy' } → od data `from` je doplněk každý den zaškrtnutý sám,
// vynechání = den.sx (seznam vynechaných); ruční / chatové zaškrtnutí zůstává v den.sup
const supCfg = id => (JR.cfg.sup || []).find(s => s.id === id) || null;
const supReg = s => !!(s && s.reg && /^\d{4}-\d{2}-\d{2}$/.test(s.reg.from || ''));
const supRegDay = (s, d) => supReg(s) && d >= s.reg.from && d <= TODAY();
function supOn(d, id) { const j = jDay(d) || {}, s = supCfg(id); if ((j.sup || []).includes(id)) return true; return supRegDay(s, d) && !(j.sx || []).includes(id); }
// pravidelné štítky (2.11.2026, podnět Pavla: „ráno pravidelně uzemnění a dýchání“): cfg.treg = { id štítku: { from, h } } → od data `from` je štítek
// (ano / ne, ne počítadla) každý den zapnutý sám; vynechání = den.tx (seznam vypnutých). Platí pro vestavěné i vlastní štítky.
const tagReg = id => { const r = (JR.cfg.treg || {})[id]; return r && /^\d{4}-\d{2}-\d{2}$/.test(r.from || '') ? r : null; };
// počítadla (káva, alkohol, meditace) mají navíc výchozí počet r.n (káva 1×) a text množství r.q (např. „12 g mleté kávy“)
const tagRegDay = (id, d) => { const r = tagReg(id), t = tagById(id); return !!(r && t && d >= r.from && d <= TODAY()); };
function tagVal(d, id, j) { j = j || jDay(d) || {}; const v = (j.t || {})[id] || 0; if (v > 0) return v; if (!tagRegDay(id, d) || (j.tx || []).includes(id)) return 0; const t = tagById(id); return t && t.c ? (+tagReg(id).n > 0 ? +tagReg(id).n : t.c) : 1; }
// pravidelná jídla (4.11.2026): cfg.mreg [{ id, s druh, h čas, from, wd [dny 0–6, výchozí Po–Pá], it [{f,g}] }] → chybějící dny (max 14 zpět, dnes až po čase h) se doplní jako jídlo s r:id;
// smazané jídlo si den pamatuje v den.mx (znovu se nedoplní); den, který už má jídlo stejného druhu, se nepřepisuje
const mregList = () => (JR.cfg.mreg || []).filter(r => r && r.id && /^\d{4}-\d{2}-\d{2}$/.test(r.from || '') && Array.isArray(r.it));
function mregApply() {
  const T = TODAY(), now = nowHM(); let n = 0;
  mregList().forEach(r => { const wd = r.wd || [1, 2, 3, 4, 5]; if (!r.it.length) return;
    for (let k = 0; k < 14; k++) { const d = addD(T, -k); if (d < r.from) break;
      if (!wd.includes(new Date(d + 'T12:00:00').getDay()) || (d === T && r.h && now < r.h)) continue;
      const j = JR.days[d]; if (j && ((j.mx || []).includes(r.id) || (j.m || []).some(m => m.r === r.id || m.s === r.s))) continue;
      const jj = jEdit(d); jj.m.push({ s: r.s, h: r.h || '', w: '', r: r.id, it: r.it.map(i => ({ f: i.f, g: i.g })) }); jPut(d, jj); n++; } });
  return n;
}
// množství doplňků (1.11.2026, podnět Pavla: „chybí sloupec kolik, omegu si dávám 2× denně“): cfg.sup[].q = výchozí množství na den (text ≤ 20 znaků),
// den.sq { id: text } = množství jen pro ten den (přepíše výchozí)
const Q_MAX = 20;
const supQ = (d, id) => { const j = jDay(d) || {}, s = supCfg(id), o = j.sq && j.sq[id]; return o != null && o !== '' ? String(o) : ((s && s.q) || ''); };
// „Kolik“ = CELKOVÉ množství na den: číslo + jednotka z rozbalovacího seznamu (Pavel 1.11.2026: kapsle / ml / l / g / kg; tableta = kapsle, starý zápis se čte jako kapsle). Uloženo jako text „4 kapsle“
// (cfg.sup[].q, den.sq[id]) — shodně se zápisem z chatu. Při víc časech (reg.h) se dělí rovným dílem: 4 kapsle ve 2 časech = 2 + 2 (jen po půlkách)
const SUP_UNITS = ['kapsle', 'ml', 'l', 'g', 'kg'];
const SUP_U_ALIAS = { kapsle: 'kapsle', kapsli: 'kapsle', kapsl: 'kapsle', kaps: 'kapsle', tableta: 'kapsle', tablety: 'kapsle', tabletu: 'kapsle', tablet: 'kapsle', ml: 'ml', l: 'l', g: 'g', kg: 'kg' };
function qParse(q) { const m = String(q == null ? '' : q).trim().match(/^(\d+(?:[.,]\d+)?)\s*(.*)$/); if (!m) return { n: '', u: '' }; return { n: m[1].replace('.', ','), u: SUP_U_ALIAS[m[2].trim().toLowerCase()] || '' }; }
const qJoin = (n, u) => { n = String(n || '').trim().replace('.', ','); return n ? n + (u ? ' ' + u : '') : ''; };
function supSplit(q, h) { const n = parseFloat(qParse(q).n.replace(',', '.')), t = (String(h || '').match(/\d{1,2}[:.]\d{2}/g) || []).length;
  if (!(n > 0) || t < 2 || (n / t * 2) % 1) return ''; return Array(t).fill(String(n / t).replace('.', ',')).join(' + '); }
const supSplitTxt = (s, q) => { const x = supSplit(q, s && s.reg && s.reg.h); return x ? ' (' + x + ')' : ''; };
const mealHas = m => m && (m.w || m.h || (m.it || []).length);
// snídaně / oběd / večeře jsou za den jen jednou (Pavel 9.11.2026) → bloky stejného druhu se sloučí: nejdřívější čas, poznámky spojené, položky za sebou; svačina zůstává libovolně
const MEAL_ONCE = ['sn', 'ob', 've'];
function mealsCollapse(j) { const out = [];
  (j.m || []).forEach(m => { const t = MEAL_ONCE.includes(m.s) ? out.find(x => x.s === m.s) : null; if (!t) { out.push(m); return; }
    if (m.h && (!t.h || m.h < t.h)) t.h = m.h;
    if (m.w && !(t.w || '').includes(m.w)) t.w = ((t.w ? t.w + ' · ' : '') + m.w).slice(0, 200);
    if ((m.it || []).length) t.it = (t.it || []).concat(m.it); });
  j.m = out; return j; }
function jEmpty(j) { return !Object.keys(j.t || {}).some(k => j.t[k] > 0) && !(j.m || []).some(mealHas) && !(j.sup || []).length && !(j.sx || []).length && !(j.tx || []).length && !(j.mx || []).length && !Object.keys(j.sq || {}).length && !(j.n || '').trim() && j.kg == null && j.bf == null && !(j.wa > 0) && j.pc == null; }
const jSaveT = {};
function jPut(d, j) {
  // úklid: nulové štítky a prázdná jídla pryč
  Object.keys(j.t).forEach(k => { if (!(j.t[k] > 0)) delete j.t[k]; });
  mealsCollapse(j); j.m = (j.m || []).filter(mealHas);
  if (j.tx && !j.tx.length) delete j.tx;
  if (j.mx && !j.mx.length) delete j.mx;
  if (jEmpty(j)) delete JR.days[d]; else JR.days[d] = j;
  jStatus('Ukládám…');
  clearTimeout(jSaveT[d] && jSaveT[d].t); jSaveT[d] = { _pending: true, t: setTimeout(() => { jSaveT[d]._pending = false; jFlush(d); }, 700) };
}
const jBusy = {}, jAgain = {};
async function jFlush(d) {
  if (jBusy[d]) { jAgain[d] = true; return; }   // jeden zápis dne naráz — jinak by druhý nesl staré „at“ a hlásil souběh sám se sebou
  jBusy[d] = true;
  const day = JR.days[d] || {};
  try {
    const r = CLOUD ? await gsRun('ghJournalSet', CLOUD.key, d, JSON.stringify(day))
      : await (await fetch(`${API}/journal`, { method: 'POST', body: JSON.stringify({ date: d, day: day }), headers: { 'Content-Type': 'text/plain' } })).json();
    if (r.conflict) { jAgain[d] = false; if (r.day) JR.days[d] = r.day; else delete JR.days[d]; renderPage(); jStatus('Deník se mezitím změnil (záznam z chatu) — načteno znovu, zopakuj poslední změnu', true); return; }
    if (!r.ok) throw new Error(r.error || 'neznámá chyba');
    if (r.at && JR.days[d]) JR.days[d].at = r.at;
    jStatus('Uloženo ✓');
  } catch (e) { jStatus('Neuloženo: ' + (e.message || e), true); }
  finally { jBusy[d] = false; if (jAgain[d]) { jAgain[d] = false; jFlush(d); } }
}
// návrat na stránku (telefon z pozadí) → čerstvá data i deník, ať se nepřepíše, co mezitím přišlo z chatu
let lastFetch = Date.now();
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || Date.now() - lastFetch < 120e3 || Object.values(jBusy).some(Boolean) || Object.keys(jSaveT).some(k => jSaveT[k] && jSaveT[k]._pending)) return;
  lastFetch = Date.now();
  try { await fetchData(); dataNote(); renderAll(); } catch (e) {}
});
function jStatus(t, err) { const el = $('jst'); if (el) { el.textContent = t; el.classList.toggle('err', !!err); } }
async function jCfgSave() {
  try {
    const r = CLOUD ? await gsRun('ghJournalCfg', CLOUD.key, JSON.stringify(JR.cfg))
      : await (await fetch(`${API}/journal-cfg`, { method: 'POST', body: JSON.stringify(JR.cfg), headers: { 'Content-Type': 'text/plain' } })).json();
    if (!r.ok) throw new Error(r.error); toast('Uloženo');
  } catch (e) { note('Nastavení deníku se neuložilo: ' + esc(e.message || e), 'warn'); }
}

// ══════════ VLIVY ══════════
// Faktor dne D (večer / během dne) → výsledek ráno D+1 (Garmin přiřazuje spánek a HRV k datu probuzení).
// Výsledek se porovnává s osobním průměrem předchozích 14 rán (min. 5 hodnot) — tím se odfiltruje dlouhodobý trend.
// Efekt = průměrná odchylka dnů S faktorem − dnů BEZ něj; Welchův t. Štítky deníku se hodnotí jen ve dnech, kdy je deník
// vyplněný (nevyplněný den ≠ „bez alkoholu“); údaje z Garminu (trénink, otužování, kroky, stres) platí pro všechny dny.
const OUT = {
  hrv: { l: 'HRV', u: 'ms', k: 'hrv', better: 1, d: 0 },
  sc:  { l: 'Skóre spánku', u: 'b.', k: 'sc', better: 1, d: 0 },
  rhr: { l: 'Klidová TF', u: 'bpm', k: 'rhr', better: -1, d: 1 },
  bb:  { l: 'Body Battery ráno', u: '', k: 'bb', better: 1, d: 0 },
  pc:  { l: 'Ranní pocit', u: '', k: 'pc', better: 1, d: 1, j: 1 },   // I-001: pocit 1–5 z deníku (den.pc), ne z Garminu
};
// hodnota výsledku rána d: z Garminu (BYD) nebo z deníku (o.j — ranní pocit den.pc)
const outVal = (o, d) => o.j ? (jDay(d) ? num(jDay(d)[o.k]) : null) : (BYD[d] ? num(BYD[d][o.k]) : null);
const acts = d => (BYD[d] && BYD[d].a) || [];
const isTrain = a => (a.l || 0) >= 20;
function factors() {
  const J = d => { const j = jDay(d); return j && (Object.keys(j.t || {}).length || (j.m || []).length || (j.sup || []).length || (j.n || '').trim()) ? j : null; }, tg = (d, id, min) => { if (tagRegDay(id, d)) return tagVal(d, id) >= (min || 1) ? 1 : 0; const j = J(d); return j ? ((j.t && j.t[id] || 0) >= (min || 1) ? 1 : 0) : null; };
  const F = [];
  TAGS.forEach(g => g.items.forEach(t => F.push({ id: 't:' + t.id, l: t.l, g: g.g, src: 'deník', f: d => tg(d, t.id) })));
  F.push({ id: 't:alk2', l: 'Alkohol 2+ sklenky', g: 'Jídlo a pití', src: 'deník', f: d => tg(d, 'alk', 2) });
  F.push({ id: 'm:late', l: 'Jídlo po 20 h', g: 'Jídlo a pití', src: 'deník', f: d => { const j = J(d); if (!j) return null; return (j.m || []).some(m => (m.h || '') >= '20:00') || (j.t || {}).vecere_pozde ? 1 : 0; } });
  (JR.cfg.tags || []).forEach(t => F.push({ id: 't:' + t.id, l: t.l, g: 'Vlastní', src: 'deník', f: d => tg(d, t.id) }));
  (JR.cfg.sup || []).forEach(s => F.push({ id: 's:' + s.id, l: s.l, g: 'Doplňky', src: 'deník', f: d => { if (supRegDay(s, d)) return supOn(d, s.id) ? 1 : 0; const j = J(d); return j ? ((j.sup || []).includes(s.id) ? 1 : 0) : null; } }));
  const hasDay = d => !!BYD[d];
  const gF = (id, l, fn) => F.push({ id: id, l: l, g: 'Z Garminu', src: 'Garmin', f: d => hasDay(d) ? (fn(d) ? 1 : 0) : null });
  gF('g:train', 'Trénink (zátěž ≥ 20)', d => acts(d).some(isTrain));
  gF('g:hard', 'Tvrdý trénink (zátěž ≥ 100 / TE ≥ 3,5)', d => acts(d).some(a => (a.l || 0) >= 100 || (a.te || 0) >= 3.5));
  gF('g:late', 'Trénink po 18 h', d => acts(d).some(a => isTrain(a) && a.h >= 18));
  gF('g:cold', 'Otužování (Garmin + deník)', d => acts(d).some(a => sportOf(a) === 'otuz') || tg(d, 'otuz') === 1);
  gF('g:sauna', 'Sauna (Garmin + deník)', d => acts(d).some(a => /sauna/i.test(a.n || '')) || tg(d, 'sauna') === 1);
  gF('g:med', 'Meditace / dech (Garmin + deník)', d => acts(d).some(a => /medit|breath|dech/i.test((a.n || '') + ' ' + (a.k || ''))) || tg(d, 'med') === 1 || tg(d, 'dech') === 1);
  gF('g:steps', 'Kroky ≥ 10 000', d => (BYD[d].stp || 0) >= 10000);
  gF('g:stress', 'Stresový den (Ø stres ≥ 40)', d => (BYD[d].st || 0) >= 40);
  // jídlo z databáze — jen dny s položkami (jinak null); hranice „hodně / málo“ = horní / dolní čtvrtina tvých vlastních dnů, nebo cíl
  const ND = {}; Object.keys(JR.days).forEach(d => { const n = nutDay(d); if (n) ND[d] = n; });
  const nds = Object.values(ND), q = (k, p) => { const v = nds.map(x => x[k]).sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * p))] : null; };
  const G = goals(), kHi = q('k', .75), kLo = q('k', .25), pLo = G.p ? G.p * .8 : q('p', .25);
  // I-026 voda: jen dny se zápisem vody (jinak null); málo = pod 1,5 l
  F.push({ id: 'n:wlo', l: 'Málo vody (< 1,5 l)', g: 'Jídlo', src: 'jídlo', f: d => { const j = jDay(d); return j && j.wa > 0 ? (j.wa < 1500 ? 1 : 0) : null; } });
  const nF = (id, l, fn) => F.push({ id: id, l: l, g: 'Jídlo', src: 'jídlo', f: d => ND[d] ? (fn(ND[d], d) ? 1 : 0) : null });
  if (nds.length) {
    nF('n:khi', `Hodně kalorií (≥ ${fmt(Math.round(kHi))} kcal)`, n => n.k >= kHi);
    nF('n:klo', `Málo kalorií (≤ ${fmt(Math.round(kLo))} kcal)`, n => n.k <= kLo);
    nF('n:plo', `Málo bílkovin (< ${fmt(Math.round(pLo))} g)`, n => n.p < pLo);
    nF('n:ceve', 'Sacharidy hlavně večer (≥ 50 % po 18 h)', n => n.c > 0 && n.eveC >= n.c * .5);
    nF('n:late', 'Po 20 h aspoň 500 kcal', n => n.late >= 500);
    nF('n:def', 'Deficit ≥ 500 kcal proti Garminu', (n, d) => BYD[d] && num(BYD[d].kc) != null && n.k <= num(BYD[d].kc) - 500);
  }
  return F;
}
function influence(ok) {
  const o = OUT[ok], rows = [];
  DAYS.forEach(x => {
    const y = outVal(o, addD(x.d, 1)); if (y == null) return;
    const prev = []; for (let i = 0; i < 14; i++) { const v = outVal(o, addD(x.d, -i)); if (v != null) prev.push(v); }
    if (prev.length < 5) return;
    rows.push({ d: x.d, r: y - avg(prev) });
  });
  const res = factors().map(f => {
    const w = [], wo = [];
    rows.forEach(r => { const x = f.f(r.d); if (x == null) return; (x ? w : wo).push(r.r); });
    if (w.length < 3 || wo.length < 3) return { f, n1: w.length, n0: wo.length, ok: false };
    const e = avg(w) - avg(wo), se = Math.sqrt(vr(w) / w.length + vr(wo) / wo.length), t = se > 0 ? e / se : 0;
    return { f, n1: w.length, n0: wo.length, e, t, ok: true, good: e * o.better > 0 };
  });
  return { rows: rows.length, ok: res.filter(r => r.ok).sort((a, b) => Math.abs(b.t) - Math.abs(a.t)), few: res.filter(r => !r.ok && r.n1 > 0) };
}
function confPill(r) { return r.n1 < 8 ? '<span class="pill pill-ok">málo dat</span>' : Math.abs(r.t) >= 2 ? '<span class="pill pill-info">průkazné</span>' : '<span class="pill pill-ok">naznačuje</span>'; }
function infRows(res, o, max) {
  const m = Math.max(...res.map(r => Math.abs(r.e)), 0.0001);
  return res.slice(0, max || 99).map(r => {
    const w = Math.abs(r.e) / m * 50, col = tok(r.good ? '--green' : '--red');
    const bar = `<i style="background:${col};width:${w}%;${r.e >= 0 ? 'left:50%' : 'right:50%'}"></i>`;
    return `<div class="inf"><div class="inf-n">${esc(r.f.l)}<small>${esc(r.f.src)} · ${r.n1}× s, ${r.n0}× bez</small></div><div class="dbar">${bar}</div>`
      + `<div class="inf-v" style="color:${col}">${sgn(r.e, o.d)} ${esc(o.u)}<small>${confPill(r)}</small></div></div>`;
  }).join('');
}

// ══════════ VYKRESLENÍ ══════════
const IC = {
  dnes: '<path d="M3 12h4l2-5 4 10 2-5h6"/>',
  trendy: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  denik: '<path d="M4 4h12a4 4 0 0 1 4 4v12H8a4 4 0 0 1-4-4z"/><path d="M8 9h8M8 13h6"/>',
  vlivy: '<circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8"/>',
  jidlo: '<path d="M7 3v8a2 2 0 0 0 2 2v8M5 3v5a2 2 0 0 0 2 2M11 3v5a2 2 0 0 1-2 2"/><path d="M17 21V3c-2 1-3 3.5-3 7 0 1.6 1.3 3 3 3"/>',
  beh: '<circle cx="14.5" cy="4" r="2"/><path d="M7 21l3.5-6 3 2.5V22M6 11.5l3.5-3.5 4 1 2.5 3.5 3 1"/><path d="M10.5 15l1.5-5"/>',
  inov: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
  zdravi: '<path d="M12 21s-7-4.4-9.2-9A5 5 0 0 1 12 6.5 5 5 0 0 1 21.2 12C19 16.6 12 21 12 21z"/><path d="M8 12h2.5l1.2-2.5 2 5 1.3-2.5H16"/>',
  nast: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};
const NAV = [['dnes', 'Dnes'], ['trendy', 'Trendy'], ['denik', 'Deník'], ['jidlo', 'Jídlo'], ['beh', 'Trénink'], ['zdravi', 'Zdraví'], ['vlivy', 'Vlivy'], ['inov', 'Inovace'], ['nast', 'Nastavení']];
// telefon: spodní lišta max 6 položek (dotyk ≥ 44 px na 390 px) — Zdraví, Vlivy a Inovace jsou ve Víc (= Nastavení), odznak Inovací se ukáže na Víc
const BNAV_SKIP = ['zdravi', 'vlivy', 'inov'];
const svgI = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[k]}</svg>`;
function navInit() {
  $('tabs').innerHTML = NAV.map(([k, l]) => `<button class="tab" data-p="${k}">${svgI(k)}${l}<span class="nb" data-nb="${k}"></span></button>`).join('');
  $('sidenav').innerHTML = '<div class="sn-gl">Garmin Health</div>' + NAV.map(([k, l]) => `<button class="sn-i" data-p="${k}">${svgI(k)}<span>${l}</span><span class="nb" data-nb="${k}"></span></button>`).join('')
    + '<div class="sn-foot" id="snfoot"></div>';
  $('bnav').innerHTML = NAV.filter(([k]) => !BNAV_SKIP.includes(k)).map(([k, l]) => `<button class="bnav-i" data-p="${k}">${svgI(k)}<span>${l === 'Nastavení' ? 'Víc' : l}</span><span class="nb" data-nb="${k === 'nast' ? 'inov' : k}"></span></button>`).join('');
  document.querySelectorAll('[data-p]').forEach(b => b.addEventListener('click', () => go(b.dataset.p)));
}
function go(p) {
  PAGE = p; try { history.replaceState(null, '', '#' + p); } catch (e) {} try { localStorage.setItem('gh_page', p); } catch (e) {}   // poslední záložka přežije obnovení stránky (v Apps Scriptu hash nestačí)
  document.querySelectorAll('.page').forEach(s => s.classList.toggle('active', s.id === 'p-' + p));
  document.querySelectorAll('[data-p]').forEach(b => { const on = b.dataset.p === p; b.classList.toggle('active', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  renderPage(); window.scrollTo(0, 0);
}
function renderAll() {
  $('age').textContent = ageText(); $('age').classList.toggle('stale', !!(META && META.stale));
  const f = $('snfoot'); if (f) f.innerHTML = DATA ? 'Data za ' + esc(dShort(DATA.date)) + '<br>' + esc(ageText()) : '';
  navBadges(); renderPage(); vlSnap();
}
// I-005: průkazné Vlivy na HRV pro nedělní e-mail (Apps Script je nepočítá) → garmin_ui.vl, nejvýš 1× denně, ~0,3 kB
function vlSnap() {
  try {
    if (!DATA || DAYS.length < 21) return;
    const u = uiGet(); if (u.vl && u.vl.at === TODAY()) return;
    const r = influence('hrv').ok.filter(x => Math.abs(x.t) >= 2 && x.n1 >= 8).slice(0, 3)
      .map(x => ({ l: String(x.f.l).slice(0, 60), e: Math.round(x.e * 10) / 10, n: x.n1, g: x.good ? 1 : 0 }));
    u.vl = { at: TODAY(), r: r }; uiSet(u);
  } catch (e) { console.warn('vlSnap', e); }
}
function navBadges() { const n = inovOpen().length; document.querySelectorAll('[data-nb="inov"]').forEach(b => { b.textContent = n || ''; b.title = n ? n + ' k hlasování' : ''; }); }
function renderPage() {
  if (!DATA) return;
  try { ({ dnes: renderDnes, trendy: renderTrendy, denik: renderDenik, jidlo: renderJidlo, beh: renderBeh, zdravi: renderZdravi, vlivy: renderVlivy, inov: renderInov, nast: renderNast })[PAGE](); }
  catch (e) { console.error(e); $('p-' + PAGE).innerHTML = '<div class="card empty">Chyba vykreslení: ' + esc(e.message || e) + '</div>'; }
}

// ── minigrafy ──
function spark(vals, col) {
  const v = vals.map(num), ok = v.filter(x => x != null); if (ok.length < 2) return '';
  const W = 200, H = 36, mn = Math.min(...ok), mx = Math.max(...ok), rg = mx - mn || 1;
  const pts = v.map((x, i) => x == null ? null : [i * W / (v.length - 1), H - 4 - (x - mn) / rg * (H - 8)]).filter(Boolean);
  const last = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline fill="none" stroke="${col}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" points="${pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}"/><circle cx="${last[0]}" cy="${last[1]}" r="2.6" fill="${col}"/></svg>`;
}
function ring(score, col) {
  const r = 52, c = 2 * Math.PI * r, p = score == null ? 0 : Math.max(0, Math.min(100, score)) / 100;
  return `<div class="ring"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="${r}" fill="none" stroke="${tok('--bg4')}" stroke-width="10"/>`
    + `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${col}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${(c * p).toFixed(1)} ${c.toFixed(1)}"/></svg>`
    + `<div class="ring-v"><div class="ring-n">${score == null ? '—' : score}</div><div class="ring-u">ze 100</div></div></div>`;
}
const last14 = k => { const out = []; for (let i = 13; i >= 0; i--) { const x = BYD[addD(TODAY(), -i)]; out.push(x ? x[k] : null); } return out; };
function avgK(k, n) { const v = []; for (let i = 0; i < n; i++) { const x = BYD[addD(TODAY(), -i)]; if (x && num(x[k]) != null) v.push(num(x[k])); } return v.length ? avg(v) : null; }
function pill(t, kind) { return `<span class="pill pill-${kind}">${esc(t)}</span>`; }

// ── budíky (z původního dashboardu): ručička = dnes, rysky = Ø 7 dní (modrá) a 14 dní (fialová) ──
function gauge(value, min, max, zones, unit, a7, a14) {
  const cx = 70, cy = 72, r = 54, sw = 12, P = v => Math.max(0, Math.min(1, (v - min) / (max - min)));
  const pt = (v, rad) => { const a = Math.PI * (1 - P(v)); return [cx + rad * Math.cos(a), cy - rad * Math.sin(a)]; };
  const arc = (v1, v2, col, w) => { if (v2 <= v1) return ''; const [x1, y1] = pt(v1, r), [x2, y2] = pt(v2, r);
    return `<path d="M${x1.toFixed(1)},${y1.toFixed(1)} A${r},${r} 0 0,1 ${x2.toFixed(1)},${y2.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${w || sw}"/>`; };
  const tick = (v, col, ro, ri) => { if (v == null) return ''; const [x1, y1] = pt(v, ro), [x2, y2] = pt(v, ri);
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="3" stroke-linecap="round"/>`; };
  const nd = value == null || isNaN(value), bg = tok('--bg'), z = zones.filter(x => x.to > x.from);
  let s = arc(min, max, tok('--bg4'), sw) + z.map(x => arc(x.from, x.to, x.c)).join('');
  s += z.slice(1).map(x => { const [x1, y1] = pt(x.from, r - sw / 2 - 1), [x2, y2] = pt(x.from, r + sw / 2 + 1); return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${bg}" stroke-width="2"/>`; }).join('');
  s += tick(a14, tok('--purple'), r + sw / 2 + 9, r + sw / 2 + 2) + tick(a7, tok('--blue'), r + sw / 2 + 8, r + sw / 2 + 1);
  if (!nd) { const [nx, ny] = pt(value, r - 6); s += `<line x1="${cx}" y1="${cy}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="${tok('--text')}" stroke-width="2.2" stroke-linecap="round"/>`; }
  s += `<circle cx="${cx}" cy="${cy}" r="5" fill="${tok('--bg3')}" stroke="${tok('--text2')}" stroke-width="2"/>`;
  return `<svg class="gauge" viewBox="0 0 140 80" role="img" aria-label="${nd ? 'bez dat' : esc(String(value)) + ' ' + esc(unit || '')}">${s}</svg>`;
}
function gaugesHtml(v) {
  const G = tok('--green'), A = tok('--amber'), C = tok('--crit');
  const ca = v.ca ?? 50, a = (k, n) => { const x = avgK(k, n); return x == null ? null : Math.round(x); };
  const L = [
    { l: 'HRV', v: v.hrv, u: 'ms', min: 0, max: 55, z: [{ from: 0, to: T.hrv_warn.val, c: C }, { from: T.hrv_warn.val, to: T.hrv_ok.val, c: A }, { from: T.hrv_ok.val, to: 55, c: G }], a7: a('hrv', 7), a14: a('hrv', 14) },
    { l: 'Klidová TF', v: v.hr, u: 'bpm', min: 38, max: 75, z: [{ from: 38, to: T.hr_ok.val, c: G }, { from: T.hr_ok.val, to: T.hr_warn.val, c: A }, { from: T.hr_warn.val, to: 75, c: C }], a7: a('rhr', 7), a14: a('rhr', 14) },
    { l: 'Body Battery', v: v.bb, u: '', min: 0, max: 100, z: [{ from: 0, to: T.bb_warn.val, c: C }, { from: T.bb_warn.val, to: T.bb_ok.val, c: A }, { from: T.bb_ok.val, to: 100, c: G }], a7: a('bb', 7), a14: a('bb', 14) },
    { l: 'Připravenost', v: v.sc, u: '', min: 0, max: 100, z: [{ from: 0, to: T.ready_warn.val, c: C }, { from: T.ready_warn.val, to: T.ready_ok.val, c: A }, { from: T.ready_ok.val, to: 100, c: G }] },
    { l: 'Spánek', v: v.ss, u: '', min: 0, max: 100, z: [{ from: 0, to: T.sleep_warn.val, c: C }, { from: T.sleep_warn.val, to: 70, c: A }, { from: 70, to: 100, c: G }], a7: a('sc', 7), a14: a('sc', 14) },
    { l: 'Fitness věk', v: v.fa == null ? null : Math.round(v.fa * 10) / 10, u: 'let', min: 30, max: 65, z: [{ from: 30, to: ca, c: G }, { from: ca, to: ca + 5, c: A }, { from: ca + 5, to: 65, c: C }] },
  ];
  return L.map(g => `<div class="gc"><div class="lbl">${esc(g.l)}</div>${gauge(g.v, g.min, g.max, g.z, g.u, g.a7, g.a14)}`
    + `<div class="gc-v">${g.v == null ? '—' : esc(String(g.v))}<small>${esc(g.u)}</small></div>`
    + `<div class="gc-a">${g.a7 != null ? `<span class="g7">7d ${g.a7}</span>` : ''}${g.a14 != null ? `<span class="g14">14d ${g.a14}</span>` : ''}</div></div>`).join('');
}

// ── Krátce: co se zlepšuje / zhoršuje (tento týden vs minulý), série dní a vliv včerejška z deníku — jen z čísel, žádné domýšlení ──
const BRIEF_M = [
  { k: 'hrv', l: 'HRV', u: 'ms', b: 1, thr: 2, d: 0 }, { k: 'rhr', l: 'klidová TF', u: 'bpm', b: -1, thr: 1.5, d: 1 },
  { k: 'sc', l: 'skóre spánku', u: 'b.', b: 1, thr: 3, d: 0 }, { k: 'bb', l: 'Body Battery ráno', u: '', b: 1, thr: 5, d: 0 },
  { k: 'sh', l: 'délka spánku', u: 'h', b: 1, thr: 0.33, d: 1 }, { k: 'st', l: 'stres', u: '', b: -1, thr: 3, d: 0 },
];
function briefOf() {
  const ref = (DATA && DATA.date) || TODAY(), win = (k, from, n) => { const v = []; for (let i = from; i < from + n; i++) { const x = BYD[addD(ref, -i)]; if (x && num(x[k]) != null) v.push(num(x[k])); } return v; };
  const up = [], down = [], same = [];
  BRIEF_M.forEach(m => {
    const a = win(m.k, 0, 7), p = win(m.k, 7, 7); if (a.length < 4 || p.length < 4) return;
    const diff = avg(a) - avg(p), r = { m: m, now: avg(a), diff: diff };
    if (Math.abs(diff) < m.thr) same.push(r); else (diff * m.b > 0 ? up : down).push(r);
  });
  const rank = (x, y) => Math.abs(y.diff) / y.m.thr - Math.abs(x.diff) / x.m.thr; up.sort(rank); down.sort(rank);
  const fv = (v, m) => m.k === 'sh' ? hm(v) : fmt(v, m.d) + (m.u ? ' ' + m.u : ''), fd = (v, m) => m.k === 'sh' ? (v > 0 ? '+' : '−') + Math.round(Math.abs(v) * 60) + ' min' : sgn(v, m.d) + (m.u ? ' ' + m.u : '');
  const item = r => `<b>${esc(r.m.l)}</b> ${esc(fv(r.now, r.m))} (${esc(fd(r.diff, r.m))})`;
  const out = [];
  if (up.length) out.push({ k: 'up', h: 'Zlepšuje se', t: up.slice(0, 3).map(item).join(', ') });
  if (down.length) out.push({ k: 'down', h: 'Zhoršuje se', t: down.slice(0, 3).map(item).join(', ') });
  if ((up.length || down.length) && same.length) out.push({ k: 'eq', h: 'Beze změny', t: same.map(r => esc(r.m.l)).join(', ') });
  if (!up.length && !down.length && same.length) out.push({ k: 'eq', h: 'Stabilní týden', t: 'Žádná z hlavních hodnot se proti minulému týdnu výrazně nezměnila.' });
  // série: HRV klesá / TF roste aspoň 3 rána po sobě
  const streak = (k, dir) => { let n = 0; for (let i = 0; i < 10; i++) { const a = BYD[addD(ref, -i)], b = BYD[addD(ref, -i - 1)]; if (!a || !b || num(a[k]) == null || num(b[k]) == null || (num(a[k]) - num(b[k])) * dir <= 0) break; n++; } return n; };
  const sH = streak('hrv', -1), sR = streak('rhr', 1), sHu = streak('hrv', 1);
  if (sH >= 3) out.push({ k: 'down', h: 'Série', t: `HRV klesá <b>${sH}. ráno po sobě</b> — zvaž lehčí den a víc spánku.` });
  else if (sR >= 3) out.push({ k: 'down', h: 'Série', t: `Klidová TF roste <b>${sR}. ráno po sobě</b> — může jít o únavu nebo nástup nemoci.` });
  else if (sHu >= 3) out.push({ k: 'up', h: 'Série', t: `HRV roste <b>${sHu}. ráno po sobě</b>.` });
  // včerejšek z deníku: faktory s průkazným vlivem na HRV, které včera platily
  try {
    if (DAYS.length > 20) {
      const y = addD(ref, -1), inf = influence('hrv').ok.filter(r => Math.abs(r.t) >= 2 && r.n1 >= 8 && r.f.f(y) === 1 && !(r.f.id === 't:alk2'));
      if (inf.length) out.push({ k: inf[0].good ? 'up' : 'down', h: 'Včera', t: inf.slice(0, 2).map(r => `<b>${esc(r.f.l)}</b> — u tebe v průměru ${esc(sgn(r.e, 0))} ms HRV další ráno`).join('; ') + '.' });
    }
  } catch (e) {}
  return out;
}
function briefHtml() {
  const b = briefOf(); if (!b.length) return '';
  const ic = { up: '▲', down: '▼', eq: '■' };
  return `<div class="card brief"><div class="card-h"><div class="card-t">Krátce</div><span class="card-s">7 dní vs předchozích 7</span></div>`
    + b.map(x => `<div class="br br-${x.k}"><span class="br-i" aria-hidden="true">${ic[x.k]}</span><div><span class="br-h">${esc(x.h)}:</span> ${x.t}</div></div>`).join('') + '</div>';
}


// ── Ranní pocit (I-001): jedno klepnutí 1–5 → den.pc; Vlivy ho berou jako další výsledek, Trendy vedle HRV ──
const PC_L = ['', 'mizerně', 'slabě', 'ujde to', 'dobře', 'skvěle'];
function pcHtml(d, R) {
  const v = (jDay(d) || {}).pc;
  const btn = n => `<button type="button" class="pcb${v === n ? ' on' : ''}" data-pc="${n}" aria-pressed="${v === n}" title="${PC_L[n]}"><b>${n}</b><span>${PC_L[n]}</span></button>`;
  let cmp = '';
  if (v != null && R && R.score != null) {
    const rb = R.score >= T.ready_ok.val ? 3 : R.score >= T.ready_warn.val ? 2 : 1, pb = v >= 4 ? 3 : v === 3 ? 2 : 1;
    cmp = `<div class="xs t2 pc-cmp">Pocit ${v}/5 · odhad připravenosti ${R.score} — ${rb === pb ? 'shodují se' : pb > rb ? 'cítíš se líp, než ukazují čísla' : 'cítíš se hůř, než ukazují čísla — poslechni tělo'}.</div>`;
  }
  return `<div class="pc"><div class="lbl">Jak se ráno cítíš?</div><div class="pc-row" id="pcrow">${[1, 2, 3, 4, 5].map(btn).join('')}</div>${cmp}</div>`;
}
function bindPc(root, d, after) {
  root.querySelectorAll('[data-pc]').forEach(b => b.addEventListener('click', () => { const j = jEdit(d), n = +b.dataset.pc;
    if (j.pc === n) delete j.pc; else j.pc = n; jPut(d, j); after(); }));
}

// ── Stav regenerace podle trendu HRV (I-002, princip HRV4Training): 7denní Ø HRV proti normálnímu pásmu (Ø 60 dní před tím ± 0,5 SD),
// kolísání HRV (CV 7 dní) proti obvyklému a klidová TF 7 dní proti Ø 60 dní. Bez vyplňování, orientační. ──
function recovOf() {
  const ref = (DATA && DATA.date) || TODAY(), vals = (k, from, n) => { const v = []; for (let i = from; i < from + n; i++) { const x = BYD[addD(ref, -i)]; if (x && num(x[k]) != null) v.push(num(x[k])); } return v; };
  const h7 = vals('hrv', 0, 7), hb = vals('hrv', 7, 60);
  if (h7.length < 5 || hb.length < 20) return null;
  const m = avg(hb), sd = Math.sqrt(vr(hb)), lo = m - 0.5 * sd, hi = m + 0.5 * sd, a7 = avg(h7), cv = a => avg(a) ? Math.sqrt(vr(a)) / avg(a) * 100 : null;
  const cvs = []; for (let i = 7; i <= 60; i++) { const w = vals('hrv', i, 7); if (w.length >= 5) cvs.push(cv(w)); }
  const cv7 = cv(h7), cvB = cvs.length ? avg(cvs) : null, r7 = vals('rhr', 0, 7), rb = vals('rhr', 7, 60);
  const dR = r7.length >= 4 && rb.length >= 20 ? avg(r7) - avg(rb) : null, cvHi = cvB != null && cv7 > cvB * 1.5, cvUp = cvB != null && cv7 > cvB * 1.25;
  let k, l, t;
  if (a7 < lo && ((dR != null && dR >= 2) || cvUp)) { k = 'crit'; l = 'Nahromaděná únava'; t = 'HRV je celý týden pod tvým normálem a ' + (dR != null && dR >= 2 ? 'klidová TF je vyšší' : 'víc kolísá') + '. Ber to jako signál ubrat a dospat.'; }
  else if (a7 < lo) { k = 'amber'; l = 'Riziko přetížení'; t = 'Týdenní Ø HRV kleslo pod tvůj normál. Zvaž lehčí dny, dokud se nevrátí.'; }
  else if (cvHi) { k = 'amber'; l = 'Nestabilní'; t = 'HRV ze dne na den výrazně víc kolísá než obvykle — tělo se se zátěží zatím vyrovnává hůř.'; }
  else if (cvB != null && cv7 <= cvB) { k = 'good'; l = 'Zvládáš zátěž'; t = 'HRV v normálu a stabilní — tělo se se zátěží vyrovnává dobře.'; }
  else { k = 'ok'; l = 'Stabilní'; t = 'HRV v normálu, kolísání trochu vyšší než obvykle. Nic neobvyklého.'; }
  return { k, l, t, a7, lo, hi, cv7, cvB, dR, n: hb.length };
}
function recovHtml() {
  const r = recovOf(); if (!r) return '';
  return `<div class="card recov"><div class="card-h"><div class="card-t">Regenerace za týden</div>${pill(r.l, r.k)}</div>
    <div class="sm" style="margin-bottom:var(--sp-3)">${esc(r.t)}</div>
    <div class="stats">${stat('HRV Ø 7 dní', fmt(r.a7) + ' ms')}${stat('Tvůj normál', fmt(r.lo) + '–' + fmt(r.hi) + ' ms')}${stat('Kolísání (CV)', fmt(r.cv7, 1) + ' %' + (r.cvB != null ? ' · obvykle ' + fmt(r.cvB, 1) : ''))}${r.dR != null ? stat('Klidová TF vs normál', sgn(r.dR, 1) + ' bpm') : ''}</div>
    <div class="xs muted" style="margin-top:var(--sp-2)">Normál = Ø HRV ${r.n} dní před tímto týdnem ± 0,5 SD. Princip podle HRV4Training, orientační.</div></div>`;
}

// ── Spánkový dluh za 14 nocí (I-009, princip RISE): potřeba = nastavení, jinak Ø délky nocí se skóre ≥ 80 za 90 dní (7–9 h, bez dat 8 h);
// dluh = Σ váha × (potřeba − spánek) za 14 nocí, poslední noc váží nejvíc (14/7,5 … 1/7,5, Σ vah = 14), dluh nejméně 0. Cíl pod 5 h. ──
function sleepNeed() {
  const set = num(T.sleep_need && T.sleep_need.val); if (set && set >= 4 && set <= 12) return { h: set, auto: false };
  const ref = (DATA && DATA.date) || TODAY(), g = [];
  for (let i = 0; i < 90; i++) { const x = BYD[addD(ref, -i)]; if (x && num(x.sh) != null && num(x.sc) >= 80) g.push(num(x.sh)); }
  return { h: g.length >= 10 ? Math.max(7, Math.min(9, avg(g))) : 8, auto: true, n: g.length };
}
// ── Potřeba spánku dnes (I-025, princip Wahoo My Readiness / Oura — vzorce nezveřejňují, čísla jsou náš orientační odhad):
// základ (sleepNeed) + zátěž dneška z Garminu (Σ zátěže aktivit proti tvému Ø dne s tréninkem za 28 dní: ≥ 1,5× +30 min, ≥ 1× +15 min)
// + splátka dluhu (čtvrtina dluhu za 14 nocí, nejvýš 45 min); celkem nejvýš +75 min. ──
function needTonight() {
  const ref = TODAY(), N = sleepNeed(), x = BYD[ref], load = x && x.a ? x.a.reduce((s, a) => s + (num(a.l) || 0), 0) : 0, b = [];
  for (let i = 1; i <= 28; i++) { const y = BYD[addD(ref, -i)], l = y && y.a ? y.a.reduce((s, a) => s + (num(a.l) || 0), 0) : 0; if (l > 0) b.push(l); }
  const base = b.length >= 4 ? avg(b) : null, ratio = base && load > 0 ? load / base : null;
  const tr = ratio == null ? 0 : ratio >= 1.5 ? 30 : ratio >= 1 ? 15 : 0;
  const dref = (DATA && DATA.date) || ref, d = debtAt(dref, N.h), db = d == null ? 0 : Math.min(45, Math.round(d * 60 / 4 / 5) * 5);
  const add = Math.min(75, tr + db);
  return { base: N.h, auto: N.auto, load, ratio, tr, db, add, h: N.h + add / 60, debt: d };
}
function debtAt(ref, need) {
  let dv = 0, w = 0, n = 0;
  for (let i = 0; i < 14; i++) { const x = BYD[addD(ref, -i)], h = x ? num(x.sh) : null; if (h == null) continue; const wi = (14 - i) / 7.5; dv += wi * (need - h); w += wi; n++; }
  return n >= 10 ? Math.max(0, dv * 14 / w) : null;   // chybějící noci: dluh se dopočte poměrem vah
}
function debtOf() {
  const ref = (DATA && DATA.date) || TODAY(), N = sleepNeed(), d = debtAt(ref, N.h); if (d == null) return null;
  const w = debtAt(addD(ref, -7), N.h), dd = w == null ? null : d - w;
  const k = d < 5 ? 'good' : d < 10 ? 'amber' : 'crit', l = d < 5 ? 'v cíli' : d < 10 ? 'vyšší' : 'vysoký';
  return { d, w, dd, k, l, need: N };
}
function debtHtml() {
  const r = debtOf(); if (!r) return '';
  const tr = r.dd == null ? '' : Math.abs(r.dd) < 0.5 ? 'Za týden beze změny.' : r.dd > 0 ? 'Za týden narostl o ' + hm(r.dd) + ' — dopřej si dřívější večery.' : 'Za týden ho splácíš (−' + hm(-r.dd) + ').';
  return `<div class="card debt"><div class="card-h"><div class="card-t">Spánkový dluh</div>${pill(r.l, r.k)}</div>
    <div class="kpi-v">${hm(r.d)}</div><div class="sm t2" style="margin:var(--sp-2) 0">${esc(tr)} Cíl je pod 5 h.</div>
    <div class="xs muted">Za 14 nocí proti potřebě ${hm(r.need.h)}${r.need.auto ? ' (odhad z tvých nocí se skóre ≥ 80, v Nastavení jde přepsat)' : ' (z Nastavení)'}; novější noci váží víc. Princip RISE, orientační.</div></div>`;
}

// ── Ranní signál nemoci (I-010, princip Oura Symptom Radar): poslední ráno proti Ø 30 předchozích dní (≥ 14 hodnot).
// Odchylka: dýchání v noci z ≥ 1,5 SD a ≥ +0,7 dechu/min, klidová TF z ≥ 1,5 a ≥ +3 bpm, HRV z ≤ −1,5 a ≥ 10 % pod Ø.
// 2 odchylky = drobné známky, 3 (nebo 2 dvě rána po sobě) = výrazné. Orientační, ne diagnóza. ──
function illDevs(ref) {
  const x = BYD[ref]; if (!x) return null;
  const M = [['rs', 'Dýchání v noci', 'dechu/min', 1, 0.7, 1], ['rhr', 'Klidová TF', 'bpm', 1, 3, 0], ['hrv', 'HRV', 'ms', -1, 0.1, 0]];
  const val = (y, k) => y ? (k === 'rs' ? num(y.rsN ?? y.rs) : num(y[k])) : null, out = [];
  let have = 0;
  M.forEach(([k, l, u, dir, minD, dec]) => { const v = val(x, k); if (v == null) return; const b = []; for (let i = 1; i <= 30; i++) { const y = val(BYD[addD(ref, -i)], k); if (y != null) b.push(y); }
    if (b.length < 14) return; have++; const m = avg(b), sd = Math.sqrt(vr(b)) || 1e-9, z = (v - m) / sd, d = v - m;
    const hit = dir > 0 ? z >= 1.5 && d >= minD : z <= -1.5 && -d >= minD * m;
    if (hit) out.push({ k, l, u, v, m, d, dec }); });
  return have >= 2 ? out : null;
}
function illOf() {
  const ref = (DATA && DATA.date) || TODAY(), a = illDevs(ref); if (!a || a.length < 2) return null;
  const p = illDevs(addD(ref, -1)), strong = a.length >= 3 || (p && p.length >= 2);
  return { lvl: strong ? 'crit' : 'warn', devs: a, two: !!(p && p.length >= 2) };
}

// ── Ideální čas usínání (I-003, princip Oura Bedtime Guidance): noci za 60 dní s časem usnutí (bt, z Apps Scriptu), ≥ 14 nocí;
// nejlepší třetina podle skóre spánku (při shodě nižší klidová TF) → okno = 25.–75. percentil jejich usnutí, nejméně 30 min kolem mediánu. ──
const btNorm = m => m == null ? null : (m < 12 * 60 ? m + 1440 : m);   // po půlnoci = pokračování večera
const clk = m => { m = Math.round(((m % 1440) + 1440) % 1440); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); };
function bedOf() {
  const ref = (DATA && DATA.date) || TODAY(), all = [];
  for (let i = 0; i < 60; i++) { const x = BYD[addD(ref, -i)]; if (x && num(x.bt) != null && num(x.sc) != null) all.push({ d: x.d, b: btNorm(num(x.bt)), sc: num(x.sc), rhr: num(x.rhr) }); }
  if (all.length < 14) return { n: all.length };
  const best = all.slice().sort((p, q) => q.sc - p.sc || ((p.rhr ?? 99) - (q.rhr ?? 99))).slice(0, Math.max(5, Math.round(all.length / 3)));
  const bs = best.map(x => x.b).sort((p, q) => p - q), pc = f => bs[Math.min(bs.length - 1, Math.max(0, Math.round(f * (bs.length - 1))))];
  const med = pc(0.5); let lo = pc(0.25), hi = pc(0.75); if (hi - lo < 30) { lo = med - 15; hi = med + 15; }
  const inW = all.filter(x => x.b >= lo && x.b <= hi), outW = all.filter(x => x.b < lo || x.b > hi), last7 = all.filter(x => x.d > addD(ref, -7));
  return { n: all.length, lo, hi, scIn: inW.length >= 3 ? avg(inW.map(x => x.sc)) : null, scOut: outW.length >= 3 ? avg(outW.map(x => x.sc)) : null, b7: last7.length ? avg(last7.map(x => x.b)) : null };
}
function needLine() {
  const n = needTonight(); if (!n) return '';
  const why = [n.tr ? 'trénink dnes +' + n.tr + ' min' : '', n.db ? 'splátka dluhu +' + n.db + ' min' : ''].filter(Boolean).join(', ');
  return `<div class="sm t2" id="need-tn" style="margin:var(--sp-2) 0"><b>Dnes potřebuješ zhruba ${hm(n.h)} spánku</b> — ${n.add ? 'základ ' + hm(n.base) + ', ' + why + '.' : 'tvůj základ, bez přídavku (lehký den a dluh v normě).'}</div>`;
}
function bedHtml() {
  const r = bedOf(); if (!r.n) return '';
  if (r.lo == null) return `<div class="card bed"><div class="card-h"><div class="card-t">Ideální čas usínání</div>${pill('sbírám data', 'ok')}</div><div class="sm t2">Okno se ukáže po 14 nocích s časem usnutí (zatím ${r.n}).</div></div>`;
  const vs = r.b7 == null ? '' : r.b7 > r.hi ? 'Posledních 7 nocí usínáš později (Ø ' + clk(r.b7) + ').' : r.b7 < r.lo ? 'Posledních 7 nocí usínáš dřív (Ø ' + clk(r.b7) + ').' : 'Posledních 7 nocí jsi v okně (Ø ' + clk(r.b7) + ').';
  return `<div class="card bed"><div class="card-h"><div class="card-t">Ideální čas usínání</div>${pill(r.b7 != null && r.b7 >= r.lo && r.b7 <= r.hi ? 'v okně' : 'mimo okno', r.b7 != null && r.b7 >= r.lo && r.b7 <= r.hi ? 'good' : 'amber')}</div>
    <div class="kpi-v">${clk(r.lo)}–${clk(r.hi)}</div><div class="sm t2" style="margin:var(--sp-2) 0">${esc(vs)}${r.scIn != null && r.scOut != null ? ' Skóre spánku v okně Ø ' + fmt(r.scIn) + ', mimo Ø ' + fmt(r.scOut) + '.' : ''}</div>
    ${needLine()}
    <div class="xs muted">Z tvých nejlepších nocí za 60 dní (${r.n} nocí s časem usnutí). Princip Oura Bedtime Guidance, orientační.</div></div>`;
}

// ── Nahromaděný stres za týdny (I-014, princip Oura Cumulative Stress): Ø denního stresu 14 dní proti tvému Ø 90 dní před tím (≥ 30 dní)
// a kolik ze 14 dní bylo nad tvým obvyklým (medián 90 dní); Body Battery ráno 14 dní proti Ø 90 dní jako druhý pohled.
// Stres ve spánku a minuty klidu / stresu přes API zatím nemáme. Bez vyplňování, orientační. ──
function stressCumOf() {
  const ref = (DATA && DATA.date) || TODAY(), vals = (k, from, n) => { const v = []; for (let i = from; i < from + n; i++) { const x = BYD[addD(ref, -i)]; if (x && num(x[k]) != null) v.push(num(x[k])); } return v; };
  const s14 = vals('st', 0, 14), sb = vals('st', 14, 90);
  if (s14.length < 10 || sb.length < 30) return null;
  const m = avg(sb), sd = Math.sqrt(vr(sb)) || 1, a14 = avg(s14), dd = a14 - m, sbS = sb.slice().sort((p, q) => p - q), med = sbS[Math.floor(sbS.length / 2)];
  const hi = s14.filter(v => v > med).length, b14 = vals('bb', 0, 14), bb = vals('bb', 14, 90), dB = b14.length >= 7 && bb.length >= 20 ? avg(b14) - avg(bb) : null;
  let k, l, t;
  if ((dd >= 0.4 * sd && dd >= 3) || hi >= 11) { k = 'amber'; l = 'Sčítá se'; t = 'Posledních 14 dní máš víc stresu než obvykle (' + hi + ' ze ' + s14.length + ' dní nad tvým běžným). Zařaď klidnější večery a odpočinek.'; }
  else if (dd <= -0.4 * sd && dd <= -3) { k = 'good'; l = 'Odpočatý'; t = 'Stres je za dva týdny pod tvým obvyklým — tělo stíhá vybíjet.'; }
  else { k = 'ok'; l = 'V rovnováze'; t = 'Stres za 14 dní odpovídá tvému obvyklému.'; }
  if (dB != null && dB <= -8 && k !== 'good') t += ' Body Battery ráno je níž než obvykle (' + sgn(dB, 0) + ').';
  return { k, l, t, a14, m, dd, hi, n14: s14.length, dB, n: sb.length };
}
function stressCumHtml() {
  const r = stressCumOf(); if (!r) return '';
  return `<div class="card scum"><div class="card-h"><div class="card-t">Stres za 2 týdny</div>${pill(r.l, r.k)}</div>
    <div class="sm" style="margin-bottom:var(--sp-3)">${esc(r.t)}</div>
    <div class="stats">${stat('Stres Ø 14 dní', fmt(r.a14))}${stat('Tvůj obvyklý', fmt(r.m) + ' (' + sgn(r.dd, 0) + ')')}${stat('Dny nad obvyklým', r.hi + ' / ' + r.n14)}${r.dB != null ? stat('BB ráno vs obvykle', sgn(r.dB, 0)) : ''}</div>
    <div class="xs muted" style="margin-top:var(--sp-2)">Obvyklý = Ø denního stresu ${r.n} dní před těmito dvěma týdny. Princip Oura Cumulative Stress, orientační.</div></div>`;
}

// ── Pravidelnost spánku (I-016, princip WHOOP Sleep Consistency): 14 nocí s časem usnutí i probuzení (≥ 7);
// skóre = 100 − Ø (SD usnutí, SD probuzení) v minutách × 100 / 90 (SD 0 = 100 %, 45 min = 50 %, 90 min = 0 %);
// všední dny vs víkend = rozdíl středu spánku (noc na So a Ne = víkend). ──
const sdM = a => a.length > 1 ? Math.sqrt(vr(a)) : null;
function regAt(ref) {
  const b = [], w = [], mWd = [], mWe = [];
  for (let i = 0; i < 14; i++) { const d = addD(ref, -i), x = BYD[d]; if (!x || num(x.bt) == null || num(x.wt) == null) continue;
    const bn = btNorm(num(x.bt)), wn = num(x.wt) + 1440, mid = (bn + (wn < bn ? wn + 1440 : wn)) / 2, wd = new Date(d + 'T12:00:00').getDay();
    b.push(bn); w.push(wn); ((wd === 0 || wd === 6) ? mWe : mWd).push(mid); }
  if (b.length < 7) return { n: b.length };
  const sdB = sdM(b), sdW = sdM(w), sc = Math.max(0, Math.min(100, Math.round(100 - (sdB + sdW) / 2 * 100 / 90)));
  return { n: b.length, sc, sdB, sdW, jet: mWd.length >= 3 && mWe.length >= 1 ? avg(mWe) - avg(mWd) : null };
}
function regOf() {
  const ref = (DATA && DATA.date) || TODAY(), r = regAt(ref); if (r.sc == null) return r;
  const hist = []; for (let i = 20; i >= 0; i--) { const y = regAt(addD(ref, -i)); hist.push(y.sc ?? null); }
  r.k = r.sc >= 80 ? 'good' : r.sc >= 60 ? 'ok' : 'amber'; r.l = r.sc >= 80 ? 'pravidelný' : r.sc >= 60 ? 'kolísá' : 'nepravidelný'; r.hist = hist;
  return r;
}
function regHtml() {
  const r = regOf(); if (!r.n) return '';
  if (r.sc == null) return `<div class="card sreg"><div class="card-h"><div class="card-t">Pravidelnost spánku</div>${pill('sbírám data', 'ok')}</div><div class="sm t2">Ukáže se po 7 nocích s časem usnutí a probuzení (zatím ${r.n}).</div></div>`;
  const jt = r.jet == null ? '' : Math.abs(r.jet) < 30 ? ' Víkend se od všedních dnů skoro neliší.' : ' O víkendu máš střed spánku ' + (r.jet > 0 ? 'později' : 'dřív') + ' o ' + hm(Math.abs(r.jet) / 60) + '.';
  return `<div class="card sreg"><div class="card-h"><div class="card-t">Pravidelnost spánku</div>${pill(r.l, r.k)}</div>
    <div class="kpi-v">${r.sc}<small>%</small></div><div class="sm t2" style="margin:var(--sp-2) 0">Usínáš ± ${fmt(r.sdB)} min, vstáváš ± ${fmt(r.sdW)} min.${esc(jt)}</div>
    ${spark(r.hist, tok('--blue'))}
    <div class="xs muted">Za ${r.n} nocí ze 14; křivka = posledních 21 dní. Princip WHOOP Sleep Consistency, orientační.</div></div>`;
}

// ── Křivka energie na dnešek (I-015, princip RISE Energy Schedule): z dnešního času probuzení (wt) — rozjezd ~90 min (RISE),
// další fáze jsou náš orientační odhad podle cirkadiánního rytmu: dopolední vrchol +2,5–5 h, odpolední útlum +7–9 h, večerní vrchol +10–12 h,
// zklidnění 1 h před oknem usínání (I-003, jinak probuzení + 15,5 h). Spánkový dluh ≥ 5 h = útlum hlubší a vrcholy nižší. ──
function energyOf() {
  const ref = (DATA && DATA.date) || TODAY(), x = BYD[ref], w = x ? num(x.wt) : null; if (w == null) return null;
  const bd = bedOf(), db = debtOf(), deep = db ? db.d >= 5 : false;
  const sl = bd && bd.lo != null ? bd.lo : w + 15.5 * 60, sh = bd && bd.hi != null ? bd.hi : sl + 30;
  const ph = [
    { k: 'roz', l: 'Rozjezd', a: w, b: w + 90, t: 'světlo a pohyb pomůžou' },
    { k: 'top', l: 'Dopolední vrchol', a: w + 150, b: w + 300, t: 'náročná práce, kvalitní běh' },
    { k: 'dip', l: 'Odpolední útlum', a: w + 420, b: w + 540, t: deep ? 'po krátkém spánku výraznější — lehké věci, krátká procházka' : 'lehčí úkoly; kávu nejpozději na jeho začátku' },
    { k: 'top', l: 'Večerní vrchol', a: w + 600, b: w + 720, t: 'vhodné i pro trénink' },
    { k: 'calm', l: 'Zklidnění', a: sl - 60, b: sl, t: 'tlumené světlo, bez obrazovky' },
    { k: 'mel', l: 'Okno usínání', a: sl, b: sh, t: 'nejsnáz usneš' } ];
  return { w, ph, deep, debt: db ? db.d : null, bedOk: !!(bd && bd.lo != null) };
}
function energySvg(e) {
  const W = 600, H = 90, t0 = e.w, t1 = e.ph[5].b + 30, X = t => ((t - t0) / (t1 - t0) * W).toFixed(1);
  const lvl = t => { const r = t - e.w, g = h => Math.exp(-((r - h * 60) ** 2) / (2 * 70 * 70));
    return 0.25 + 0.55 * Math.min(1, r / 120) + 0.25 * g(3.75) - (e.deep ? 0.42 : 0.3) * g(8) + 0.2 * g(11) - 0.55 * Math.max(0, (t - (e.ph[4].a)) / (t1 - e.ph[4].a)); };
  const pts = []; for (let t = t0; t <= t1; t += 10) pts.push(X(t) + ',' + (H - 8 - Math.max(0.05, Math.min(1.1, lvl(t) * (e.deep ? 0.9 : 1))) * (H - 16)).toFixed(1));
  const now = new Date(), nm = now.getHours() * 60 + now.getMinutes(), nowN = nm < t0 - 120 ? nm + 1440 : nm;
  const band = p => `<rect x="${X(p.a)}" y="0" width="${(X(p.b) - X(p.a)).toFixed(1)}" height="${H}" fill="${tok(p.k === 'dip' ? '--amber' : p.k === 'mel' ? '--blue' : p.k === 'top' ? '--green' : '--bg4')}" opacity="0.13"/>`;
  return `<svg class="ecurve" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${e.ph.map(band).join('')}<polyline fill="none" stroke="${tok('--blue')}" stroke-width="2" vector-effect="non-scaling-stroke" points="${pts.join(' ')}"/>${nowN >= t0 && nowN <= t1 ? `<line x1="${X(nowN)}" x2="${X(nowN)}" y1="0" y2="${H}" stroke="${tok('--text3')}" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>` : ''}</svg>`;
}
function energyHtml() {
  const e = energyOf(); if (!e) return '';
  return `<div class="card energy"><div class="card-h"><div class="card-t">Energie dnes</div>${pill('vstal(a) ' + clk(e.w), e.deep ? 'amber' : 'ok')}</div>
    ${energySvg(e)}
    <div class="eph">${e.ph.map(p => `<div><b>${clk(p.a)}–${clk(p.b)}</b><span>${esc(p.l)}</span><span class="muted xs">${esc(p.t)}</span></div>`).join('')}</div>
    <div class="xs muted" style="margin-top:var(--sp-2)">Z dnešního probuzení${e.debt != null ? ', spánkového dluhu ' + hm(e.debt) : ''}${e.bedOk ? ' a tvého okna usínání' : ''}. Rozjezd ~90 min podle RISE, ostatní časy jsou orientační odhad podle cirkadiánního rytmu.</div></div>`;
}

// ── Dnes ──
// ── Dechová chvilka 6 dechů za minutu (I-021, Steffen 2017: ~6/min, 15 min) — vodič nádech 5 s / výdech 5 s, po skončení zápis štítku Dechová cvičení ──
function breathHtml() {
  const R = stressCumOf(), why = R && R.hi >= 8 ? 'Stres posledních dní je nad tvým obvyklým — ' : '';
  return `<div class="card" id="dbreath"><div class="card-h"><div class="card-t">Dechová chvilka</div><span class="card-s">6 dechů za minutu</span></div>
    <div class="sm t2">${why}Pomalé dýchání (nádech 5 s, výdech 5 s) zklidní nervový systém. Vyber délku:</div>
    <div class="chips" style="margin-top:var(--sp-2)">${[5, 10, 15].map(m => `<button type="button" class="chip" data-breath="${m}">${m} min</button>`).join('')}</div></div>`;
}
let BR_T = null;
function breathStart(min) {
  const ov = document.createElement('div'); ov.id = 'brov'; ov.className = 'brov';
  ov.innerHTML = `<div class="brc" id="brc"></div><div class="brl" id="brl">Nádech</div><div class="brt" id="brt"></div><button class="btn" id="brx">Ukončit</button>`;
  document.body.appendChild(ov); const t0 = Date.now(), dur = min * 60000;
  const end = done => { clearInterval(BR_T); BR_T = null; ov.remove(); if (done) { const d = TODAY(), j = jEdit(d); j.t = j.t || {}; j.t.dech = 1; jPut(d, j); toast('Hotovo — zapsáno do Deníku: Dechová cvičení'); } };
  $('brx').onclick = () => end(Date.now() - t0 >= 60000);
  const tick = () => { const e = Date.now() - t0; if (e >= dur) { end(true); return; } const ph = Math.floor(e / 5000) % 2, f = (e % 5000) / 5000;
    $('brc').style.transform = 'scale(' + (ph ? 1 - 0.5 * f : 0.5 + 0.5 * f).toFixed(3) + ')'; $('brl').textContent = ph ? 'Výdech' : 'Nádech';
    const r = Math.ceil((dur - e) / 1000); $('brt').textContent = Math.floor(r / 60) + ':' + String(r % 60).padStart(2, '0'); };
  tick(); BR_T = setInterval(tick, 50);
}
function renderDnes() {
  const h = DATA.hrv || {}, d = DATA.daily || {}, sl = DATA.sleep_latest || {}, f = DATA.fitness || {}, a = DATA.last_activity || {};
  const R = readinessOf(), sc = R.score;
  const rk = sc == null ? 'ok' : sc >= T.ready_ok.val ? 'good' : sc >= T.ready_warn.val ? 'warn' : 'crit';
  const rcol = tok(rk === 'good' ? '--green' : rk === 'warn' ? '--amber' : rk === 'crit' ? '--crit' : '--text3');
  const rl = sc == null ? 'MÁLO DAT' : rk === 'good' ? 'TRÉNINK OK' : rk === 'warn' ? 'POSLECHNI TĚLO' : 'ODPOČÍVAT';
  const rd = sc == null ? 'Chybí HRV i spánek za poslední noc.' : rk === 'good' ? 'Metriky v normálu — náročnější trénink je v pořádku.' : rk === 'warn' ? 'Lehčí pohyb, žádný náročný trénink.' : 'Tělo potřebuje regeneraci.';
  const comp = R.parts.map(p => { const c = tok(p[2] >= 70 ? '--green' : p[2] >= 45 ? '--amber' : '--crit');
    return `<span class="t2">${esc(p[0])}</span><div class="bar"><i style="width:${p[2]}%;background:${c}"></i></div><span>${Math.round(p[2])}</span>`; }).join('');
  const al = alertsOf();
  const hrv = h.last_night_avg, hr = d.resting_heart_rate ?? sl.resting_heart_rate, bb = d.body_battery_at_wake ?? d.body_battery_most_recent, ss = sl.sleep_score_overall;
  const st = d.average_stress_level, fa = f.fitness_age != null ? Math.round(f.fitness_age * 10) / 10 : null;
  const tile = (l, v, u, p, sub, sp) => `<div class="card kpi"><div class="kpi-top"><span class="lbl">${l}</span>${p || ''}</div><div class="kpi-v">${v}<small>${u}</small></div><div class="kpi-s">${sub}</div>${sp || ''}</div>`;
  const hrvP = hrv == null ? '' : hrv >= T.hrv_ok.val ? pill('normál', 'ok') : hrv >= T.hrv_warn.val ? pill('nízká', 'amber') : pill('kritická', 'crit');
  const hrP = hr == null ? '' : hr > T.hr_danger.val ? pill('vysoká', 'crit') : hr > T.hr_warn.val ? pill('zvýšená', 'amber') : pill('normál', 'ok');
  const bbP = bb == null ? '' : bb >= T.bb_ok.val ? pill('dobrá', 'ok') : bb >= T.bb_warn.val ? pill('nízká', 'amber') : pill('kritická', 'crit');
  const ssP = ss == null ? '' : ss >= 70 ? pill('dobrý', 'ok') : ss >= T.sleep_warn.val ? pill('uspokojivý', 'amber') : pill('špatný', 'crit');
  const stP = st == null ? '' : st <= 25 ? pill('klid', 'ok') : st <= 50 ? pill('nízký', 'ok') : st <= 75 ? pill('střední', 'amber') : pill('vysoký', 'crit');
  const faP = fa == null ? '' : fa <= (f.chronological_age || 99) ? pill('mladší', 'ok') : pill('starší', 'amber');
  const hrv7 = avgK('hrv', 7), r7 = d.avg_resting_heart_rate_7day ?? avgK('rhr', 7);
  // Dnes jen výrazné vlivy (|t| ≥ 1,5, aspoň 5 dní s faktorem), bez odvozené varianty, když je vidět základní (Alkohol 2+ vs Alkohol)
  const infAll = DAYS.length > 20 ? influence('hrv').ok : [], ids = new Set(infAll.map(r => r.f.id));
  const inf = { ok: infAll.filter(r => Math.abs(r.t) >= 1.5 && r.n1 >= 5 && !(r.f.id === 't:alk2' && ids.has('t:alk'))) };
  const jt = TODAY(), jd = jEdit(jt);
  const jy = addD(jt, -1), jdy = jEdit(jy);
  const quickY = QUICK_Y.map(id => chipHtml(tagById(id), jdy, jy)).join('');
  const quick = QUICK.map(id => chipHtml(tagById(id), jd, jt)).join('');
  const lastAct = a.activity_name ? `<div class="sm t2" style="margin-top:var(--sp-3)">Poslední aktivita: <b>${esc(a.activity_name)}</b> · ${esc(dShort(String(a.start_time_local || '').slice(0, 10)))}${a.duration_min ? ' · ' + fmt(a.duration_min) + ' min' : ''}${a.avg_hr ? ' · Ø TF ' + fmt(a.avg_hr) : ''}</div>` : '';
  $('p-dnes').innerHTML = `
  <div class="page-head"><div><div class="page-t">${esc(cap(dLong(TODAY())))}</div><div class="page-s">Data za ${esc(dShort(DATA.date))} · ${esc(ageText())}</div></div></div>
  ${briefHtml()}
  ${recovHtml()}
  ${debtHtml() || bedHtml() ? `<div class="grid g-2">${debtHtml()}${bedHtml()}</div>` : ''}
  ${energyHtml()}
  ${regHtml() || stressCumHtml() ? `<div class="grid g-2">${regHtml()}${stressCumHtml()}</div>` : ''}
  ${breathHtml()}
  <div class="grid g-hero">
    <div class="card"><div class="hero">${ring(sc, rcol)}<div style="min-width:0;flex:1">
      <div class="lbl">${R.est ? 'Připravenost (odhad)' : 'Training Readiness'}</div>
      <div class="hero-l" style="color:${rcol}">${rl}</div><div class="hero-d">${rd}</div>
      ${R.parts.length ? `<div class="comp">${comp}</div>` : ''}
      ${R.est ? '<div class="xs muted" style="margin-top:var(--sp-2)">Odhad z HRV, spánku, Body Battery a klidové TF — Garmin readiness přes API nedává.</div>' : ''}
    </div></div>${lastAct}</div>
    <div class="card"><div class="card-h"><div class="card-t">Dnes hlídat</div></div>
      <div class="alerts">${al.length ? al.map(x => `<div class="alert a-${x.t}"><div><b>${esc(x.h)}</b><span class="t2">${esc(x.b)}</span></div></div>`).join('') : '<div class="muted sm">Žádná upozornění.</div>'}</div></div>
  </div>
  <div class="grid g-kpi">
    ${tile('HRV', fmt(hrv), 'ms', hrvP, `baseline ${fmt(h.baseline_low)}–${fmt(h.baseline_upper)} · 7d Ø ${fmt(hrv7)}`, spark(last14('hrv'), tok('--blue')))}
    ${tile('Klidová TF', fmt(hr), 'bpm', hrP, `7d Ø ${fmt(r7)}`, spark(last14('rhr'), tok('--blue')))}
    ${tile('Body Battery ráno', fmt(bb), '', bbP, `max ${fmt(d.body_battery_highest)} · teď ${fmt(d.body_battery_most_recent)}`, spark(last14('bb'), tok('--blue')))}
    ${tile('Spánek', fmt(ss), 'b.', ssP, `${hm(sl.sleep_hours)} · hluboký ${fmt(sl.deep_min)} min · REM ${fmt(sl.rem_min)} min`, spark(last14('sc'), tok('--blue')))}
    ${tile('Stres dne', fmt(st), '', stP, `max ${fmt(d.max_stress_level)} · dýchání ${fmt(d.avg_waking_respiration)}`, spark(last14('st'), tok('--blue')))}
    ${tile('Fitness věk', fa == null ? '—' : fmt(fa, 1), 'let', faP, `chronologický ${fmt(f.chronological_age)}`, '')}
  </div>
  <div class="grid g-2">
    <div class="card"><div class="card-h"><div class="card-t">Rychlý deník</div><span class="save-st" id="jst"></span></div>
      <div class="qday"><b>Včera</b><span class="muted xs">${esc(dShort(jy))} · večer a noc před dnešním ránem</span></div>
      <div class="chips" id="quick-y">${quickY}</div>
      <div class="qday"><b>Dnes</b><span class="muted xs">${esc(dShort(jt))} · během dne</span></div>
      ${pcHtml(jt, R)}
      <div class="chips" id="quick">${quick}</div>
      ${nutLine(jt) ? `<div class="sm" style="margin-top:var(--sp-3)">Jídlo: ${nutLine(jt)}</div>` : ''}
      <div style="margin-top:var(--sp-3);display:flex;gap:var(--sp-4);flex-wrap:wrap"><button class="lnk" data-go="jidlo">Jídlo a váha →</button><button class="lnk" data-go="denik">Celý deník →</button></div></div>
    <div class="card"><div class="card-h"><div class="card-t">Co nejvíc ovlivňuje tvé HRV</div><button class="lnk" data-go="vlivy">Vlivy →</button></div>
      ${inf.ok.length ? infRows(inf.ok, OUT.hrv, 3) : '<div class="muted sm">Zatím žádný výrazný vliv. Vlivy z Garminu (trénink, otužování, kroky, stres) se počítají z historie hned, vlivy z deníku se ukážou po ~2 týdnech zápisů.</div>'}</div>
  </div>
  <div class="card"><div class="card-h"><div class="card-t">Budíky</div><span class="card-s"><span class="g7">▍Ø 7 dní</span> <span class="g14">▍Ø 14 dní</span></span></div>
    <div class="gauges">${gaugesHtml({ hrv: num(hrv), hr: num(hr), bb: num(bb), sc: sc, ss: num(ss), fa: fa, ca: f.chronological_age })}</div></div>`;
  bindChips($('quick-y'), jy);
  bindChips($('quick'), jt);
  bindPc($('p-dnes'), jt, renderDnes);
  $('p-dnes').querySelectorAll('[data-breath]').forEach(b => b.onclick = () => breathStart(+b.dataset.breath));
  document.querySelectorAll('#p-dnes [data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
}

// ── čipy deníku ──
function chipHtml(t, j, d) {
  if (!t) return '';
  const v = tagVal(d, t.id, j), rg = tagReg(t.id) ? ' <span class="reg" title="Pravidelný štítek — zapnutý sám' + (tagReg(t.id).q ? ' (' + esc(tagReg(t.id).q) + ')' : '') + (t.c ? '' : ', klepnutím označíš vynechání') + '">⟳</span>' : '';
  if (t.c) return `<span class="chip${v ? ' on' : ''}" data-t="${t.id}" data-c="${t.c}">${esc(t.l)}<span class="cnt"><button type="button" data-a="-" aria-label="méně">−</button><b>${v ? v : 0}</b><button type="button" data-a="+" aria-label="více">+</button></span>${t.u ? '<span class="xs muted">' + esc(t.u) + '</span>' : ''}${rg}</span>`;
  return `<button type="button" class="chip${v ? ' on' : ''}" data-t="${t.id}" aria-pressed="${v ? 'true' : 'false'}">${esc(t.l)}${rg}</button>`;
}
function bindChips(root, d) {
  root.querySelectorAll('[data-t]').forEach(el => {
    const id = el.dataset.t, step = +el.dataset.c || 0;
    const upd = delta => { const j = jEdit(d), v = Math.max(0, tagVal(d, id, j) + delta); j.t[id] = v; if (tagRegDay(id, d)) { j.tx = (j.tx || []).filter(x => x !== id); if (!v) j.tx.push(id); } jPut(d, j); const nj = jEdit(d), nv = tagVal(d, id, nj);
      el.classList.toggle('on', nv > 0); if (step) el.querySelector('b').textContent = nv; else el.setAttribute('aria-pressed', nv ? 'true' : 'false'); };
    if (step) el.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', ev => { ev.stopPropagation(); upd(b.dataset.a === '+' ? step : -step); }));
    else el.addEventListener('click', () => { const j = jEdit(d);
      if (tagRegDay(id, d)) { const on = tagVal(d, id, j) > 0; j.tx = (j.tx || []).filter(x => x !== id); if (on) { delete j.t[id]; j.tx.push(id); } else j.t[id] = 1; jPut(d, j); el.classList.toggle('on', !on); el.setAttribute('aria-pressed', on ? 'false' : 'true'); return; }
      upd(j.t[id] ? -1 : 1); });
  });
}

// ── Deník ──
// I-004: štítky, které za posledních 60 dní nepoužíváš, jsou schované pod „Další štítky“ (WHOOP: sleduj jen to, co reálně zapisuješ);
// zobrazí se všechny, dokud nejsou aspoň 3 používané. Vlastní štítky jsou vidět vždy. „Jako včera“ zkopíruje štítky a doplňky z předchozího dne.
const TAG_USED_D = 60;
function tagsUsed(d) {
  const u = new Set(), from = addD(TODAY(), -TAG_USED_D);
  Object.keys(JR.days).forEach(k => { if (k < from) return; const t = (JR.days[k] || {}).t || {}; Object.keys(t).forEach(id => { if (t[id] > 0) u.add(id); }); });
  Object.keys(JR.cfg.treg || {}).forEach(id => { if (tagReg(id)) u.add(id); });
  return u.size >= 3 ? u : null;
}
function likeYesterday(d) {
  const y = jDay(addD(d, -1)); if (!y) return false;
  const j = jEdit(d); j.t = JSON.parse(JSON.stringify(y.t || {})); j.sup = (y.sup || []).slice(); if ((y.sx || []).length) j.sx = y.sx.slice(); else delete j.sx; if ((y.tx || []).length) j.tx = y.tx.slice(); else delete j.tx;
  if (y.sq && Object.keys(y.sq).length) j.sq = JSON.parse(JSON.stringify(y.sq)); else delete j.sq;
  jPut(d, j); return true;
}
function renderDenik() {
  const d = UI.jday || TODAY(), j = jEdit(d), x = BYD[d] || {}, sup = JR.cfg.sup || [], ctags = JR.cfg.tags || [];
  const used = tagsUsed(d), vis = t => !used || used.has(t.id) || tagVal(d, t.id, j) > 0;
  const hid = TAGS.map(g => ({ g: g.g, items: g.items.filter(t => !vis(t)) })).filter(g => g.items.length), nHid = hid.reduce((a, g) => a + g.items.length, 0);
  const yd = jDay(addD(d, -1)), yHas = !!(yd && (Object.keys(yd.t || {}).some(k => yd.t[k] > 0) || (yd.sup || []).length));
  const actsH = (x.a || []).map(a => `<span class="chip auto">${esc(a.n || a.k)}${a.h != null ? ' · ' + a.h + ' h' : ''}${a.m ? ' · ' + a.m + ' min' : ''}${a.l ? ' · zátěž ' + a.l : ''}</span>`).join('');
  $('p-denik').innerHTML = `
  <div class="page-head"><div><div class="page-t">Deník</div><div class="page-s">Co jíš, piješ a děláš — Vlivy z toho počítají, co tvé HRV a spánek ovlivňuje.</div></div>
    <div class="daynav"><button class="btn" id="jprev" aria-label="Předchozí den">‹</button><div class="daynav-t">${esc(cap(dLong(d)))}</div>
    <button class="btn" id="jnext" aria-label="Další den" ${d >= TODAY() ? 'disabled' : ''}>›</button>${d !== TODAY() ? '<button class="btn btn-ghost" id="jtoday">Dnes</button>' : ''}</div></div>
  <div class="card"><div class="card-h"><div class="card-t">Štítky dne</div><span class="save-st" id="jst"></span><button class="btn" id="jlike" ${yHas ? '' : 'disabled title="Předchozí den nemá štítky ani doplňky"'}>Jako včera</button></div>
    ${TAGS.map(g => { const it = g.items.filter(vis); return it.length ? `<div class="grp"><div class="lbl">${esc(g.g)}</div><div class="chips">${it.map(t => chipHtml(t, j, d)).join('')}</div></div>` : ''; }).join('')}
    ${nHid ? `<details class="more" id="jmore"${UI.moreOpen ? ' open' : ''}><summary>Další štítky (${nHid}) — tyhle za posledních ${TAG_USED_D} dní nepoužíváš</summary>${hid.map(g => `<div class="grp"><div class="lbl">${esc(g.g)}</div><div class="chips">${g.items.map(t => chipHtml(t, j, d)).join('')}</div></div>`).join('')}</details>` : ''}
    ${ctags.length ? `<div class="grp"><div class="lbl">Vlastní</div><div class="chips">${ctags.map(t => chipHtml({ id: t.id, l: t.l }, j, d)).join('')}</div></div>` : ''}
    <div class="grp"><div class="lbl">Doplňky a léky</div><div class="chips" id="jsup">${sup.length ? sup.map(s => `<button type="button" class="chip${supOn(d, s.id) ? ' on' : ''}" data-s="${esc(s.id)}"${supReg(s) ? ` title="Pravidelný doplněk${s.reg.h ? ' — ' + esc(s.reg.h) : ''}: zaškrtnutý sám, klepnutím označíš vynechání"` : ''}>${esc(s.l)}${supOn(d, s.id) && supQ(d, s.id) ? ` <span class="reg">${esc(supQ(d, s.id))}${esc(supSplitTxt(s, supQ(d, s.id)))}</span>` : ''}${supReg(s) ? ' <span class="reg">⟳</span>' : ''}</button>`).join('') : '<span class="muted sm">Seznam doplňků si nastav v <button class="lnk" data-go="nast">Nastavení</button>.</span>'}</div>
      ${sup.some(s => supOn(d, s.id)) ? `<details class="sq" id="jsq"${UI.sqOpen ? ' open' : ''}><summary class="sm t2">Množství ${d === TODAY() ? 'dnes' : 'ten den'}</summary><div class="sq-rows">${sup.filter(s => supOn(d, s.id)).map(s => `<label class="sq-row"><span class="sup-n">${esc(s.l)}</span><input class="sup-q" data-sq="${esc(s.id)}" value="${esc(qParse(supQ(d, s.id)).n)}" placeholder="kolik" inputmode="decimal" maxlength="8" aria-label="Kolik — ${esc(s.l)}"><span class="sm t2 sup-unit">${esc(qParse(s.q).u)}</span></label>`).join('')}</div></details>` : ''}</div>
    ${actsH ? `<div class="grp"><div class="lbl">Z Garminu (automaticky)</div><div class="chips">${actsH}</div></div>` : ''}
  </div>
  <div class="card"><div class="card-h"><div class="card-t">Jídlo a váha</div><button class="lnk" data-go="jidlo">Upravit v Jídle →</button></div>
    ${j.m.length ? `<div class="jsum">${j.m.map(m => `<div><span class="lbl">${esc((MEAL_S.find(x => x[0] === m.s) || ['', m.s])[1])}${m.h ? ' · ' + esc(m.h) : ''}</span> ${esc([...(m.it || []).map(it => (foodOf(it.f) || { l: '?' }).l + ' ' + it.g + ' g'), m.w].filter(Boolean).join(', '))}</div>`).join('')}</div>` : '<div class="muted sm">Zatím nic — zapiš v záložce Jídlo nebo nadiktuj Claudovi v chatu.</div>'}
    ${nutLine(d) ? `<div class="sm" style="margin-top:var(--sp-2)">${nutLine(d)}</div>` : ''}${j.kg != null ? `<div class="sm t2">Váha ${fmt(j.kg, 1)} kg</div>` : ''}</div>
  <div class="card"><div class="card-h"><div class="card-t">Poznámka</div></div>
    <textarea id="jnote" placeholder="Jak se cítíš, co bylo jinak…">${esc(j.n || '')}</textarea></div>`;
  const P = $('p-denik');
  bindChips(P, d);
  P.querySelectorAll('[data-s]').forEach(b => b.addEventListener('click', () => { const jj = jEdit(d), id = b.dataset.s, on = supOn(d, id), reg = supRegDay(supCfg(id), d); jj.sx = jj.sx || [];
    if (on) { jj.sup = jj.sup.filter(x => x !== id); if (reg && !jj.sx.includes(id)) jj.sx.push(id); if (jj.sq) { delete jj.sq[id]; if (!Object.keys(jj.sq).length) delete jj.sq; } } else { jj.sx = jj.sx.filter(x => x !== id); if (!reg && !jj.sup.includes(id)) jj.sup.push(id); }
    if (!jj.sx.length) delete jj.sx; jPut(d, jj); renderDenik(); }));
  $('jlike').onclick = () => { if (likeYesterday(d)) { toast('Zkopírováno z ' + dShort(addD(d, -1))); renderDenik(); } };
  if ($('jmore')) $('jmore').addEventListener('toggle', () => { UI.moreOpen = $('jmore').open; });
  const sqd = $('jsq');
  if (sqd) { sqd.addEventListener('toggle', () => { UI.sqOpen = sqd.open; });
    sqd.querySelectorAll('[data-sq]').forEach(i => i.addEventListener('change', () => { const id = i.dataset.sq, s = supCfg(id), n = i.value.trim().replace('.', ','); if (n && !/^\d+(,\d+)?$/.test(n)) { i.value = qParse(supQ(d, id)).n; return; }
      const jj = jEdit(d), def = s ? qParse(s.q) : { n: '', u: '' }, v = qJoin(n, def.u); jj.sq = jj.sq || {};
      if (!n || v === qJoin(def.n, def.u)) delete jj.sq[id]; else jj.sq[id] = v; if (!Object.keys(jj.sq).length) delete jj.sq; jPut(d, jj); renderDenik(); })); }
  P.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
  $('jprev').onclick = () => { UI.jday = addD(d, -1); renderDenik(); };
  $('jnext').onclick = () => { if (d < TODAY()) { UI.jday = addD(d, 1); renderDenik(); } };
  if ($('jtoday')) $('jtoday').onclick = () => { UI.jday = null; renderDenik(); };
  $('jnote').addEventListener('input', e => { const jj = jEdit(d); jj.n = e.target.value.slice(0, 2000); jPut(d, jj); });
}

// ── Vlivy ──
function renderVlivy() {
  const o = OUT[UI.out], R = influence(UI.out), nJ = Object.keys(JR.days).length;
  $('p-vlivy').innerHTML = `
  <div class="page-head"><div><div class="page-t">Vlivy</div><div class="page-s">Co je spojené s lepší nebo horší noční regenerací — z tvých dat.</div></div>
    <div class="seg" id="vout">${Object.keys(OUT).map(k => `<button data-k="${k}" class="${k === UI.out ? 'on' : ''}">${OUT[k].l}</button>`).join('')}</div></div>
  <div class="card"><div class="card-h"><div class="card-t">${esc(o.l)} ráno po dni s faktorem</div><span class="card-s">${R.rows} nocí · deník ${nJ} dní</span></div>
    <div class="legend" style="margin-bottom:var(--sp-3)"><span><i style="background:${tok('--green')}"></i>lepší než bez faktoru</span><span><i style="background:${tok('--red')}"></i>horší</span></div>
    ${R.ok.length ? infRows(R.ok, o) : '<div class="empty">Zatím málo dat pro porovnání. Každý faktor potřebuje aspoň 3 dny s ním a 3 bez něj.</div>'}
  </div>
  ${R.few.length ? `<div class="card"><div class="card-t" style="margin-bottom:var(--sp-2)">Zatím málo dat</div><div class="chips">${R.few.map(r => `<span class="chip auto">${esc(r.f.l)} · ${r.n1}×</span>`).join('')}</div></div>` : ''}
  <div class="card sm t2"><b class="t2">Jak to počítám.</b> Pro každý den porovnám ${esc(o.l)} následujícího rána s tvým průměrem předchozích 14 rán (tím odpadne dlouhodobý trend).
    Pak srovnám dny <i>s</i> faktorem a <i>bez</i> něj. Štítky z deníku počítám jen ve dnech, kdy je deník vyplněný. „Průkazné“ = rozdíl je aspoň 2× větší než jeho nejistota a vzorek ≥ 8 dní.
    Je to souvislost, ne důkaz příčiny — faktory se často vyskytují spolu (např. alkohol a pozdní večeře).</div>`;
  $('vout').querySelectorAll('button').forEach(b => b.onclick = () => { UI.out = b.dataset.k; renderVlivy(); });
}

// ── Trendy ──
const TR = [['hrv', 'HRV'], ['rhr', 'Klidová TF'], ['bb', 'Body Battery'], ['resp', 'Dýchání'], ['sleep', 'Spánek'], ['st', 'Stres'], ['pc', 'Pocit'], ['kcal', 'Kalorie'], ['makra', 'Makra'], ['kg', 'Váha']];
const RANGES = [[14, '14 d'], [30, '30 d'], [90, '90 d'], [180, '180 d'], [0, 'Vše']];
let CH = null;
function renderTrendy() {
  const m = UI.trend, z = zones(m);
  const zEd = z ? `<div class="zones"><span class="lbl">Zóny</span><label>${z.up ? 'červená pod' : 'zelená do'} <input type="number" id="z1" value="${z.z1}"></label>
    <label>${z.up ? 'žlutá pod' : 'žlutá do'} <input type="number" id="z2" value="${z.z2}"></label><label>Klouzavý průměr <input type="number" id="za" value="${z.avgDays}" min="1" max="60"> dní</label></div>` : '';
  $('p-trendy').innerHTML = `
  <div class="page-head"><div><div class="page-t">Trendy</div><div class="page-s">Vývoj metrik s tvými zónami a klouzavým průměrem.</div></div>
    <div class="seg" id="trng">${RANGES.map(([v, l]) => `<button data-v="${v}" class="${v === UI.range ? 'on' : ''}">${l}</button>`).join('')}</div></div>
  <div class="seg seg-scroll" id="tmet" style="margin-bottom:var(--sp-4)">${TR.map(([k, l]) => `<button data-k="${k}" class="${k === m ? 'on' : ''}">${l}</button>`).join('')}</div>
  <div class="card"><div class="card-h"><div class="card-t" id="ttl"></div><div class="legend" id="tleg"></div></div>
    <div class="chart-box"><canvas id="tch"></canvas></div>${zEd}<div class="stats" id="tst"></div><div id="twk"></div></div>`;
  $('tmet').querySelectorAll('button').forEach(b => b.onclick = () => { UI.trend = b.dataset.k; renderTrendy(); });
  $('trng').querySelectorAll('button').forEach(b => b.onclick = () => { UI.range = +b.dataset.v; renderTrendy(); });
  if (z) ['z1', 'z2', 'za'].forEach(id => $(id).addEventListener('change', () => { const nz = { z1: +$('z1').value || z.z1, z2: +$('z2').value || z.z2, avgDays: Math.max(1, Math.min(60, +$('za').value || z.avgDays)) }; zoneSave(m, nz); drawTrend(); }));
  drawTrend();
}
function trendRows() { const from = UI.range ? addD(TODAY(), -UI.range + 1) : '0000'; return DAYS.filter(x => x.d >= from); }
function valOf(x, m) { return m === 'resp' ? num(x.rs ?? x.rsN) : m === 'sleep' ? num(x.sc) : num(x[m]); }
function drawTrend() {
  const m = UI.trend, rows = trendRows(), z = zones(m), labels = rows.map(x => dShort(x.d));
  if (CH) { CH.destroy(); CH = null; }
  const grid = tok('--grid'), t3 = tok('--text3'), font = { family: tok('--sans') || 'Inter', size: 11 };
  const base = { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
    plugins: { legend: { display: false }, tooltip: { backgroundColor: tok('--bg4'), borderColor: tok('--border2'), borderWidth: 1, titleColor: tok('--text'), bodyColor: tok('--text2'), padding: 10, titleFont: font, bodyFont: font } },
    scales: { x: { ticks: { color: t3, font, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 }, grid: { color: grid } }, y: { ticks: { color: t3, font }, grid: { color: grid } } } };
  let title = '', leg = '';
  $('twk').innerHTML = '';
  if (m === 'kcal' || m === 'makra' || m === 'kg') {
    // dny podle kalendáře (i bez dat z Garminu), aby se jídlo a váha nepropadly
    const n = UI.range || Math.max(30, Object.keys(JR.days).length ? Math.round((Date.parse(TODAY()) - Date.parse(Object.keys(JR.days).sort()[0])) / 864e5) + 1 : 30);
    const dd = []; for (let i = n - 1; i >= 0; i--) dd.push(addD(TODAY(), -i));
    const lb = dd.map(dShort), NU = dd.map(nutDay), G = goals(), pr = rows.length > 90 ? 0 : 2;
    let ds;
    if (m === 'kcal') {
      title = 'Kalorie — snědeno vs spáleno (Garmin)';
      ds = [{ type: 'bar', label: 'Snědeno', data: NU.map(x => x ? Math.round(x.k) : null), backgroundColor: tok('--blue'), borderRadius: 2 },
        { type: 'line', label: 'Spáleno', data: dd.map(d => BYD[d] ? num(BYD[d].kc) : null), borderColor: tok('--text2'), pointRadius: pr, borderWidth: 1.6, tension: .25, spanGaps: true }];
      if (G.k) ds.push({ type: 'line', label: 'Cíl', data: dd.map(() => G.k), borderColor: tok('--amber'), borderDash: [5, 4], pointRadius: 0, borderWidth: 1.2 });
      leg = `<span><i style="background:${tok('--blue')}"></i>Snědeno</span><span><i style="background:${tok('--text2')}"></i>Spáleno (Garmin)</span>` + (G.k ? `<span><i style="background:${tok('--amber')}"></i>Cíl</span>` : '');
    } else if (m === 'makra') {
      title = 'Makroživiny — gramy za den';
      ds = [['p', 'Bílkoviny', '--blue'], ['f', 'Tuky', '--purple'], ['c', 'Sacharidy', '--teal']].map(([k, l, c]) => ({ type: 'bar', label: l + ' (g)', data: NU.map(x => x ? Math.round(x[k]) : null), backgroundColor: tok(c), stack: 'm', borderRadius: 2 }));
      leg = [['Bílkoviny', '--blue'], ['Tuky', '--purple'], ['Sacharidy', '--teal']].map(([l, c]) => `<span><i style="background:${tok(c)}"></i>${l}</span>`).join('');
    } else {
      title = 'Váha';
      const kv = dd.map(kgOf), roll = kv.map((_, i) => { const a = kv.slice(Math.max(0, i - 6), i + 1).filter(v => v != null); return a.length ? Math.round(avg(a) * 10) / 10 : null; });
      const bfv = dd.map(bfOf), hasBf = bfv.some(v => v != null);
      ds = [{ type: 'line', label: 'Váha (kg)', data: kv, borderColor: tok('--blue'), backgroundColor: tok('--blue'), pointRadius: dd.length > 120 ? 1.5 : 3, borderWidth: 1.4, spanGaps: true, tension: .2, yAxisID: 'y' },
        { type: 'line', label: 'Ø 7 d', data: roll, borderColor: tok('--text2'), borderDash: [5, 4], pointRadius: 0, borderWidth: 1.6, spanGaps: true, tension: .3, yAxisID: 'y' }];
      if (hasBf) ds.push({ type: 'line', label: 'Tělesný tuk (%)', data: bfv, borderColor: tok('--purple'), backgroundColor: tok('--purple'), pointRadius: dd.length > 120 ? 1 : 2, borderWidth: 1.2, spanGaps: true, tension: .2, yAxisID: 'y2' });
      leg = `<span><i style="background:${tok('--blue')}"></i>Váha</span><span><i style="background:${tok('--text2')}"></i>Ø 7 dní</span>` + (hasBf ? `<span><i style="background:${tok('--purple')}"></i>Tělesný tuk % (pravá osa)</span>` : '');
    }
    const sc2 = m === 'kg' && ds.some(x => x.yAxisID === 'y2') ? { y2: { position: 'right', ticks: { color: tok('--text3'), font }, grid: { display: false } } } : {};
    CH = new Chart($('tch'), { data: { labels: lb, datasets: ds }, options: { ...base, scales: { x: { ...base.scales.x, stacked: m === 'makra' }, y: { ...base.scales.y, stacked: m === 'makra', beginAtZero: m !== 'kg' }, ...sc2 } } });
    const logged = NU.filter(Boolean), kvs = dd.map(kgOf).filter(v => v != null), burn = dd.map((d, i) => NU[i] && BYD[d] && num(BYD[d].kc) != null ? NU[i].k - num(BYD[d].kc) : null).filter(v => v != null);
    $('tst').innerHTML = m === 'kg' ? stat('Poslední', kvs.length ? fmt(kvs[kvs.length - 1], 1) + ' kg' : '—') + stat('Min', kvs.length ? fmt(Math.min(...kvs), 1) : '—') + stat('Max', kvs.length ? fmt(Math.max(...kvs), 1) : '—') + stat('Změna za období', kvs.length > 1 ? sgn(kvs[kvs.length - 1] - kvs[0], 1) + ' kg' : '—') + stat('Vážení', fmt(kvs.length)) + (() => { const b = dd.map(bfOf).filter(v => v != null); return b.length ? stat('Tuk naposledy', fmt(b[b.length - 1], 1) + ' %') : ''; })()
      : stat('Dny se zápisem', fmt(logged.length)) + stat('Ø kcal', kc(logged.length ? avg(logged.map(x => x.k)) : null)) + stat('Ø B / T / S', logged.length ? ['p', 'f', 'c'].map(k => fmt(Math.round(avg(logged.map(x => x[k]))))).join(' / ') + ' g' : '—') + stat('Ø bilance', burn.length ? sgn(Math.round(avg(burn)), 0) + ' kcal' : '—');
    // po týdnech (po–ne), nejnovější nahoře
    const wk = {}; dd.forEach((d, i) => { const dt = new Date(d + 'T12:00:00'), mo = addD(d, -((dt.getDay() + 6) % 7)); const w = wk[mo] = wk[mo] || { n: [], kg: [], b: [] };
      if (NU[i]) w.n.push(NU[i]); if (kgOf(d) != null) w.kg.push(kgOf(d)); if (NU[i] && BYD[d] && num(BYD[d].kc) != null) w.b.push(NU[i].k - num(BYD[d].kc)); });
    const wks = Object.keys(wk).sort().reverse().slice(0, 8).filter(k => wk[k].n.length || wk[k].kg.length);
    if (wks.length) $('twk').innerHTML = `<div class="lbl wk">Po týdnech (Ø ze dnů se zápisem)</div><div class="tbl-wrap"><table data-nogrid><thead><tr><th>Týden od</th><th>Dny</th><th>kcal</th><th>B</th><th>T</th><th>S</th><th>Bilance</th><th>Váha</th></tr></thead><tbody>`
      + wks.map(k => { const w = wk[k], a = f => w.n.length ? fmt(Math.round(avg(w.n.map(f)))) : '—';
        return `<tr><td>${esc(dShort(k))}</td><td>${w.n.length}</td><td>${a(x => x.k)}</td><td>${a(x => x.p)}</td><td>${a(x => x.f)}</td><td>${a(x => x.c)}</td><td>${w.b.length ? sgn(Math.round(avg(w.b)), 0) : '—'}</td><td>${w.kg.length ? fmt(avg(w.kg), 1) : '—'}</td></tr>`; }).join('') + '</tbody></table></div>';
  } else if (m === 'pc') {
    // I-001: ranní pocit (deník, 1–5) vedle HRV; shoda = Pearsonovo r mezi pocitem a HRV téhož rána
    title = 'Ranní pocit vedle HRV';
    const pv = rows.map(x => outVal(OUT.pc, x.d)), hv = rows.map(x => num(x.hrv));
    const ds = [{ type: 'bar', label: 'Pocit (1–5)', data: pv, backgroundColor: tok('--blue'), borderRadius: 2, yAxisID: 'y2' },
      { type: 'line', label: 'HRV (ms)', data: hv, borderColor: tok('--text2'), pointRadius: rows.length > 60 ? 0 : 2, borderWidth: 1.6, tension: .25, spanGaps: true, yAxisID: 'y' }];
    CH = new Chart($('tch'), { data: { labels, datasets: ds }, options: { ...base, scales: { x: base.scales.x, y: { ...base.scales.y, title: { display: true, text: 'HRV ms', color: t3, font } }, y2: { position: 'right', min: 0, max: 5, ticks: { color: t3, font, stepSize: 1 }, grid: { display: false } } } } });
    leg = `<span><i style="background:${tok('--blue')}"></i>Pocit (pravá osa)</span><span><i style="background:${tok('--text2')}"></i>HRV</span>`;
    const pr = rows.map((x, i) => [pv[i], hv[i]]).filter(a => a[0] != null && a[1] != null), p1 = pv.filter(v => v != null);
    let r = null; if (pr.length >= 8) { const ma = avg(pr.map(a => a[0])), mb = avg(pr.map(a => a[1])), sa = Math.sqrt(vr(pr.map(a => a[0]))), sb = Math.sqrt(vr(pr.map(a => a[1])));
      if (sa > 0 && sb > 0) r = pr.reduce((t, a) => t + (a[0] - ma) * (a[1] - mb), 0) / (pr.length - 1) / sa / sb; }
    $('tst').innerHTML = stat('Dny s pocitem', fmt(p1.length)) + stat('Ø pocit', p1.length ? fmt(avg(p1), 1) : '—') + stat('Shoda s HRV (r)', r == null ? 'málo dat' : fmt(r, 2) + (Math.abs(r) >= 0.3 ? (r > 0 ? ' · souhlasí' : ' · opačně') : ' · slabá'));
    if (!p1.length) $('twk').innerHTML = '<div class="muted sm" style="margin-top:var(--sp-3)">Pocit zapíšeš jedním klepnutím na stránce Dnes (Jak se ráno cítíš?).</div>';
  } else if (m === 'sleep') {
    title = 'Spánek — fáze a skóre';
    const H = k => rows.map(x => x[k] != null ? Math.round(x[k] / 6) / 10 : null);
    const ds = [['deep', 'Hluboký', '--s-deep'], ['rem', 'REM', '--s-rem'], ['light', 'Lehký', '--s-light'], ['awake', 'Bdění', '--s-awake']]
      .map(([k, l, c]) => ({ type: 'bar', label: l + ' (h)', data: H(k), backgroundColor: tok(c), stack: 's', yAxisID: 'y', borderRadius: 2 }));
    const hasStages = rows.some(x => x.deep != null);
    ds.push({ type: 'line', label: 'Skóre', data: rows.map(x => num(x.sc)), borderColor: tok('--text'), backgroundColor: tok('--text'), pointRadius: rows.length > 60 ? 0 : 2, borderWidth: 1.6, tension: .3, yAxisID: 'y2', spanGaps: true });
    if (!hasStages) ds.unshift({ type: 'bar', label: 'Spánek (h)', data: rows.map(x => num(x.sh)), backgroundColor: tok('--s-light'), yAxisID: 'y', borderRadius: 2 });
    CH = new Chart($('tch'), { data: { labels, datasets: hasStages ? ds : ds.filter(x => x.stack !== 's') }, options: { ...base, scales: { x: { ...base.scales.x, stacked: true }, y: { ...base.scales.y, stacked: true, title: { display: true, text: 'hodiny', color: t3, font } }, y2: { position: 'right', min: 0, max: 100, ticks: { color: t3, font }, grid: { display: false } } } } });
    leg = [['Hluboký', '--s-deep'], ['REM', '--s-rem'], ['Lehký', '--s-light'], ['Bdění', '--s-awake'], ['Skóre', '--text']].map(([l, c]) => `<span><i style="background:${tok(c)}"></i>${l}</span>`).join('');
    const sc = rows.map(x => num(x.sc)).filter(v => v != null), sh = rows.map(x => num(x.sh)).filter(v => v != null);
    const pct = k => { const a = rows.filter(x => x[k] != null && x.sh); return a.length ? avg(a.map(x => x[k] / 60 / x.sh * 100)) : null; };
    $('tst').innerHTML = stat('Ø skóre', fmt(avg(sc))) + stat('Ø délka', hm(avg(sh))) + stat('Hluboký', fmt(pct('deep')) + ' %') + stat('REM', fmt(pct('rem')) + ' %') + stat('Nocí', fmt(sc.length));
  } else {
    const L = { hrv: ['HRV — noční průměr', 'ms'], rhr: ['Klidová TF', 'bpm'], bb: ['Body Battery při probuzení', ''], resp: ['Dýchání', 'dech/min'], st: ['Průměrný stres dne', ''] }[m];
    title = L[0];
    const vals = rows.map(x => valOf(x, m)), win = z ? z.avgDays : 7;
    const roll = vals.map((_, i) => { const a = vals.slice(Math.max(0, i - win + 1), i + 1).filter(v => v != null); return a.length >= Math.min(3, win) ? Math.round(avg(a) * 10) / 10 : null; });
    const pc = vals.map(v => z ? zoneCol(m, v) : tok('--blue'));
    const ds = [{ type: 'line', label: L[0], data: vals, borderColor: tok('--blue'), pointBackgroundColor: pc, pointBorderColor: pc, pointRadius: rows.length > 90 ? 1.5 : 3, borderWidth: 1.4, tension: .25, spanGaps: true },
      { type: 'line', label: `Ø ${win} d`, data: roll, borderColor: tok('--text2'), borderDash: [5, 4], pointRadius: 0, borderWidth: 1.6, tension: .3, spanGaps: true }];
    if (m === 'hrv' && rows.some(x => x.bl != null)) {
      ds.push({ type: 'line', label: 'baseline dolní', data: rows.map(x => x.bl ?? null), borderColor: 'transparent', pointRadius: 0, spanGaps: true, fill: false });
      ds.push({ type: 'line', label: 'baseline horní', data: rows.map(x => x.bu ?? null), borderColor: 'transparent', backgroundColor: tok('--green-bg'), pointRadius: 0, spanGaps: true, fill: '-1' });
    }
    CH = new Chart($('tch'), { data: { labels, datasets: ds }, options: { ...base, plugins: { ...base.plugins, tooltip: { ...base.plugins.tooltip, filter: it => !/baseline/.test(it.dataset.label) } } }, plugins: z ? [zoneBand(m)] : [] });
    leg = `<span><i style="background:${tok('--blue')}"></i>${esc(L[0])}</span><span><i style="background:${tok('--text2')}"></i>Ø ${win} d</span>` + (m === 'hrv' ? `<span><i style="background:${tok('--green-bg')};border:1px solid ${tok('--green')}"></i>baseline Garminu</span>` : '');
    const v = vals.filter(x => x != null), lastV = v.length ? v[v.length - 1] : null, a = avg(v);
    const prevRows = UI.range ? DAYS.filter(x => x.d < addD(TODAY(), -UI.range + 1) && x.d >= addD(TODAY(), -2 * UI.range + 1)).map(x => valOf(x, m)).filter(x => x != null) : [];
    const ch = prevRows.length && a != null ? a - avg(prevRows) : null;
    $('tst').innerHTML = stat('Poslední', fmt(lastV, m === 'resp' ? 1 : 0) + ' ' + L[1]) + stat('Průměr', fmt(a, 1)) + stat('Min', fmt(v.length ? Math.min(...v) : null)) + stat('Max', fmt(v.length ? Math.max(...v) : null))
      + stat('Změna vs předchozí období', ch == null ? '—' : sgn(ch, 1));
  }
  $('ttl').textContent = title; $('tleg').innerHTML = leg;
}
function stat(l, v) { return `<div class="stat"><span class="lbl">${esc(l)}</span><b>${v}</b></div>`; }
// barevná pásma zón za grafem
function zoneBand(m) {
  return { id: 'zb', beforeDatasetsDraw(c) {
    const z = zones(m), y = c.scales.y, a = c.chartArea, ctx = c.ctx; if (!z || !y) return;
    const band = (lo, hi, col) => { const t = Math.max(a.top, y.getPixelForValue(hi)), b = Math.min(a.bottom, y.getPixelForValue(lo)); if (b > t) { ctx.fillStyle = col; ctx.fillRect(a.left, t, a.right - a.left, b - t); } };
    ctx.save(); ctx.globalAlpha = .07;
    if (z.up) { band(y.min, z.z1, tok('--red')); band(z.z1, z.z2, tok('--amber')); band(z.z2, y.max, tok('--green')); }
    else { band(y.min, z.z1, tok('--green')); band(z.z1, z.z2, tok('--amber')); band(z.z2, y.max, tok('--red')); }
    ctx.restore();
  } };
}

// ── Nastavení ──
// ── Inovace ──
const VOTES = { ano: 'Chci', pozdeji: 'Později', ne: 'Nechci' };
const inovVotes = () => uiGet().inov || {};
const inovOpen = () => { const v = inovVotes(); return INOV.filter(x => x.st === 'navrh' && !(v[x.id] && v[x.id].v)); };
function inovVote(id, val, c) {
  const u = uiGet(); u.inov = u.inov || {}; const cur = u.inov[id] || {};
  if (val !== undefined) cur.v = cur.v === val ? '' : val;
  if (c !== undefined) cur.c = String(c).slice(0, 300);
  cur.at = TODAY(); if (!cur.v && !cur.c) delete u.inov[id]; else u.inov[id] = cur;
  if (uiSet(u)) { renderInov(); navBadges(); }
}
function inovCard(x, v) {
  const my = v[x.id] || {}, ef = ['bez vyplňování', '1 klepnutí denně', 'víc vyplňování'][x.vypl || 0];
  const src = x.url ? `<a class="lnk" href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.zdroj)}</a>` : `<span>${esc(x.zdroj || '')}</span>`;
  const done = x.st === 'zavedeno' ? `<div class="iv-done">Zavedeno ${esc(dShort(x.done || ''))}${x.why ? ' — ' + esc(x.why) : ''}</div>` : x.st === 'zamitnuto' && x.why ? `<div class="iv-why t2 sm">${esc(x.why)}</div>` : '';
  const vote = x.st === 'navrh' ? `<div class="iv-vote">${Object.entries(VOTES).map(([k, l]) => `<button class="btn iv-b${my.v === k ? ' on iv-' + k : ''}" data-vote="${k}" aria-pressed="${my.v === k}">${l}</button>`).join('')}
      <button class="lnk iv-cbtn" data-c="1">${my.c ? 'Upravit poznámku' : 'Poznámka'}</button></div>
      <div class="iv-c"${my.c ? '' : ' hidden'}><textarea rows="2" maxlength="300" placeholder="Jak to chceš jinak, co ti na tom vadí…">${esc(my.c || '')}</textarea></div>` : '';
  return `<div class="iv" data-id="${esc(x.id)}"><div class="iv-top"><span class="iv-id">${esc(x.id)}</span><b class="iv-t">${esc(x.t)}</b>${pill(ef, x.vypl ? 'amber' : 'info')}</div>
    <div class="iv-co">${esc(x.co)}</div><div class="iv-jak t2 sm">${esc(x.jak)}</div>
    <div class="iv-meta xs muted">Návrh ${esc(dShort(x.d))} · ${src}${x.pavel ? ' · <span class="iv-pav">potřebuje tebe: ' + esc(x.pavel) + '</span>' : ''}</div>${done}${vote}</div>`;
}
function renderInov() {
  const v = inovVotes(), u = uiGet(), pod = u.pod || [], open = inovOpen();
  const yes = INOV.filter(x => x.st === 'navrh' && v[x.id] && v[x.id].v === 'ano');
  const later = INOV.filter(x => x.st === 'navrh' && v[x.id] && v[x.id].v === 'pozdeji');
  const zav = INOV.filter(x => x.st === 'zavedeno').sort((a, b) => (b.done || '').localeCompare(a.done || ''));
  const no = INOV.filter(x => x.st === 'zamitnuto' || (x.st === 'navrh' && v[x.id] && v[x.id].v === 'ne'));
  const sec = (t, s, arr, emp) => `<div class="card"><div class="card-h"><div class="card-t">${t} <span class="muted">${arr.length || ''}</span></div><span class="card-s">${s}</span></div>`
    + (arr.length ? arr.map(x => inovCard(x, v)).join('') : `<div class="muted sm">${emp}</div>`) + '</div>';
  const podRows = pod.slice().reverse().map(p => { const dn = INOV_POD_DONE[p.id];
    return `<div class="pod"><div><div>${esc(p.t)}</div><div class="xs muted">${esc(dShort(p.at))}${dn ? ' · vyřešeno ' + esc(dShort(dn.done)) + ' — ' + esc(dn.why) : ' · čeká na Clauda'}</div></div>`
      + (dn ? pill('hotovo', 'info') : `<button class="btn btn-ghost" data-rmpod="${esc(p.id)}" aria-label="Smazat podnět">✕</button>`) + '</div>'; }).join('');
  $('p-inov').innerHTML = `
  <div class="page-head"><div><div class="page-t">Inovace</div><div class="page-s">Každý týden pár návrhů od Clauda — hlavně takové, které nechtějí víc vyplňování. Co označíš „Chci“, zavedu.</div></div></div>
  ${sec('K hlasování', 'nové návrhy', open, 'Vše odhlasováno — nové návrhy přijdou o víkendu.')}
  <div class="card"><div class="card-h"><div class="card-t">Tvůj podnět</div><span class="card-s">co tě napadne — vyřeším při týdenní kontrole</span></div>
    <div class="row-add"><input id="npod" maxlength="300" placeholder="např. chci vidět vliv tréninku na spánek"><button class="btn" id="apod">Přidat</button></div>
    ${podRows ? '<div class="pods">' + podRows + '</div>' : ''}</div>
  ${sec('Schváleno — zavedu', 'při nejbližší týdenní kontrole', yes, 'Zatím nic. Klepni „Chci“ u návrhu výše.')}
  ${later.length ? sec('Možná později', 'vrátím se k nim', later, '') : ''}
  ${sec('Zavedeno', 'co už v aplikaci je', zav, 'Zatím nic.')}
  ${no.length ? `<details class="card iv-no"><summary class="card-t">Nechci / zamítnuto <span class="muted">${no.length}</span></summary>${no.map(x => inovCard(x, v)).join('')}</details>` : ''}`;
  const P = $('p-inov');
  P.querySelectorAll('.iv').forEach(el => { const id = el.dataset.id;
    el.querySelectorAll('[data-vote]').forEach(b => b.onclick = () => inovVote(id, b.dataset.vote));
    const cb = el.querySelector('[data-c]'), box = el.querySelector('.iv-c');
    if (cb && box) { cb.onclick = () => { box.hidden = false; box.querySelector('textarea').focus(); };
      box.querySelector('textarea').addEventListener('change', e => inovVote(id, undefined, e.target.value.trim())); } });
  const add = () => { const t = $('npod').value.trim(); if (!t) return; const u2 = uiGet(); u2.pod = u2.pod || [];
    if (u2.pod.length >= 40) { toast('Max. 40 podnětů — počkej, až je vyřeším'); return; }
    u2.pod.push({ id: 'P-' + Date.now().toString(36), t: t.slice(0, 300), at: TODAY() }); if (uiSet(u2)) { toast('Podnět uložen'); renderInov(); } };
  $('apod').onclick = add; $('npod').onkeydown = e => { if (e.key === 'Enter') add(); };
  P.querySelectorAll('[data-rmpod]').forEach(b => b.onclick = () => { const u2 = uiGet(); u2.pod = (u2.pod || []).filter(x => x.id !== b.dataset.rmpod); if (uiSet(u2)) renderInov(); });
}

function renderNast() {
  const sup = JR.cfg.sup || [], tags = JR.cfg.tags || [], theme = document.documentElement.getAttribute('data-theme') === 'graphite' ? 'graphite' : 'slate';
  $('p-nast').innerHTML = `
  <div class="page-head"><div><div class="page-t">Nastavení</div><div class="page-s">Ukládá se na Google Disk — platí na PC, iPadu i iPhonu.</div></div></div>
  <div class="grid g-2 inov-link">
    <div class="card"><div class="card-h"><div class="card-t">Zdraví</div><button class="lnk" data-go="zdravi">Otevřít →</button></div>
      <div class="sm t2">Imunita z hodinek, sledování CLL, otázky pro lékaře a co z videí obstojí.</div></div>
    <div class="card"><div class="card-h"><div class="card-t">Vlivy</div><button class="lnk" data-go="vlivy">Otevřít →</button></div>
      <div class="sm t2">Co nejvíc mění tvé HRV, spánek, klidovou TF a Body Battery.</div></div>
    <div class="card"><div class="card-h"><div class="card-t">Inovace</div><button class="lnk" data-go="inov">Otevřít →</button></div>
      <div class="sm t2">${inovOpen().length ? inovOpen().length + ' návrhů čeká na tvůj hlas.' : 'Vše odhlasováno — nové návrhy přijdou v neděli.'}</div></div></div>
  <div class="grid g-2">
    <div class="card"><div class="card-h"><div class="card-t">Doplňky a léky</div><span class="card-s">zobrazí se v Deníku</span></div>
      <div class="sm t2" style="margin-bottom:var(--sp-2)">Kolik = celkové množství na den a jednotka (např. 4 kapsle); při dvou časech se dělí 2 + 2. Pro jeden den ho změníš v Deníku → Množství dnes. Název doplňku změníš přímo v řádku.</div>
      <div class="sup-ed" id="lsup">${sup.map(s => `<div class="sup-row"><input class="sup-n sup-l" data-l="${esc(s.id)}" value="${esc(s.l)}" maxlength="40" aria-label="Název doplňku"><input class="sup-q" data-qn="${esc(s.id)}" value="${esc(qParse(s.q).n)}" placeholder="kolik" inputmode="decimal" maxlength="8" aria-label="Kolik celkem za den — ${esc(s.l)}" title="Celkové množství na den"><select class="sup-u" data-qu="${esc(s.id)}" aria-label="Jednotka — ${esc(s.l)}"><option value="">jednotka</option>${SUP_UNITS.map(u => `<option value="${u}"${qParse(s.q).u === u ? ' selected' : ''}>${u}</option>`).join('')}</select><label class="sm t2"><input type="checkbox" data-reg="${esc(s.id)}" ${supReg(s) ? 'checked' : ''}> každý den</label>${supReg(s) ? `<input class="sup-h" data-regh="${esc(s.id)}" value="${esc(s.reg.h || '')}" placeholder="kdy, např. 10:00, 14:00" maxlength="40">` : ''}<button class="x" data-rm="${esc(s.id)}" aria-label="Odebrat">✕</button></div>`).join('') || '<span class="muted sm">Zatím žádné.</span>'}</div>
      <div class="row-add"><input id="nsup" placeholder="např. Hořčík, D3, Omega-3" maxlength="40"><button class="btn" id="asup">Přidat</button></div></div>
    <div class="card"><div class="card-h"><div class="card-t">Vlastní štítky</div><span class="card-s">co chceš sledovat navíc</span></div>
      <div class="list-ed" id="ltag">${tags.map(s => `<span class="chip">${esc(s.l)}<button data-rm="${esc(s.id)}" aria-label="Odebrat">✕</button></span>`).join('') || '<span class="muted sm">Zatím žádné.</span>'}</div>
      <div class="row-add"><input id="ntag" placeholder="např. Masáž, Pozdní kofein z čaje" maxlength="40"><button class="btn" id="atag">Přidat</button></div></div>
  </div>
  <div class="card"><div class="card-h"><div class="card-t">Pravidelné štítky</div><span class="card-s">zapnuté každý den samy</span></div>
    <div class="sm t2" style="margin-bottom:var(--sp-2)">Co děláš každý den (např. ranní dýchání, uzemnění). Od zvoleného dne je štítek v Deníku zapnutý sám a počítá se do Vlivů; vynechání označíš klepnutím na štítek. U počítadel (káva, alkohol, meditace) nastavíš výchozí počet denně; množství je poznámka (např. 12 g mleté kávy).</div>
    <div class="sup-ed" id="ltreg">${Object.keys(JR.cfg.treg || {}).filter(id => tagReg(id) && tagById(id)).map(id => { const r = tagReg(id), t = tagById(id); return `<div class="sup-row"><span class="sup-n">${esc(t.l)}</span><span class="sm t2">od ${esc(dShort(r.from))}</span>${t.c ? `<input class="sup-q" data-trn="${esc(id)}" value="${esc(r.n > 0 ? r.n : t.c)}" inputmode="numeric" maxlength="3" aria-label="Kolik ${esc(t.u || '')} denně — ${esc(t.l)}"><span class="sm t2">${esc(t.u || '')}</span>` : ''}<input class="sup-q" style="flex:0 0 96px" data-trq="${esc(id)}" value="${esc(r.q || '')}" placeholder="množství" maxlength="20" aria-label="Množství — ${esc(t.l)}"><input class="sup-h" data-th2="${esc(id)}" value="${esc(r.h || '')}" placeholder="čas (např. 6:15)" maxlength="40" aria-label="Čas — ${esc(t.l)}"><button class="x" data-trm="${esc(id)}" aria-label="Zrušit pravidelný štítek">✕</button></div>`; }).join('') || '<span class="muted sm">Zatím žádné.</span>'}</div>
    <div class="row-add"><select id="ntreg" aria-label="Štítek">${TAGS.flatMap(g => g.items).concat((JR.cfg.tags || []).map(c => ({ id: c.id, l: c.l }))).filter(t => !tagReg(t.id)).map(t => `<option value="${esc(t.id)}">${esc(t.l)}</option>`).join('')}</select><button class="btn" id="atreg">Přidat</button></div></div>
  <div class="card"><div class="card-h"><div class="card-t">Pravidelná jídla</div><span class="card-s">doplněná každý pracovní den sama</span></div>
    <div class="sup-ed" id="lmreg">${mregList().map(r => `<div class="sup-row"><span class="sup-n">${esc((MEAL_S.find(x => x[0] === r.s) || [0, r.s])[1])}</span><span class="sm t2">od ${esc(dShort(r.from))} · ${(r.wd || [1, 2, 3, 4, 5]).length === 5 ? 'Po–Pá' : (r.wd || []).length + ' dní v týdnu'} · ${r.it.length ? r.it.length + ' položek' : 'bez položek — přidej níže'}</span><input class="sup-h" data-mh="${esc(r.id)}" value="${esc(r.h || '')}" placeholder="čas (09:45)" maxlength="5" aria-label="Čas pravidelného jídla"><button class="x" data-mm="${esc(r.id)}" aria-label="Zrušit pravidelné jídlo">✕</button></div><div class="mreg-it">${r.it.map((i, n) => { const f = (JR.food || {})[i.f]; return `<div class="sup-row mreg-row"><span class="sup-n sm">${esc(f ? f.l : i.f)}${f && f.k != null ? ` <small class="muted">${fmt(Math.round(f.k * i.g / 100))} kcal</small>` : ''}</span><input class="sup-q" type="number" min="0" step="1" data-mig="${esc(r.id)}:${n}" value="${esc(i.g)}" aria-label="Gramy"><span class="sm t2">g</span><button class="x" data-mid="${esc(r.id)}:${n}" aria-label="Odebrat položku">✕</button></div>`; }).join('')}<div class="sup-row mreg-row"><input class="sup-n" list="mregdl" data-mia="${esc(r.id)}" placeholder="+ přidat jídlo z databáze" aria-label="Přidat položku"><input class="sup-q" type="number" min="1" step="1" data-mig2="${esc(r.id)}" placeholder="g" aria-label="Gramy nové položky"><span class="sm t2">g</span><button class="btn" data-miadd="${esc(r.id)}">Přidat</button></div></div>`).join('') || '<span class="muted sm">Zatím žádná — v záložce Jídlo u jídla „Opakovat Po–Pá“.</span>'}<datalist id="mregdl">${Object.keys(JR.food || {}).map(id => `<option value="${esc(JR.food[id].l)}">`).join('')}</datalist><div class="sup-row mreg-new"><select class="sup-u" id="mrnk" aria-label="Druh jídla">${MEAL_S.map(x => `<option value="${x[0]}">${x[1]}</option>`).join('')}</select><input class="sup-h" id="mrnh" placeholder="čas (12:30)" maxlength="5" aria-label="Čas nového pravidelného jídla"><button class="btn" id="mrnadd">+ Nové pravidelné jídlo</button></div></div></div>
  <div class="card"><div class="card-h"><div class="card-t">Prahové hodnoty</div><button class="btn btn-ghost" id="treset">Obnovit výchozí</button></div>
    <div class="tbl-wrap"><table><thead><tr><th>Metrika</th><th>Práh</th><th>Stav</th><th>Akce</th></tr></thead><tbody>
    ${Object.entries(T).map(([k, r]) => `<tr><td>${esc(r.label)}</td><td><input type="number" step="any" data-th="${k}" value="${r.val}"> <span class="xs muted">${esc(r.unit)}</span></td>
      <td>${pill(r.badge, r.stav === 'ok' ? 'ok' : r.stav === 'warn' ? 'amber' : 'crit')}</td><td class="t2">${esc(r.akce)}</td></tr>`).join('')}</tbody></table></div></div>
  <div class="grid g-2">
    <div class="card"><div class="card-h"><div class="card-t">Vzhled</div></div>
      <div class="seg" id="theme"><button data-v="slate" class="${theme === 'slate' ? 'on' : ''}">Břidlice</button><button data-v="graphite" class="${theme === 'graphite' ? 'on' : ''}">Grafit</button></div></div>
    <div class="card"><div class="card-h"><div class="card-t">Data</div></div>
      <div class="sm t2">Zdroj: ${META.src === 'cloud' ? 'Garmin Personal API (Apps Script, ~každé 2 h)' : 'lokální server na PC'}<br>Poslední sync: ${esc(ageText())}<br>Dny v datech: ${DAYS.length} · deník: ${Object.keys(JR.days).length} dní</div>
      <div style="margin-top:var(--sp-3)"><button class="btn" id="nsync">Stáhnout teď</button></div></div>
  </div>`;
  const addTo = (key, inp) => { const l = $(inp).value.trim(); if (!l) return; const id = l.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || ('x' + Date.now());
    const arr = JR.cfg[key] = JR.cfg[key] || []; if (!arr.some(x => x.id === id)) arr.push({ id: id, l: l.slice(0, 40) }); jCfgSave(); renderNast(); };
  $('asup').onclick = () => addTo('sup', 'nsup'); $('atag').onclick = () => addTo('tags', 'ntag');
  $('nsup').onkeydown = e => { if (e.key === 'Enter') addTo('sup', 'nsup'); }; $('ntag').onkeydown = e => { if (e.key === 'Enter') addTo('tags', 'ntag'); };
  $('lsup').querySelectorAll('[data-l]').forEach(i => i.onchange = () => { const s = supCfg(i.dataset.l), v = i.value.trim().slice(0, 40); if (!s) return; if (!v) { i.value = s.l; return; } s.l = v; jCfgSave(); });
  const supQSave = (id, el) => { const s = supCfg(id), L = $('lsup'), ni = L.querySelector(`[data-qn="${id}"]`), ui = L.querySelector(`[data-qu="${id}"]`); if (!s) return; const n = ni.value.trim().replace('.', ',');
    if (n && !/^\d+(,\d+)?$/.test(n)) { ni.value = qParse(s.q).n; return; } const q = qJoin(n, ui.value); if (q) s.q = q.slice(0, Q_MAX); else delete s.q; jCfgSave(); };
  $('lsup').querySelectorAll('[data-qn],[data-qu]').forEach(i => i.onchange = () => supQSave(i.dataset.qn || i.dataset.qu, i));
  $('lsup').querySelectorAll('[data-reg]').forEach(c => c.onchange = () => { const s = supCfg(c.dataset.reg); if (!s) return; if (c.checked) s.reg = { from: TODAY(), h: '' }; else delete s.reg; jCfgSave(); renderNast(); });
  $('lsup').querySelectorAll('[data-regh]').forEach(i => i.onchange = () => { const s = supCfg(i.dataset.regh); if (s && s.reg) { s.reg.h = i.value.trim().slice(0, 40); jCfgSave(); } });
  $('atreg').onclick = () => { const id = $('ntreg').value; if (!id) return; JR.cfg.treg = JR.cfg.treg || {}; JR.cfg.treg[id] = { from: TODAY(), h: '' }; jCfgSave(); renderNast(); };
  $('ltreg').querySelectorAll('[data-th2]').forEach(i => i.onchange = () => { const r = tagReg(i.dataset.th2); if (r) { r.h = i.value.trim().slice(0, 40); jCfgSave(); } });
  $('ltreg').querySelectorAll('[data-trn]').forEach(i => i.onchange = () => { const r = tagReg(i.dataset.trn), n = parseInt(i.value, 10); if (!r) return; if (n > 0 && n <= 999) r.n = n; else i.value = r.n || tagById(i.dataset.trn).c; jCfgSave(); });
  $('ltreg').querySelectorAll('[data-trq]').forEach(i => i.onchange = () => { const r = tagReg(i.dataset.trq); if (!r) return; const v = i.value.trim().slice(0, 20); if (v) r.q = v; else delete r.q; jCfgSave(); });
  $('ltreg').querySelectorAll('[data-trm]').forEach(b => b.onclick = () => { delete JR.cfg.treg[b.dataset.trm]; if (!Object.keys(JR.cfg.treg).length) delete JR.cfg.treg; jCfgSave(); renderNast(); });
  $('lmreg').querySelectorAll('[data-mh]').forEach(i => i.onchange = () => { const r = (JR.cfg.mreg || []).find(x => x.id === i.dataset.mh); if (r && /^\d{2}:\d{2}$/.test(i.value.trim())) { r.h = i.value.trim(); jCfgSave(); } else i.value = r ? r.h || '' : ''; });
  $('mrnadd').onclick = () => { const s = $('mrnk').value, h = $('mrnh').value.trim();
    if (h && !/^\d{1,2}:\d{2}$/.test(h)) { toast('Čas zadej jako 12:30.'); return; }
    if (s !== 'sv' && mregList().some(x => x.s === s)) { toast('Toto jídlo už pravidelné je — přidej položky do něj.'); return; }
    (JR.cfg.mreg = JR.cfg.mreg || []).push({ id: 'm' + Date.now().toString(36), s, h: h ? h.padStart(5, '0') : '', from: TODAY(), wd: [1, 2, 3, 4, 5], it: [] }); jCfgSave(); renderNast(); };
  const mrFind = id => (JR.cfg.mreg || []).find(x => x.id === id);
  $('lmreg').querySelectorAll('[data-mig]').forEach(i => i.onchange = () => { const [id, n] = i.dataset.mig.split(':'), r = mrFind(id), g = Number(i.value); if (r && r.it[+n] && g > 0) { r.it[+n].g = g; jCfgSave(); renderNast(); } else renderNast(); });
  $('lmreg').querySelectorAll('[data-mid]').forEach(b => b.onclick = () => { const [id, n] = b.dataset.mid.split(':'), r = mrFind(id); if (!r) return; r.it.splice(+n, 1); jCfgSave(); renderNast(); });
  $('lmreg').querySelectorAll('[data-miadd]').forEach(b => b.onclick = () => { const id = b.dataset.miadd, r = mrFind(id), nm = $('lmreg').querySelector(`[data-mia="${id}"]`).value.trim().toLowerCase(), g = Number($('lmreg').querySelector(`[data-mig2="${id}"]`).value); const fid = Object.keys(JR.food || {}).find(k => JR.food[k].l.toLowerCase() === nm); if (!r || !fid || !(g > 0)) { toast('Vyber jídlo z databáze a zadej gramy.'); return; } r.it.push({ f: fid, g }); jCfgSave(); renderNast(); });
  $('lmreg').querySelectorAll('[data-mm]').forEach(b => b.onclick = () => { JR.cfg.mreg = (JR.cfg.mreg || []).filter(x => x.id !== b.dataset.mm); if (!JR.cfg.mreg.length) delete JR.cfg.mreg; jCfgSave(); renderNast(); });
  [['lsup', 'sup'], ['ltag', 'tags']].forEach(([el, key]) => $(el).querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { JR.cfg[key] = (JR.cfg[key] || []).filter(x => x.id !== b.dataset.rm); jCfgSave(); renderNast(); }));
  $('p-nast').querySelectorAll('[data-th]').forEach(i => i.addEventListener('change', () => { const v = parseFloat(i.value); if (isNaN(v)) { i.value = T[i.dataset.th].val; return; } T[i.dataset.th].val = v; saveT(); toast('Práh uložen'); }));
  $('treset').onclick = () => { stDel('garmin_thresholds'); T = loadT(); renderNast(); toast('Výchozí prahy obnoveny'); };
  $('theme').querySelectorAll('button').forEach(b => b.onclick = () => themeSet(b.dataset.v));
  $('nsync').onclick = doSync;
  $('p-nast').querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
}

// ══════════ START ══════════
window.addEventListener('load', () => { window.__GH_BOOTED__ = 1; });
(async function init() {
  navInit();
  $('syncBtn').addEventListener('click', doSync);
  const h = (location.hash || '').slice(1); let last = ''; try { last = localStorage.getItem('gh_page') || ''; } catch (e) {}
  go(NAV.some(n => n[0] === h) ? h : NAV.some(n => n[0] === last) ? last : 'dnes');
  try { await fetchData(); dataNote(); renderAll(); }
  catch (e) {
    note(CLOUD ? esc(e.message || e) : '<b>Lokální server neběží.</b> Hlavní dashboard běží v cloudu (adresa z Apps Scriptu). Offline: dvojklik na <b>Start Garmin Dashboard</b> na ploše.', 'err');
    $('p-' + PAGE).innerHTML = '<div class="card empty">Data nejsou k dispozici.</div>';
  }
})();
