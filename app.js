/* TestLog: UI, state and local saving.
   Text lives in i18n.js and PDF/Excel generation in reports.js. */
'use strict';

/* ============================================================
   1. Data model
   ============================================================ */
const STEPS = ['general', 'cases', 'bugs', 'ux', 'checklist', 'conclusions'];
const GROUP_COUNT = { general: 3, cases: 1, bugs: 1, ux: 2, checklist: 2, conclusions: 3 };
const RESULTS = ['pass', 'fail', 'blocked', 'na'];
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const FREQUENCIES = ['always', 'sometimes', 'once'];
const STATUSES = ['open', 'progress', 'fixed', 'wontfix'];
const PRIORITIES = ['high', 'medium', 'low'];
const VERDICTS = ['approved', 'observations', 'rejected'];
const PLATFORMS = ['ios', 'android', 'both'];
const NETWORKS = ['wifi', '4g', '5g', 'offline'];
const UX_KEYS = ['usability', 'navigation', 'visual', 'performance', 'accessibility', 'consistency', 'onboarding', 'content'];
const NIELSEN_KEYS = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10'];
const A11Y_KEYS = ['a1', 'a2', 'a3', 'a4', 'a5'];
const CHECK_KEYS = [...NIELSEN_KEYS, ...A11Y_KEYS];
const MAX_SHOTS = 4;

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const pad = n => String(n).padStart(2, '0');
const localISO = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Returns a complete, safe session from saved, imported or empty data. */
function normalize(raw) {
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const list = v => (Array.isArray(v) ? v.map(obj) : []);
  const str = v => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const num = v => (Number.isFinite(v) && v > 0 ? v : 0);
  const one = (v, options, fallback = '') => (options.includes(v) ? v : fallback);
  const id = v => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : uid());
  const r = obj(raw), g = obj(r.general), c = obj(r.conclusions), tm = obj(r.timer);
  const ux = {}, checklist = {};
  for (const k of UX_KEYS) {
    const u = obj(obj(r.ux)[k]);
    ux[k] = { score: [1, 2, 3, 4, 5].includes(u.score) ? u.score : 0, comment: str(u.comment) };
  }
  for (const k of CHECK_KEYS) checklist[k] = one(obj(r.checklist)[k], ['ok', 'fail']);
  return {
    schema: 1,
    id: id(r.id),
    createdAt: num(r.createdAt) || Date.now(),
    updatedAt: num(r.updatedAt) || Date.now(),
    seenBugs: r.seenBugs === true,
    timer: { ms: num(tm.ms), startedAt: num(tm.startedAt) },
    general: {
      appName: str(g.appName), version: str(g.version), platform: one(g.platform, PLATFORMS),
      device: str(g.device), os: str(g.os), network: one(g.network, NETWORKS),
      datetime: /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(g.datetime) ? g.datetime.slice(0, 16) : '',
      tester: str(g.tester), goal: str(g.goal)
    },
    cases: list(r.cases).map(x => ({
      id: id(x.id), name: str(x.name), desc: str(x.desc), result: one(x.result, RESULTS), notes: str(x.notes)
    })),
    bugs: list(r.bugs).map(x => ({
      id: id(x.id), title: str(x.title), desc: str(x.desc), steps: str(x.steps),
      expected: str(x.expected), actual: str(x.actual),
      severity: one(x.severity, SEVERITIES, 'medium'), frequency: one(x.frequency, FREQUENCIES, 'always'),
      status: one(x.status, STATUSES, 'open'),
      shots: list(x.shots)
        .filter(i => /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(i.data) && num(i.w) && num(i.h))
        .slice(0, MAX_SHOTS).map(i => ({ id: id(i.id), data: i.data, w: i.w, h: i.h }))
    })),
    ux, checklist,
    conclusions: {
      strengths: str(c.strengths), improvements: str(c.improvements),
      recs: list(c.recs).map(x => ({ id: id(x.id), text: str(x.text), priority: one(x.priority, PRIORITIES, 'medium') })),
      verdict: one(c.verdict, VERDICTS)
    }
  };
}

function newSession() {
  return normalize({ general: { datetime: localISO(), tester: prefs.get('tester') || '' } });
}

/** Copy that keeps the app details and flows, without results or findings. */
function asTemplate(s) {
  return normalize({
    general: { ...s.general, datetime: localISO() },
    cases: s.cases.map(c => ({ name: c.name, desc: c.desc }))
  });
}

/** Progress of one step, from 0 to 1. */
function stepProgress(s, step) {
  const share = flags => flags.filter(Boolean).length / flags.length;
  switch (step) {
    case 'general': return share(Object.values(s.general));
    case 'cases': return s.cases.length ? share(s.cases.map(c => c.result && c.name)) : 0;
    case 'bugs': return s.bugs.length || s.seenBugs ? 1 : 0;
    case 'ux': return share(UX_KEYS.map(k => s.ux[k].score));
    case 'checklist': return share(CHECK_KEYS.map(k => s.checklist[k]));
    default: return share([s.conclusions.strengths, s.conclusions.improvements, s.conclusions.recs.some(r => r.text), s.conclusions.verdict]);
  }
}
const totalProgress = s => Math.round(STEPS.reduce((sum, k) => sum + stepProgress(s, k), 0) / STEPS.length * 100);

/* ============================================================
   2. Local saving (works offline, no accounts)
   - IndexedDB stores full sessions, screenshots included.
   - "index" stores one summary per session so the home screen loads fast.
   - localStorage keeps an emergency copy when the tab is hidden or closed.
   ============================================================ */
