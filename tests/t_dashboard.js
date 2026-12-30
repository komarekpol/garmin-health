// Test dashboardu bez osobních dat (Playwright + Chromium).
//   node tests/t_dashboard.js   (cloudová data = výstup Apps Scriptu z tests/t_gas_sync.js; spustí ho sám, když chybí)
// A) cloud: stránka projde stejným wrapScripts_ jako v Apps Scriptu (načtený z apps-script/garmin-apps-script.gs),
//    google.script.run je model (ghGet / ghSync / ghSet / ghJournalSet / ghJournalCfg) se záznamem volání.
// B) lokálně: file:// + skutečný garmin_server.py nad syntetickou DB (deník a prahy do souborů).
// Data pro Vlivy: do ukázky se vloží známý vliv (po dni s alkoholem HRV −8 ms) a test ověří, že ho analýza najde.
// CDN knihovny z node_modules (bez sítě), fonty se zahodí. Snímky stránek do tests/out/.
const fs = require('fs'), path = require('path'), vm = require('vm'), os = require('os'), cp = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..'), OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const SAMPLE = path.join(OUT, 'sample-api.json');
// vzorek se váže na dnešní datum → starší než dnešek se vygeneruje znovu (jinak testy po půlnoci selžou)
if (!fs.existsSync(SAMPLE) || fs.statSync(SAMPLE).mtime.toDateString() !== new Date().toDateString()) cp.execFileSync('node', [path.join(__dirname, 't_gas_sync.js')], { stdio: 'inherit' });
const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
const html = fs.readFileSync(path.join(ROOT, 'garmin-dashboard.html'), 'utf8');

// známý vliv: každý 4. den z posledních 120 alkohol (2 skl.) → HRV dalšího rána −8 ms; každý 5. den hořčík bez vlivu
const add = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const journal = { v: 1, days: {}, cfg: { sup: [{ id: 'mg', l: 'Hořčík' }], tags: [{ id: 'masaz', l: 'Masáž' }], goal: { k: 2400, p: 130 } },
  food: { ovesna_kase: { l: 'Ovesná kaše', por: 300, porL: 'miska', k: 110, p: 4.5, f: 2.8, c: 16, src: 'https://www.kaloricketabulky.cz/' },
    kure_ryze: { l: 'Kuře s rýží', por: 400, porL: 'talíř', k: 150, p: 12, f: 3, c: 18 }, pivo: { l: 'Pivo 10°', por: 500, porL: 'půllitr', k: 37, p: 0.3, f: 0, c: 3.1 } } };
const byD = {}; sample.days.forEach(x => { byD[x.d] = x; });
sample.days.slice(-121, -1).forEach((x, i) => {
  const j = { t: {}, sup: [], m: [] };
  if (i % 4 === 0) { j.t.alk = 2; const n = byD[add(x.d, 1)]; if (n && n.hrv != null) n.hrv -= 8; }
  if (i % 5 === 0) j.sup.push('mg');
  if (i % 3 === 0) j.m.push({ s: 've', h: '19:00', w: 'večeře' });
  // posledních 60 dní jídlo z databáze (kaše + oběd, ve dny s alkoholem i pivo pozdě večer) a váha
  if (i >= 60) { j.m.push({ s: 'sn', h: '07:00', w: '', it: [{ f: 'ovesna_kase', g: 300 }] }, { s: 'ob', h: '12:30', w: '', it: [{ f: 'kure_ryze', g: 400 + (i % 3) * 100 }] });
    if (j.t.alk) j.m.push({ s: 've', h: '21:00', w: '', it: [{ f: 'pivo', g: 1000 }] }); if (i % 2 === 0) { j.kg = 82 - (i - 60) * 0.02; j.bf = 17 + (i % 5) * 0.3; } }
  j.n = 'den ' + i; journal.days[x.d] = j;
});

const gsCtx = {}; vm.createContext(gsCtx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'apps-script/garmin-apps-script.gs'), 'utf8'), gsCtx);
const LIB = { 'chart.umd.js': 'node_modules/chart.js/dist/chart.umd.js' };
async function routes(ctx) {
  await ctx.route(/cdnjs\.cloudflare\.com/, r => { const f = Object.keys(LIB).find(k => r.request().url().endsWith(k)); return f ? r.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(path.join(ROOT, LIB[f])) }) : r.abort(); });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
}
let fails = 0;
const ok = (name, cond, info) => { console.log((cond ? 'OK   ' : 'FAIL ') + name + (cond || info == null ? '' : ' — ' + info)); if (!cond) fails++; };
const watch = page => { const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|net::/.test(m.text())) errs.push(m.text()); }); return errs; };
const PAGES = ['dnes', 'trendy', 'denik', 'jidlo', 'beh', 'zdravi', 'vlivy', 'inov', 'nast'];
// Zdraví: vymyšlená data (žádné osobní údaje v repu) — tvar jako garmin-zdravi.json + novinky z Apps Scriptu
const ZDRAVI_T = { at: '2026-11-09', cll: { dg: '2025-01-10', stadium: 'Binet A', zaver: 'Test – sledování.', kontrola: { d: '2030-01-01', co: 'KO' },
  prog: [{ l: 'Uzliny / slezina', v: 'drobné', k: 'ok' }, { l: 'TP53', v: 'bez mutace', k: 'good' }], otazky: ['Otázka A', 'Otázka B'],
  labs: [{ d: '2025-01-10', src: 'T', wbc: 15, alc: 10, hb: 140, plt: 200 }, { d: '2025-07-10', wbc: 16, alc: 11, neu: 3, hb: 141, plt: 210 }, { d: '2026-01-10', wbc: 18, alc: 12.5, hb: 142, plt: 220 }, { d: '2026-07-10', wbc: 20, alc: 15, hb: 145, plt: 230, crea: 100, alt: 0.4 }] },
  nov: [{ d: '2026-08-01', t: 'Novinka A', co: 'obsah', proMe: 'pro tebe', lvl: 'silne', url: 'https://example.org' }, { d: '2026-09-01', t: 'Novinka B', co: 'obsah', lvl: 'info' }],
  imun: { rutina: [{ h: '6:00', co: 'Voda', proc: 'hydratace', lvl: 'doporuc' }, { h: 'večer', co: 'Spánek ≥ 7 h', proc: 'studie', lvl: 'stredni' }] } };

async function cloud(browser, opt) {
  const settings = { garmin_thresholds: JSON.stringify({ hrv_ok: { val: 31 } }) };
  const reply = Object.assign({ ok: true, data: sample, settings, journal, zdravi: ZDRAVI_T, at: sample.exported_at, ageH: 2.5, stale: false }, opt.reply || {});
  const inj = '<script>window.__GH_CLOUD__=' + JSON.stringify({ key: 'testkey', build: { sha: 'abc1234', src: 'github' } }) + ';</script>'
    + '<script>window.__CALLS__=[];window.__REPLY__=' + JSON.stringify(reply).replace(/</g, '\\u003c') + ';'
    + 'window.google={script:{run:(function mk(ok,fail){return new Proxy({},{get:(t,k)=>k==="withSuccessHandler"?(f=>mk(f,fail)):k==="withFailureHandler"?(f=>mk(ok,f)):'
    + '(...a)=>setTimeout(()=>{window.__CALLS__.push([k].concat(a));if(k==="ghGet")ok(JSON.stringify(window.__REPLY__));else if(k==="ghSync")ok(JSON.stringify(Object.assign({},window.__REPLY__,{sync:{ok:true,calls:7,errs:[]}})));'
    + 'else if(k==="ghJournalSet"&&window.__CONFLICT__)ok(JSON.stringify({ok:false,conflict:true,day:window.__CONFLICT__}));'
    + 'else if(k==="ghFoodSet")ok(JSON.stringify({ok:true,food:a[2]==null?null:JSON.parse(a[2])}));'
    + 'else if(k==="ghSet"||k==="ghJournalSet"||k==="ghJournalCfg")ok(JSON.stringify({ok:true}));else fail(new Error("?"+k));},20)})})()}};</script>';
  const page_ = gsCtx.wrapScripts_(html).replace(/<head[^>]*>/i, m => m + inj);
  const ctx = await browser.newContext({ viewport: opt.vp || { width: 1400, height: 1000 } });
  await routes(ctx);
  const page = await ctx.newPage(), errs = watch(page);
  await page.setContent(page_, { waitUntil: 'load' });
  await page.waitForTimeout(700);
  return { ctx, page, errs };
}
const calls = (page, k) => page.evaluate(k => window.__CALLS__.filter(c => c[0] === k), k);
const go = async (page, p) => { await page.evaluate(p => go(p), p); await page.waitForTimeout(250); };
const txt = (page, sel) => page.$eval(sel, e => e.innerText);

