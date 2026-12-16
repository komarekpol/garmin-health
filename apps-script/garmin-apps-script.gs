// ══════════════ GARMIN HEALTH — Google Apps Script ══════════════
// Stejný vzor jako Tradelog (EdgePilot):
//   • stránku dashboardu načítá při každém otevření z GitHubu (větev GH_BRANCH) → push do main = nasazení na PC, iPad i iPhone
//   • data stahuje SÁM z oficiálního Garmin Connect Personal API (od 21.10.2026; klíč GARMIN_API_KEY, jen čtení) — bez PC,
//     bez hesla ke Garminu; historie na Disku „Můj disk/Garmin Data/garmin-hist.json“, výstup pro stránku garmin-data.json
//     (stejný tvar jako local/garmin_data.py → load_data, takže stránka i lokální offline režim čtou totéž)
//   • prahy a zóny dashboardu ukládá na Disk (garmin-settings.json) → stejné na všech zařízeních
//   • kód se aktualizuje sám: selfUpdateTick 1× za hodinu stáhne apps-script/garmin-apps-script.gs z GitHubu
// Vlastnosti skriptu: SYNC_KEY (vytvoří setup), GH_REPO = komarekpol/garmin-health, GH_TOKEN (fine-grained, Contents: read),
// GH_BRANCH (výchozí main), GARMIN_API_KEY (Personal API klíč z Garmin Connect → Nastavení → Personal API Key),
// GARMIN_KEY_EXP (RRRR-MM-DD vypršení klíče — připomínka e-mailem 30 dní předem), volitelně SELF_FILE (výchozí „garmin“),
// ALERT_EMAIL (výchozí vlastník skriptu).
// Pojistka samoaktualizace: soubor musí obsahovat function selfUpdate( a function doGet(.

const UA = 'garmin-health-apps-script';
const DATA_FOLDER_NAME = 'Garmin Data';
const DATA_FILE = 'garmin-data.json';
const SETTINGS_FILE = 'garmin-settings.json';
const HTML_COPY_FILE = 'garmin-dashboard-zaloha.html';   // poslední dobrá stránka z GitHubu (výpadek GitHubu = stránka dál běží)
const HEALTH_FILE = 'garmin-health-stav.json';            // stav částí systému (čte Claude při kontrole) — malý soubor
const SETTINGS_MAX_ = 50000;                               // prahy + zóny dnes ~1 tis. znaků
const DATA_MAX_ = 8000000;                                 // google.script.run a stránka; export dnes ~0,1–0,2 MB
const STALE_H_ = 30;                                       // data starší = sync z Garminu neběží (klíč, výpadek) → e-mail 1× denně
const KEEP_KEYS_ = ['garmin_thresholds', 'garmin_vst_zones', 'garmin_hr_zones', 'garmin_bb_zones', 'garmin_resp_zones', 'garmin_ui'];
// Deník (jídlo, pití, štítky, doplňky, meditace, poznámka) — Garmin Data/garmin-journal.json { v, days: { RRRR-MM-DD: den }, cfg }
const JOURNAL_FILE = 'garmin-journal.json';
const JOURNAL_DAY_MAX_ = 6000;      // jeden den (štítky + jídla + poznámka) — běžně ~0,3 kB
const JOURNAL_CFG_MAX_ = 20000;     // vlastní štítky a doplňky
const JOURNAL_MAX_ = 2000000;
const FOOD_FILE_ = 'garmin-jidla.json';   // výtah databáze jídel pro Clauda (chat dohledá id) — jen jídla, bez zdravotních dat
const FOOD_ITEM_MAX_ = 600, FOOD_N_MAX_ = 800;   // jedno jídlo v databázi / počet jídel (~0,2 kB / jídlo ≈ 160 kB)
const INBOX_PREFIX_ = 'garmin-denik-vstup';   // schránka deníku: soubory, které zapíše Claude z chatu (konektor Disku umí soubory jen zakládat)
const ZDRAVI_FILE_ = 'garmin-zdravi.json';             // Zdraví (9.11.2026): osobní údaje CLL + imunita — zakládá Claude z chatu / týdenní úlohy (konektor umí jen zakládat → bere se nejnovější)
const ZDRAVI_NOV_PREFIX_ = 'garmin-zdravi-novinky';    // týdenní novinky výzkumu CLL: jeden soubor za týden { nov: [...] }, stránka je sloučí
const ZDRAVI_MAX_ = 300000, ZDRAVI_NOV_N_ = 26;        // znaků na soubor / kolik posledních souborů novinek (≈ půl roku)
const INBOX_MAX_ = 20000;           // jeden soubor schránky       // celý soubor (~0,3 kB / den ≈ 0,1 MB / rok) — nad limit se nezapíše a stránka to řekne

function props_() { return PropertiesService.getScriptProperties(); }
function cfg_() { return { key: props_().getProperty('SYNC_KEY') || '' }; }
function keyOk_(k) { const c = cfg_().key; return !!c && k === c; }
function ghCfg_() {
  const p = props_(), repo = p.getProperty('GH_REPO'), tok = p.getProperty('GH_TOKEN');
  return repo && tok ? { repo: repo, tok: tok, branch: p.getProperty('GH_BRANCH') || 'main' } : null;
}
// CacheService nikdy nesmí shodit stránku (kvóta, výpadek) — vše přes try
function cacheGet_(k) { try { return CacheService.getScriptCache().get(k); } catch (e) { return null; } }
function cachePut_(k, v, s) { try { if (String(v).length < 95000) CacheService.getScriptCache().put(k, v, s); } catch (e) {} }

// ══ 📁 Disk: Můj disk/Garmin Data (složku zakládá PC exportem; nikdy nic v kořeni Disku) ══
function dataFolder_() {
  const p = props_(), id = p.getProperty('DATA_FOLDER_ID');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  const it = DriveApp.getRootFolder().getFoldersByName(DATA_FOLDER_NAME);
  const f = it.hasNext() ? it.next() : DriveApp.getRootFolder().createFolder(DATA_FOLDER_NAME);
  p.setProperty('DATA_FOLDER_ID', f.getId());
  return f;
}
function fileIn_(name) {
  const it = dataFolder_().getFilesByName(name);
  let best = null;
  while (it.hasNext()) { const f = it.next(); if (!f.isTrashed() && (!best || f.getLastUpdated() > best.getLastUpdated())) best = f; }
  return best;   // při duplicitách (Disk pro počítače občas vytvoří kopii) vždy nejnovější
}
function writeFile_(name, text, mime) {
  const f = fileIn_(name);
  if (f) { f.setContent(text); return f; }
  return dataFolder_().createFile(name, text, mime || MimeType.PLAIN_TEXT);
}

function dataRead_() {
  const f = fileIn_(DATA_FILE);
  if (!f) return { ok: false, error: 'Na Disku zatím není ' + DATA_FOLDER_NAME + '/' + DATA_FILE + ' — ve Vlastnostech skriptu chybí GARMIN_API_KEY, nebo ještě neproběhl první sync (v editoru spusť syncNow).' };
  if (f.getSize() > DATA_MAX_) return { ok: false, error: DATA_FILE + ' má ' + f.getSize() + ' B (limit ' + DATA_MAX_ + ' B) — zkrať historii v local/garmin_data.py' };
  const text = f.getBlob().getDataAsString('UTF-8');
  let data;
  try { data = JSON.parse(text); } catch (e) { return { ok: false, error: DATA_FILE + ' nejde přečíst (' + e + ') — Disk možná soubor právě nahrává, zkus za chvíli.' }; }
  const at = data.exported_at ? Date.parse(data.exported_at) : f.getLastUpdated().getTime();
  return { ok: true, data: data, at: new Date(at).toISOString(), ageH: Math.round((Date.now() - at) / 36e5 * 10) / 10, bytes: text.length };
}
function settingsRead_() {
  const f = fileIn_(SETTINGS_FILE);
  if (!f) return {};
  try { return JSON.parse(f.getBlob().getDataAsString('UTF-8')) || {}; } catch (e) { return {}; }
}

// ══ 🌐 Webová aplikace ══
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!keyOk_(p.key)) return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">Garmin Health: chybí nebo nesedí klíč v adrese (…/exec?key=…). Adresu vypíše funkce setup.</p>').setTitle('Garmin Health');
  if (p.mode === 'data') return json_(apiData_());
  if (p.mode === 'health') return json_(healthOut_());
  return page_();
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// Stránka volá data přes google.script.run (fetch na /exec na iPhonu končí „Nemáte oprávnění“ — poučení z Tradelogu).
function ghGet(key) {
  let out;
  try { if (!keyOk_(key)) throw new Error('Neplatný klíč'); out = apiData_(); }
  catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  return JSON.stringify(out);
}
// Tlačítko „Sync Garmin“ v cloudu: stáhne poslední dny hned (zámek proti souběhu s časovačem) a vrátí čerstvá data
function ghSync(key) {
  let out;
  try {
    if (!keyOk_(key)) throw new Error('Neplatný klíč');
    const r = syncGarmin_({ manual: true });
    out = apiData_(); out.sync = r;
  } catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  return JSON.stringify(out);
}
function apiData_() {
  const d = dataRead_();
  d.settings = settingsRead_();
  try { const ib = inboxMerge_(); if (ib.errs && ib.errs.length) d.inboxErr = ib.errs.join(' | '); } catch (e) { d.inboxErr = String(e.message || e); }
  try { d.journal = journalRead_(); } catch (e) { d.journalErr = String(e.message || e); }
  try { d.zdravi = zdraviRead_(); } catch (e) { d.zdravi = { error: String(e.message || e) }; }
  if (d.ok) d.stale = d.ageH > STALE_H_;
  return d;
}
// Uložení prahů a zón (jen známé klíče, ohraničená velikost — nic jiného se přes stránku na Disk nezapíše)
function ghSet(key, json) {
  let out;
  try {
    if (!keyOk_(key)) throw new Error('Neplatný klíč');
    if (typeof json !== 'string' || json.length > SETTINGS_MAX_) throw new Error('Nastavení je větší než ' + SETTINGS_MAX_ + ' znaků — neuloženo');
    const inp = JSON.parse(json), cur = settingsRead_();
    KEEP_KEYS_.forEach(k => { if (k in inp) { if (inp[k] === null) delete cur[k]; else cur[k] = String(inp[k]).slice(0, 10000); } });
    cur._at = new Date().toISOString();
    writeFile_(SETTINGS_FILE, JSON.stringify(cur), MimeType.PLAIN_TEXT);
    out = { ok: true, at: cur._at };
  } catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  return JSON.stringify(out);
}

