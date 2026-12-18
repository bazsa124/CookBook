// CookBook in the browser: the Android app's Recipes tab (search, categories, cooking methods,
// tags, favourites, pantry / include / exclude) plus filters only a wide screen has room for.
// Read-only. Talks to the same /api as the app, with the same bearer token, which is kept in this
// browser's localStorage. Recipe text is untrusted (web imports), so it is only ever set with
// textContent, never as HTML.
'use strict';

const T = {
  hu: {
    recipes: 'Receptek', logout: 'Kijelentkezés', tokenAsk: 'Add meg a szerver tokenjét (a szerver token fájljából).',
    open: 'Megnyit', search: 'Keresés…', filters: 'Hozzávalók', pantry: 'Mi van itthon?', pantryHint: 'pl. tojás, liszt, sajt',
    include: 'Tartalmazza', exclude: 'Ne tartalmazza', ingredientsHint: 'vesszővel elválasztva',
    moreFilters: 'További szűrők', sort: 'Rendezés', maxTime: 'Teljes idő legfeljebb', maxIngredients: 'Hozzávalók legfeljebb',
    minServings: 'Legalább ennyi adag', translation: 'Nyelv', origin: 'Eredet', added: 'Hozzáadva', updated: 'Módosítva',
    hasPhoto: 'Van fotó', hasVideo: 'Van videó', noOptional: 'Nincs opcionális hozzávaló', allTags: 'Minden címke',
    clear: 'Szűrők törlése', allCategories: 'Minden kategória', favorites: 'Kedvencek', any: 'bármennyi',
    sortRelevance: 'Találat szerint', sortTitle: 'Cím (A–Z)', sortTime: 'Leggyorsabb', sortIng: 'Legkevesebb hozzávaló',
    sortNew: 'Legújabb', sortUpdated: 'Legutóbb módosított',
    langAny: 'mindegy', langBoth: 'magyarul és angolul', langHu: 'van magyarul', langEn: 'van angolul', langMissing: 'fordítás hiányzik',
    originAny: 'mind', originOwn: 'saját', originImported: 'importált',
    updAny: 'bármikor', upd7: 'az elmúlt 7 napban', upd30: 'az elmúlt 30 napban', upd90: 'az elmúlt 90 napban',
    min: 'perc', servings: 'adag', ingredients: 'Hozzávalók', method: 'Elkészítés', notes: 'Megjegyzés', optional: 'opcionális',
    noResults: 'Nincs találat', loading: 'Betöltés…', results: n => `${n} recept`, canCook: 'Mind megvan!', missing: 'Hiányzik',
    prep: 'Előkészítés', cook: 'Főzés', source: 'Forrás', video: 'Videó', pdf: 'PDF', badToken: 'Hibás token.',
  },
  en: {
    recipes: 'Recipes', logout: 'Log out', tokenAsk: "Enter the server's token (from the server's token file).",
    open: 'Open', search: 'Search…', filters: 'Ingredients', pantry: 'What do I have?', pantryHint: 'e.g. egg, flour, cheese',
    include: 'Must include', exclude: 'Exclude', ingredientsHint: 'comma separated',
    moreFilters: 'More filters', sort: 'Sort', maxTime: 'Total time at most', maxIngredients: 'Ingredients at most',
    minServings: 'At least this many servings', translation: 'Language', origin: 'Origin', added: 'Added', updated: 'Changed',
    hasPhoto: 'Has a photo', hasVideo: 'Has a video', noOptional: 'No optional ingredients', allTags: 'All tags',
    clear: 'Clear filters', allCategories: 'All categories', favorites: 'Favorites', any: 'any',
    sortRelevance: 'Best match', sortTitle: 'Title (A–Z)', sortTime: 'Quickest', sortIng: 'Fewest ingredients',
    sortNew: 'Newest', sortUpdated: 'Recently changed',
    langAny: 'any', langBoth: 'Hungarian and English', langHu: 'has Hungarian', langEn: 'has English', langMissing: 'translation missing',
    originAny: 'all', originOwn: 'own', originImported: 'imported',
    updAny: 'any time', upd7: 'in the last 7 days', upd30: 'in the last 30 days', upd90: 'in the last 90 days',
    min: 'min', servings: 'servings', ingredients: 'Ingredients', method: 'Method', notes: 'Notes', optional: 'optional',
    noResults: 'No results', loading: 'Loading…', results: n => `${n} recipes`, canCook: 'You have everything!', missing: 'Missing',
    prep: 'Prep', cook: 'Cook', source: 'Source', video: 'Video', pdf: 'PDF', badToken: 'Wrong token.',
  },
};

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const k of kids) if (k != null) e.append(k);
  return e;
};

