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
    (j.m || []).forEach(m => { if (m.r || !(m.it || []).length || out.length >= n) return; if (m.it.some(x => x.q)) return; const key = m.it.map(x => x.f + ':' + x.g).sort().join('|'); if (seen.has(key)) return; seen.add(key);
      out.push({ d: dd, m: m, k: m.it.reduce((a, it) => { const v = itemNut(it); return a + (v ? v.k : 0); }, 0) }); }); }
  return out;
}
// ── Jídlo 3.0 (16.12.2026, Pavel: „deep dive Cronometer Diary / Foods a Kalorické tabulky Jídelníček / Moje jídla — to nejlepší, vizuál a komfort“) ──
// Kalorické tabulky: kruh kalorií „z cíle“ + malé kruhy živin, čtyři kulaté akce nahoře, u každého jídla zelené „+“, výběr Nejčastější / Oblíbené / Moje jídla,
// dialog Množství × jednotka (g / porce) + Doba jídla. Cronometer: souhrn Snědeno / Spáleno / Bilance, náhled jídla s prstencem makroživin (kcal + % energie),
// hvězdička Oblíbené, voda jako sklenice. Data beze změny (day.m[].it {f,g}, cfg.fav = oblíbená id).
const jdRing = (pct, size, sw, col, inner) => { const r = (size - sw) / 2, c = 2 * Math.PI * r, p = Math.max(0, Math.min(100, pct || 0));
  return `<svg class="jd-ring" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${tok('--bg4')}" stroke-width="${sw}"/>
    ${p > 0 ? '' : '<!--'}<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${(c * p / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>${p > 0 ? '' : '-->'}${inner || ''}</svg>`; };