// ── 🩺 Zdraví: garmin-zdravi.json (nejnovější soubor toho jména) + novinky garmin-zdravi-novinky *.json (podle názvu, nejnovějších ZDRAVI_NOV_N_) ──
// Jen čtení; nečitelný nebo příliš velký soubor se přeskočí s chybou pro stránku, nic se nemaže ani nepřepisuje.
function zdraviRead_() {
  const out = { nov: [] }, errs = [], rd = f => { const t = f.getBlob().getDataAsString('UTF-8'); if (t.length > ZDRAVI_MAX_) throw new Error(f.getName() + ' má ' + t.length + ' znaků (limit ' + ZDRAVI_MAX_ + ')'); return JSON.parse(t); };
  const base = fileIn_(ZDRAVI_FILE_);
  if (base) { try { const b = rd(base); ['cll', 'imun', 'at', 'src'].forEach(k => { if (b[k] != null) out[k] = b[k]; }); (b.nov || []).forEach(n => out.nov.push(n)); } catch (e) { errs.push(String(e.message || e)); } }
  const it = dataFolder_().getFiles(), nf = [];
  while (it.hasNext()) { const f = it.next(); if (!f.isTrashed() && f.getName().indexOf(ZDRAVI_NOV_PREFIX_) === 0) nf.push(f); }
  nf.sort((a, b) => a.getName() < b.getName() ? 1 : -1).slice(0, ZDRAVI_NOV_N_).forEach(f => { try { const x = rd(f); (Array.isArray(x) ? x : x.nov || []).forEach(n => out.nov.push(n)); } catch (e) { errs.push(f.getName() + ': ' + (e.message || e)); } });
  const seen = {}; out.nov = out.nov.filter(n => n && n.t && n.d && !seen[n.d + n.t] && (seen[n.d + n.t] = 1));
  if (!base && !nf.length) return null;
  if (errs.length) out.error = errs.join(' | ');
  return out;
}

// ── 📓 Deník ──
function journalRead_() {
  const f = fileIn_(JOURNAL_FILE);
  if (!f) return { v: 1, days: {}, cfg: {} };
  const j = JSON.parse(f.getBlob().getDataAsString('UTF-8'));   // nečitelný soubor = chyba (stránka ji ukáže), nikdy tiché přepsání
  j.days = j.days || {}; j.cfg = j.cfg || {};
  return j;
}
function journalWrite_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new Error('Deník právě ukládá jiné zařízení — zkus za chvíli');
  try {
    const j = journalRead_(); fn(j); j.at = new Date().toISOString();
    const t = JSON.stringify(j);
    if (t.length > JOURNAL_MAX_) throw new Error('Deník má ' + t.length + ' znaků (limit ' + JOURNAL_MAX_ + ') — neuloženo');
    writeFile_(JOURNAL_FILE, t, MimeType.PLAIN_TEXT);
    return j.at;
  } finally { lock.releaseLock(); }
}
// uložení jednoho dne (null / prázdný den = smazání záznamu dne)
function ghJournalSet(key, date, dayJson) {
  let out;
  try {
    if (!keyOk_(key)) throw new Error('Neplatný klíč');
    if (!isYmd_(String(date || '')) || String(date).length !== 10) throw new Error('Neplatné datum');
    if (typeof dayJson !== 'string' || dayJson.length > JOURNAL_DAY_MAX_) throw new Error('Záznam dne je větší než ' + JOURNAL_DAY_MAX_ + ' znaků — neuloženo');
    const day = JSON.parse(dayJson), base = day && day.at || null; let conflict = null, at = null;
    // souběh: den se mezitím změnil jinde (záznam z chatu přes schránku, jiné zařízení) → neukládat, vrátit aktuální stav (stránka ho převezme)
    journalWrite_(j => { const cur = j.days[date];
      if (cur && (cur.at || null) !== base) { conflict = cur; return; }
      if (!day || typeof day !== 'object' || !Object.keys(day).filter(k => k !== 'at' && k !== 'src').length) delete j.days[date];
      else { delete day.src; day.at = at = new Date().toISOString(); j.days[date] = day; } });
    out = conflict ? { ok: false, conflict: true, day: conflict, error: 'Deník se mezitím změnil jinde (např. záznam z chatu) — načteno znovu' } : { ok: true, at: at };
  } catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  return JSON.stringify(out);
}
// vlastní štítky a seznam doplňků
function ghJournalCfg(key, cfgJson) {
  let out;
  try {
    if (!keyOk_(key)) throw new Error('Neplatný klíč');
    if (typeof cfgJson !== 'string' || cfgJson.length > JOURNAL_CFG_MAX_) throw new Error('Nastavení deníku je větší než ' + JOURNAL_CFG_MAX_ + ' znaků — neuloženo');
    const cfg = JSON.parse(cfgJson);
    out = { ok: true, at: journalWrite_(j => { j.cfg = cfg || {}; }) };
  } catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  return JSON.stringify(out);
}

// ── 🍽 Databáze jídel (journal.food { id: { l název, por g porce, porL popis porce, k kcal / 100 g, p bílkoviny, f tuky, c sacharidy g / 100 g, src zdroj, at } }) ──
function foodClean_(o) {
  const n = v => { const x = Number(v); return isFinite(x) && x >= 0 ? Math.round(x * 10) / 10 : null; };
  const l = String(o && o.l || '').trim().slice(0, 60); if (!l) throw new Error('jídlo bez názvu');
  const r = { l: l, por: n(o.por) || 100, porL: String(o.porL || '').slice(0, 30), k: n(o.k), p: n(o.p), f: n(o.f), c: n(o.c), src: String(o.src || '').slice(0, 200), at: new Date().toISOString() };
  if (r.k == null || r.k > 950 || r.por > 3000) throw new Error('jídlo „' + l + '“: chybí nebo nesmyslné kcal / porce');
  if (JSON.stringify(r).length > FOOD_ITEM_MAX_) throw new Error('jídlo „' + l + '“ je větší než ' + FOOD_ITEM_MAX_ + ' znaků');
  return r;
}
const foodId_ = v => String(v || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40);
function foodExtract_(j) { try { writeFile_(FOOD_FILE_, JSON.stringify({ at: new Date().toISOString(), food: j.food || {} }), MimeType.PLAIN_TEXT); } catch (e) { console.warn('foodExtract_: ' + e); } }
// uložení / smazání jednoho jídla v databázi ze stránky (json = null → smazat)
function ghFoodSet(key, id, json) {
  let out;
  try {
    if (!keyOk_(key)) throw new Error('Neplatný klíč');
    const k = foodId_(id); if (!k) throw new Error('Neplatné id jídla');
    if (json != null && (typeof json !== 'string' || json.length > FOOD_ITEM_MAX_ * 2)) throw new Error('Jídlo je větší než limit — neuloženo');
    let jj = null;
    const at = journalWrite_(j => { j.food = j.food || {};
      if (json == null) delete j.food[k];
      else { if (!j.food[k] && Object.keys(j.food).length >= FOOD_N_MAX_) throw new Error('Databáze má ' + FOOD_N_MAX_ + ' jídel — neuloženo'); j.food[k] = foodClean_(JSON.parse(json)); }
      jj = j; });
    foodExtract_(jj);
    out = { ok: true, at: at, food: jj.food[k] || null };
  } catch (err) { out = { ok: false, error: String(err && err.message || err) }; }
  return JSON.stringify(out);
}

