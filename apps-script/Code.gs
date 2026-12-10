/**
 * Genius Event Planner: daily digest email.
 *
 * Runs once a day as the Google account that owns the Firebase project. It reads the
 * planner's database and emails:
 *   - owners and main organisers: a full update for each event they run
 *     (how often each group is emailed is set per event on the site, under People and access)
 *   - everyone else with open tasks: a short reminder of their own tasks only
 *   - anyone newly added to an event: a one-off email saying so (checked every 10 minutes)
 * Run setup() once to switch on the triggers.
 */
var PROJECT = 'genius-event-planner';
var SITE = 'https://zakkattakk2k2.github.io/genius-event-planner/';
var SEND_HOUR = 7; // 07:00 Johannesburg time
var C = { ink: '#231f20', soft: '#5b5a5c', line: '#e2e0dc', gold: '#f5b324', good: '#1c7c43', goodBg: '#e3f4e9', bad: '#b8322a', badBg: '#fbe6e4', warnBg: '#fdf0d2' };

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sendDailyDigest').timeBased().everyDays(1).atHour(SEND_HOUR).inTimezone('Africa/Johannesburg').create();
  ScriptApp.newTrigger('notifyNewMembers').timeBased().everyMinutes(10).create();
  notifyNewMembers();
  sendDailyDigest();
}

/* ---------- Firestore (read-only, as the signed-in project owner) ---------- */
function fsFetch(url) {
  var res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'x-goog-user-project': PROJECT }, muteHttpExceptions: true });
  if (res.getResponseCode() === 404) return null;
  if (res.getResponseCode() !== 200) throw new Error('Firestore ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  return JSON.parse(res.getContentText());
}
function val(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return new Date(v.timestampValue);
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(val);
  if ('mapValue' in v) return fields(v.mapValue.fields);
  return null;
}
function fields(f) { var o = {}; Object.keys(f || {}).forEach(function (k) { o[k] = val(f[k]); }); return o; }
function base() { return 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents/'; }
function listDocs(path) {
  var out = [], token = '';
  do {
    var r = fsFetch(base() + path + '?pageSize=300' + (token ? '&pageToken=' + encodeURIComponent(token) : ''));
    ((r && r.documents) || []).forEach(function (d) { var o = fields(d.fields); o.id = d.name.split('/').pop(); out.push(o); });
    token = r && r.nextPageToken;
  } while (token);
  return out;
}
function getDoc(path) { var r = fsFetch(base() + path); return r ? fields(r.fields) : {}; }

/* ---------- helpers ---------- */
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function ymd(d) { return Utilities.formatDate(d, 'Africa/Johannesburg', 'yyyy-MM-dd'); }
function nice(s) { if (!s) return ''; var p = s.split('-'); return Utilities.formatDate(new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12), 'Africa/Johannesburg', 'EEE d MMM'); }
function addDays(s, n) { var p = s.split('-'); return ymd(new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n, 12)); }
var USERS = {};
function nm(email) {
  if (!email) return 'Nobody yet';
  if (USERS[email] && USERS[email].name) return USERS[email].name;
  return email.split('@')[0].split(/[._]/).map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join(' ');
}
function row(text, meta, color, bg) {
  return '<tr><td style="padding:7px 10px;border-bottom:1px solid ' + C.line + ';background:' + (bg || '#fff') + ';color:' + (color || C.ink) + '">' + text +
    (meta ? '<div style="font-size:12px;color:' + C.soft + '">' + meta + '</div>' : '') + '</td></tr>';
}
function block(title, rows) {
  if (!rows.length) return '';
  return '<div style="font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:' + C.soft + ';margin:16px 0 4px">' + title + '</div>' +
    '<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;border:1px solid ' + C.line + ';font-size:14px">' + rows.join('') + '</table>';
}
function wrap(title, inner) {
  return '<div style="font-family:Arial,Helvetica,sans-serif;color:' + C.ink + ';max-width:640px;margin:0 auto">' +
    '<div style="border-bottom:3px solid ' + C.gold + ';padding:10px 0;font-size:18px;font-weight:bold">' + esc(title) + '</div>' + inner +
    '<p style="font-size:12px;color:' + C.soft + ';margin-top:24px">Sent by the <a href="' + SITE + '" style="color:' + C.soft + '">Genius Event Planner</a>.</p></div>';
}

