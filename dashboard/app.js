"use strict";
// Specialist demand dashboard. Data comes from dashboard/data.json (build_dashboard.py); text from i18n.js.
// Score rows: [specIndex, n, peerMedian, A, B, C, D, total, labelIndex, reasonIds, kmkService, relevant, boost, baseReasonIds]
// D, total, label and reasonIds follow the area check picked in Settings (applyAreaMethod).

const LABELS = ["Low", "Moderate", "High"]; // CSV export keeps English labels
const LEVEL_VAR = ["--low", "--mod", "--high"];
const OWNERS = ["Government", "Private", "TNI/Polri", "BUMN"];
const SHAPES = { Government: "circle", Private: "diamond", "TNI/Polri": "triangle", BUMN: "square" };
const BANDS = [[0, 50], [50, 100], [100, 200], [200, 250], [250, 500], [500, 1e9]];
const SIZE_STEPS = [[0, 10], [100, 14], [250, 18], [500, 23]];
const JAVA = [[-8.85, 105.1], [-5.85, 114.6]];
const PAGE_SIZE = 300, HOSP_PAGE = 200, CORE = 19;
// Hospital class (kelas) as SIRS reports it, in size order. "Non Kelas"/"Belum Ditetapkan" become "Not set".
const CLASSES = ["A", "B", "C", "D", "D Pratama", "Not set"];
const CLASS_VAR = ["--kA", "--kB", "--kC", "--kD", "--kDP", "--kX"];