// ── 📥 Schránka deníku (Pavel 30.10.2026: „řeknu přes chat mikrofonem, co jsem jedl a pil, a ty mi aktualizuješ deník“) ──
// Claude založí v Garmin Data soubor „garmin-denik-vstup …json“: { v: 1, items: [{ d: 'RRRR-MM-DD',
//   t: { štítek: hodnota } (nastaví), tadd: { štítek: +počet } (přičte — počítadla alk / kava / med), m: [{ s: sn|ob|ve|sv, h: 'HH:MM', w: text }] (přidá),
//   sup: [id doplňku] (přidá), n: text (připojí k poznámce), newSup / newTags: [{ id, l, reg?: { from, h }, q?: 'kolik' }] (doplní do nastavení deníku; reg = pravidelný doplněk, q = výchozí množství na den),
//   sq: { id doplňku: 'kolik' } (množství doplňku jen pro ten den, prázdný text = zpět na výchozí),
//   kg: váha (nastaví), bf: tělesný tuk % (nastaví); položka bez d jen s food = jen do databáze (import), food: [{ id, l, por, porL, k, p, f, c, src }] (nová jídla do databáze; existující id se nepřepíše, jen s foodSet: true),
//   jídlo s položkami z databáze: m: [{ s, h, w, it: [{ f: id jídla, g: gramy }] }] }] }.
// Převezme se při otevření stránky (apiData_) a každou hodinu (selfUpdateTick); hotový soubor jde do koše, chybný se přejmenuje na „… CHYBA“ a chyba je v health.
function inboxMerge_() {
  const it = dataFolder_().getFiles(), files = [];
  while (it.hasNext()) { const f = it.next(); const n = f.getName(); if (n.indexOf(INBOX_PREFIX_) === 0 && n.indexOf('CHYBA') < 0 && !f.isTrashed()) files.push(f); }
  if (!files.length) return { n: 0 };
  files.sort((a, b) => a.getDateCreated() - b.getDateCreated());
  const p = props_(); let done = 0; const errs = [];
  files.forEach(f => {
    try {
      const txt = f.getBlob().getDataAsString('UTF-8');
      if (txt.length > INBOX_MAX_) throw new Error('soubor má ' + txt.length + ' znaků (limit ' + INBOX_MAX_ + ')');
      const inp = JSON.parse(txt), items = Array.isArray(inp.items) ? inp.items : [inp];
      items.forEach(x => { if (!x) throw new Error('prázdná položka'); if (x.d == null && (x.food || []).length && !['t', 'tadd', 'm', 'sup', 'sq', 'n', 'kg', 'bf', 'newSup', 'newTags'].some(k => k in x)) return; /* jen jídla do databáze, bez dne */ if (!isYmd_(String(x.d || '')) || String(x.d).length !== 10) throw new Error('chybí nebo neplatné datum d'); });
      let jj = null, food = false;
      journalWrite_(j => { items.forEach(x => { if (x.food) food = true; inboxApply_(j, x); }); jj = j; });
      if (food) foodExtract_(jj);
      f.setTrashed(true); done++;
    } catch (e) {
      errs.push(f.getName() + ': ' + (e.message || e));
      try { f.setName(f.getName().replace(/\.json$/, '') + ' CHYBA.json'); } catch (e2) {}
    }
  });
  p.setProperty('INBOX_LAST', JSON.stringify({ at: new Date().toISOString(), done: done, errs: errs.slice(0, 5) }).slice(0, 2000));
  return { n: done, errs: errs };
}
function inboxApply_(j, x) {
  const id = v => String(v || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30);
  j.food = j.food || {};
  (x.food || []).forEach(o => { const k = foodId_(o && o.id); if (!k) throw new Error('jídlo bez id');
    if (j.food[k] && !x.foodSet) return;
    if (!j.food[k] && Object.keys(j.food).length >= FOOD_N_MAX_) throw new Error('databáze jídel je plná (' + FOOD_N_MAX_ + ')');
    j.food[k] = foodClean_(o); });
  if (x.d == null) return;   // položka jen s jídly (import databáze) — den se nezakládá
  const day = j.days[x.d] || {}; day.t = day.t || {}; day.m = day.m || []; day.sup = day.sup || [];
  Object.keys(x.t || {}).forEach(k => { const v = Number(x.t[k]); if (id(k) && isFinite(v)) { if (v > 0) day.t[id(k)] = Math.min(v, 99); else delete day.t[id(k)]; } });
  Object.keys(x.tadd || {}).forEach(k => { const v = Number(x.tadd[k]); if (id(k) && isFinite(v)) { const r = Math.max(0, Math.min(99, (Number(day.t[id(k)]) || 0) + v)); if (r > 0) day.t[id(k)] = r; else delete day.t[id(k)]; } });
  (x.m || []).forEach(m => { const s = ['sn', 'ob', 've', 'sv'].indexOf(m && m.s) >= 0 ? m.s : 'sv', h = /^\d{2}:\d{2}$/.test(m && m.h || '') ? m.h : '', w = String(m && m.w || '').slice(0, 200);
    const it = (m && m.it || []).map(i => { const f = foodId_(i && i.f), g = Number(i && i.g);
      if (!j.food[f]) throw new Error('jídlo „' + (i && i.f) + '“ není v databázi (pošli ho v food)');
      if (!isFinite(g) || g <= 0 || g > 3000) throw new Error('nesmyslné gramy u „' + f + '“');
      return { f: f, g: Math.round(g) }; }).slice(0, 30);
    const o = { s: s, h: h, w: w }; if (it.length) o.it = it;
    if ((w || h || it.length) && !day.m.some(z => JSON.stringify(z) === JSON.stringify(o))) day.m.push(o); });
  // snídaně / oběd / večeře jsou za den jen jednou (Pavel 9.11.2026): bloky stejného druhu se sloučí (nejdřívější čas, poznámky spojené, položky za sebou)
  (function () { const out = []; day.m.forEach(m => { const t = ['sn', 'ob', 've'].indexOf(m.s) >= 0 ? out.find(z => z.s === m.s) : null; if (!t) { out.push(m); return; }
    if (m.h && (!t.h || m.h < t.h)) t.h = m.h; if (m.w && String(t.w || '').indexOf(m.w) < 0) t.w = ((t.w ? t.w + ' · ' : '') + m.w).slice(0, 200);
    if (m.it && m.it.length) t.it = (t.it || []).concat(m.it); }); day.m = out; })();
  if (x.kg != null) { const kg = Number(x.kg); if (!isFinite(kg) || kg < 30 || kg > 250) throw new Error('nesmyslná váha ' + x.kg); day.kg = Math.round(kg * 10) / 10; }
  // voda (16.12.2026): wa = nastaví ml za den, wadd = přičte (např. 500 = půl litru); den.wa v ml, 0 = smazat
  if (x.wa != null || x.wadd != null) { const v = x.wa != null ? Number(x.wa) : (Number(day.wa) || 0) + Number(x.wadd);
    if (!isFinite(v) || v < 0 || v > 10000) throw new Error('nesmyslné množství vody ' + (x.wa != null ? x.wa : x.wadd)); if (v > 0) day.wa = Math.round(v); else delete day.wa; }
  if (x.bf != null) { const bf = Number(x.bf); if (!isFinite(bf) || bf < 3 || bf > 60) throw new Error('nesmyslný tělesný tuk ' + x.bf); day.bf = Math.round(bf * 10) / 10; }
  (x.sup || []).forEach(v => { const k = id(v); if (k && day.sup.indexOf(k) < 0) day.sup.push(k); });
  if (x.sq && typeof x.sq === 'object') { day.sq = day.sq || {};   // množství doplňků jen pro ten den (text ≤ 20 znaků)
    Object.keys(x.sq).forEach(k => { const kk = id(k), v = String(x.sq[k] == null ? '' : x.sq[k]).trim().slice(0, 20); if (!kk) return; if (v) day.sq[kk] = v; else delete day.sq[kk]; });
    if (!Object.keys(day.sq).length) delete day.sq; }
  if (x.n) day.n = ((day.n ? day.n + ' · ' : '') + String(x.n)).slice(0, 1000);
  [['newSup', 'sup'], ['newTags', 'tags']].forEach(([a, b]) => (x[a] || []).forEach(o => { const k = id(o && o.id), l = String(o && o.l || '').slice(0, 40);
    if (!k || !l) return; const arr = j.cfg[b] = j.cfg[b] || []; let e = arr.find(z => z.id === k); if (!e) { e = { id: k, l: l }; arr.push(e); }
    // pravidelný doplněk (I-007): reg { from: RRRR-MM-DD, h: 'časy' } — doplněk je od data `from` každý den zaškrtnutý sám (výjimky den.sx); reg: null = zrušit
    if (a === 'newSup' && o && 'reg' in o) { if (o.reg === null) delete e.reg; else if (o.reg && isYmd_(String(o.reg.from || '')) && String(o.reg.from).length === 10) e.reg = { from: String(o.reg.from), h: String(o.reg.h || '').slice(0, 40) }; else throw new Error('newSup ' + k + ': neplatné reg.from'); }
    // pravidelný štítek (2.11.2026): newTags[].reg { from, h } → cfg.treg[id]; reg: null = zrušit
    if (a === 'newTags' && o && 'reg' in o) { j.cfg.treg = j.cfg.treg || {}; if (o.reg === null) delete j.cfg.treg[k]; else if (o.reg && isYmd_(String(o.reg.from || '')) && String(o.reg.from).length === 10) { const r = { from: String(o.reg.from), h: String(o.reg.h || '').slice(0, 40) }; const n = parseInt(o.reg.n, 10); if (n > 0 && n <= 999) r.n = n; const q = String(o.reg.q || '').trim().slice(0, 20); if (q) r.q = q; j.cfg.treg[k] = r; } else throw new Error('pravidelný štítek „' + k + '“: reg.from musí být RRRR-MM-DD'); if (!Object.keys(j.cfg.treg).length) delete j.cfg.treg; }
    if (a === 'newSup' && o && 'q' in o) { const q = String(o.q == null ? '' : o.q).trim().slice(0, 20); if (q) e.q = q; else delete e.q; } }));   // q = výchozí množství na den

  day.at = new Date().toISOString(); day.src = 'chat';
  if (JSON.stringify(day).length > JOURNAL_DAY_MAX_) throw new Error('den ' + x.d + ' by byl větší než ' + JOURNAL_DAY_MAX_ + ' znaků');
  j.days[x.d] = day;
}