let lang = localStorage.getItem('cb.lang') || 'hu';
let token = localStorage.getItem('cb.token') || '';
let data = null; // the /api/export payload
let favorites = new Set(JSON.parse(localStorage.getItem('cb.favorites') || '[]'));
const t = k => T[lang][k];
const tr = l => (l && (l[lang] || l.hu || l.en || Object.values(l)[0])) || '';
const terms = s => s.split(',').map(x => x.trim()).filter(Boolean);
const fold = s => s.normalize('NFD').replace(/\p{Mn}+/gu, '').toLowerCase();

// --- filter state, mirrored in the address bar so a view can be bookmarked ----------------------

const DEFAULTS = {
  q: '', category: '', tags: [], fav: false, pantry: '', include: '', exclude: '',
  sort: 'relevance', maxTime: 0, maxIng: 0, minServings: 0, langs: '', origin: '', added: 0, updated: 0,
  hasPhoto: false, hasVideo: false, noOptional: false,
};
let f = readState();

function readState() {
  const p = new URLSearchParams(location.search);
  const s = structuredClone(DEFAULTS);
  for (const k of Object.keys(DEFAULTS)) {
    if (!p.has(k)) continue;
    const v = p.get(k);
    if (Array.isArray(s[k])) s[k] = v.split(',').filter(Boolean);
    else if (typeof s[k] === 'boolean') s[k] = v === '1';
    else if (typeof s[k] === 'number') s[k] = Number(v) || 0;
    else s[k] = v;
  }
  return s;
}

function writeState() {
  const p = new URLSearchParams();
  for (const [k, d] of Object.entries(DEFAULTS)) {
    const v = f[k];
    if (Array.isArray(v) ? v.length : v !== d) p.set(k, Array.isArray(v) ? v.join(',') : typeof v === 'boolean' ? '1' : v);
  }
  const qs = p.toString();
  history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
}

// --- API -----------------------------------------------------------------------------------------

async function api(path) {
  const r = await fetch(path, { headers: { Authorization: 'Bearer ' + token } });
  if (r.status === 401) { showLogin(t('badToken')); throw new Error('unauthorized'); }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r;
}

// Photos need the token too, so they are fetched and shown as blob URLs, when scrolled into view.
const blobs = new Map();
function mediaUrl(id, file) { return `/api/recipes/${encodeURIComponent(id)}/media/${encodeURIComponent(file)}`; }
async function blobFor(id, file) {
  const key = id + '/' + file;
  if (!blobs.has(key)) blobs.set(key, api(mediaUrl(id, file)).then(r => r.blob()).then(URL.createObjectURL).catch(() => ''));
  return blobs.get(key);
}
const lazy = new IntersectionObserver(entries => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    lazy.unobserve(e.target);
    blobFor(e.target.dataset.id, e.target.dataset.file).then(u => { if (u) e.target.src = u; });
  }
}, { rootMargin: '300px' });
function img(id, file, cls) {
  const i = el('img', { className: cls, alt: '' });
  if (file) { i.dataset.id = id; i.dataset.file = file; lazy.observe(i); }
  return i;
}

// --- start -----------------------------------------------------------------------------------------

function takeTokenFromHash() {
  // /recipes#token=… (from the pairing page) or #pair=… (the landing page's pairing link).
  const m = location.hash.match(/(?:token|pair)=([0-9A-Za-z._-]+)/);
  if (!m) return;
  token = m[1];
  localStorage.setItem('cb.token', token);
  history.replaceState(null, '', location.pathname + location.search);
}

function showLogin(msg) {
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = msg || '';
  $('token').focus();
}