const prefs = {
  get(k) { try { return localStorage.getItem('testlog.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('testlog.' + k, v); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem('testlog.' + k); } catch { /* no access */ } }
};

const DB = {
  conn: null,
  memory: null, // fallback if the browser blocks IndexedDB
  async open() {
    try {
      this.conn = await new Promise((ok, fail) => {
        const req = indexedDB.open('testlog', 1);
        req.onupgradeneeded = () => {
          req.result.createObjectStore('sessions', { keyPath: 'id' });
          req.result.createObjectStore('index', { keyPath: 'id' });
        };
        req.onsuccess = () => ok(req.result);
        req.onerror = () => fail(req.error);
      });
    } catch {
      this.memory = new Map();
    }
  },
  tx(mode, work) {
    return new Promise((ok, fail) => {
      const tx = this.conn.transaction(['sessions', 'index'], mode);
      const req = work(tx.objectStore('sessions'), tx.objectStore('index'));
      tx.oncomplete = () => ok(req && req.result);
      tx.onerror = tx.onabort = () => fail(tx.error);
    });
  },
  summary(s) {
    const sev = {};
    for (const k of SEVERITIES) sev[k] = s.bugs.filter(b => b.severity === k).length;
    const { appName, version, platform, datetime } = s.general;
    return { id: s.id, appName, version, platform, datetime, sev, updatedAt: s.updatedAt, progress: totalProgress(s), verdict: s.conclusions.verdict };
  },
  async list() {
    const rows = this.memory ? [...this.memory.values()].map(this.summary) : await this.tx('readonly', (_, index) => index.getAll());
    return rows.sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async get(id) {
    return this.memory ? this.memory.get(id) : this.tx('readonly', sessions => sessions.get(id));
  },
  async put(s) {
    if (this.memory) { this.memory.set(s.id, structuredClone(s)); return; }
    await this.tx('readwrite', (sessions, index) => { sessions.put(s); index.put(this.summary(s)); });
  },
  async remove(id) {
    if (this.memory) { this.memory.delete(id); return; }
    await this.tx('readwrite', (sessions, index) => { sessions.delete(id); index.delete(id); });
  }
};

let S = null;              // open session
let dirty = false;         // there are unsaved changes
let savedAt = 0;
let saveFailed = false;
let saveTimer = 0;

/** Called after every change: schedules the autosave and refreshes progress. */
function touch() {
  if (!S) return;
  S.updatedAt = Date.now();
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 500);
  paintSave();
  paintProgress();
}

async function flush() {
  clearTimeout(saveTimer);
  if (!dirty || !S) return;
  dirty = false;
  try {
    await DB.put(S);
    savedAt = Date.now();
    saveFailed = false;
    if (!dirty) prefs.del('recovery');
  } catch (e) {
    console.error(e);
    dirty = true;
    if (!saveFailed) toast(t('save.errorLong'));
    saveFailed = true;
  }
  paintSave();
}

/** Synchronous copy: IndexedDB may not finish if the system kills the tab. */
function saveRecovery() {
  if (!dirty || !S) return;
  if (!prefs.set('recovery', JSON.stringify(S))) {
    // No room for the screenshots: keep at least the text.
    prefs.set('recovery', JSON.stringify({ ...S, partial: true, bugs: S.bugs.map(b => ({ ...b, shots: [] })) }));
  }
}

async function restoreRecovery() {
  const text = prefs.get('recovery');
  if (!text) return;
  try {
    const raw = JSON.parse(text);
    const stored = await DB.get(raw.id);
    if (!stored || stored.updatedAt < raw.updatedAt) {
      if (raw.partial && stored) {
        for (const b of raw.bugs) b.shots = (stored.bugs.find(x => x.id === b.id) || {}).shots || [];
      }
      await DB.put(normalize(raw));
      toast(t('msg.recovered'));
    }
    prefs.del('recovery');
  } catch (e) { console.error(e); }
}

/* ============================================================
   3. UI helpers
   ============================================================ */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const domId = path => 'f-' + path.replace(/\W/g, '-');

const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15.5A2 2 0 0 1 4 14V6a2 2 0 0 1 2-2h8a2 2 0 0 1 1.5 1"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/>',
  download: '<path d="M12 4v11M7.5 11 12 15.5 16.5 11M5 20h14"/>',
  upload: '<path d="M12 16V5M7.5 9 12 4.5 16.5 9M5 20h14"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5"/>',
  report: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 17v-3M12 17v-6M15 17v-2"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  pause: '<path d="M9 5.5v13M15 5.5v13"/>',
  reset: '<path d="M4 5v5h5M4.6 10A8 8 0 1 1 4 13"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="m4.5 18 5-4.5 3 2.5 3.5-3.5 4 4"/>',
  bug: '<path d="M8 9.5a4 4 0 0 1 8 0M7 10.5h10v4a5 5 0 0 1-10 0zM12 10.5v9M3.5 13H7M17 13h3.5M4.5 7.5 7 10.5M19.5 7.5 17 10.5M4.5 20 8 17.5M19.5 20 16 17.5"/>'
};
const ic = name => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

const ILLO = {
  home: '<rect x="34" y="10" width="46" height="86" rx="9" fill="var(--card)" stroke="var(--ink)" stroke-width="2.5"/><path d="M51 18h12" stroke="var(--ink)" stroke-width="2.5" stroke-linecap="round"/><rect x="42" y="29" width="30" height="16" rx="4" fill="var(--accent-soft)"/><path d="M42 55h30M42 64h20" stroke="var(--line)" stroke-width="4" stroke-linecap="round"/><circle cx="79" cy="77" r="17" fill="var(--accent)"/><path d="M79 69v16M71 77h16" stroke="var(--on-accent)" stroke-width="3.2" stroke-linecap="round"/>',
  cases: '<circle cx="26" cy="28" r="9" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="2.5"/><path d="M35 28h24a12 12 0 0 1 0 24H44a12 12 0 0 0 0 24h24" fill="none" stroke="var(--ink)" stroke-width="2.5" stroke-dasharray="5 6" stroke-linecap="round"/><circle cx="80" cy="76" r="12" fill="var(--accent)"/><path d="m74.500 76.500 4 4 7-8" fill="none" stroke="var(--on-accent)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
  bugs: '<circle cx="46" cy="46" r="29" fill="var(--accent-soft)" stroke="var(--ink)" stroke-width="2.5"/><path d="m67 67 22 22" stroke="var(--ink)" stroke-width="7" stroke-linecap="round"/><path d="m34 47 8 8 16-17" fill="none" stroke="var(--accent)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>'
};
const emptyState = (kind, action = '') =>
  `<div class="card empty"><svg viewBox="0 0 104 104" aria-hidden="true">${ILLO[kind]}</svg>
   <h2>${t((kind === 'home' ? 'home' : kind === 'cases' ? 'case' : 'bug') + '.empty.title')}</h2>
   <p>${t((kind === 'home' ? 'home' : kind === 'cases' ? 'case' : 'bug') + '.empty.text')}</p>${action}</div>`;

const btn = (action, label, cls = 'btn-plain', icon = '', data = '') =>
  `<button type="button" class="btn ${cls}" data-action="${action}" ${data}>${icon ? ic(icon) : ''}${label}</button>`;
const iconBtn = (action, label, icon, data = '', cls = '') =>
  `<button type="button" class="icon-btn ${cls}" data-action="${action}" aria-label="${esc(label)}" title="${esc(label)}" ${data}>${ic(icon)}</button>`;

/* --- Fields: data-bind points to the value's path inside the session --- */
function getPath(path) {
  return path.split('.').reduce((o, k) => o && (Array.isArray(o) ? o.find(x => x.id === k) : o[k]), S);
}
function setPath(path, value) {
  const cut = path.lastIndexOf('.');
  const parent = getPath(path.slice(0, cut));
  if (parent) parent[path.slice(cut + 1)] = value;
}
function field(path, label, { type = 'text', ph = '', required = false, autocomplete = 'off' } = {}) {
  const id = domId(path), value = esc(getPath(path) || '');
  const attrs = `id="${id}" data-bind="${path}" placeholder="${esc(ph)}" autocomplete="${autocomplete}" ${required ? 'required aria-describedby="' + id + '-e"' : ''}`;
  return `<div class="field"><label for="${id}">${label}${required ? ' <span class="req" aria-hidden="true">*</span>' : ''}</label>
    ${type === 'area' ? `<textarea rows="3" ${attrs}>${value}</textarea>` : `<input type="${type}" value="${value}" ${attrs}>`}
    ${required ? `<p class="error" id="${id}-e" hidden></p>` : ''}</div>`;
}
/** Mutually exclusive options. With clear, tapping the checked option unchecks it. */
function seg(path, label, options, prefix, { tones = {}, clear = true, hideLabel = false, cls = '', dots = false } = {}) {
  const value = getPath(path);
  return `<fieldset class="field"><legend class="${hideLabel ? 'sr' : ''}">${label}</legend><div class="seg ${cls}">${options.map(o =>
    `<label><input type="radio" name="${domId(path)}" value="${o}" data-bind="${path}" ${clear ? 'data-clear' : ''} class="${tones[o] ? 'tone-' + tones[o] : ''}" ${value === o ? 'checked' : ''}>
     <span>${dots ? `<i class="dot ${o}"></i>` : ''}${t(prefix + '.' + o)}</span></label>`).join('')}</div></fieldset>`;
}
function showError(path, message) {
  const el = document.getElementById(domId(path)), err = document.getElementById(domId(path) + '-e');
  if (!el || !err) return;
  err.textContent = message; err.hidden = !message;
  el.setAttribute('aria-invalid', message ? 'true' : 'false');
  if (message) el.focus();
}

/* --- Toasts --- */
let toastTimer = 0, toastUndo = null;
function toast(message, undo) {
  const el = $('#toast');
  // While a modal dialog is open everything outside it is inert, so the toast must live inside it.
  ($('dialog[open]') || document.body).append(el);
  toastUndo = undo || null;
  el.innerHTML = `<span>${esc(message)}</span>${undo ? `<button type="button" data-action="undo">${t('msg.undo')}</button>` : ''}`;
  el.hidden = true; void el.offsetWidth; el.hidden = false; // restart the animation
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, undo ? 9000 : 5000);
}

/* --- Dates and time --- */
function fmtDate(iso, withTime = true) {
  const d = new Date(iso);
  if (!iso || isNaN(d)) return '';
  return new Intl.DateTimeFormat(lang, withTime ? { dateStyle: 'long', timeStyle: 'short' } : { dateStyle: 'medium' }).format(d);
}
function ago(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  if (min < 1) return rtf.format(0, 'second');
  if (min < 60) return rtf.format(-min, 'minute');
  if (min < 1440) return rtf.format(-Math.round(min / 60), 'hour');
  return rtf.format(-Math.round(min / 1440), 'day');
}
const elapsed = s => s.timer.ms + (s.timer.startedAt ? Date.now() - s.timer.startedAt : 0);
function clock(ms) {
  const sec = Math.floor(ms / 1000), h = Math.floor(sec / 3600);
  return (h ? h + ':' : '') + pad(Math.floor(sec / 60) % 60) + ':' + pad(sec % 60);
}

/* ============================================================
   4. Home screen
   ============================================================ */
const view = { name: '', step: 'general', group: 0 };

const langPicker = () =>
  `<select class="lang" id="lang" aria-label="${t('lang.label')}"><option value="en" ${lang === 'en' ? 'selected' : ''}>English</option><option value="es" ${lang === 'es' ? 'selected' : ''}>Español</option></select>`;
const isDark = () => document.documentElement.dataset.theme === 'dark';
const themeBtn = () => iconBtn('theme', t(isDark() ? 'theme.toLight' : 'theme.toDark'), isDark() ? 'sun' : 'moon', '', 'theme-btn');

function sevTags(sev) {
  const tags = SEVERITIES.filter(k => sev[k]).map(k => `<span class="tag"><i class="dot ${k}"></i>${sev[k]} ${t('severity.' + k).toLowerCase()}</span>`);
  return tags.join('') || `<span class="tag">${t('home.nobugs')}</span>`;
}

async function renderHome() {
  const rows = await DB.list();
  view.name = 'home';
  document.title = 'TestLog';
  document.body.classList.remove('in-session');
  $('#app').innerHTML = `
  <div class="home">
    <header class="home-top">
      <div class="brand"><img src="icons/icon.svg" alt="">TestLog</div>${langPicker()}${themeBtn()}
    </header>
    <main id="main">
      <div class="hero">
        <div><h1 tabindex="-1">${t('home.title')}</h1><p class="muted">${t('home.lead')}</p></div>
        <div class="actions">${btn('import', t('home.import'), 'btn-plain', 'upload')}${btn('new', t('home.new'), 'btn-primary', 'plus')}</div>
      </div>
      ${rows.length ? `<h2 class="sr">${t('home.sessions')}</h2><ul class="sessions">${rows.map(sessionCard).join('')}</ul>` : emptyState('home')}
    </main>
  </div>`;
}

function sessionCard(r) {
  const name = r.appName || t('home.unnamed'), id = `data-id="${r.id}"`;
  const meta = [r.version && 'v' + r.version.replace(/^v/i, ''), r.platform && t('platform.' + r.platform), fmtDate(r.datetime, false)].filter(Boolean).join(' · ');
  return `<li><article class="card session">
    <div><h2><a href="#/s/${r.id}/general">${esc(name)}</a></h2><p class="muted small">${esc(meta)}</p></div>
    <div class="chips">${r.verdict ? `<span class="tag">${t('verdict.' + r.verdict)}</span>` : ''}${sevTags(r.sev)}</div>
    <div class="stack" style="gap:6px"><span class="small muted">${t('home.complete', { n: r.progress })}</span>
      <div class="meter"><i style="width:${r.progress}%"></i></div></div>
    <div class="session-foot"><span class="small">${t('home.edited', { when: ago(r.updatedAt) })}</span>
      ${iconBtn('duplicate-session', t('home.duplicate') + ': ' + name, 'copy', id)}
      ${iconBtn('export-session', t('home.export') + ': ' + name, 'download', id)}
      ${iconBtn('delete-session', t('home.delete') + ': ' + name, 'trash', id, 'danger')}</div>
  </article></li>`;
}

/* ============================================================
   5. Step-by-step form
   ============================================================ */
function renderSession(enter = true) {
  view.name = 'session';
  document.body.classList.add('in-session');
  $('#app').innerHTML = `
  <header class="topbar">
    <a class="icon-btn" href="#/" aria-label="${t('nav.home')}" title="${t('nav.home')}">${ic('back')}</a>
    <div class="topbar-id"><strong id="appTitle"></strong><span class="save" id="save"></span></div>
    <div class="timer" id="timer"></div>
    ${themeBtn()}
    <button type="button" class="btn btn-primary" data-action="report" title="${t('nav.report')} (Alt+G)" aria-label="${t('nav.report')}">${ic('report')}<span class="report-label">${t('nav.report')}</span></button>
  </header>
  <div class="layout">
    <nav class="side" aria-label="${t('nav.steps')}"><div class="meter" role="progressbar" aria-label="${t('nav.progress')}" aria-valuemin="0" aria-valuemax="100"><i></i></div><ol>
      ${STEPS.map((k, i) => `<li><a href="#/s/${S.id}/${k}" data-step="${k}"><span class="num" data-n="${i + 1}"></span>${t('step.' + k)}</a></li>`).join('')}</ol></nav>
    <main id="main"></main>
  </div>
  <button type="button" class="btn fab" data-action="add-bug" title="${t('bug.add')} (Alt+N)">${ic('plus')}${t('bug.add')}</button>`;
  paintTimer();
  paintSave();
  renderStep(enter);
}

function renderStep(enter = false) {
  if (view.step === 'bugs' && !S.seenBugs) S.seenBugs = true;
  const i = STEPS.indexOf(view.step), groups = GROUP_COUNT[view.step];
  $('#main').innerHTML = `
  <div class="step ${groups > 1 ? 'paged' : ''} ${enter ? 'enter' : ''}">
    <div class="step-mobile"><span class="small muted">${t('nav.step', { n: i + 1, total: STEPS.length })}<span id="part"></span></span>
      <div class="meter" role="progressbar" aria-label="${t('nav.progress')}" aria-valuemin="0" aria-valuemax="100"><i></i></div></div>
    <div class="step-head"><h1 tabindex="-1">${t('step.' + view.step)}</h1><p class="muted">${t('lead.' + view.step)}</p></div>
    ${STEP_VIEWS[view.step]()}
    <div class="foot">
      <button type="button" class="btn btn-plain" data-action="prev" id="prev">${t('nav.back')}</button>
      ${i === STEPS.length - 1 ? `<button type="button" class="btn btn-primary" data-action="next" id="next"></button>` : btn('next', t('nav.next'), 'btn-primary')}
    </div>
  </div>`;
  paintGroup();
  paintProgress();
  document.title = `${t('step.' + view.step)} · ${S.general.appName || t('home.unnamed')} · TestLog`;
}

/* On small screens, one group of fields is shown at a time. */
const isSmall = () => matchMedia('(max-width: 640px)').matches;
function paintGroup() {
  const total = GROUP_COUNT[view.step];
  $$('.step .group').forEach((g, i) => g.classList.toggle('current', i === view.group));
  $('#part').textContent = total > 1 && isSmall() ? ', ' + t('nav.part', { n: view.group + 1, total }) : '';
  const first = view.step === STEPS[0] && (!isSmall() || view.group === 0);
  $('#prev').hidden = first;
  const last = $('#next');
  if (last) {
    const end = !isSmall() || view.group === total - 1;
    last.innerHTML = end ? ic('report') + t('nav.report') : t('nav.next');
  }
}

function move(dir) {
  if (dir > 0 && view.step === 'general' && !S.general.appName.trim()) {
    view.group = 0; paintGroup();
    showError('general.appName', t('err.appName'));
    return;
  }
  const total = GROUP_COUNT[view.step], next = view.group + dir;
  if (isSmall() && next >= 0 && next < total) {
    view.group = next;
    paintGroup();
    const step = $('.step'); step.classList.remove('enter'); void step.offsetWidth; step.classList.add('enter');
    scrollTo(0, 0); $('h1').focus({ preventScroll: true });
    return;
  }
  const i = STEPS.indexOf(view.step) + dir;
  if (i < 0) return;
  if (i >= STEPS.length) { openReport(); return; }
  view.nextGroup = dir < 0 ? GROUP_COUNT[STEPS[i]] - 1 : 0;
  location.hash = `#/s/${S.id}/${STEPS[i]}`;
}

const group = (title, body, card = true) =>
  `<section class="group">${title ? `<h2>${title}</h2>` : ''}${card ? `<div class="card fields">${body}</div>` : body}</section>`;

const STEP_VIEWS = {
  general: () =>
    group(t('group.app'),
      field('general.appName', t('f.appName'), { ph: t('ph.appName'), required: true }) +
      field('general.version', t('f.version'), { ph: t('ph.version') }) +
      seg('general.platform', t('f.platform'), PLATFORMS, 'platform')) +
    group(t('group.env'),
      `<div class="two">${field('general.device', t('f.device'), { ph: t('ph.device') })}${field('general.os', t('f.os'), { ph: t('ph.os') })}</div>` +
      seg('general.network', t('f.network'), NETWORKS, 'network')) +
    group(t('group.session'),
      `<div class="two">${field('general.tester', t('f.tester'), { autocomplete: 'name' })}${field('general.datetime', t('f.datetime'), { type: 'datetime-local' })}</div>` +
      field('general.goal', t('f.goal'), { type: 'area', ph: t('ph.goal') })),

  cases: () => {
    const used = new Set(S.cases.map(c => c.name));
    const quick = CASE_TEMPLATES.map((x, i) => [tr(x), i]).filter(([name]) => !used.has(name));
    return `<section class="group current">
      ${quick.length ? `<div class="stack" style="gap:10px"><h2 class="label">${t('case.quick')}</h2><div class="chips">${quick.map(([name, i]) =>
        `<button type="button" class="chip" data-action="quick-case" data-i="${i}">${name}</button>`).join('')}</div></div>` : ''}
      ${S.cases.map(caseCard).join('') || emptyState('cases')}
      <div>${btn('add-case', t('case.add'), 'btn-plain', 'plus')}</div></section>`;
  },

  bugs: () => `<section class="group current">${S.bugs.map(bugCard).join('') ||
    emptyState('bugs', btn('add-bug', t('bug.add'), 'btn-primary', 'plus'))}</section>`,

  ux: () => group(t('group.ux1'), `<div>${UX_KEYS.slice(0, 4).map(rateRow).join('')}</div>`) +
    group(t('group.ux2'), `<div>${UX_KEYS.slice(4).map(rateRow).join('')}</div>`),

  checklist: () => group(t('group.nielsen'), `<div>${NIELSEN_KEYS.map(checkRow).join('')}</div>`) +
    group(t('group.a11y'), `<div>${A11Y_KEYS.map(checkRow).join('')}</div>`),

  conclusions: () =>
    group(t('group.summary'),
      field('conclusions.strengths', t('con.strengths'), { type: 'area', ph: t('ph.strengths') }) +
      field('conclusions.improvements', t('con.improvements'), { type: 'area', ph: t('ph.improvements') })) +
    group(t('con.recs'),
      `<p class="muted small">${t('con.recsHint')}</p>${S.conclusions.recs.map(recRow).join('')}<div>${btn('add-rec', t('con.addRec'), 'btn-plain', 'plus')}</div>`) +
    group(t('group.verdict'),
      seg('conclusions.verdict', t('group.verdict'), VERDICTS, 'verdict', { hideLabel: true, cls: 'verdicts', tones: { approved: 'ok', observations: 'warn', rejected: 'bad' } }))
};

function caseCard(c, i) {
  const p = 'cases.' + c.id, id = `data-id="${c.id}"`, n = t('case.n', { n: i + 1 });
  return `<article class="card item" aria-label="${n}">
    <div class="item-head"><h3>${n}</h3>
      ${iconBtn('dup-case', t('common.duplicate') + ': ' + n, 'copy', id)}${iconBtn('del-case', t('common.delete') + ': ' + n, 'trash', id, 'danger')}</div>
    ${field(p + '.name', t('case.name'), { ph: t('ph.caseName') })}
    ${seg(p + '.result', t('case.result'), RESULTS, 'result', { tones: { pass: 'ok', fail: 'bad', blocked: 'warn' } })}
    <details ${c.desc || c.notes ? 'open' : ''}><summary>${ic('chevron')}${t('case.more')}</summary>
      <div class="fields">${field(p + '.desc', t('case.desc'), { type: 'area' })}${field(p + '.notes', t('case.notes'), { type: 'area' })}</div></details>
    <div data-tobug="${c.id}" ${c.result === 'fail' ? '' : 'hidden'}>${btn('case-bug', t('case.toBug'), 'btn-text', 'bug', id)}</div>
  </article>`;
}

function bugCard(b) {
  const id = `data-id="${b.id}"`, title = b.title || t('bug.untitled'), text = b.desc || b.actual || b.steps;
  return `<article class="card bug ${b.shots.length ? '' : 'noimg'}">
    ${b.shots.length ? `<img src="${b.shots[0].data}" alt="${t('bug.shot', { n: 1 })}">` : ''}
    <div class="bug-main"><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}
      <div class="bug-foot"><span class="tag"><i class="dot ${b.severity}"></i>${t('severity.' + b.severity)}</span>
        <span class="tag">${t('frequency.' + b.frequency)}</span><span class="tag">${t('status.' + b.status)}</span>
        <span class="tools">${iconBtn('edit-bug', t('common.edit') + ': ' + title, 'edit', id)}${iconBtn('dup-bug', t('common.duplicate') + ': ' + title, 'copy', id)}${iconBtn('del-bug', t('common.delete') + ': ' + title, 'trash', id, 'danger')}</span></div>
    </div></article>`;
}

const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.700 6.200.9-4.500 4.400 1.100 6.200L12 17.300 6.400 20.200l1.100-6.200L3 9.600l6.200-.9z"/></svg>';
function rateRow(k) {
  const u = S.ux[k], p = 'ux.' + k;
  return `<fieldset class="rate"><legend class="sr">${t('ux.' + k)}</legend>
    <div><h3 aria-hidden="true">${t('ux.' + k)}</h3><p class="muted small">${t('ux.' + k + '.d')}</p></div>
    <div class="stars">${[1, 2, 3, 4, 5].map(n => `<label class="${n <= u.score ? 'on' : ''}"><input type="radio" name="${domId(p)}" value="${n}" data-bind="${p}.score" data-num data-clear aria-label="${t('ux.stars', { n })}" ${u.score === n ? 'checked' : ''}>${STAR}</label>`).join('')}</div>
    <details ${u.comment ? 'open' : ''}><summary>${ic('chevron')}${t('ux.addComment')}</summary>
      <textarea rows="2" data-bind="${p}.comment" aria-label="${t('ux.comment')}: ${t('ux.' + k)}">${esc(u.comment)}</textarea></details></fieldset>`;
}

function checkRow(k) {
  const value = S.checklist[k], p = 'checklist.' + k;
  return `<fieldset class="check"><legend class="sr">${t('check.' + k)}</legend>
    <div><h3 aria-hidden="true">${t('check.' + k)}</h3><p class="muted small">${t('check.' + k + '.d')}</p></div>
    <div class="seg">${['ok', 'fail'].map(o => `<label><input type="radio" name="${domId(p)}" value="${o}" data-bind="${p}" data-clear class="tone-${o === 'ok' ? 'ok' : 'bad'}" ${value === o ? 'checked' : ''}><span>${ic(o === 'ok' ? 'check' : 'close')}${t('check.' + o)}</span></label>`).join('')}</div></fieldset>`;
}

function recRow(r, i) {
  const p = 'conclusions.recs.' + r.id, n = t('con.rec', { n: i + 1 });
  return `<div class="rec"><div class="item-head"><label class="label" for="${domId(p + '.text')}">${n}</label>${iconBtn('del-rec', t('common.delete') + ': ' + n, 'trash', `data-id="${r.id}"`, 'danger')}</div>
    <input type="text" id="${domId(p + '.text')}" data-bind="${p}.text" value="${esc(r.text)}" placeholder="${esc(t('ph.rec'))}" autocomplete="off">
    ${seg(p + '.priority', t('con.priority'), PRIORITIES, 'severity', { clear: false, dots: true })}</div>`;
}

/* --- Partial updates: fields are not redrawn, so focus is never lost --- */
function paintSave() {
  const el = $('#save');
  if (!el) return;
  el.className = 'save' + (saveFailed ? ' error-state' : dirty ? ' saving' : '');
  const min = Math.floor((Date.now() - savedAt) / 60000);
  el.textContent = saveFailed ? t('save.error') : dirty ? t('save.saving') : min < 1 ? t('save.now')
    : min < 60 ? t('save.min', { n: min }) : t('save.at', { time: new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(savedAt) });
}
function paintProgress() {
  if (view.name !== 'session' || !S) return;
  const pct = totalProgress(S);
  $$('[role=progressbar]').forEach(m => { m.setAttribute('aria-valuenow', pct); m.firstElementChild.style.width = pct + '%'; });
  $('#appTitle').textContent = S.general.appName || t('home.unnamed');
  $$('.side a').forEach(a => {
    const k = a.dataset.step, num = $('.num', a), done = stepProgress(S, k) === 1;
    if (k === view.step) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current');
    num.classList.toggle('done', done);
    num.innerHTML = done ? ic('check') : num.dataset.n;
  });
}
function paintTimer() {
  const el = $('#timer');
  if (!el || !S) return;
  const on = !!S.timer.startedAt;
  el.classList.toggle('on', on);
  el.innerHTML = iconBtn('timer', t(on ? 'timer.pause' : 'timer.start'), on ? 'pause' : 'play') +
    `<output aria-live="off" aria-label="${t('f.duration')}">${clock(elapsed(S))}</output>` +
    (!on && S.timer.ms ? iconBtn('timer-reset', t('timer.reset'), 'reset') : '');
}
function setTimer(on) {
  S.timer = { ms: elapsed(S), startedAt: on ? Date.now() : 0 };
}

/* ============================================================
   6. Bug editor
   ============================================================ */
let editing = null;   // bug open in the sheet
let untouched = '';   // initial copy of a new bug, to discard it if left unedited

function openBug(bug, isNew = false) {
  if (!S) return;
  if (!bug) {
    bug = normalize({ bugs: [{}] }).bugs[0];
    isNew = true;
  }
  if (!S.bugs.includes(bug)) S.bugs.push(bug);
  editing = bug;
  untouched = isNew ? JSON.stringify(bug) : '';
  renderBug(isNew);
  $('#bugSheet').showModal();
  if (isNew && !isSmall()) document.getElementById(domId(`bugs.${bug.id}.title`)).focus();
}

function renderBug(isNew) {
  const p = 'bugs.' + editing.id;
  $('#bugSheet .sheet-inner').innerHTML = `
  <div class="sheet-head"><h2 id="bugSheetTitle">${t(isNew ? 'bug.new' : 'bug.editTitle')}</h2>${iconBtn('close-dialog', t('common.close'), 'close')}</div>
  <div class="sheet-body">
    ${isNew ? `<div class="stack" style="gap:10px"><span class="label">${t('bug.quick')}</span><div class="chips">${BUG_TEMPLATES.map((b, i) =>
      `<button type="button" class="chip" data-action="quick-bug" data-i="${i}">${tr(b.label)}</button>`).join('')}</div></div>` : ''}
    ${field(p + '.title', t('bug.title'), { ph: t('ph.bugTitle'), required: true })}
    ${seg(p + '.severity', t('bug.severity'), SEVERITIES, 'severity', { clear: false, dots: true })}
    ${seg(p + '.frequency', t('bug.frequency'), FREQUENCIES, 'frequency', { clear: false })}
    ${field(p + '.desc', t('bug.desc'), { type: 'area' })}
    ${field(p + '.steps', t('bug.steps'), { type: 'area', ph: t('ph.bugSteps') })}
    <div class="two">${field(p + '.expected', t('bug.expected'), { type: 'area' })}${field(p + '.actual', t('bug.actual'), { type: 'area' })}</div>
    <div class="field"><span class="label">${t('bug.shots')}</span><p class="muted small">${t('bug.shotHint', { n: MAX_SHOTS })}</p><div class="shots" id="shots"></div></div>
    <div class="field"><label for="bugStatus">${t('bug.status')}</label><select id="bugStatus" data-bind="${p}.status">${STATUSES.map(x =>
      `<option value="${x}" ${editing.status === x ? 'selected' : ''}>${t('status.' + x)}</option>`).join('')}</select></div>
  </div>
  <div class="sheet-foot"><span style="margin-left:auto"></span>${btn('bug-done', t('bug.done'), 'btn-primary')}</div>`;
  paintShots();
}

function paintShots() {
  const el = $('#shots');
  if (!el || !editing) return;
  el.innerHTML = editing.shots.map((s, i) => `<div class="shot"><img src="${s.data}" alt="${t('bug.shot', { n: i + 1 })}">${iconBtn('del-shot', t('bug.shotRemove', { n: i + 1 }), 'close', `data-id="${s.id}"`)}</div>`).join('') +
    (editing.shots.length < MAX_SHOTS ? `<label class="drop">${ic('image')}${t('bug.addShot')}<input type="file" id="shotFile" accept="image/*" multiple></label>` : '');
}

const bugIsEmpty = b => !(b.title || b.desc || b.steps || b.expected || b.actual || b.shots.length);

/** On close: discards the bug if it is empty and refreshes the list. */
function finishBug() {
  if (!editing || !S) { editing = null; return; }
  const bug = editing;
  editing = null;
  if (bugIsEmpty(bug) || JSON.stringify(bug) === untouched) S.bugs = S.bugs.filter(b => b !== bug);
  touch();
  if (view.step === 'bugs') {
    renderStep();
    const again = $(`[data-action="edit-bug"][data-id="${bug.id}"]`);
    if (again) again.focus();
  }
}

/** Closes and cleans up right away: the 'close' event can arrive late, with another bug already open. */
function closeDialog(d) { d.close(); afterClose(d); }
function afterClose(d) {
  if (d.contains($('#toast'))) document.body.append($('#toast'));
  if (d.id === 'bugSheet') finishBug();
}

function applyBugTemplate(i) {
  const tpl = BUG_TEMPLATES[i];
  for (const k of ['title', 'expected', 'actual']) {
    // Keeps what the person typed; only replaces empty fields or text from another template.
    const fromTemplate = BUG_TEMPLATES.some(x => x[k].includes(editing[k]));
    if (!editing[k] || fromTemplate) editing[k] = tr(tpl[k]);
  }
  editing.severity = tpl.severity;
  const scroll = $('.sheet-body').scrollTop;
  renderBug(true);
  $('.sheet-body').scrollTop = scroll;
  $(`#bugSheet [data-action="quick-bug"][data-i="${i}"]`).focus();
  touch();
}

/** Scales the image down to 1280 px JPEG so it stays small and fits in the report. */
async function compress(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return { id: uid(), data: canvas.toDataURL('image/jpeg', 0.75), w, h };
  } finally { URL.revokeObjectURL(url); }
}