// HtmlService při servírování „minifikuje“ skripty vlastním tokenizérem, který se plete u regexů a vnořených šablon
// (Tradelog 10.10. a 25.10.2026). Každý vložený skript se proto přenese jako JSON řetězec bez „/“ a „<“ a spustí se na stránce.
function wrapScripts_(html) {
  return String(html).replace(/<script>([\s\S]*?)<\/script>/g, function (m, code) {
    var js = JSON.stringify(code).replace(/\//g, '\\/').replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    return '<script>(function(){var c=document.currentScript,s=document.createElement("script");s.text=' + js + ';c.parentNode.insertBefore(s,c.nextSibling);})();</script>';
  });
}
function ghHtml_() {
  const g = ghCfg_(); if (!g) return null;
  try {
    const r = UrlFetchApp.fetch('https://api.github.com/repos/' + g.repo + '/contents/garmin-dashboard.html?ref=' + encodeURIComponent(g.branch),
      { headers: { Authorization: 'Bearer ' + g.tok, Accept: 'application/vnd.github.raw', 'User-Agent': UA }, muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) { console.warn('GitHub HTTP ' + r.getResponseCode()); return null; }
    const html = r.getContentText('UTF-8');
    return html.length > 1000 ? html : null;
  } catch (e) { console.warn('GitHub: ' + e); return null; }
}
function ghBuild_() {
  const hit = cacheGet_('gh_build'); if (hit) return hit;
  const g = ghCfg_(); if (!g) return null;
  try {
    const r = UrlFetchApp.fetch('https://api.github.com/repos/' + g.repo + '/commits?path=garmin-dashboard.html&per_page=1&sha=' + encodeURIComponent(g.branch),
      { headers: { Authorization: 'Bearer ' + g.tok, Accept: 'application/vnd.github+json', 'User-Agent': UA }, muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) return null;
    const s = ((JSON.parse(r.getContentText()) || [])[0] || {}).sha; if (!s) return null;
    const v = String(s).slice(0, 7); cachePut_('gh_build', v, 120); return v;
  } catch (e) { return null; }
}
function page_() {
  let html = ghHtml_(), src = 'github';
  if (html) {
    // záloha poslední dobré stránky na Disk jen při změně (porovnání délky + hash v mezipaměti)
    try {
      const h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, html, Utilities.Charset.UTF_8));
      if (props_().getProperty('HTML_COPY_HASH') !== h) { writeFile_(HTML_COPY_FILE, html, MimeType.PLAIN_TEXT); props_().setProperty('HTML_COPY_HASH', h); }
    } catch (e) { console.warn('záloha stránky: ' + e); }
  } else {
    const f = fileIn_(HTML_COPY_FILE); src = 'drive';
    if (!f) return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">Garmin Health: stránku se nepodařilo načíst z GitHubu (GH_REPO / GH_TOKEN ve Vlastnostech skriptu) a na Disku zatím není záloha. Spusť v editoru testGitHub.</p>').setTitle('Garmin Health');
    html = f.getBlob().getDataAsString('UTF-8');
  }
  const inj = '<script>window.__GH_CLOUD__=' + JSON.stringify({ key: cfg_().key, build: { sha: src === 'github' ? ghBuild_() : null, src: src, at: new Date().toISOString() } }).replace(/</g, '\\u003c') + ';</script>';
  const w = wrapScripts_(html);
  const out = /<head[^>]*>/i.test(w) ? w.replace(/<head[^>]*>/i, m => m + inj) : inj + w;
  return HtmlService.createHtmlOutput(out).setTitle('Garmin Health')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ══ 🩺 Stav a hlídač starých dat ══
function healthOut_() {
  const d = dataRead_(), p = props_();
  return { at: new Date().toISOString(), data: d.ok ? { at: d.at, ageH: d.ageH, bytes: d.bytes, date: d.data.date, warn: d.data.warn || null, stale: d.ageH > STALE_H_ } : { error: d.error },
    sync: { at: p.getProperty('SYNC_AT'), err: p.getProperty('SYNC_ERR'), backfill: p.getProperty('BF_STATE'), keyExp: p.getProperty('GARMIN_KEY_EXP') || null, cooldown: p.getProperty('GARMIN_COOLDOWN') },
    selfSha: p.getProperty('SELF_SHA'), selfAt: p.getProperty('SELF_AT'), selfErr: p.getProperty('SELF_ERR'), inbox: p.getProperty('INBOX_LAST'), staleMail: p.getProperty('STALE_MAIL_DAY'), weekMail: p.getProperty('WEEK_MAIL_DAY'), weekMailErr: p.getProperty('WEEK_MAIL_ERR'),
    triggers: (() => { try { return ScriptApp.getProjectTriggers().map(x => x.getHandlerFunction()); } catch (e) { return null; } })() };
}
function staleWatch_() {
  const d = dataRead_(), p = props_(), day = Utilities.formatDate(new Date(), 'Europe/Prague', 'yyyy-MM-dd');
  const se = p.getProperty('SYNC_ERR');
  const bad = !d.ok ? d.error + (se ? '\nPoslední chyba syncu: ' + se : '') : d.ageH > STALE_H_ ? 'Data z Garminu jsou stará ' + Math.round(d.ageH) + ' h (poslední sync ' + d.at + ').' + (se ? '\nPoslední chyba syncu: ' + se : '') + '\nKdyž je chyba HTTP 401, vypršel nebo byl zrušen klíč Personal API: vytvoř nový v Garmin Connect (Nastavení → Personal API Key) a vlož ho do Vlastností skriptu jako GARMIN_API_KEY.' : null;
  if (!bad || p.getProperty('STALE_MAIL_DAY') === day) return;
  // e-mail jen v denní době (7–22 Praha) a 1× denně
  const h = +Utilities.formatDate(new Date(), 'Europe/Prague', 'H'); if (h < 7 || h > 22) return;
  MailApp.sendEmail(p.getProperty('ALERT_EMAIL') || Session.getEffectiveUser().getEmail(), 'Garmin Health: data se neaktualizují', bad);
  p.setProperty('STALE_MAIL_DAY', day);
}

// ══ 🔄 Samoaktualizace z GitHubu (stejně jako Tradelog) ══
// Vyžaduje: Apps Script API zapnuté v script.google.com/home/usersettings a v manifestu script.projects + script.deployments.
function selfUpdate(force) {
  force = force === true;
  const g = ghCfg_(); if (!g) throw new Error('Chybí GH_REPO / GH_TOKEN ve Vlastnostech skriptu');
  const p = props_(), fileName = p.getProperty('SELF_FILE') || 'garmin', path = 'apps-script/garmin-apps-script.gs';
  const gr = UrlFetchApp.fetch('https://api.github.com/repos/' + g.repo + '/contents/' + path + '?ref=' + encodeURIComponent(g.branch),
    { headers: { Authorization: 'Bearer ' + g.tok, Accept: 'application/vnd.github+json', 'User-Agent': UA }, muteHttpExceptions: true });
  if (gr.getResponseCode() !== 200) throw new Error('GitHub HTTP ' + gr.getResponseCode());
  const meta = JSON.parse(gr.getContentText());
  if (!force && meta.sha === p.getProperty('SELF_SHA')) return { ok: true, same: true, sha: meta.sha };
  const code = Utilities.newBlob(Utilities.base64Decode(String(meta.content || '').replace(/\s/g, ''))).getDataAsString('UTF-8');
  if (code.length < 5000 || code.indexOf('function selfUpdate(') < 0 || code.indexOf('function doGet(') < 0) throw new Error('Kód z GitHubu neprošel kontrolou obsahu — aktualizace přerušena');
  try { new Function(code); } catch (e) { throw new Error('Kód z GitHubu má syntaktickou chybu (' + e + ') — aktualizace přerušena'); }
  const sid = ScriptApp.getScriptId(), tok = ScriptApp.getOAuthToken();
  const api = (method, url, body) => {
    const o = { method: method, headers: { Authorization: 'Bearer ' + tok }, muteHttpExceptions: true, contentType: 'application/json' };
    if (body) o.payload = JSON.stringify(body);
    const r = UrlFetchApp.fetch('https://script.googleapis.com/v1/projects/' + sid + url, o), t = r.getContentText();
    if (r.getResponseCode() >= 300) throw new Error('Apps Script API ' + method + ' ' + url + ' → HTTP ' + r.getResponseCode() + ': ' + t.slice(0, 300));
    return t ? JSON.parse(t) : {};
  };
  const cur = api('get', '/content');
  const f = (cur.files || []).filter(x => x.name === fileName && x.type === 'SERVER_JS')[0];
  if (!f) throw new Error('V projektu není soubor „' + fileName + '“ (Vlastnost SELF_FILE)');
  if (!force && f.source === code) { p.setProperty('SELF_SHA', meta.sha); return { ok: true, same: true, sha: meta.sha }; }
  f.source = code;
  api('put', '/content', { files: cur.files });
  const ver = api('post', '/versions', { description: 'GitHub ' + meta.sha.slice(0, 7) + ' ' + new Date().toISOString().slice(0, 16) });
  const deps = (api('get', '/deployments').deployments || []).filter(d => d.deploymentConfig && d.deploymentConfig.versionNumber);
  deps.forEach(d => api('put', '/deployments/' + d.deploymentId, { deploymentConfig: { scriptId: sid, versionNumber: ver.versionNumber,
    manifestFileName: d.deploymentConfig.manifestFileName || 'appsscript', description: 'GitHub ' + meta.sha.slice(0, 7) } }));
  p.setProperty('SELF_SHA', meta.sha); p.setProperty('SELF_AT', new Date().toISOString());
  return { ok: true, updated: true, sha: meta.sha, version: ver.versionNumber, deployments: deps.length };
}
function selfUpdateTick() {
  const p = props_();
  try { syncTick_(); } catch (e) { console.warn('syncTick_: ' + e); }
  try { inboxMerge_(); } catch (e) { console.warn('inboxMerge_: ' + e); }
  try { staleWatch_(); } catch (e) { console.warn('staleWatch_: ' + e); }
  try { keyExpWatch_(); } catch (e) { console.warn('keyExpWatch_: ' + e); }
  try { weekMailWatch_(); } catch (e) { console.warn('weekMailWatch_: ' + e); p.setProperty('WEEK_MAIL_ERR', new Date().toISOString() + ' ' + String(e).slice(0, 300)); }
  let r; try { r = selfUpdate(false); p.deleteProperty('SELF_ERR'); } catch (err) { console.warn('selfUpdate: ' + err); r = { ok: false, error: String(err) }; p.setProperty('SELF_ERR', new Date().toISOString() + ' ' + String(err).slice(0, 400)); }
  try { writeFile_(HEALTH_FILE, JSON.stringify(healthOut_(), null, 1), MimeType.PLAIN_TEXT); } catch (e) {}
  return r;
}

// ══ ⚙ Jednorázové nastavení (spouští Pavel v editoru) ══
// 1) setup — klíč, složka na Disku, kontrola GitHubu a dat, vypíše adresu dashboardu
function setup() {
  const p = props_();
  if (!p.getProperty('SYNC_KEY')) p.setProperty('SYNC_KEY', Utilities.getUuid().replace(/-/g, ''));
  const f = dataFolder_();
  Logger.log('Složka dat: %s (%s)', f.getName(), f.getUrl());
  testGitHub();
  Logger.log(p.getProperty('GARMIN_API_KEY') ? '✓ GARMIN_API_KEY je nastavený — ověření: spusť testGarmin' : '✖ Chybí GARMIN_API_KEY (Garmin Connect web → Nastavení → Personal API Key → Create Key, platnost 1 rok)');
  const d = dataRead_();
  Logger.log(d.ok ? '✓ Data: ' + d.data.date + ', export ' + d.at + ' (' + d.ageH + ' h), ' + Math.round(d.bytes / 1024) + ' kB' : '✖ Data: ' + d.error);
  let url = ''; try { url = ScriptApp.getService().getUrl(); } catch (e) {}
  Logger.log(url ? 'Adresa dashboardu (PC, iPad, iPhone → Sdílet → Přidat na plochu):\n%s?key=%s' : 'Webová aplikace ještě není nasazená: Implementovat → Nová implementace → Webová aplikace, pak spusť setup znovu.%s%s', url, url ? p.getProperty('SYNC_KEY') : '');
}
// 2) setupSelfUpdate — hodinový časovač: samoaktualizace z GitHubu + hlídač starých dat
function setupSelfUpdate() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'selfUpdateTick').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('selfUpdateTick').timeBased().everyHours(1).create();
  Logger.log('🔄 Samoaktualizace z GitHubu 1× za hodinu. Teď první běh…');
  Logger.log('Výsledek: %s', JSON.stringify(selfUpdate(true)));
}
function testGitHub() {
  const g = ghCfg_();
  if (!g) { Logger.log('✖ Chybí GH_REPO nebo GH_TOKEN ve Vlastnostech skriptu.'); return; }
  const h = ghHtml_();
  Logger.log(h ? '✓ GitHub OK: ' + g.repo + '@' + g.branch + ' — garmin-dashboard.html ' + Math.round(h.length / 1024) + ' kB' : '✖ Nepodařilo se načíst garmin-dashboard.html z ' + g.repo + ' (zkontroluj token a název repozitáře).');
}

// ══════════════ ⌚ GARMIN CONNECT PERSONAL API (oficiální, od 21.10.2026) ══════════════
// Klíč: Garmin Connect web → Nastavení → Personal API Key → Create Key (platnost 30 dní – 1 rok, zobrazí se jen jednou)
// → Vlastnost skriptu GARMIN_API_KEY. Klíč se vymění za JWT token (POST, hlavička „Authorization: ApiKey …“, Accept */* —
// s Accept application/json vrací 406), data jsou GET s „Authorization: Bearer …“. Cesty a postup podle oficiálního klienta
// github.com/garmin/connect-personal-api-python (Apache-2.0). Rate limity Garmin nezveřejňuje → málo volání, při 429 pauza 1 h.
// Tvary odpovědí Garmin nedokumentuje: parsery hledají známé názvy polí Garmin Connect (stejné služby jako garmin-givemydata)
// a první běhy ukládají vzorky odpovědí do garmin-api-vzorky.json (ověření mapování; jen na Disku, nikdy do repa).
const GP_BASE_ = 'https://personal.connectapi.garmin.com';
const GP_TOKEN_PATH_ = '/personalapitoken-service/personal-api/personal-api-key/token';
const HIST_FILE = 'garmin-hist.json';
const SAMPLES_FILE = 'garmin-api-vzorky.json';
const NIGHTS_DAYS_ = 200;           // noci pro grafy (jako local/garmin_data.py)
const HRV_BACK_DAYS_ = 730;         // HRV historie pro záložku VST (backfill)
const DAY_BACK_DAYS_ = 210;         // denní souhrny, spánek, Body Battery (backfill)
const HIST_KEEP_DAYS_ = 800;        // déle se v garmin-hist.json nedrží (≈ 0,3 kB / den)
const SYNC_EVERY_MIN_ = 110;        // automatický sync ~ každé 2 h (časovač selfUpdateTick běží 1× za hodinu)
const SYNC_HOURS_ = [5, 23];        // jen 5–23 h Praha
const RECENT_DAYS_ = 3;             // běžný sync: posledních N dní (pozdní skóre spánku, HRV)
const SPAN_ = { hrv: 180, sum: 28, sleep: 28, bb: 28 };   // max dní v jednom dotazu (zdroje: shapecalendar.com, badgehero.io — konzervativně)
const RUN_BUDGET_MS_ = 4.5 * 60e3;  // Apps Script běží max 6 min → backfill po částech přes BF_STATE

function ymd_(d) { return Utilities.formatDate(d, 'Europe/Prague', 'yyyy-MM-dd'); }
function addDays_(s, n) { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function isYmd_(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.slice(0, 10)); }

