import { firebaseConfig } from './config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, onAuthStateChanged, signOut, connectAuthEmulator }
  from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getFirestore, doc, collection, getDoc, getDocs, setDoc, updateDoc, addDoc, deleteDoc, onSnapshot, query, where,
  orderBy, limit, serverTimestamp, writeBatch, deleteField, connectFirestoreEmulator }
  from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const DOMAIN = 'geniuspremium.com';
const EMU = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('emu');
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
if (EMU) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  // local testing only: sign in as a made-up account on the emulator
  window.__emu = { db, doc, getDoc, updateDoc, setDoc };
  window.__emuSignIn =(email, name) => signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true, name })));
}

const TIERS = [
  { n: 1, label: 'Everyone on the event' },
  { n: 2, label: 'Team leads and above' },
  { n: 3, label: 'Main organisers and owners only' },
];
const ROLE_LABEL = { organiser: 'Main organiser', lead: 'Team lead', helper: 'Helper' };
const ROLE_RANK = { organiser: 3, lead: 2, helper: 1 };
const EVENT_TYPES = ['GLA event', 'GSL function', 'EC function', 'GI function'];
const CITIES = ['Johannesburg', 'Cape Town'];
const DEFAULT_LIBRARY = [
  ['Food', 'review'], ['Drinks and snacks', 'review'], ['Decor', 'review'], ['Helpers (GIs)', 'none'],
  ['Security', 'none'], ['Venue', 'review'], ['Photography', 'none'], ['Music and entertainment', 'none'], ['Transport', 'none'],
];
const FREQ = { daily: 'Every day', weekdays: 'Every weekday', twice: 'Twice a week (Mon and Thu)', weekly: 'Once a week (Monday)', off: 'Never' };
const AUDIENCE = { owner: ['Owners (Bronwyn)', 'Full update on this event'], organiser: ['Main organiser', 'Full update on this event'], delegate: ['Team leads and helpers', 'A reminder of their own open tasks only'] };
const APPROVAL = {
  draft: ['Not sent yet', ''], pending: ['Waiting for approval', 'warn'],
  approved: ['Approved', 'good'], changes: ['Changes requested', 'bad'],
};