async function addShots(files) {
  const bug = editing;
  if (!bug) return;
  for (const file of files) {
    if (bug.shots.length >= MAX_SHOTS) { toast(t('bug.shotMax', { n: MAX_SHOTS })); break; }
    try { bug.shots.push(await compress(file)); } catch { toast(t('bug.shotBad')); }
  }
  touch();
  if (editing === bug) paintShots();
  else if (view.step === 'bugs') renderStep();
}

/* ============================================================
   7. Report preview and download
   ============================================================ */
function pendingItems(m) {
  const g = S.general, n = (k, c) => t('pend.' + k, { n: c });
  return [
    !g.version && ['general', t('pend.version')],
    !g.tester && ['general', t('pend.tester'), 2],
    !S.cases.length ? ['cases', t('pend.nocases')] : m.notRun && ['cases', n('cases', m.notRun)],
    S.bugs.some(b => !b.title) && ['bugs', n('bugs', S.bugs.filter(b => !b.title).length)],
    m.uxRated < UX_KEYS.length && ['ux', n('ux', UX_KEYS.length - m.uxRated)],
    m.checked < CHECK_KEYS.length && ['checklist', n('checklist', CHECK_KEYS.length - m.checked)],
    !S.conclusions.verdict && ['conclusions', t('pend.verdict'), 2]
  ].filter(Boolean);
}