const jdFav = () => (JR.cfg && JR.cfg.fav) || [];
const jdMealK = m => (m.it || []).reduce((a, it) => { const v = itemNut(it); return a + (v ? v.k : 0); }, 0);
function jdPickHtml(d, tgt) {
  const id = UI.fsel, f = foodOf(id); if (!f) return '';
  const unit = UI.fsu || (f.por && f.por !== 100 ? 'por' : 'g'), amt = UI.fsa != null ? UI.fsa : unit === 'por' ? 1 : Math.round(f.por || 100);
  const g = unit === 'por' ? amt * (f.por || 100) : amt, v = itemNut({ f: id, g: g }) || { k: 0, p: 0, f: 0, c: 0 };
  const eP = v.p * 4, eF = v.f * 9, eC = v.c * 4, eT = eP + eF + eC || 1, fav = jdFav().includes(id);
  const seg = [[eP, '--blue'], [eC, '--teal'], [eF, '--purple']]; let off = 0; const r = 34, c = 2 * Math.PI * r;
  const donut = `<svg viewBox="0 0 84 84" width="84" height="84" aria-hidden="true"><circle cx="42" cy="42" r="${r}" fill="none" stroke="${tok('--bg4')}" stroke-width="10"/>${seg.map(([e, col]) => { const l = c * e / eT, o = `<circle cx="42" cy="42" r="${r}" fill="none" stroke="${tok(col)}" stroke-width="10" stroke-dasharray="${l.toFixed(1)} ${c.toFixed(1)}" stroke-dashoffset="${(-off).toFixed(1)}" transform="rotate(-90 42 42)"/>`; off += l; return o; }).join('')}
    <text x="42" y="42" text-anchor="middle" font-size="16" font-weight="600" fill="${tok('--text')}">${kc(v.k)}</text><text x="42" y="56" text-anchor="middle" font-size="10" fill="${tok('--text3')}">kcal</text></svg>`;
  return `<div class="jd-pick" id="fpick"><div class="jd-pick-h"><button type="button" class="jd-star${fav ? ' on' : ''}" id="fstar" aria-label="${fav ? 'Odebrat z oblíbených' : 'Přidat do oblíbených'}">${fav ? '★' : '☆'}</button><b>${esc(f.l)}</b><button type="button" class="btn btn-ghost" id="fpx" aria-label="Zavřít">✕</button></div>
    <div class="jd-pick-b"><div class="jd-donut">${donut}<div class="jd-mac"><span><i style="background:${tok('--blue')}"></i>Bílkoviny ${g1(v.p)} g <small>${fmt(Math.round(eP / eT * 100))} %</small></span><span><i style="background:${tok('--teal')}"></i>Sacharidy ${g1(v.c)} g <small>${fmt(Math.round(eC / eT * 100))} %</small></span><span><i style="background:${tok('--purple')}"></i>Tuky ${g1(v.f)} g <small>${fmt(Math.round(eF / eT * 100))} %</small></span></div></div>
    <div class="jd-form"><label><span class="lbl">Množství</span><span class="jd-amt"><input type="number" id="fsa" min="0.1" step="${unit === 'por' ? '0.5' : '1'}" inputmode="decimal" value="${amt}"><span>×</span><select id="fsu"><option value="g"${unit === 'g' ? ' selected' : ''}>g</option><option value="por"${unit === 'por' ? ' selected' : ''}>${esc(f.porL || 'porce')} (${fmt(f.por || 100)} g)</option></select></span></label>
      <label><span class="lbl">Doba jídla</span><select id="fsm">${MEAL_S.map(([k, l]) => `<option value="${k}"${k === tgt ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <button type="button" class="btn btn-primary" id="fsadd">Zapsat ${fmt(Math.round(g))} g</button></div></div>
    ${f.src ? `<div class="xs muted">Zdroj: ${/^https?:/.test(f.src) ? `<a href="${esc(f.src)}" target="_blank" rel="noopener">${esc(f.src.replace(/^https?:\/{2}(www\.)?/, '').slice(0, 50))}</a>` : esc(f.src)}</div>` : ''}</div>`;
}
function jdListHtml(use) {
  const tab = UI.ftab || 'top', q = (UI.fsq || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''), fav = jdFav();
  let ids = Object.keys(JR.food || {});
  if (q) ids = ids.filter(id => (JR.food[id].l + ' ' + id).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes(q));
  else if (tab === 'top') ids = ids.filter(id => use[id]).sort((a, b) => use[b] - use[a]).slice(0, 12);
  else if (tab === 'fav') ids = ids.filter(id => fav.includes(id));
  if (q || tab !== 'top') ids.sort((a, b) => (use[b] || 0) - (use[a] || 0) || (JR.food[a].l > JR.food[b].l ? 1 : -1));
  const rows = ids.slice(0, 40).map(id => { const f = JR.food[id];
    return `<div class="jd-row${UI.fsel === id ? ' on' : ''}"><button type="button" class="jd-row-m" data-fsel="${esc(id)}"><span>${fav.includes(id) ? '<span class="jd-fs">★</span> ' : ''}${esc(f.l)}</span><small class="muted">${esc(f.porL || 'porce')} ${fmt(f.por || 100)} g · ${kc((f.k || 0) * (f.por || 100) / 100)} kcal</small></button>
      <span class="jd-row-k">${kc(f.k)} <small>kcal/100 g</small></span><button type="button" class="jd-plus jd-plus-s" data-qf="${esc(id)}" aria-label="Přidat porci ${esc(f.l)}">+</button></div>`; }).join('');
  const empty = q ? `„${esc(UI.fsq)}“ v databázi není — Enter nebo Přidat založí nové jídlo.` : tab === 'fav' ? 'Zatím žádná oblíbená — v náhledu jídla klepni na ☆.' : tab === 'top' ? 'Zatím nic — jídla, která zapisuješ, se tu objeví sama.' : 'Databáze je prázdná.';
  return rows || `<div class="muted sm" style="padding:var(--sp-3)">${empty}</div>`;
}
function renderJidlo() {
  const d = UI.jday || TODAY(), j = jEdit(d), N = nutDay(d), G = goals(), x = BYD[d] || {}, use = foodUse(120);
  const tgt = UI.fmeal || MEAL_BY_H(new Date().getHours());
  const burn = num(x.kc), bal = N && burn != null ? N.k - burn : null, kNow = N ? N.k : 0;
  const en = N ? [['B', N.p * 4, '--blue'], ['S', N.c * 4, '--teal'], ['T', N.f * 9, '--purple']] : [], enT = en.reduce((a, e) => a + e[1], 0) || 1;
  const left = G.k ? G.k - kNow : null, over = G.k && kNow > G.k * 1.1;
  const big = jdRing(G.k ? kNow / G.k * 100 : 0, 168, 14, tok(over ? '--amber' : '--green'),
    `<text x="84" y="76" text-anchor="middle" font-size="30" font-weight="600" fill="${tok('--text')}">${kc(kNow)}</text><text x="84" y="98" text-anchor="middle" font-size="12" fill="${tok('--text3')}">${G.k ? 'z ' + fmt(G.k) + ' kcal' : 'kcal'}</text>`);
  const minis = NUT.slice(1).map(([k, l, u]) => { const v = N ? N[k] : null, gl = G[k] || null, pct = v != null && gl ? v / gl * 100 : 0, low = k === 'p' && gl && v != null && d < TODAY() && v < gl * 0.8;
    return `<div class="nt jd-mini">${jdRing(pct, 58, 6, tok(k === 'p' ? '--blue' : k === 'c' ? '--teal' : '--purple'), `<text x="29" y="33" text-anchor="middle" font-size="12" fill="${tok('--text2')}">${gl ? fmt(Math.round(pct)) + ' %' : '—'}</text>`)}
      <div class="lbl">${l}</div><b>${v == null ? '—' : fmt(Math.round(v))} ${u}</b><small class="muted">${gl ? 'z ' + fmt(gl) + ' ' + u : 'cíl nenastaven'}</small>${low ? pill('málo', 'amber') : ''}</div>`; }).join('')
    + (() => { const wv = +(j.wa || 0), wg = waGoal(d); return `<div class="nt jd-mini">${jdRing(wv / wg * 100, 58, 6, tok('--blue'), `<text x="29" y="33" text-anchor="middle" font-size="12" fill="${tok('--text2')}">${fmt(Math.round(Math.min(999, wv / wg * 100)))} %</text>`)}<div class="lbl">Voda</div><b>${fmt(wv / 1000, 1)} l</b><small class="muted">z ${fmt(wg / 1000, 1)} l</small></div>`; })();
  // Jídla dne: snídaně, oběd, večeře vždy a v tomto pořadí (chybějící = prázdný řádek se zeleným +), pak svačiny; index bloku zůstává z dat dne
  const ents = j.m.map((m, i) => ({ m: m, i: i })), kindL = k => (MEAL_S.find(x => x[0] === k) || [0, k])[1];
  const meals = ['sn', 'ob', 've'].map(k => { const e = ents.filter(x => x.m.s === k);
      return e.length ? e.map(x => mealBlock(x.m, x.i)).join('') : `<div class="fmeal fmeal-ph"><div class="fmeal-h"><b>${kindL(k)}</b><span class="muted sm">nezadáno</span><span class="sp"></span><button class="jd-plus" data-enter="${k}" aria-label="Zadat ${kindL(k)}">+</button></div></div>`; }).join('')
    + ents.filter(x => !MEAL_ONCE.includes(x.m.s)).map(x => mealBlock(x.m, x.i)).join('')
    + (ents.some(x => x.m.s === 'sv') ? '' : `<div class="fmeal fmeal-ph fmeal-sv"><div class="fmeal-h"><b>Svačina</b><span class="sp"></span><button class="jd-plus" data-enter="sv" aria-label="Zadat svačinu">+</button></div></div>`);
  const rep = recentMeals(d, 6);
  const lk = lastKg(), k7 = (() => { const v = kgSeries(7).filter(v => v != null); return v.length ? avg(v) : null; })();
  const k30 = (() => { const a = kgSeries(37).slice(0, 7).filter(v => v != null); return a.length && k7 != null ? k7 - avg(a) : null; })();
  const yd = jDay(addD(d, -1)), yMeals = yd ? (yd.m || []).filter(m => !m.r && (m.it || []).length).length : 0;
  const tab = UI.ftab || 'top', nFav = jdFav().filter(id => foodOf(id)).length;
  $('p-jidlo').innerHTML = `
  <div class="page-head"><div><div class="page-t">Jídlo</div><div class="page-s">Jídelníček z tvé databáze jídel. Nadiktuj Claudovi v chatu, co jsi jedl — doplní to sem.</div></div>
    <div class="daynav"><button class="btn" id="fprev" aria-label="Předchozí den">‹</button><div class="daynav-t">${esc(cap(dLong(d)))}</div>
    <button class="btn" id="fnext" aria-label="Další den" ${d >= TODAY() ? 'disabled' : ''}>›</button>${d !== TODAY() ? '<button class="btn btn-ghost" id="ftoday">Dnes</button>' : ''}</div></div>
  <div class="jd-acts">
    <button type="button" class="jd-act" id="fa-food"><span class="jd-ai" style="background:${tok('--crit')}">🍴</span>Zapsat jídlo</button>
    <button type="button" class="jd-act" data-wa="250"><span class="jd-ai" style="background:${tok('--blue')}">💧</span>Sklenice vody</button>
    <button type="button" class="jd-act" id="fa-rep"><span class="jd-ai" style="background:${tok('--green')}">↻</span>Zopakovat jídlo</button>
    <button type="button" class="jd-act" id="fa-kg"><span class="jd-ai" style="background:${tok('--purple')}">⚖</span>Zapsat váhu</button></div>
  <div class="grid g-2 jd-top">
    <div class="card jd-sum"><div class="card-h"><div class="card-t">Dnes snědeno</div><span class="save-st" id="jst"></span></div>
      <div class="jd-sum-b"><div class="jd-big">${big}<div class="sm ${over ? '' : 't2'}" style="text-align:center;${over ? 'color:var(--amber)' : ''}">${left == null ? 'cíl kalorií nenastaven' : left >= 0 ? 'zbývá ' + fmt(Math.round(left)) + ' kcal' : fmt(Math.round(-left)) + ' kcal nad cílem'}</div></div>
      <div class="jd-minis g-nut">${minis}</div></div>
      ${N ? `<div class="ebar" style="margin-top:var(--sp-3)">${en.map(e => `<i style="width:${(e[1] / enT * 100).toFixed(1)}%;background:${tok(e[2])}" title="${e[0]}"></i>`).join('')}</div>
        <div class="legend">${en.map(e => `<span><i style="background:${tok(e[2])}"></i>${e[0] === 'B' ? 'Bílkoviny' : e[0] === 'T' ? 'Tuky' : 'Sacharidy'} ${fmt(Math.round(e[1] / enT * 100))} % energie</span>`).join('')}</div>` : ''}
      ${N && N.unk ? `<div class="xs" style="color:var(--amber);margin-top:var(--sp-2)">${N.unk} položek odkazuje na jídlo, které v databázi už není.</div>` : ''}</div>
    <div class="card"><div class="card-h"><div class="card-t">Bilance s Garminem</div><span class="card-s">cíl ${G.k ? fmt(G.k) + ' kcal' : 'nenastaven'}</span></div>
      ${burn == null ? '<div class="muted sm">Spálené kalorie z hodinek pro tento den zatím nejsou (doplní se po syncu).</div>' : `<div class="bal">
        <div><span class="lbl">Snědeno</span><b>${N ? kc(N.k) : '—'}</b></div><div><span class="lbl">Spáleno (Garmin)</span><b>${kc(burn)}</b><small class="xs muted">aktivní ${kc(num(x.ka))}</small></div>
        <div><span class="lbl">${bal == null ? 'Rozdíl' : bal < 0 ? 'Deficit' : 'Přebytek'}</span><b style="color:${bal == null ? 'inherit' : bal < 0 ? 'var(--green)' : 'var(--amber)'}">${bal == null ? '—' : fmt(Math.abs(Math.round(bal)))}</b></div></div>
        <div class="jd-bars">${[['Snědeno', N ? N.k : 0, '--green'], ['Spáleno', burn, '--crit']].map(([l, v, c]) => `<div><span class="xs muted">${l}</span><div class="bar"><i style="width:${Math.min(100, v / Math.max(burn, N ? N.k : 0, 1) * 100).toFixed(1)}%;background:${tok(c)}"></i></div></div>`).join('')}</div>`}
      <div class="kgrow" style="margin-top:var(--sp-3)"><label class="lbl" for="fkg">Váha ${esc(dShort(d))}</label><input type="number" id="fkg" step="0.1" min="30" max="250" inputmode="decimal" value="${j.kg != null ? j.kg : ''}" placeholder="kg"></div>
      <div class="xs muted" style="margin-top:var(--sp-1)">${lk ? 'poslední ' + esc(dShort(lk.d)) + ' · ' : ''}Ø 7 dní ${k7 == null ? '—' : fmt(k7, 1) + ' kg'}${k30 != null ? ' · za měsíc ' + sgn(k30, 1) + ' kg' : ''}</div></div>
  </div>
  <div class="card"><div class="card-h"><div class="card-t">Jídelníček</div><button class="btn" id="faddm">+ Jídlo</button></div>
    <div class="fmeals" id="fmeals">${meals}</div></div>
  <div class="card jd-add" id="fadder"><div class="card-h"><div class="card-t">Zapsat potravinu</div><span class="card-s">do: ${esc(kindL(tgt))}</span></div>
    <div class="seg" id="ftgt">${MEAL_S.map(([k, l]) => `<button data-v="${k}" class="${k === tgt ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="row-add" style="margin-top:var(--sp-3)"><input id="fsearch" type="search" placeholder="Hledat potraviny…" autocomplete="off" value="${esc(UI.fsq || '')}"><button class="btn" id="fadd">Přidat</button></div>
    <div class="jd-tools"><button type="button" class="btn btn-ghost" id="fqk">+ Jen kalorie</button><button type="button" class="btn btn-ghost" id="fbar">Čárový kód</button>${yMeals ? `<button type="button" class="btn btn-ghost" id="fcopy">Jako včera (${yMeals})</button>` : ''}</div>
    ${UI.fqk ? `<div class="fform" id="fqkf"><div class="fform-g"><label><span class="lbl">Co (volitelně)</span><input type="text" id="fqkl" maxlength="40" placeholder="např. koláč v práci"></label>${NUT.map(([k, l, u]) => `<label><span class="lbl">${l} (${u})</span><input type="number" min="0" step="1" inputmode="numeric" data-fqk="${k}"></label>`).join('')}</div>
      <div class="fform-a"><button class="btn btn-primary" id="fqksave">Zapsat</button><button class="btn btn-ghost" id="fqkx">Zrušit</button></div><div class="xs muted">Pro jídlo, které nechceš zakládat do databáze. Součty dne i Vlivy ho počítají.</div></div>` : ''}
    ${UI.fbar ? `<div class="fform" id="fbarf"><div class="row-add"><input id="fean" inputmode="numeric" placeholder="číslo pod čárovým kódem (EAN)" autocomplete="off"><button class="btn btn-primary" id="feango">Najít</button><button class="btn btn-ghost" id="fbarx">Zrušit</button></div>
      <div class="xs muted">Hodnoty z Open Food Facts (veřejná databáze výrobků) se předvyplní do nového jídla — před uložením je zkontroluj podle etikety.</div></div>` : ''}
    <div class="jd-tabs" id="ftabs">${[['top', 'Nejčastější'], ['fav', 'Oblíbené' + (nFav ? ' ' + nFav : '')], ['all', 'Moje jídla ' + Object.keys(JR.food || {}).length]].map(([k, l]) => `<button type="button" data-ftab="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="jd-list" id="fquick">${jdListHtml(use)}</div>
    ${jdPickHtml(d, tgt)}
    ${rep.length ? `<div class="lbl" style="margin-top:var(--sp-3)" id="freph">Zopakovat celé jídlo</div><div class="chips" id="frep">${rep.map((r, i) => `<button type="button" class="chip" data-rep2="${i}" title="${esc(r.m.it.map(x => (foodOf(x.f) || { l: '?' }).l + ' ' + x.g + ' g').join(', '))}">${esc(kindL(r.m.s))} ${esc(dShort(r.d))}<small class="muted">${esc(r.m.it.map(x => (foodOf(x.f) || { l: '?' }).l).slice(0, 2).join(', ') + (r.m.it.length > 2 ? ' +' + (r.m.it.length - 2) : ''))} · ${kc(r.k)} kcal</small></button>`).join('')}</div>` : ''}</div>
  ${waterHtml(d, j)}
  ${foodDbHtml(use)}
  <div class="card"><div class="card-h"><div class="card-t">Denní cíle</div><span class="card-s">prázdné = bez cíle</span></div>
    <div class="goals">${NUT.map(([k, l, u]) => `<label><span class="lbl">${l}</span><input type="number" min="0" step="1" data-goal="${k}" value="${G[k] || ''}" placeholder="${u}"></label>`).join('')}<label><span class="lbl">Voda</span><input type="number" min="0" step="100" data-goal="w" value="${G.w || ''}" placeholder="ml (výchozí 2 500)"></label></div>
    <div class="xs muted" style="margin-top:var(--sp-2)">Orientační — cíle nastavuješ ty${lk ? `; při ${fmt(lk.kg, 1)} kg je 1,6 g bílkovin / kg ≈ ${fmt(Math.round(lk.kg * 1.6))} g` : ''}.</div></div>`;
  bindJidlo(d);
  jdToolsBind(d);
  const toAdder = () => { const el = $('fadder'); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  $('p-jidlo').querySelectorAll('[data-enter]').forEach(b => b.onclick = () => { UI.fmeal = b.dataset.enter; renderJidlo(); toAdder(); const el = $('fsearch'); if (el && window.innerWidth > 760) el.focus(); });
  $('fa-food').onclick = () => { toAdder(); const el = $('fsearch'); if (el && window.innerWidth > 760) el.focus(); };
  $('fa-rep').onclick = () => { const el = $('freph') || $('fadder'); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
  $('fa-kg').onclick = () => { const el = $('fkg'); el.scrollIntoView({ block: 'center' }); el.focus(); };
  // výběr potraviny (náhled s množstvím) + záložky + hledání během psaní
  const P = $('p-jidlo');
  P.querySelectorAll('[data-ftab]').forEach(b => b.onclick = () => { UI.ftab = b.dataset.ftab; UI.fsq = ''; renderJidlo(); });
  P.querySelectorAll('[data-fsel]').forEach(b => b.onclick = () => { UI.fsel = UI.fsel === b.dataset.fsel ? null : b.dataset.fsel; UI.fsa = null; UI.fsu = null; renderJidlo(); const el = $('fpick'); if (el) el.scrollIntoView({ block: 'nearest' }); });
  $('fsearch').addEventListener('input', e => { UI.fsq = e.target.value; const L = $('fquick'); if (L) { L.innerHTML = jdListHtml(use); L.querySelectorAll('[data-fsel]').forEach(b => b.onclick = () => { UI.fsel = b.dataset.fsel; UI.fsa = null; UI.fsu = null; renderJidlo(); });
    L.querySelectorAll('[data-qf]').forEach(b => b.onclick = () => { UI.fsq = ''; jdAdd(d, b.dataset.qf, null, null); }); } });
  if ($('fpick')) {
    $('fpx').onclick = () => { UI.fsel = null; renderJidlo(); };
    $('fstar').onclick = () => { const f = jdFav().slice(), k = f.indexOf(UI.fsel); if (k >= 0) f.splice(k, 1); else f.unshift(UI.fsel); JR.cfg.fav = f.slice(0, 60); jCfgSave(); renderJidlo(); };
    $('fsa').addEventListener('change', e => { const v = parseFloat(String(e.target.value).replace(',', '.')); if (v > 0) { UI.fsa = v; renderJidlo(); } });
    $('fsu').onchange = e => { const f = foodOf(UI.fsel); UI.fsu = e.target.value; UI.fsa = e.target.value === 'por' ? 1 : Math.round(f.por || 100); renderJidlo(); };
    $('fsm').onchange = e => { UI.fmeal = e.target.value; };
    $('fsadd').onclick = () => { const f = foodOf(UI.fsel), u = $('fsu').value, a = parseFloat(String($('fsa').value).replace(',', '.'));
      if (!f || !(a > 0)) { toast('Zadej množství'); return; } const g = Math.round(u === 'por' ? a * (f.por || 100) : a);
      if (g < 1 || g > 3000) { toast('Množství 1–3 000 g'); return; } const id = UI.fsel; UI.fsel = null; UI.fsa = null; UI.fsu = null; jdAdd(d, id, g, $('fsm').value); };
  }
}
// I-028: čárový kód → Open Food Facts (veřejná databáze, licence ODbL; hodnoty na 100 g) → předvyplněný formulář nového jídla
async function offLookup(ean) {
  ean = String(ean || '').replace(/\D/g, ''); if (ean.length < 8 || ean.length > 14) throw new Error('čárový kód má mít 8–14 číslic');
  const r = await fetch('https://world.openfoodfacts.org/api/v2/product/' + ean + '.json?fields=product_name,product_name_cs,brands,nutriments,serving_quantity,quantity');
  if (!r.ok) throw new Error('Open Food Facts neodpověděl (' + r.status + ')');
  const j = await r.json(); if (!j || j.status !== 1 || !j.product) throw new Error('výrobek ' + ean + ' v Open Food Facts není');
  const p = j.product, n = p.nutriments || {}, n1 = v => v == null || v === '' || !isFinite(+v) ? null : Math.round(+v * 10) / 10;
  const kcal = n['energy-kcal_100g'] != null ? +n['energy-kcal_100g'] : n.energy_100g != null ? +n.energy_100g / 4.184 : null;
  return { l: [p.product_name_cs || p.product_name, p.brands && String(p.brands).split(',')[0]].filter(Boolean).join(' ').slice(0, 60) || 'Výrobek ' + ean,
    por: n1(p.serving_quantity) || 100, porL: p.quantity ? 'balení ' + String(p.quantity).slice(0, 20) : '', k: kcal == null ? null : Math.round(kcal),
    p: n1(n.proteins_100g), f: n1(n.fat_100g), c: n1(n.carbohydrates_100g), src: 'https://world.openfoodfacts.org/product/' + ean };
}
function jdToolsBind(d) {
  const P = $('p-jidlo'), kind = () => UI.fmeal || MEAL_BY_H(new Date().getHours());
  $('fqk').onclick = () => { UI.fqk = !UI.fqk; UI.fbar = false; renderJidlo(); const el = $('fqkl'); if (el) el.focus(); };
  $('fbar').onclick = () => { UI.fbar = !UI.fbar; UI.fqk = false; renderJidlo(); const el = $('fean'); if (el) el.focus(); };
  if ($('fqksave')) { $('fqkx').onclick = () => { UI.fqk = false; renderJidlo(); };
    $('fqksave').onclick = () => { const q = {}; P.querySelectorAll('[data-fqk]').forEach(i => { const v = Math.round(+i.value); if (i.value !== '' && v >= 0 && v <= 5000) q[i.dataset.fqk] = v; });
      if (!(q.k > 0)) { toast('Zadej aspoň kalorie'); return; } const l = $('fqkl').value.trim().slice(0, 40), jj = jEdit(d), s = kind();
      let m = jj.m.filter(x => x.s === s).pop(); if (!m) { m = { s: s, h: d === TODAY() ? nowHM() : '', w: '' }; jj.m.push(m); }
      (m.it = m.it || []).push(Object.assign({ q: q }, l ? { l: l } : {})); UI.fqk = false; jPut(d, jj); renderJidlo(); toast('Zapsáno ' + q.k + ' kcal'); }; }
  if ($('feango')) { const look = async ean => { try { const o = await offLookup(ean), id = foodIdOf(o.l); UI.fbar = false;
        if (foodOf(id)) { jdAdd(d, id, null, null); return; }
        UI.fed = '+'; UI.fpre = o; renderJidlo(); const el = $('fdb'); if (el) el.scrollIntoView({ block: 'start' }); toast('Nalezeno: ' + o.l + ' — zkontroluj a ulož'); }
      catch (er) { toast('Čárový kód: ' + (er.message || er)); } };
    $('feango').onclick = () => look($('fean').value); $('fean').addEventListener('keydown', e => { if (e.key === 'Enter') look(e.target.value); });
    $('fbarx').onclick = () => { UI.fbar = false; renderJidlo(); }; }
  if ($('fcopy')) $('fcopy').onclick = () => { const y = jDay(addD(d, -1)); if (!y) return; const jj = jEdit(d); let n = 0;
    (y.m || []).forEach(m => { if (m.r || !(m.it || []).length) return; n++; jj.m.push({ s: m.s, h: m.h || '', w: m.w || '', it: m.it.map(x => Object.assign({}, x)) }); });
    jPut(d, jj); renderJidlo(); toast('Zkopírováno ze včerejška: ' + n + (n === 1 ? ' jídlo' : n < 5 ? ' jídla' : ' jídel')); };
}
// přidání položky do jídla dne (výchozí porce, nebo gramy z náhledu); snídaně / oběd / večeře jen jednou za den
function jdAdd(d, id, g, kind) {
  const f = foodOf(id); if (!f) return; const jj = jEdit(d), s = kind || UI.fmeal || MEAL_BY_H(new Date().getHours());
  let m = jj.m.filter(x => x.s === s).pop();
  if (!m) { m = { s: s, h: d === TODAY() ? nowHM() : '', w: '' }; jj.m.push(m); }
  const gg = Math.round(g || f.por || 100); (m.it = m.it || []).push({ f: id, g: gg }); jPut(d, jj); renderJidlo();
  toast(f.l + ' ' + gg + ' g → ' + (MEAL_S.find(x => x[0] === s) || [0, s])[1]);
}
function mealBlock(m, i) {
  const items = (m.it || []).map((it, k) => { const f = foodOf(it.f), v = itemNut(it);
    if (it.q) return `<div class="fit" data-k="${k}"><span class="fit-n">${esc(it.l || 'Jen kalorie')} <small class="muted">rychlý zápis</small></span><span></span><span></span>
      <span class="fit-k">${kc(v.k)} kcal</span><button class="btn btn-ghost" data-rmi="${k}" aria-label="Odebrat položku">✕</button></div>`;
    return `<div class="fit" data-k="${k}"><span class="fit-n">${f ? esc(f.l) : '<i class="muted">neznámé jídlo</i>'}</span>
      <input type="number" min="1" max="3000" step="1" inputmode="numeric" value="${it.g}" aria-label="Gramy"><span class="xs muted">g</span>
      <span class="fit-k">${v ? kc(v.k) + ' kcal' : '—'}</span><button class="btn btn-ghost" data-rmi="${k}" aria-label="Odebrat položku">✕</button></div>`; }).join('');
  const mk = (m.it || []).reduce((a, it) => { const v = itemNut(it); return a + (v ? v.k : 0); }, 0);
  return `<div class="fmeal" data-i="${i}"><div class="fmeal-h"><select aria-label="Jídlo">${MEAL_S.map(([k, l]) => `<option value="${k}"${m.s === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
    <input type="time" value="${esc(m.h || '')}" aria-label="Čas"><input class="fmeal-w" type="text" value="${esc(m.w || '')}" placeholder="poznámka (volitelně)" aria-label="Poznámka k jídlu">
    <span class="fit-k">${mk ? kc(mk) + ' kcal' : ''}</span><button class="jd-plus jd-plus-s" data-enter="${esc(m.s)}" aria-label="Přidat do tohoto jídla">+</button>${(m.it || []).length ? (m.r ? '<span class="xs muted" title="Doplněno z pravidelného jídla">⟳</span>' : `<button class="btn btn-ghost" data-rep="${i}" title="Každý pracovní den doplnit samo">Opakovat Po–Pá</button>`) : ''}<button class="btn btn-ghost" data-rmm="${i}" aria-label="Odebrat jídlo">✕</button></div>${items}</div>`;
}
// ── Voda (16.12.2026, Pavel: „do jídla přidej vodu“): den.wa = ml za den; cíl cfg.goal.w (výchozí 2 500 ml, dá se změnit) ──
const WA_DEF = 2500, WA_ADD = [[150, 'hrnek'], [250, 'sklenice'], [500, 'láhev']];
const waBase = () => (goals() || {}).w || WA_DEF;
// I-027 cíl vody podle tréninku: + 0,5 l za každou hodinu aktivity z Garminu (střed doporučení ACSM 0,4–0,8 l / h, Sawka 2007); bez otužování, po 50 ml, nejvýš + 2 l
const waExtra = d => { const x = BYD[d || TODAY()], min = x && x.a ? x.a.reduce((q, a) => q + (sportOf(a) !== 'otuz' && (a.l || 0) >= 20 ? (a.s || 0) / 60 : 0), 0) : 0; return Math.min(2000, Math.round(min / 60 * 500 / 50) * 50); };
const waGoal = d => waBase() + waExtra(d);
function waterHtml(d, j) {
  const v = +(j && j.wa) || 0, g = waGoal(d), wx = waExtra(d), pct = Math.min(100, Math.round(v / g * 100)), w7 = [];
  for (let i = 1; i <= 7; i++) { const x = jDay(addD(d, -i)); if (x && x.wa > 0) w7.push(+x.wa); }
  return `<div class="card" id="fwater"><div class="card-h"><div class="card-t">Voda</div><span class="card-s">cíl ${fmt(g / 1000, 1)} l${wx ? ' (dnes navíc +' + fmt(wx / 1000, 2) + ' l za trénink)' : ''}${w7.length ? ' · Ø ' + fmt(avg(w7) / 1000, 1) + ' l za ' + w7.length + ' ' + (w7.length === 1 ? 'den' : w7.length < 5 ? 'dny' : 'dní') : ''}</span></div>
    <div class="kpi-v" id="fwv">${fmt(v / 1000, 2)}<small> l</small> <span class="sm muted">${pct} % cíle</span></div>
    <div class="bar" style="margin:var(--sp-2) 0"><i style="width:${pct}%;background:${tok('--blue')}"></i></div>
    <div class="jd-glasses">${Array.from({ length: Math.max(10, Math.ceil(g / 250)) }, (_, i) => `<button type="button" class="jd-gl${(i + 1) * 250 <= v ? ' on' : ''}" data-wg="${i + 1}" aria-label="${(i + 1) * 250} ml"><i></i></button>`).join('')}</div>
    <div class="chips">${WA_ADD.map(([ml, l]) => `<button type="button" class="chip" data-wa="${ml}">+ ${ml} ml<small class="muted">${l}</small></button>`).join('')}<button type="button" class="chip" data-wa="-250" ${v > 0 ? '' : 'disabled'}>− 250 ml</button></div>
    <div class="xs muted" style="margin-top:var(--sp-2)">Jen voda a neslazené nápoje — kávu a alkohol počítají štítky v Deníku. Z chatu stačí říct „vypil jsem půl litru vody“.</div></div>`;
}
function foodDbHtml(use) {
  const q = (UI.fq || '').toLowerCase(), ids = Object.keys(JR.food || {}).filter(id => !q || JR.food[id].l.toLowerCase().includes(q))
    .sort((a, b) => (use[b] || 0) - (use[a] || 0) || (JR.food[a].l > JR.food[b].l ? 1 : -1));
  const ed = UI.fed;
  const form = ed ? foodForm(ed === '+' ? (UI.fpre || { l: UI.fnew || '', por: 100 }) : JR.food[ed] || {}, ed) : '';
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
  $('ftgt').querySelectorAll('button').forEach(b => b.onclick = () => { UI.fmeal = b.dataset.v; renderJidlo(); });
  const addFood = id => { UI.fsq = ''; jdAdd(d, id, null, null); };
  P.querySelectorAll('[data-qf]').forEach(b => b.onclick = () => addFood(b.dataset.qf));
  const rep = recentMeals(d, 6);
  P.querySelectorAll('[data-rep2]').forEach(b => b.onclick = () => { const r = rep[+b.dataset.rep2]; if (!r) return; const jj = jEdit(d), s = UI.fmeal || MEAL_BY_H(new Date().getHours());
    let m = jj.m.filter(x => x.s === s).pop(); if (!m) { m = { s: s, h: d === TODAY() ? nowHM() : '', w: '' }; jj.m.push(m); }
    m.it = (m.it || []).concat(r.m.it.map(x => ({ f: x.f, g: x.g }))); jPut(d, jj); renderJidlo(); toast('Přidáno: ' + r.m.it.length + ' položek'); });
  const search = () => { const v = $('fsearch').value.trim(); if (!v) return; const nv = x => String(x).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''), all = Object.keys(JR.food || {}), hit = all.filter(k => nv(JR.food[k].l).includes(nv(v))); const id = all.find(k => nv(JR.food[k].l) === nv(v)) || (hit.length === 1 ? hit[0] : null);
    if (id) addFood(id); else { UI.fsq = ''; UI.fed = '+'; UI.fnew = v; renderJidlo(); const el = $('fdb'); if (el) el.scrollIntoView({ block: 'start' }); toast('„' + v + '“ v databázi není — doplň hodnoty'); } };
  $('fadd').onclick = search; $('fsearch').addEventListener('keydown', e => { if (e.key === 'Enter') search(); });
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
      (JR.cfg.mreg = JR.cfg.mreg || []).push({ id: id, s: m.s, h: m.h || '', from: d, wd: [1, 2, 3, 4, 5], it: m.it.filter(x => x.f).map(x => ({ f: x.f, g: x.g })) }); m.r = id; jPut(d, jj); jCfgSave(); mregApply(); renderJidlo(); toast('Každý pracovní den se doplní samo (Nastavení → Pravidelná jídla)'); return; }
    if (b.dataset.rmm != null) { const m = jj.m[i]; if (m && m.r) (jj.mx = jj.mx || []).push(m.r); jj.m.splice(i, 1); } else jj.m[i].it.splice(+b.dataset.rmi, 1);
    jPut(d, jj); renderJidlo(); });
  // váha
  $('fkg').addEventListener('change', e => { const v = parseFloat(String(e.target.value).replace(',', '.')), jj = jEdit(d);
    if (e.target.value === '') delete jj.kg; else if (v >= 30 && v <= 250) jj.kg = Math.round(v * 10) / 10; else { toast('Váha mimo rozsah 30–250 kg'); return; }
    jPut(d, jj); });
  // cíle
  P.querySelectorAll('[data-wg]').forEach(b => b.onclick = () => { const jj = jEdit(d), n = +b.dataset.wg, cur = Math.floor((+jj.wa || 0) / 250);
    const v = n === cur ? (n - 1) * 250 : n * 250; if (v > 0) jj.wa = v; else delete jj.wa; jPut(d, jj); renderJidlo(); });
  P.querySelectorAll('[data-wa]').forEach(b => b.onclick = () => { const jj = jEdit(d), v = Math.max(0, Math.min(10000, (+jj.wa || 0) + (+b.dataset.wa)));
    if (v > 0) jj.wa = v; else delete jj.wa; jPut(d, jj); renderJidlo(); });
  P.querySelectorAll('[data-goal]').forEach(i => i.addEventListener('change', () => { const g = Object.assign({}, goals()), v = Math.round(+i.value);
    if (i.value === '' || !(v > 0)) delete g[i.dataset.goal]; else g[i.dataset.goal] = v; JR.cfg.goal = g; jCfgSave(); renderJidlo(); }));
  // databáze
  $('fq').addEventListener('input', e => { UI.fq = e.target.value; const pos = e.target.selectionStart; renderJidlo(); const q = $('fq'); q.focus(); try { q.setSelectionRange(pos, pos); } catch (er) {} });
  $('fnew').onclick = () => { UI.fed = '+'; UI.fnew = ''; renderJidlo(); };
  P.querySelectorAll('[data-fed]').forEach(b => b.onclick = () => { UI.fed = b.dataset.fed; renderJidlo(); $('fdb').scrollIntoView({ block: 'start' }); });
  if ($('fsave')) {
    $('fcancel').onclick = () => { UI.fed = null; UI.fpre = null; renderJidlo(); };
    $('fsave').onclick = async () => { const o = {}; P.querySelectorAll('[data-ff]').forEach(i => { const k = i.dataset.ff; o[k] = i.type === 'number' ? (i.value === '' ? null : +i.value) : i.value.trim(); });
      if (!o.l || o.k == null) { toast('Vyplň aspoň název a kcal / 100 g'); return; }
      const id = UI.fed === '+' ? foodIdOf(o.l) : UI.fed;
      if (!id) { toast('Neplatný název'); return; }
      if (UI.fed === '+' && JR.food && JR.food[id]) { toast('Jídlo „' + JR.food[id].l + '“ už v databázi je'); return; }
      if (await foodSave(id, o)) { UI.fed = null; UI.fpre = null; renderJidlo(); } };
    if ($('fdel')) $('fdel').onclick = async () => { const id = UI.fed; if (await foodSave(id, null)) { UI.fed = null; renderJidlo(); } };
  }
}