(async () => {
  const exe = process.env.CHROME_PATH || (fs.existsSync('/opt/pw-browsers/chromium-1243/chrome-linux64/chrome') ? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' : undefined);
  const browser = await chromium.launch(exe ? { executablePath: exe } : {});
  try {
    ok('garmin-dashboard.html odpovídá src/ (tools/build.py)', cp.spawnSync('python3', [path.join(ROOT, 'tools/build.py'), '--check']).status === 0);
    // ── A) cloud, desktop ──
    {
      const { ctx, page, errs } = await cloud(browser, {});
      ok('desktop: boční panel viditelný, spodní lišta skrytá', await page.$eval('#sidenav', e => getComputedStyle(e).display !== 'none') && await page.$eval('#bnav', e => getComputedStyle(e).display === 'none'));
      const dn = await txt(page, '#p-dnes');
      ok('Dnes: připravenost (odhad) s číslem', /PŘIPRAVENOST \(ODHAD\)/i.test(dn) && /\d+\s*ze 100/.test(dn), dn.slice(0, 200));
      ok('Dnes: 6 KPI dlaždic', (await page.$$('#p-dnes .kpi')).length === 6);
      ok('Dnes: práh z Disku (HRV normál 31) ovlivní upozornění', /HRV (nízká|kritická|v normálu)/.test(dn));
      ok('Dnes: minigrafy', (await page.$$('#p-dnes .spark')).length >= 4);
      ok('Dnes: 6 budíků', (await page.$$('#p-dnes .gauge')).length === 6);
      const br = await page.$$eval('#p-dnes .brief .br', e => e.map(x => x.innerText));
      ok('Dnes: Krátce — aspoň 1 řádek, bez NaN / undefined', br.length >= 1 && !br.some(t => /NaN|undefined/.test(t)), br.join(' | '));
      ok('Dnes: co ovlivňuje HRV — najde alkohol', /Alkohol/.test(await txt(page, '#p-dnes')), (await txt(page, '#p-dnes')).slice(-400));
      ok('hlavička: čas syncu', /sync .* · před [23] h/.test(await txt(page, '#age')), await txt(page, '#age'));
      await page.screenshot({ path: path.join(OUT, 'd-dnes.png'), fullPage: true });
      // rychlý štítek z Dnes → ghJournalSet
      await page.click('#quick [data-t="kava_pozde"]'); await page.waitForTimeout(900);
      let js = await calls(page, 'ghJournalSet');
      const today = await page.evaluate(() => TODAY());
      ok('Dnes: rychlý štítek uloží deník (ghJournalSet)', js.length === 1 && js[0][2] === today && JSON.parse(js[0][3]).t.kava_pozde === 1, JSON.stringify(js).slice(0, 200));
      // VČERA: štítek ze sekce Včera se zapíše na včerejší datum
      const yday = await page.evaluate(() => addD(TODAY(), -1));
      ok('Dnes: sekce Včera a Dnes s datem', /Včera/.test(await txt(page, '#p-dnes .qday')) && (await page.$$('#p-dnes .qday')).length === 2 && await page.$('#quick-y [data-t="pozde_spat"]') !== null && await page.$('#quick [data-t="pozde_spat"]') === null);
      await page.click('#quick-y [data-t="pozde_spat"]'); await page.waitForTimeout(900);
      const jy2 = (await calls(page, 'ghJournalSet')).pop();
      ok('Dnes: štítek ve Včera se uloží na včerejšek', jy2 && jy2[2] === yday && JSON.parse(jy2[3]).t.pozde_spat === 1, JSON.stringify(jy2).slice(0, 200));
      await page.click('#quick-y [data-t="pozde_spat"]'); await page.waitForTimeout(900);
      // souběh: mezitím přišel záznam z chatu → stránka převezme stav serveru, nic nepřepíše
      await page.evaluate(() => { window.__CONFLICT__ = { t: { alk: 1, kava_pozde: 1 }, m: [{ s: 'ob', h: '12:30', w: 'z chatu' }], src: 'chat', at: '2026-10-30T15:00:00.000Z' }; });
      await page.click('#quick [data-t="stres"]'); await page.waitForTimeout(900);
      const jc = await page.evaluate(() => JR.days[TODAY()]);
      ok('Dnes: souběh se záznamem z chatu → převezme stav serveru + hláška', jc && jc.src === 'chat' && jc.t.alk === 1 && !jc.t.stres && /mezitím změnil/.test(await txt(page, '#jst')), JSON.stringify(jc) + ' ' + await txt(page, '#jst'));
      await page.evaluate(() => { window.__CONFLICT__ = null; });
      await page.click('#quick [data-t="stres"]'); await page.waitForTimeout(900);
      const jl = (await calls(page, 'ghJournalSet')).pop();
      ok('Dnes: po převzetí další změna odejde s at serveru', JSON.parse(jl[3]).at === '2026-10-30T15:00:00.000Z' && JSON.parse(jl[3]).t.stres === 1 && JSON.parse(jl[3]).m[0].w === 'z chatu');
      // I-002 Regenerace za týden: karta se stavem a čísly bez NaN
      const rc = await page.evaluate(() => recovOf());
      ok('Dnes: I-002 Regenerace za týden (stav + normál HRV)', rc && ['good', 'ok', 'amber', 'crit'].includes(rc.k) && rc.lo < rc.hi && /Regenerace za týden/.test(await txt(page, '#p-dnes')) && !/NaN/.test(await txt(page, '#p-dnes .recov')), JSON.stringify(rc));
      // I-009 spánkový dluh, I-010 signál nemoci, I-003 okno usínání
      const db = await page.evaluate(() => debtOf());
      ok('Dnes: I-009 Spánkový dluh (číslo, potřeba 7–9 h, karta bez NaN)', db && db.d >= 0 && db.need.h >= 7 && db.need.h <= 9 && /Spánkový dluh/.test(await txt(page, '#p-dnes')) && !/NaN/.test(await txt(page, '#p-dnes .debt')), JSON.stringify(db));
      ok('I-009: noci po 5 h → dluh roste a je vysoký; potřeba z Nastavení', await page.evaluate(() => { const ref = DATA.date, keep = {}; for (let i = 0; i < 14; i++) { const x = BYD[addD(ref, -i)]; if (x) { keep[x.d] = x.sh; x.sh = 5; } } const r = debtOf(), v0 = T.sleep_need.val; T.sleep_need.val = 9; const r9 = debtOf(); T.sleep_need.val = v0; Object.keys(keep).forEach(d => { BYD[d].sh = keep[d]; }); return r && r.d > 10 && r.k === 'crit' && r9.need.h === 9 && !r9.need.auto && r9.d > r.d; }));
      ok('I-010: běžná data → žádný signál nemoci', await page.evaluate(() => illOf() === null && !/známky zátěže/.test(document.querySelector('#p-dnes').textContent)));
      ok('I-010: TF +6, HRV −30 %, dýchání +2 → výrazné známky v Dnes hlídat', await page.evaluate(() => { const x = BYD[DATA.date], k = { rhr: x.rhr, hrv: x.hrv, rsN: x.rsN, rs: x.rs }; const b = k => { const v = []; for (let i = 1; i <= 30; i++) { const y = BYD[addD(DATA.date, -i)]; if (y && num(y[k]) != null) v.push(num(y[k])); } return avg(v); };
        x.rhr = b('rhr') + 6; x.hrv = b('hrv') * 0.6; if (x.rsN != null) x.rsN = b('rsN') + 2; else x.rs = b('rs') + 2; const r = illOf(), al = alertsOf(); Object.assign(x, k); return r && r.lvl === 'crit' && r.devs.length === 3 && al[0].t === 'crit' && /známky zátěže/.test(al[0].h); }));
      const bd = await page.evaluate(() => bedOf());
      ok('Dnes: I-003 Ideální čas usínání (okno 22:30–23:30 z nocí s bt)', bd && bd.n >= 14 && bd.lo >= 1350 && bd.hi <= 1410 && bd.lo < bd.hi && /Ideální čas usínání/.test(await txt(page, '#p-dnes')) && !/NaN/.test(await txt(page, '#p-dnes .bed')), JSON.stringify(bd));
      ok('I-025: potřeba spánku dnes = základ + trénink (≥ 1,5× obvyklé zátěže +30 min, lehký den 0) + splátka dluhu (≤ 45), celkem ≤ +75 min; řádek v kartě usínání', await page.evaluate(() => { const t = TODAY(), x = BYD[t] || (BYD[t] = { d: t }), old = x.a, b = []; for (let i = 1; i <= 28; i++) { const y = BYD[addD(t, -i)], l = y && y.a ? y.a.reduce((q, a) => q + (+a.l || 0), 0) : 0; if (l > 0) b.push(l); } const base = b.length >= 4 ? b.reduce((p, q) => p + q, 0) / b.length : null; x.a = [{ l: base ? base * 2 : 0 }]; const hi = needTonight(); x.a = [{ l: base ? base * 1.1 : 0 }]; const mid = needTonight(); x.a = []; const lo = needTonight(); x.a = old; const el = document.getElementById('need-tn'); return (base ? hi.tr === 30 && mid.tr === 15 : hi.tr === 0) && lo.tr === 0 && hi.add <= 75 && Math.abs(hi.h - hi.base - hi.add / 60) < 1e-9 && hi.db >= 0 && hi.db <= 45 && hi.db % 5 === 0 && !!el && /Dnes potřebuješ zhruba \d+ h \d\d min/.test(el.innerText) && !/NaN|undefined/.test(el.innerText); }), await page.evaluate(() => JSON.stringify(needTonight()) + ' | ' + ((document.getElementById('need-tn') || {}).innerText || 'řádek chybí')));
      ok('I-003: bez časů usnutí (starý Apps Script) → karta se neukáže', await page.evaluate(() => { const keep = DAYS.map(x => x.bt); DAYS.forEach(x => { x.bt = null; }); const h = bedHtml(); DAYS.forEach((x, i) => { x.bt = keep[i]; }); return h === ''; }));
      // I-014 stres za 2 týdny, I-016 pravidelnost spánku, I-015 křivka energie
      const sc = await page.evaluate(() => stressCumOf());
      ok('Dnes: I-014 Stres za 2 týdny (stav, čísla bez NaN)', sc && ['good', 'ok', 'amber'].includes(sc.k) && sc.n14 >= 10 && /Stres za 2 týdny/.test(await txt(page, '#p-dnes')) && !/NaN/.test(await txt(page, '#p-dnes .scum')), JSON.stringify(sc));
      ok('I-014: stres 14 dní +25 → Sčítá se; bez dat karta zmizí', await page.evaluate(() => { const ref = DATA.date, keep = {}; for (let i = 0; i < 14; i++) { const x = BYD[addD(ref, -i)]; if (x) { keep[x.d] = x.st; x.st = (num(x.st) || 30) + 25; } } const r = stressCumOf(); Object.keys(keep).forEach(d => { BYD[d].st = null; }); const h = stressCumHtml(); Object.keys(keep).forEach(d => { BYD[d].st = keep[d]; }); return r && r.l === 'Sčítá se' && h === ''; }));
      const sreg = await page.evaluate(() => regOf());
      ok('Dnes: I-016 Pravidelnost spánku (0–100 %, karta bez NaN)', sreg && sreg.sc >= 0 && sreg.sc <= 100 && sreg.n >= 7 && sreg.hist.length === 21 && /Pravidelnost spánku/.test(await txt(page, '#p-dnes')) && !/NaN/.test(await txt(page, '#p-dnes .sreg')), JSON.stringify(sreg));
      ok('I-016: rozházené časy (± 2 h) → nižší skóre; bez časů karta zmizí', await page.evaluate(() => { const ref = DATA.date, keep = {}; for (let i = 0; i < 14; i++) { const x = BYD[addD(ref, -i)]; if (x) { keep[x.d] = [x.bt, x.wt]; x.bt = (i % 2 ? 1320 : 60); x.wt = (i % 2 ? 360 : 540); } } const r = regOf(); Object.keys(keep).forEach(d => { BYD[d].bt = null; BYD[d].wt = null; }); const h = regHtml(); Object.keys(keep).forEach(d => { [BYD[d].bt, BYD[d].wt] = keep[d]; }); return r.sc < 30 && r.k === 'amber' && h === ''; }));
      const en = await page.evaluate(() => energyOf());
      ok('Dnes: I-015 Energie dnes (6 fází od probuzení, rozjezd 90 min, okno usínání z I-003)', en && en.ph.length === 6 && en.ph[0].b - en.ph[0].a === 90 && en.ph[0].a === en.w && en.ph[2].a > en.ph[1].b && en.bedOk && /Energie dnes/.test(await txt(page, '#p-dnes')) && !!(await page.$('#p-dnes .ecurve')) && !/NaN/.test(await txt(page, '#p-dnes .energy')), JSON.stringify(en));
      { const vl = await page.evaluate(() => uiGet().vl), uiv = (await calls(page, 'ghSet')).map(c => JSON.parse(c[2])).filter(o => o.garmin_ui && /"vl"/.test(o.garmin_ui)).pop();
        ok('I-005: Vlivy na HRV pro nedělní e-mail uložené do garmin_ui.vl (dnes, ≤ 3 položky)', vl && vl.at === await page.evaluate(() => TODAY()) && Array.isArray(vl.r) && vl.r.length <= 3 && vl.r.every(r => r.l && typeof r.e === 'number' && r.n >= 8) && !!uiv, JSON.stringify(vl)); }
      ok('I-015: bez času probuzení karta zmizí', await page.evaluate(() => { const x = BYD[DATA.date], k = x.wt; x.wt = null; const h = energyHtml(); x.wt = k; return h === ''; }));
      ok('I-002: nízké HRV celý týden → riziko / únava', await page.evaluate(() => { const ref = DATA.date, keep = {}; for (let i = 0; i < 7; i++) { const x = BYD[addD(ref, -i)]; if (x) { keep[x.d] = x.hrv; x.hrv = 5; } } const r = recovOf(); Object.keys(keep).forEach(d => { BYD[d].hrv = keep[d]; }); return r && (r.k === 'amber' || r.k === 'crit'); }));
      // I-001 ranní pocit: klepnutí → den.pc, druhé klepnutí smaže
      await page.click('#pcrow [data-pc="4"]'); await page.waitForTimeout(900);
      let pj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Dnes: I-001 pocit 4 → den.pc + věta o shodě s odhadem', pj.pc === 4 && await page.$eval('#pcrow [data-pc="4"]', e => e.classList.contains('on')) && /Pocit 4\/5 · odhad připravenosti/.test(await txt(page, '#p-dnes')), JSON.stringify(pj));
      await page.click('#pcrow [data-pc="4"]'); await page.waitForTimeout(900);
      pj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Dnes: I-001 druhé klepnutí pocit smaže', pj.pc == null, JSON.stringify(pj));
      ok('I-001: pocit jako výsledek Vlivů (víc pocitů po alkoholu horší)', await page.evaluate(() => { const ds = Object.keys(JR.days).sort().slice(-100), bk = {}; ds.forEach(d => { bk[d] = JR.days[d].pc; const y = JR.days[addD(d, -1)]; JR.days[d].pc = y && y.t && y.t.alk ? 2 : 4; });
        const r = influence('pc').ok.find(x => x.f.id === 't:alk'); ds.forEach(d => { if (bk[d] == null) delete JR.days[d].pc; else JR.days[d].pc = bk[d]; }); return !!r && r.e < -1 && !r.good; }));
      // Sync = jedno tlačítko
      await page.click('#syncBtn'); await page.waitForTimeout(400);
      ok('Sync: jedno tlačítko → ghSync a znovu aktivní', (await calls(page, 'ghSync')).length === 1 && await page.$eval('#syncBtn', e => !e.disabled));
      // Trendy
      await go(page, 'trendy');
      for (const m of ['hrv', 'rhr', 'bb', 'resp', 'sleep', 'st', 'pc']) {
        await page.click(`#tmet [data-k="${m}"]`); await page.waitForTimeout(150);
        const drawn = await page.evaluate(() => !!CH && CH.data.datasets.some(d => d.data.some(v => v != null)));
        ok(`Trendy: ${m} vykreslí data`, drawn);
      }
      await page.click('#tmet [data-k="hrv"]'); await page.click('#trng [data-v="90"]'); await page.waitForTimeout(150);
      ok('Trendy: rozsah 90 d', await page.evaluate(() => CH.data.labels.length >= 85 && CH.data.labels.length <= 91), await page.evaluate(() => CH.data.labels.length));
      await page.fill('#z1', '24'); await page.dispatchEvent('#z1', 'change'); await page.waitForTimeout(700);
      const zs = (await calls(page, 'ghSet')).map(c => JSON.parse(c[2])).find(o => o.garmin_vst_zones);
      ok('Trendy: změna zóny se uloží na Disk', zs && JSON.parse(zs.garmin_vst_zones).z1 === 24, JSON.stringify(zs));
      await page.screenshot({ path: path.join(OUT, 'd-trendy.png'), fullPage: true });
      await page.click('#tmet [data-k="sleep"]'); await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(OUT, 'd-trendy-spanek.png'), fullPage: true });
      // Deník
      await go(page, 'denik');
      ok('Deník: skupiny štítků a doplněk z nastavení', /Jídlo a pití/i.test(await txt(page, '#p-denik')) && /Hořčík/.test(await txt(page, '#p-denik')) && /Masáž/.test(await txt(page, '#p-denik')));
      ok('Deník: aktivity z Garminu', /Běh/.test(await txt(page, '#p-denik')));
      // I-004: nepoužité štítky pod „Další štítky“, vlastní a používané vidět; Jako včera zkopíruje štítky a doplňky
      await page.evaluate(() => { const d = addD(TODAY(), -5); window.__BK5__ = JR.days[d]; JR.days[d] = Object.assign({}, JR.days[d], { t: { alk: 1, kava: 2, med: 5 } }); renderDenik(); });
      ok('Deník: I-004 nepoužívané štítky schované, používané (alkohol) vidět', await page.$('#jmore') && await page.$eval('#jmore', e => !e.open && !!e.querySelector('[data-t="sauna"]')) && !(await page.$eval('#p-denik', e => !!e.querySelector(':scope > .card > .grp [data-t="sauna"]'))) && /Alkohol/.test(await txt(page, '#p-denik')), await page.evaluate(() => JSON.stringify([...(tagsUsed(TODAY()) || [])]) + ' more=' + !!document.getElementById('jmore')));
      await page.evaluate(() => { UI.jday = addD(TODAY(), -1); window.__BK2__ = JR.days[addD(TODAY(), -2)]; JR.days[addD(TODAY(), -2)] = { t: { alk: 1, otuz: 1 }, sup: ['mg'], at: 'x' }; renderDenik(); });
      await page.click('#jlike'); await page.waitForTimeout(1000);
      const lk = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Deník: I-004 Jako včera zkopíruje štítky a doplňky (jídlo a poznámka zůstanou)', lk.t.alk === 1 && lk.t.otuz === 1 && lk.sup.includes('mg') && /^den \d+$/.test(lk.n || ''), JSON.stringify(lk));
      await page.evaluate(() => { JR.days[addD(TODAY(), -2)] = window.__BK2__; JR.days[addD(TODAY(), -5)] = window.__BK5__; UI.jday = null; renderDenik(); });
      await page.click('#p-denik [data-t="alk"] [data-a="+"]'); await page.click('#p-denik [data-t="alk"] [data-a="+"]');
      await page.click('#jsup [data-s="mg"]');
      await page.fill('#jnote', 'unavený'); await page.waitForTimeout(1000);
      js = await calls(page, 'ghJournalSet'); const lastDay = JSON.parse(js[js.length - 1][3]);
      ok('Deník: alkohol 2, doplněk a poznámka se uloží', lastDay.t.alk === 2 && lastDay.sup.includes('mg') && lastDay.n === 'unavený', JSON.stringify(lastDay));
      ok('Deník: stav „Uloženo“', /Uloženo/.test(await txt(page, '#jst')));
      await page.click('#jprev'); await page.waitForTimeout(150);
      ok('Deník: předchozí den ukáže uložený záznam', /^den \d+$/.test(await page.$eval('#jnote', e => e.value)), await page.$eval('#jnote', e => e.value));
      await page.screenshot({ path: path.join(OUT, 'd-denik.png'), fullPage: true });
      ok('Deník: souhrn jídla a váhy z databáze', /Ovesná kaše 300 g/.test(await txt(page, '#p-denik')) && /kcal · B/.test(await txt(page, '#p-denik')), (await txt(page, '#p-denik')).slice(-300));
      // Jídlo
      await go(page, 'jidlo');
      const yd = await page.evaluate(() => addD(TODAY(), -2)), nd = await page.evaluate(d => nutDay(d), yd), jd = journal.days[yd];
      const exp = jd.m.reduce((a, m) => a + (m.it || []).reduce((b, it) => b + journal.food[it.f].k * it.g / 100, 0), 0);
      ok('Jídlo: součet kcal dne = Σ gramy × kcal / 100 g', nd && Math.abs(nd.k - exp) < 0.01, JSON.stringify(nd) + ' vs ' + exp);
      ok('Jídlo: 4 dlaždice + cíl, bilance, databáze', (await page.$$('#p-jidlo .nt')).length === 4 && /cíl 2\s?400 kcal/.test(await txt(page, '#p-jidlo')) && /Databáze jídel\s*3/.test(await txt(page, '#p-jidlo')), (await txt(page, '#p-jidlo')).slice(0, 300));
      await page.click('#fprev'); await page.click('#fprev'); await page.waitForTimeout(150);
      ok('Jídlo: bilance s Garminem (spálené kcal) u dne s daty', /Spáleno \(Garmin\)/i.test(await txt(page, '#p-jidlo')) && /Deficit|Přebytek/i.test(await txt(page, '#p-jidlo')), (await txt(page, '#p-jidlo')).slice(0, 400));
      await page.click('#ftoday'); await page.waitForTimeout(150);
      // přehled dne: snídaně / oběd / večeře vždy, svačina jen když je zadaná, u chybějícího tlačítko Zadat
      await page.evaluate(() => { UI.jday = addD(TODAY(), -300); renderJidlo(); });
      const bl = await page.$$eval('#fmeals > .fmeal:not(.fmeal-sv)', r => r.map(x => x.className.includes('fmeal-ph') ? 'ph:' + x.querySelector('b').textContent : 'blok'));
      ok('Jídla dne: prázdný den = snídaně, oběd, večeře (nezadáno) v tomto pořadí', bl.join() === 'ph:Snídaně,ph:Oběd,ph:Večeře', bl.join());
      await page.evaluate(() => { const d = UI.jday, j = jEdit(d), f = Object.keys(JR.food)[0]; j.m.push({ s: 've', h: '18:00', w: '', it: [{ f: f, g: 100 }] }, { s: 'sn', h: '08:00', w: '', it: [{ f: f, g: 100 }] }); jPut(d, j); renderJidlo(); });
      const bl2 = await page.$$eval('#fmeals > .fmeal:not(.fmeal-sv)', r => r.map(x => x.className.includes('fmeal-ph') ? 'ph:' + x.querySelector('b').textContent : x.querySelector('select').value));
      ok('Jídla dne: pořadí snídaně → oběd (nezadáno) → večeře i když jsou v datech obráceně', bl2.join() === 'sn,ph:Oběd,ve', bl2.join());
      await page.evaluate(() => { const d = UI.jday; delete JR.days[d]; renderJidlo(); });
      await page.click('#fmeals .fmeal-ph [data-enter="ob"]');
      ok('Jídelníček: + u prázdného jídla nastaví cíl přidání na daný druh', await page.evaluate(() => UI.fmeal === 'ob') && await page.$eval('#ftgt [data-v="ob"]', e => e.classList.contains('on')));
      await page.evaluate(() => { const d = UI.jday, j = jEdit(d); j.m.push({ s: 'sv', h: '15:00', w: '', it: [{ f: Object.keys(JR.food)[0], g: 100 }] }); jPut(d, j); renderJidlo(); });
      ok('Jídelníček: zadaná svačina se ukáže za večeří a prázdný řádek Svačina zmizí', (await page.$$eval('#fmeals > .fmeal', r => r.map(x => x.className.includes('fmeal-ph') ? 'ph' : x.querySelector('select').value))).join() === 'ph,ph,ph,sv');
      await page.evaluate(() => { const d = UI.jday; delete JR.days[d]; UI.jday = null; UI.fmeal = null; renderJidlo(); });
      await page.click('#ftgt [data-v="ob"]'); await page.click('#fquick [data-qf="kure_ryze"]'); await page.waitForTimeout(900);
      let jl2 = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Jídlo: klepnutí na časté jídlo přidá porci do Oběda', jl2.m.some(m => m.s === 'ob' && m.it && m.it.some(i => i.f === 'kure_ryze' && i.g === 400)), JSON.stringify(jl2.m));
      await page.fill('#fmeals .fit input', '250'); await page.dispatchEvent('#fmeals .fit input', 'change'); await page.waitForTimeout(900);
      jl2 = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Jídlo: změna gramů', jl2.m.some(m => m.it && m.it.some(i => i.g === 250)), JSON.stringify(jl2.m));
      await page.click('#fwater [data-wa="500"]'); await page.click('#fwater [data-wa="250"]'); await page.click('#fwater [data-wa="-250"]'); await page.waitForTimeout(900);
      const jw = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Voda: + 500, + 250, − 250 → den.wa 500 ml, karta ukáže 0,5 l a % cíle', jw.wa === 500 && /0,50\s*l/.test(await txt(page, '#fwater')) && await page.evaluate(() => new RegExp(Math.round(500 / waGoal(TODAY()) * 100) + ' % cíle').test(document.getElementById('fwater').innerText)), JSON.stringify(jw) + ' ' + await txt(page, '#fwater'));
      await page.evaluate(() => { go('dnes'); });
      await page.waitForTimeout(200);
      ok('I-021: Dechová chvilka — karta s 5 / 10 / 15 min', (await page.$$('#dbreath [data-breath]')).length === 3);
      await page.evaluate(() => breathStart(0.02)); await page.waitForTimeout(3000);
      const jb = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('I-021: po skončení vodiče se zapíše štítek Dechová cvičení a překryv zmizí', jb.t && jb.t.dech === 1 && !(await page.$('#brov')), JSON.stringify(jb.t));
      await page.evaluate(() => { go('jidlo'); }); await page.waitForTimeout(200);
      await page.fill('#fkg', '81,6'.replace(',', '.')); await page.dispatchEvent('#fkg', 'change'); await page.waitForTimeout(900);
      jl2 = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Jídlo: váha se uloží', jl2.kg === 81.6, JSON.stringify(jl2));
      await page.fill('[data-goal="f"]', '80'); await page.dispatchEvent('[data-goal="f"]', 'change'); await page.waitForTimeout(300);
      const cg = (await calls(page, 'ghJournalCfg')).pop();
      ok('Jídlo: cíl tuků → ghJournalCfg', cg && JSON.parse(cg[2]).goal.f === 80 && JSON.parse(cg[2]).goal.k === 2400);
      await page.fill('#fsearch', 'Tvaroh'); await page.click('#fadd'); await page.waitForTimeout(200);
      ok('Jídlo: neznámé jídlo otevře formulář s názvem', await page.$eval('[data-ff="l"]', e => e.value) === 'Tvaroh');
      await page.fill('[data-ff="por"]', '250'); await page.fill('[data-ff="k"]', '72'); await page.fill('[data-ff="p"]', '12'); await page.click('#fsave'); await page.waitForTimeout(300);
      const fs1 = (await calls(page, 'ghFoodSet')).pop();
      ok('Jídlo: nové jídlo → ghFoodSet (id bez diakritiky)', fs1 && fs1[2] === 'tvaroh' && JSON.parse(fs1[3]).k === 72 && await page.evaluate(() => !!JR.food.tvaroh));
      // I-017 Zopakovat celé jídlo: nabídka posledních jídel, klepnutí přidá všechny položky do zvoleného jídla
      const nRep = (await page.$$('#frep [data-rep2]')).length, rep0 = await page.evaluate(() => recentMeals(UI.jday || TODAY(), 6)[0]);
      await page.click('#ftgt [data-v="sv"]'); await page.click('#frep [data-rep2="0"]'); await page.waitForTimeout(900);
      const jr = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]), sv = jr.m.filter(m => m.s === 'sv').pop();
      ok('Jídlo: I-017 Zopakovat celé jídlo (nabídka ≤ 6, různé složení) → položky do Svačiny', nRep >= 2 && nRep <= 6 && sv && rep0 && rep0.m.it.every(x => sv.it.some(y => y.f === x.f && y.g === x.g)), nRep + ' ' + JSON.stringify(sv));
      ok('Jídlo: I-017 nenabízí pravidelná jídla ani dnešek', await page.evaluate(() => recentMeals(TODAY(), 6).every(r => !r.m.r && r.d < TODAY())));
      // Jídlo 3.0 (vzor Cronometer + Kalorické tabulky): záložky, náhled s množstvím × jednotka, oblíbené, sklenice vody, kruhy
      await page.evaluate(() => { UI.jday = null; UI.fmeal = 'sn'; UI.ftab = 'all'; UI.fsel = null; renderJidlo(); });
      ok('Jídlo 3.0: velký kruh kalorií + 4 malé (B, S, T, voda) + 4 kulaté akce', (await page.$$('#p-jidlo .jd-sum svg.jd-ring')).length === 5 && (await page.$$('#p-jidlo .jd-act')).length === 4);
      ok('Jídlo 3.0: Moje jídla = celá databáze s kcal / 100 g', (await page.$$('#fquick .jd-row')).length === await page.evaluate(() => Object.keys(JR.food).length) && /kcal\/100 g/.test(await txt(page, '#fquick')));
      await page.fill('#fsearch', 'tvar'); await page.waitForTimeout(100);
      ok('Jídlo 3.0: hledání filtruje během psaní (bez diakritiky)', (await page.$$('#fquick .jd-row')).length === 1 && (await page.$$('#fquick [data-fsel="tvaroh"]')).length === 1);
      await page.click('#fquick [data-fsel="tvaroh"]');
      ok('Jídlo 3.0: náhled jídla — prstenec kcal, % energie, množství × porce', !!(await page.$('#fpick')) && /Bílkoviny/.test(await txt(page, '#fpick')) && await page.$eval('#fsu', e => e.value) === 'por' && await page.$eval('#fsa', e => e.value) === '1');
      await page.selectOption('#fsu', 'g'); await page.fill('#fsa', '150'); await page.dispatchEvent('#fsa', 'change'); await page.selectOption('#fsm', 've'); await page.click('#fsadd'); await page.waitForTimeout(900);
      let j3 = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Jídlo 3.0: Zapsat 150 g do zvolené Doby jídla (Večeře)', j3.m.some(m => m.s === 've' && (m.it || []).some(i => i.f === 'tvaroh' && i.g === 150)) && !(await page.$('#fpick')), JSON.stringify(j3.m));
      await page.click('#fquick [data-fsel="tvaroh"]'); await page.click('#fstar'); await page.waitForTimeout(300);
      ok('Jídlo 3.0: hvězdička → Oblíbené (cfg.fav, ghJournalCfg)', JSON.parse((await calls(page, 'ghJournalCfg')).pop()[2]).fav[0] === 'tvaroh' && /★/.test(await page.$eval('#fstar', e => e.textContent)));
      await page.click('#ftabs [data-ftab="fav"]');
      ok('Jídlo 3.0: záložka Oblíbené ukáže jen oblíbená', (await page.$$('#fquick .jd-row')).length === 1);
      await page.click('#fwater [data-wg="3"]'); await page.waitForTimeout(900);
      ok('Voda: klepnutí na 3. sklenici = 750 ml', JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]).wa === 750 && (await page.$$('#fwater .jd-gl.on')).length === 3);
      await page.click('#fwater [data-wg="3"]'); await page.waitForTimeout(900);
      ok('Voda: druhé klepnutí na poslední plnou sklenici ji vylije (500 ml)', JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]).wa === 500);
      // I-028 / I-027 / I-026 (30.12.2026)
      await page.evaluate(() => { const d = TODAY(); delete JR.days[d]; UI.fmeal = 'sv'; UI.ftab = null; UI.fsel = null; renderJidlo(); });
      await page.click('#fqk'); await page.fill('#fqkl', 'koláč'); await page.fill('[data-fqk="k"]', '320'); await page.fill('[data-fqk="p"]', '5'); await page.click('#fqksave'); await page.waitForTimeout(900);
      let j8 = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('I-028: Jen kalorie → položka { q, l } bez databáze, počítá se do součtu dne a je v Jídelníčku', j8.m.some(m => m.s === 'sv' && (m.it || []).some(i => i.q && i.q.k === 320 && i.q.p === 5 && i.l === 'koláč')) && await page.evaluate(() => { const n = nutDay(TODAY()); return n && Math.round(n.k) === 320 && !n.unk; }) && /koláč/.test(await txt(page, '#fmeals')), JSON.stringify(j8.m));
      await page.evaluate(() => { const t = TODAY(), y = addD(t, -1); JR.days[y] = { m: [{ s: 'ob', h: '12:00', w: '', it: [{ f: 'kure_ryze', g: 300 }] }, { s: 'sn', h: '07:00', w: '', r: 'xx', it: [{ f: 'tvaroh', g: 100 }] }] }; delete JR.days[t]; renderJidlo(); });
      await page.click('#fcopy'); await page.waitForTimeout(900);
      j8 = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('I-028: Jako včera zkopíruje jídla s položkami, bez pravidelných', j8.m.length === 1 && j8.m[0].s === 'ob' && j8.m[0].it[0].f === 'kure_ryze' && j8.m[0].it[0].g === 300, JSON.stringify(j8.m));
      const off = await page.evaluate(async () => { const of = window.fetch; window.fetch = async () => ({ ok: true, json: async () => ({ status: 1, product: { product_name: 'Skyr natur', brands: 'Milko,X', quantity: '140 g', serving_quantity: 140, nutriments: { 'energy-kcal_100g': 63, proteins_100g: 11, fat_100g: 0.2, carbohydrates_100g: 3.9 } } }) });
        try { return await offLookup('8594004 600 017'); } finally { window.fetch = of; } });
      ok('I-028: čárový kód → Open Food Facts → hodnoty na 100 g, porce, zdroj', off.l === 'Skyr natur Milko' && off.k === 63 && off.p === 11 && off.por === 140 && /openfoodfacts\.org\/product\/8594004600017$/.test(off.src), JSON.stringify(off));
      ok('I-028: neplatný čárový kód = srozumitelná chyba', await page.evaluate(async () => { try { await offLookup('12'); return false; } catch (e) { return /8–14 číslic/.test(e.message); } }));
      ok('I-027: cíl vody = základ + 0,5 l za hodinu tréninku (bez otužování, lehké aktivity ne)', await page.evaluate(() => { const t = TODAY(), x = BYD[t] || (BYD[t] = { d: t }), old = x.a, b = waBase(); x.a = [{ k: 'running', n: 'Běh', l: 80, s: 5400 }, { k: 'other', n: 'Cold Plunge', l: 30, s: 600 }, { k: 'walking', n: 'Chůze', l: 5, s: 3600 }]; const e = waExtra(t), g = waGoal(t); renderJidlo(); const tx = document.getElementById('fwater').innerText; x.a = old; renderJidlo(); return e === 750 && g === b + 750 && /navíc \+0,75 l za trénink/.test(tx) && waExtra('2000-01-01') === 0; }), await page.evaluate(() => waExtra(TODAY()) + ' ' + waGoal(TODAY())));
      ok('I-026: Vlivy — faktor Málo vody (< 1,5 l) jen ve dnech se zápisem vody', await page.evaluate(() => { const t = TODAY(), a = addD(t, -3), b = addD(t, -4), c = addD(t, -5), keep = [a, b, c].map(d => JR.days[d]); JR.days[a] = { wa: 1000 }; JR.days[b] = { wa: 2500 }; delete JR.days[c]; const f = factors().find(x => x.id === 'n:wlo'), r = [f.f(a), f.f(b), f.f(c)]; [a, b, c].forEach((d, i) => { if (keep[i]) JR.days[d] = keep[i]; else delete JR.days[d]; }); return r[0] === 1 && r[1] === 0 && r[2] === null; }));
      ok('Pojistka proti bílé stránce: start bez chyby skriptu, příznak načtení', await page.evaluate(() => window.__GH_BOOTED__ === 1 && window.__ghErrs.length === 0 && !document.getElementById('gh-err')), await page.evaluate(() => JSON.stringify(window.__ghErrs)));
      await page.evaluate(() => { const d = TODAY(); delete JR.days[d]; JR.cfg.fav = []; UI.ftab = null; UI.fmeal = null; UI.fsel = null; renderJidlo(); });
      await page.screenshot({ path: path.join(OUT, 'd-jidlo.png'), fullPage: true });
      // Trendy jídla
      await go(page, 'trendy');
      for (const k of ['kcal', 'makra', 'kg']) { await page.click(`#tmet [data-k="${k}"]`); await page.waitForTimeout(150);
        ok(`Trendy: ${k} — graf s daty + týdenní tabulka`, await page.evaluate(() => CH.data.datasets[0].data.some(v => v != null)) && /Po týdnech/i.test(await txt(page, '#twk')), await page.evaluate(() => JSON.stringify(CH.data.datasets[0].data.slice(-5))) + (await txt(page, '#twk')).slice(0, 80)); }
      await page.screenshot({ path: path.join(OUT, 'd-trendy-kcal.png'), fullPage: true });
      await page.click('#tmet [data-k="hrv"]');
      ok('Trendy: váha + tělesný tuk (2. osa)', await page.evaluate(() => { const b = UI.trend; UI.trend = 'kg'; renderTrendy(); const r = CH.data.datasets.some(d => /tuk/.test(d.label) && d.data.some(v => v != null)); UI.trend = b; renderTrendy(); return r; }));
      ok('Vlivy: den jen s váhou se nepočítá jako den deníku', await page.evaluate(() => { const d = '2020-01-01'; JR.days[d] = { kg: 80 }; const f = factors().find(x => x.id === 't:alk'); const r = f.f(d); delete JR.days[d]; return r === null; }));
      const nf = await page.evaluate(() => factors().filter(f => f.g === 'Jídlo').map(f => f.id));
      ok('Vlivy: faktory z jídla', nf.includes('n:khi') && nf.includes('n:late') && nf.includes('n:def'), JSON.stringify(nf));
      // Vlivy
      await go(page, 'vlivy');
      const inf = await page.evaluate(() => influence('hrv').ok.map(r => [r.f.id, Math.round(r.e * 10) / 10, Math.round(r.t * 10) / 10, r.n1]));
      const alk = inf.find(r => r[0] === 't:alk');
      ok('Vlivy: alkohol −8 ms HRV nalezen jako průkazný a první', alk && alk[1] <= -6 && alk[1] >= -10 && Math.abs(alk[2]) >= 2 && inf[0][0].startsWith('t:alk'), JSON.stringify(inf.slice(0, 4)));
      const mg = inf.find(r => r[0] === 's:mg');
      ok('Vlivy: hořčík (bez vlivu) není průkazný', mg && Math.abs(mg[2]) < 2, JSON.stringify(mg));
      ok('Vlivy: faktory z Garminu (trénink, otužování)', inf.some(r => r[0] === 'g:train') && inf.some(r => r[0] === 'g:cold'), JSON.stringify(inf.map(r => r[0])));
      for (const k of ['sc', 'rhr', 'bb']) { await page.click(`#vout [data-k="${k}"]`); await page.waitForTimeout(100); }
      ok('Vlivy: přepínání výsledků bez chyb', /Body Battery ráno ráno po dni/.test(await txt(page, '#p-vlivy')));
      await page.click('#vout [data-k="hrv"]');
      await page.screenshot({ path: path.join(OUT, 'd-vlivy.png'), fullPage: true });
      // Běh
      await go(page, 'beh');
      const bt = await txt(page, '#p-beh'), nRuns = await page.evaluate(() => runsAll().length);
      ok('I-024: kardio úsilí — 7 dní proti 5 týdnům, pásma, bez NaN', await page.evaluate(() => { const C = cardioOf(), el = document.getElementById('tcardio'); return C.wk.length === 8 && (C.base == null || ['Lehký týden', 'Udržuje', 'Buduje', 'Na hraně'].includes(C.st[0])) && (!el || !/NaN|undefined/.test(el.innerText)); }), await page.evaluate(() => JSON.stringify(cardioOf())));
      ok('I-024: cardPts = minuty × (tep − klidová TF) / 10', await page.evaluate(() => { const d = DAYS[DAYS.length - 1].d, r = rhrAt(d); return r ? Math.abs(cardPts({ d, hr: r + 50, s: 1800 }) - 150) < 1e-9 : true; }));
      ok('I-020: zotavení po tvrdém tréninku — rána 1–6, karta bez NaN', await page.evaluate(() => { const R = hardRecOf(), el = document.getElementById('trecov'); return R.every(o => o.n >= 1 && o.n <= 6) && (!el || !/NaN|undefined/.test(el.innerText)); }), await page.evaluate(() => JSON.stringify(hardRecOf().slice(-5))));
      ok('I-022: týden dopředu — 7 dní, dnešek první, nejvýš 1 kvalitní trénink, volno jen mimo běžecké dny', await page.evaluate(() => { const P = weekPlanOf(), d = P.days; return d.length === 7 && d[0].today && d[0].d === TODAY() && d.filter(x => x.k === 'q').length <= 1 && d.slice(1).every(x => x.k !== 'off' || !P.rd[x.w]); }), await page.evaluate(() => JSON.stringify(weekPlanOf().days)));
      ok('I-023: odhad času závodu z VO2max (Daniels: VO2max 50 → 5 km ≈ 19:57, 10 km ≈ 41:21, půlmaraton ≈ 1:31:35)', await page.evaluate(() => Math.abs(raceT(50, 5000) - 1197) < 8 && Math.abs(raceT(50, 10000) - 2481) < 15 && Math.abs(raceT(50, 21097.5) - 5495) < 30 && raceT(null, 5000) === null && raceF(5495) === '1:31:35' && raceF(1197) === '19:57'), await page.evaluate(() => [raceT(50, 5000), raceT(50, 10000), raceT(50, 21097.5)].join()));
      ok('I-023: karta Kondice a odhad časů — Ø VO2max 30 dní, tři závody, bez NaN', await page.evaluate(() => { const V = vo2Of(), c = document.getElementById('bvo2'); if (!runsAll().some(r => r.vo2 != null)) return !c && V === null; return !!c && V.now > 20 && V.races.length === 3 && V.races.every(r => r.s > 600) && /5 km/.test(c.innerText) && /Půlmaraton/.test(c.innerText) && !/NaN|undefined/.test(c.innerText); }), await page.evaluate(() => (document.getElementById('bvo2') || {}).innerText || 'karta chybí'));
      ok('Běh: doporučení na dnešek, 6 KPI, grafy km a efektivity', /Dnes/i.test(bt) && (await page.$$('#p-beh .kpi')).length === 6 && await page.evaluate(() => !!CHB && CHB.data.datasets[0].data.some(v => v > 0) && !!CHE && CHE.data.datasets[0].data.length > 3), bt.slice(0, 300));
      ok('Běh: seznam běhů z Garminu (running / trail / pás)', nRuns > 20 && (await page.$$('#blist .run')).length === 20 && /trail/.test(bt) && /pás/.test(bt), nRuns);
      const r0 = await page.evaluate(() => runsAll()[0]);
      ok('Běh: tempo = 1000 / rychlost (min/km)', await page.evaluate(r => paceF(paceS(r)), r0) === (() => { const s = 1000 / r0.sp, m = Math.floor(s / 60), x = Math.round(s - m * 60); return m + ':' + String(x).padStart(2, '0'); })(), JSON.stringify(r0));
      await page.click('#blist .run'); await page.waitForTimeout(100);
      ok('Běh: rozbalení detailu (kadence, převýšení, TE)', await page.$eval('#blist .run', e => e.classList.contains('open') && getComputedStyle(e.querySelector('.run-d')).display === 'grid' && /Kadence/i.test(e.innerText) && /166/.test(e.innerText)));
      await page.click('#bmore'); await page.waitForTimeout(150);
      ok('Běh: další běhy', (await page.$$('#blist .run')).length > 20);
      ok('Běh: I-006 zavedeno', await page.evaluate(() => INOV.find(x => x.id === 'I-006').st === 'zavedeno'));
      await page.screenshot({ path: path.join(OUT, 'd-beh.png'), fullPage: true });
      // Trénink: ostatní sporty
      ok('Trénink: klasifikace sportOf', await page.evaluate(() => [sportOf({ k: 'other', n: 'Cold Plunge | 12.0°C' }), sportOf({ k: 'other', n: 'Cold Shower' }), sportOf({ k: 'trail_running' }), sportOf({ k: 'mountain_biking' }), sportOf({ k: 'indoor_rowing', n: '20:00 row' }), sportOf({ k: 'fitness_equipment', n: 'v5:00/r SkiErg' }), sportOf({ k: 'hiit', n: 'v10:00/r...4 SkiErg' }), sportOf({ k: 'strength_training', n: 'Posilovna' }), sportOf({ k: 'breathwork' })].join()) === 'otuz,otuz,run,bike,erg,erg,erg,other,other');
      ok('Trénink: souhrn týdenní zátěže (skládaný graf všech sportů)', await page.evaluate(() => CHT.length >= 1 && CHT[0].data.datasets.length === 5 && CHT[0].data.datasets.some(d => d.label === 'Kolo' && d.data.some(v => v > 0))));
      for (const [sp, re] of [['bike', /km\/h/], ['erg', /\/500 m/], ['otuz', /°C/], ['other', /Posilovna|Odpočinek/]]) {
        await page.click(`#tsport [data-v="${sp}"]`); await page.waitForTimeout(200);
        const t2 = await txt(page, '#tbody');
        ok(`Trénink: ${sp} — KPI / seznam s daty`, re.test(t2) && (await page.$$('#blist .run')).length > 0 && !/NaN|undefined/.test(t2), t2.slice(0, 200));
        await page.screenshot({ path: path.join(OUT, `d-tren-${sp}.png`), fullPage: true });
      }
      await page.click('#tsport [data-v="erg"]'); await page.waitForTimeout(150);
      ok('Trénink: veslo a SkiErg zvlášť, tempo / 500 m z rychlosti', await page.evaluate(() => { const a = actsAll('erg'); const r = a.find(x => ergKind(x) === 'Veslo'), k = a.find(x => ergKind(x) === 'SkiErg'); return !!r && !!k && paceF(p500(r)) === paceF(500 / r.sp); }) && /Veslo/.test(await txt(page, '#blist')) && /SkiErg/.test(await txt(page, '#blist')));
      await page.click('#tsport [data-v="otuz"]'); await page.waitForTimeout(150);
      ok('Trénink: otužování — teplota vody z názvu do grafu', await page.evaluate(() => CHT.some(c => c.data.datasets.some(d => /Teplota/.test(d.label) && d.data.some(v => v >= 8 && v <= 16)))));
      ok('Vlivy: g:cold používá stejnou klasifikaci (sportOf)', await page.evaluate(() => { const f = factors().find(x => x.id === 'g:cold'); const d = actsAll('otuz')[0].d; return f.f(d) === 1; }));
      await page.click('#tsport [data-v="run"]'); await page.waitForTimeout(150);
      // Inovace
      const nb0 = await page.$eval('#sidenav [data-nb="inov"]', e => +e.textContent || 0);
      await go(page, 'inov');
      const nIv = await page.evaluate(() => inovOpen().length);
      ok('Inovace: návrhy k hlasování + odznak', nIv >= 3 && nb0 === nIv && (await page.$$('#p-inov .iv-vote')).length === nIv, nb0 + ' / ' + nIv);
      const id1 = await page.$eval('#p-inov .iv', e => e.dataset.id);
      await page.click(`#p-inov .iv[data-id="${id1}"] [data-vote="ano"]`); await page.waitForTimeout(700);
      const ui1 = (await calls(page, 'ghSet')).map(c => JSON.parse(c[2])).filter(o => o.garmin_ui).pop();
      ok('Inovace: hlas „Chci“ → garmin_ui na Disk', ui1 && JSON.parse(ui1.garmin_ui).inov[id1].v === 'ano', JSON.stringify(ui1));
      ok('Inovace: schválený se přesune a odznak klesne', /Schváleno — zavedu\s*1/.test(await txt(page, '#p-inov')) && await page.$eval('#sidenav [data-nb="inov"]', e => +e.textContent || 0) === nb0 - 1);
      await page.fill('#npod', 'Chci vidět vliv tréninku na spánek'); await page.click('#apod'); await page.waitForTimeout(700);
      const ui2 = (await calls(page, 'ghSet')).map(c => JSON.parse(c[2])).filter(o => o.garmin_ui).pop();
      ok('Inovace: podnět se uloží a hlas zůstane', ui2 && JSON.parse(ui2.garmin_ui).pod[0].t === 'Chci vidět vliv tréninku na spánek' && JSON.parse(ui2.garmin_ui).inov[id1].v === 'ano');
      await page.screenshot({ path: path.join(OUT, 'd-inov.png'), fullPage: true });
      // Zdraví: Imunita (z hodinek a deníku), CLL (laboratoř, LDT, iwCLL, otázky, novinky), Zdroje
      await go(page, 'zdravi');
      const zw = await page.$$eval('#zdweek tbody tr', r => r.map(x => x.textContent));
      ok('Zdraví: Imunita tento týden — spánek, pohyb, otužování, signál nemoci, příznaky; bez NaN', zw.length >= 5 && /Spánek/.test(zw.join()) && /Aerobní pohyb/.test(zw.join()) && /signál nemoci/.test(zw.join()) && !/NaN|undefined/.test(zw.join()), zw.join(' | '));
      ok('Zdraví: rutina z Disku + karty důkazů se zdroji', (await page.$$('#p-zdravi .zd-r')).length === 2 && (await page.$$('#p-zdravi .zd-e')).length >= 8 && (await page.$$('#p-zdravi .zd-e a.lnk')).length >= 8);
      await page.click('#zdseg [data-k="cll"]'); await page.waitForTimeout(300);
      const zc = await txt(page, '#p-zdravi');
      ok('Zdraví CLL: laboratoř (4 odběry), graf, 6 kritérií iwCLL, otázky, 2 novinky', (await page.$$('#zdlabs tbody tr')).length === 4 && await page.$('#zdch') !== null && (await page.$$('#zdcrit tbody tr')).length === 6 && (await page.$$('#p-zdravi .zd-q li')).length === 2 && /Novinka B[\s\S]*Novinka A/.test(zc) && !/NaN|undefined/.test(zc), zc.slice(0, 300));
      const ldt = await page.evaluate(() => ldtOf(zLabs()));
      ok('Zdraví CLL: zdvojení lymfocytů regresí (10 → 15 za 18 měs. ≈ 30 měs.)', ldt && ldt.n === 4 && ldt.m > 24 && ldt.m < 40, JSON.stringify(ldt));
      ok('Zdraví CLL: rychlý růst → kritérium LDT červeně', await page.evaluate(() => { const r = ldtOf([{ d: '2026-01-01', alc: 10 }, { d: '2026-02-01', alc: 14 }, { d: '2026-03-01', alc: 20 }]); return r && r.m < 6; }));
      await page.screenshot({ path: path.join(OUT, 'd-zdravi-cll.png'), fullPage: true });
      await page.click('#zdseg [data-k="zdroje"]'); await page.waitForTimeout(200);
      ok('Zdraví Zdroje: videa a kanály s hodnocením', (await page.$$('#p-zdravi .zd-e')).length === await page.evaluate(() => ZD_SRC.length) && /Berg/.test(await txt(page, '#p-zdravi')));
      await page.click('#zdseg [data-k="imun"]'); await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(OUT, 'd-zdravi.png'), fullPage: true });
      // Deník: nová skupina Příznaky (štítky, které Zdraví počítá)
      ok('Deník: štítky Příznaky existují (rýma, teplota, noční pocení)', await page.evaluate(() => ['ryma', 'teplota', 'poceni'].every(id => !!tagById(id))));
      // Nastavení
      await go(page, 'nast');
      await page.fill('[data-th="hr_warn"]', '58'); await page.dispatchEvent('[data-th="hr_warn"]', 'change'); await page.waitForTimeout(700);
      const th = (await calls(page, 'ghSet')).map(c => JSON.parse(c[2])).filter(o => o.garmin_thresholds).pop();
      ok('Nastavení: práh se uloží', th && JSON.parse(th.garmin_thresholds).hr_warn.val === 58);
      await page.fill('#nsup', 'Vitamín D3'); await page.click('#asup'); await page.waitForTimeout(200);
      const cf = await calls(page, 'ghJournalCfg');
      ok('Nastavení: nový doplněk → ghJournalCfg', cf.length >= 1 && JSON.parse(cf[cf.length - 1][2]).sup.some(s => s.l === 'Vitamín D3' && s.id === 'vitamin_d3'), JSON.stringify(cf));
      // pravidelný doplněk (I-007): „každý den“ → v Deníku zaškrtnutý sám, klepnutí = vynechání (den.sx), druhé klepnutí vrátí
      await page.check('[data-reg="vitamin_d3"]'); await page.waitForTimeout(250);
      await page.fill('[data-regh="vitamin_d3"]', '10:00, 14:00'); await page.dispatchEvent('[data-regh="vitamin_d3"]', 'change'); await page.waitForTimeout(250);
      const cf2 = await calls(page, 'ghJournalCfg'), rg = JSON.parse(cf2[cf2.length - 1][2]).sup.find(s => s.id === 'vitamin_d3');
      ok('Pravidelný doplněk: nastavení reg se uloží s časy', rg && rg.reg && rg.reg.from === await page.evaluate(() => TODAY()) && rg.reg.h === '10:00, 14:00', JSON.stringify(rg));
      await go(page, 'denik'); await page.evaluate(() => { UI.jday = null; renderDenik(); });
      ok('Pravidelný doplněk: v Deníku dnes zaškrtnutý sám (⟳)', await page.$eval('#jsup [data-s="vitamin_d3"]', e => e.classList.contains('on') && /⟳/.test(e.textContent)));
      await page.click('#jsup [data-s="vitamin_d3"]'); await page.waitForTimeout(1000);
      let dj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Pravidelný doplněk: klepnutí = vynechání (sx), ne v sup', (dj.sx || []).includes('vitamin_d3') && !(dj.sup || []).includes('vitamin_d3') && await page.$eval('#jsup [data-s="vitamin_d3"]', e => !e.classList.contains('on')), JSON.stringify(dj));
      await page.click('#jsup [data-s="vitamin_d3"]'); await page.waitForTimeout(1000);
      dj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Pravidelný doplněk: druhé klepnutí vrátí (sx pryč)', !dj.sx && await page.$eval('#jsup [data-s="vitamin_d3"]', e => e.classList.contains('on')), JSON.stringify(dj));
      // pravidelný štítek (2.11.2026): Nastavení → Pravidelné štítky; v Deníku zapnutý sám (⟳), klepnutí = vynechání (tx), Vlivy ho berou jako 1
      await go(page, 'nast');
      await page.selectOption('#ntreg', 'dech'); await page.click('#atreg'); await page.waitForTimeout(250);
      await page.fill('[data-th2="dech"]', '6:15'); await page.dispatchEvent('[data-th2="dech"]', 'change'); await page.waitForTimeout(250);
      const cft = await calls(page, 'ghJournalCfg'), tr = JSON.parse(cft[cft.length - 1][2]).treg;
      ok('Pravidelný štítek: Nastavení uloží cfg.treg s časem, nabízí i počítadla', tr && tr.dech && tr.dech.from === await page.evaluate(() => TODAY()) && tr.dech.h === '6:15' && await page.$eval('#ntreg', e => [...e.options].some(o => o.value === 'kava')), JSON.stringify(tr));
      await go(page, 'denik'); await page.evaluate(() => { UI.jday = null; renderDenik(); });
      ok('Pravidelný štítek: v Deníku dnes zapnutý sám (⟳)', await page.$eval('[data-t="dech"]', e => e.classList.contains('on') && /⟳/.test(e.textContent)));
      ok('Pravidelný štítek: Vlivy ho berou jako 1 i bez zápisu dne', await page.evaluate(() => tagVal(TODAY(), 'dech') === 1 && factors().find(f => f.id === 't:dech').f(TODAY()) === 1));
      await page.click('[data-t="dech"]'); await page.waitForTimeout(1000);
      dj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Pravidelný štítek: klepnutí = vynechání (tx), ne v t', (dj.tx || []).includes('dech') && !(dj.t || {}).dech && await page.$eval('[data-t="dech"]', e => !e.classList.contains('on')), JSON.stringify(dj));
      await page.click('[data-t="dech"]'); await page.waitForTimeout(1000);
      dj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Pravidelný štítek: druhé klepnutí vrátí (tx pryč)', !dj.tx && await page.$eval('[data-t="dech"]', e => e.classList.contains('on')), JSON.stringify(dj));
      // snídaně / oběd / večeře jen jednou za den: mealsCollapse sloučí bloky, svačina zůstává zvlášť
      const mc = await page.evaluate(() => mealsCollapse({ m: [{ s: 've', h: '18:26', w: '', it: [{ f: 'a', g: 1 }] }, { s: 'sv', h: '', w: '', it: [{ f: 'a', g: 1 }] }, { s: 've', h: '', w: 'x', it: [{ f: 'b', g: 2 }] }, { s: 'sv', h: '', w: '', it: [{ f: 'c', g: 3 }] }] }).m);
      ok('Jídlo: večeře jen jednou (bloky se sloučí, čas 18:26), svačiny zůstanou 2', mc.filter(x => x.s === 've').length === 1 && mc.find(x => x.s === 've').h === '18:26' && mc.find(x => x.s === 've').it.length === 2 && mc.filter(x => x.s === 'sv').length === 2, JSON.stringify(mc));
      // pravidelná jídla (4.11.2026): mregApply doplní chybějící dny jídlem r:id, den s jídlem stejného druhu nechá, smazané (mx) se nevrací
      const mr = await page.evaluate(() => { const T = TODAY(), d3 = addD(T, -3), d1 = addD(T, -1), bak = JSON.stringify(JR.days); [d3, addD(T, -2), T].forEach(d => { delete JR.days[d]; });
        JR.days[d1] = { m: [{ s: 'sn', h: '08:00', w: 'vlastní' }] };
        JR.cfg.mreg = [{ id: 'mt1', s: 'sn', h: '', from: d3, wd: [0, 1, 2, 3, 4, 5, 6], it: [{ f: 'ovesna_kase', g: 100 }] }];
        const n1 = mregApply(), a = [d3, addD(T, -2), d1, T].map(d => ((JR.days[d] || {}).m || []).filter(m => m.r === 'mt1').length);
        const j = jEdit(addD(T, -2)); j.mx = ['mt1']; j.m = []; jPut(addD(T, -2), j); const n2 = mregApply();
        const r = { n1, a, n2, mx: (JR.days[addD(T, -2)] || {}).mx, d1m: JR.days[d1].m.length };
        delete JR.cfg.mreg; JR.days = JSON.parse(bak); return r; });
      ok('Pravidelná jídla: doplní chybějící dny, den s jídlem stejného druhu nechá', mr.n1 === 3 && mr.a.join() === '1,1,0,1' && mr.d1m === 1, JSON.stringify(mr));
      ok('Pravidelná jídla: smazané jídlo (mx) se znovu nedoplní', mr.n2 === 0 && (mr.mx || []).includes('mt1'), JSON.stringify(mr));
      // úprava položek pravidelného jídla v Nastavení (10.11.2026): gramy, odebrání, přidání
      await page.evaluate(() => { const id = Object.keys(JR.food || {})[0]; JR.food = JR.food || {}; JR.food.t_a = { l: 'Testa', por: 100, k: 100, p: 1, f: 1, c: 1 }; JR.food.t_b = { l: 'Testb', por: 100, k: 200, p: 1, f: 1, c: 1 }; JR.cfg.mreg = [{ id: 'mte', s: 'sn', h: '10:00', from: '2026-11-04', wd: [1, 2, 3, 4, 5], it: [{ f: 't_a', g: 50 }, { f: 't_b', g: 20 }] }]; });
      await go(page, 'nast');
      const mi0 = await page.$$eval('#lmreg .mreg-row [data-mig]', e => e.length);
      await page.fill('[data-mig="mte:0"]', '80'); await page.dispatchEvent('[data-mig="mte:0"]', 'change'); await page.waitForTimeout(200);
      await page.click('[data-mid="mte:1"]'); await page.waitForTimeout(200);
      await page.fill('[data-mia="mte"]', 'Testb'); await page.fill('[data-mig2="mte"]', '30'); await page.click('[data-miadd="mte"]'); await page.waitForTimeout(200);
      await page.selectOption('#mrnk', 'ob'); await page.fill('#mrnh', '15:00'); await page.click('#mrnadd'); await page.waitForTimeout(250);
      const mob = await page.evaluate(() => (JR.cfg.mreg || []).filter(r => r.s === 'ob').map(r => ({ h: r.h, n: r.it.length, id: r.id })));
      await page.fill(`[data-mia="${mob[0].id}"]`, 'Testa'); await page.fill(`[data-mig2="${mob[0].id}"]`, '40'); await page.click(`[data-miadd="${mob[0].id}"]`); await page.waitForTimeout(250);
      await page.selectOption('#mrnk', 'ob'); await page.click('#mrnadd'); await page.waitForTimeout(150);
      const mob2 = await page.evaluate(() => { const r = JR.cfg.mreg.filter(x => x.s === 'ob'); return { n: r.length, it: r[0].it }; });
      ok('Pravidelná jídla: lze založit oběd (15:00), položka se přidá do něj, druhý oběd ne', mob.length === 1 && mob[0].h === '15:00' && mob[0].n === 0 && mob2.n === 1 && mob2.it.length === 1 && mob2.it[0].f === 't_a', JSON.stringify([mob, mob2]));
      const mit = await page.evaluate(() => { const r = JR.cfg.mreg[0].it; delete JR.cfg.mreg; delete JR.food.t_a; delete JR.food.t_b; return r; });
      ok('Pravidelná jídla: položky se zobrazí, jdou změnit, odebrat i přidat', mi0 === 2 && JSON.stringify(mit) === JSON.stringify([{ f: 't_a', g: 80 }, { f: 't_b', g: 30 }]), mi0 + ' ' + JSON.stringify(mit));
      await go(page, 'nast');
      // pravidelné počítadlo (káva): výchozí počet + množství; v Deníku 1×, klepnutí na − = vynechání, + přičte
      await page.selectOption('#ntreg', 'kava'); await page.click('#atreg'); await page.waitForTimeout(250);
      await page.fill('[data-trq="kava"]', '12 g mleté kávy'); await page.dispatchEvent('[data-trq="kava"]', 'change'); await page.waitForTimeout(250);
      const cfk = await calls(page, 'ghJournalCfg'), trk = JSON.parse(cfk[cfk.length - 1][2]).treg.kava;
      ok('Pravidelné počítadlo: káva s množstvím „12 g mleté kávy“ v cfg.treg', trk && trk.q === '12 g mleté kávy' && !trk.n, JSON.stringify(trk));
      ok('Pravidelné počítadlo: tagVal káva dnes = 1, bez zápisu dne; Vlivy 1', await page.evaluate(() => tagVal(TODAY(), 'kava') === 1 && factors().find(f => f.id === 't:kava').f(TODAY()) === 1));
      await go(page, 'denik'); await page.evaluate(() => { UI.jday = null; renderDenik(); });
      ok('Pravidelné počítadlo: chip kávy ukazuje 1 a ⟳', await page.$eval('[data-t="kava"]', e => e.querySelector('b').textContent === '1' && /⟳/.test(e.textContent)));
      await page.click('[data-t="kava"] [data-a="+"]'); await page.waitForTimeout(1000);
      dj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Pravidelné počítadlo: + přičte k výchozímu (2×)', dj.t.kava === 2 && !dj.tx, JSON.stringify(dj));
      await page.click('[data-t="kava"] [data-a="-"]'); await page.click('[data-t="kava"] [data-a="-"]'); await page.waitForTimeout(1000);
      dj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Pravidelné počítadlo: − na 0 = vynechání (tx), ne v t', (dj.tx || []).includes('kava') && !(dj.t || {}).kava, JSON.stringify(dj));
      await page.click('[data-t="kava"] [data-a="+"]'); await page.waitForTimeout(1000);
      dj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Pravidelné počítadlo: znovu + vrátí tx pryč, káva 1', dj.t.kava === 1 && !dj.tx, JSON.stringify(dj));
      await go(page, 'nast');
      // množství doplňků (1.11.2026): Nastavení „Kolik“ → chip v Deníku; Množství dnes přepíše jen ten den, shoda s výchozím = zpět
      await go(page, 'nast');
      await page.fill('[data-qn="vitamin_d3"]', '4'); await page.dispatchEvent('[data-qn="vitamin_d3"]', 'change'); await page.selectOption('[data-qu="vitamin_d3"]', 'kapsle'); await page.waitForTimeout(250);
      const cf3 = await calls(page, 'ghJournalCfg');
      ok('Množství doplňku: Nastavení (číslo + jednotka) → cfg q „4 kapsle“', JSON.parse(cf3[cf3.length - 1][2]).sup.find(s => s.id === 'vitamin_d3').q === '4 kapsle', JSON.stringify(cf3[cf3.length - 1]));
      await page.screenshot({ path: path.join(OUT, 'd-nast-q.png'), fullPage: true });
      // „Kolik“ je celkové množství; při dvou časech se dělí rovným dílem (4 kapsle → 2 + 2); název doplňku jde přepsat v řádku
      ok('Množství doplňku: dělení celku na časy (4 → 2 + 2, 6 ve 3 časech, 3 ve 2 časech po půlkách, 5 ve 3 časech nic, bez časů nic) + čtení textu', await page.evaluate(() => supSplit('4 kapsle', '10:00, 14:00') === '2 + 2' && supSplit('6', '6:00, 14:00, 20:00') === '2 + 2 + 2' && supSplit('3 kapsle', '10:00, 14:00') === '1,5 + 1,5' && supSplit('5 kapsle', '6:00, 14:00, 20:00') === '' && supSplit('2 kapsle', 'po snídani') === '' && qParse('2,5 ml').n === '2,5' && qParse('500 ml').u === 'ml' && qParse('1 kapsli').u === 'kapsle' && qParse('2×1').u === '' && qJoin('4', 'kapsle') === '4 kapsle' && qJoin('', 'g') === ''));
      await page.fill('[data-l="vitamin_d3"]', 'Vitamín D3 2000 IU'); await page.dispatchEvent('[data-l="vitamin_d3"]', 'change'); await page.waitForTimeout(250);
      const cf4 = await calls(page, 'ghJournalCfg');
      ok('Doplněk: přejmenování v Nastavení se uloží (id zůstane)', JSON.parse(cf4[cf4.length - 1][2]).sup.some(s => s.id === 'vitamin_d3' && s.l === 'Vitamín D3 2000 IU'));
      await page.fill('[data-l="vitamin_d3"]', '   '); await page.dispatchEvent('[data-l="vitamin_d3"]', 'change'); await page.waitForTimeout(150);
      ok('Doplněk: prázdný název se nepřijme (vrátí se původní)', await page.$eval('[data-l="vitamin_d3"]', e => e.value === 'Vitamín D3 2000 IU'));
      await go(page, 'denik'); await page.evaluate(() => { UI.jday = null; renderDenik(); });
      ok('Množství doplňku: chip v Deníku ukazuje celek i rozdělení na časy', await page.$eval('#jsup [data-s="vitamin_d3"]', e => /4 kapsle \(2 \+ 2\)/.test(e.textContent)), await page.$eval('#jsup [data-s="vitamin_d3"]', e => e.textContent));
      await page.evaluate(() => { const d = document.getElementById('jsq'); d.open = true; d.dispatchEvent(new Event('toggle')); });
      await page.fill('[data-sq="vitamin_d3"]', '1'); await page.dispatchEvent('[data-sq="vitamin_d3"]', 'change'); await page.waitForTimeout(1000);
      dj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Množství doplňku: úprava za den → den.sq „1 kapsle“ a chip ji ukáže', dj.sq && dj.sq.vitamin_d3 === '1 kapsle' && await page.$eval('#jsup [data-s="vitamin_d3"]', e => /1 kapsle/.test(e.textContent) && !/4 kapsle/.test(e.textContent)), JSON.stringify(dj));
      ok('Množství doplňku: Množství dnes zůstane otevřené po překreslení', await page.$eval('#jsq', e => e.open));
      await page.screenshot({ path: path.join(OUT, 'd-denik-sq.png'), fullPage: true });
      await page.fill('[data-sq="vitamin_d3"]', '4'); await page.dispatchEvent('[data-sq="vitamin_d3"]', 'change'); await page.waitForTimeout(1000);
      dj = JSON.parse((await calls(page, 'ghJournalSet')).pop()[3]);
      ok('Množství doplňku: shoda s výchozím = sq pryč', !dj.sq, JSON.stringify(dj));
      await go(page, 'nast');
      await page.screenshot({ path: path.join(OUT, 'd-nast.png'), fullPage: true });
      await page.click('#theme [data-v="graphite"]'); await page.waitForTimeout(150);
      ok('Nastavení: motiv Grafit', await page.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'graphite');
      await page.click('#theme [data-v="slate"]');
      ok('cloud desktop: bez chyb v konzoli', errs.length === 0, errs.slice(0, 3).join(' | '));
      await ctx.close();
    }
    // ── telefon 390 px a tablet 900 px ──
    {
      const { ctx, page, errs } = await cloud(browser, { vp: { width: 390, height: 844 } });
      ok('telefon: spodní lišta, bez boční a horní', await page.$eval('#bnav', e => getComputedStyle(e).display === 'flex') && await page.$eval('#tabs', e => getComputedStyle(e).display === 'none') && await page.$eval('#sidenav', e => getComputedStyle(e).display === 'none'));
      for (const p of PAGES) {
        if (await page.$(`#bnav [data-p="${p}"]`)) await page.click(`#bnav [data-p="${p}"]`); else await page.evaluate(x => go(x), p);
        await page.waitForTimeout(250);
        const w = await page.evaluate(() => document.documentElement.scrollWidth);
        ok(`telefon: ${p} se vejde na šířku (390 px)`, w <= 390, w + ' px');
        await page.screenshot({ path: path.join(OUT, `m-${p}.png`), fullPage: true });
      }
      for (const sp of ['bike', 'erg', 'otuz', 'other', 'run']) { await page.evaluate(x => { UI.sport = x; go('beh'); }, sp); await page.waitForTimeout(200);
        const w = await page.evaluate(() => document.documentElement.scrollWidth); ok(`telefon: Trénink ${sp} se vejde (390 px)`, w <= 390, w + ' px');
        if (sp === 'erg') await page.screenshot({ path: path.join(OUT, 'm-tren-erg.png'), fullPage: true }); }
      const segH = await page.$$eval('#tsport button', b => b.map(x => x.getBoundingClientRect().height));
      ok('telefon: přepínač sportů ≥ 44 px', segH.every(h => h >= 44), segH.join(','));
      const tgt = await page.$$eval('#bnav .bnav-i', b => b.map(x => x.getBoundingClientRect().height));
      ok('telefon: dotykové plochy lišty ≥ 44 px', tgt.every(h => h >= 44), tgt.join(','));
      ok('telefon: bez chyb', errs.length === 0, errs.join(' | '));
      await ctx.close();
      const t = await cloud(browser, { vp: { width: 900, height: 1100 } });
      ok('tablet: horní pás sekcí', await t.page.$eval('#tabs', e => getComputedStyle(e).display === 'flex'));
      await t.page.screenshot({ path: path.join(OUT, 't-dnes.png'), fullPage: false });
      await t.ctx.close();
    }
    // ── stará data, chyba, chybějící deník ──
    {
      const { ctx, page, errs } = await cloud(browser, { reply: { ageH: 40, stale: true } });
      ok('stará data: upozornění + vykreslení', /stará 40 h/.test(await txt(page, '#note')) && (await page.$$('#p-dnes .kpi')).length === 6);
      ok('stará data: bez chyb', errs.length === 0, errs.join(' | '));
      await ctx.close();
      const e2 = await cloud(browser, { reply: { ok: false, data: null, error: 'Na Disku zatím není Garmin Data/garmin-data.json' } });
      ok('chybějící data: srozumitelná hláška', /Na Disku zatím není/.test(await txt(e2.page, '#note')));
      await e2.ctx.close();
      const e3 = await cloud(browser, { reply: { journal: undefined, journalErr: 'SyntaxError' } });
      ok('nečitelný deník: upozornění, zbytek běží', /Deník se nepodařilo načíst/.test(await txt(e3.page, '#note')) && (await e3.page.$$('#p-dnes .kpi')).length === 6);
      ok('nečitelný deník: bez chyb', e3.errs.length === 0, e3.errs.join(' | '));
      await e3.ctx.close();
      const e4 = await cloud(browser, { reply: { zdravi: undefined } });
      await e4.page.evaluate(() => { UI.zd = 'cll'; go('zdravi'); }); await e4.page.waitForTimeout(250);
      ok('bez garmin-zdravi.json: CLL řekne odkud data, Imunita z hodinek běží', /garmin-zdravi\.json/.test(await txt(e4.page, '#p-zdravi')) && await e4.page.evaluate(() => { UI.zd = 'imun'; renderZdravi(); return document.querySelectorAll('#zdweek tbody tr').length >= 5; }));
      ok('bez garmin-zdravi.json: bez chyb', e4.errs.length === 0, e4.errs.join(' | '));
      await e4.ctx.close();
    }
    // ── B) lokálně: file:// + garmin_server.py ──
    {
      const td = fs.mkdtempSync(path.join(os.tmpdir(), 'garmin-'));
      const db = path.join(td, 'garmin.db');
      cp.execFileSync('python3', ['-c', `import sys;sys.path.insert(0,${JSON.stringify(__dirname)});import test_local;test_local.make_db(${JSON.stringify(db)})`]);
      const exp = path.join(td, 'Garmin Data');
      const env = Object.assign({}, process.env, { GARMIN_DB: db, GARMIN_SETTINGS_DIR: exp, PYTHONUTF8: '1' });
      const srv = cp.spawn('python3', ['-c', 'import garmin_server as g;from http.server import HTTPServer;HTTPServer(("localhost",8765),g.Handler).serve_forever()'], { cwd: path.join(ROOT, 'local'), env });
      await new Promise(r => setTimeout(r, 1200));
      try {
        const fileHtml = path.join(td, 'garmin-dashboard.html'); fs.writeFileSync(fileHtml, html);
        const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } }); await routes(ctx);
        const page = await ctx.newPage(), errs = watch(page);
        await page.goto('file://' + fileHtml, { waitUntil: 'load' });
        await page.evaluate(() => localStorage.setItem('garmin_vst_zones', JSON.stringify({ z1: 25, z2: 29, avgDays: 7 })));
        await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(1500);
        const sf = path.join(exp, 'garmin-settings.json'), st0 = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : {};
        ok('lokálně: migrace zón z prohlížeče na Disk', st0.garmin_vst_zones && JSON.parse(st0.garmin_vst_zones).z1 === 25, JSON.stringify(st0).slice(0, 150));
        ok('lokálně: Dnes vykreslen', (await page.$$('#p-dnes .kpi')).length === 6 && /ze 100/.test(await txt(page, '#p-dnes')));
        // po obnovení stránky zůstane poslední záložka (i bez #hash v adrese)
        await go(page, 'jidlo'); await page.goto('file://' + fileHtml, { waitUntil: 'load' }); await page.waitForTimeout(1200);
        ok('Po obnovení zůstane poslední záložka (Jídlo)', await page.$eval('.page.active', e => e.id) === 'p-jidlo');
        await go(page, 'dnes');
        await page.click('#quick [data-t="stres"]'); await page.waitForTimeout(1100);
        const jf = path.join(exp, 'garmin-journal.json'), jj = fs.existsSync(jf) ? JSON.parse(fs.readFileSync(jf, 'utf8')) : {};
        ok('lokálně: deník se uloží do garmin-journal.json', Object.values(jj.days || {}).some(d => d.t && d.t.stres === 1), JSON.stringify(jj).slice(0, 150));
        await go(page, 'trendy');
        ok('lokálně: Trendy HRV z nocí a historie', await page.evaluate(() => !!CH && CH.data.datasets[0].data.some(v => v != null)));
        await go(page, 'vlivy'); await go(page, 'denik'); await go(page, 'nast');
        ok('lokálně: bez chyb', errs.length === 0, errs.slice(0, 3).join(' | '));
        await ctx.close();
      } finally { srv.kill(); }
    }
    // ── Apps Script: pojistky ──
    {
      const gs = fs.readFileSync(path.join(ROOT, 'apps-script/garmin-apps-script.gs'), 'utf8');
      ok('gs: obsahuje function selfUpdate( a function doGet(', gs.includes('function selfUpdate(') && gs.includes('function doGet('));
      const w = gsCtx.wrapScripts_(html);
      ok('gs: obal nenechá ve skriptech „//“ ani „<“', !/s\.text="[^"]*\/\//.test(w) && !/s\.text="[^"]*</.test(w));
    }
  } finally { await browser.close(); }
  console.log(fails ? `\n${fails} FAIL` : '\nvše OK');
  process.exit(fails ? 1 : 0);
})();