const barRows = (rows, max, lab) => rows.map(r =>
  `<div class="bar" style="--lab:${lab}" title="${esc(r.label)}: ${r.text}"><span>${r.label}</span><span class="track"><i class="fill ${r.cls || ''}" style="width:${max ? r.value / max * 100 : 0}%" ${r.value ? '' : 'hidden'}></i></span><b>${r.text}</b></div>`).join('');

function openReport() {
  if (!S) return;
  if (!S.general.appName.trim()) {
    toast(t('rep.needName'));
    if (view.step !== 'general') { view.needName = true; location.hash = `#/s/${S.id}/general`; }
    else { view.group = 0; paintGroup(); showError('general.appName', t('err.appName')); }
    return;
  }
  const m = metrics(S), pending = pendingItems(m), format = prefs.get('format') || 'pdf';
  const tile = (value, label, note) => `<div class="tile"><span>${label}</span><b>${value}</b><small>${note}</small></div>`;
  const canShare = !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.pdf', { type: 'application/pdf' })] });
  $('#reportSheet .sheet-inner').innerHTML = `
  <div class="sheet-head"><h2 id="reportSheetTitle">${t('rep.title')}</h2>${iconBtn('close-dialog', t('common.close'), 'close')}</div>
  <div class="sheet-body">
    <div class="rep-id"><div><h3>${esc(S.general.appName)}</h3><p class="muted small">${esc([S.general.version && 'v' + S.general.version.replace(/^v/i, ''), fmtDate(S.general.datetime), S.general.tester].filter(Boolean).join(' · '))}</p></div>
      <span class="tag">${t('verdict.' + (S.conclusions.verdict || 'none'))}</span></div>
    <div class="tiles">
      ${tile(m.bugs, t('m.bugs'), t('m.openBugs', { n: m.openBugs }))}
      ${tile(m.passRate === null ? '–' : m.passRate + '%', t('m.passRate'), t('m.ofRun', { a: m.results.pass, b: m.run }))}
      ${tile(m.uxAvg === null ? '–' : m.uxAvg.toFixed(1), t('m.uxAvg'), t('m.ofRated', { a: m.uxRated, b: UX_KEYS.length }))}
      ${tile(m.checkRate === null ? '–' : m.checkRate + '%', t('m.check'), t('m.ofReviewed', { a: m.checked, b: CHECK_KEYS.length }))}
    </div>
    <div class="charts">
      <figure class="chart"><figcaption>${t('m.bugsBySeverity')}</figcaption>${barRows(SEVERITIES.map(k => ({ label: t('severity.' + k), value: m.sev[k], text: m.sev[k], cls: k })), Math.max(...Object.values(m.sev)), '56px')}</figure>
      <figure class="chart"><figcaption>${t('m.uxByCriterion')}</figcaption>${barRows(UX_KEYS.map(k => ({ label: t('ux.' + k), value: S.ux[k].score, text: S.ux[k].score || '–' })), 5, '140px')}</figure>
    </div>
    ${pending.length ? `<div class="pending"><h3>${t('rep.pending')}</h3><ul>${pending.map(([step, text, g]) =>
      `<li>${text}<button type="button" class="btn btn-text" data-action="goto" data-step="${step}" data-g="${g || 0}" aria-label="${t('rep.goFix')}: ${text}">${t('rep.goFix')}</button></li>`).join('')}</ul><p class="small">${t('rep.pendingNote')}</p></div>` : ''}
    <fieldset class="field"><legend>${t('rep.format')}</legend><div class="seg">${[['pdf', 'PDF'], ['xlsx', 'Excel'], ['both', t('rep.both')]].map(([v, l]) =>
      `<label><input type="radio" name="format" value="${v}" ${v === format ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
      <p class="muted small fname" id="fname"></p></fieldset>
  </div>
  <div class="sheet-foot">${canShare ? btn('share', t('rep.share'), 'btn-plain', 'share') : ''}<span style="margin-left:auto"></span>${btn('download', t('rep.download'), 'btn-primary', 'download')}</div>`;
  paintFileName();
  $('#reportSheet').showModal();
}

function paintFileName() {
  const f = $('input[name=format]:checked').value, base = fileBase(S);
  $('#fname').textContent = (f === 'both' ? ['pdf', 'xlsx'] : [f]).map(x => `${base}.${x}`).join('  ·  ');
}

function saveFile(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function runReport(mode, button) {
  const format = $('input[name=format]:checked').value, html = button.innerHTML;
  button.disabled = true; button.textContent = t('rep.working');
  try {
    try { await loadReportLibs(format); } catch (e) { console.error(e); toast(t('rep.noLibs')); return; }
    const files = [], base = fileBase(S);
    if (format !== 'xlsx') files.push(new File([buildPDF(S)], base + '.pdf', { type: 'application/pdf' }));
    if (format !== 'pdf') files.push(new File([buildXLSX(S)], base + '.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    if (mode === 'share') {
      if (!navigator.canShare({ files })) { toast(t('rep.noShare')); return; }
      await navigator.share({ files, title: base });
    } else {
      for (const f of files) { saveFile(f); await new Promise(r => setTimeout(r, 400)); }
      toast(t('rep.done'));
    }
  } catch (e) {
    if (e.name !== 'AbortError') { console.error(e); toast(t('rep.fail')); }
  } finally { button.disabled = false; button.innerHTML = html; }
}

/* ============================================================
   8. Actions
   ============================================================ */
/** Removes an item from a list and offers undo. */
function removeItem(owner, key, id, message, repaint) {
  const session = S, i = owner[key].findIndex(x => x.id === id);
  if (i < 0) return;
  const [item] = owner[key].splice(i, 1);
  touch(); repaint();
  toast(message, () => { if (S !== session) return; owner[key].splice(i, 0, item); touch(); repaint(); });
}
function duplicateItem(list, id, rename) {
  const i = list.findIndex(x => x.id === id), copy = { ...structuredClone(list[i]), id: uid() };
  if (copy[rename]) copy[rename] = t('common.copy', { name: copy[rename] });
  list.splice(i + 1, 0, copy);
  touch(); renderStep();
  return copy;
}
const focusField = path => { const el = document.getElementById(domId(path)); if (el) { el.focus(); el.scrollIntoView({ block: 'center' }); } };

function confirmDelete(name) {
  const dlg = $('#confirmSheet');
  $('.sheet-inner', dlg).innerHTML = `<h2 id="confirmTitle">${esc(t('confirm.deleteTitle', { name }))}</h2><p class="muted">${t('confirm.deleteText')}</p>
    <div class="actions">${btn('close-dialog', t('confirm.cancel'))}${btn('confirm-yes', t('common.delete'), 'btn-danger')}</div>`;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(ok => dlg.addEventListener('close', () => ok(dlg.returnValue === 'yes'), { once: true }));
}

const ACTIONS = {
  async new() {
    const s = newSession();
    await DB.put(s);
    location.hash = `#/s/${s.id}/general`;
  },
  import() { $('#importFile').click(); },
  async 'duplicate-session'(d) {
    await DB.put(asTemplate(normalize(await DB.get(d.id))));
    await renderHome(); toast(t('msg.duplicated'));
  },
  async 'export-session'(d) {
    const s = normalize(await DB.get(d.id));
    saveFile(new File([JSON.stringify({ app: 'TestLog', ...s }, null, 2)], fileBase(s) + '.json', { type: 'application/json' }));
  },
  async 'delete-session'(d) {
    const s = await DB.get(d.id);
    if (!await confirmDelete(s.general.appName || t('home.unnamed'))) return;
    await DB.remove(d.id);
    await renderHome(); toast(t('msg.deleted')); $('h1').focus();
  },
  'confirm-yes'() { $('#confirmSheet').close('yes'); },
  'close-dialog'(d, el) { closeDialog(el.closest('dialog')); },
  undo() { $('#toast').hidden = true; if (toastUndo) toastUndo(); toastUndo = null; },
  theme() {
    const next = isDark() ? 'light' : 'dark';
    prefs.set('theme', next); applyTheme(next);
  },
  timer() { setTimer(!S.timer.startedAt); touch(); paintTimer(); $('#timer button').focus(); },
  'timer-reset'() {
    const old = S.timer, session = S;
    S.timer = { ms: 0, startedAt: 0 }; touch(); paintTimer(); $('#timer button').focus();
    toast(t('timer.resetDone'), () => { if (S === session) { S.timer = old; touch(); paintTimer(); } });
  },
  prev() { move(-1); },
  next() { move(1); },
  report: openReport,
  goto(d) {
    closeDialog($('#reportSheet'));
    view.nextGroup = +d.g;
    if (view.step === d.step) { view.group = view.nextGroup; renderStep(true); } else location.hash = `#/s/${S.id}/${d.step}`;
  },
  download(d, el) { runReport('download', el); },
  share(d, el) { runReport('share', el); },

  'add-case'() {
    const c = normalize({ cases: [{}] }).cases[0];
    S.cases.push(c); touch(); renderStep(); focusField(`cases.${c.id}.name`);
  },
  'quick-case'(d) {
    const c = normalize({ cases: [{ name: tr(CASE_TEMPLATES[d.i]) }] }).cases[0];
    S.cases.push(c); touch(); renderStep();
    const radio = $(`input[name="${domId(`cases.${c.id}.result`)}"]`);
    radio.focus({ preventScroll: true }); radio.closest('.item').classList.add('new');
  },
  'dup-case'(d) { focusField(`cases.${duplicateItem(S.cases, d.id, 'name').id}.name`); },
  'del-case'(d) { removeItem(S, 'cases', d.id, t('msg.caseDeleted'), renderStep); },
  'case-bug'(d) { const c = S.cases.find(x => x.id === d.id); openBug(normalize({ bugs: [{ title: c.name ? c.name + ': ' : '', severity: 'high', actual: c.notes }] }).bugs[0], true); },

  'add-bug'() { openBug(); },
  'edit-bug'(d) { openBug(S.bugs.find(b => b.id === d.id)); },
  'dup-bug'(d) { duplicateItem(S.bugs, d.id, 'title'); },
  'del-bug'(d) { removeItem(S, 'bugs', d.id, t('msg.bugDeleted'), () => { if (view.step === 'bugs') renderStep(); }); },
  'quick-bug'(d) { applyBugTemplate(+d.i); },
  'del-shot'(d) { removeItem(editing, 'shots', d.id, t('msg.shotDeleted'), paintShots); },
  'bug-done'() {
    if (editing && !editing.title.trim() && !bugIsEmpty(editing)) { showError(`bugs.${editing.id}.title`, t('err.bugTitle')); return; }
    closeDialog($('#bugSheet'));
  },

  'add-rec'() {
    const r = { id: uid(), text: '', priority: 'medium' };
    S.conclusions.recs.push(r); touch(); renderStep(); focusField(`conclusions.recs.${r.id}.text`);
  },
  'del-rec'(d) { removeItem(S.conclusions, 'recs', d.id, t('msg.recDeleted'), () => { if (view.step === 'conclusions') renderStep(); }); }
};