function gpToken_(force) {
  const key = props_().getProperty('GARMIN_API_KEY');
  if (!key) throw new Error('Chybí GARMIN_API_KEY ve Vlastnostech skriptu');
  const ck = 'gp_tok_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key)).slice(0, 16);
  if (!force) { const hit = cacheGet_(ck); if (hit) return hit; }
  const r = UrlFetchApp.fetch(GP_BASE_ + GP_TOKEN_PATH_, { method: 'post', headers: { Authorization: 'ApiKey ' + key, Accept: '*/*' }, muteHttpExceptions: true });
  const code = r.getResponseCode(), t = String(r.getContentText() || '').trim();
  if (code === 401 || code === 403) throw new Error('HTTP ' + code + ' při výměně klíče — GARMIN_API_KEY je neplatný nebo vypršel');
  if (code >= 300 || !t) throw new Error('Token Personal API: HTTP ' + code + ' ' + t.slice(0, 200));
  let ttl = 3600;   // token = JWT; ponechat do 1 h před koncem (jako oficiální klient), CacheService max 6 h
  try { const exp = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(t.split('.')[1] + '==='.slice((t.split('.')[1].length + 3) % 4))).getDataAsString()).exp; if (exp) ttl = Math.max(60, Math.min(21600, Math.floor(exp - Date.now() / 1000 - 3600))); } catch (e) {}
  cachePut_(ck, t, ttl);
  return t;
}
// GET s jedním pokusem o nový token při 401; 429 = pauza (GARMIN_COOLDOWN) a přerušení syncu
function gpGet_(path, params, ctx) {
  const qs = params ? '?' + Object.keys(params).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&') : '';
  for (let i = 0; i < 2; i++) {
    const r = UrlFetchApp.fetch(GP_BASE_ + path + qs, { headers: { Authorization: 'Bearer ' + gpToken_(i > 0), Accept: 'application/json' }, muteHttpExceptions: true });
    const code = r.getResponseCode(); if (ctx) ctx.calls++;
    if (code === 401 && i === 0) continue;
    if (code === 429) { props_().setProperty('GARMIN_COOLDOWN', String(Date.now() + 3600e3)); const e = new Error('HTTP 429 (limit Garminu) — pauza 1 h'); e.stop = true; throw e; }
    if (code === 204 || code === 404) return null;   // žádná data pro den / endpoint
    const t = r.getContentText('UTF-8');
    if (code >= 300) { const e = new Error(path + ' → HTTP ' + code + ' ' + t.slice(0, 160)); e.code = code; throw e; }
    if (!t) return null;
    const j = JSON.parse(t);
    if (ctx && ctx.samples && !ctx.samples[path]) ctx.samples[path] = sampleOf_(j);
    return j;
  }
  throw new Error(path + ' → HTTP 401 i s novým tokenem — GARMIN_API_KEY je neplatný nebo vypršel');
}
// rozsah po částech; když Garmin odmítne délku (HTTP 400), část se zkrátí na polovinu
function gpRange_(path, kind, from, to, mk, ctx) {
  const out = []; let a = from, span = SPAN_[kind];
  while (a <= to) {
    if (Date.now() - ctx.t0 > RUN_BUDGET_MS_) { ctx.partial = true; break; }
    const b = addDays_(a, span - 1) < to ? addDays_(a, span - 1) : to;
    try { const j = gpGet_(mk.path ? mk.path(a, b) : path, mk.params ? mk.params(a, b) : null, ctx); listOf_(j).forEach(x => out.push(x)); a = addDays_(b, 1); }
    catch (e) { if (e.code === 400 && span > 1) { span = Math.max(1, Math.floor(span / 2)); continue; } throw e; }
  }
  return out;
}
// zkrácený vzorek odpovědi (klíče a typy, pole jen 1. prvek) — k ověření mapování polí
function sampleOf_(j, depth) {
  depth = depth || 0;
  if (Array.isArray(j)) return depth > 3 ? '[…' + j.length + ']' : [j.length ? sampleOf_(j[0], depth + 1) : null, '…' + j.length];
  if (j && typeof j === 'object') { if (depth > 4) return '{…}'; const o = {}; Object.keys(j).slice(0, 60).forEach(k => o[k] = sampleOf_(j[k], depth + 1)); return o; }
  return typeof j === 'string' ? j.slice(0, 40) : j;
}

// ── parsery (názvy polí Garmin Connect; hledá se do hloubky 3, první nenulová hodnota) ──
function listOf_(j) {
  if (j == null) return [];
  if (Array.isArray(j)) return j;
  if (typeof j === 'object') {
    for (const k of ['data', 'hrvSummaries', 'dailySleepSummaries', 'sleepSummaries', 'summaries', 'values', 'items']) if (Array.isArray(j[k])) return j[k];
    const arr = Object.keys(j).map(k => j[k]).filter(v => Array.isArray(v) && v.length && v[0] && typeof v[0] === 'object' && dateOf_(v[0]));
    if (arr.length) return arr[0];
  }
  return [j];
}
function pick_(o, keys, depth) {
  if (!o || typeof o !== 'object') return null;
  for (const k of keys) if (o[k] != null && typeof o[k] !== 'object') return o[k];
  if ((depth || 0) >= 3) return null;
  for (const k of Object.keys(o)) { const v = o[k]; if (v && typeof v === 'object' && !Array.isArray(v)) { const r = pick_(v, keys, (depth || 0) + 1); if (r != null) return r; } }
  return null;
}
function num_(v) { const n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) ? n : null; }
function dateOf_(o) {
  if (!o || typeof o !== 'object') return null;
  const d = pick_(o, ['calendarDate', 'date', 'summaryDate', 'sleepDate']) || pick_(o, ['startTimestampLocal', 'startTimeLocal']);
  return isYmd_(String(d || '')) ? String(d).slice(0, 10) : null;
}
// Denní souhrn v2 (ověřeno na skutečné odpovědi 30.10.2026): skupiny heartRate / stress / bodyBattery / respiration / movement / calories.
// Staré ploché názvy (v1, garmin-givemydata) jako záloha. 7denní průměr klidové TF v2 nemá → dopočte buildData_.
function dailyOf_(o) {
  const g = (grp, k) => num_((o[grp] || {})[k]), f = k => num_(pick_(o, k)), hr = o.heartRate || {}, st = o.stress || {}, bb = o.bodyBattery || {}, rs = o.respiration || {};
  const steps = ((o.movement || {}).steps || {}).value;
  return { total_steps: num_(steps) ?? f(['totalSteps']),
    resting_heart_rate: num_(hr.restingValue) ?? f(['restingHeartRate', 'restingHR']),
    avg_resting_heart_rate_7day: f(['lastSevenDaysAvgRestingHeartRate']),
    average_stress_level: num_(st.avgLevel) ?? f(['averageStressLevel', 'overallStressLevel']), max_stress_level: num_(st.maxLevel) ?? f(['maxStressLevel']),
    body_battery_highest: num_(bb.maxValue) ?? f(['bodyBatteryHighestValue']), body_battery_lowest: num_(bb.minValue) ?? f(['bodyBatteryLowestValue']),
    body_battery_most_recent: num_(bb.latestValue) ?? f(['bodyBatteryMostRecentValue']), body_battery_at_wake: f(['bodyBatteryAtWakeTime']),
    body_battery_during_sleep: f(['bodyBatteryDuringSleep']), avg_waking_respiration: num_(rs.avgValue) ?? f(['avgWakingRespirationValue']),
    total_kilocalories: g('calories', 'burnedTotal') ?? f(['totalKilocalories']), active_kilocalories: g('calories', 'burnedActive') ?? f(['activeKilocalories']) };
}
function sleepOf_(o) {
  const dto = o.dailySleepDTO || o, v = k => num_(pick_(dto, k)), top = k => num_(pick_(o, k));
  const sec = v(['sleepTimeSeconds']); if (sec == null) return null;
  const sc = dto.sleepScores || {}, ov = sc.overall;
  return { sleep_time_seconds: sec, deep_sleep_seconds: v(['deepSleepSeconds']), light_sleep_seconds: v(['lightSleepSeconds']),
    rem_sleep_seconds: v(['remSleepSeconds']), awake_sleep_seconds: v(['awakeSleepSeconds']),
    average_hr_sleep: v(['averageHrSleep', 'avgSleepHR', 'avgHeartRate']), resting_heart_rate: top(['restingHeartRate']),
    average_respiration: v(['averageRespirationValue']), avg_sleep_stress: v(['avgSleepStress']),
    body_battery_change: top(['bodyBatteryChange']), avg_overnight_hrv: top(['avgOvernightHrv']),
    sleep_score_overall: num_(ov && typeof ov === 'object' ? ov.value : ov) ?? v(['overallSleepScore', 'sleepScore']),
    sleep_score_feedback: pick_(dto, ['sleepScoreFeedback']), sleep_score_insight: pick_(dto, ['sleepScoreInsight']),
    sleep_end_gmt: num_(pick_(dto, ['sleepEndTimestampGMT'])),
    // I-003: místní čas usnutí a probuzení (Garmin posílá ms „místního času jako UTC“) → minuty od půlnoci
    sleep_start_min: locMin_(pick_(dto, ['sleepStartTimestampLocal'])), sleep_end_min: locMin_(pick_(dto, ['sleepEndTimestampLocal'])) };
}
function locMin_(ms) { ms = num_(ms); if (ms == null) return null; const d = new Date(ms); return d.getUTCHours() * 60 + d.getUTCMinutes();
}
function hrvOf_(o) {
  const s = o.hrvSummary || o, b = s.baseline || {};
  const last = num_(s.lastNightAvg); if (last == null && num_(s.weeklyAvg) == null) return null;
  return { weekly_avg: num_(s.weeklyAvg), last_night_avg: last, last_night_5min_high: num_(s.lastNight5MinHigh), status: s.status || null,
    baseline_low: num_(b.lowUpper ?? s.baselineLowUpper), baseline_upper: num_(b.balancedUpper ?? s.baselineBalancedUpper) };
}
// Body Battery: denní souhrn má highest / lowest / most recent; když chybí, dopočte se z řady [čas GMT ms, úroveň]
function bbOf_(o) {
  const arr = o.bodyBatteryValuesArray || null;   // [[čas GMT ms, „MEASURED“, úroveň, verze]] nebo [[čas, úroveň]]
  const out = { charged: num_(pick_(o, ['charged', 'bodyBatteryChargedValue'])), drained: num_(pick_(o, ['drained', 'bodyBatteryDrainedValue'])) };
  // změna Body Battery ve spánku = událost SLEEP → bodyBatteryImpact (ověřeno 30.10.2026)
  const ev = (o.bodyBatteryActivityEvent || []).filter(e => e && e.eventType === 'SLEEP');
  if (ev.length) out.sleep_change = num_(ev[ev.length - 1].bodyBatteryImpact);
  if (Array.isArray(arr)) {
    const pts = arr.map(p => Array.isArray(p) ? [num_(p[0]), num_(p.length > 2 ? p[2] : p[1])] : [num_(p.timestamp || p.startTimestampGMT), num_(p.bodyBatteryLevel || p.level || p.value)]).filter(p => p[0] != null && p[1] != null);
    if (pts.length) { out.pts = pts; out.highest = Math.max.apply(null, pts.map(p => p[1])); out.lowest = Math.min.apply(null, pts.map(p => p[1])); out.most_recent = pts[pts.length - 1][1]; }
  }
  return out;
}
// aktivita do deníku vlivů (kompaktně): n název, k typ, h hodina začátku, m minuty, l zátěž, te aerobní efekt
function actMini_(a) {
  const st = String(a.startTimeLocal || ''), t = a.activityType || {};
  const o = { n: String(a.activityName || '').slice(0, 60), k: t.typeKey || null, h: st.length >= 13 ? +st.slice(11, 13) : null,
    m: a.duration != null ? Math.round(a.duration / 60) : null, l: a.activityTrainingLoad != null ? Math.round(a.activityTrainingLoad) : null,
    te: a.aerobicTrainingEffect != null ? Math.round(a.aerobicTrainingEffect * 10) / 10 : null };
  // běžecké a další údaje (záložka Trénink) — jen pole nejvyšší úrovně odpovědi (názvy Garmin Connect, víc variant), jen když existují, ať historie neroste
  const v = keys => { for (const k of keys) { const x = num_(a[k]); if (x != null) return x; } return null; };
  const put = (k, x, d) => { if (x != null && isFinite(x)) { const p = Math.pow(10, d || 0); o[k] = Math.round(x * p) / p; } };
  const dist = v(['distance']); if (dist > 0) put('km', dist / 1000, 2);
  put('s', v(['duration'])); put('mv', v(['movingDuration']));
  put('hr', v(['averageHR', 'averageHeartRate', 'avgHr'])); put('hrx', v(['maxHR', 'maxHeartRate', 'maxHr']));
  const sp = v(['averageSpeed', 'avgSpeed']); if (sp > 0) put('sp', sp, 3);
  put('el', v(['elevationGain', 'totalElevationGain']));
  put('cad', v(['averageRunningCadenceInStepsPerMinute', 'avgRunningCadenceInStepsPerMinute', 'averageRunCadence']));
  put('str', v(['avgStrideLength', 'averageStrideLength']));
  put('tea', v(['anaerobicTrainingEffect']), 1); put('vo2', v(['vO2MaxValue', 'vo2MaxValue']), 1);
  // kolo a trenažéry (záložka Trénink): výkon, kadence kola, záběry vesla — jen když Garmin pole vrátí
  put('pw', v(['avgPower', 'averagePower'])); put('pwx', v(['maxPower']));
  put('bcad', v(['averageBikingCadenceInRevPerMinute', 'avgBikingCadenceInRevPerMinute', 'averageBikeCadence']));
  put('spm', v(['averageStrokeCadence', 'avgStrokeCadence', 'avgStrokeRate']), 1); put('stk', v(['strokes', 'totalNumberOfStrokes', 'totalStrokes']));
  if (a.activityId != null) o.id = String(a.activityId).slice(0, 20);
  if (st.length >= 16) o.t = st.slice(11, 16);
  return o;
}
function actOf_(a) {
  if (!a) return {};
  const t = a.activityType || {};
  return { start_time_local: a.startTimeLocal || null, activity_name: a.activityName || null, activity_type: t.typeKey || t || null,
    duration_min: a.duration != null ? Math.round(a.duration / 6) / 10 : null, distance_km: a.distance != null ? Math.round(a.distance / 10) / 100 : null,
    avg_hr: num_(a.averageHR), training_load_value: num_(a.activityTrainingLoad) };
}