const S = {
  ready: false, user: null, me: null, authError: '', users: {}, library: [], events: [],
  route: { page: 'list' }, tab: 'overview', showArchived: false,
  ev: null, evId: null, evMissing: false, secure: {}, cats: {}, evActivity: [],
};
let globalUnsubs = [], evUnsubs = [], secUnsubs = {}, catUnsubs = {}, progUnsubs = {};
const PROG = {}, PROG_READY = {}; // task counts per event, so the Events page can show progress without loading every task

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const me = () => S.user?.email;
const snapData = (d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const toDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDate = (s) => s ? toDate(s).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
const fmtLong = (s) => s ? toDate(s).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : 'Date not set';
const daysTo = (s) => Math.round((toDate(s) - toDate(today())) / 864e5);
const money = (n) => (n === '' || n == null || isNaN(n)) ? '' : 'R' + Number(n).toLocaleString('en-ZA');
const range = (a, b) => (a == null && b == null) ? 'Not set' : (a != null && b != null && a !== b) ? `${money(a)} to ${money(b)}` : money(b ?? a);
const numOrNull = (v) => (v === '' || v == null) ? null : Number(v);
function fmtWhen(ts) {
  const d = ts?.toDate ? ts.toDate() : null; if (!d) return '';
  const time = d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
  const day = d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${day} ${time}`;
}
function nm(email) {
  if (!email) return 'Nobody yet';
  const u = S.users[email]; if (u?.name) return u.name;
  return email.split('@')[0].split(/[._]/).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
}
function normEmail(v) {
  v = (v || '').trim().toLowerCase(); if (!v) return null;
  const hit = Object.entries(S.users).find(([, u]) => (u.name || '').toLowerCase() === v);
  if (hit) return hit[0];
  if (!v.includes('@')) v = v.replace(/\s+/g, '.') + '@' + DOMAIN;
  return /^[a-z0-9._-]+@geniuspremium\.com$/.test(v) ? v : null;
}
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3200); }
async function run(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); }
  catch (e) { console.error(e); toast(e.code === 'permission-denied' ? 'You do not have permission to do that.' : 'That did not save. Check your connection and try again.'); }
}

/* ---------- small UI pieces ---------- */
const info = (t) => `<button type="button" class="i" data-act="info" data-info="${esc(t)}" aria-label="More information">i</button>`;
const wordmark = (cls = '') => `<span class="wm ${cls}"><b>GENIUS<i>.</i></b><small>PREMIUM TUITION</small></span>`;
const calmMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function showWelcome() {
  document.querySelector('.welcome')?.remove();
  const first = (S.user.name || nm(me())).split(' ')[0], hits = [3, 9, 12, 18, 23];
  const w = document.createElement('div'); w.className = 'welcome'; w.setAttribute('role', 'status');
  const cells = Array.from({ length: 28 }, (_, n) => `<i ${hits.includes(n) ? 'class="hit"' : ''} style="--n:${n};--k:${Math.max(0, hits.indexOf(n))}"></i>`).join('');
  w.innerHTML = `<div class="w-mid"><div class="w-grid" aria-hidden="true">${cells}</div><div class="w-hi">Welcome, <span>${esc(first)}</span></div>${wordmark()}</div>`;
  document.body.append(w);
  const close = () => { w.classList.add('out'); setTimeout(() => w.remove(), 380); };
  w.addEventListener('click', close); setTimeout(close, calmMotion() ? 1200 : 2200);
}
function showInfo(el) {
  const open = document.querySelector('.pop'), same = open && open._for === el; open?.remove(); if (same) return;
  const p = document.createElement('div'); p.className = 'pop'; p.setAttribute('role', 'tooltip'); p.textContent = el.dataset.info; p._for = el;
  (el.closest('dialog') || document.body).append(p);
  if (p.showPopover) { p.setAttribute('popover', 'manual'); p.showPopover(); }
  const r = el.getBoundingClientRect(), w = p.offsetWidth, h = p.offsetHeight;
  const left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 12)); let top = r.bottom + 8, below = true;
  if (top + h > innerHeight - 12) { top = r.top - h - 8; below = false; }
  p.style.left = left + 'px'; p.style.top = top + 'px'; p.style.transformOrigin = `${r.left + r.width / 2 - left}px ${below ? 'top' : 'bottom'}`;
}
window.addEventListener('scroll', () => document.querySelector('.pop')?.remove(), { passive: true });

/* ---------- permissions (mirrors firestore.rules) ---------- */
const isAdmin = () => S.me?.role === 'admin';
const canCreate = () => isAdmin() || S.me?.role === 'creator';
const tier = (ev = S.ev) => isAdmin() ? 4 : (ROLE_RANK[ev?.roles?.[me()]] || 0);
const manages = (ev = S.ev) => tier(ev) >= 3;
function seesSection(key) {
  const p = S.ev?.sections?.[key]; if (!p) return manages();
  return manages() || (tier() >= 1 && tier() >= p.minTier) || (p.allow || []).includes(me());
}
function seesCat(catId) {
  const c = S.ev?.cats?.[catId]; if (!c) return false;
  return manages() || c.lead === me() || (c.team || []).includes(me()) || (tier() >= 1 && tier() >= c.minTier) || (c.allow || []).includes(me());
}
const leads = (catId) => manages() || S.ev?.cats?.[catId]?.lead === me();
const seesCatBudget = (catId) => leads(catId) || seesSection('budget');
const catsSorted = () => Object.entries(S.ev?.cats || {}).map(([id, c]) => ({ id, ...c })).sort((a, b) => (a.order || 0) - (b.order || 0));

/* ---------- auth ---------- */
onAuthStateChanged(auth, async (u) => {
  stopAll();
  if (!u) { S.user = null; S.me = null; S.ready = true; render(); return; }
  const email = (u.email || '').toLowerCase();
  if (!email.endsWith('@' + DOMAIN)) {
    S.authError = `${email} is not a Genius Premium account. Sign in with your @${DOMAIN} address.`;
    await signOut(auth); return;
  }
  S.authError = '';
  S.user = { email, name: u.displayName || '', photo: u.photoURL || '' };
  try { // a cold connection can fail the first read, so try a few times before giving up
    for (let i = 0; ; i++) { try { await ensureUserDoc(); break; } catch (e) { if (i >= 2) throw e; await new Promise((r) => setTimeout(r, 1200)); } }
  } catch (e) { console.error(e); S.authError = 'Could not load your profile. Try again.'; await signOut(auth); return; }
  startGlobal(); S.ready = true; onRoute(); showWelcome();
});
async function ensureUserDoc() {
  const ref = doc(db, 'users', me()); const base = { name: S.user.name, photo: S.user.photo, lastSeen: serverTimestamp(), online: true };
  const snap = await getDoc(ref);
  if (snap.exists()) { await updateDoc(ref, base); S.me = { ...snap.data(), ...base }; return; }
  try { // the very first person to sign in becomes the owner
    const b = writeBatch(db);
    b.set(doc(db, 'config', 'bootstrap'), { by: me(), at: serverTimestamp() });
    b.set(ref, { ...base, role: 'admin' }); await b.commit(); S.me = { ...base, role: 'admin' };
  } catch { await setDoc(ref, { ...base, role: 'member' }); S.me = { ...base, role: 'member' }; }
}
const ONLINE_MS = 200000;
let beatTimer = null;
function beat(on = !document.hidden) {
  if (!S.user) return;
  updateDoc(doc(db, 'users', me()), { online: on, lastSeen: serverTimestamp() }).catch(() => {});
}
document.addEventListener('visibilitychange', () => beat());
window.addEventListener('pagehide', () => beat(false));
function onlineNow() {
  const now = Date.now();
  return Object.entries(S.users).filter(([e, u]) => e === me() || (u.online && u.lastSeen?.toMillis && now - u.lastSeen.toMillis() < ONLINE_MS))
    .map(([e]) => e).sort((a, b) => (b === me()) - (a === me()) || nm(a).localeCompare(nm(b)));
}
function avatar(e) {
  const u = S.users[e] || {}, initials = nm(e).split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return `<span class="av">${u.photo ? `<img src="${esc(u.photo)}" alt="" referrerpolicy="no-referrer">` : esc(initials)}</span>`;
}
function onlineHtml() {
  const on = onlineNow(); if (!on.length) return '';
  const names = on.map((e) => nm(e) + (e === me() ? ' (you)' : '')).join('\n');
  return `<button type="button" class="online" data-act="info" data-info="${esc('Online now\n' + names)}" aria-label="${on.length} online now">${on.slice(0, 4).map(avatar).join('')}${on.length > 4 ? `<span class="av more">+${on.length - 4}</span>` : ''}<span class="on-count"><i></i>${on.length} online</span></button>`;
}
function stopAll() { globalUnsubs.forEach((f) => f()); globalUnsubs = []; Object.values(progUnsubs).forEach((f) => f()); progUnsubs = {}; clearInterval(beatTimer); closeEvent(); }
function startGlobal() {
  clearInterval(beatTimer); beatTimer = setInterval(() => { if (!document.hidden) beat(true); render(); }, 75000);
  globalUnsubs.push(onSnapshot(collection(db, 'users'), (s) => {
    S.users = {}; s.forEach((d) => { S.users[d.id] = d.data(); });
    if (S.users[me()]) S.me = S.users[me()];
    $('#people-list').innerHTML = Object.entries(S.users).map(([e, u]) => `<option value="${esc(e)}">${esc(u.name || '')}</option>`).join('');
    render();
  }));
  globalUnsubs.push(onSnapshot(collection(db, 'library'), (s) => {
    S.library = s.docs.map(snapData).sort((a, b) => a.name.localeCompare(b.name));
    if (s.empty && isAdmin() && !s.metadata.fromCache) DEFAULT_LIBRARY.forEach(([name, approvalMode]) => addDoc(collection(db, 'library'), { name, approvalMode }));
    render();
  }));
  subscribeEvents();
}
let eventsAsAdmin = null;
function subscribeEvents() {
  if (eventsAsAdmin === isAdmin() && S._evListUnsub) return;
  S._evListUnsub?.(); eventsAsAdmin = isAdmin();
  const q = isAdmin() ? collection(db, 'events') : query(collection(db, 'events'), where('memberEmails', 'array-contains', me()));
  S._evListUnsub = onSnapshot(q, (s) => { S.events = s.docs.map(snapData); syncProgress(); render(); }, (e) => console.warn('events', e.code));
  globalUnsubs.push(() => { S._evListUnsub?.(); S._evListUnsub = null; });
}

/* ---------- task counts ---------- */
function syncProgress() {
  const ids = new Set(S.events.map((e) => e.id)); if (S.evId && S.ev) ids.add(S.evId);
  for (const id of Object.keys(progUnsubs)) if (!ids.has(id)) { progUnsubs[id](); delete progUnsubs[id]; }
  for (const id of ids) if (!progUnsubs[id]) progUnsubs[id] = onSnapshot(doc(db, 'events', id, 'meta', 'progress'), (d) => {
    PROG[id] = d.exists() ? d.data() : {}; PROG_READY[id] = true;
    if (id === S.evId) Object.keys(S.cats).forEach(reconcile);
    render();
  }, () => {});
}
// Whoever has a team open keeps its count honest: if the stored count differs from the real tasks, correct it.
function reconcile(catId) {
  const id = S.evId, st = S.cats[catId]; if (!id || !st || !st.tasksReady || !PROG_READY[id]) return;
  const total = st.tasks.length, done = st.tasks.filter((t) => t.status === 'done').length;
  const cur = PROG[id]?.cats?.[catId] || { done: 0, total: 0 };
  if (cur.done === done && cur.total === total) return;
  setDoc(doc(db, 'events', id, 'meta', 'progress'), { cats: { [catId]: { done, total } } }, { merge: true }).catch(() => {});
}
function eventProgress(e) {
  const pr = PROG[e.id]?.cats || {}; let done = 0, total = 0;
  for (const k of Object.keys(e.cats || {})) { done += pr[k]?.done || 0; total += pr[k]?.total || 0; }
  return { done, total, pct: total ? Math.round(done / total * 100) : 0 };
}
function progressHtml(e) {
  const p = eventProgress(e);
  return `<div><div class="bar-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p.pct}" aria-label="Tasks done"><div class="bar-fill" style="width:${p.pct}%"></div></div>
    <div class="small muted row between" style="margin-top:6px"><span>${p.total ? `${p.done} of ${p.total} tasks done` : 'No tasks yet'}</span>${p.total ? `<span class="num">${p.pct}%</span>` : ''}</div></div>`;
}

/* ---------- routing + event subscriptions ---------- */
window.addEventListener('hashchange', onRoute);
function onRoute() {
  const p = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (p[0] === 'e' && p[1]) S.route = { page: p[2] === 'c' && p[3] ? 'cat' : 'event', evId: p[1], catId: p[3] };
  else if (p[0] === 'people') S.route = { page: 'people' };
  else S.route = { page: 'list' };
  if (S.user) { if (S.route.evId) openEvent(S.route.evId); else closeEvent(); }
  window.scrollTo(0, 0); render();
}
function closeEvent() {
  evUnsubs.forEach((f) => f()); evUnsubs = [];
  Object.values(secUnsubs).forEach((f) => f()); secUnsubs = {};
  Object.values(catUnsubs).forEach((a) => a.forEach((f) => f())); catUnsubs = {};
  Object.assign(S, { ev: null, evId: null, evMissing: false, secure: {}, cats: {}, evActivity: [] });
}
function openEvent(id) {
  if (S.evId === id) return;
  closeEvent(); S.evId = id; S.tab = 'overview';
  evUnsubs.push(onSnapshot(doc(db, 'events', id), (d) => {
    if (!d.exists()) { S.ev = null; S.evMissing = true; render(); return; }
    S.ev = snapData(d); S.evMissing = false; syncSubs(); render();
  }, () => { S.ev = null; S.evMissing = true; render(); }));
  evUnsubs.push(onSnapshot(query(collection(db, 'events', id, 'activity'), orderBy('at', 'desc'), limit(60)),
    (s) => { S.evActivity = s.docs.map(snapData); render(); }, () => {}));
}
function syncSubs() {
  const id = S.evId;
  for (const key of ['theme', 'budget']) {
    const can = seesSection(key);
    if (can && !secUnsubs[key]) secUnsubs[key] = onSnapshot(doc(db, 'events', id, 'secure', key),
      (d) => { S.secure[key] = d.exists() ? d.data() : {}; render(); }, () => {});
    if (!can && secUnsubs[key]) { secUnsubs[key](); delete secUnsubs[key]; delete S.secure[key]; }
  }
  for (const catId of Object.keys(catUnsubs)) if (!seesCat(catId)) { catUnsubs[catId].forEach((f) => f()); delete catUnsubs[catId]; delete S.cats[catId]; }
  for (const catId of Object.keys(S.ev.cats || {})) {
    if (!seesCat(catId) || catUnsubs[catId]) continue;
    const base = ['events', id, 'cats', catId]; const st = S.cats[catId] = { doc: {}, budget: null, tasks: [], items: [], comments: [], activity: [] };
    const sub = (key, q) => onSnapshot(q, (s) => { st[key] = s.docs.map(snapData);
      if (key === 'tasks' && !s.metadata.fromCache && !s.metadata.hasPendingWrites) { st.tasksReady = true; reconcile(catId); }
      render(); }, () => {});
    catUnsubs[catId] = [
      onSnapshot(doc(db, ...base), (d) => { st.doc = d.exists() ? d.data({ serverTimestamps: 'estimate' }) : {}; render(); }, () => {}),
      sub('tasks', query(collection(db, ...base, 'tasks'), orderBy('createdAt'))),
      sub('items', query(collection(db, ...base, 'items'), orderBy('createdAt'))),
      sub('comments', query(collection(db, ...base, 'comments'), orderBy('at'))),
      sub('activity', query(collection(db, ...base, 'activity'), orderBy('at', 'desc'), limit(40))),
    ];
    if (seesCatBudget(catId)) catUnsubs[catId].push(onSnapshot(doc(db, ...base, 'private', 'budget'),
      (d) => { st.budget = d.exists() ? d.data() : {}; render(); }, () => {}));
  }
}
const evRef = () => doc(db, 'events', S.evId);
const catRef = (catId, ...more) => doc(db, 'events', S.evId, 'cats', catId, ...more);
const catCol = (catId, name) => collection(db, 'events', S.evId, 'cats', catId, name);
function log(catId, text) {
  const col = catId ? catCol(catId, 'activity') : collection(db, 'events', S.evId, 'activity');
  return addDoc(col, { at: serverTimestamp(), by: me(), text }).catch((e) => console.warn('log', e.code));
}

/* ---------- rendering ---------- */
let renderQueued = false;
function render() { if (renderQueued) return; renderQueued = true; setTimeout(() => { renderQueued = false; paint(); }, 20); }
function paint() {
  const root = $('#app');
  const keep = {}; root.querySelectorAll('[data-keep]').forEach((el) => { keep[el.id] = el.value; });
  const act = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : null;
  root.innerHTML = view();
  for (const [id, v] of Object.entries(keep)) { const el = document.getElementById(id); if (el) el.value = v; }
  if (act) { const el = document.getElementById(act); if (el) { el.focus(); if (el.setSelectionRange && el.type === 'text') el.setSelectionRange(el.value.length, el.value.length); } }
}
function view() {
  if (!S.ready) return '<div class="boot">Loading…</div>';
  if (!S.user) return signInView();
  let body;
  if (S.route.page === 'people') body = peopleAdminView();
  else if (S.route.page === 'list') body = listView();
  else if (S.evMissing) body = `<div class="card"><h2>This event is not available</h2><p class="muted">It may have been removed, or you have not been added to it yet. Ask the main organiser to add you.</p><div><a class="btn" href="#/">Back to events</a></div></div>`;
  else if (!S.ev) body = '<div class="boot">Loading event…</div>';
  else body = S.route.page === 'cat' ? catView(S.route.catId) : eventView();
  return `<header class="bar"><div class="bar-in">
    <a href="#/" class="wm-link" aria-label="Genius Premium Tuition, all events" style="text-decoration:none">${wordmark()}</a><span class="product">Event Planner</span><span class="spacer"></span>${onlineHtml()}
    ${isAdmin() ? '<a class="btn ghost small" href="#/people">People</a>' : ''}
    <span class="who"><span class="who-name">${esc(nm(me()))}</span></span>
    <button class="btn ghost small" data-act="signOut">Sign out</button></div></header>
  <main class="wrap">${body}</main>`;
}
function signInView() {
  return `<div class="signin"><div class="signin-card">${wordmark('big')}
    <span class="label">Event Planner</span>
    ${S.authError ? `<div class="err">${esc(S.authError)}</div>` : ''}
    <button class="btn primary big" data-act="signIn">Sign in with your Genius Google account</button></div></div>`;
}

function listView() {
  const sorted = [...S.events].sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  const active = sorted.filter((e) => e.status !== 'archived'), archived = sorted.filter((e) => e.status === 'archived').reverse();
  const card = (e) => {
    const d = e.date ? daysTo(e.date) : null;
    const when = d == null ? '' : d > 1 ? `in ${d} days` : d === 1 ? 'tomorrow' : d === 0 ? 'today' : `${-d} days ago`;
    const role = isAdmin() ? 'Owner' : ROLE_LABEL[e.roles?.[me()]] || 'Viewer';
    const n = Object.keys(e.cats || {}).length, p = Object.keys(e.roles || {}).length;
    return `<a class="card ev-card" href="#/e/${e.id}"><div class="row between"><span class="ev-when">${esc(e.date ? fmtDate(e.date) : 'Date not set')}</span><span class="small muted">${esc(when)}</span></div>
      <div><h3>${esc(e.name)}</h3><div class="ev-sub">${esc([e.type, e.city].filter(Boolean).join(' · '))}</div></div>
      ${progressHtml(e)}
      <div class="pills"><span class="pill gold">${role}</span><span class="pill">${n} team${n === 1 ? '' : 's'}</span><span class="pill">${p} ${p === 1 ? 'person' : 'people'}</span></div></a>`;
  };
  return `<div class="row between"><h1 class="large">Events</h1>${canCreate() ? '<button class="btn dashed" data-act="eventDialog">+ New Event</button>' : ''}</div>
    ${active.length ? `<div class="grid">${active.map(card).join('')}</div>` : `<div class="card empty-card"><p class="empty row">No events yet ${info(canCreate() ? 'Start one with New Event.' : 'When an organiser adds you to an event, it will show here.')}</p></div>`}
    ${archived.length ? `<div><button class="btn" data-act="toggleArchived">${S.showArchived ? 'Hide' : 'Show'} past events (${archived.length})</button></div>${S.showArchived ? `<div class="grid past">${archived.map(card).join('')}</div>` : ''}` : ''}`;
}

/* ----- event page ----- */
function allTasks() {
  const out = [];
  for (const c of catsSorted()) for (const t of (S.cats[c.id]?.tasks || [])) out.push({ ...t, catId: c.id, catName: c.name });
  return out;
}
const isOverdue = (t) => t.due && t.status !== 'done' && t.due < today();
function eventHead() {
  const e = S.ev; const orgs = Object.entries(e.roles || {}).filter(([, r]) => r === 'organiser').map(([em]) => nm(em));
  const d = e.date ? daysTo(e.date) : null;
  const count = d == null ? '' : d > 1 ? `${d} days to go` : d === 1 ? 'Tomorrow' : d === 0 ? 'Today' : 'Past';
  return `<a class="back" href="#/">‹ Events</a>
  <div class="hero"><div><h1>${esc(e.name)}</h1>
      <div class="hero-meta">${esc([e.type, [e.venue, e.city].filter(Boolean).join(', ')].filter(Boolean).join(' · '))}</div>
      <div class="hero-meta">Main organiser: ${esc(orgs.join(', ') || 'not set')}</div></div>
    <div class="hero-side"><div><div class="hero-meta" style="margin:0">${esc(fmtLong(e.date))}</div>${count ? `<div class="count">${count}</div>` : ''}</div>
      <div class="row">${e.status === 'archived' ? '<span class="pill">Archived</span>' : ''}${manages() ? `<button class="btn small" data-act="eventDialog" data-edit="1">Edit</button><button class="btn small" data-act="archive">${e.status === 'archived' ? 'Reopen' : 'Archive'}</button>` : ''}</div></div></div>`;
}
function eventView() {
  const tabs = [['overview', 'Overview'], ['mine', 'My Tasks'], ['timeline', 'Timeline'], ['activity', 'Activity']];
  if (manages()) tabs.push(['access', 'People']);
  const body = { overview: overviewTab, mine: mineTab, timeline: timelineTab, activity: activityTab, access: accessTab }[S.tab] || overviewTab;
  return `${eventHead()}<nav class="seg" aria-label="Sections">${tabs.map(([k, l]) => `<a href="#" data-act="tab" data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${l}</a>`).join('')}</nav>${body()}`;
}
function attentionCards() {
  const out = [];
  for (const c of catsSorted()) {
    const st = S.cats[c.id]; if (!st) continue;
    if (manages() && st.doc.approval?.status === 'pending') {
      const items = st.items.filter((i) => i.state !== 'removed');
      out.push(`<div class="card attention"><div class="row between"><h3>${esc(c.name)}: ${esc(nm(st.doc.approval.by))} is waiting for your go-ahead</h3><a class="small" href="#/e/${S.evId}/c/${c.id}">Open</a></div>
        ${items.length ? `<ul class="list">${items.map((i) => `<li><div class="grow"><div class="t-title">${esc(i.name)}</div>${i.detail ? `<div class="t-meta">${esc(i.detail)}</div>` : ''}</div><span class="num small">${money(i.cost)}</span></li>`).join('')}</ul>` : ''}
        <div class="row"><button class="btn good" data-act="approve" data-cat="${c.id}">Approve</button><button class="btn" data-act="requestChanges" data-cat="${c.id}">Ask for changes</button></div></div>`);
    }
    if (c.lead === me() && st.doc.leadAck?.email !== me())
      out.push(`<div class="card attention"><h3>You are leading ${esc(c.name)} ${info('Confirm so the organiser knows you have it.')}</h3><div><button class="btn primary" data-act="ackLead" data-cat="${c.id}">Yes, I have this</button></div></div>`);
    if (c.lead === me() && st.doc.approval?.status === 'changes')
      out.push(`<div class="card attention"><div class="row between"><h3>${esc(c.name)}: changes requested</h3><a class="small" href="#/e/${S.evId}/c/${c.id}">Open</a></div><p class="pre">${esc(st.doc.approval.note || '')}</p></div>`);
  }
  const mineNew = allTasks().filter((t) => t.owner === me() && !t.ack && t.status !== 'done');
  if (mineNew.length) out.push(`<div class="card attention"><h3>New tasks for you ${info('Confirm each one so the organiser knows it is clear.')}</h3><ul class="list">${mineNew.map((t) => taskRow(t, true)).join('')}</ul></div>`);
  return out.join('');
}
function overviewTab() {
  const e = S.ev, tasks = allTasks(), over = tasks.filter(isOverdue);
  const theme = seesSection('theme')
    ? `<div class="card"><div class="row between"><span class="label">Theme</span>${manages() ? '<button class="btn small ghost" data-act="themeDialog">Edit</button>' : ''}</div>
       <p class="pre">${S.secure.theme?.text ? esc(S.secure.theme.text) : '<span class="muted">No theme has been set yet.</span>'}</p>${visLine(e.sections?.theme)}</div>`
    : `<div class="card locked"><span class="label">Theme</span><div class="row"><span class="pill">Restricted</span>${info('You have not been given access to the theme.')}</div></div>`;
  let budget;
  if (seesSection('budget')) {
    let lo = 0, hi = 0, act = 0, any = false;
    for (const c of catsSorted()) { const b = S.cats[c.id]?.budget; if (!b) continue; act += b.actual || 0; if (b.min == null && b.max == null) continue; any = true; lo += b.min ?? b.max; hi += b.max ?? b.min; }
    const ob = S.secure.budget || {};
    budget = `<div class="card"><div class="row between"><span class="label">Budget</span>${manages() ? '<button class="btn small ghost" data-act="budgetDialog">Edit</button>' : ''}</div>
      <div class="kv"><span>Overall budget</span><b class="num">${range(ob.min, ob.max)}</b></div>
      <div class="kv"><span>Allocated across teams</span><b class="num">${any ? range(lo, hi) : 'Nothing yet'}</b></div>
      <div class="kv"><span>Spent so far</span><b class="num">${money(act) || 'R0'}</b></div>${ob.notes ? `<p class="small muted pre">${esc(ob.notes)}</p>` : ''}${visLine(e.sections?.budget)}</div>`;
  } else budget = `<div class="card locked"><span class="label">Budget</span><div class="row"><span class="pill">Restricted</span>${info('You have not been given access to the budget.')}</div></div>`;
  const cats = catsSorted();
  return `${attentionCards()}
    ${over.length && manages() ? `<div class="card alert"><h3>${over.length} overdue</h3><ul class="list">${over.map((t) => taskRow(t, true)).join('')}</ul></div>` : ''}
    <div class="grid two">${theme}${budget}</div>
    <div class="row between"><h2>Teams</h2>${manages() ? '<button class="btn dashed" data-act="catDialog">+ Add Team</button>' : ''}</div>
    ${cats.length ? `<div class="grid">${cats.map(catCard).join('')}</div>` : '<div class="card"><p class="empty">Nothing has been added yet.</p></div>'}`;
}
function visLine(p) {
  if (!manages() || !p) return '';
  const t = TIERS.find((x) => x.n === p.minTier)?.label || '';
  return `<div class="small faint">Visible to: ${esc(t.toLowerCase())}${p.allow?.length ? ', plus ' + esc(p.allow.map(nm).join(', ')) : ''}</div>`;
}
function waPill(wa) {
  if (!wa?.needed) return '<span class="pill">No WhatsApp group needed</span>';
  return wa.created ? '<span class="pill good">WhatsApp group created</span>' : '<span class="pill warn">WhatsApp group not created yet</span>';
}
function catCard(c) {
  if (!seesCat(c.id)) return `<div class="card locked"><div class="row"><h3 class="grow">${esc(c.name)}</h3><span class="pill">Restricted</span>${info('You have not been given access to this team\'s plan. Ask the main organiser if you need it.')}</div><div class="small muted">Lead: ${esc(nm(c.lead))}</div></div>`;
  const st = S.cats[c.id] || { doc: {}, tasks: [], comments: [] };
  const done = st.tasks.filter((t) => t.status === 'done').length, total = st.tasks.length, over = st.tasks.filter(isOverdue).length;
  const next = st.tasks.filter((t) => t.status !== 'done' && t.due).sort((a, b) => a.due.localeCompare(b.due))[0];
  const ap = st.doc.approvalMode === 'review' ? APPROVAL[st.doc.approval?.status || 'draft'] : null;
  const acked = c.lead && st.doc.leadAck?.email === c.lead;
  return `<a class="card cat-card" href="#/e/${S.evId}/c/${c.id}"><div class="row"><div class="grow"><h3>${esc(c.name)}</h3>
      <div class="small muted">${esc(nm(c.lead))} ${c.lead ? (acked ? '<span class="dot good" title="Confirmed"></span>' : '<span class="dot warn" title="Not confirmed yet"></span>') : ''}</div></div>
      ${over ? `<span class="pill bad">${over} overdue</span>` : total && done === total ? '<span class="pill good">Done</span>' : `<span class="pill num">${done}/${total}</span>`}</div>
    <div><div class="bar-track"><div class="bar-fill" style="width:${total ? Math.round(done / total * 100) : 0}%"></div></div><div class="small muted" style="margin-top:6px">${total ? `${done} of ${total} done` : 'No tasks yet'}${next ? ` · next ${esc(fmtDate(next.due))}` : ''}</div></div>
    ${st.budget ? `<div class="kv"><span>Budget</span><b class="num">${range(st.budget.min, st.budget.max)}${st.budget.actual ? ` · spent ${money(st.budget.actual)}` : ''}</b></div>` : ''}
    <div class="pills">${ap ? `<span class="pill ${ap[1]}">${ap[0]}</span>` : ''}${st.doc.wa?.needed ? waPill(st.doc.wa) : ''}${st.comments.length ? `<span class="pill">${st.comments.length} comment${st.comments.length === 1 ? '' : 's'}</span>` : ''}</div></a>`;
}
function taskRow(t, showCat) {
  const mineT = t.owner === me(), canEdit = leads(t.catId) || mineT, over = isOverdue(t), done = t.status === 'done';
  return `<li class="task ${done ? 'done' : ''} ${over ? 'overdue' : ''}">
    <button class="chk s-${t.status}" id="st-${t.id}" aria-label="${done ? 'Mark not done' : 'Mark done'}: ${esc(t.title)}" data-act="taskToggle" data-cat="${t.catId}" data-id="${t.id}" ${canEdit ? '' : 'disabled'}></button>
    <div class="grow"><div class="t-title">${esc(t.title)}</div>
      <div class="t-meta">${showCat ? `<a href="#/e/${S.evId}/c/${t.catId}">${esc(t.catName)}</a>` : ''}<span>${esc(nm(t.owner))}</span>
        ${t.due ? `<span class="${over ? 'pill bad' : ''}">${over ? 'Overdue · ' : ''}${esc(fmtDate(t.due))}</span>` : ''}
        ${!done && canEdit ? `<button class="pill tap ${t.status === 'doing' ? 'gold' : ''}" data-act="taskBusy" data-cat="${t.catId}" data-id="${t.id}">${t.status === 'doing' ? 'In progress' : 'Start'}</button>` : (t.status === 'doing' ? '<span class="pill gold">In progress</span>' : '')}
        ${t.owner && !done ? (t.ack ? '<span class="pill good">Confirmed</span>' : '<span class="pill warn">Not confirmed</span>') : ''}</div>
      ${t.notes ? `<div class="small muted pre">${esc(t.notes)}</div>` : ''}</div>
    ${mineT && !t.ack && !done ? `<button class="btn small primary" data-act="ackTask" data-cat="${t.catId}" data-id="${t.id}">I have this</button>` : ''}
    ${leads(t.catId) ? `<button class="btn small ghost" data-act="taskDialog" data-cat="${t.catId}" data-id="${t.id}">Edit</button>` : ''}</li>`;
}
function mineTab() {
  const mine = allTasks().filter((t) => t.owner === me()).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
  const leading = catsSorted().filter((c) => c.lead === me());
  return `${leading.length ? `<div class="card"><span class="label">You are leading</span><div class="pills">${leading.map((c) => `<a class="pill gold" href="#/e/${S.evId}/c/${c.id}">${esc(c.name)}</a>`).join('')}</div></div>` : ''}
    <div class="card"><h2>Your tasks</h2>${mine.length ? `<ul class="list">${mine.map((t) => taskRow(t, true)).join('')}</ul>` : '<p class="empty">Nothing is assigned to you on this event.</p>'}</div>`;
}
// A horizontal line from the earliest date to the event, with a dot per dated task.
function railHtml(tasks) {
  const e = S.ev, t0 = today(), dated = tasks.filter((t) => t.due).sort((a, b) => a.due.localeCompare(b.due));
  if (!dated.length) return '';
  const all = [t0, ...dated.map((t) => t.due)]; if (e.date) all.push(e.date);
  const start = all.reduce((a, b) => (a < b ? a : b)), end = all.reduce((a, b) => (a > b ? a : b));
  const span = Math.max(1, (toDate(end) - toDate(start)) / 864e5);
  const pos = (d) => ((toDate(d) - toDate(start)) / 864e5) / span * 100;
  const marks = dated.map((t) => ({ x: pos(t.due), title: t.title, sub: `${fmtDate(t.due)} · ${nm(t.owner)}`, href: `#/e/${S.evId}/c/${t.catId}`,
    cls: t.status === 'done' ? 'done' : isOverdue(t) ? 'over' : t.status === 'doing' ? 'doing' : '' }));
  if (e.date) marks.push({ x: pos(e.date), title: e.name, sub: `${fmtDate(e.date)} · Event day`, cls: 'ev' });
  marks.sort((a, b) => a.x - b.x);
  // four label lanes (near/far, above/below) so labels that fall close together do not overlap
  const last = [-99, -99, -99, -99]; let far = false;
  const html = marks.map((m) => {
    let lane = [0, 1, 2, 3].find((l) => m.x - last[l] >= 17); if (lane === undefined) lane = last.indexOf(Math.min(...last));
    last[lane] = m.x; if (lane > 1) far = true;
    const inner = `<span class="rail-l"><b>${esc(m.title)}</b><small>${esc(m.sub)}</small></span><i></i>`, attrs = `class="rail-m l${lane} ${m.cls}" style="left:${m.x.toFixed(2)}%" title="${esc(m.title + ' · ' + m.sub)}"`;
    return m.href ? `<a ${attrs} href="${m.href}">${inner}</a>` : `<span ${attrs}>${inner}</span>`;
  }).join('');
  const tx = pos(t0);
  return `<div class="card"><h2>Timeline</h2><div class="rail-wrap"><div class="rail ${far ? '' : 'near'}"><div class="rail-fill" style="width:${tx.toFixed(2)}%"></div>
    <span class="rail-today" style="left:${tx.toFixed(2)}%"><small>Today</small></span>${html}</div></div></div>`;
}
function timelineTab() {
  const tasks = allTasks(), t0 = today(), wk = new Date(toDate(t0).getTime() + 7 * 864e5);
  const open = tasks.filter((t) => t.status !== 'done');
  const groups = [
    ['Overdue', open.filter((t) => t.due && t.due < t0), 'bad'],
    ['Next 7 days', open.filter((t) => t.due && t.due >= t0 && toDate(t.due) <= wk)],
    ['Later', open.filter((t) => t.due && toDate(t.due) > wk)],
    ['No due date', open.filter((t) => !t.due)],
    ['Done', tasks.filter((t) => t.status === 'done')],
  ];
  const html = groups.filter((g) => g[1].length).map(([h, list, cls]) =>
    `<div class="group-h ${cls || ''}">${h} (${list.length})</div><ul class="list">${list.sort((a, b) => (a.due || '').localeCompare(b.due || '')).map((t) => taskRow(t, true)).join('')}</ul>`).join('');
  return `${railHtml(tasks)}<div class="card">${html || '<p class="empty">No tasks yet. Tasks are added inside each team.</p>'}${S.ev.date ? `<div class="group-h">Event day</div><div><b>${esc(fmtLong(S.ev.date))}</b></div>` : ''}</div>`;
}
function feedHtml(list) {
  return list.length ? `<ul class="list feed">${list.map((a) => `<li><div class="grow"><b>${esc(nm(a.by))}</b> ${esc(a.text)}${a.cat ? ` <span class="faint">· ${esc(a.cat)}</span>` : ''}</div><span class="when">${esc(fmtWhen(a.at))}</span></li>`).join('')}</ul>` : '<p class="empty">Nothing has happened yet.</p>';
}
function activityTab() {
  const all = [...S.evActivity];
  for (const c of catsSorted()) for (const a of (S.cats[c.id]?.activity || [])) all.push({ ...a, cat: c.name });
  all.sort((a, b) => (b.at?.toMillis?.() || 0) - (a.at?.toMillis?.() || 0));
  return `<div class="card"><h2>Everything that has happened</h2>${feedHtml(all.slice(0, 120))}</div>`;
}
function accessTab() {
  const e = S.ev, rows = Object.entries(e.roles || {}).sort((a, b) => (ROLE_RANK[b[1]] - ROLE_RANK[a[1]]) || nm(a[0]).localeCompare(nm(b[0])));
  const pol = (label, kind, key, p) => `<tr><td><b>${esc(label)}</b></td><td>${esc(TIERS.find((t) => t.n === p.minTier)?.label || '')}</td><td>${p.allow?.length ? esc(p.allow.map(nm).join(', ')) : '<span class="faint">Nobody extra</span>'}</td>
    <td><button class="btn small" data-act="policyDialog" data-kind="${kind}" data-key="${key}">Change</button></td></tr>`;
  return `<div class="card"><div class="row between"><h2>People on this event ${info('Owners can always see everything and are not listed here. Anyone you add gets an email telling them.')}</h2><button class="btn primary" data-act="personDialog">Add a person</button></div>
    <div class="table-wrap"><table><thead><tr><th>Person</th><th>Role</th><th></th></tr></thead><tbody>
    ${rows.map(([em, r]) => `<tr><td><b>${esc(nm(em))}</b><div class="small faint">${esc(em)}${S.users[em] ? '' : ' · has not signed in yet'}</div></td>
      <td><select class="field" id="role-${esc(em)}" aria-label="Role for ${esc(nm(em))}" data-change="setRole" data-email="${esc(em)}">${Object.entries(ROLE_LABEL).map(([k, l]) => `<option value="${k}" ${r === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
      <td><button class="btn small ghost danger" data-act="removePerson" data-email="${esc(em)}">Remove</button></td></tr>`).join('')}
    </tbody></table></div></div>
  <div class="card"><h2>Update emails ${info('Emails go out at 07:00 and cover everything since the previous one: what was completed, what is overdue, what is waiting for approval, and new comments.')}</h2>
    <div class="table-wrap"><table><thead><tr><th>Who</th><th>What they get</th><th>How often</th></tr></thead><tbody>
    ${Object.entries(AUDIENCE).map(([k, [who, what]]) => `<tr><td><b>${who}</b></td><td>${what}</td><td><select class="field" id="dg-${k}" aria-label="How often for ${who}" data-change="setDigest" data-aud="${k}">${Object.entries(FREQ).map(([v, l]) => `<option value="${v}" ${(e.digest?.[k] || 'daily') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div></div>
  <div class="card"><h2>Who can see what ${info('Pick the lowest level that can see each part, then add individual people as exceptions. A team\'s own lead and members can always see their team. Everyone else sees that it exists but is marked restricted.')}</h2>
    <div class="table-wrap"><table><thead><tr><th>Part</th><th>Visible to</th><th>Also allowed</th><th></th></tr></thead><tbody>
    ${pol('Theme', 'section', 'theme', e.sections.theme)}${pol('Budget', 'section', 'budget', e.sections.budget)}
    ${catsSorted().map((c) => pol(c.name, 'cat', c.id, c)).join('')}</tbody></table></div></div>`;
}

/* ----- category page ----- */
function catView(catId) {
  const c = S.ev.cats?.[catId];
  const crumbs = `<a class="back" href="#/e/${S.evId}">‹ ${esc(S.ev.name)}</a>`;
  if (!c) return `${crumbs}<div class="card"><p>This team no longer exists.</p></div>`;
  if (!seesCat(catId)) return `${crumbs}<div class="card locked"><div class="row"><h3 class="grow">${esc(c.name)}</h3><span class="pill">Restricted</span>${info('You have not been given access to this team\'s plan. Ask the main organiser if you need it.')}</div></div>`;
  const st = S.cats[catId] || { doc: {}, tasks: [], items: [], comments: [], activity: [] };
  const d = st.doc, L = leads(catId), M = manages(), acked = c.lead && d.leadAck?.email === c.lead;
  const tasks = st.tasks.map((t) => ({ ...t, catId, catName: c.name }));
  const review = d.approvalMode === 'review', aps = d.approval?.status || 'draft', ap = APPROVAL[aps];
  const live = st.items.filter((i) => i.state !== 'removed');
  const total = live.reduce((s, i) => s + (Number(i.cost) || 0), 0);
  const wa = d.wa || {};
  return `${crumbs}
  <div class="ev-head"><div class="row between"><h1 class="large">${esc(c.name)}</h1>${M ? `<div class="row"><button class="btn small" data-act="catDialog" data-cat="${catId}">Edit</button><button class="btn small danger solid" data-act="removeCat" data-cat="${catId}">Remove</button></div>` : ''}</div>
    <div class="ev-meta"><span>Lead: <b>${esc(nm(c.lead))}</b> ${c.lead ? (acked ? '<span class="pill good">Confirmed</span>' : '<span class="pill warn">Not confirmed yet</span>') : ''}</span>
      ${c.team?.length ? `<span>Team: ${esc(c.team.map(nm).join(', '))}</span>` : ''}${d.due ? `<span>Finish by ${esc(fmtDate(d.due))}</span>` : ''}</div>
    ${c.lead === me() && !acked ? `<div><button class="btn primary" data-act="ackLead" data-cat="${catId}">Yes, I have this</button></div>` : ''}
    ${d.brief ? `<div class="card"><span class="label">What is needed</span><p class="pre">${esc(d.brief)}</p></div>` : ''}</div>
  <div class="grid two">
    <div class="card"><span class="label">Budget</span>${st.budget ? `<div class="kv"><span>Allowed</span><b class="num">${range(st.budget.min, st.budget.max)}</b></div>
      <div class="kv"><span>Spent so far</span><b class="num">${money(st.budget.actual || 0)}</b></div>${L ? `<div class="row">${M ? `<button class="btn small" data-act="catBudgetDialog" data-cat="${catId}">Edit budget</button>` : ''}<button class="btn small" data-act="spendDialog" data-cat="${catId}">Update spend</button></div>` : ''}` : `<div class="row"><span class="pill">Restricted</span>${info('You have not been given access to budgets.')}</div>`}</div>
    <div class="card"><span class="label">WhatsApp group</span><div class="pills">${waPill(wa)}</div>
      ${wa.link ? `<a class="small" href="${esc(wa.link)}" target="_blank" rel="noopener">Open the group link</a>` : ''}${L ? `<div><button class="btn small" data-act="waDialog" data-cat="${catId}">Update</button></div>` : ''}</div>
  </div>
  <div class="card"><div class="row between"><h2>Tasks and deadlines</h2>${L ? `<button class="btn primary small" data-act="taskDialog" data-cat="${catId}">Add task</button>` : ''}</div>
    ${tasks.length ? `<ul class="list">${tasks.map((t) => taskRow(t)).join('')}</ul>` : '<p class="empty">No tasks yet.</p>'}</div>
  <div class="card"><div class="row between"><h2>${review ? 'List for approval' : 'Plan'}</h2>${review ? `<span class="pill ${ap[1]}">${ap[0]}</span>` : '<span class="pill">No sign-off needed</span>'}</div>
    ${review && aps === 'changes' && d.approval.note ? `<div class="err"><b>${esc(nm(d.approval.by))} asked for changes:</b> <span class="pre">${esc(d.approval.note)}</span></div>` : ''}
    ${review && aps === 'approved' ? `<p class="small muted">Approved by ${esc(nm(d.approval.by))}, ${esc(fmtWhen(d.approval.at))}.${d.approval.note ? ' ' + esc(d.approval.note) : ''}</p>` : ''}
    ${st.items.length ? `<ul class="list">${st.items.map((i) => `<li class="item ${i.state === 'removed' ? 'removed' : ''}"><div class="grow"><div class="t-title">${esc(i.name)}</div>${i.detail ? `<div class="t-meta pre">${esc(i.detail)}</div>` : ''}</div>
      <span class="num small">${st.budget ? money(i.cost) : ''}</span>${L ? `<button class="btn small ghost" data-act="toggleItem" data-cat="${catId}" data-id="${i.id}">${i.state === 'removed' ? 'Put back' : 'Remove'}</button>` : ''}</li>`).join('')}</ul>
      ${st.budget && total ? `<div class="kv"><span>Estimated total</span><b class="num">${money(total)}</b></div>` : ''}` : `<p class="empty">Nothing listed yet ${review ? info('Add what you plan to get, then send it for approval.') : ''}</p>`}
    <div class="row">${L ? `<button class="btn small" data-act="itemDialog" data-cat="${catId}">Add to list</button>` : ''}
      ${review && L && ['draft', 'changes'].includes(aps) && live.length ? `<button class="btn primary small" data-act="submitApproval" data-cat="${catId}">Send for approval</button>` : ''}
      ${review && M && aps === 'pending' ? `<button class="btn good small" data-act="approve" data-cat="${catId}">Approve</button><button class="btn small" data-act="requestChanges" data-cat="${catId}">Ask for changes</button>` : ''}</div></div>
  <div class="card"><h2>Questions and comments ${info('Ask here instead of in a separate chat, so everyone on this team sees the answer.')}</h2>
    ${st.comments.length ? `<div class="f" style="gap:8px">${st.comments.map((m) => `<div class="comment"><div class="row between"><span class="by">${esc(nm(m.by))} · ${esc(fmtWhen(m.at))}</span>${m.by === me() || M ? `<button class="btn ghost small" data-act="delComment" data-cat="${catId}" data-id="${m.id}">Delete</button>` : ''}</div><div class="pre">${esc(m.text)}</div></div>`).join('')}</div>` : '<p class="empty">No comments yet.</p>'}
    <form class="compose" data-form="comment" data-cat="${catId}"><input type="text" id="cm-${catId}" data-keep name="text" placeholder="Write a comment or question" aria-label="Comment" autocomplete="off"><button class="btn primary">Post</button></form></div>
  <div class="card"><h2>Activity</h2>${feedHtml(st.activity)}</div>`;
}

function peopleAdminView() {
  if (!isAdmin()) return '<div class="card"><p>Only owners can manage people.</p></div>';
  const rows = Object.entries(S.users).sort((a, b) => nm(a[0]).localeCompare(nm(b[0])));
  const roles = { admin: 'Owner: sees and approves everything', creator: 'Can create events', member: 'Member' };
  return `<a class="back" href="#/">‹ Events</a><div class="row between"><h1 class="large">People ${info(`Anyone with a @${DOMAIN} account can sign in, but they only see events they have been added to.`)}</h1><button class="btn primary" data-act="userDialog">Add a person</button></div>
  <div class="card"><div class="table-wrap"><table><thead><tr><th>Person</th><th>Access</th></tr></thead><tbody>${rows.map(([em, u]) => `<tr><td><b>${esc(nm(em))}</b><div class="small faint">${esc(em)}${u.lastSeen ? '' : ' · has not signed in yet'}</div></td>
    <td><select class="field" id="ur-${esc(em)}" aria-label="Access for ${esc(nm(em))}" data-change="setUserRole" data-email="${esc(em)}" ${em === me() ? 'disabled' : ''}>${Object.entries(roles).map(([k, l]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div></div>`;
}

/* ---------- dialogs ---------- */
function dialog(title, body, onSubmit, okLabel = 'Save') {
  const d = document.createElement('dialog');
  d.innerHTML = `<form method="dialog"><div class="grab" aria-hidden="true"></div><div class="dlg-h"><h2>${esc(title)}</h2></div><div class="dlg-b">${body}</div>
    <div class="dlg-f"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" value="ok">${esc(okLabel)}</button></div></form>`;
  $('#dialogs').append(d);
  const shut = () => { if (d.open) d.close(); d.remove(); };
  d.addEventListener('close', () => d.remove());
  $('[data-close]', d).addEventListener('click', shut);
  $('form', d).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    d.querySelectorAll('.picker input').forEach((i) => pickerAdd(i.closest('.picker')));
    const f = Object.fromEntries(new FormData(ev.target).entries());
    const pick = (name) => [...d.querySelectorAll(`.picker[data-picker="${name}"] .chip`)].map((c) => c.dataset.email);
    const btn = $('button[value=ok]', d); btn.disabled = true;
    try { const r = await onSubmit(f, pick, d); if (r !== false) shut(); }
    catch (e) { console.error(e); toast(e.code === 'permission-denied' ? 'You do not have permission to do that.' : 'That did not save. Try again.'); }
    btn.disabled = false;
  });
  d.showModal();
  return d;
}
const fld = (label, name, value = '', o = {}) => `<div class="f"><div class="lbl-row"><label for="f-${name}">${label}</label>${o.hint ? info(o.hint) : ''}</div>
  ${o.area ? `<textarea id="f-${name}" name="${name}" ${o.req ? 'required' : ''}>${esc(value)}</textarea>` : `<input type="${o.type || 'text'}" id="f-${name}" name="${name}" value="${esc(value ?? '')}" ${o.req ? 'required' : ''} ${o.list ? `list="${o.list}"` : ''} ${o.type === 'number' ? 'min="0" step="any" inputmode="decimal"' : ''} autocomplete="off">`}
  </div>`;
const chipHtml = (em) => `<span class="chip" data-email="${esc(em)}">${esc(nm(em))}<button type="button" data-act="chipRemove" aria-label="Remove ${esc(nm(em))}">×</button></span>`;
const picker = (label, name, values = [], o = {}) => `<div class="f"><div class="lbl-row"><label for="pk-${name}">${label}</label>${o.hint ? info(o.hint) : ''}</div>
  <div class="picker" data-picker="${name}" ${o.single ? 'data-single' : ''}>${values.filter(Boolean).map(chipHtml).join('')}<input id="pk-${name}" list="people-list" placeholder="Type a name or email, then Enter" autocomplete="off"></div>
  </div>`;
function pickerAdd(p) {
  const input = $('input', p); const raw = input.value; if (!raw.trim()) return;
  const em = normEmail(raw);
  if (!em) { toast(`"${raw}" is not a @${DOMAIN} address.`); return; }
  if (p.hasAttribute('data-single')) p.querySelectorAll('.chip').forEach((c) => c.remove());
  if (![...p.querySelectorAll('.chip')].some((c) => c.dataset.email === em)) input.insertAdjacentHTML('beforebegin', chipHtml(em));
  input.value = '';
}
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.closest?.('.picker')) { e.preventDefault(); pickerAdd(e.target.closest('.picker')); } });
document.addEventListener('change', (e) => { const p = e.target.closest?.('.picker'); if (p && S.users[e.target.value.trim().toLowerCase()]) pickerAdd(p); });
const tierSelect = (v, tip) => `<div class="f"><div class="lbl-row"><label for="f-minTier">Who can see this</label>${tip ? info(tip) : ''}</div><select class="field" id="f-minTier" name="minTier">${TIERS.map((t) => `<option value="${t.n}" ${Number(v) === t.n ? 'selected' : ''}>${t.label}</option>`).join('')}</select></div>`;
const check = (label, name, on) => `<label class="check"><input type="checkbox" name="${name}" id="f-${name}" ${on ? 'checked' : ''}><span>${label}</span></label>`;
function bump(roles, email, role) { if (email && (ROLE_RANK[roles[email]] || 0) < ROLE_RANK[role]) roles[email] = role; return roles; }