document.addEventListener('click', e => {
  const radio = e.target.closest('input[type=radio][data-clear]');
  if (radio && S && String(getPath(radio.dataset.bind)) === radio.value) {
    // Already checked: uncheck it.
    radio.checked = false;
    applyInput(radio, radio.dataset.num !== undefined ? 0 : '');
    return;
  }
  const el = e.target.closest('[data-action]');
  if (el && ACTIONS[el.dataset.action]) ACTIONS[el.dataset.action](el.dataset, el);
});

document.addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.bind && S) applyInput(el, el.dataset.num !== undefined ? +el.value : el.value);
});

function applyInput(el, value) {
  const path = el.dataset.bind;
  setPath(path, value);
  if (path === 'general.tester') prefs.set('tester', value);
  if (el.required && value.trim()) showError(path, '');
  if (el.closest('.stars')) $$('label', el.closest('.stars')).forEach((l, i) => l.classList.toggle('on', i < value));
  if (/^cases\..+\.result$/.test(path)) $(`[data-tobug="${path.split('.')[1]}"]`).hidden = value !== 'fail';
  touch();
}

document.addEventListener('change', async e => {
  const el = e.target;
  if (el.id === 'lang') { prefs.set('lang', el.value); setLang(el.value); await renderHome(); $('#lang').focus(); }
  if (el.name === 'format') { prefs.set('format', el.value); paintFileName(); }
  if (el.id === 'shotFile') addShots([...el.files]);
  if (el.id === 'importFile') {
    const file = el.files[0];
    el.value = '';
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      if (!raw || typeof raw.general !== 'object' || !raw.general || !Array.isArray(raw.bugs)) throw new Error('format');
      const s = normalize({ ...raw, id: uid(), updatedAt: Date.now() }); // new id: never overwrites an existing session
      if (s.timer.startedAt) s.timer.startedAt = 0;
      await DB.put(s);
      await renderHome(); toast(t('msg.imported'));
    } catch { toast(t('msg.importBad')); }
  }
});