/* ---------- the digest ---------- */
function loadEvent(ev) {
  var cats = [];
  Object.keys(ev.cats || {}).forEach(function (catId) {
    var p = 'events/' + ev.id + '/cats/' + catId;
    var m = ev.cats[catId];
    cats.push({ id: catId, name: m.name, lead: m.lead, order: m.order || 0, doc: getDoc(p), tasks: listDocs(p + '/tasks'), comments: listDocs(p + '/comments'), activity: listDocs(p + '/activity') });
  });
  cats.sort(function (a, b) { return a.order - b.order; });
  return { ev: ev, cats: cats, activity: listDocs('events/' + ev.id + '/activity') };
}

function eventSection(data, since, today) {
  var ev = data.ev, link = SITE + '#/e/' + ev.id, soon = addDays(today, 3);
  var done = [], overdue = [], due = [], approvals = [], unconfirmed = [], wa = [], comments = [], other = [];
  data.cats.forEach(function (c) {
    var clink = link + '/c/' + c.id, tag = esc(c.name);
    c.tasks.forEach(function (t) {
      var who = esc(nm(t.owner));
      if (t.status === 'done') { if (t.doneAt && t.doneAt >= since) done.push(row('&#10003; ' + esc(t.title), tag + ' · completed by ' + esc(nm(t.doneBy || t.owner)), C.good, C.goodBg)); return; }
      if (t.due && t.due < today) overdue.push(row(esc(t.title), tag + ' · ' + who + ' · was due ' + nice(t.due), C.bad, C.badBg));
      else if (t.due && t.due <= soon) due.push(row(esc(t.title), tag + ' · ' + who + ' · due ' + (t.due === today ? 'today' : nice(t.due))));
      if (t.owner && !t.ack) unconfirmed.push(row(who + ' has not confirmed: ' + esc(t.title), tag));
    });
    if (c.lead && !(c.doc.leadAck && c.doc.leadAck.email === c.lead)) unconfirmed.push(row(esc(nm(c.lead)) + ' has not confirmed they are leading ' + tag, ''));
    if (c.doc.approval && c.doc.approval.status === 'pending')
      approvals.push(row('<b>' + tag + '</b>: ' + esc(nm(c.doc.approval.by)) + ' is waiting for your go-ahead', '<a href="' + clink + '" style="color:' + C.ink + ';font-weight:bold">Open to approve or ask for changes</a>', C.ink, C.warnBg));
    if (c.doc.wa && c.doc.wa.needed && !c.doc.wa.created) wa.push(row('WhatsApp group for ' + tag + ' has not been created', ''));
    c.comments.forEach(function (m) { if (m.at && m.at >= since) comments.push(row('<b>' + esc(nm(m.by)) + '</b>: ' + esc(m.text), '<a href="' + clink + '" style="color:' + C.soft + '">' + tag + '</a>')); });
    c.activity.forEach(function (a) { if (a.at && a.at >= since && !/^(completed|confirmed)/.test(a.text || '')) other.push({ at: a.at, html: row('<b>' + esc(nm(a.by)) + '</b> ' + esc(a.text), tag) }); });
  });
  data.activity.forEach(function (a) { if (a.at && a.at >= since) other.push({ at: a.at, html: row('<b>' + esc(nm(a.by)) + '</b> ' + esc(a.text), '') }); });
  other.sort(function (a, b) { return b.at - a.at; });
  var dueToday = due.length || overdue.length;
  var quiet = !done.length && !dueToday;
  var html = '<h2 style="font-size:17px;margin:26px 0 2px"><a href="' + link + '" style="color:' + C.ink + '">' + esc(ev.name) + '</a></h2>' +
    '<div style="font-size:13px;color:' + C.soft + '">' + esc([ev.date ? nice(ev.date) : 'Date not set', ev.city, ev.type].filter(String).join(' · ')) + '</div>';
  if (quiet) html += '<p style="font-size:14px;margin:12px 0 0">Nothing completed, but nothing due either.</p>';
  html += block('Waiting for approval', approvals) + block('Overdue', overdue) + block('Completed since the last update', done) +
    block('Due in the next 3 days', due) + block('Not confirmed yet', unconfirmed) + block('WhatsApp groups', wa) +
    block('Questions and comments', comments) + block('Other updates', other.slice(0, 25).map(function (o) { return o.html; }));
  return { html: html, counts: { done: done.length, overdue: overdue.length, approvals: approvals.length } };
}