// ── historie na Disku ──
function histRead_() {
  const f = fileIn_(HIST_FILE);
  if (!f) return { v: 1, days: {} };
  try { const h = JSON.parse(f.getBlob().getDataAsString('UTF-8')); h.days = h.days || {}; return h; }
  catch (e) { throw new Error(HIST_FILE + ' nejde přečíst (' + e + ') — sync přerušen, soubor nepřepisuji'); }
}
function histPut_(h, date, part, obj) {
  if (!date || !obj) return;
  const d = h.days[date] || (h.days[date] = {});
  const cur = d[part] || {};
  Object.keys(obj).forEach(k => { if (obj[k] != null) cur[k] = obj[k]; });   // nová hodnota nikdy nepřepíše starou prázdnou
  d[part] = cur;
}

function syncTick_() {
  const p = props_(), now = Date.now(), h = +Utilities.formatDate(new Date(), 'Europe/Prague', 'H');
  if (!p.getProperty('GARMIN_API_KEY')) return;
  if (h < SYNC_HOURS_[0] || h > SYNC_HOURS_[1]) return;
  const last = Date.parse(p.getProperty('SYNC_AT') || '') || 0;
  if (now - last < SYNC_EVERY_MIN_ * 60e3 && !p.getProperty('BF_STATE')) return;
  syncGarmin_({});
}
function syncNow() { Logger.log(JSON.stringify(syncGarmin_({ manual: true }), null, 1)); }
function syncFull() { props_().deleteProperty('BF_DONE'); Logger.log(JSON.stringify(syncGarmin_({ manual: true }), null, 1)); }

function syncGarmin_(opt) {
  const p = props_(), lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Sync už běží' };
  const ctx = { t0: Date.now(), calls: 0, samples: p.getProperty('SAMPLES_DONE') ? null : {}, partial: false, errs: [] };
  try {
    if (!p.getProperty('GARMIN_API_KEY')) throw new Error('Chybí GARMIN_API_KEY ve Vlastnostech skriptu (Garmin Connect web → Nastavení → Personal API Key)');
    const cd = +(p.getProperty('GARMIN_COOLDOWN') || 0);
    if (cd > Date.now()) throw new Error('Pauza po HTTP 429 do ' + new Date(cd).toLocaleTimeString('cs-CZ'));
    const H = histRead_(), today = ymd_(new Date());
    // backfill (první běh / syncFull): po částech přes více běhů, stav v BF_STATE
    const bf = p.getProperty('BF_DONE') ? null : JSON.parse(p.getProperty('BF_STATE') || 'null') || { hrv: addDays_(today, -HRV_BACK_DAYS_), day: addDays_(today, -DAY_BACK_DAYS_) };
    // běžný sync: posledních RECENT_DAYS_ dní, ale když hodinky několik dní nesynchronizovaly, od posledního dne s daty (max. 28 dní zpět)
    const lastWith = part => { const ks = Object.keys(H.days).filter(k => H.days[k][part]).sort(); return ks.length ? ks[ks.length - 1] : null; };
    const recentFrom = part => { const l = lastWith(part), r = addDays_(today, -RECENT_DAYS_), m = addDays_(today, -28); return !l || l > r ? r : l < m ? m : l; };
    const fromH = bf ? bf.hrv : recentFrom('h'), fromD = bf ? bf.day : recentFrom('s');
    // krok s chybou nezastaví ostatní; vrací true jen při úspěchu (backfill se posune jen po úspěšném kroku)
    const step = (name, fn) => { if (Date.now() - ctx.t0 > RUN_BUDGET_MS_) { ctx.partial = true; return false; } try { fn(); return !ctx.partial; } catch (e) { if (e.stop) throw e; if (/HTTP 401|GARMIN_API_KEY/.test(e)) throw e; ctx.errs.push(name + ': ' + String(e.message || e).slice(0, 200)); return false; } };

    const okH = step('hrv', () => gpRange_(null, 'hrv', fromH, today, { path: (a, b) => '/hrv-service/hrv/daily/' + a + '/' + b }, ctx)
      .forEach(x => histPut_(H, dateOf_(x), 'h', hrvOf_(x))));
    if (bf && okH) bf.hrv = today;
    const okD = [];
    okD.push(step('souhrny', () => gpRange_('/usersummary-service/v2/dailysummaries', 'sum', fromD, today, { params: (a, b) => ({ startDate: a, endDate: b }) }, ctx)
      .forEach(x => histPut_(H, dateOf_(x), 'd', dailyOf_(x)))));
    okD.push(step('spánek', () => gpRange_('/sleep-service/sleep/dailySleepSummariesByDate', 'sleep', fromD, today, { params: (a, b) => ({ startDate: a, endDate: b }) }, ctx)
      .forEach(x => histPut_(H, dateOf_(x), 's', sleepOf_(x)))));
    // poslední noc podrobně (skóre spánku a fáze bývají v denním detailu úplnější)
    step('spánek dnes', () => [today, addDays_(today, -1)].forEach(dd => { const j = gpGet_('/sleep-service/sleep/dailySleep', { date: dd }, ctx); if (j) histPut_(H, dateOf_(j) || dd, 's', sleepOf_(j)); }));
    okD.push(step('body battery', () => gpRange_('/wellness-service/wellness/bodyBattery/reports/daily', 'bb', fromD, today, { params: (a, b) => ({ startDate: a, endDate: b }) }, ctx)
      .forEach(x => { const dd = dateOf_(x), b = bbOf_(x); if (!dd) return;
        const s = (H.days[dd] || {}).s || {}, d = (H.days[dd] || {}).d || {};
        let wake = null; if (b.pts && s.sleep_end_gmt) { const before = b.pts.filter(q => q[0] <= s.sleep_end_gmt); if (before.length) wake = before[before.length - 1][1]; }
        histPut_(H, dd, 'd', { body_battery_highest: d.body_battery_highest ?? b.highest, body_battery_lowest: d.body_battery_lowest ?? b.lowest,
          body_battery_most_recent: d.body_battery_most_recent ?? b.most_recent, body_battery_at_wake: d.body_battery_at_wake ?? wake, sleep_bb_change: b.sleep_change }); })));
    step('fitness věk', () => { const j = gpGet_('/fitnessage-service/fitnessage/v2/' + today, null, ctx); if (j) H.fit = { calendar_date: today, chronological_age: num_(pick_(j, ['chronologicalAge'])), fitness_age: num_(pick_(j, ['fitnessAge', 'achievableFitnessAge'])) }; });
    // aktivity za období (pro deník vlivů po dnech) — stránkování po 100, nejnovější první
    okD.push(step('aktivity', () => {
      const byDay = {}; let all = [];
      for (let pg = 0; pg < 10; pg++) {
        const j = listOf_(gpGet_('/activitylist-service/activities/search/activities', { start: pg * 100, limit: 100, startDate: fromD, endDate: today }, ctx)).filter(a => a && a.startTimeLocal);
        all = all.concat(j); if (j.length < 100) break;
      }
      all.forEach(a => { const dd = String(a.startTimeLocal).slice(0, 10); (byDay[dd] = byDay[dd] || []).push(actMini_(a)); });
      for (let dd = fromD; dd <= today; dd = addDays_(dd, 1)) { if (byDay[dd]) (H.days[dd] = H.days[dd] || {}).a = byDay[dd]; else if (H.days[dd]) delete H.days[dd].a; }
      if (all[0]) H.act = actOf_(all[0]);
      else if (!H.act) { const j = listOf_(gpGet_('/activitylist-service/activities/search/activities', { start: 0, limit: 1 }, ctx)); if (j[0]) H.act = actOf_(j[0]); }
    }));
    if (bf && okD.every(Boolean)) bf.day = today;

    // úklid a zápis
    const keepFrom = addDays_(today, -HIST_KEEP_DAYS_);
    Object.keys(H.days).forEach(k => { if (k < keepFrom) delete H.days[k]; });
    H.sync = { at: new Date().toISOString(), calls: ctx.calls, errs: ctx.errs, partial: ctx.partial };
    writeFile_(HIST_FILE, JSON.stringify(H), MimeType.PLAIN_TEXT);
    const out = buildData_(H);
    if (out.nights.length || out.hrv_history.length) writeFile_(DATA_FILE, JSON.stringify(out), MimeType.PLAIN_TEXT);
    // backfill hotový jen když obě části došly až do dneška; jinak pokračuje příští běh od uloženého místa
    if (bf) { if (bf.hrv === today && bf.day === today) { p.setProperty('BF_DONE', new Date().toISOString()); p.deleteProperty('BF_STATE'); } else p.setProperty('BF_STATE', JSON.stringify(bf)); }
    if (ctx.samples && Object.keys(ctx.samples).length) { writeFile_(SAMPLES_FILE, JSON.stringify({ at: new Date().toISOString(), samples: ctx.samples }, null, 1), MimeType.PLAIN_TEXT); p.setProperty('SAMPLES_DONE', new Date().toISOString()); }
    p.setProperty('SYNC_AT', H.sync.at);
    if (ctx.errs.length) p.setProperty('SYNC_ERR', H.sync.at + ' ' + ctx.errs.join(' | ').slice(0, 800)); else p.deleteProperty('SYNC_ERR');
    return { ok: true, calls: ctx.calls, days: Object.keys(H.days).length, nights: out.nights.length, partial: ctx.partial, backfill: !!bf, errs: ctx.errs };
  } catch (e) {
    const m = String(e && e.message || e);
    p.setProperty('SYNC_ERR', new Date().toISOString() + ' ' + m.slice(0, 800));
    return { ok: false, error: m, calls: ctx.calls };
  } finally { lock.releaseLock(); }
}