document.addEventListener('paste', e => {
  if (!editing || !$('#bugSheet').open) return;
  const files = [...e.clipboardData.files].filter(f => f.type.startsWith('image/'));
  if (files.length) { e.preventDefault(); addShots(files); }
});
for (const type of ['dragover', 'dragleave', 'drop']) {
  document.addEventListener(type, e => {
    const zone = e.target.closest && e.target.closest('.drop');
    if (zone) zone.classList.toggle('over', type === 'dragover');
  });
}

document.addEventListener('keydown', e => {
  if (!e.altKey || !S || $('dialog[open]')) return;
  if (e.code === 'KeyN') { e.preventDefault(); openBug(); }
  if (e.code === 'KeyG') { e.preventDefault(); openReport(); }
});

$$('dialog').forEach(d => {
  d.addEventListener('close', () => { if (!d.open) afterClose(d); }); // Esc key or back gesture
  // Tapping the backdrop closes the sheet.
  d.addEventListener('pointerdown', e => {
    const r = d.getBoundingClientRect();
    if (e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) closeDialog(d);
  });
});
$('#skip').addEventListener('click', e => { e.preventDefault(); const h = $('h1'); if (h) h.focus(); });

/* ============================================================
   9. Routing, theme, language and startup
   ============================================================ */