function personalSection(data, email, today) {
  var rows = [], soon = addDays(today, 3), link = SITE + '#/e/' + data.ev.id;
  data.cats.forEach(function (c) {
    c.tasks.forEach(function (t) {
      if (t.owner !== email || t.status === 'done') return;
      var over = t.due && t.due < today;
      if (!over && !(t.due && t.due <= soon) && t.ack) return;
      rows.push(row(esc(t.title), esc(c.name) + (t.due ? ' · ' + (over ? 'was due ' : 'due ') + nice(t.due) : '') + (t.ack ? '' : ' · please confirm you have this'), over ? C.bad : C.ink, over ? C.badBg : '#fff'));
    });
    if (c.lead === email && c.doc.approval && c.doc.approval.status === 'changes')
      rows.push(row('Changes requested on ' + esc(c.name), esc(c.doc.approval.note || ''), C.ink, C.warnBg));
    if (c.lead === email && !(c.doc.leadAck && c.doc.leadAck.email === email))
      rows.push(row('You are leading ' + esc(c.name) + ': please confirm', ''));
  });
  if (!rows.length) return '';
  return '<h2 style="font-size:17px;margin:26px 0 2px"><a href="' + link + '" style="color:' + C.ink + '">' + esc(data.ev.name) + '</a></h2>' + block('Your tasks', rows);
}

// How many days an update should cover today for a given frequency, or 0 if it is not sent today.
function windowDays(freq, dow) { // dow: 1 = Monday ... 7 = Sunday
  if (freq === 'off') return 0;
  if (freq === 'weekdays') return dow >= 6 ? 0 : (dow === 1 ? 3 : 1);
  if (freq === 'twice') return dow === 1 ? 4 : (dow === 4 ? 3 : 0);
  if (freq === 'weekly') return dow === 1 ? 7 : 0;
  return 1;
}

function sendDailyDigest() {
  var now = new Date(), today = ymd(now), dow = Number(Utilities.formatDate(now, 'Africa/Johannesburg', 'u'));
  var sinceDays = function (n) { return new Date(now.getTime() - n * 24 * 3600 * 1000); };
  var users = listDocs('users'); USERS = {};
  users.forEach(function (u) { USERS[u.id] = u; });
  var admins = users.filter(function (u) { return u.role === 'admin'; }).map(function (u) { return u.id; });
  var events = listDocs('events').filter(function (e) { return e.status !== 'archived'; })
    .sort(function (a, b) { return String(a.date || '9').localeCompare(String(b.date || '9')); });
  if (!events.length) return;
  var full = {}, personal = {}, subjectBits = {};
  events.forEach(function (ev) {
    var roles = ev.roles || {}, dg = ev.digest || {};
    var wOwner = windowDays(dg.owner || 'daily', dow), wOrg = windowDays(dg.organiser || 'daily', dow), wDel = windowDays(dg.delegate || 'daily', dow);
    if (!wOwner && !wOrg && !wDel) return;
    var data = loadEvent(ev), secs = {};
    var organisers = Object.keys(roles).filter(function (e) { return roles[e] === 'organiser'; });
    var managers = admins.concat(organisers);
    managers.forEach(function (e) {
      var w = admins.indexOf(e) !== -1 ? wOwner : wOrg;
      if (!w || (full[e] && full[e].seen[ev.id])) return;
      var sec = secs[w] || (secs[w] = eventSection(data, sinceDays(w), today));
      full[e] = full[e] || { html: '', seen: {}, done: 0, overdue: 0, approvals: 0 };
      full[e].seen[ev.id] = true; full[e].html += sec.html;
      full[e].done += sec.counts.done; full[e].overdue += sec.counts.overdue; full[e].approvals += sec.counts.approvals;
    });
    Object.keys(roles).forEach(function (e) {
      if (!wDel || managers.indexOf(e) !== -1) return;
      var p = personalSection(data, e, today); if (p) personal[e] = (personal[e] || '') + p;
    });
  });
  var dateLabel = Utilities.formatDate(now, 'Africa/Johannesburg', 'EEE d MMM');
  Object.keys(full).forEach(function (e) {
    var f = full[e], bits = [];
    if (f.approvals) bits.push(f.approvals + ' waiting for approval');
    if (f.overdue) bits.push(f.overdue + ' overdue');
    if (f.done) bits.push(f.done + ' completed');
    MailApp.sendEmail({ to: e, subject: 'Event planner update, ' + dateLabel + (bits.length ? ': ' + bits.join(', ') : ': nothing new'), htmlBody: wrap('Event planner update · ' + dateLabel, f.html), name: 'Genius Event Planner' });
  });
  Object.keys(personal).forEach(function (e) {
    MailApp.sendEmail({ to: e, subject: 'Your event tasks, ' + dateLabel, htmlBody: wrap('Your event tasks · ' + dateLabel, personal[e]), name: 'Genius Event Planner' });
  });
  logRun(now, Object.keys(full).length, Object.keys(personal).length, events.length);
}