// Výstup pro stránku = stejný tvar jako local/garmin_data.py → load_data (stránka nepozná, odkud data jsou)
function buildData_(H) {
  const ds = Object.keys(H.days).sort(), last = part => { for (let i = ds.length - 1; i >= 0; i--) if (H.days[ds[i]][part]) return ds[i]; return null; };
  const lbl = d => +d.slice(8, 10) + '.' + +d.slice(5, 7) + '.';
  const dD = last('d'), dH = last('h'), dS = last('s');
  const daily = dD ? Object.assign({ calendar_date: dD }, H.days[dD].d) : {};
  if (dD && daily.avg_resting_heart_rate_7day == null) {   // v2 souhrny ho nemají → průměr klidové TF za 7 dní do dD
    const r7 = ds.filter(d => d <= dD && d > addDays_(dD, -7)).map(d => (H.days[d].d || {}).resting_heart_rate).filter(v => v != null);
    if (r7.length) daily.avg_resting_heart_rate_7day = Math.round(r7.reduce((a, b) => a + b, 0) / r7.length);
  }
  const hrv = dH ? Object.assign({ calendar_date: dH }, H.days[dH].h) : {};
  let sleep = {};
  if (dS) { const s = H.days[dS].s, sd = H.days[dS].d || {}; sleep = Object.assign({ calendar_date: dS }, s, { body_battery_change: s.body_battery_change ?? sd.sleep_bb_change ?? null, resting_heart_rate: s.resting_heart_rate ?? sd.resting_heart_rate ?? null, sleep_hours: s.sleep_time_seconds != null ? Math.round(s.sleep_time_seconds / 36) / 100 : null,
    deep_min: s.deep_sleep_seconds != null ? Math.round(s.deep_sleep_seconds / 60) : null, light_min: s.light_sleep_seconds != null ? Math.round(s.light_sleep_seconds / 60) : null,
    rem_min: s.rem_sleep_seconds != null ? Math.round(s.rem_sleep_seconds / 60) : null, awake_min: s.awake_sleep_seconds != null ? Math.round(s.awake_sleep_seconds / 60) : null }); }
  const from = addDays_(ymd_(new Date()), -NIGHTS_DAYS_);
  const nights = ds.filter(d => d >= from && H.days[d].s).map(d => { const x = H.days[d], s = x.s, dd = x.d || {}, h = x.h || {}, m = v => v != null ? Math.round(v / 60) : null;
    return { calendar_date: d, date: d, label: lbl(d), hours: s.sleep_time_seconds != null ? Math.round(s.sleep_time_seconds / 36) / 100 : null, score: s.sleep_score_overall ?? null,
      hr: s.resting_heart_rate ?? dd.resting_heart_rate ?? null, bb: dd.body_battery_at_wake ?? null, bb_change: s.body_battery_change ?? dd.sleep_bb_change ?? null, stress: s.avg_sleep_stress ?? null,
      resp: s.average_respiration ?? null, hrv: h.last_night_avg ?? s.avg_overnight_hrv ?? null, deep_min: m(s.deep_sleep_seconds), rem_min: m(s.rem_sleep_seconds),
      light_min: m(s.light_sleep_seconds), awake_min: m(s.awake_sleep_seconds),
      bt: s.sleep_start_min ?? null, wt: s.sleep_end_min ?? null }; });   // I-003: usnutí / probuzení v minutách od půlnoci (místní čas)
  const hrv_history = ds.filter(d => H.days[d].h && H.days[d].h.last_night_avg != null).map(d => { const h = H.days[d].h;
    return { date: d, label: lbl(d), hrv: h.last_night_avg, avg7: h.weekly_avg ?? null, status: h.status ?? null, baseline_low: h.baseline_low ?? null, baseline_upper: h.baseline_upper ?? null }; });
  return { v: 1, source: 'garmin-personal-api', exported_at: new Date().toISOString(), updated_at: Utilities.formatDate(new Date(), 'Europe/Prague', 'HH:mm:ss'),
    date: dD || dS || ymd_(new Date()), daily: daily, hrv: hrv, sleep_latest: sleep,
    readiness: {}, training_status: {},   // Personal API je nevrací (training readiness / status „not found“) — stránka připravenost odhadne sama
    fitness: H.fit || {}, nights: nights, hrv_history: hrv_history, last_activity: H.act || {},
    // kompaktní dny pro Trendy a Vlivy: d datum, hrv, sc skóre spánku, sh hodiny spánku, rhr klidová TF, bb BB při probuzení,
    // st průměrný stres dne, stp kroky, rs dýchání, kc spálené kcal celkem / ka aktivní (Garmin), a aktivity dne
    days: ds.filter(d => d >= addDays_(ymd_(new Date()), -DAY_BACK_DAYS_)).map(d => { const x = H.days[d], dd = x.d || {}, s = x.s || {}, h = x.h || {};
      return { d: d, hrv: h.last_night_avg ?? null, sc: s.sleep_score_overall ?? null, sh: s.sleep_time_seconds != null ? Math.round(s.sleep_time_seconds / 36) / 100 : null,
        rhr: dd.resting_heart_rate ?? null, bb: dd.body_battery_at_wake ?? null, st: dd.average_stress_level ?? null, stp: dd.total_steps ?? null,
        rs: dd.avg_waking_respiration ?? null, kc: dd.total_kilocalories ?? null, ka: dd.active_kilocalories ?? null, a: x.a || [] }; }) };
}