async function load() {
  if (!token) return showLogin();
  $('login').hidden = true;
  $('app').hidden = false;
  $('status').textContent = t('loading');
  try {
    data = await (await api('/api/export')).json();
  } catch (e) {
    if (e.message !== 'unauthorized') $('status').textContent = '✗ ' + e.message;
    return;
  }
  renderControls();
  update();
}

document.addEventListener('DOMContentLoaded', () => {
  takeTokenFromHash();
  $('login').addEventListener('submit', e => {
    e.preventDefault();
    token = $('token').value.trim();
    localStorage.setItem('cb.token', token);
    load();
  });
  $('logout').onclick = () => { localStorage.removeItem('cb.token'); token = ''; showLogin(); };
  $('lang-hu').onclick = () => setLang('hu');
  $('lang-en').onclick = () => setLang('en');
  $('clear').onclick = () => { f = structuredClone(DEFAULTS); renderControls(); update(); };
  $('detail').addEventListener('close', () => $('detail-body').replaceChildren());

  const text = { q: 'q', pantry: 'pantry', include: 'include', exclude: 'exclude' };
  for (const [id, key] of Object.entries(text)) {
    let timer;
    $(id).addEventListener('input', e => {
      f[key] = e.target.value;
      clearTimeout(timer);
      timer = setTimeout(update, 250); // debounce typing, as in the app
    });
  }
  for (const id of ['sort', 'maxTime', 'maxIng', 'langs', 'origin', 'added', 'updated']) {
    $(id).addEventListener('change', e => { f[id] = typeof DEFAULTS[id] === 'number' ? Number(e.target.value) : e.target.value; update(); });
  }
  $('minServings').addEventListener('input', e => { f.minServings = Number(e.target.value) || 0; update(); });
  for (const id of ['hasPhoto', 'hasVideo', 'noOptional']) {
    $(id).addEventListener('change', e => { f[id] = e.target.checked; update(); });
  }
  // Wide screens have room for every filter; on a phone they would push the results away.
  $('more').open = matchMedia('(min-width: 801px)').matches;
  applyLang();
  load();
});

function setLang(l) {
  lang = l;
  localStorage.setItem('cb.lang', l);
  applyLang();
  if (data) { renderControls(); update(); }
}

function applyLang() {
  document.documentElement.lang = lang;
  $('lang-hu').classList.toggle('on', lang === 'hu');
  $('lang-en').classList.toggle('on', lang === 'en');
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = t(e.dataset.t);
  for (const e of document.querySelectorAll('[data-tp]')) e.placeholder = t(e.dataset.tp);
}

// --- controls ------------------------------------------------------------------------------------

function chip(label, on, onclick, cls = '') {
  return el('button', { type: 'button', className: `chip ${cls} ${on ? 'on' : ''}`, textContent: label, onclick });
}

function options(sel, list, value) {
  sel.replaceChildren(...list.map(([v, label]) => el('option', { value: String(v), textContent: label, selected: String(v) === String(value) })));
}

function toggleTag(tag) {
  f.tags = f.tags.includes(tag) ? f.tags.filter(x => x !== tag) : [...f.tags, tag];
  renderControls();
  update();
}