const A = {}; // click actions
A.signIn = () => { const p = new GoogleAuthProvider(); p.setCustomParameters({ hd: DOMAIN, prompt: 'select_account' }); signInWithPopup(auth, p).catch((e) => { if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') { S.authError = 'Sign-in did not complete. Allow pop-ups for this site and try again.'; render(); } }); };
A.signOut = async () => { try { await updateDoc(doc(db, 'users', me()), { online: false }); } catch {} signOut(auth); };
A.tab = (el) => { S.tab = el.dataset.tab; render(); };
A.toggleArchived = () => { S.showArchived = !S.showArchived; render(); };
A.chipRemove = (el) => el.closest('.chip').remove();

A.eventDialog = (el) => {
  const e = el.dataset.edit ? S.ev : null;
  const orgs = e ? Object.entries(e.roles).filter(([, r]) => r === 'organiser').map(([em]) => em) : (isAdmin() ? [] : [me()]);
  dialog(e ? 'Edit event' : 'New event', `
    ${fld('Event name', 'name', e?.name, { req: 1 })}
    <div class="f2">${fld('Type of event', 'type', e?.type, { list: 'dl-types', hint: 'Pick one or type your own' })}${fld('City', 'city', e?.city, { list: 'dl-cities' })}</div>
    <datalist id="dl-types">${EVENT_TYPES.map((t) => `<option value="${t}">`).join('')}</datalist><datalist id="dl-cities">${CITIES.map((t) => `<option value="${t}">`).join('')}</datalist>
    <div class="f2">${fld('Date', 'date', e?.date, { type: 'date' })}${fld('Venue', 'venue', e?.venue)}</div>
    ${picker('Main organiser', 'orgs', orgs, { hint: 'They can edit everything on this event and decide who sees what.' })}
    ${e ? '' : `<div class="f"><div class="lbl-row"><span class="lbl">What needs organising</span>${info('You can add more, and set leads and budgets, once the event exists.')}</div><div class="checks">${S.library.map((l) => check(esc(l.name), 'lib-' + l.id, false)).join('')}</div></div>`}`,
  async (f, pick) => {
    const base = { name: f.name.trim(), type: f.type.trim(), city: f.city.trim(), date: f.date || null, venue: f.venue.trim() };
    const orgsNew = pick('orgs');
    if (e) {
      const roles = { ...e.roles };
      for (const [em, r] of Object.entries(roles)) if (r === 'organiser' && !orgsNew.includes(em)) roles[em] = 'helper';
      orgsNew.forEach((em) => { roles[em] = 'organiser'; });
      if (!isAdmin() && roles[me()] !== 'organiser') { toast('You cannot remove yourself as organiser.'); return false; }
      await updateDoc(evRef(), { ...base, roles, memberEmails: Object.keys(roles) }); log(null, 'updated the event details'); return;
    }
    const roles = {}; orgsNew.forEach((em) => { roles[em] = 'organiser'; }); if (!isAdmin()) roles[me()] = 'organiser';
    const cats = {}; const chosen = S.library.filter((l) => f['lib-' + l.id]);
    chosen.forEach((l, i) => { cats['c' + Date.now().toString(36) + i] = { name: l.name, lead: null, team: [], minTier: 1, allow: [], order: i, _mode: l.approvalMode }; });
    const manifest = Object.fromEntries(Object.entries(cats).map(([k, { _mode, ...c }]) => [k, c]));
    const ref = await addDoc(collection(db, 'events'), { ...base, status: 'active', roles, memberEmails: Object.keys(roles), cats: manifest,
      sections: { theme: { minTier: 1, allow: [] }, budget: { minTier: 3, allow: [] } }, digest: { owner: 'daily', organiser: 'daily', delegate: 'daily' }, createdBy: me(), createdAt: serverTimestamp() });
    const b = writeBatch(db);
    for (const [k, c] of Object.entries(cats)) {
      b.set(doc(db, 'events', ref.id, 'cats', k), { approvalMode: c._mode || 'none', approval: { status: 'draft' }, wa: { needed: false, created: false, link: '' } });
      b.set(doc(db, 'events', ref.id, 'cats', k, 'private', 'budget'), { min: null, max: null, actual: 0 });
    }
    b.set(doc(collection(db, 'events', ref.id, 'activity')), { at: serverTimestamp(), by: me(), text: 'created the event' });
    await b.commit(); location.hash = '#/e/' + ref.id;
  }, e ? 'Save' : 'Create event');
};
A.archive = () => run(async () => { const to = S.ev.status === 'archived' ? 'active' : 'archived'; await updateDoc(evRef(), { status: to }); log(null, to === 'archived' ? 'archived the event' : 'reopened the event'); });
A.themeDialog = () => dialog('Theme', `${fld('Theme', 'text', S.secure.theme?.text, { area: 1 })}${tierSelect(S.ev.sections.theme.minTier, 'Add individual exceptions under the People tab.')}`, async (f) => {
  const b = writeBatch(db); b.set(doc(db, 'events', S.evId, 'secure', 'theme'), { text: f.text.trim(), by: me(), at: serverTimestamp() });
  b.update(evRef(), { 'sections.theme.minTier': Number(f.minTier) }); await b.commit(); log(null, 'updated the theme');
});
A.budgetDialog = () => { const ob = S.secure.budget || {}; dialog('Overall budget', `<div class="f2">${fld('From (R)', 'min', ob.min, { type: 'number' })}${fld('Up to (R)', 'max', ob.max, { type: 'number' })}</div>
  ${fld('Notes', 'notes', ob.notes, { area: 1 })}${tierSelect(S.ev.sections.budget.minTier, 'Team leads always see their own team\'s budget.')}`, async (f) => {
  const b = writeBatch(db); b.set(doc(db, 'events', S.evId, 'secure', 'budget'), { min: numOrNull(f.min), max: numOrNull(f.max), notes: f.notes.trim() });
  b.update(evRef(), { 'sections.budget.minTier': Number(f.minTier) }); await b.commit(); log(null, 'updated the overall budget');
}); };

A.catDialog = (el) => {
  const catId = el.dataset.cat, c = catId ? S.ev.cats[catId] : null, st = catId ? S.cats[catId] : null, d = st?.doc || {};
  const used = new Set(Object.values(S.ev.cats || {}).map((x) => x.name.toLowerCase()));
  dialog(c ? `Edit ${c.name}` : 'Add something to organise', `
    ${fld('What is it', 'name', c?.name, { req: 1, list: 'dl-lib', hint: c ? '' : 'Pick from the saved list or type a new one. New ones are saved for future events.' })}
    <datalist id="dl-lib">${S.library.filter((l) => !used.has(l.name.toLowerCase())).map((l) => `<option value="${esc(l.name)}">`).join('')}</datalist>
    ${fld('What exactly is needed', 'brief', d.brief, { area: 1, hint: 'Spell it out, for example "drinks and snacks for 40 people". The lead sees this and confirms it.' })}
    ${picker('Who is leading it', 'lead', [c?.lead], { single: 1 })}
    ${picker('Team members', 'team', c?.team || [])}
    <div class="f2">${fld('Budget from (R)', 'min', st?.budget?.min, { type: 'number' })}${fld('Budget up to (R)', 'max', st?.budget?.max, { type: 'number' })}</div>
    ${fld('Finish by', 'due', d.due, { type: 'date' })}
    <div class="f"><label for="f-approvalMode">Sign-off</label><select class="field" id="f-approvalMode" name="approvalMode">
      <option value="none" ${d.approvalMode !== 'review' ? 'selected' : ''}>None needed: anything within budget is fine</option>
      <option value="review" ${d.approvalMode === 'review' ? 'selected' : ''}>The list must be approved before going ahead</option></select></div>
    ${check('This team needs a WhatsApp group', 'waNeeded', d.wa?.needed)}
    ${tierSelect(c?.minTier || 1)}`,
  async (f, pick) => {
    const name = f.name.trim(), lead = pick('lead')[0] || null, team = pick('team').filter((x) => x !== lead);
    const id = catId || 'c' + Date.now().toString(36);
    const roles = { ...S.ev.roles }; bump(roles, lead, 'lead'); team.forEach((x) => bump(roles, x, 'helper'));
    const lib = S.library.find((l) => l.name.toLowerCase() === name.toLowerCase());
    const b = writeBatch(db);
    b.update(evRef(), { ['cats.' + id]: { name, lead, team, minTier: Number(f.minTier), allow: c?.allow || [], order: c?.order ?? Date.now() }, roles, memberEmails: Object.keys(roles) });
    const cd = { approvalMode: f.approvalMode, brief: f.brief.trim(), due: f.due || null, wa: { needed: !!f.waNeeded, created: !!d.wa?.created, link: d.wa?.link || '' } };
    if (!c) cd.approval = { status: 'draft' };
    if (c && c.lead !== lead) cd.leadAck = deleteField();
    b.set(catRef(id), cd, { merge: true });
    b.set(catRef(id, 'private', 'budget'), { min: numOrNull(f.min), max: numOrNull(f.max), ...(c ? {} : { actual: 0 }) }, { merge: true });
    await b.commit();
    if (!lib) addDoc(collection(db, 'library'), { name, approvalMode: f.approvalMode }).catch(() => {});
    if (!c) log(null, `added "${name}"${lead ? ` and put ${nm(lead)} in charge` : ''}`);
    else if (c.lead !== lead) log(null, `put ${nm(lead)} in charge of "${name}"`);
    else log(id, 'updated the team details');
  });
};
A.removeCat = (el) => { const catId = el.dataset.cat, c = S.ev.cats[catId];
  dialog(`Remove ${c.name}?`, '<p>This removes the team, its tasks, list and comments from this event. It cannot be undone.</p>', async () => {
    const st = S.cats[catId] || {};
    const b = writeBatch(db);
    for (const k of ['tasks', 'items', 'comments', 'activity']) (st[k] || []).forEach((x) => b.delete(catRef(catId, k, x.id)));
    b.delete(catRef(catId, 'private', 'budget')); b.delete(catRef(catId)); b.update(evRef(), { ['cats.' + catId]: deleteField() });
    await b.commit(); log(null, `removed "${c.name}"`); location.hash = '#/e/' + S.evId;
  }, 'Remove');
};
A.ackLead = (el) => run(async () => { await updateDoc(catRef(el.dataset.cat), { leadAck: { email: me(), at: serverTimestamp() } }); log(el.dataset.cat, 'confirmed they are leading this'); }, 'Confirmed. The organiser can see you have it.');

A.taskDialog = (el) => {
  const catId = el.dataset.cat, t = el.dataset.id ? S.cats[catId].tasks.find((x) => x.id === el.dataset.id) : null, c = S.ev.cats[catId];
  const d = dialog(t ? 'Edit task' : `New task for ${c.name}`, `${fld('What needs to be done', 'title', t?.title, { req: 1 })}
    ${picker('Who is doing it', 'owner', [t ? t.owner : c.lead], { single: 1, hint: 'They will be asked to confirm they have it.' })}
    ${fld('Due date', 'due', t?.due, { type: 'date' })}${fld('Notes', 'notes', t?.notes, { area: 1 })}
    ${t ? '<div><button type="button" class="btn small danger" id="del-task">Delete this task</button></div>' : ''}`,
  async (f, pick) => {
    const owner = pick('owner')[0] || null, data = { title: f.title.trim(), owner, due: f.due || null, notes: f.notes.trim() };
    if (owner && !S.ev.roles[owner] && manages()) { const roles = bump({ ...S.ev.roles }, owner, 'helper'); await updateDoc(evRef(), { roles, memberEmails: Object.keys(roles) }); }
    if (owner && !S.ev.roles[owner] && !manages() && S.users[owner]?.role !== 'admin') { toast(`${nm(owner)} is not on this event yet. Ask the main organiser to add them.`); return false; }
    if (t) { if (t.owner !== owner) Object.assign(data, { ack: owner === me(), ackAt: null }); await updateDoc(catRef(catId, 'tasks', t.id), data); if (t.owner !== owner) log(catId, `gave "${data.title}" to ${nm(owner)}`); else log(catId, `edited the task "${data.title}"`); }
    else { await addDoc(catCol(catId, 'tasks'), { ...data, status: 'todo', ack: owner === me(), createdBy: me(), createdAt: serverTimestamp() }); log(catId, `added the task "${data.title}"${owner ? ` for ${nm(owner)}` : ''}${data.due ? `, due ${fmtDate(data.due)}` : ''}`); }
  });
  $('#del-task', d)?.addEventListener('click', () => run(async () => { await deleteDoc(catRef(catId, 'tasks', t.id)); log(catId, `deleted the task "${t.title}"`); d.close(); d.remove(); }));
};
A.ackTask = (el) => run(async () => { const t = S.cats[el.dataset.cat].tasks.find((x) => x.id === el.dataset.id);
  await updateDoc(catRef(el.dataset.cat, 'tasks', el.dataset.id), { ack: true, ackAt: serverTimestamp() }); log(el.dataset.cat, `confirmed they have "${t.title}"`); }, 'Confirmed.');

async function resetApprovalIfNeeded(catId) { // a lead changing an approved list needs a new go-ahead
  const d = S.cats[catId].doc;
  if (d.approvalMode === 'review' && d.approval?.status === 'approved' && !manages())
    await updateDoc(catRef(catId), { approval: { status: 'draft', note: 'The list changed after it was approved.', by: me(), at: serverTimestamp() } });
}
A.itemDialog = (el) => { const catId = el.dataset.cat;
  dialog('Add to the list', `${fld('Item', 'name', '', { req: 1 })}${fld('Details', 'detail', '', { hint: 'Quantity, supplier, anything the approver should know' })}${fld('Estimated cost (R)', 'cost', '', { type: 'number' })}`, async (f) => {
    await addDoc(catCol(catId, 'items'), { name: f.name.trim(), detail: f.detail.trim(), cost: numOrNull(f.cost), state: 'proposed', by: me(), createdAt: serverTimestamp() });
    await resetApprovalIfNeeded(catId); log(catId, `added "${f.name.trim()}" to the list`);
  }, 'Add');
};
A.toggleItem = (el) => run(async () => { const catId = el.dataset.cat, i = S.cats[catId].items.find((x) => x.id === el.dataset.id), to = i.state === 'removed' ? 'proposed' : 'removed';
  await updateDoc(catRef(catId, 'items', i.id), { state: to }); await resetApprovalIfNeeded(catId); log(catId, `${to === 'removed' ? 'removed' : 'put back'} "${i.name}" ${to === 'removed' ? 'from' : 'on'} the list`); });
A.submitApproval = (el) => run(async () => { await updateDoc(catRef(el.dataset.cat), { approval: { status: 'pending', by: me(), at: serverTimestamp(), note: '' } }); log(el.dataset.cat, 'sent the list for approval'); }, 'Sent for approval.');
A.approve = (el) => run(async () => { await updateDoc(catRef(el.dataset.cat), { approval: { status: 'approved', by: me(), at: serverTimestamp(), note: '' } }); log(el.dataset.cat, 'approved the list'); }, 'Approved.');
A.requestChanges = (el) => dialog('Ask for changes', fld('What should change', 'note', '', { area: 1, req: 1, hint: 'For example: add fruit platters, remove the fizzy drinks.' }), async (f) => {
  await updateDoc(catRef(el.dataset.cat), { approval: { status: 'changes', by: me(), at: serverTimestamp(), note: f.note.trim() } }); log(el.dataset.cat, `asked for changes: ${f.note.trim()}`);
}, 'Send');
A.catBudgetDialog = (el) => { const catId = el.dataset.cat, b = S.cats[catId].budget || {};
  dialog(`Budget for ${S.ev.cats[catId].name}`, `<div class="f2">${fld('From (R)', 'min', b.min, { type: 'number' })}${fld('Up to (R)', 'max', b.max, { type: 'number' })}</div>${fld('Spent so far (R)', 'actual', b.actual || 0, { type: 'number' })}`, async (f) => {
    await setDoc(catRef(catId, 'private', 'budget'), { min: numOrNull(f.min), max: numOrNull(f.max), actual: Number(f.actual) || 0 }, { merge: true }); log(catId, 'updated the budget'); }); };
A.spendDialog = (el) => { const catId = el.dataset.cat; dialog('Spent so far', fld('Total spent (R)', 'actual', S.cats[catId].budget?.actual, { type: 'number', req: 1 }), async (f) => {
  await updateDoc(catRef(catId, 'private', 'budget'), { actual: Number(f.actual) || 0 }); log(catId, 'updated the amount spent'); }); };
A.waDialog = (el) => { const catId = el.dataset.cat, wa = S.cats[catId].doc.wa || {};
  dialog('WhatsApp group', `${check('This team needs a WhatsApp group', 'needed', wa.needed)}${check('The group has been created', 'created', wa.created)}${fld('Group invite link', 'link', wa.link, { type: 'url', hint: 'Paste the invite link so the team can join from here.' })}`, async (f) => {
    const nw = { needed: !!f.needed, created: !!f.created, link: f.link.trim() }; await updateDoc(catRef(catId), { wa: nw });
    log(catId, nw.created && !wa.created ? 'created the WhatsApp group' : 'updated the WhatsApp group details'); });
};
A.delComment = (el) => run(() => deleteDoc(catRef(el.dataset.cat, 'comments', el.dataset.id)));

A.personDialog = () => dialog('Add a person', `${picker('Who', 'who', [])}<div class="f"><label for="f-role">Role on this event</label><select class="field" id="f-role" name="role">
  ${Object.entries(ROLE_LABEL).reverse().map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>`, async (f, pick) => {
  const roles = { ...S.ev.roles }; const who = pick('who'); if (!who.length) return false;
  who.forEach((em) => { roles[em] = f.role; }); await updateDoc(evRef(), { roles, memberEmails: Object.keys(roles) });
  log(null, `added ${who.map(nm).join(', ')} as ${ROLE_LABEL[f.role].toLowerCase()}`);
}, 'Add');
A.removePerson = (el) => { const em = el.dataset.email;
  if (em === me() && !isAdmin()) { toast('You cannot remove yourself.'); return; }
  dialog(`Remove ${nm(em)}?`, '<p>They will no longer see this event. Any tasks they own stay in place for you to reassign.</p>', async () => {
    const roles = { ...S.ev.roles }; delete roles[em]; const up = { roles, memberEmails: Object.keys(roles) };
    for (const [id, c] of Object.entries(S.ev.cats || {})) up['cats.' + id] = { ...c, lead: c.lead === em ? null : c.lead, team: (c.team || []).filter((x) => x !== em), allow: (c.allow || []).filter((x) => x !== em) };
    for (const k of ['theme', 'budget']) up[`sections.${k}.allow`] = (S.ev.sections[k].allow || []).filter((x) => x !== em);
    await updateDoc(evRef(), up); log(null, `removed ${nm(em)} from the event`);
  }, 'Remove');
};
A.policyDialog = (el) => { const { kind, key } = el.dataset, p = kind === 'cat' ? S.ev.cats[key] : S.ev.sections[key], label = kind === 'cat' ? p.name : key === 'theme' ? 'Theme' : 'Budget';
  dialog(`Who can see: ${label}`, `${tierSelect(p.minTier)}${picker('Also allow these people', 'allow', p.allow || [], { hint: 'Exceptions who can see it even though their level cannot.' })}`, async (f, pick) => {
    const allow = pick('allow'), roles = { ...S.ev.roles }; allow.forEach((em) => bump(roles, em, 'helper'));
    const path = kind === 'cat' ? 'cats.' + key : 'sections.' + key;
    await updateDoc(evRef(), { [path + '.minTier']: Number(f.minTier), [path + '.allow']: allow, roles, memberEmails: Object.keys(roles) });
    log(null, `changed who can see ${label.toLowerCase()}`);
  });
};
A.userDialog = () => dialog('Add a person', `${picker('Who', 'who', [])}<div class="f"><label for="f-role">Access</label><select class="field" id="f-role" name="role">
  <option value="member">Member</option><option value="creator">Can create events</option><option value="admin">Owner: sees and approves everything</option></select></div>`, async (f, pick) => {
  for (const em of pick('who')) await setDoc(doc(db, 'users', em), { role: f.role }, { merge: true });
}, 'Add');

const C = {}; // change actions
async function setTask(catId, id, v) {
  const t = S.cats[catId].tasks.find((x) => x.id === id);
  await updateDoc(catRef(catId, 'tasks', id), { status: v, doneAt: v === 'done' ? serverTimestamp() : null, doneBy: v === 'done' ? me() : null });
  log(catId, v === 'done' ? `completed "${t.title}"` : v === 'doing' ? `started "${t.title}"` : `moved "${t.title}" back to to do`);
}
A.taskToggle = (el) => { const t = S.cats[el.dataset.cat].tasks.find((x) => x.id === el.dataset.id), v = t.status === 'done' ? 'todo' : 'done';
  if (v === 'done') el.className = 'chk s-done';
  run(() => setTask(el.dataset.cat, el.dataset.id, v)); };
A.taskBusy = (el) => { const t = S.cats[el.dataset.cat].tasks.find((x) => x.id === el.dataset.id);
  run(() => setTask(el.dataset.cat, el.dataset.id, t.status === 'doing' ? 'todo' : 'doing')); };
A.info = (el) => showInfo(el);
C.setRole = (el) => run(async () => { const roles = { ...S.ev.roles, [el.dataset.email]: el.value };
  if (el.dataset.email === me() && !isAdmin() && el.value !== 'organiser') { toast('You cannot lower your own role.'); render(); return; }
  await updateDoc(evRef(), { roles }); log(null, `made ${nm(el.dataset.email)} a ${ROLE_LABEL[el.value].toLowerCase()}`); });
C.setDigest = (el) => run(async () => { await updateDoc(evRef(), { ['digest.' + el.dataset.aud]: el.value }); log(null, `set update emails for ${AUDIENCE[el.dataset.aud][0].toLowerCase()} to ${FREQ[el.value].toLowerCase()}`); }, 'Saved.');
C.setUserRole = (el) => run(() => updateDoc(doc(db, 'users', el.dataset.email), { role: el.value }), 'Saved.');

document.addEventListener('click', (e) => { const el = e.target.closest('[data-act]'); if (!el || el.dataset.act !== 'info') document.querySelector('.pop')?.remove(); if (!el) return; if (el.tagName === 'A' || el.tagName === 'BUTTON') e.preventDefault(); A[el.dataset.act]?.(el, e); });
document.addEventListener('change', (e) => { const el = e.target.closest('[data-change]'); if (el) C[el.dataset.change]?.(el); });
document.addEventListener('submit', (e) => { const f = e.target.closest('[data-form="comment"]'); if (!f) return; e.preventDefault();
  const input = $('input', f), text = input.value.trim(); if (!text) return; input.value = '';
  run(() => addDoc(catCol(f.dataset.cat, 'comments'), { by: me(), text, at: serverTimestamp() })); });

/* touch feel: iPhones only show :active while a finger is down if the page listens for touches */
document.addEventListener('touchstart', () => {}, { passive: true });
document.addEventListener('click', (ev) => { // a short tick on phones that can vibrate
  if (navigator.vibrate && ev.isTrusted && !calmMotion() && ev.target.closest?.('button,summary')) navigator.vibrate(8);
}, true);