/** Leaves the open session, saving first. */
async function leave() {
  if (!S) return;
  if (S.timer.startedAt) { setTimer(false); dirty = true; }
  await flush();
  S = null;
}

async function route(first) {
  $$('dialog[open]').forEach(closeDialog);
  const m = location.hash.match(/^#\/s\/([\w-]+)\/(\w+)$/);
  if (!m || !STEPS.includes(m[2])) {
    await leave(); await renderHome();
    if (first !== true) $('h1').focus();
    return;
  }
  const same = S && S.id === m[1] && view.name === 'session';
  if (!same) {
    await leave();
    const raw = await DB.get(m[1]);
    if (!raw) { toast(t('msg.notFound')); location.replace('#/'); return; }
    S = normalize(raw);
    savedAt = S.updatedAt; dirty = false; saveFailed = false;
    if (channel) channel.postMessage({ id: S.id, tab: TAB });
  }
  view.step = m[2];
  view.group = view.nextGroup || 0; view.nextGroup = 0;
  if (same) renderStep(true); else renderSession();
  scrollTo(0, 0);
  if (view.needName) { view.needName = false; showError('general.appName', t('err.appName')); }
  else if (first !== true) $('h1').focus({ preventScroll: true });
}

// Stops two tabs from editing the same session and overwriting each other.
const TAB = uid();
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('testlog') : null;
if (channel) channel.onmessage = e => {
  if (S && e.data.id === S.id && e.data.tab !== TAB) {
    clearTimeout(saveTimer); dirty = false; S = null; editing = null;
    location.hash = '#/'; toast(t('msg.otherTab'));
  }
};

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('meta[name=theme-color]').content = theme === 'dark' ? '#10131a' : '#f5f6f9';
  const b = $('.theme-btn');
  if (b) b.outerHTML = themeBtn();
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
  if (!prefs.get('theme')) applyTheme(e.matches ? 'dark' : 'light');
});
matchMedia('(max-width: 640px)').addEventListener('change', () => { if (view.name === 'session' && S) paintGroup(); });