function renderControls() {
  const rs = data.recipes;
  const methods = new Map(data.categories.method.map(m => [m.id, m]));
  const tagCounts = new Map();
  for (const r of rs) for (const tg of r.tags || []) tagCounts.set(tg, (tagCounts.get(tg) || 0) + 1);

  // Categories in use, single choice ("All" + each), as in the app.
  const used = data.categories.recipe.filter(c => rs.some(r => r.category === c.id));
  $('categories').replaceChildren(
    chip(t('allCategories'), !f.category, () => { f.category = ''; renderControls(); update(); }, 'cat'),
    ...used.map(c => chip(tr(c.label), f.category === c.id, () => { f.category = f.category === c.id ? '' : c.id; renderControls(); update(); }, 'cat')),
  );

  // Favourites, cooking methods in use, the 12 most used tags (AND), as in the app.
  const usedMethods = data.categories.method.filter(m => tagCounts.get(m.id));
  const top = [...tagCounts].filter(([k]) => !methods.has(k)).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k]) => k);
  $('quick').replaceChildren(
    chip('♥ ' + t('favorites'), f.fav, () => { f.fav = !f.fav; renderControls(); update(); }),
    ...usedMethods.map(m => chip(tr(m.label), f.tags.includes(m.id), () => toggleTag(m.id))),
    ...top.map(tg => chip('#' + tg, f.tags.includes(tg), () => toggleTag(tg))),
  );

  // Every tag, with counts: the app only has room for the top 12.
  const all = [...tagCounts].filter(([k]) => !methods.has(k)).sort((a, b) => a[0].localeCompare(b[0], lang));
  $('alltags').replaceChildren(...all.map(([tg, n]) => {
    const c = chip('#' + tg, f.tags.includes(tg), () => toggleTag(tg));
    c.append(el('span', { className: 'n', textContent: n }));
    return c;
  }));

  $('q').value = f.q; $('pantry').value = f.pantry; $('include').value = f.include; $('exclude').value = f.exclude;
  if (f.pantry || f.include || f.exclude) $('more-ing').open = true;
  options($('sort'), [['relevance', t('sortRelevance')], ['title', t('sortTitle')], ['time', t('sortTime')],
    ['ingredients', t('sortIng')], ['new', t('sortNew')], ['updated', t('sortUpdated')]], f.sort);
  options($('maxTime'), [[0, t('any')], ...[15, 30, 45, 60, 90, 120].map(m => [m, `${m} ${t('min')}`])], f.maxTime);
  options($('maxIng'), [[0, t('any')], ...[5, 8, 10, 12, 15].map(n => [n, String(n)])], f.maxIng);
  options($('langs'), [['', t('langAny')], ['both', t('langBoth')], ['hu', t('langHu')], ['en', t('langEn')], ['missing', t('langMissing')]], f.langs);
  options($('origin'), [['', t('originAny')], ['own', t('originOwn')], ['imported', t('originImported')]], f.origin);
  options($('added'), [[0, t('updAny')], [7, t('upd7')], [30, t('upd30')], [90, t('upd90')]], f.added);
  options($('updated'), [[0, t('updAny')], [7, t('upd7')], [30, t('upd30')], [90, t('upd90')]], f.updated);
  $('minServings').value = f.minServings || '';
  for (const id of ['hasPhoto', 'hasVideo', 'noOptional']) $(id).checked = f[id];
}

// --- search --------------------------------------------------------------------------------------

const isVideo = file => /\.(mp4|webm)$/i.test(file || '');
const total = r => (r.prep_minutes || 0) + (r.cook_minutes || 0);
const imported = r => !!r.source || (r.tags || []).includes('imported');

/** Like the app: text and ingredient filters go to the server's index; the rest is local. */
async function hits() {
  const byId = new Map(data.recipes.map(r => [r.id, r]));
  let out;
  if (f.q.trim() || f.pantry || f.include || f.exclude) {
    const p = new URLSearchParams();
    if (f.q.trim()) p.set('q', f.q.trim());
    if (terms(f.include).length) p.set('include', terms(f.include).join(','));
    if (terms(f.exclude).length) p.set('exclude', terms(f.exclude).join(','));
    if (terms(f.pantry).length) p.set('pantry', terms(f.pantry).join(','));
    const res = await (await api('/api/recipes?' + p)).json();
    out = res.map(s => byId.has(s.id) ? { r: byId.get(s.id), match: s.match, rank: 0 } : null).filter(Boolean);
    out.forEach((h, i) => { h.rank = i; });
  } else {
    out = data.recipes.map((r, i) => ({ r, rank: i }));
  }

  const now = Date.now();
  out = out.filter(({ r }) => {
    const langs = Object.keys(r.title || {});
    const ings = r.ingredients || [];
    return (!f.fav || favorites.has(r.id)) &&
      (!f.category || r.category === f.category) &&
      f.tags.every(tg => (r.tags || []).includes(tg)) &&
      (!f.maxTime || (total(r) > 0 && total(r) <= f.maxTime)) &&
      (!f.maxIng || ings.length <= f.maxIng) &&
      (!f.minServings || r.base_servings >= f.minServings) &&
      (!f.langs || (f.langs === 'both' ? langs.includes('hu') && langs.includes('en')
        : f.langs === 'missing' ? !(langs.includes('hu') && langs.includes('en')) : langs.includes(f.langs))) &&
      (!f.origin || (f.origin === 'imported') === imported(r)) &&
      (!f.added || now - Date.parse(r.created) <= f.added * 86400e3) &&
      (!f.updated || now - Date.parse(r.updated) <= f.updated * 86400e3) &&
      (!f.hasPhoto || !!r.hero || (r.steps || []).some(s => s.media && !isVideo(s.media))) &&
      (!f.hasVideo || !!r.video_url || (r.steps || []).some(s => isVideo(s.media))) &&
      (!f.noOptional || !ings.some(i => i.optional));
  });

  const title = h => fold(tr(h.r.title));
  const cmp = {
    relevance: (a, b) => a.rank - b.rank,
    title: (a, b) => title(a).localeCompare(title(b)),
    time: (a, b) => (total(a.r) || 1e9) - (total(b.r) || 1e9),
    ingredients: (a, b) => (a.r.ingredients || []).length - (b.r.ingredients || []).length,
    new: (a, b) => Date.parse(b.r.created) - Date.parse(a.r.created),
    updated: (a, b) => Date.parse(b.r.updated) - Date.parse(a.r.updated),
  }[f.sort] || (() => 0);
  return out.sort(cmp);
}