// ---------- settings: language and theme ----------
const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage blocked: setting lasts this visit only */ } },
};
let lang = store.get("lang", "en") === "id" ? "id" : "en";
let theme = store.get("theme", "system");
let areaMethod = store.get("areaMethod", ""); // checked against data.json in applyAreaMethod
const t = (key, ...args) => { const v = STRINGS[lang][key] ?? STRINGS.en[key]; return typeof v === "function" ? v(...args) : v; };
const num = n => Number(n).toLocaleString(lang === "id" ? "id-ID" : "en-US");
function applyTheme() {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

// ---------- helpers ----------
let D = null;
const state = { view: "map", selected: null, place: null, specLimit: PAGE_SIZE, hospLimit: HOSP_PAGE, allSpecs: false, canSave: false };
const narrow = matchMedia("(max-width: 860px)");
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const fmt = x => (x == null ? "n/a" : Number.isInteger(x) ? String(x) : x.toFixed(x < 1 ? 2 : 1).replace(/\.0$/, ""));
const bandOf = beds => BANDS.findIndex(([lo, hi]) => beds >= lo && beds < hi);
const lbl = i => `<span class="lbl l${i}">${t("need")[i]}</span>`;
const specLabel = i => lang === "id" ? D.specialties[i].name_id : D.specialties[i].name;
const specName = i => `${specLabel(i)} (${D.specialties[i].code})`;
const ownName = o => t(`own.${o}`);
// Area reasons say "{kab}"; each hospital's own kab/kota name goes in.
const kabName = h => D.kabById.get(h.kab_id)?.kab ?? h.kab;
const reasonText = (i, h) => (lang === "id" && D.reasons_id ? D.reasons_id[i] : D.reasons[i]).replace("{kab}", h ? kabName(h) : "");
const provKey = s => { const k = String(s).toLowerCase().replace(/daerah istimewa|d\.i\./g, "di").replace(/[^a-z]/g, ""); return ({ diyogyakarta: "yogyakarta", dkijakarta: "jakarta", daerahkhususjakarta: "jakarta", kepbangkabelitung: "kepulauanbangkabelitung" })[k] || k; };

const classOf = h => ({ A: "A", B: "B", C: "C", D: "D", "D PRATAMA": "D Pratama" })[h.kelas] || "Not set";
const classIndex = h => CLASSES.indexOf(classOf(h));
const className = c => c === "Not set" ? t("cls.notSet") : c;
const classBadge = (h, long) => {
  const c = classOf(h);
  const text = long ? (c === "Not set" ? t("cls.longNotSet") : t("cls.long", c)) : className(c);
  return `<span class="kelas" style="--k:var(${CLASS_VAR[classIndex(h)]})">${esc(text)}</span>`;
};
const classShort = h => ({ "D Pratama": "Dp", "Not set": "?" })[classOf(h)] || classOf(h);

function pointsText(r) {
  const names = t("parts");
  const parts = [3, 4, 5, 6].filter(i => r[i]).map(i => `+${fmt(r[i])} ${names[i - 3]}`);
  return parts.length ? t("points", parts.join(", "), fmt(r[7])) : t("pointsNone");
}
const pillarTitle = r => t("pillarTitle", fmt(r[7]), pointsText(r));
const scoreCell = r => `<span class="score" title="${esc(pillarTitle(r))}">${fmt(r[7])}</span>`;

// Kemenkes DREAMS count for the 7 basic specialists at public hospitals: [asn, blud, contract, total]
const dreamsOf = (h, si) => h.dreams ? h.dreams[D.specialties[si].code] || null : null;
const sirsMain = (h, r) => r[1] - (h.sub[D.specialties[r[0]].code] || 0);
function dreamsCell(h, r) {
  const d = dreamsOf(h, r[0]);
  if (!d) return `<td class="r num note" data-sort="">–</td>`;
  const main = sirsMain(h, r), differs = d[3] !== main;
  // DREAMS counts base specialists only, so compare against SIRS without its subspecialists.
  const tip = `${t("dreamsTip", d[0], d[1], d[2])} ${t("sirsNote", main, r[1] - main)}${differs ? t("differs") : t("same")}`;
  return `<td class="r num${differs ? " cell-half" : ""}" data-sort="${d[3]}" title="${esc(tip)}">${d[3]}</td>`;
}

// How often the data contradicts itself, computed from the loaded data so the wording stays true after rebuilds.
function accuracyStats() {
  const seven = new Set(["Sp.A", "Sp.B", "Sp.OG", "Sp.PD", "Sp.An", "Sp.Rad", "Sp.PK"]);
  let pairs = 0, within1 = 0, high = 0, contradicted = 0;
  for (const h of D.hospitals) {
    if (!h.dreams) continue;
    for (const r of h.scores) {
      const code = D.specialties[r[0]].code;
      if (!seven.has(code)) continue;
      const d = h.dreams[code][3], main = r[1] - (h.sub[code] || 0);
      pairs++;
      if (Math.abs(d - main) <= 1) within1++;
      if (r[8] === 2) { high++; if (r[1] === 0 && d > 0) contradicted++; }
    }
  }
  const priv = D.hospitals.filter(h => h.own === "Private").length;
  return { pairs, within1, high, contradicted, priv, share: high ? Math.round(contradicted / high * 100) : 0 };
}

// ---------- area check method ----------
// data.json has the area points of every method per kab/kota. Switching method recomputes D, total, label and
// reasons exactly as scoring.py does (pillar_d, score_pair, label_for).
const areaName = (m = areaMethod) => t("area.name")[m];
function areaFor(h, r) {
  const k = D.kabById.get(h.kab_id);
  if (!k) return [null, D.area.missing]; // no population data: reported even when the gate fails
  if (!r[11]) return [0, -1];
  return [k.area[areaMethod][r[0]], k.area_r[areaMethod][r[0]]];
}
function applyAreaMethod() {
  if (!D.area.methods.includes(areaMethod)) areaMethod = D.area.default;
  for (const h of D.hospitals) {
    for (const r of h.scores) {
      const [d, rid] = areaFor(h, r);
      r[6] = d;
      r[7] = Math.min(Math.round((r[3] + r[4] + r[5] + (d || 0) + r[12]) * 100) / 100, 100);
      r[8] = r[1] === 0 && (r[3] > 0 || r[4] > 0) ? 2 : r[7] >= 60 ? 2 : r[7] >= 30 ? 1 : 0;
      r[9] = rid >= 0 ? [...r[13], rid] : r[13];
    }
    h.maxLevel = Math.max(...h.scores.map(r => r[8]));
    h.maxTotal = Math.max(...h.scores.map(r => r[7]));
  }
}
const areaNote = () => `<p class="note">${esc(t("area.current", areaName()))} <a href="#settings">${esc(t("area.change"))}</a></p>`;

// ---------- CPNS 2026 openings ----------
// casn.json comes from casn_match.py. rows: [unit, qualification, jabatan, openings]. A unit is a hospital
// (hid = SIRS id) or a puskesmas/other unit with its own point (loc kec, desa or kab). On the openings map the
// units at one point form a "place"; a hospital's place sits on its SIRS pin. Openings never change the need score.
let C = null;
async function loadCasn() {
  try {
    const res = await fetch("casn.json", { cache: "no-store" });
    if (!res.ok) return;
    C = await res.json();
  } catch (e) { C = null; return; }
  C.byHosp = new Map();
  const places = new Map();
  C.units.forEach(u => { u.rows = []; });
  for (const r of C.rows) C.units[r[0]].rows.push(r);
  for (const u of C.units) {
    if (u.hid) (C.byHosp.get(u.hid) || C.byHosp.set(u.hid, []).get(u.hid)).push(u);
    const h = u.loc === "hosp" ? D.byId.get(u.hid) : null;
    if (!h && !(u.loc && u.loc !== "hosp")) continue; // no location: listed under Data quality
    const key = h ? `h:${h.id}` : `${u.lat},${u.lng}`;
    if (!places.has(key)) places.set(key, h ? { hid: h.id, lat: h.lat, lng: h.lng, loc: "hosp", kab_id: h.kab_id, units: [] }
      : { hid: null, lat: u.lat, lng: u.lng, loc: u.loc, kab_id: u.kab_id, units: [] });
    places.get(key).units.push(u);
  }
  C.places = [...places.values()];
}
// Nothing ticked in the qualification filter means every qualification.
// "group:medis" / "group:nakes" pick every qualification of tenaga medis or tenaga kesehatan.
const qualOk = (f, qi) => !f.casn.size || f.casn.has(C.quals[qi].key) || f.casn.has(`group:${C.quals[qi].group}`);
const qualLabel = qi => lang === "id" ? C.quals[qi].id : C.quals[qi].en;
// Short text for the filter button: "Profesi dokter", or the specialty code.
const qualShort = q => q.short || q.code || (lang === "id" ? q.id : q.en);
const GROUPS = ["medis", "nakes"];
// Label of a qualification filter value, for the legend title.
const keyLabel = k => k.startsWith("group:") ? t(`casn.all.${k.slice(6)}`) : qualLabel(C.quals.findIndex(q => q.key === k));
const unitCount = (u, f) => u.rows.reduce((s, r) => s + (qualOk(f, r[1]) ? r[3] : 0), 0);
const placeCount = (p, f) => p.units.reduce((n, u) => n + unitCount(u, f), 0);
const kabText = id => { const k = D.kabById.get(id); return k ? `${k.kab}, ${k.prov}` : ""; };
let kabProv = null; // kab_id -> province as hospitals spell it, so the province filter works for puskesmas
const placeProv = p => p.hid ? D.byId.get(p.hid).prov
  : (kabProv ||= new Map(D.hospitals.map(h => [h.kab_id, h.prov]))).get(p.kab_id) ?? D.kabById.get(p.kab_id)?.prov ?? "";
const placeWhere = p => p.loc === "kab" ? kabText(p.kab_id) : p.units[0].where;
const placeName = p => p.hid ? D.byId.get(p.hid).name : p.units.length === 1 ? p.units[0].name : t("casn.spotMany", p.units.length, placeWhere(p));
function placePasses(p, f, provs) {
  if (provs.size && !provs.has(provKey(placeProv(p)))) return false;
  if (f.kab.size && !f.kab.has(p.kab_id)) return false;
  if (f.q && ![placeName(p), kabText(p.kab_id), ...p.units.map(u => `${u.name} ${u.where || ""}`)].join(" ").toLowerCase().includes(f.q)) return false;
  return true;
}
// Openings list for a drawer or page: the ones matching the qualification filter first, the rest folded away.
function openingsHTML(units, f) {
  const all = units.flatMap(u => u.rows.map(r => [u, r])).sort((a, b) => b[1][3] - a[1][3]);
  const on = f.casn.size > 0;
  const hit = on ? all.filter(([, r]) => qualOk(f, r[1])) : all, rest = on ? all.filter(([, r]) => !qualOk(f, r[1])) : [];
  // r: [unit, qualification, note (jabatan, or the degrees a position takes), openings, department?]
  const li = ([, r]) => `<li><b class="num">${r[3]}×</b> <span>${esc(qualLabel(r[1]))}<span class="note">${esc(C.notes[r[2]])}${r[4] != null ? ` · ${esc(C.depts[r[4]])}` : ""}</span></span></li>`;
  return `${hit.length ? `<ul class="openings">${hit.map(li).join("")}</ul>` : ""}
    ${rest.length ? `<details class="openings-more"><summary>${esc(t("casn.other", rest.reduce((s, [, r]) => s + r[3], 0)))}</summary><ul class="openings">${rest.map(li).join("")}</ul></details>` : ""}`;
}
// Links to the official lists, one per group.
const officialLinks = () => `${esc(t("casn.official"))}: ${GROUPS.filter(g => C.meta.groups[g]).map(g => `<a href="${esc(C.meta.groups[g].source)}" target="_blank" rel="noopener">${esc(t(`casn.group.${g}`))}</a>`).join(" · ")}`;
const casnFoot = () => `<p class="note">${esc(t("casn.verify"))} ${officialLinks()}. ${esc(t("casn.scoreNote"))}</p>`;
// One box of openings: title, list, which Kemenkes hospital they are filed under, and an optional button.
function openingsBox(units, f, title, button = "") {
  const total = units.reduce((s, u) => s + u.rows.reduce((n, r) => n + r[3], 0), 0);
  const vias = [...new Set(units.map(u => u.via).filter(Boolean))];
  return `<section class="casn-box"><h3>${esc(title)} · ${esc(t("casn.n", total))}</h3>${openingsHTML(units, f)}
    ${vias.length ? `<p class="note">${esc(t("casn.via", vias.join(", ")))}</p>` : ""}${button}</section>`;
}
// On the hospital map and hospital page: this hospital's openings, with a way to the openings map.
function casnHospHTML(h) {
  const units = C?.byHosp.get(h.id);
  if (!units) return "";
  return openingsBox(units, F(), t("casn.here"), `<button type="button" class="ghost" data-openings="${esc(h.id)}">${esc(t("casn.toMap"))}</button>`) + casnFoot();
}
function wireOpeningsLinks(root) {
  root.querySelectorAll("[data-openings]").forEach(b => b.onclick = () => showOpeningsOf(b.dataset.openings));
}
function showOpeningsOf(hid) {
  const p = C.places.find(x => x.hid === hid) || C.places.find(x => x.units.some(u => u.hid === hid));
  state.place = p || null;
  // If none of its openings match the chosen qualification, show every qualification so it appears on the map.
  if (p && MS.casn.values.size && !placeCount(p, { casn: MS.casn.values })) MS.casn.values.clear();
  location.hash = "#openings";
  if (p) setTimeout(() => flyToPoint(p.lat, p.lng, p.loc === "kab" ? 10 : 12), 60);
}

// ---------- multi-select filters ----------
// Each filter is a dropdown of checkboxes; nothing ticked means "all".
const MS = {};
function msDefine(key, label, allText, options, { search = false } = {}) {
  const prev = MS[key];
  MS[key] = { key, label, allText, options, search, values: prev ? prev.values : new Set() };
  const valid = new Set(options.map(o => String(o[0])));
  for (const v of [...MS[key].values]) if (!valid.has(v)) MS[key].values.delete(v);
}
function msButtonText(m) {
  if (!m.values.size) return m.allText;
  if (m.values.size === 1) { const v = [...m.values][0], o = m.options.find(x => String(x[0]) === v) || [, v]; return o[2] ?? o[1]; }
  return t("ms.nSel", m.values.size);
}
function msHTML(m) {
  return `<div class="f ms" data-ms="${m.key}"><span>${esc(m.label)}</span>
    <button type="button" class="ms-btn${m.values.size ? " active" : ""}" aria-haspopup="true" aria-expanded="false">${esc(msButtonText(m))}</button>
    <div class="ms-pop" hidden>
      ${m.search ? `<input type="search" placeholder="${esc(t("ms.search"))}" aria-label="${esc(m.label)}">` : ""}
      <div class="ms-actions"><span class="ms-count">${m.values.size ? esc(t("ms.nSel", m.values.size)) : ""}</span><button type="button" class="ghost" data-act="clear">${esc(t("ms.clear"))}</button><button type="button" class="ms-done" data-act="done">${esc(t("close"))}</button></div>
      <div class="ms-list">${m.options.map(([v, text]) => `<label${String(v).startsWith("group:") ? ' class="ms-group"' : ""}><input type="checkbox" value="${esc(v)}"${m.values.has(String(v)) ? " checked" : ""}> ${esc(text)}</label>`).join("")}</div>
    </div></div>`;
}
function msWire(root) {
  root.querySelectorAll(".ms").forEach(box => {
    const m = MS[box.dataset.ms], btn = box.querySelector(".ms-btn"), pop = box.querySelector(".ms-pop");
    const refresh = () => {
      btn.textContent = msButtonText(m);
      btn.classList.toggle("active", m.values.size > 0);
      box.querySelector(".ms-count").textContent = m.values.size ? t("ms.nSel", m.values.size) : "";
    };
    btn.onclick = e => {
      e.stopPropagation();
      const open = pop.hidden;
      closeAllMs();
      pop.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      // Open toward the left when the dropdown would run off the right edge of the window.
      pop.classList.remove("right");
      if (open && pop.getBoundingClientRect().right > window.innerWidth - 8) pop.classList.add("right");
      // Phones open the list as a bottom sheet; focusing its search box would cover it with the keyboard.
      if (open && matchMedia("(pointer: fine)").matches) pop.querySelector("input")?.focus();
    };
    pop.onclick = e => e.stopPropagation();
    pop.querySelectorAll("input[type=checkbox]").forEach(cb => cb.onchange = () => {
      cb.checked ? m.values.add(cb.value) : m.values.delete(cb.value);
      refresh();
      onFilterChange(m.key);
    });
    pop.querySelector("[data-act=done]").onclick = () => closeAllMs();
    pop.querySelector("[data-act=clear]").onclick = () => {
      m.values.clear();
      pop.querySelectorAll("input[type=checkbox]").forEach(cb => cb.checked = false);
      refresh();
      onFilterChange(m.key);
    };
    const s = pop.querySelector("input[type=search]");
    if (s) s.oninput = () => {
      const q = s.value.trim().toLowerCase();
      pop.querySelectorAll(".ms-list label").forEach(l => l.hidden = q && !l.textContent.toLowerCase().includes(q));
    };
  });
}
function closeAllMs() {
  document.querySelectorAll(".ms-pop").forEach(p => { p.hidden = true; p.parentElement.querySelector(".ms-btn")?.setAttribute("aria-expanded", "false"); });
}
function setFilter(key, values) {
  MS[key].values = new Set(values.map(String));
  if (key === "prov") defineKab();
  renderFilters();
}
function defineKab() {
  const provs = MS.prov.values, kabs = new Map();
  D.hospitals.forEach(h => { if (!provs.size || provs.has(h.prov)) kabs.set(h.kab_id, provs.size === 1 ? h.kab : `${h.kab}, ${h.prov}`); });
  msDefine("kab", t("f.kab"), t("f.all"), [...kabs].sort((a, b) => a[1].localeCompare(b[1])), { search: true });
}
let casnDefaulted = false;
function defineFilters() {
  if (C) {
    // Grouped list: "All tenaga medis", its qualifications, then "All tenaga kesehatan" and its positions.
    msDefine("casn", t("f.qual"), t("f.qualAll"), GROUPS.filter(g => C.meta.groups[g]).flatMap(g => [
      [`group:${g}`, `${t(`casn.allLong.${g}`)} · ${num(C.meta.groups[g].openings)}`, t(`casn.group.${g}`)],
      ...C.quals.filter(q => q.group === g).map(q => [q.key, `${lang === "id" ? q.id : q.en} · ${num(q.n)}`, qualShort(q)])]), { search: true });
    // The openings map starts on Profesi dokter; other qualifications can be picked.
    if (!casnDefaulted) { MS.casn.values.add("dr"); casnDefaulted = true; }
  }
  msDefine("prov", t("f.prov"), t("f.provAll"), [...new Set(D.hospitals.map(h => h.prov))].sort().map(p => [p, p]), { search: true });
  defineKab();
  msDefine("own", t("f.own"), t("f.all"), OWNERS.map(o => [o, ownName(o)]));
  msDefine("type", t("f.type"), t("f.all"), [...new Set(D.hospitals.map(h => h.type))].sort().map(x => [x, x]));
  msDefine("kelas", t("f.kelas"), t("f.all"), CLASSES.map(c => [c, c === "Not set" ? t("cls.notSet") : t("cls.long", c)]));
  msDefine("band", t("f.band"), t("f.all"), t("bands").map((b, i) => [i, b]));
  msDefine("spec", t("f.spec"), t("f.specAll"), D.specialties.map((s, i) => [i, specName(i)]), { search: true });
  msDefine("label", t("f.label"), t("f.all"), [[2, t("levelShort")[2]], [1, t("levelShort")[1]], [0, t("levelShort")[0]]]);
}
// The openings map has its own filters: qualification, province, kab/kota and search. Hospital filters stay
// set for the hospital views but are not shown or used there.
const openingsView = () => state.view === "openings";
const foldedKeys = () => openingsView() ? ["prov", "kab"] : ["prov", "kab", "own", "type", "kelas", "band", "spec", "label"];
const toggleHTML = () => { const n = foldedKeys().filter(k => MS[k].values.size).length; return `${esc(filtersOpen ? t("f.less") : t("f.more"))}${n ? ` <span class="badge">${n}</span>` : ""}`; };
let searchText = "", filtersOpen = false, filterMode = null; // filtersOpen: phones only, where the filter list folds away
function renderFilters() {
  const form = $("filters"), qual = openingsView() && MS.casn;
  filterMode = openingsView();
  form.innerHTML = `<label class="f f-search" for="f-q">${esc(t("f.search"))}<input id="f-q" type="search" placeholder="${esc(t(qual ? "f.searchPhOpen" : "f.searchPh"))}" value="${esc(searchText)}"></label>
    ${qual ? msHTML(MS.casn).replace('class="f ms"', 'class="f ms f-casn"') : ""}
    <button type="button" id="f-toggle" class="ghost f-toggle" aria-expanded="${filtersOpen}" aria-controls="f-more">${toggleHTML()}</button>
    <div class="f-more" id="f-more">${foldedKeys().map(k => msHTML(MS[k])).join("")}
    <button type="button" id="f-reset" class="ghost">${esc(t("f.clear"))}</button></div>`;
  form.classList.toggle("open", filtersOpen);
  form.classList.toggle("no-casn", !qual);
  msWire(form);
  $("f-toggle").onclick = () => { filtersOpen = !filtersOpen; closeAllMs(); renderFilters(); };
  let timer;
  $("f-q").oninput = e => { searchText = e.target.value; clearTimeout(timer); timer = setTimeout(() => onFilterChange("q"), 200); };
  // Clears what this view shows; on the openings map that leaves every qualification.
  $("f-reset").onclick = () => {
    searchText = "";
    [...foldedKeys(), ...(qual ? ["casn"] : [])].forEach(k => MS[k].values.clear());
    defineKab(); renderFilters(); onFilterChange("reset");
  };
}
function onFilterChange(key) {
  if (key === "prov") {
    defineKab();
    const box = document.querySelector('.ms[data-ms="kab"]');
    if (box) { const tmp = document.createElement("div"); tmp.innerHTML = msHTML(MS.kab); box.replaceWith(tmp.firstElementChild); msWire($("filters")); }
  }
  if ($("f-toggle")) $("f-toggle").innerHTML = toggleHTML(); // keep the count on the phone "Filters" button current
  state.specLimit = PAGE_SIZE;
  state.hospLimit = HOSP_PAGE;
  render();
}
const F = () => ({
  q: searchText.trim().toLowerCase(),
  prov: MS.prov.values, kab: MS.kab.values, own: MS.own.values, type: MS.type.values, kelas: MS.kelas.values,
  band: new Set([...MS.band.values].map(Number)), label: new Set([...MS.label.values].map(Number)),
  spec: [...MS.spec.values].map(Number).sort((a, b) => a - b),
  casn: MS.casn && openingsView() ? MS.casn.values : new Set(),
});
function hospitalPasses(h, f) {
  if (f.prov.size && !f.prov.has(h.prov)) return false;
  if (f.kab.size && !f.kab.has(h.kab_id)) return false;
  if (f.own.size && !f.own.has(h.own)) return false;
  if (f.type.size && !f.type.has(h.type)) return false;
  if (f.kelas.size && !f.kelas.has(classOf(h))) return false;
  if (f.band.size && !f.band.has(bandOf(h.beds))) return false;
  if (f.q && !(h.name.toLowerCase().includes(f.q) || h.kab.toLowerCase().includes(f.q))) return false;
  return true;
}
// With several specialties chosen, a hospital's level is its most urgent one among them.
function levelOf(h, f) { return f.spec.length ? Math.max(...f.spec.map(i => h.scores[i][8])) : h.maxLevel; }
function visibleHospitals(f = F()) {
  return D.hospitals.filter(h => hospitalPasses(h, f) && (!f.label.size || f.label.has(levelOf(h, f))));
}
// (hospital, specialty) pairs that pass every filter, including need level
function visiblePairs(f = F()) {
  const out = [];
  for (const h of D.hospitals) {
    if (!hospitalPasses(h, f)) continue;
    const rows = f.spec.length ? f.spec.map(i => h.scores[i]) : h.scores;
    for (const r of rows) if (!f.label.size || f.label.has(r[8])) out.push([h, r]);
  }
  return out;
}

// ---------- reasons ----------
function reasonsHTML(h, r, tag = "div", limit) {
  return r[9].slice(0, limit ?? r[9].length).map(i => {
    let text = esc(reasonText(i, h));
    // Area reasons are about the whole kab/kota, so they don't link to this hospital's KMK page.
    if (D.reasons[i].includes("KMK 1277") && r[13].includes(i) && h.kmk) text += ` <a href="kmk.pdf#page=${h.kmk.page}" target="_blank" rel="noopener">${t("pageRef", h.kmk.page)}</a>`;
    return `<${tag}>${text}</${tag}>`;
  }).join("");
}
const inferred = r => (D.specialties[r[0]].floor && r[3] > 0) || r[4] > 0 ? `<div class="note">${esc(t("inferred"))}</div>` : "";

// ---------- map ----------
// One Leaflet map serves two views: the hospital map (#map, need scores) and the CPNS openings map (#openings).
let map, markerLayer, layersControl, canvasRenderer, colorBy = store.get("colorBy", "need");
let legendMin = narrow.matches; // the legend starts folded on phones, where it would cover the map
let showSpots = store.get("casnSpots", "1") === "1"; // openings map: puskesmas and other units
let showHosps = store.get("casnHosps", "1") === "1"; // openings map: hospitals
const LETTER_ZOOM = 10; // hospital map: from this zoom on, pins grow and show the class letter
const COUNT_ZOOM = 8; // openings map: markers show their number of openings from this zoom on
const INDONESIA = [[-10.5, 95.5], [5.5, 140.5]];
let fontBody = null, startView = null, openingsFitted = false;
const labelMode = () => { const z = map.getZoom(); return (z >= LETTER_ZOOM ? 2 : 0) + (z >= COUNT_ZOOM ? 1 : 0); };
function markerSize(beds) { let s = SIZE_STEPS[0][1]; for (const [lo, px] of SIZE_STEPS) if (beds >= lo) s = px; return s; }
function shapeSVG(shape, size, fill, stroke, dashed, strokeW = 1.5) {
  const p = strokeW, w = size, c = w / 2, dash = dashed ? ` stroke-dasharray="3 2"` : "";
  const attrs = `fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}"${dash}`;
  const body = shape === "circle" ? `<circle cx="${c}" cy="${c}" r="${c - p}" ${attrs}/>`
    : shape === "diamond" ? `<polygon points="${c},${p} ${w - p},${c} ${c},${w - p} ${p},${c}" ${attrs}/>`
    : shape === "triangle" ? `<polygon points="${c},${p} ${w - p},${w - p} ${p},${w - p}" ${attrs}/>`
    : `<rect x="${p + 1}" y="${p + 1}" width="${w - 2 * p - 2}" height="${w - 2 * p - 2}" ${attrs}/>`;
  return `<svg width="${w}" height="${w}" viewBox="0 0 ${w} ${w}" aria-hidden="true">${body}</svg>`;
}
// Pins are drawn on one shared canvas: thousands of HTML markers made panning and zooming lag.
const ShapeMarker = L.CircleMarker.extend({
  options: { shape: "circle" },
  _updatePath() {
    const r = this._renderer;
    if (!r._drawing || this._empty()) return;
    const { x, y } = this._point, s = this._radius, ctx = r._ctx;
    const font = `700 ${Math.max(9, Math.round(s * 1.05))}px ${fontBody ||= css("--font-body")}`;
    ctx.beginPath();
    if (this.options.shape === "badge") {
      // Rounded tag, as wide as its number: puskesmas and other units with CPNS openings.
      ctx.font = font;
      const w = Math.max(s * 2, this.options.label ? ctx.measureText(this.options.label).width + s * 1.1 : 0);
      if (ctx.roundRect) ctx.roundRect(x - w / 2, y - s, w, s * 2, s * 0.6); else ctx.rect(x - w / 2, y - s, w, s * 2);
    }
    else if (this.options.shape === "diamond") { ctx.moveTo(x, y - s * 1.15); ctx.lineTo(x + s * 1.15, y); ctx.lineTo(x, y + s * 1.15); ctx.lineTo(x - s * 1.15, y); ctx.closePath(); }
    else if (this.options.shape === "triangle") { ctx.moveTo(x, y - s * 1.15); ctx.lineTo(x + s * 1.1, y + s * 0.85); ctx.lineTo(x - s * 1.1, y + s * 0.85); ctx.closePath(); }
    else if (this.options.shape === "square") { ctx.rect(x - s * 0.88, y - s * 0.88, s * 1.76, s * 1.76); }
    else { ctx.arc(x, y, s, 0, Math.PI * 2); }
    r._fillStroke(ctx, this);
    if (this.options.label) {
      ctx.font = font;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = this.options.labelColor || "#fff";
      ctx.fillText(this.options.label, x, y + (this.options.shape === "triangle" ? s * 0.25 : 0.5));
    }
  },
});
function styleFor(h, level, selected) {
  const letters = map.getZoom() >= LETTER_ZOOM;
  return {
    radius: (markerSize(h.beds) + (selected ? 6 : 0) + (letters ? 8 : 0)) / 2,
    fillColor: css(colorBy === "class" ? CLASS_VAR[classIndex(h)] : LEVEL_VAR[level]), fillOpacity: 1,
    label: letters ? classShort(h) : null, labelColor: null,
    color: selected ? css("--ink") : h.approx ? css("--approx") : css("--panel"),
    weight: selected ? 2.5 : h.approx ? 2 : 1.2, dashArray: h.approx ? "3 2" : null,
  };
}
const BASE_LAYERS = {
  osm: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png", 19, "osm"],
  light: ["https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png", 19, "carto"],
  dark: ["https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", 19, "carto"],
  sat: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", 19, "esri"],
  topo: ["https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", 17, "topo"],
};
const OVERLAYS = {
  roads: "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}",
  places: "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
};
const tileLayers = {};
function initMap() {
  map = L.map("map", { zoomControl: true, minZoom: 5 }).fitBounds(JAVA);
  const osm = "&copy; <a href='https://www.openstreetmap.org/copyright'>OpenStreetMap</a> contributors";
  const attrib = { osm, carto: osm + " &copy; CARTO", esri: "Imagery &copy; Esri", topo: osm + " &copy; OpenTopoMap" };
  for (const [k, [url, maxZoom, a]] of Object.entries(BASE_LAYERS)) tileLayers[k] = L.tileLayer(url, { maxZoom, attribution: attrib[a] });
  for (const [k, url] of Object.entries(OVERLAYS)) tileLayers[k] = L.tileLayer(url, { maxZoom: 19, attribution: "&copy; Esri" });
  (tileLayers[store.get("basemap", "osm")] || tileLayers.osm).addTo(map);
  buildLayersControl();
  map.on("baselayerchange", e => store.set("basemap", Object.keys(tileLayers).find(k => tileLayers[k] === e.layer) || "osm"));
  markerLayer = L.layerGroup().addTo(map);
  startView = [map.getCenter(), map.getZoom()];
  let lastMode = labelMode();
  map.on("zoomend", () => { const m = labelMode(); if (m !== lastMode) { lastMode = m; renderMap(); } });
  // Fingers need a bigger hit area than a mouse pointer.
  canvasRenderer = L.canvas({ padding: 0.5, tolerance: matchMedia("(pointer: coarse)").matches ? 10 : 4 });
  // Showing or folding the filter bar resizes the map.
  if (window.ResizeObserver) new ResizeObserver(() => map.invalidateSize()).observe($("map"));
  D.hospitals.forEach(h => {
    if (h.lat == null) return;
    h.marker = new ShapeMarker([h.lat, h.lng], { renderer: canvasRenderer, shape: SHAPES[h.own] })
      .bindTooltip(() => `${esc(h.name)} · ${esc(classOf(h) === "Not set" ? t("cls.longNotSet") : t("cls.long", classOf(h)))}`, { direction: "top", offset: [0, -6] })
      .on("click", () => selectHospital(h));
  });
}
// Rebuilt when the language changes, so layer names follow it.
function buildLayersControl() {
  if (layersControl) layersControl.remove();
  const names = t("layers");
  const base = Object.fromEntries(Object.keys(BASE_LAYERS).map(k => [names[k], tileLayers[k]]));
  const over = Object.fromEntries(Object.keys(OVERLAYS).map(k => [names[k], tileLayers[k]]));
  // Top left, under the zoom buttons, so the hospital drawer on the right never covers it.
  layersControl = L.control.layers(base, over, { position: "topleft" }).addTo(map);
}
function renderNotice() {
  const el = $("notice");
  let hidden = false;
  try { hidden = sessionStorage.getItem("noticeHidden") === "1"; } catch (e) { /* storage blocked: show it */ }
  if (hidden) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `<span>${t("notice", accuracyStats().share)} <a href="#about">${esc(t("dataLimits"))}</a></span>
    <button type="button" class="close" id="noticeClose" aria-label="${esc(t("noticeHide"))}">×</button>`;
  $("noticeClose").onclick = () => { try { sessionStorage.setItem("noticeHidden", "1"); } catch (e) { /* ignore */ } el.hidden = true; };
}
function renderMap() {
  if (openingsView()) renderOpenings(); else renderHospitalMap();
}
function renderHospitalMap() {
  renderNotice();
  const f = F();
  markerLayer.clearLayers();
  // Canvas draws in insertion order: Low first, High on top, the selected hospital last.
  const list = visibleHospitals(f).filter(h => h.marker)
    .map(h => [h, levelOf(h, f), h === state.selected])
    .sort((a, b) => a[2] - b[2] || a[1] - b[1]);
  for (const [h, level, sel] of list) markerLayer.addLayer(h.marker.setStyle(styleFor(h, level, sel)));
  renderLegend(f, list.length);
}
function renderLegend(f, shown) {
  const el = $("legend");
  el.className = "legend" + (legendMin ? " min" : "");
  const what = f.spec.length === 1 ? t("what.one", specLabel(f.spec[0])) : f.spec.length > 1 ? t("what.many", f.spec.length) : t("what.any");
  const need = t("need");
  const sw = (lvl, label) => `<span>${shapeSVG("circle", 12, css(LEVEL_VAR[lvl]), css("--panel"))}${esc(label)}</span>`;
  const shp = own => `<span>${shapeSVG(SHAPES[own], 13, css("--muted"), css("--panel"))}${esc(ownName(own))}</span>`;
  el.innerHTML = `
    <button type="button" class="ghost legend-toggle" id="legendToggle" aria-expanded="${!legendMin}">${esc(legendMin ? t("legend.show") : t("legend.hide"))}</button>
    <div class="seg" role="group">
      <button type="button" class="${colorBy === "need" ? "" : "ghost"}" data-color="need">${esc(t("legend.colorNeed"))}</button>
      <button type="button" class="${colorBy === "class" ? "" : "ghost"}" data-color="class">${esc(t("legend.colorClass"))}</button></div>
    ${colorBy === "class"
      ? `<div><h4>${esc(t("legend.classTitle"))}</h4><div class="row">${CLASSES.map((c, i) => `<span>${shapeSVG("circle", 12, css(CLASS_VAR[i]), css("--panel"))}${esc(c === "Not set" ? t("cls.notSet") : t("cls.long", c))}</span>`).join("")}</div></div>`
      : `<div><h4>${esc(t("legend.needTitle", what))}</h4><div class="row">${sw(2, need[2])}${sw(1, need[1])}${sw(0, t("legend.lowOrNone"))}</div></div>`}
    <div class="note">${esc(t("legend.letters"))}</div>
    <div><h4>${esc(t("legend.shape"))}</h4><div class="row">${OWNERS.map(shp).join("")}</div></div>
    <div><h4>${esc(t("legend.size"))}</h4><div class="row">${SIZE_STEPS.map(([, px], i) => `<span>${shapeSVG("circle", px, "transparent", css("--muted"))}${esc(t("sizes")[i])}</span>`).join("")}</div></div>
    <div class="row"><span>${shapeSVG("circle", 13, css("--low"), css("--approx"), true, 2)}${esc(t("legend.approx"))}</span></div>
    ${C ? `<div class="note"><a href="#openings">${esc(t("casn.mapLink"))}</a></div>` : ""}
    <div class="note">${esc(t("legend.shown", num(shown)))}</div>`;
  $("legendToggle").onclick = () => { legendMin = !legendMin; renderLegend(f, shown); };
  el.querySelectorAll("[data-color]").forEach(b => b.onclick = () => { colorBy = b.dataset.color; store.set("colorBy", colorBy); renderMap(); });
}

// ---------- openings map ----------
function placeMarker(p) {
  return p.marker ||= new ShapeMarker([p.lat, p.lng], { renderer: canvasRenderer, shape: "badge" })
    .bindTooltip(() => esc(placeName(p)), { direction: "top", offset: [0, -8] })
    .on("click", () => selectPlace(p));
}
// Hospitals blue, puskesmas and other units dark; a dashed outline means "somewhere in this kab/kota".
function placeStyle(p, n, selected) {
  const big = labelMode() % 2 === 1, kab = p.loc === "kab", hosp = Boolean(p.hid);
  return {
    radius: (big ? (hosp ? 10 : 9) : (hosp ? 5 : 4)) + (selected ? 3 : 0),
    fillColor: css(hosp ? "--kB" : "--ink"), fillOpacity: 1,
    label: big ? String(n) : null, labelColor: hosp ? "#fff" : css("--panel"),
    color: selected ? css("--accent") : kab ? css("--approx") : css("--panel"),
    weight: selected ? 3 : kab ? 2 : 1, dashArray: kab ? "3 2" : null,
  };
}
function renderOpenings() {
  $("notice").hidden = true; // the "estimates" notice is about need scores
  // Openings are spread over all of Indonesia: the first visit zooms out from the Java start view.
  if (!openingsFitted) {
    openingsFitted = true;
    if (map.getZoom() === startView[1] && map.getCenter().equals(startView[0], 0.05)) map.fitBounds(INDONESIA, { animate: false });
  }
  const f = F(), provs = new Set([...f.prov].map(provKey));
  // Drawn rough places first, then puskesmas, then hospitals, the selected place last.
  const rank = p => p === state.place ? 3 : p.hid ? 2 : p.loc === "kab" ? 0 : 1;
  const items = C.places.filter(p => (p.hid ? showHosps : showSpots) && placePasses(p, f, provs))
    .map(p => [p, placeCount(p, f)]).filter(x => x[1] > 0);
  // The place whose details are open always stays on the map, even if a filter would hide it.
  const sel = state.place;
  if (sel && !items.some(x => x[0] === sel)) items.push([sel, placeCount(sel, f) || placeCount(sel, { casn: new Set() })]);
  items.sort((a, b) => rank(a[0]) - rank(b[0]));
  markerLayer.clearLayers();
  for (const [p, n] of items) markerLayer.addLayer(placeMarker(p).setStyle(placeStyle(p, n, p === state.place)));
  renderOpeningsLegend(f, items);
}
const badgeSVG = (text, fill, ink, dashed) => `<svg width="22" height="18" viewBox="0 0 22 18" aria-hidden="true"><rect x="1.5" y="1.5" width="19" height="15" rx="5.5" fill="${fill}" stroke="${css(dashed ? "--approx" : "--panel")}" stroke-width="${dashed ? 2 : 1}"${dashed ? ' stroke-dasharray="3 2"' : ""}/><text x="11" y="12.8" text-anchor="middle" font-size="10" font-weight="700" fill="${ink}">${text}</text></svg>`;
function renderOpeningsLegend(f, items) {
  const el = $("legend");
  el.className = "legend" + (legendMin ? " min" : "");
  const keys = [...f.casn];
  const what = !keys.length ? t("casn.whatAny") : keys.length === 1 ? keyLabel(keys[0]) : t("casn.whatMany", keys.length);
  const openings = items.reduce((s, x) => s + x[1], 0);
  const unplaced = C.units.filter(u => !u.loc).reduce((s, u) => s + unitCount(u, f), 0);
  el.innerHTML = `
    <button type="button" class="ghost legend-toggle" id="legendToggle" aria-expanded="${!legendMin}">${esc(legendMin ? t("legend.show") : t("legend.hide"))}</button>
    <div class="legend-casn"><h4>${esc(t("casn.title", what))}</h4>
    <div class="row"><span>${badgeSVG(4, css("--kB"), "#fff")}${esc(t("casn.hosp"))}</span></div>
    <div class="row"><span>${badgeSVG(3, css("--ink"), css("--panel"))}${esc(t("casn.unit"))}</span></div>
    <div class="row"><span>${badgeSVG(5, css("--ink"), css("--panel"), true)}${esc(t("casn.unitKab"))}</span></div>
    <div class="note">${esc(t(labelMode() % 2 ? "casn.numbers" : "casn.zoomHint"))}</div>
    <label class="check"><input type="checkbox" id="casnHosps"${showHosps ? " checked" : ""}> ${esc(t("casn.showHosps"))}</label>
    <label class="check"><input type="checkbox" id="casnSpots"${showSpots ? " checked" : ""}> ${esc(t("casn.showUnits"))}</label>
    <div class="note">${esc(t("casn.shown", num(openings), num(items.length)))}
      ${unplaced ? `${esc(t("casn.unplaced", num(unplaced)))} <a href="#quality">${esc(t("casn.unplacedLink"))}</a>.` : ""}</div>
    <div class="note">${esc(t("casn.source", C.meta.downloaded))} ${officialLinks()}</div></div>`;
  $("legendToggle").onclick = () => { legendMin = !legendMin; renderOpeningsLegend(f, items); };
  $("casnSpots").onchange = e => { showSpots = e.target.checked; store.set("casnSpots", showSpots ? "1" : "0"); renderMap(); };
  $("casnHosps").onchange = e => { showHosps = e.target.checked; store.set("casnHosps", showHosps ? "1" : "0"); renderMap(); };
}

function needsHTML(h) {
  const f = F();
  let rows = h.scores.filter(r => r[8] > 0).sort((a, b) => b[8] - a[8] || b[7] - a[7]);
  if (f.spec.length) rows = [...f.spec.map(i => h.scores[i]), ...rows.filter(r => !f.spec.includes(r[0]))];
  if (!rows.length) return `<p class="note">${esc(t("drawer.noNeeds"))}</p>`;
  return rows.map(r => {
    const d = dreamsOf(h, r[0]);
    return `<div class="need">
      <div class="need-head"><b>${esc(specName(r[0]))}</b><span>${lbl(r[8])} <span class="num">${fmt(r[7])}</span></span></div>
      <div class="pillars">${esc(t("drawer.has", fmt(r[1]), fmt(r[2])))}${d ? esc(t("drawer.dreams", d[3], d[3] !== sirsMain(h, r))) : ""}<br>${esc(pointsText(r))}</div>
      ${r[9].length ? `<ul>${reasonsHTML(h, r, "li")}</ul>` : ""}${inferred(r)}</div>`;
  }).join("");
}
function kmkLine(h) {
  if (!h.kmk) return esc(h.own === "Government" ? t("kmk.noneGov") : t("kmk.nonePriv"));
  const tiers = Object.entries(h.kmk.tiers).map(([s, tier]) => `${t("svc")[s]} ${tier}`).join(" · ");
  return `${esc(t("kmk.targets", tiers))} <a href="kmk.pdf#page=${h.kmk.page}" target="_blank" rel="noopener">${t("pageRef", h.kmk.page)}</a>`;
}
function chipsHTML(h) {
  return `<div class="chips"><span class="chip">${esc(ownName(h.own))} · ${esc(h.owner)}</span><span class="chip">${esc(h.type)}</span>
    ${classBadge(h, true)}<span class="chip">${esc(t("chip.beds", h.beds))}</span>
    ${h.approx ? `<span class="chip warn">${esc(t("chip.approx"))}</span>` : ""}</div>`;
}
function openDrawer(h) {
  const dr = $("drawer");
  const highs = h.scores.filter(r => r[8] === 2).length, mods = h.scores.filter(r => r[8] === 1).length;
  dr.innerHTML = `<button type="button" class="close" id="drawerClose" aria-label="${esc(t("close"))}">×</button>
    <h2>${esc(h.name)}</h2>${chipsHTML(h)}
    <div class="meta-text">${esc(h.address)}<br>${esc(h.kab)}, ${esc(h.prov)}<br>${kmkLine(h)}</div>
    ${casnHospHTML(h)}
    <p class="note">${esc(t("drawer.explain"))} ${esc(t("area.current", areaName()))}</p>
    <div><b>${esc(t("drawer.highs", highs, mods))}</b></div>
    <div class="needs">${needsHTML(h)}</div>
    <p class="note">${esc(t("drawer.disclaimer"))} <a href="#about">${esc(t("dataLimits"))}</a></p>
    <div class="toolbar"><button type="button" id="drawerFull">${esc(t("drawer.full"))}</button>
      <a href="https://sirs.kemkes.go.id/fo/home/profile_rs/${h.id}" target="_blank" rel="noopener">${esc(t("drawer.sirs"))}</a></div>`;
  showDrawer();
  wireOpeningsLinks(dr);
  $("drawerFull").onclick = () => { location.hash = "#hospital"; };
}
// On phones the drawer is a bottom sheet: the map stays visible above it.
function showDrawer() {
  const dr = $("drawer");
  dr.hidden = false;
  dr.scrollTop = 0;
  $("view-map").classList.add("drawer-open");
  $("drawerClose").onclick = closeDrawer;
}
function closeDrawer() {
  $("drawer").hidden = true;
  $("view-map").classList.remove("drawer-open");
  if (openingsView()) state.place = null; else state.selected = null;
  renderMap();
}
// Pan a tapped point into the strip above the bottom sheet if the sheet would cover it.
function revealAboveSheet(lat, lng) {
  if (!narrow.matches) return;
  const p = map.latLngToContainerPoint([lat, lng]), h = map.getSize().y;
  if (p.y > h * 0.38) map.panBy([0, p.y - h * 0.25], { animate: true });
}
// Fly to a point; on phones aim above the middle, so the bottom sheet doesn't cover it.
function flyToPoint(lat, lng, minZoom) {
  const z = Math.max(map.getZoom(), minZoom), dy = narrow.matches ? map.getSize().y * 0.25 : 0;
  map.flyTo(map.unproject(map.project([lat, lng], z).add([0, dy]), z), z, { duration: 0.6 });
}
function openPlaceDrawer(p) {
  const f = F(), dr = $("drawer"), h = p.hid ? D.byId.get(p.hid) : null;
  const units = [...p.units].sort((a, b) => unitCount(b, f) - unitCount(a, f) || a.name.localeCompare(b.name));
  const needs = id => `<button type="button" class="ghost" data-hid="${esc(id)}">${esc(t("casn.needs"))}</button>`;
  dr.innerHTML = `<button type="button" class="close" id="drawerClose" aria-label="${esc(t("close"))}">×</button>
    <h2>${esc(placeName(p))}</h2>
    ${h ? `${chipsHTML(h)}<div class="meta-text">${esc(h.address)}<br>${esc(h.kab)}, ${esc(h.prov)}</div>`
      : `<div class="meta-text">${esc(kabText(p.kab_id))}<br>${esc(t("casn.loc")[p.loc](placeWhere(p)))}</div>`}
    ${h ? openingsBox(units, f, t("casn.here"), needs(h.id))
      : units.map(u => openingsBox([u], f, units.length > 1 ? u.name : t("casn.here"),
          u.hid && D.byId.get(u.hid) ? needs(u.hid) : u.kind === "rs" ? `<p class="note">${esc(t("casn.notInSirs"))}</p>` : "")).join("")}
    ${casnFoot()}`;
  showDrawer();
  dr.querySelectorAll("[data-hid]").forEach(b => b.onclick = () => { state.selected = D.byId.get(b.dataset.hid); location.hash = "#hospital"; });
}
function selectPlace(p) {
  state.place = p;
  openPlaceDrawer(p);
  renderMap();
  revealAboveSheet(p.lat, p.lng);
}
function selectHospital(h, fly) {
  state.selected = h;
  if (state.view === "map") {
    if (fly && h.lat != null) flyToPoint(h.lat, h.lng, 12);
    openDrawer(h);
    renderMap();
    if (!fly && h.lat != null) revealAboveSheet(h.lat, h.lng);
  } else {
    location.hash = "#hospital";
    render();
  }
}

// ---------- overview ----------
function renderOverview() {
  const f = F();
  const pairs = visiblePairs({ ...f, label: new Set() });
  const hs = new Set(pairs.map(p => p[0]));
  const high = pairs.filter(p => p[1][8] === 2), mod = pairs.filter(p => p[1][8] === 1);
  const hard = pairs.filter(([, r]) => r[1] === 0 && (r[3] > 0 || r[4] > 0));
  const hospHigh = new Set(high.map(p => p[0]));
  const bySpec = new Map();
  high.forEach(([, r]) => bySpec.set(r[0], (bySpec.get(r[0]) || 0) + 1));
  const specRows = [...bySpec].sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...bySpec.values());
  const byProv = new Map();
  for (const [h, r] of pairs) {
    const p = byProv.get(h.prov) || { hs: new Set(), highH: new Set(), hard: 0, high: 0 };
    p.hs.add(h);
    if (r[8] === 2) { p.high++; p.highH.add(h); }
    if (r[1] === 0 && (r[3] > 0 || r[4] > 0)) p.hard++;
    byProv.set(h.prov, p);
  }
  const provRows = [...byProv].sort((a, b) => b[1].hard - a[1].hard);
  const specText = f.spec.length === 1 ? t("ov.specOne", specName(f.spec[0])) : f.spec.length ? t("ov.specMany", f.spec.length) : t("ov.specAny");
  $("view-overview").innerHTML = `
    <h1>${esc(t("ov.title"))}</h1>
    <p class="lede">${esc(t("ov.lede", num(hs.size), specText))}</p>
    <div class="kpis">
      <div class="kpi high"><b>${num(high.length)}</b><span>${esc(t("ov.high"))}</span></div>
      <div class="kpi mod"><b>${num(mod.length)}</b><span>${esc(t("ov.mod"))}</span></div>
      <div class="kpi"><b>${num(hospHigh.size)}</b><span>${esc(t("ov.hospHigh"))}</span></div>
      <div class="kpi"><b>${num(hard.length)}</b><span>${esc(t("ov.hard"))}</span></div>
    </div>
    <h2>${esc(t("ov.mostNeeded"))}</h2>
    <div class="bars">${specRows.length ? specRows.map(([si, n]) => `<div class="bar-row" data-spec="${si}" title="${esc(t("ov.barTitle"))}">
      <span>${esc(specName(si))}</span><span class="bar-track"><i style="width:${(n / max) * 100}%"></i></span><span class="num">${num(n)}</span></div>`).join("")
      : `<p class="empty">${esc(t("ov.empty"))}</p>`}</div>
    <h2>${esc(t("ov.byProv"))}</h2>
    <div class="table-wrap"><table><thead><tr><th>${esc(t("ov.thProv"))}</th><th class="r">${esc(t("ov.thHosp"))}</th><th class="r">${esc(t("ov.thHospHigh"))}</th><th class="r">${esc(t("ov.thHigh"))}</th><th class="r">${esc(t("ov.thHard"))}</th></tr></thead>
    <tbody>${provRows.map(([p, v]) => `<tr class="click" data-prov="${esc(p)}"><td>${esc(p)}</td><td class="r num">${num(v.hs.size)}</td><td class="r num">${num(v.highH.size)}</td><td class="r num">${num(v.high)}</td><td class="r num">${num(v.hard)}</td></tr>`).join("")}</tbody></table></div>
    <p class="note">${esc(t("ov.note"))}</p>`;
  $("view-overview").querySelectorAll(".bar-row").forEach(el => el.onclick = () => { setFilter("spec", [el.dataset.spec]); location.hash = "#specialty"; render(); });
  $("view-overview").querySelectorAll("tr[data-prov]").forEach(el => el.onclick = () => { setFilter("prov", [el.dataset.prov]); render(); });
}