function setLang(code) {
  lang = LANGS.includes(code) ? code : 'en';
  document.documentElement.lang = lang;
  $('#skip').textContent = t('nav.skip');
}

// When the tab is hidden or closed: immediate emergency copy plus a full save.
document.addEventListener('visibilitychange', () => { if (document.hidden) { saveRecovery(); flush(); } });
addEventListener('pagehide', () => { saveRecovery(); flush(); });
addEventListener('hashchange', route);
setInterval(() => {
  if (!S || view.name !== 'session') return;
  if (S.timer.startedAt) { const out = $('#timer output'); if (out) out.textContent = clock(elapsed(S)); }
  if (!dirty) paintSave();
}, 1000);

(async function start() {
  setLang(prefs.get('lang') || 'en'); // English by default; Spanish is available in the language picker
  applyTheme(document.documentElement.dataset.theme);
  await DB.open();
  await restoreRecovery();
  await route(true);
  if (DB.memory) toast(t('msg.noStorage'));
  // Ask the browser not to evict the data when storage runs low.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    try {
      await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      if (!prefs.get('offline')) { prefs.set('offline', '1'); toast(t('msg.offlineReady')); }
    } catch (e) { console.error(e); }
  }
  // Preload the libraries so the first report is instant.
  loadReportLibs('both').catch(() => {});
})();