let seq = 0;
async function update() {
  writeState();
  const mine = ++seq;
  let list;
  try {
    list = await hits();
  } catch (e) {
    if (e.message !== 'unauthorized') $('status').textContent = '✗ ' + e.message;
    return;
  }
  if (mine !== seq) return; // a newer search finished first
  $('count').textContent = t('results')(list.length);
  $('status').textContent = list.length ? '' : t('noResults');
  $('list').replaceChildren(...list.map(row));
}

// --- list rows (as the app's RecipeRow) ----------------------------------------------------------

function tagLine(tags) {
  const methods = new Map(data.categories.method.map(m => [m.id, m]));
  const m = tags.filter(x => methods.has(x)).map(x => tr(methods.get(x).label)).join(' · ');
  const other = tags.filter(x => !methods.has(x)).map(x => '#' + x).join(' ');
  return [m, other].filter(Boolean).join('   ');
}

function fmtQty(v) {
  return Number.isInteger(v) ? String(v) : v.toLocaleString(lang, { maximumFractionDigits: 2 });
}

function row({ r, match }) {
  const meta = [];
  if (total(r) > 0) meta.push(`${total(r)} ${t('min')}`);
  meta.push(`${fmtQty(r.base_servings)} ${t('servings')}`);
  if (!(r.title || {})[lang]) meta.push(`(${Object.keys(r.title || {}).map(x => x.toUpperCase()).join('/')})`);

  const fav = el('button', { type: 'button', className: 'fav', textContent: favorites.has(r.id) ? '♥' : '♡', title: t('favorites') });
  fav.onclick = e => {
    e.stopPropagation();
    favorites.has(r.id) ? favorites.delete(r.id) : favorites.add(r.id);
    localStorage.setItem('cb.favorites', JSON.stringify([...favorites]));
    fav.textContent = favorites.has(r.id) ? '♥' : '♡';
    if (f.fav) update();
  };
  const body = el('div', { className: 'body' }, fav,
    el('h2', { textContent: tr(r.title) }),
    el('div', { className: 'muted', textContent: meta.join(' · ') }),
    (r.tags || []).length ? el('div', { className: 'tags', textContent: tagLine(r.tags) }) : null);
  if (match) {
    const bar = el('div', { className: 'bar-match' }, el('div'));
    bar.firstChild.style.width = Math.round(match.coverage * 100) + '%';
    body.append(bar, el('div', { className: 'muted', textContent: match.missing.length
      ? `${match.have}/${match.need} · ${t('missing')}: ${match.missing.map(tr).join(', ')}` : t('canCook') }));
  }
  const li = el('li', { className: 'card row', tabIndex: 0 }, img(r.id, r.hero, 'thumb'), body);
  li.onclick = () => openDetail(r);
  li.onkeydown = e => { if (e.key === 'Enter') openDetail(r); };
  return li;
}

// --- detail (read-only) --------------------------------------------------------------------------

const MUSTACHE = /\{\{\s*([a-z0-9_:-]+)(?:\.(qty|unit|name))?\s*\}\}/g;
const TIMER = /\[(\d{1,3}):([0-5]\d)(?::([0-5]\d))?\]/g;