// ---------- specialty ----------
const SPEC_SORT_KEYS = [
  x => x[2], x => x[0].name.toLowerCase(), x => specLabel(x[1][0]).toLowerCase(), x => x[0].kab.toLowerCase(), x => x[0].own,
  x => x[0].type, x => classIndex(x[0]), x => x[0].beds, x => x[1][1], x => (dreamsOf(x[0], x[1][0]) || [null, null, null, null])[3],
  x => x[1][2], x => x[1][7], x => x[1][8], x => (x[1][9].length ? reasonText(x[1][9][0], x[0]) : null),
];
function renderSpecialty() {
  const f = F(), el = $("view-specialty");
  if (!f.spec.length) {
    el.innerHTML = `<h1>${esc(t("sp.title"))}</h1><p class="lede">${esc(t("sp.pick"))}</p>
      <div class="bars pick">${D.specialties.map((s, i) => `<div class="bar-row" data-spec="${i}"><span>${esc(specName(i))}</span></div>`).join("")}</div>`;
    el.querySelectorAll(".bar-row").forEach(r => r.onclick = () => { setFilter("spec", [r.dataset.spec]); render(); });
    return;
  }
  const rows = visiblePairs(f).sort((a, b) => b[1][7] - a[1][7] || a[1][1] - b[1][1] || b[0].beds - a[0].beds).map((p, i) => [p[0], p[1], i + 1]);
  const st = sortState["view-specialty:0"];
  if (st && SPEC_SORT_KEYS[st.col]) rows.sort((a, b) => compareValues(SPEC_SORT_KEYS[st.col](a), SPEC_SORT_KEYS[st.col](b), st.dir));
  const shown = rows.slice(0, state.specLimit);
  const title = f.spec.length === 1 ? specName(f.spec[0]) : `${t("sp.many", f.spec.length)}: ${f.spec.map(i => D.specialties[i].code).join(", ")}`;
  el.innerHTML = `<h1>${esc(title)}</h1>
    <p class="lede">${esc(t("sp.lede", num(rows.length)))}</p>${areaNote()}
    <div class="toolbar"><button type="button" id="exportCsv">${esc(t("sp.export", num(rows.length)))}</button></div>
    <div class="table-wrap"><table data-sortmode="data"><thead><tr><th class="r">${t("th.rank")}</th><th>${esc(t("th.hospital"))}</th><th>${esc(t("th.specialty"))}</th><th>${esc(t("th.kab"))}</th><th>${esc(t("th.own"))}</th><th>${esc(t("th.type"))}</th><th>${esc(t("th.class"))}</th><th class="r">${esc(t("th.beds"))}</th>
      <th class="r">${esc(t("th.has"))}</th><th class="r" title="${esc(t("th.kemenkesTitle"))}">${esc(t("th.kemenkes"))}</th><th class="r">${esc(t("th.similar"))}</th><th class="r">${esc(t("th.score"))}</th><th>${esc(t("th.need"))}</th><th>${esc(t("th.reason"))}</th></tr></thead>
    <tbody>${shown.map(([h, r, rank]) => `<tr class="click" data-id="${h.id}"><td class="r num">${rank}</td><td>${esc(h.name)}</td><td>${esc(D.specialties[r[0]].code)}</td><td>${esc(h.kab)}<div class="note">${esc(h.prov)}</div></td>
      <td>${esc(ownName(h.own))}</td><td>${esc(h.type)}</td><td>${classBadge(h)}</td><td class="r num">${h.beds}</td><td class="r num">${fmt(r[1])}</td>${dreamsCell(h, r)}<td class="r num">${fmt(r[2])}</td>
      <td class="r">${scoreCell(r)}</td><td data-sort="${r[8]}">${lbl(r[8])}</td><td class="reasons">${reasonsHTML(h, r, "div", 1)}</td></tr>`).join("")}</tbody></table></div>
    ${rows.length > shown.length ? `<div class="toolbar" style="margin-top:12px"><button type="button" class="ghost" id="more">${esc(t("more", Math.min(PAGE_SIZE, rows.length - shown.length)))}</button></div>` : ""}`;
  el.querySelectorAll("tr[data-id]").forEach(tr => tr.onclick = () => selectHospital(D.byId.get(tr.dataset.id)));
  $("exportCsv").onclick = () => exportCsv(rows, `demand_${f.spec.map(i => D.specialties[i].code).join("_")}.csv`);
  if ($("more")) $("more").onclick = () => { state.specLimit += PAGE_SIZE; renderSpecialty(); makeSortable(el); };
}
function exportCsv(rows, filename) {
  const q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["hospital_id", "hospital", "province", "kab_kota", "ownership", "owner", "type", "class", "beds", "specialty", "count", "peer_median",
    "A_mandatory", "B_kmk", "C_peer", "D_regional", "area_method", "total", "label", "reasons"];
  const lines = rows.map(([h, r]) => [h.id, h.name, h.prov, h.kab, h.own, h.owner, h.type, classOf(h), h.beds, D.specialties[r[0]].code, r[1], r[2],
    r[3], r[4], r[5], r[6] ?? "n/a", areaMethod, r[7], LABELS[r[8]], r[9].map(i => reasonText(i, h)).join(" | ")].map(q).join(","));
  const blob = new Blob(["﻿" + [head.join(","), ...lines].join("\r\n")], { type: "text/csv" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- hospitals ----------
// Hospital × specialty grid: rows are hospitals, cells show doctors on staff, colored by need level.
function renderHospitalMatrix(el) {
  const f = F();
  const cols = state.allSpecs ? D.specialties.map((_, i) => i) : D.specialties.map((_, i) => i).slice(0, CORE);
  f.spec.forEach(i => { if (!cols.includes(i)) cols.push(i); });
  const chosen = new Set(f.spec);
  const highCount = x => x.scores.filter(r => r[8] === 2).length;
  // Fixed columns, then one per specialty; each entry is the value a header click sorts by.
  const keys = [x => x.name.toLowerCase(), x => x.kab.toLowerCase(), x => classIndex(x), x => x.beds, x => highCount(x), ...cols.map(si => x => x.scores[si][7])];
  let list = visibleHospitals(f).sort((a, b) => highCount(b) - highCount(a) || b.maxTotal - a.maxTotal);
  const st = sortState["view-hospital:0"];
  if (st && keys[st.col]) list = list.sort((a, b) => compareValues(keys[st.col](a), keys[st.col](b), st.dir));
  const shown = list.slice(0, state.hospLimit);
  const need = t("need");
  const cell = (x, si) => {
    const r = x.scores[si];
    const tip = t("hm.tip", specLabel(si), fmt(r[1]), fmt(r[7]), need[r[8]], r[9].length ? reasonText(r[9][0], x) : "");
    return `<td class="r num need-${r[8]}${chosen.has(si) ? " col-hl" : ""}" title="${esc(tip)}">${fmt(r[1])}</td>`;
  };
  el.innerHTML = `<h1>${esc(t("hm.title"))}</h1>
    <p class="lede">${esc(t("hm.lede"))}</p>
    <p class="note">${lbl(2)} ${lbl(1)} ${lbl(0)} · ${esc(t("hm.note"))}</p>
    <div class="toolbar"><button type="button" class="ghost" id="toggleSpecs">${esc(t("hm.toggle", state.allSpecs, D.specialties.length))}</button>
      <span class="note">${esc(t("hm.count", num(list.length)))}</span></div>
    <div class="table-wrap matrix"><table data-sortmode="data"><thead><tr><th>${esc(t("th.hospital"))}</th><th>${esc(t("th.kab"))}</th><th>${esc(t("th.class"))}</th><th class="r">${esc(t("th.beds"))}</th><th class="r" title="${esc(t("hm.highsTitle"))}">${esc(t("hm.highs"))}</th>
      ${cols.map(si => `<th class="r${chosen.has(si) ? " col-hl" : ""}" title="${esc(specLabel(si))}">${esc(D.specialties[si].code)}</th>`).join("")}</tr></thead>
    <tbody>${shown.map(x => `<tr class="click" data-id="${x.id}"><td class="sticky">${esc(x.name)}<div class="note">${esc(ownName(x.own))} · ${esc(x.type)}</div></td>
      <td>${esc(x.kab)}<div class="note">${esc(x.prov)}</div></td><td>${classBadge(x)}</td><td class="r num">${x.beds}</td><td class="r num"><b>${highCount(x)}</b></td>
      ${cols.map(si => cell(x, si)).join("")}</tr>`).join("")}</tbody></table></div>
    ${list.length > shown.length ? `<div class="toolbar" style="margin-top:12px"><button type="button" class="ghost" id="moreHosp">${esc(t("more", Math.min(HOSP_PAGE, list.length - shown.length)))}</button></div>` : ""}`;
  el.querySelectorAll("tr[data-id]").forEach(tr => tr.onclick = () => selectHospital(D.byId.get(tr.dataset.id)));
  $("toggleSpecs").onclick = () => { state.allSpecs = !state.allSpecs; delete sortState["view-hospital:0"]; render(); };
  if ($("moreHosp")) $("moreHosp").onclick = () => { state.hospLimit += HOSP_PAGE; renderHospitalMatrix(el); makeSortable(el); };
}
function renderHospital() {
  const el = $("view-hospital"), h = state.selected;
  if (!h) { renderHospitalMatrix(el); return; }
  const rows = [...h.scores].sort((a, b) => b[7] - a[7] || b[2] - a[2]);
  const subNote = Object.keys(h.sub).length ? t("hd.sub", Object.entries(h.sub).map(([c, n]) => `${c} ${n}`).join(", ")) : "";
  const src = h.own === "Private" ? t("hd.srcPriv") : h.dreams ? t("hd.srcPub") : t("hd.srcNone");
  const th = (key, title) => `<th class="r"${title ? ` title="${esc(t(title))}"` : ""}>${t(key)}</th>`;
  el.innerHTML = `<div class="toolbar"><button type="button" class="ghost" id="backList">${esc(t("hd.back"))}</button><button type="button" class="ghost" id="showMap">${esc(t("hd.map"))}</button></div>
    <h1>${esc(h.name)}</h1>${chipsHTML(h)}
    <p class="lede" style="margin-top:8px">${esc(h.address)} · ${esc(h.kab)}, ${esc(h.prov)}<br>${kmkLine(h)}<br>
    ${esc(t("hd.compare", h.peers, h.type, h.band))} ${esc(subNote)}
    <a href="https://sirs.kemkes.go.id/fo/home/profile_rs/${h.id}" target="_blank" rel="noopener">${esc(t("drawer.sirs"))}</a></p>
    ${casnHospHTML(h)}
    <div class="table-wrap"><table><thead><tr><th>${esc(t("th.specialty"))}</th><th class="r">${esc(t("th.has"))}</th><th class="r" title="${esc(t("th.kemenkesTitle"))}">${esc(t("th.kemenkes"))}</th><th class="r">${esc(t("th.similar"))}</th>
      ${th("hd.thBasic", "hd.thBasicT")}${th("hd.thPlan", "hd.thPlanT")}${th("hd.thSimilar", "hd.thSimilarT")}<th class="r" title="${esc(t("hd.thAreaT") + " " + t("area.current", areaName()))}">${t("hd.thArea")}</th>${th("hd.thScore")}<th>${esc(t("th.need"))}</th><th>${esc(t("hd.thWhy"))}</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td>${esc(specName(r[0]))}</td><td class="r num">${fmt(r[1])}</td>${dreamsCell(h, r)}<td class="r num">${fmt(r[2])}</td>
      <td class="r num">${fmt(r[3])}</td><td class="r num">${fmt(r[4])}</td><td class="r num">${fmt(r[5])}</td><td class="r num">${r[6] == null ? "n/a" : fmt(r[6])}</td>
      <td class="r num"><b>${fmt(r[7])}</b></td><td data-sort="${r[8]}">${lbl(r[8])}</td><td class="reasons">${reasonsHTML(h, r)}${r[8] ? inferred(r) : ""}</td></tr>`).join("")}</tbody></table></div>
    <p class="note">${esc(src)} ${esc(t("hd.selfReported"))} <a href="#about">${esc(t("dataLimits"))}</a></p>
    <p class="note">${esc(t("hd.scoreNote"))}</p>${areaNote()}`;
  wireOpeningsLinks(el);
  $("backList").onclick = () => { state.selected = null; render(); };
  $("showMap").onclick = () => { location.hash = "#map"; setTimeout(() => selectHospital(h, true), 50); };
}

// ---------- regions ----------
// Values and colors follow the area check picked in Settings: the color is the points that kab/kota gets
// (before the per-hospital relevance gate), the number is what that method measures.
const AREA_CLS = { 20: "cell-zero", 12: "cell-half", 6: "cell-below" };
function renderRegion() {
  const f = F(), el = $("view-region"), m = areaMethod;
  const kabProv = new Map();
  D.hospitals.forEach(h => kabProv.set(h.kab_id, h.prov));
  const provs = new Set([...f.prov].map(provKey));
  let kabs = D.kabs.filter(k => (!provs.size || provs.has(provKey(kabProv.get(k.id) || k.prov))) && (!f.kab.size || f.kab.has(k.id)));
  const count = (k, si) => (m === "custom" ? k.totals : k.best)[si];
  const val = (k, si) => m === "catchment" ? k.access[si] : k.pop ? count(k, si) / k.pop * 1e5 : null;
  const bench = si => D.area.bench[m]?.[si] ?? null;
  const benchText = si => bench(si) == null ? "–" : fmt(bench(si)) + (m === "global" && D.area.bench.global_group[si] ? "*" : "");
  const cls = (k, si) => AREA_CLS[k.area[m][si]] || "";
  const legend = `<p class="note">${t("rg.legend", areaName(), t("rg.levels")[m], m === "catchment" ? t("rg.unitCatch", D.area.km) : t("rg.unit"))}
    ${m === "global" ? esc(t("rg.globalNote")) : ""} <a href="#settings">${esc(t("area.change"))}</a></p>`;
  if (f.spec.length === 1) {
    const si = f.spec[0], b = bench(si);
    kabs = kabs.sort((a, c) => (val(a, si) ?? 0) - (val(c, si) ?? 0) || c.pop - a.pop);
    el.innerHTML = `<h1>${esc(t("rg.oneTitle", specName(si)))}</h1><p class="lede">${esc(t("rg.oneLede")[m](D.kabs.length, benchText(si), D.area.km))}</p>${legend}
      <div class="table-wrap"><table><thead><tr><th>${esc(t("rg.thKab"))}</th><th>${esc(t("rg.thProv"))}</th><th class="r">${esc(t("rg.thPop"))}</th><th class="r">${esc(t("rg.thHosp"))}</th><th class="r">${esc(t("rg.thDoctors"))}</th><th class="r">${esc(m === "catchment" ? t("rg.thPerCatch", D.area.km) : t("rg.thPer"))}</th><th class="r">${esc(t("rg.thVs")[m])}</th><th>${esc(t("rg.thWhy"))}</th></tr></thead>
      <tbody>${kabs.map(k => { const v = val(k, si), rid = k.area_r[m][si]; return `<tr><td>${esc(k.kab)}</td><td>${esc(k.prov)}</td><td class="r num">${num(k.pop)}</td><td class="r num">${k.hospitals}</td>
        <td class="r num ${cls(k, si)}">${count(k, si)}</td><td class="r num ${cls(k, si)}">${fmt(v)}</td><td class="r num">${b && v != null ? fmt(v / b) + "×" : "n/a"}</td>
        <td class="note">${rid >= 0 ? esc((lang === "id" ? D.reasons_id[rid] : D.reasons[rid]).replace("{kab}", k.kab)) : ""}</td></tr>`; }).join("")}</tbody></table></div>`;
    return;
  }
  const cols = f.spec.length ? f.spec : D.specialties.map((s, i) => i).slice(0, CORE);
  kabs = kabs.sort((a, c) => a.prov.localeCompare(c.prov) || a.kab.localeCompare(c.kab));
  el.innerHTML = `<h1>${esc(t("rg.title"))}</h1><p class="lede">${esc(t("rg.lede"))}</p>${legend}
    <div class="table-wrap"><table><thead><tr><th>${esc(t("rg.thKab"))}</th><th class="r">${esc(t("rg.thPop"))}</th>${cols.map(i => `<th class="r" title="${esc(specLabel(i))}">${esc(D.specialties[i].code)}</th>`).join("")}</tr>
      ${D.area.bench[m] ? `<tr><td class="note">${esc(t("rg.typical")[m])}</td><td></td>${cols.map(i => `<td class="r num note">${benchText(i)}</td>`).join("")}</tr>` : ""}</thead>
    <tbody>${kabs.map(k => `<tr><td>${esc(k.kab)}<div class="note">${esc(k.prov)}</div></td><td class="r num">${num(k.pop)}</td>
      ${cols.map(i => `<td class="r num ${cls(k, i)}" title="${esc(t("rg.cellTitle", count(k, i)))}">${fmt(val(k, i))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

// ---------- data quality ----------
function renderQuality() {
  const q = D.quality, el = $("view-quality");
  const govByProv = new Map();
  D.hospitals.forEach(h => { if (["Pemkab", "Pemkot", "Pemprop", "Kemkes"].includes(h.owner)) { const k = provKey(h.prov); (govByProv.get(k) || govByProv.set(k, []).get(k)).push(h); } });
  const missingBeds = q.missing_beds.map(id => D.byId.get(id)).filter(Boolean);
  const popNote = q.missing_population.length ? t("q.popMissing", q.missing_population.join(", ")) : t("q.popOk");
  el.innerHTML = `<h1>${esc(t("q.title"))}</h1>
    <p class="lede">${esc(t("q.lede"))}</p>
    <div class="kpis">
      <div class="kpi"><b>${q.kmk_matched} / ${q.kmk_total}</b><span>${esc(t("q.kmkMatched"))}</span></div>
      <div class="kpi ${q.review.length ? "mod" : ""}"><b>${q.review.length}</b><span>${esc(t("q.waiting"))}</span></div>
      <div class="kpi"><b>${q.approx_location}</b><span>${esc(t("q.approx"))}</span></div>
      <div class="kpi"><b>${missingBeds.length}</b><span>${esc(t("q.noBeds"))}</span></div>
    </div>
    <h2>${esc(t("q.reviewTitle"))}</h2>
    <p class="lede">${esc(t("q.reviewLede"))}</p>
    <div id="reviewList">${q.review.length ? q.review.map((m, i) => reviewItem(m, i, govByProv.get(provKey(m.provinsi)) || [])).join("") : `<p class="empty">${esc(t("q.nothing"))}</p>`}</div>
    ${q.no_match.length ? `<h2>${esc(t("q.noMatchTitle"))}</h2><ul class="prose">${q.no_match.map(m => `<li>${esc(m.nama_rs)} (${esc(m.kab_kota)}, ${esc(m.provinsi)})</li>`).join("")}</ul>` : ""}
    ${spotCheckHTML()}
    ${casnQualityHTML()}
    <h2>${esc(t("dr.title"))}</h2>
    <p class="lede">${esc(t("dr.lede"))}</p>
    <div class="kpis">
      <div class="kpi"><b>${q.dreams_matched} / ${q.dreams_total}</b><span>${esc(t("dr.matched"))}</span></div>
      <div class="kpi"><b>${num(q.dreams_pairs - q.dreams_disagree.length)} / ${num(q.dreams_pairs)}</b><span>${esc(t("dr.agree"))}</span></div>
      <div class="kpi mod"><b>${q.dreams_disagree.filter(x => x[2] === 0 && x[3] > 0).length}</b><span>${esc(t("dr.falseZero"))}</span></div>
      <div class="kpi"><b>${q.dreams_disagree.filter(x => x[2] > 0 && x[3] === 0).length}</b><span>${esc(t("dr.dreamsZero"))}</span></div>
    </div>
    <h2>${esc(t("dr.disagree", q.dreams_disagree.length))}</h2>
    <div class="table-wrap" style="max-height:420px;overflow-y:auto"><table><thead><tr><th>${esc(t("th.hospital"))}</th><th>${esc(t("th.kab"))}</th><th>${esc(t("th.specialty"))}</th><th class="r">SIRS</th><th class="r">DREAMS</th><th class="r">${esc(t("dr.thDiff"))}</th></tr></thead><tbody>
      ${q.dreams_disagree.map(([id, code, a, b]) => { const h = D.byId.get(id); return `<tr class="click" data-id="${id}"><td>${esc(h.name)}</td><td>${esc(h.kab)}, ${esc(h.prov)}</td><td>${esc(code)}</td><td class="r num${a === 0 ? " cell-zero" : ""}">${a}</td><td class="r num${b === 0 ? " cell-zero" : ""}">${b}</td><td class="r num">${b - a > 0 ? "+" : ""}${b - a}</td></tr>`; }).join("")}</tbody></table></div>
    ${q.dreams_unmatched.length ? `<h2>${esc(t("dr.unmatched", q.dreams_unmatched.length))}</h2>
      <div class="table-wrap"><table><thead><tr><th>${esc(t("dr.thName"))}</th><th>${esc(t("th.kab"))}</th><th>${esc(t("th.class"))}</th><th>${esc(t("dr.thClosest"))}</th></tr></thead><tbody>
      ${q.dreams_unmatched.map(u => `<tr><td>${esc(u.nama)}</td><td>${esc(u.kab_kota)}</td><td>${esc(u.kelas)}</td><td class="note">${u.candidates.map(c => `${esc(c.nama)} (${Math.round(c.score * 100)}%)`).join("<br>") || esc(t("dr.noneKab"))}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <h2>${esc(t("q.missingTitle"))}</h2>
    <ul class="prose">${t("q.missing", D.meta.population_source, popNote).map(x => `<li>${esc(x)}</li>`).join("")}</ul>
    <h2>${esc(t("q.unmappedTitle", q.unmapped_labels.reduce((s, x) => s + x[1], 0)))}</h2>
    <p class="lede">${esc(t("q.unmappedLede"))}</p>
    <div class="table-wrap"><table><thead><tr><th>${esc(t("q.thLabel"))}</th><th class="r">${esc(t("q.thDoctors"))}</th></tr></thead><tbody>${q.unmapped_labels.map(([x, n]) => `<tr><td>${esc(x)}</td><td class="r num">${n}</td></tr>`).join("")}</tbody></table></div>
    <h2>${esc(t("q.noBedsTitle"))}</h2>
    <p class="lede">${esc(t("q.noBedsLede"))}</p>
    <div class="table-wrap"><table><thead><tr><th>${esc(t("th.hospital"))}</th><th>${esc(t("th.kab"))}</th><th>${esc(t("th.type"))}</th><th>${esc(t("th.class"))}</th></tr></thead><tbody>${missingBeds.map(h => `<tr class="click" data-id="${h.id}"><td>${esc(h.name)}</td><td>${esc(h.kab)}, ${esc(h.prov)}</td><td>${esc(h.type)}</td><td data-sort="${classIndex(h)}">${classBadge(h)}</td></tr>`).join("") || `<tr><td>${esc(t("none"))}</td></tr>`}</tbody></table></div>`;
  el.querySelectorAll("tr[data-id]").forEach(tr => tr.onclick = () => selectHospital(D.byId.get(tr.dataset.id)));
  el.querySelectorAll("form.review").forEach(form => form.addEventListener("submit", saveReview));
  el.querySelectorAll("tr.spot button").forEach(b => b.addEventListener("click", saveSpot));
}
function casnQualityHTML() {
  if (!C) return "";
  const st = k => C.stats[k] || 0;
  return `<h2>${esc(t("q.casnTitle"))}</h2>
    <p class="lede">${esc(t("q.casnLede", num(C.meta.openings), C.meta.downloaded))}</p>
    <div class="kpis">
      <div class="kpi"><b>${num(st("rs:hosp"))}</b><span>${esc(t("q.casnHosp"))}</span></div>
      <div class="kpi"><b>${num(st("pkm:kec") + st("pkm:desa"))}</b><span>${esc(t("q.casnPkm"))}</span></div>
      <div class="kpi"><b>${num(st("pkm:kab") + st("rs:kab"))}</b><span>${esc(t("q.casnKab"))}</span></div>
      <div class="kpi ${st("rs:none") + st("pkm:none") ? "mod" : ""}"><b>${num(st("rs:none") + st("pkm:none"))}</b><span>${esc(t("q.casnNone"))}</span></div>
    </div>
    ${C.review.length ? `<h2>${esc(t("q.casnReview", C.review.length))}</h2><p class="lede">${esc(t("q.casnReviewLede"))}</p>
      <div class="table-wrap"><table><thead><tr><th>${esc(t("q.thUnit"))}</th><th>${esc(t("q.thPlaced"))}</th><th class="r">${esc(t("q.thOpenings"))}</th><th>${esc(t("dr.thClosest"))}</th></tr></thead><tbody>
      ${C.review.map(r => `<tr><td>${esc(r.name)}${r.via ? `<div class="note">${esc(t("casn.via", r.via))}</div>` : ""}</td><td>${esc(r.kab || "–")}</td><td class="r num">${r.n}</td>
        <td class="note">${r.candidates.slice(0, 2).map(c => `${esc(c.name)}, ${esc(c.kab)} (${Math.round(c.score * 100)}%)`).join("<br>")}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
}
function spotCheckHTML() {
  const rows = D.quality.spot_check || [];
  if (!rows.length) return "";
  const verdicts = t("verdicts"), strata = t("strata");
  const done = rows.filter(r => r.verdict && r.verdict !== "inconclusive");
  const wrong = done.filter(r => ["flag_wrong", "dreams_right"].includes(r.verdict)).length;
  const counts = rows.reduce((m, r) => (m[r.verdict || ""] = (m[r.verdict || ""] || 0) + 1, m), {});
  return `<h2>${esc(t("sc.title"))}</h2>
    <p class="lede">${esc(t("sc.lede", rows.length))} ${esc(done.length ? t("sc.progress", done.length, wrong, Math.round(wrong / done.length * 100)) : t("sc.none"))}</p>
    <div class="chips">${Object.entries(counts).map(([k, n]) => `<span class="chip">${esc(verdicts[k] || k)}: ${n}</span>`).join("")}</div>
    ${state.canSave ? "" : `<p class="note">${t("readOnly")}</p>`}
    <div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>${esc(t("sc.thGroup"))}</th><th>${esc(t("th.hospital"))}</th><th>${esc(t("th.specialty"))}</th><th class="r">SIRS</th><th class="r">DREAMS</th><th class="r">${esc(t("sc.thFound"))}</th><th>${esc(t("sc.thVerdict"))}</th><th>${esc(t("sc.thSource"))}</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr class="spot" data-h="${esc(r.hospital_id)}" data-s="${esc(r.specialty)}"><td>${esc(strata[r.stratum] || r.stratum)}</td>
      <td>${esc(r.hospital)}<div class="note">${esc(r.kab_kota)}, ${esc(r.province)}</div></td><td>${esc(r.specialty)}</td>
      <td class="r num">${esc(r.sirs_count)}</td><td class="r num">${esc(r.dreams_count || "–")}</td>
      ${state.canSave
        ? `<td class="r"><input class="sc-n" type="number" min="0" value="${esc(r.verified_count)}" aria-label="${esc(t("sc.found"))}" style="width:4.5em"></td>
           <td><select class="sc-v" aria-label="${esc(t("sc.thVerdict"))}">${Object.entries(verdicts).map(([k, x]) => `<option value="${k}" ${k === r.verdict ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></td>
           <td><input class="sc-u" type="text" placeholder="${esc(t("sc.sourcePh"))}" value="${esc(r.source_url)}" aria-label="${esc(t("sc.sourcePh"))}"><input class="sc-note" type="text" placeholder="${esc(t("sc.notePh"))}" value="${esc(r.note)}" aria-label="${esc(t("sc.notePh"))}"></td>
           <td><button type="button">${esc(t("save"))}</button><div class="status note">${r.checked_on ? esc(t("sc.checked", r.checked_on)) : ""}</div></td>`
        : `<td class="r num">${esc(r.verified_count || "–")}</td><td data-sort="${esc(r.verdict)}">${esc(verdicts[r.verdict] || r.verdict)}</td>
           <td class="note">${r.source_url ? `<a href="${esc(r.source_url)}" target="_blank" rel="noopener">${esc(t("sc.source"))}</a> · ` : ""}${esc(r.note)}${r.checked_on ? ` (${esc(r.checked_on)})` : ""}</td><td></td>`}</tr>`).join("")}</tbody></table></div>`;
}
async function postJSON(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json();
  if (!out.ok) throw new Error(out.error || "Server error");
}
async function saveSpot(e) {
  const tr = e.target.closest("tr"), status = tr.querySelector(".status");
  e.target.disabled = true;
  status.textContent = t("sc.saving");
  try {
    await postJSON("api/spotcheck", { hospital_id: tr.dataset.h, specialty: tr.dataset.s, verified_count: tr.querySelector(".sc-n").value,
      verdict: tr.querySelector(".sc-v").value, source_url: tr.querySelector(".sc-u").value, note: tr.querySelector(".sc-note").value });
    await loadData();
    render();
  } catch (err) {
    status.textContent = t("sc.notSaved", err.message);
    e.target.disabled = false;
  }
}
function reviewItem(m, i, gov) {
  const tiers = Object.entries(m.tiers).map(([s, tier]) => `${t("svc")[s]} ${tier}`).join(" · ");
  const opts = gov.map(h => `<option value="${h.id} — ${esc(h.name)} (${esc(h.kab)})"></option>`).join("");
  return `<form class="review" data-key="${esc(m.kmk_key)}">
    <h3>${esc(m.nama_rs)}</h3>
    <div class="note">${esc(m.kab_kota)}, ${esc(m.provinsi)} · ${esc(tiers)} · <a href="kmk.pdf#page=${m.halaman_pdf}" target="_blank" rel="noopener">KMK ${t("pageRef", m.halaman_pdf)}</a></div>
    ${m.candidates.map((c, j) => `<label><input type="radio" name="c${i}" value="${c.kode}" ${j === 0 ? "checked" : ""}> ${esc(c.nama)} <span class="note">${esc(c.kab_kota)} · ${esc(t("q.similarity", Math.round(c.score * 100)))}</span></label>`).join("")}
    <label><input type="radio" name="c${i}" value="other"> ${esc(t("q.other"))}
      <input type="text" list="gov${i}" placeholder="${esc(t("q.otherPh"))}"><datalist id="gov${i}">${opts}</datalist></label>
    <label><input type="radio" name="c${i}" value=""> ${esc(t("q.notInSirs"))}</label>
    <div class="row"><button type="submit" ${state.canSave ? "" : "disabled"}>${esc(t("save"))}</button><span class="status">${state.canSave ? "" : esc(t("readOnlyShort"))}</span></div></form>`;
}
async function saveReview(e) {
  e.preventDefault();
  const form = e.target, status = form.querySelector(".status"), btn = form.querySelector("button");
  const choice = form.querySelector("input[type=radio]:checked")?.value ?? "";
  let kode = choice;
  if (choice === "other") {
    kode = (form.querySelector("input[type=text]").value.match(/^(\S+) —/) || [])[1];
    if (!kode) { status.textContent = t("q.pickFirst"); return; }
  }
  btn.disabled = true;
  status.textContent = t("q.saving");
  try {
    await postJSON("api/match", { kmk_key: form.dataset.key, sirs_kode: kode });
    await loadData();
    render();
  } catch (err) {
    status.textContent = t("q.notSaved", err.message);
    btn.disabled = false;
  }
}

// ---------- about & settings ----------
function renderAbout() {
  $("view-about").innerHTML = `<div class="prose">${ABOUT[lang](accuracyStats(), D, esc, areaMethod)}</div>`;
}
function renderSettings() {
  const radio = (name, value, cur, label) => `<label><input type="radio" name="${name}" value="${value}"${value === cur ? " checked" : ""}> ${esc(label)}</label>`;
  $("view-settings").innerHTML = `<h1>${esc(t("st.title"))}</h1><p class="lede">${esc(t("st.lede"))}</p>
    <div class="settings">
      <fieldset><legend>${esc(t("st.theme"))}</legend>
        ${radio("theme", "system", theme, t("st.system"))}${radio("theme", "light", theme, t("st.light"))}${radio("theme", "dark", theme, t("st.dark"))}</fieldset>
      <fieldset><legend>${esc(t("st.lang"))}</legend>
        ${radio("lang", "en", lang, t("st.en"))}${radio("lang", "id", lang, t("st.id"))}</fieldset>
      <fieldset class="area-methods"><legend>${esc(t("st.area"))}</legend>
        <p class="note">${esc(t("st.areaLede"))}</p>
        ${D.area.methods.map(m => `<label><input type="radio" name="area" value="${m}"${m === areaMethod ? " checked" : ""}>
          <span><b>${esc(areaName(m))}</b>${m === D.area.default ? ` <span class="note">${esc(t("st.areaDefault"))}</span>` : ""}<br><span class="note">${esc(t("area.desc")[m])}</span></span></label>`).join("")}
        <p class="note">${t("st.areaMore")}</p></fieldset>
      <p class="note">${esc(t("st.note"))}</p>
    </div>`;
  $("view-settings").querySelectorAll("input[name=theme]").forEach(r => r.onchange = () => {
    theme = r.value; store.set("theme", theme); applyTheme(); render();
  });
  $("view-settings").querySelectorAll("input[name=lang]").forEach(r => r.onchange = () => {
    lang = r.value; store.set("lang", lang); applyLanguage();
  });
  $("view-settings").querySelectorAll("input[name=area]").forEach(r => r.onchange = () => {
    areaMethod = r.value; store.set("areaMethod", areaMethod); applyAreaMethod(); render();
  });
}
// Everything with text is rebuilt; filter choices survive because MS keeps the selected values.
function applyLanguage() {
  document.documentElement.lang = t("html.lang");
  renderRail();
  defineFilters();
  renderFilters();
  if (map) buildLayersControl();
  render();
}
const VIEWS = ["map", "openings", "overview", "specialty", "hospital", "region", "quality", "about", "settings"];
function renderRail() {
  $("rail").innerHTML = `<div class="brand">${esc(t("brand"))}</div>
    ${VIEWS.filter(v => v !== "openings" || C).map(v => `<a href="#${v}" data-view="${v}">${esc(t(`nav.${v}`))}${v === "quality" ? ' <span class="badge" id="reviewBadge" hidden></span>' : ""}</a>`).join("")}
    <div class="rail-foot" id="meta">${D ? t("meta", esc(D.meta.sirs_downloaded), esc(D.meta.built), num(D.hospitals.length)) : ""}</div>`;
}

// ---------- sortable tables ----------
// Click a header: ascending, click again: descending. Empty and "n/a" cells always go last.
const sortState = {};
function cellValue(td) {
  if (!td) return null;
  const raw = (td.dataset.sort ?? td.innerText).trim();
  if (raw === "" || raw === "n/a") return null;
  const n = raw.replace(/[,.×%\s]/g, m => (m === "." && /^\d{1,3}(\.\d{3})+$/.test(raw.replace(/\s/g, "")) ? "" : m === "." ? "." : ""));
  return /^-?\d+(\.\d+)?$/.test(n) ? Number(n) : raw.toLowerCase();
}
function compareValues(a, b, dir) {
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1;
  if (b === null || b === undefined) return -1;
  const c = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true });
  return dir === "asc" ? c : -c;
}
function markHeaders(table, st) {
  table.querySelectorAll("thead th").forEach(th => {
    th.setAttribute("aria-sort", st && th.cellIndex === st.col ? (st.dir === "asc" ? "ascending" : "descending") : "none");
  });
}
function sortTable(table, st) {
  markHeaders(table, st);
  if (!st || table.dataset.sortmode === "data") return;
  const body = table.tBodies[0];
  const rows = [...body.rows];
  if (rows.length < 2) return;
  rows.sort((a, b) => compareValues(cellValue(a.cells[st.col]), cellValue(b.cells[st.col]), st.dir));
  body.append(...rows);
}
function makeSortable(container) {
  container.querySelectorAll("table").forEach((table, i) => {
    if (!table.tHead) return;
    const key = `${container.id}:${i}`;
    table.querySelectorAll("thead th").forEach(th => {
      th.tabIndex = 0;
      th.title = th.title || t("clickSort");
      const go = () => {
        const cur = sortState[key];
        sortState[key] = { col: th.cellIndex, dir: cur && cur.col === th.cellIndex && cur.dir === "asc" ? "desc" : "asc" };
        if (table.dataset.sortmode === "data") { render(); return; }
        sortTable(table, sortState[key]);
      };
      th.onclick = go;
      th.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } };
    });
    sortTable(table, sortState[key]);
  });
}

// ---------- shell ----------
function render() {
  const view = (location.hash || "#map").slice(1);
  state.view = VIEWS.includes(view) && (view !== "openings" || C) ? view : "map";
  document.querySelectorAll(".rail a").forEach(a => a.classList.toggle("on", a.dataset.view === state.view));
  // Phones scroll the view tabs sideways: keep the current one in sight.
  if (narrow.matches) document.querySelector(".rail a.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  const section = state.view === "openings" ? "map" : state.view; // both maps use the same map section
  document.querySelectorAll(".view").forEach(v => v.hidden = v.id !== `view-${section}`);
  $("filters").hidden = state.view === "about" || state.view === "settings";
  if (filterMode !== openingsView()) renderFilters();
  const badge = $("reviewBadge");
  if (badge) { badge.hidden = !D.quality.review.length; badge.textContent = D.quality.review.length; }
  const mapView = () => {
    map.invalidateSize();
    renderMap();
    if (openingsView() && state.place) openPlaceDrawer(state.place);
    else if (!openingsView() && state.selected) openDrawer(state.selected);
    else { $("drawer").hidden = true; $("view-map").classList.remove("drawer-open"); }
  };
  ({
    map: mapView, openings: mapView,
    overview: renderOverview, specialty: renderSpecialty, hospital: renderHospital, region: renderRegion,
    quality: renderQuality, about: renderAbout, settings: renderSettings,
  })[state.view]();
  if (!["map", "openings", "settings"].includes(state.view)) makeSortable($(`view-${state.view}`));
}
async function loadData() {
  const res = await fetch("data.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`data.json: ${res.status}`);
  const keepId = state.selected?.id;
  const old = D?.byId;
  D = await res.json();
  D.byId = new Map();
  D.kabById = new Map(D.kabs.map(k => [k.id, k]));
  for (const h of D.hospitals) {
    D.byId.set(h.id, h);
    for (const r of h.scores) r[13] = r[9];
    if (old?.get(h.id)?.marker) h.marker = old.get(h.id).marker.off("click").on("click", () => selectHospital(h));
  }
  applyAreaMethod();
  state.selected = keepId ? D.byId.get(keepId) : null;
  renderRail();
}
async function start() {
  applyTheme();
  document.documentElement.lang = t("html.lang");
  try {
    await loadData();
  } catch (err) {
    $("loading").textContent = t("loadFail", err.message);
    return;
  }
  try { state.canSave = (await fetch("api/ping", { cache: "no-store" })).ok; } catch (e) { state.canSave = false; }
  await loadCasn();
  renderRail(); // adds the openings map tab when casn.json loaded
  defineFilters();
  renderFilters();
  initMap();
  document.addEventListener("click", closeAllMs);
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeAllMs(); });
  // Re-color the map when the computer switches light/dark while "Follow my computer" is on.
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (theme === "system") render(); });
  window.addEventListener("hashchange", render);
  $("loading").hidden = true;
  render();
}
start();