// ══ ✉ Nedělní souhrn týdne e-mailem (I-005, 22.11.2026; Pavel: „ať ten e-mail má strukturu a design, ikonky“) ══
// Neděle 18–22 h Praha, 1× týdně (WEEK_MAIL_DAY). Vypnout: Vlastnost WEEK_MAIL = off. Náhled kdykoli: weekMailTest v editoru.
// Čísla jen z garmin-data.json (stejná okna jako karta Krátce: 7 dní do posledního dne dat vs předchozích 7) + Vlivy, které stránka
// při otevření uloží do garmin_ui.vl (Apps Script je nepočítá — jedna logika jen na stránce). Orientační, žádná doporučení léčby.
const WEEK_M_ = [
  { k: 'hrv', l: 'HRV', ic: '💓', u: 'ms', b: 1, thr: 2, d: 0 }, { k: 'rhr', l: 'Klidová TF', ic: '❤️', u: 'bpm', b: -1, thr: 1.5, d: 1 },
  { k: 'sc', l: 'Skóre spánku', ic: '🌙', u: '', b: 1, thr: 3, d: 0 }, { k: 'sh', l: 'Délka spánku', ic: '🛏️', u: 'h', b: 1, thr: 0.33, d: 1 },
  { k: 'bb', l: 'Body Battery ráno', ic: '🔋', u: '', b: 1, thr: 5, d: 0 }, { k: 'st', l: 'Stres', ic: '🌀', u: '', b: -1, thr: 3, d: 0 },
  { k: 'stp', l: 'Kroky / den', ic: '👣', u: '', b: 1, thr: 800, d: 0 },
];
function wmEsc_(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function wmD_(s) { return +s.slice(8, 10) + '. ' + +s.slice(5, 7) + '.'; }
function wmNum_(v, d) { if (v == null || !isFinite(v)) return '–'; const t = (+v).toFixed(d || 0).split('.'); return t[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (t[1] && +t[1] ? ',' + t[1] : ''); }
function wmHm_(h) { if (h == null) return '–'; const m = Math.round(h * 60); return Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' min'; }
function weekMailBuild_(data, ui) {
  const ref = data.date, by = {}; (data.days || []).forEach(x => { by[x.d] = x; });
  const win = (k, from) => { const v = []; for (let i = from; i < from + 7; i++) { const x = by[addDays_(ref, -i)]; if (x && x[k] != null && isFinite(x[k])) v.push(+x[k]); } return v; };
  const avg = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
  const C = { g: '#1f9d55', r: '#d64545', n: '#8a8f98', t: '#1c1f24', t2: '#5b616b', bd: '#e6e8eb', bg: '#f6f7f9', ac: '#2f6fed' };
  const rows = [], up = [], down = [];
  WEEK_M_.forEach(m => {
    const a = win(m.k, 0), p = win(m.k, 7), now = a.length >= 4 ? avg(a) : null, prev = p.length >= 4 ? avg(p) : null;
    if (now == null) return;
    const diff = prev != null ? now - prev : null, big = diff != null && Math.abs(diff) >= m.thr, good = big && diff * m.b > 0;
    if (big) (good ? up : down).push(m.l);
    const fv = m.k === 'sh' ? wmHm_(now) : wmNum_(now, m.d) + (m.u ? ' ' + m.u : '');
    const fd = diff == null ? 'bez srovnání' : m.k === 'sh' ? (diff >= 0 ? '+' : '−') + Math.round(Math.abs(diff) * 60) + ' min' : (wmNum_(Math.abs(diff), m.d) === '0' ? '±' : diff >= 0 ? '+' : '−') + wmNum_(Math.abs(diff), m.d) + (m.u ? ' ' + m.u : '');
    const arrow = !big ? '■' : diff > 0 ? '▲' : '▼', col = !big ? C.n : good ? C.g : C.r;
    rows.push(`<tr><td style="padding:8px 6px;border-bottom:1px solid ${C.bd}">${m.ic}&nbsp; ${wmEsc_(m.l)}</td><td style="padding:8px 6px;border-bottom:1px solid ${C.bd};text-align:right;font-weight:600;white-space:nowrap">${wmEsc_(fv)}</td>`
      + `<td style="padding:8px 6px;border-bottom:1px solid ${C.bd};text-align:right;color:${col};white-space:nowrap">${arrow} ${wmEsc_(fd)}</td></tr>`);
  });
  // noci za týden: nejlepší / nejhorší podle skóre
  const from = addDays_(ref, -6), nights = (data.nights || []).filter(n => n.date >= from && n.date <= ref && n.score != null).sort((a, b) => b.score - a.score);
  const nl = n => `<b>${wmD_(n.date)}</b> — skóre ${n.score}${n.hours != null ? ', ' + wmEsc_(wmHm_(n.hours)) : ''}${n.hrv != null ? ', HRV ' + n.hrv + ' ms' : ''}`;
  // trénink: aktivity týdne vs minulého (minuty, zátěž Garmin)
  const actW = from0 => { let n = 0, min = 0, load = 0, days = 0; for (let i = from0; i < from0 + 7; i++) { const x = by[addDays_(ref, -i)]; const a = (x && x.a) || []; if (a.length) days++; a.forEach(z => { n++; min += z.m || 0; load += z.l || 0; }); } return { n, min, load: Math.round(load), days }; };
  const aw = actW(0), ap = actW(7), runKm = (() => { let km = 0; for (let i = 0; i < 7; i++) { const x = by[addDays_(ref, -i)]; ((x && x.a) || []).forEach(z => { if (/run/i.test(z.k || '')) km += z.km || 0; }); } return km; })();
  // Vlivy ze stránky (garmin_ui.vl): jen průkazné, uložené při posledním otevření
  const vl = ui && ui.vl && Array.isArray(ui.vl.r) ? ui.vl : null;
  const sec = (ic, t, body) => `<tr><td style="padding:18px 20px 4px"><div style="font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:${C.t2};font-weight:600">${ic}&nbsp; ${wmEsc_(t)}</div>${body}</td></tr>`;
  const p_ = t => `<p style="margin:8px 0;font-size:15px;line-height:1.5;color:${C.t}">${t}</p>`;
  const range = wmD_(addDays_(ref, -6)) + ' – ' + wmD_(ref) + ' ' + ref.slice(0, 4);
  const sum = up.length || down.length ? (up.length ? '▲ ' + up.join(', ') : '') + (up.length && down.length ? ' · ' : '') + (down.length ? '▼ ' + down.join(', ') : '') : 'Stabilní týden';
  const html = `<div style="background:${C.bg};padding:16px 8px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">`
    + `<table role="presentation" cellspacing="0" cellpadding="0" style="max-width:560px;width:100%;margin:0 auto;background:#fff;border:1px solid ${C.bd};border-radius:12px;border-collapse:separate">`
    + `<tr><td style="padding:20px 20px 8px;border-bottom:3px solid ${C.ac}"><div style="font-size:12px;color:${C.t2};text-transform:uppercase;letter-spacing:.08em">Garmin Health · týden</div>`
    + `<div style="font-size:22px;font-weight:700;color:${C.t};margin-top:2px">📅 ${wmEsc_(range)}</div><div style="font-size:14px;color:${C.t2};margin-top:6px">${wmEsc_(sum)} (proti předchozímu týdnu)</div></td></tr>`
    + sec('📊', 'Týden v číslech', rows.length ? `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;font-size:15px;color:${C.t};margin-top:6px">${rows.join('')}</table>`
      + `<div style="font-size:12px;color:${C.n};margin-top:6px">Ø 7 dní · ▲▼ změna proti předchozím 7 dnům (zelená lepší, červená horší, ■ beze změny)</div>` : p_('Za tento týden je málo dat.'))
    + sec('🌙', 'Noci', nights.length ? p_('⭐ Nejlepší: ' + nl(nights[0])) + (nights.length > 1 ? p_('⚠️ Nejhorší: ' + nl(nights[nights.length - 1])) : '') : p_('Žádná noc se skóre.'))
    + sec('🏃', 'Trénink', p_(`<b>${aw.n}</b> aktivit · <b>${wmNum_(aw.min / 60, 1)} h</b> · zátěž <b>${aw.load}</b>${runKm ? ' · běh <b>' + wmNum_(runKm, 1) + ' km</b>' : ''}`)
      + p_(`<span style="color:${C.t2}">Minulý týden ${ap.n} aktivit, ${wmNum_(ap.min / 60, 1)} h, zátěž ${ap.load}. Dny bez aktivity: ${7 - aw.days}.</span>`))
    + sec('🔍', 'Vlivy na HRV', vl && vl.r.length ? vl.r.slice(0, 3).map(r => p_(`<span style="color:${r.g ? C.g : C.r}">${r.g ? '▲' : '▼'}</span> <b>${wmEsc_(r.l)}</b> — další ráno v průměru ${(r.e >= 0 ? '+' : '−') + wmNum_(Math.abs(r.e), 1)} ms (${r.n}× s faktorem)`)).join('')
      + `<div style="font-size:12px;color:${C.n}">Průkazné souvislosti ze stránky (spočítané ${wmEsc_(wmD_(vl.at))}) — souvislost, ne důkaz příčiny.</div>`
      : p_(vl ? 'Zatím žádný průkazný vliv — potřebuje to víc dní deníku.' : 'Vlivy se doplní, až otevřeš stránku Garmin Health.'))
    + `<tr><td style="padding:16px 20px 20px;font-size:12px;color:${C.n}">Orientační přehled z hodinek Garmin, ne lékařské doporučení. Vypnout: Vlastnost skriptu WEEK_MAIL = off.</td></tr></table></div>`;
  const text = 'Garmin Health · týden ' + range + '\n' + sum + '\n\nPodrobnosti v HTML verzi e-mailu nebo na stránce Garmin Health.';
  return { subject: 'Garmin Health · týden ' + range + ' — ' + sum, html, text, rows: rows.length, nights: nights.length, act: aw, vl: !!(vl && vl.r.length) };
}
function weekMailWatch_(now, force) {
  now = now || new Date();
  const p = props_(); if ((p.getProperty('WEEK_MAIL') || '').toLowerCase() === 'off' && !force) return null;
  const day = ymd_(now), h = +Utilities.formatDate(now, 'Europe/Prague', 'H');
  if (!force && (new Date(day + 'T12:00:00Z').getUTCDay() !== 0 || h < 18 || h > 22 || p.getProperty('WEEK_MAIL_DAY') === day)) return null;
  const d = dataRead_(); if (!d.ok) throw new Error('weekMail: ' + d.error);
  let ui = {}; try { ui = JSON.parse(settingsRead_().garmin_ui || '{}') || {}; } catch (e) {}
  const m = weekMailBuild_(d.data, ui);
  MailApp.sendEmail({ to: p.getProperty('ALERT_EMAIL') || Session.getEffectiveUser().getEmail(), subject: m.subject, body: m.text, htmlBody: m.html, name: 'Garmin Health' });
  if (!force) p.setProperty('WEEK_MAIL_DAY', day);
  p.deleteProperty('WEEK_MAIL_ERR');
  return m;
}
// Náhled v editoru: pošle souhrn hned (bez ohledu na den a WEEK_MAIL)
function weekMailTest() { const m = weekMailWatch_(new Date(), true); Logger.log(m ? m.subject : 'neodesláno'); }

// Připomínka vypršení klíče: od 30 dní předem 1× týdně e-mail (datum vypršení zadává Pavel do GARMIN_KEY_EXP)
function keyExpWatch_() {
  const p = props_(), exp = p.getProperty('GARMIN_KEY_EXP'); if (!exp || !isYmd_(exp)) return;
  const left = Math.round((Date.parse(exp + 'T00:00:00Z') - Date.now()) / 864e5);
  if (left > 30) return;
  const wk = Utilities.formatDate(new Date(), 'Europe/Prague', 'YYYY-ww');
  if (p.getProperty('KEYEXP_MAIL_WK') === wk) return;
  MailApp.sendEmail(p.getProperty('ALERT_EMAIL') || Session.getEffectiveUser().getEmail(), 'Garmin Health: klíč Personal API vyprší ' + (left > 0 ? 'za ' + left + ' dní' : 'už vypršel'),
    'Klíč Garmin Personal API ' + (left > 0 ? 'vyprší ' + exp : 'vypršel ' + exp) + '.\n1) Garmin Connect (web) → Nastavení → Personal API Key → Create Key (platnost 1 rok)\n2) Apps Script „Garmin Health“ → Nastavení projektu → Vlastnosti skriptu: GARMIN_API_KEY = nový klíč, GARMIN_KEY_EXP = nové datum vypršení\n3) Starý klíč v Garmin Connect zruš.');
  p.setProperty('KEYEXP_MAIL_WK', wk);
}

// Ověření v editoru: token + jeden dotaz na každý endpoint za včerejšek, do protokolu klíče odpovědí, vzorky na Disk
function testGarmin() {
  const ctx = { t0: Date.now(), calls: 0, samples: {}, partial: false };
  try { gpToken_(true); Logger.log('✓ Token Personal API OK'); } catch (e) { Logger.log('✖ ' + e); return; }
  const y = addDays_(ymd_(new Date()), -1), w = addDays_(y, -6);
  [['HRV', '/hrv-service/hrv/daily/' + w + '/' + y, null], ['souhrny', '/usersummary-service/v2/dailysummaries', { startDate: w, endDate: y }],
   ['spánek (rozsah)', '/sleep-service/sleep/dailySleepSummariesByDate', { startDate: w, endDate: y }], ['spánek (den)', '/sleep-service/sleep/dailySleep', { date: y }],
   ['body battery', '/wellness-service/wellness/bodyBattery/reports/daily', { startDate: w, endDate: y }], ['fitness věk', '/fitnessage-service/fitnessage/v2/' + y, null],
   ['aktivity', '/activitylist-service/activities/search/activities', { start: 0, limit: 1 }]].forEach(t => {
    try { const j = gpGet_(t[1], t[2], ctx); const l = listOf_(j); Logger.log('✓ %s: %s záznamů, 1. datum %s, klíče: %s', t[0], j == null ? 0 : l.length, l[0] ? dateOf_(l[0]) : '—', l[0] && typeof l[0] === 'object' ? Object.keys(l[0]).slice(0, 25).join(', ') : '—'); }
    catch (e) { Logger.log('✖ %s: %s', t[0], e.message || e); }
  });
  writeFile_(SAMPLES_FILE, JSON.stringify({ at: new Date().toISOString(), samples: ctx.samples }, null, 1), MimeType.PLAIN_TEXT);
  Logger.log('Vzorky odpovědí: Garmin Data/%s (%s volání)', SAMPLES_FILE, ctx.calls);
}

// Diagnostika (v editoru): každý endpoint s několika daty → HTTP kód, délka a začátek odpovědi do protokolu.
// Slouží k ověření, co Personal API skutečně vrací (prázdné odpovědi u HRV / spánku / souhrnů při prvním testu 30.10.2026).
function diagGarmin() {
  let tok; try { tok = gpToken_(true); Logger.log('✓ token'); } catch (e) { Logger.log('✖ ' + e); return; }
  const t = ymd_(new Date()), d1 = addDays_(t, -1), d2 = addDays_(t, -2), d7 = addDays_(t, -7), d30 = addDays_(t, -30);
  const probes = [
    ['profil', '/userprofile-service/userprofile/settings'],
    ['HRV den dnes', '/hrv-service/hrv/' + t], ['HRV den včera', '/hrv-service/hrv/' + d1], ['HRV den -30', '/hrv-service/hrv/' + d30],
    ['HRV rozsah 7 d', '/hrv-service/hrv/daily/' + d7 + '/' + t],
    ['spánek den dnes', '/sleep-service/sleep/dailySleep?date=' + t], ['spánek den -2', '/sleep-service/sleep/dailySleep?date=' + d2],
    ['spánek den -30', '/sleep-service/sleep/dailySleep?date=' + d30],
    ['spánek rozsah 7 d', '/sleep-service/sleep/dailySleepSummariesByDate?startDate=' + d7 + '&endDate=' + t],
    ['souhrny 7 d', '/usersummary-service/v2/dailysummaries?startDate=' + d7 + '&endDate=' + t],
    ['souhrny 1 d', '/usersummary-service/v2/dailysummaries?startDate=' + d1 + '&endDate=' + d1],
    ['stres 7 d', '/usersummary-service/stats/stress/daily/' + d7 + '/' + t],
    ['kroky 7 d', '/usersummary-service/stats/steps/daily/' + d7 + '/' + t],
    ['TF den včera', '/wellness-service/wellness/dailyHeartRate?date=' + d1],
    ['SpO2 včera', '/wellness-service/wellness/daily/spo2acclimation/' + d1],
    ['wellness aktivity 7 d', '/wellnessactivity-service/activity/summary/range/' + d7 + '/' + t],
  ];
  probes.forEach(p => {
    try {
      const r = UrlFetchApp.fetch(GP_BASE_ + p[1], { headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' }, muteHttpExceptions: true });
      const s = r.getContentText('UTF-8') || '';
      // jen tvar odpovědi: čísla nahrazena #, ať v protokolu nejsou zdravotní hodnoty
      Logger.log('%s → HTTP %s, %s znaků: %s', p[0], r.getResponseCode(), s.length, s.replace(/-?\d+(\.\d+)?/g, '#').replace(/"(fullName|displayName|ownerFullName|ownerDisplayName|userName|emailAddress)":"[^"]*"/g, '"$1":"…"').slice(0, 300));
    } catch (e) { Logger.log('%s → výjimka %s', p[0], e); }
  });
}