function logRun(now, fullCount, personalCount, eventCount) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(); if (!ss) return;
    var sh = ss.getSheetByName('Digest log') || ss.insertSheet('Digest log');
    if (sh.getLastRow() === 0) sh.appendRow(['Sent at', 'Active events', 'Full updates sent', 'Personal reminders sent']);
    sh.appendRow([now, eventCount, fullCount, personalCount]);
  } catch (err) { console.warn(err); }
}

/* ---------- "you have been added" emails ---------- */
var ROLE_TEXT = { organiser: 'main organiser', lead: 'a team lead', helper: 'a helper' };
function notifyNewMembers() {
  var props = PropertiesService.getScriptProperties();
  var events = listDocs('events').filter(function (e) { return e.status !== 'archived'; });
  if (!events.length) return;
  var usersLoaded = false;
  events.forEach(function (ev) {
    var key = 'told_' + ev.id, told = JSON.parse(props.getProperty(key) || '[]'), roles = ev.roles || {};
    var fresh = Object.keys(roles).filter(function (e) { return told.indexOf(e) === -1; });
    if (!fresh.length) return;
    if (!usersLoaded) { listDocs('users').forEach(function (u) { USERS[u.id] = u; }); usersLoaded = true; }
    var link = SITE + '#/e/' + ev.id;
    fresh.forEach(function (email) {
      if (email !== ev.createdBy) {
        var mine = [];
        Object.keys(ev.cats || {}).forEach(function (id) {
          var c = ev.cats[id];
          if (c.lead === email) mine.push(row('You are leading <b>' + esc(c.name) + '</b>', ''));
          else if ((c.team || []).indexOf(email) !== -1) mine.push(row('You are on the <b>' + esc(c.name) + '</b> team', ''));
        });
        var html = '<p style="font-size:16px;margin:18px 0 6px">Hi ' + esc(nm(email).split(' ')[0]) + ',</p>' +
          '<p style="font-size:16px;margin:0 0 4px">You have been added to <b>' + esc(ev.name) + '</b> as ' + (ROLE_TEXT[roles[email]] || 'a helper') + '.</p>' +
          '<p style="font-size:14px;color:' + C.soft + ';margin:0">' + esc([ev.date ? nice(ev.date) : 'Date to be confirmed', ev.venue, ev.city].filter(String).join(' · ')) + '</p>' +
          block('Your part', mine) +
          '<p style="margin:22px 0 0"><a href="' + link + '" style="background:' + C.gold + ';color:' + C.ink + ';font-weight:bold;text-decoration:none;padding:11px 18px;border-radius:10px;display:inline-block">Open the event</a></p>';
        MailApp.sendEmail({ to: email, subject: 'You have been added to ' + ev.name, htmlBody: wrap('Genius Event Planner', html), name: 'Genius Event Planner' });
      }
      told.push(email);
    });
    props.setProperty(key, JSON.stringify(told));
  });
}
