// ══════════ JÍDLO — databáze jídel, kalorie a makroživiny, váha (Pavel 30.10.2026) ══════════
// Databáze JR.food { id: { l, por g, porL, k kcal / 100 g, p bílkoviny, f tuky, c sacharidy (g / 100 g), src, at } } — hodnoty dohledává Claude
// (kaloricketabulky.cz / USDA, zdroj v src), Pavel je opravuje. Jídlo dne: day.m[].it [{ f: id, g: gramy }], váha day.kg, cíle JR.cfg.goal { k, p, f, c }.
const NUT = [['k', 'Kalorie', 'kcal', 0], ['p', 'Bílkoviny', 'g', 0], ['f', 'Tuky', 'g', 0], ['c', 'Sacharidy', 'g', 0]];
const MEAL_BY_H = h => h < 10 ? 'sn' : h < 15 ? 'ob' : h < 18 ? 'sv' : 've';
const nowHM = () => { const n = new Date(); return String(n.getHours()).padStart(2, '0') + ':' + String(n.getMinutes()).padStart(2, '0'); };
const foodOf = id => (JR.food || {})[id] || null;
const itemNut = it => { if (it && it.q) return { k: +it.q.k || 0, p: +it.q.p || 0, f: +it.q.f || 0, c: +it.q.c || 0 }; const f = foodOf(it.f); if (!f) return null; const q = (+it.g || 0) / 100; return { k: (f.k || 0) * q, p: (f.p || 0) * q, f: (f.f || 0) * q, c: (f.c || 0) * q }; };
// součty dne z položek databáze (null = ten den žádné položky — Vlivy ho pak nepočítají)
function nutDay(d) {
  const j = JR.days[d]; if (!j || !(j.m || []).some(m => (m.it || []).length)) return null;
  const s = { k: 0, p: 0, f: 0, c: 0, n: 0, late: 0, eveC: 0, unk: 0 };
  (j.m || []).forEach(m => (m.it || []).forEach(it => { const v = itemNut(it); if (!v) { s.unk++; return; } s.n++;
    ['k', 'p', 'f', 'c'].forEach(k => { s[k] += v[k]; });
    if ((m.h || '') >= '20:00') s.late += v.k;
    if (m.s === 've' || (m.h || '') >= '18:00') s.eveC += v.c; }));
  return s;
}
const goals = () => (JR.cfg && JR.cfg.goal) || {};
function foodUse(days) {
  const u = {}, from = addD(TODAY(), -(days || 120));
  Object.keys(JR.days).forEach(d => { if (d < from) return; (JR.days[d].m || []).forEach(m => (m.it || []).forEach(it => { if (it.f) u[it.f] = (u[it.f] || 0) + 1; })); });
  return u;
}
const bfOf = d => { const j = JR.days[d]; return j && j.bf != null ? +j.bf : null; };
const kgOf = d => { const j = JR.days[d]; return j && j.kg != null ? +j.kg : null; };
function kgSeries(n) { const out = []; for (let i = n - 1; i >= 0; i--) { const d = addD(TODAY(), -i); out.push(kgOf(d)); } return out; }
function lastKg() { const ks = Object.keys(JR.days).filter(d => JR.days[d].kg != null).sort(); return ks.length ? { d: ks[ks.length - 1], kg: +JR.days[ks[ks.length - 1]].kg } : null; }
const kc = v => v == null ? '—' : fmt(Math.round(v));
const g1 = v => v == null ? '—' : fmt(Math.round(v));