function ingQty(i) {
  if (i.qty == null) return '';
  return fmtQty(i.qty) + (i.qty_max != null ? '–' + fmtQty(i.qty_max) : '');
}

/** Step text with {{ingredient}} filled in and [mm:ss] timers marked, as text nodes only. */
function stepNodes(text, r) {
  const ings = new Map((r.ingredients || []).map(i => [i.id, i]));
  const filled = text.replace(MUSTACHE, (all, id, part) => {
    const i = ings.get(id);
    if (!i) return all;
    if (part === 'qty') return ingQty(i);
    if (part === 'unit') return tr(i.unit);
    if (part === 'name') return tr(i.name);
    return [ingQty(i), tr(i.unit), tr(i.name)].filter(Boolean).join(' ');
  });
  const out = [];
  let last = 0;
  for (const m of filled.matchAll(TIMER)) {
    out.push(filled.slice(last, m.index), el('span', { className: 'timer', textContent: '⏱ ' + m[0].slice(1, -1) }));
    last = m.index + m[0].length;
  }
  out.push(filled.slice(last));
  return out;
}

function openDetail(r) {
  const b = $('detail-body');
  const meta = [];
  if (r.prep_minutes) meta.push(`${t('prep')}: ${r.prep_minutes} ${t('min')}`);
  if (r.cook_minutes) meta.push(`${t('cook')}: ${r.cook_minutes} ${t('min')}`);
  meta.push(`${fmtQty(r.base_servings)} ${t('servings')}`);

  const ingList = el('ul');
  let group = null;
  for (const i of r.ingredients || []) {
    const g = tr(i.group);
    if (g && g !== group) { ingList.append(el('li', { className: 'group', textContent: g })); group = g; }
    const li = el('li', { textContent: [ingQty(i), tr(i.unit), tr(i.name)].filter(Boolean).join(' ') });
    if (tr(i.note)) li.append(el('span', { className: 'opt', textContent: ', ' + tr(i.note) }));
    if (i.optional) li.append(el('span', { className: 'opt', textContent: ` (${t('optional')})` }));
    ingList.append(li);
  }
  const steps = el('ol');
  for (const s of r.steps || []) {
    const text = s[lang] || s.hu || s.en || '';
    const li = el('li', {}, ...stepNodes(text, r));
    if (s.media && !isVideo(s.media)) li.append(img(r.id, s.media, 'step-media'));
    if (isVideo(s.media)) li.append(el('div', { className: 'muted', textContent: '▶ ' + t('video') }));
    steps.append(li);
  }

  const links = el('p');
  const pdf = el('a', { href: '#', textContent: t('pdf'), className: 'btn alt' });
  pdf.onclick = async e => {
    e.preventDefault();
    const w = window.open('', '_blank'); // now, while it is still a click: popup blockers
    try {
      const blob = await (await api(`/api/recipes/${encodeURIComponent(r.id)}/pdf?lang=${lang}`)).blob();
      if (w) w.location = URL.createObjectURL(blob);
    } catch (err) {
      if (w) w.close();
    }
  };
  links.append(pdf);
  for (const [label, url] of [[t('source'), r.source], [t('video'), r.video_url]]) {
    if (url && /^https?:\/\//.test(url)) links.append(' ', el('a', { href: url, textContent: label, target: '_blank', rel: 'noopener noreferrer' }));
  }

  b.replaceChildren(...[
    r.hero ? img(r.id, r.hero, 'hero') : null,
    el('h2', { textContent: tr(r.title) }),
    el('div', { className: 'muted', textContent: meta.join(' · ') }),
    tr(r.description) ? el('p', { textContent: tr(r.description) }) : null,
    (r.tags || []).length ? el('div', { className: 'tags', textContent: tagLine(r.tags) }) : null,
    el('h3', { textContent: t('ingredients') }), ingList,
    el('h3', { textContent: t('method') }), steps,
    tr(r.notes) ? el('h3', { textContent: t('notes') }) : null,
    tr(r.notes) ? el('p', { textContent: tr(r.notes) }) : null,
    links,
  ].filter(Boolean));
  $('detail').showModal();
}