async function foodSave(id, obj) {
  try {
    const r = CLOUD ? await gsRun('ghFoodSet', CLOUD.key, id, obj == null ? null : JSON.stringify(obj))
      : await (await fetch(`${API}/food`, { method: 'POST', body: JSON.stringify({ id: id, food: obj }), headers: { 'Content-Type': 'text/plain' } })).json();
    if (!r.ok) throw new Error(r.error || 'neznámá chyba');
    JR.food = JR.food || {}; if (obj == null) delete JR.food[id]; else JR.food[id] = r.food || Object.assign({}, obj);
    toast(obj == null ? 'Jídlo smazáno' : 'Jídlo uloženo'); return true;
  } catch (e) { toast('Neuloženo: ' + (e.message || e)); return false; }
}
const foodIdOf = l => String(l || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

// ── souhrn pro Dnes a Deník (jeden řádek) ──
function nutLine(d) {
  const N = nutDay(d), G = goals(); if (!N) return '';
  return `<b>${kc(N.k)}</b>${G.k ? ' / ' + kc(G.k) : ''} kcal · B ${g1(N.p)} g · T ${g1(N.f)} g · S ${g1(N.c)} g`;
}

// ── záložka Jídlo ──
// I-017 Zopakovat celé jídlo (MyFitnessPal „Remember meal“, Cronometer kopírování dne): posledních 14 dní před zobrazeným dnem,
// každé složení jen jednou, bez pravidelných jídel (r) — jedno klepnutí přidá všechny položky do zvoleného jídla dne
function recentMeals(d, n) {
  const out = [], seen = new Set();
  for (let i = 1; i <= 14 && out.length < n; i++) { const dd = addD(d, -i), j = jDay(dd); if (!j) continue;
    (j.m || []).forEach(m => { if (m.r || !(m.it || []).length || out.length >= n) return; const key = m.it.map(x => x.f + ':' + x.g).sort().join('|'); if (seen.has(key)) return; seen.add(key);
      out.push({ d: dd, m: m, k: m.it.reduce((a, it) => { const v = itemNut(it); return a + (v ? v.k : 0); }, 0) }); }); }
  return out;
}

// ── Zapisovač 2.0 (14.12.2026, Pavel: „deep dive aplikací na zadávání jídla a kompletně předělej“) ──
// Vzor: MacroFactor (hledání s okamžitými výsledky, přidání jedním klepnutím, úprava množství před přidáním, Quick add), MyNetDiary
// (nejméně akcí), Cronometer / MyFitnessPal (kopie dne, „Obvykle k snídani“), Open Food Facts (čárový kód → nové jídlo se zdrojem).
const nrm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
// pořadí jídel pro druh jídla: použití v tomto druhu za 90 dní × 3 + použití celkem + bonus za posledních 7 dní
function foodRank(kind, ref) {
  ref = ref || TODAY(); const sc = {}, from = addD(ref, -90), wk = addD(ref, -7);
  Object.keys(JR.days).forEach(d => { if (d < from || d > ref) return; (JR.days[d].m || []).forEach(m => (m.it || []).forEach(it => { if (!it.f || !foodOf(it.f)) return;
    sc[it.f] = (sc[it.f] || 0) + (m.s === kind ? 3 : 1) + (d >= wk ? 1 : 0); })); });
  return sc;
}
function foodSearch(q, kind, n) {
  const toks = nrm(q).split(/\s+/).filter(Boolean), sc = foodRank(kind);
  return Object.keys(JR.food || {}).filter(id => { const h = nrm(JR.food[id].l) + ' ' + id; return toks.every(t => h.includes(t)); })
    .sort((a, b) => { const sa = nrm(JR.food[a].l).startsWith(toks[0] || '') ? 1 : 0, sb = nrm(JR.food[b].l).startsWith(toks[0] || '') ? 1 : 0;
      return (sb - sa) * 1000 + (sc[b] || 0) - (sc[a] || 0) || (JR.food[a].l > JR.food[b].l ? 1 : -1); }).slice(0, n || 8);
}
const porK = f => f ? (f.k || 0) * (f.por || 100) / 100 : 0;
const porTxt = f => f ? (f.porL ? esc(f.porL) + ' · ' : '') + fmt(f.por || 100) + ' g' : '';
function fresRow(id) {
  const f = JR.food[id], open = UI.fpick === id, g = open ? (UI.fpg || Math.round(f.por || 100)) : 0;
  return `<div class="fres-r${open ? ' on' : ''}" data-fr="${esc(id)}"><button type="button" class="fres-m" data-fpick="${esc(id)}"><span class="fres-n">${esc(f.l)}</span><span class="xs muted">${porTxt(f)} · ${kc(porK(f))} kcal</span></button>
    <button type="button" class="btn fres-add" data-fadd="${esc(id)}" aria-label="Přidat ${esc(f.l)}">+</button>
    ${open ? `<div class="fres-ed"><div class="chips">${[[0.5, '½'], [1, '1'], [1.5, '1½'], [2, '2']].map(([x, l]) => `<button type="button" class="chip" data-fmul="${x}">${l}× porce</button>`).join('')}</div>
      <div class="row-add"><input type="number" id="fpg" min="1" max="3000" step="1" inputmode="numeric" value="${g}" aria-label="Gramy"><span class="xs muted">g</span>
      <span class="fit-k" id="fpk">${kc((f.k || 0) * g / 100)} kcal · B ${g1((f.p || 0) * g / 100)} g</span><button type="button" class="btn btn-primary" id="fpadd">Přidat</button></div></div>` : ''}</div>`;
}
function fresHtml(kind) {
  const q = UI.fsq || '';
  if (!q.trim()) { const sc = foodRank(kind), ids = Object.keys(sc).sort((a, b) => sc[b] - sc[a]).slice(0, 6);
    return ids.length ? `<div class="lbl">Obvykle k ${esc(({ sn: 'snídani', ob: 'obědu', ve: 'večeři', sv: 'svačině' })[kind] || 'jídlu')}</div>${ids.map(fresRow).join('')}` : ''; }
  const ids = foodSearch(q, kind, 8);
  return ids.length ? ids.map(fresRow).join('') : `<div class="sm muted" style="padding:var(--sp-2) 0">„${esc(q)}“ v databázi není. <button type="button" class="btn" id="fnewq">Založit nové jídlo</button> nebo ho nadiktuj Claudovi — dohledá hodnoty se zdrojem.</div>`;
}
// čárový kód → Open Food Facts (veřejná databáze, licence ODbL; hodnoty na 100 g) → předvyplněný formulář nového jídla
async function offLookup(ean) {
  ean = String(ean || '').replace(/\D/g, ''); if (ean.length < 8) throw new Error('čárový kód má mít 8–14 číslic');
  const r = await fetch('https://world.openfoodfacts.org/api/v2/product/' + ean + '.json?fields=product_name,product_name_cs,brands,nutriments,serving_quantity,quantity');
  if (!r.ok) throw new Error('Open Food Facts neodpověděl (' + r.status + ')');
  const j = await r.json(); if (!j || j.status !== 1 || !j.product) throw new Error('výrobek ' + ean + ' v Open Food Facts není');
  const p = j.product, n = p.nutriments || {}, num1 = v => v == null || v === '' || !isFinite(+v) ? null : Math.round(+v * 10) / 10;
  const kcal = n['energy-kcal_100g'] != null ? +n['energy-kcal_100g'] : n.energy_100g != null ? +n.energy_100g / 4.184 : null;
  return { l: [p.product_name_cs || p.product_name, p.brands && String(p.brands).split(',')[0]].filter(Boolean).join(' ').slice(0, 60) || 'Výrobek ' + ean,
    por: num1(p.serving_quantity) || 100, porL: p.quantity ? 'balení ' + String(p.quantity).slice(0, 20) : '', k: kcal == null ? null : Math.round(kcal),
    p: num1(n.proteins_100g), f: num1(n.fat_100g), c: num1(n.carbohydrates_100g), src: 'https://world.openfoodfacts.org/product/' + ean };
}
const itemL = x => x.q ? (x.l || 'jen kalorie') : (foodOf(x.f) || { l: '?' }).l;
function renderJidlo() {
  const d = UI.jday || TODAY(), j = jEdit(d), N = nutDay(d), G = goals(), x = BYD[d] || {}, use = foodUse(120);
  const tgt = UI.fmeal || MEAL_BY_H(new Date().getHours());
  const rk = foodRank(tgt, d), top = Object.keys(JR.food || {}).sort((a, b) => (rk[b] || 0) - (rk[a] || 0) || (use[b] || 0) - (use[a] || 0) || (JR.food[a].l > JR.food[b].l ? 1 : -1)).slice(0, 10);
  const tiles = NUT.map(([k, l, u]) => { const v = N ? N[k] : null, gl = G[k] || null, pct = v != null && gl ? Math.min(100, v / gl * 100) : null;
    const over = k === 'k' && gl && v > gl * 1.1, low = k === 'p' && gl && v != null && d < TODAY() && v < gl * 0.8;
    return `<div class="card nt"><div class="kpi-top"><span class="lbl">${l}</span>${over ? pill('nad cílem', 'amber') : low ? pill('málo', 'amber') : ''}</div>
      <div class="kpi-v">${v == null ? '—' : fmt(Math.round(v))}<small>${u}</small></div><div class="kpi-s">${gl ? 'cíl ' + fmt(gl) + ' ' + u : 'cíl nenastaven'}</div>
      <div class="nbar"><i style="width:${pct == null ? 0 : pct}%"></i></div></div>`; }).join('');
  const burn = num(x.kc), bal = N && burn != null ? N.k - burn : null;
  const en = N ? [['B', N.p * 4, '--blue'], ['T', N.f * 9, '--purple'], ['S', N.c * 4, '--teal']] : [], enT = en.reduce((a, e) => a + e[1], 0) || 1;
  // Jídla dne: snídaně, oběd, večeře vždy a v tomto pořadí (chybějící = „nezadáno“ + Zadat), pak svačiny; index bloku zůstává z dat dne
  const ents = j.m.map((m, i) => ({ m: m, i: i })), kindL = k => (MEAL_S.find(x => x[0] === k) || [0, k])[1];
  const meals = ['sn', 'ob', 've'].map(k => { const e = ents.filter(x => x.m.s === k);
      return e.length ? e.map(x => mealBlock(x.m, x.i)).join('') : `<div class="fmeal fmeal-ph"><div class="fmeal-h"><b>${kindL(k)}</b>${pill('nezadáno', 'amber')}<button class="btn" data-enter="${k}">Zadat</button></div></div>`; }).join('')
    + ents.filter(x => !MEAL_ONCE.includes(x.m.s)).map(x => mealBlock(x.m, x.i)).join('');
  // přehled dne: snídaně / oběd / večeře vždy, svačina jen když je zadaná
  const dayRows = MEAL_S.filter(([k]) => k !== 'sv' || j.m.some(m => m.s === 'sv' && mealHas(m))).map(([k, l]) => {
    const ms = j.m.filter(m => m.s === k && mealHas(m)), kcal = ms.reduce((a, m) => a + (m.it || []).reduce((b, it) => { const v = itemNut(it); return b + (v ? v.k : 0); }, 0), 0);
    const hs = ms.map(m => m.h).filter(Boolean).sort().join(', ');
    return `<tr><td>${l}</td><td>${ms.length ? 'zadáno' + (ms.some(m => m.r) ? ' ⟳' : '') : pill('nezadáno', 'amber')}</td><td>${hs ? esc(hs) : '—'}</td><td class="num">${ms.length && kcal ? kc(kcal) : '—'}</td>
      <td>${ms.length ? '' : `<button class="btn" data-enter="${k}">Zadat</button>`}</td></tr>`; }).join('');
  const rep = recentMeals(d, 6);
  const left = N && G.k ? G.k - N.k : null, yd = jDay(addD(d, -1)), yMeals = yd ? (yd.m || []).filter(m => !m.r && (m.it || []).length).length : 0;
  const rem = G.k ? (left == null ? 'zbývá ' + kc(G.k) + ' kcal' : left >= 0 ? 'zbývá ' + kc(left) + ' kcal' : kc(-left) + ' kcal nad cílem') + (G.p ? ' · B ' + (N ? g1(Math.max(0, G.p - N.p)) : g1(G.p)) + ' g' : '') : (N ? kc(N.k) + ' kcal' : 'zatím nic');
  const lk = lastKg(), ks = kgSeries(90), k7 = (() => { const v = kgSeries(7).filter(v => v != null); return v.length ? avg(v) : null; })();
  const k30 = (() => { const a = kgSeries(37).slice(0, 7).filter(v => v != null); return a.length && k7 != null ? k7 - avg(a) : null; })();
  $('p-jidlo').innerHTML = `
  <div class="page-head"><div><div class="page-t">Jídlo</div><div class="page-s">Kalorie a makroživiny z tvé databáze jídel. Nadiktuj Claudovi v chatu, co jsi jedl — doplní to sem.</div></div>
    <div class="daynav"><button class="btn" id="fprev" aria-label="Předchozí den">‹</button><div class="daynav-t">${esc(cap(dLong(d)))}</div>
    <button class="btn" id="fnext" aria-label="Další den" ${d >= TODAY() ? 'disabled' : ''}>›</button>${d !== TODAY() ? '<button class="btn btn-ghost" id="ftoday">Dnes</button>' : ''}</div></div>
  <div class="grid g-nut">${tiles}</div>
  <div class="card flog" id="flog"><div class="card-h"><div class="card-t">Zapsat jídlo</div><span class="card-s">${rem}</span></div>
    <div class="seg" id="ftgt">${MEAL_S.map(([k, l]) => `<button data-v="${k}" class="${k === tgt ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="row-add fsrch" style="margin-top:var(--sp-3)"><input id="fsearch" type="search" placeholder="Hledej jídlo — např. tvaroh, kaše…" autocomplete="off" enterkeyhint="done" value="${esc(UI.fsq || '')}"><button class="btn" id="fadd">Přidat</button></div>
    <div class="fres" id="fres">${fresHtml(tgt)}</div>
    <div class="ftools"><button type="button" class="btn btn-ghost" id="fqk">+ Jen kalorie</button><button type="button" class="btn btn-ghost" id="fbar">Čárový kód</button>${yMeals ? `<button type="button" class="btn btn-ghost" id="fcopy">Jako včera (${yMeals} ${yMeals === 1 ? 'jídlo' : yMeals < 5 ? 'jídla' : 'jídel'})</button>` : ''}</div>
    ${UI.fqk ? `<div class="fform" id="fqkf"><div class="fform-g"><label><span class="lbl">Co (volitelně)</span><input type="text" id="fqkl" maxlength="40" placeholder="např. koláč v práci"></label>${NUT.map(([k, l, u]) => `<label><span class="lbl">${l} (${u})</span><input type="number" min="0" step="1" inputmode="numeric" data-fqk="${k}"></label>`).join('')}</div>
      <div class="fform-a"><button class="btn btn-primary" id="fqksave">Přidat</button><button class="btn btn-ghost" id="fqkx">Zrušit</button></div><div class="xs muted">Když jídlo nechceš zakládat do databáze. Vlivy a součty dne ho počítají.</div></div>` : ''}
    ${UI.fbar ? `<div class="fform" id="fbarf"><div class="row-add"><input id="fean" inputmode="numeric" placeholder="číslo pod čárovým kódem (EAN)" autocomplete="off">${'BarcodeDetector' in window ? '<button type="button" class="btn" id="fcam">Vyfotit</button>' : ''}<button class="btn btn-primary" id="feango">Najít</button><button class="btn btn-ghost" id="fbarx">Zrušit</button></div>
      <video id="fvid" playsinline muted style="display:none;width:100%;max-height:220px;border-radius:var(--r-md);margin-top:var(--sp-2)"></video>
      <div class="xs muted">Hodnoty z Open Food Facts (veřejná databáze výrobků) se předvyplní do nového jídla — před uložením je zkontroluj podle etikety.</div></div>` : ''}
    <div class="chips" id="fquick" style="margin-top:var(--sp-3)">${top.length ? top.map(id => `<button type="button" class="chip" data-qf="${esc(id)}">${esc(JR.food[id].l)}<small class="muted">${esc(JR.food[id].porL || fmt(JR.food[id].por) + ' g')}</small></button>`).join('') : '<span class="muted sm">Databáze je prázdná — přidej jídla dole nebo je nadiktuj Claudovi.</span>'}</div>
    ${rep.length ? `<div class="lbl" style="margin-top:var(--sp-3)">Zopakovat celé jídlo</div><div class="chips" id="frep">${rep.map((r, i) => `<button type="button" class="chip" data-rep2="${i}" title="${esc(r.m.it.map(x => itemL(x) + ' ' + (x.q ? '' : x.g + ' g')).join(', '))}">${esc(kindL(r.m.s))} ${esc(dShort(r.d))}<small class="muted">${esc(r.m.it.map(itemL).slice(0, 2).join(', ') + (r.m.it.length > 2 ? ' +' + (r.m.it.length - 2) : ''))} · ${kc(r.k)} kcal</small></button>`).join('')}</div>` : ''}</div>
  <div class="card"><div class="card-h"><div class="card-t">Jídla dne</div><button class="btn" id="faddm">+ Jídlo</button></div>
    <div class="fmeals" id="fmeals">${meals}</div></div>
  <div class="grid g-2">
    <div class="card"><div class="card-h"><div class="card-t">Bilance s Garminem</div><span class="save-st" id="jst"></span></div>
      ${burn == null ? '<div class="muted sm">Spálené kalorie z hodinek pro tento den zatím nejsou (doplní se po syncu).</div>' : `<div class="bal">
        <div><span class="lbl">Snědeno</span><b>${N ? kc(N.k) : '—'}</b></div><div><span class="lbl">Spáleno (Garmin)</span><b>${kc(burn)}</b><small class="xs muted">aktivní ${kc(num(x.ka))}</small></div>
        <div><span class="lbl">${bal == null ? 'Rozdíl' : bal < 0 ? 'Deficit' : 'Přebytek'}</span><b>${bal == null ? '—' : fmt(Math.abs(Math.round(bal)))}</b></div></div>`}
      ${N ? `<div class="lbl" style="margin-top:var(--sp-3)">Energie z makroživin</div><div class="ebar">${en.map(e => `<i style="width:${(e[1] / enT * 100).toFixed(1)}%;background:${tok(e[2])}" title="${e[0]}"></i>`).join('')}</div>
        <div class="legend">${en.map(e => `<span><i style="background:${tok(e[2])}"></i>${e[0] === 'B' ? 'Bílkoviny' : e[0] === 'T' ? 'Tuky' : 'Sacharidy'} ${fmt(Math.round(e[1] / enT * 100))} %</span>`).join('')}</div>` : ''}
      ${N && N.unk ? `<div class="xs" style="color:var(--amber);margin-top:var(--sp-2)">${N.unk} položek odkazuje na jídlo, které v databázi už není.</div>` : ''}</div>
    <div class="card"><div class="card-h"><div class="card-t">Váha</div><span class="card-s">${lk ? 'poslední ' + esc(dShort(lk.d)) : 'zatím žádná'}</span></div>
      <div class="kgrow"><label class="lbl" for="fkg">Váha ${esc(dShort(d))}</label><input type="number" id="fkg" step="0.1" min="30" max="250" inputmode="decimal" value="${j.kg != null ? j.kg : ''}" placeholder="kg"></div>
      <div class="sm t2" style="margin-top:var(--sp-2)">Ø 7 dní ${k7 == null ? '—' : fmt(k7, 1) + ' kg'}${k30 != null ? ' · za měsíc ' + sgn(k30, 1) + ' kg' : ''}${(() => { const b = Object.keys(JR.days).filter(x => JR.days[x].bf != null).sort().pop(); return b ? ' · tuk ' + fmt(JR.days[b].bf, 1) + ' % (' + esc(dShort(b)) + ')' : ''; })()}</div>${spark(ks, tok('--blue'))}</div>
  </div>
  ${foodDbHtml(use)}
  <div class="card"><div class="card-h"><div class="card-t">Denní cíle</div><span class="card-s">prázdné = bez cíle</span></div>
    <div class="goals">${NUT.map(([k, l, u]) => `<label><span class="lbl">${l}</span><input type="number" min="0" step="1" data-goal="${k}" value="${G[k] || ''}" placeholder="${u}"></label>`).join('')}</div>
    <div class="xs muted" style="margin-top:var(--sp-2)">Orientační — cíle nastavuješ ty${lk ? `; při ${fmt(lk.kg, 1)} kg je 1,6 g bílkovin / kg ≈ ${fmt(Math.round(lk.kg * 1.6))} g` : ''}.</div></div>`;
  bindJidlo(d);
  $('p-jidlo').querySelectorAll('[data-enter]').forEach(b => b.onclick = () => { UI.fmeal = b.dataset.enter; renderJidlo();
    const el = $('fsearch'); if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } });
}
function mealBlock(m, i) {
  const items = (m.it || []).map((it, k) => { const f = foodOf(it.f), v = itemNut(it);
    if (it.q) return `<div class="fit" data-k="${k}"><span class="fit-n">${esc(it.l || 'Jen kalorie')} <span class="xs muted">rychlé zadání</span></span><span></span><span></span>
      <span class="fit-k">${kc(v.k)} kcal</span><button class="btn btn-ghost" data-rmi="${k}" aria-label="Odebrat položku">✕</button></div>`;
    return `<div class="fit" data-k="${k}"><span class="fit-n">${f ? esc(f.l) : '<i class="muted">neznámé jídlo</i>'}</span>
      <input type="number" min="1" max="3000" step="1" inputmode="numeric" value="${it.g}" aria-label="Gramy"><span class="xs muted">g</span>
      <span class="fit-k">${v ? kc(v.k) + ' kcal' : '—'}</span><button class="btn btn-ghost" data-rmi="${k}" aria-label="Odebrat položku">✕</button></div>`; }).join('');
  const mk = (m.it || []).reduce((a, it) => { const v = itemNut(it); return a + (v ? v.k : 0); }, 0);
  return `<div class="fmeal" data-i="${i}"><div class="fmeal-h"><select aria-label="Jídlo">${MEAL_S.map(([k, l]) => `<option value="${k}"${m.s === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
    <input type="time" value="${esc(m.h || '')}" aria-label="Čas"><input class="fmeal-w" type="text" value="${esc(m.w || '')}" placeholder="poznámka (volitelně)" aria-label="Poznámka k jídlu">
    <span class="fit-k">${mk ? kc(mk) + ' kcal' : ''}</span>${(m.it || []).length ? (m.r ? '<span class="xs muted" title="Doplněno z pravidelného jídla">⟳</span>' : `<button class="btn btn-ghost" data-rep="${i}" title="Každý pracovní den doplnit samo">Opakovat Po–Pá</button>`) : ''}<button class="btn btn-ghost" data-rmm="${i}" aria-label="Odebrat jídlo">✕</button></div>${items}</div>`;
}
function foodDbHtml(use) {
  const q = (UI.fq || '').toLowerCase(), ids = Object.keys(JR.food || {}).filter(id => !q || JR.food[id].l.toLowerCase().includes(q))
    .sort((a, b) => (use[b] || 0) - (use[a] || 0) || (JR.food[a].l > JR.food[b].l ? 1 : -1));
  const ed = UI.fed;
  const form = ed ? foodForm(ed === '+' ? (UI.fprefill || { l: UI.fnew || '', por: 100 }) : JR.food[ed] || {}, ed) : '';
  return `<div class="card" id="fdb"><div class="card-h"><div class="card-t">Databáze jídel <span class="muted">${Object.keys(JR.food || {}).length}</span></div><button class="btn" id="fnew">+ Nové jídlo</button></div>
    ${form}<div class="row-add"><input id="fq" placeholder="Filtrovat…" value="${esc(UI.fq || '')}" autocomplete="off"></div>
    ${ids.length ? `<div class="tbl-wrap"><table data-nogrid><thead><tr><th>Jídlo</th><th>Porce</th><th>kcal / 100 g</th><th>B</th><th>T</th><th>S</th><th>Použito</th><th></th></tr></thead><tbody>
    ${ids.map(id => { const f = JR.food[id]; return `<tr><td>${esc(f.l)}${f.src ? `<div class="xs muted">${/^https?:/.test(f.src) ? `<a class="lnk" href="${esc(f.src)}" target="_blank" rel="noopener">zdroj</a>` : esc(f.src)}</div>` : ''}</td>
      <td>${esc(f.porL ? f.porL + ' · ' : '')}${fmt(f.por)} g</td><td>${fmt(f.k)}</td><td>${fmt(f.p, 1)}</td><td>${fmt(f.f, 1)}</td><td>${fmt(f.c, 1)}</td><td>${use[id] || 0}×</td>
      <td><button class="btn btn-ghost" data-fed="${esc(id)}">Upravit</button></td></tr>`; }).join('')}</tbody></table></div>` : '<div class="muted sm">Nic nenalezeno.</div>'}</div>`;
}
function foodForm(f, id) {
  const fld = (k, l, step) => `<label><span class="lbl">${l}</span><input type="${k === 'l' || k === 'porL' || k === 'src' ? 'text' : 'number'}" ${step ? `step="${step}" min="0"` : ''} data-ff="${k}" value="${esc(f[k] != null ? f[k] : '')}"></label>`;
  return `<div class="fform"><div class="fform-g">${fld('l', 'Název')}${fld('porL', 'Porce (popis)')}${fld('por', 'Porce (g)', '1')}${fld('k', 'kcal / 100 g', '1')}
    ${fld('p', 'Bílkoviny / 100 g', '0.1')}${fld('f', 'Tuky / 100 g', '0.1')}${fld('c', 'Sacharidy / 100 g', '0.1')}${fld('src', 'Zdroj (odkaz / etiketa)')}</div>
    <div class="fform-a"><button class="btn btn-primary" id="fsave">Uložit</button><button class="btn btn-ghost" id="fcancel">Zrušit</button>${id !== '+' ? '<button class="btn btn-ghost" id="fdel" style="margin-left:auto">Smazat</button>' : ''}</div></div>`;
}
function bindJidlo(d) {
  const P = $('p-jidlo');
  $('fprev').onclick = () => { UI.jday = addD(d, -1); renderJidlo(); };
  $('fnext').onclick = () => { if (d < TODAY()) { UI.jday = addD(d, 1); renderJidlo(); } };
  if ($('ftoday')) $('ftoday').onclick = () => { UI.jday = null; renderJidlo(); };
  $('ftgt').querySelectorAll('button').forEach(b => b.onclick = () => { UI.fmeal = b.dataset.v; UI.fpick = null; renderJidlo(); });
  const rep = recentMeals(d, 6);
  P.querySelectorAll('[data-rep2]').forEach(b => b.onclick = () => { const r = rep[+b.dataset.rep2]; if (!r) return; const jj = jEdit(d), s = UI.fmeal || MEAL_BY_H(new Date().getHours());
    let m = jj.m.filter(x => x.s === s).pop(); if (!m) { m = { s: s, h: d === TODAY() ? nowHM() : '', w: '' }; jj.m.push(m); }
    m.it = (m.it || []).concat(r.m.it.map(x => ({ f: x.f, g: x.g }))); jPut(d, jj); renderJidlo(); toast('Přidáno: ' + r.m.it.length + ' položek'); });
  const kindNow = () => UI.fmeal || MEAL_BY_H(new Date().getHours());
  const addTo = (items, msg) => { const jj = jEdit(d), s = kindNow(); let m = jj.m.filter(x => x.s === s).pop();
    if (!m) { m = { s: s, h: d === TODAY() ? nowHM() : '', w: '' }; jj.m.push(m); }
    m.it = (m.it || []).concat(items); jPut(d, jj); UI.fpick = null; UI.fpg = null; if (msg) toast(msg); };
  const addG = (id, g) => { const f = foodOf(id); if (!f) return; addTo([{ f: id, g: Math.round(g || f.por || 100) }], f.l + ' ' + Math.round(g || f.por || 100) + ' g → ' + (MEAL_S.find(x => x[0] === kindNow()) || [0, ''])[1]);
    UI.fsq = ''; renderJidlo(); const el = $('fsearch'); if (el && window.innerWidth > 760) el.focus(); };
  const fres = () => { const el = $('fres'); if (el) el.innerHTML = fresHtml(kindNow()); };
  const exact = v => Object.keys(JR.food || {}).find(k => nrm(JR.food[k].l) === nrm(v));
  const search = () => { const v = $('fsearch').value.trim(); if (!v) return; const id = exact(v), hits = id ? [id] : foodSearch(v, kindNow(), 2);
    if (UI.fpick && hits.includes(UI.fpick)) { addG(UI.fpick, +($('fpg') || {}).value || null); return; }
    if (hits.length === 1) addG(hits[0]); else if (!hits.length) { UI.fed = '+'; UI.fnew = v; UI.fsq = ''; renderJidlo(); const el = $('fdb'); if (el) el.scrollIntoView({ block: 'start' }); toast('„' + v + '“ v databázi není — doplň hodnoty'); }
    else { UI.fpick = hits[0]; UI.fpg = null; fres(); } };
  $('fadd').onclick = search;
  P.querySelectorAll('[data-qf]').forEach(b => b.onclick = () => addG(b.dataset.qf));
  $('fsearch').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } else if (e.key === 'Escape') { e.target.value = ''; UI.fsq = ''; UI.fpick = null; fres(); } });
  $('fsearch').addEventListener('input', e => { UI.fsq = e.target.value; UI.fpick = null; fres(); });
  $('fres').addEventListener('click', e => { const b = e.target.closest('[data-fadd],[data-fpick],[data-fmul],#fpadd,#fnewq'); if (!b) return;
    if (b.id === 'fnewq') { UI.fed = '+'; UI.fnew = UI.fsq || ''; UI.fsq = ''; renderJidlo(); const el = $('fdb'); if (el) el.scrollIntoView({ block: 'start' }); return; }
    if (b.dataset.fadd) { addG(b.dataset.fadd); return; }
    if (b.dataset.fpick) { UI.fpick = UI.fpick === b.dataset.fpick ? null : b.dataset.fpick; UI.fpg = null; fres(); const g = $('fpg'); if (g) g.select(); return; }
    const f = foodOf(UI.fpick); if (!f) return;
    if (b.dataset.fmul) { UI.fpg = Math.round((f.por || 100) * +b.dataset.fmul); fres(); return; }
    const g = Math.round(+$('fpg').value); if (g > 0 && g <= 3000) addG(UI.fpick, g); else toast('Gramy 1–3000'); });
  $('fres').addEventListener('input', e => { if (e.target.id !== 'fpg') return; const f = foodOf(UI.fpick), g = +e.target.value; UI.fpg = g;
    if (f && $('fpk')) $('fpk').textContent = kc((f.k || 0) * g / 100) + ' kcal · B ' + g1((f.p || 0) * g / 100) + ' g'; });
  $('fres').addEventListener('keydown', e => { if (e.target.id === 'fpg' && e.key === 'Enter') { e.preventDefault(); $('fpadd').click(); } });
  // rychlé zadání kalorií bez potraviny (MacroFactor Quick add)
  $('fqk').onclick = () => { UI.fqk = !UI.fqk; UI.fbar = false; renderJidlo(); const el = $('fqkl'); if (el) el.focus(); };
  if ($('fqksave')) { $('fqkx').onclick = () => { UI.fqk = false; renderJidlo(); };
    $('fqksave').onclick = () => { const q = {}; P.querySelectorAll('[data-fqk]').forEach(i => { const v = Math.round(+i.value); if (i.value !== '' && v >= 0 && v <= 5000) q[i.dataset.fqk] = v; });
      if (!(q.k > 0)) { toast('Zadej aspoň kalorie'); return; } const l = $('fqkl').value.trim().slice(0, 40);
      UI.fqk = false; addTo([Object.assign({ q: q }, l ? { l: l } : {})], 'Přidáno ' + q.k + ' kcal'); renderJidlo(); }; }
  // čárový kód
  $('fbar').onclick = () => { UI.fbar = !UI.fbar; UI.fqk = false; renderJidlo(); const el = $('fean'); if (el) el.focus(); };
  if ($('feango')) {
    const stopCam = () => { const v = $('fvid'); if (v && v.srcObject) { v.srcObject.getTracks().forEach(t => t.stop()); v.srcObject = null; v.style.display = 'none'; } };
    const look = async ean => { stopCam(); try { const o = await offLookup(ean); const id = foodIdOf(o.l);
        if (JR.food && JR.food[id]) { UI.fbar = false; addG(id); return; }
        UI.fbar = false; UI.fed = '+'; UI.fprefill = o; renderJidlo(); const el = $('fdb'); if (el) el.scrollIntoView({ block: 'start' }); toast('Nalezeno: ' + o.l + ' — zkontroluj a ulož'); }
      catch (er) { toast('Čárový kód: ' + (er.message || er)); } };
    $('feango').onclick = () => look($('fean').value);
    $('fean').addEventListener('keydown', e => { if (e.key === 'Enter') look(e.target.value); });
    $('fbarx').onclick = () => { stopCam(); UI.fbar = false; renderJidlo(); };
    if ($('fcam')) $('fcam').onclick = async () => { try { const v = $('fvid'), st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); v.srcObject = st; v.style.display = 'block'; await v.play();
      const det = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] }), t0 = Date.now();
      const tick = async () => { if (!v.srcObject) return; try { const r = await det.detect(v); if (r.length) { $('fean').value = r[0].rawValue; look(r[0].rawValue); return; } } catch (er) {}
        if (Date.now() - t0 < 20000) requestAnimationFrame(tick); else { stopCam(); toast('Kód se nepodařilo přečíst — opiš číslo'); } }; tick(); }
      catch (er) { stopCam(); toast('Kamera: ' + (er.message || er)); } };
  }
  // celý včerejšek (Cronometer / MyFitnessPal „kopírovat den“): jídla s položkami, bez pravidelných (ty se doplní samy)
  if ($('fcopy')) $('fcopy').onclick = () => { const y = jDay(addD(d, -1)); if (!y) return; const jj = jEdit(d); let n = 0;
    (y.m || []).forEach(m => { if (m.r || !(m.it || []).length) return; n++; jj.m.push({ s: m.s, h: m.h || '', w: m.w || '', it: m.it.map(x => Object.assign({}, x)) }); });
    jPut(d, jj); renderJidlo(); toast('Zkopírováno ' + n + ' jídel ze včerejška'); };
  $('faddm').onclick = () => { const jj = jEdit(d), kk = UI.fmeal || MEAL_BY_H(new Date().getHours()); if (MEAL_ONCE.includes(kk) && jj.m.some(x => x.s === kk && mealHas(x))) { toast('Toto jídlo už je zadané — přidávej do něj'); const el = $('fsearch'); if (el) el.focus(); return; } jj.m.push({ s: UI.fmeal || MEAL_BY_H(new Date().getHours()), h: d === TODAY() ? nowHM() : '', w: '' }); jPut(d, jj); renderJidlo(); };
  // úpravy jídel dne
  const M = $('fmeals');
  M.addEventListener('change', e => { const mb = e.target.closest('.fmeal'); if (!mb) return; const i = +mb.dataset.i, jj = jEdit(d), m = jj.m[i]; if (!m) return;
    const fi = e.target.closest('.fit');
    if (fi) { const g = Math.round(+e.target.value); if (g > 0 && g <= 3000) m.it[+fi.dataset.k].g = g; else { e.target.value = m.it[+fi.dataset.k].g; return; } }
    else { m.s = mb.querySelector('select').value; m.h = mb.querySelector('input[type=time]').value; m.w = mb.querySelector('.fmeal-w').value.slice(0, 200); }
    jPut(d, jj); renderJidlo(); });
  M.addEventListener('click', e => { const b = e.target.closest('[data-rmi],[data-rmm],[data-rep]'); if (!b) return; const mb = b.closest('.fmeal'), i = +mb.dataset.i, jj = jEdit(d);
    if (b.dataset.rep != null) { const m = jj.m[i]; if (!m || !(m.it || []).length) return; const id = 'm' + Date.now().toString(36);
      (JR.cfg.mreg = JR.cfg.mreg || []).push({ id: id, s: m.s, h: m.h || '', from: d, wd: [1, 2, 3, 4, 5], it: m.it.map(x => ({ f: x.f, g: x.g })) }); m.r = id; jPut(d, jj); jCfgSave(); mregApply(); renderJidlo(); toast('Každý pracovní den se doplní samo (Nastavení → Pravidelná jídla)'); return; }
    if (b.dataset.rmm != null) { const m = jj.m[i]; if (m && m.r) (jj.mx = jj.mx || []).push(m.r); jj.m.splice(i, 1); } else jj.m[i].it.splice(+b.dataset.rmi, 1);
    jPut(d, jj); renderJidlo(); });
  // váha
  $('fkg').addEventListener('change', e => { const v = parseFloat(String(e.target.value).replace(',', '.')), jj = jEdit(d);
    if (e.target.value === '') delete jj.kg; else if (v >= 30 && v <= 250) jj.kg = Math.round(v * 10) / 10; else { toast('Váha mimo rozsah 30–250 kg'); return; }
    jPut(d, jj); });
  // cíle
  P.querySelectorAll('[data-goal]').forEach(i => i.addEventListener('change', () => { const g = Object.assign({}, goals()), v = Math.round(+i.value);
    if (i.value === '' || !(v > 0)) delete g[i.dataset.goal]; else g[i.dataset.goal] = v; JR.cfg.goal = g; jCfgSave(); renderJidlo(); }));
  // databáze
  $('fq').addEventListener('input', e => { UI.fq = e.target.value; const pos = e.target.selectionStart; renderJidlo(); const q = $('fq'); q.focus(); try { q.setSelectionRange(pos, pos); } catch (er) {} });
  $('fnew').onclick = () => { UI.fed = '+'; UI.fnew = ''; renderJidlo(); };
  P.querySelectorAll('[data-fed]').forEach(b => b.onclick = () => { UI.fed = b.dataset.fed; renderJidlo(); $('fdb').scrollIntoView({ block: 'start' }); });
  if ($('fsave')) {
    $('fcancel').onclick = () => { UI.fed = null; UI.fprefill = null; renderJidlo(); };
    $('fsave').onclick = async () => { const o = {}; P.querySelectorAll('[data-ff]').forEach(i => { const k = i.dataset.ff; o[k] = i.type === 'number' ? (i.value === '' ? null : +i.value) : i.value.trim(); });
      if (!o.l || o.k == null) { toast('Vyplň aspoň název a kcal / 100 g'); return; }
      const id = UI.fed === '+' ? foodIdOf(o.l) : UI.fed;
      if (!id) { toast('Neplatný název'); return; }
      if (UI.fed === '+' && JR.food && JR.food[id]) { toast('Jídlo „' + JR.food[id].l + '“ už v databázi je'); return; }
      if (await foodSave(id, o)) { UI.fed = null; UI.fprefill = null; renderJidlo(); } };
    if ($('fdel')) $('fdel').onclick = async () => { const id = UI.fed; if (await foodSave(id, null)) { UI.fed = null; renderJidlo(); } };
  }
}
