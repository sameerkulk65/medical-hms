'use strict';
/* ===== core ===== */
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const fdate = (d) => (d ? new Date(d.length === 10 ? d + 'T00:00' : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '-');
const fdt = (d) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const todayStr = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const initials = (n = '') => n.replace('Dr. ', '').split(' ').map((w) => w[0]).slice(0, 2).join('');

const PATHS = {
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  steth: 'M5 3v6a5 5 0 0 0 10 0V3M10 14v2a5 5 0 0 0 10 0v-2M20 11a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  cal: 'M8 2v4M16 2v4M3 9h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  bed: 'M3 18V6M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5M7 11a1.5 1.5 0 1 0 0-.01',
  pill: 'M10.5 20.5a5 5 0 0 1-7-7l10-10a5 5 0 0 1 7 7zM8.5 8.5l7 7',
  nurse: 'M12 21s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.6-7 10-7 10zM12 8v6M9 11h6',
  plus: 'M12 5v14M5 12h14', moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6 4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
  x: 'M18 6 6 18M6 6l12 12', alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  cross: 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z', out: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  img: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M9 9a1 1 0 1 0 0-.01', file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6',
};
const ic = (n, s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[n]}"/></svg>`;

const S = { token: localStorage.getItem('token'), user: JSON.parse(localStorage.getItem('user') || 'null'), page: 'dashboard', data: {}, ui: {} };
const can = (...r) => S.user && (S.user.role === 'admin' || r.includes(S.user.role));

async function api(path, { method = 'GET', body, form } = {}) {
  const headers = { Authorization: 'Bearer ' + S.token };
  let payload;
  if (form) payload = form; else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch('/api' + path, { method, headers, body: payload });
  if (r.status === 401 && path !== '/auth/login') { logout(); throw new Error('Session expired'); }
  const j = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) throw new Error(j?.error || 'Request failed');
  return j;
}
function toast(msg) {
  const h = $('#toast-host'); h.innerHTML = `<div class="toast" role="status">${esc(msg)}</div>`;
  clearTimeout(toast.t); toast.t = setTimeout(() => (h.innerHTML = ''), 2600);
}
function logout() { localStorage.clear(); S.token = null; S.user = null; render(); }
const modal = (title, body, wide) => {
  $('#modal').innerHTML = `<div class="scrim" data-act="closeModalBg"><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" style="${wide ? 'width:min(820px,100%)' : ''}">
    <div class="row"><h2>${esc(title)}</h2><button class="btn icon" data-act="closeModal" aria-label="Close">${ic('x')}</button></div>${body}</div></div>`;
  hydrateImages($('#modal'));
};
const closeModal = () => ($('#modal').innerHTML = '');
const pill = (t, tone) => `<span class="pill p-${tone}">${esc(t)}</span>`;
const TONE = { Critical: 'crit', Admitted: 'info', Outpatient: 'mute', Discharged: 'ok', Improving: 'ok', Stable: 'info', Worsening: 'crit', Scheduled: 'info', 'Checked-in': 'warn', Completed: 'ok', Cancelled: 'mute', Available: 'ok', 'In surgery': 'warn', 'On leave': 'mute' };
const sp = (s) => pill(s, TONE[s] || 'mute');
const opts = (arr, sel, label = (x) => x.name, val = (x) => x._id) => arr.map((x) => `<option value="${esc(val(x))}" ${val(x) === sel ? 'selected' : ''}>${esc(label(x))}</option>`).join('');
const field = (label, name, o = {}) => `<label class="f">${esc(label)}${o.select ? `<select name="${name}" ${o.req ? 'required' : ''}>${o.select}</select>` : `<input name="${name}" type="${o.type || 'text'}" value="${esc(o.value ?? '')}" ${o.req ? 'required' : ''} ${o.min != null ? `min="${o.min}"` : ''} ${o.list ? `list="${o.list}"` : ''} placeholder="${esc(o.ph || '')}">`}</label>`;
const formObj = (f) => Object.fromEntries([...new FormData(f)].filter(([, v]) => v !== ''));

// Images and PDFs need the auth header, so fetch as blobs instead of putting a token in a URL.
async function fetchBlob(id) {
  const r = await fetch(`/api/reports/${id}/file`, { headers: { Authorization: 'Bearer ' + S.token } });
  if (!r.ok) throw new Error('Could not load file');
  return URL.createObjectURL(await r.blob());
}
function hydrateImages(root) {
  root.querySelectorAll('img[data-report]').forEach(async (img) => { try { img.src = await fetchBlob(img.dataset.report); } catch { img.alt = 'unavailable'; } });
}

/* ===== shell ===== */
const PAGES = [
  { id: 'dashboard', label: 'Dashboard', icon: 'grid', sub: "Live overview of today's hospital activity" },
  { id: 'patients', label: 'Patients', icon: 'users', sub: 'Registrations, admissions, reports and recovery' },
  { id: 'appointments', label: 'Appointments', icon: 'cal', sub: 'Bookings, check-ins and OPD assignment' },
  { id: 'doctors', label: 'Doctors', icon: 'steth', sub: 'Specialists, OPD rooms and who is in today' },
  { id: 'wards', label: 'Wards', icon: 'bed', sub: 'ICU, general and private bed map' },
  { id: 'nurses', label: 'Nurses', icon: 'nurse', sub: 'Shift roster and upcoming duty' },
  { id: 'pharmacy', label: 'Pharmacy', icon: 'pill', sub: 'Stock levels, prices and expiry' },
];
const VIEWS = {};

function render() {
  const root = $('#root');
  if (!S.token) return (root.innerHTML = loginView());
  const cur = PAGES.find((p) => p.id === S.page) || PAGES[0];
  root.innerHTML = `<div class="app">
    <aside class="side"><div class="brand"><span class="logo">${ic('cross')}</span><div><b>MediCore</b><small>Hospital System</small></div></div>
      <nav class="nav" aria-label="Main">${PAGES.map((p) => `<a href="#${p.id}" data-act="nav" data-id="${p.id}" ${S.page === p.id ? 'aria-current="page"' : ''}>${ic(p.icon)}${p.label}</a>`).join('')}</nav>
      <div class="foot"><div class="sos">${ic('alert', 16)}<span>Emergency desk <b class="mono">ext. 108</b></span></div></div></aside>
    <main class="main"><header class="top"><div><h1>${cur.label}</h1><div class="sub">${esc(cur.sub)} · ${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div></div>
      <div class="tools"><button class="btn icon" data-act="theme" aria-label="Toggle dark mode">${ic(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon')}</button>
        <div class="user"><span class="avatar">${esc(initials(S.user.name))}</span><div style="line-height:1.2"><b style="font-size:13px">${esc(S.user.name)}</b><div class="muted" style="font-size:11px;text-transform:capitalize">${esc(S.user.role)}</div></div></div>
        <button class="btn icon" data-act="logout" aria-label="Sign out">${ic('out')}</button></div></header>
      <div id="view"><div class="empty">Loading…</div></div></main></div>`;
  loadView();
}
async function loadView() {
  const v = $('#view'); const page = S.page;
  try { const html = await VIEWS[page](); if (page === S.page) { v.innerHTML = html; hydrateImages(v); } }
  catch (e) { v.innerHTML = `<div class="card"><div class="empty err">${esc(e.message)}</div></div>`; }
}
const refresh = () => loadView();

function loginView() {
  return `<div class="login"><form class="card" data-form="login" style="width:min(400px,100%);padding:26px;display:flex;flex-direction:column;gap:14px">
    <div class="brand" style="color:var(--ink);padding:0"><span class="logo">${ic('cross')}</span><div><b>MediCore</b><small class="muted">Hospital Management System</small></div></div>
    ${field('Email', 'email', { type: 'email', req: 1 })}${field('Password', 'password', { type: 'password', req: 1 })}
    <div class="err" id="login-err"></div><button class="btn primary" style="justify-content:center">Sign in</button></form></div>`;
}

/* ===== dashboard ===== */
function flowChart(flow) {
  const W = 560, H = 230, L = 30, B = 26, T = 16;
  const max = Math.max(5, ...flow.flatMap((f) => [f.admitted, f.discharged])), top = Math.ceil(max / 5) * 5;
  const bw = (W - L) / flow.length, y = (v) => T + (H - T - B) * (1 - v / top);
  const ticks = [0, 1, 2, 3, 4].map((i) => Math.round((top / 4) * i));
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Admitted and discharged patients over the last 7 days">
    ${ticks.map((t) => `<g><line x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${t}</text></g>`).join('')}
    ${flow.map((f, i) => { const x = L + i * bw + bw * 0.16, w = bw * 0.32; const d = new Date(f.date + 'T00:00').toLocaleDateString('en-IN', { weekday: 'short' });
      return `<g><rect x="${x}" y="${y(f.admitted)}" width="${w}" height="${y(0) - y(f.admitted)}" rx="3" fill="var(--brand)"/><rect x="${x + w + 3}" y="${y(f.discharged)}" width="${w}" height="${y(0) - y(f.discharged)}" rx="3" fill="var(--ok)" opacity=".7"/>
      <text x="${x + w}" y="${H - 8}" text-anchor="middle">${d}</text><text x="${x + w / 2}" y="${y(f.admitted) - 4}" text-anchor="middle">${f.admitted}</text><text x="${x + w * 1.5 + 3}" y="${y(f.discharged) - 4}" text-anchor="middle">${f.discharged}</text></g>`; }).join('')}</svg>`;
}
VIEWS.dashboard = async () => {
  const [d, roster] = await Promise.all([api('/dashboard'), api('/nurses/roster')]);
  const kpi = (icon, tone, v, l) => `<div class="card kpi"><span class="ic" style="background:var(--${tone}-soft);color:var(--${tone})">${ic(icon)}</span><div><b>${v}</b><span>${l}</span></div></div>`;
  const bedCard = (t) => { const b = d.beds.byType[t], pct = b.total ? Math.round((b.occupied / b.total) * 100) : 0;
    return `<div class="card" style="padding:14px 16px"><div class="row"><b>${t === 'ICU' ? 'ICU beds' : t === 'General' ? 'General ward' : 'Private rooms'}</b><span class="muted">${pct}% full</span></div>
      <div class="big" style="margin-top:8px">${b.occupied}<span class="muted" style="font-size:16px"> / ${b.total}</span></div><div class="muted" style="font-size:12px">${b.free} available</div>
      <div class="minibar"><i style="width:${pct}%;background:${pct > 90 ? 'var(--crit)' : 'var(--brand)'}"></i></div></div>`; };
  return `
  <div class="grid kpis">
    ${kpi('bed', 'info', d.beds.total, 'Total beds')}${kpi('bed', 'crit', d.beds.occupied, 'Occupied')}${kpi('bed', 'ok', d.beds.free, 'Available')}
    ${kpi('users', 'info', d.patients.total, 'Total patients')}${kpi('steth', 'ok', `${d.doctors.present}<span class="muted" style="font-size:14px">/${d.doctors.total}</span>`, 'Doctors present')}${kpi('cal', 'warn', d.opd.appointmentsToday, 'OPD visits today')}
  </div>
  <div class="grid cols2" style="margin-bottom:14px">${['ICU', 'General', 'Private'].map(bedCard).join('')}</div>
  <div class="grid cols" style="margin-bottom:14px">
    <div class="card"><div class="hd"><h2>Admitted vs discharged, last 7 days</h2><div class="legend"><span><i class="sw" style="background:var(--brand)"></i>Admitted ${d.week.admitted}</span><span><i class="sw" style="background:var(--ok)"></i>Discharged ${d.week.discharged}</span><span>Ratio <b>${d.week.ratio ?? '-'}</b></span></div></div><div class="bd">${flowChart(d.flow)}</div></div>
    <div class="card"><div class="hd"><h2>Alerts</h2>${d.patients.worsening ? pill(d.patients.worsening + ' worsening', 'crit') : ''}</div><div class="bd stack">
      ${d.alerts.length ? d.alerts.map((a) => `<div class="alert-item ${a.kind}"><div style="font-size:13px">${esc(a.message)}</div><div class="muted" style="font-size:11px">${fdt(a.at)}${a.kind === 'worsening' ? ` · SMS sent to ${a.sms}` : ''}</div></div>`).join('') : '<div class="empty">No alerts</div>'}</div></div>
  </div>
  <div class="grid cols" style="margin-bottom:14px">
    <div class="card"><div class="hd"><h2>Doctors in hospital, by specialty</h2></div><div class="tbl"><table><thead><tr><th>Specialty</th><th>Present</th><th>Doctors on site</th><th>OPD today</th></tr></thead><tbody>
      ${d.doctors.bySpecialty.map((s) => `<tr><td><b>${esc(s.specialty)}</b></td><td>${pill(s.present + ' / ' + s.total, s.present ? 'ok' : 'mute')}</td><td>${s.doctors.map((x) => `${esc(x.name)} <span class="muted">(${esc(x.opdRoom || '-')})</span>`).join('<br>') || '<span class="muted">None</span>'}</td><td class="mono">${s.opdToday}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No doctors yet</td></tr>'}</tbody></table></div></div>
    <div class="stack">
      <div class="card"><div class="hd"><h2>Nurses on duty</h2></div><div class="bd"><div class="row"><span>Now · ${esc(roster.now.shift)} <span class="muted">${esc(roster.now.hours)}</span></span><b>${roster.now.nurses.length}</b></div>
        <div class="row" style="margin-top:6px"><span>Next · ${esc(roster.next.shift)} <span class="muted">${esc(roster.next.hours)}</span></span><b>${roster.next.nurses.length}</b></div>
        ${roster.next.nurses.length === 0 ? '<div class="err" style="margin-top:8px">Next shift has nobody scheduled.</div>' : ''}</div></div>
      <div class="card"><div class="hd"><h2>Pharmacy watch</h2></div><div class="bd stack"><div class="row"><span>Below minimum stock</span>${pill(d.pharmacy.low, d.pharmacy.low ? 'crit' : 'ok')}</div><div class="row"><span>Expiring in 60 days</span>${pill(d.pharmacy.expiringSoon, d.pharmacy.expiringSoon ? 'warn' : 'ok')}</div><div class="row"><span>Expired</span>${pill(d.pharmacy.expired, d.pharmacy.expired ? 'crit' : 'ok')}</div></div></div>
    </div>
  </div>
  <div class="card"><div class="hd"><h2>Today's OPD: patient and department</h2></div><div class="tbl"><table><thead><tr><th>Time</th><th>Patient</th><th>OPD</th><th>Doctor</th><th>Status</th></tr></thead><tbody>
    ${d.opd.list.map((a) => `<tr><td class="mono">${esc(a.time)}</td><td>${esc(a.patient)}</td><td>${esc(a.opd)}</td><td>${esc(a.doctor)}</td><td>${sp(a.status)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No OPD appointments today</td></tr>'}</tbody></table></div></div>`;
};

/* ===== patients ===== */
VIEWS.patients = async () => {
  const { q = '', status = '' } = S.ui.patients || {};
  const list = await api(`/patients?q=${encodeURIComponent(q)}&status=${status}`);
  return `<div class="card"><div class="hd" style="padding-bottom:12px"><div class="tools">
      <input type="search" id="pt-q" aria-label="Search patients" placeholder="Search name or phone" value="${esc(q)}">
      <div class="seg">${['', 'Admitted', 'Outpatient', 'Discharged'].map((s) => `<button data-act="ptFilter" data-v="${s}" aria-pressed="${status === s}">${s || 'All'}</button>`).join('')}</div></div>
      ${can('receptionist', 'nurse') ? `<button class="btn primary" data-act="addPatient">${ic('plus', 16)}New patient</button>` : ''}</div>
    <div class="tbl"><table><thead><tr><th>Patient</th><th>Condition</th><th>OPD / Doctor</th><th>Bed</th><th>Status</th><th>Recovery</th></tr></thead><tbody>
    ${list.map((p) => `<tr class="click" data-act="openPatient" data-id="${p._id}"><td><div class="who"><span class="avatar">${esc(initials(p.name))}</span><div><b>${esc(p.name)}</b><small>${esc(p.age ?? '-')}y · ${esc(p.gender)} · ${esc(p.phone || '')}</small></div></div></td>
      <td>${esc(p.condition || '-')}</td><td>${esc(p.opd || '-')}<div class="muted" style="font-size:12px">${esc(p.doctor?.name || '')}</div></td>
      <td class="mono">${p.bed ? esc(p.bed.type + ' ' + p.bed.number) : '-'}</td><td>${sp(p.status)}</td><td>${p.status === 'Discharged' ? '-' : sp(p.recovery)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No patients found</td></tr>'}</tbody></table></div></div>`;
};
async function patientModal(id) {
  const { patient: p, reports, logs } = await api('/patients/' + id);
  const canClin = can('doctor', 'nurse');
  modal(p.name, `<div class="row"><div class="muted">${esc(p.age ?? '-')}y · ${esc(p.gender)} · ${esc(p.phone || 'no phone')}<br>${esc(p.condition || '')}</div><div class="stack" style="align-items:flex-end">${sp(p.status)}${p.status !== 'Discharged' ? sp(p.recovery) : ''}</div></div>
    <div class="row muted"><span>OPD: <b style="color:var(--ink)">${esc(p.opd || '-')}</b></span><span>Doctor: <b style="color:var(--ink)">${esc(p.doctor?.name || '-')}</b></span><span>Bed: <b style="color:var(--ink)">${p.bed ? esc(p.bed.type + ' ' + p.bed.number) : '-'}</b></span></div>
    ${canClin && p.status !== 'Discharged' ? `<div class="stack"><b>How is the patient recovering?</b><div class="hdbar">
      ${['Improving', 'Stable', 'Worsening'].map((s) => `<button class="btn rec-btn ${p.recovery === s ? 'on' : ''}" data-act="setRecovery" data-id="${p._id}" data-v="${s}">${s}</button>`).join('')}</div>
      <input id="rec-note" placeholder="Note for staff (optional), e.g. BP dropping, breathless">
      <div class="muted" style="font-size:12px">Choosing <b>Worsening</b> sends an SMS to the doctor in charge, nurses on duty and staff.</div></div>` : ''}
    <div class="stack"><div class="row"><b>Reports</b>${can('receptionist', 'doctor', 'nurse') ? `<label class="btn primary" style="cursor:pointer">${ic('img', 16)}Add report image<input type="file" id="rep-file" accept="image/png,image/jpeg,image/webp,application/pdf" data-id="${p._id}" hidden></label>` : ''}</div>
      <div class="reports">${reports.map((r) => `<div class="rep">${r.mime === 'application/pdf' ? `<button class="thumb" data-act="openReport" data-id="${r._id}" aria-label="Open ${esc(r.title)}">${ic('file', 28)}</button>` : `<img class="thumb" data-report="${r._id}" data-act="openReport" data-id="${r._id}" alt="${esc(r.title)}">`}<span title="${esc(r.title)}">${esc(r.title)}</span><span>${fdate(r.createdAt)}</span></div>`).join('') || '<span class="muted">No reports uploaded yet</span>'}</div></div>
    ${logs.length ? `<div class="stack"><b>Recovery history</b>${logs.slice(0, 6).map((l) => `<div class="row" style="font-size:13px"><span>${sp(l.status)} ${esc(l.note || '')}</span><span class="muted">${fdt(l.createdAt)} · ${esc(l.by || '')}</span></div>`).join('')}</div>` : ''}
    <div class="row" style="justify-content:flex-end;flex-wrap:wrap">
      ${p.status !== 'Admitted' && can('receptionist', 'doctor', 'nurse') ? `<button class="btn" data-act="admitPatient" data-id="${p._id}">Admit to bed</button>` : ''}
      ${p.status === 'Admitted' && can('receptionist', 'doctor') ? `<button class="btn danger" data-act="discharge" data-id="${p._id}">Discharge</button>` : ''}
    </div>`, true);
}
async function freeBedOptions() { const { beds } = await api('/beds'); return beds.filter((b) => b.status === 'free').map((b) => ({ _id: b._id, name: `${b.type} ${b.number}` })); }
async function addPatientModal() {
  const [docs, beds] = await Promise.all([api('/doctors'), freeBedOptions()]);
  modal('New patient', `<form data-form="patientAdd" class="stack"><div class="form">${field('Full name', 'name', { req: 1 })}${field('Age', 'age', { type: 'number', min: 0 })}
    ${field('Gender', 'gender', { select: '<option value="M">Male</option><option value="F">Female</option><option value="O">Other</option>' })}${field('Phone', 'phone', { ph: '10-digit mobile' })}
    ${field('Condition / reason', 'condition')}${field('Doctor (sets OPD)', 'doctor', { select: '<option value="">Select doctor</option>' + opts(docs, '', (d) => `${d.name} · ${d.specialty}`) })}
    ${field('Admit to bed (optional)', 'bedId', { select: '<option value="">Outpatient, no bed</option>' + opts(beds, '') })}</div><div class="err" id="f-err"></div>
    <div class="row" style="justify-content:flex-end"><button class="btn primary">Register</button></div></form>`);
}
async function admitModal(id) {
  const beds = await freeBedOptions();
  modal('Admit to bed', `<form data-form="admit" data-id="${id}" class="stack">${field('Free bed', 'bedId', { req: 1, select: '<option value="">Choose a bed</option>' + opts(beds, '') })}<div class="err" id="f-err"></div><div class="row" style="justify-content:flex-end"><button class="btn primary">Admit</button></div></form>`);
}

/* ===== appointments ===== */
VIEWS.appointments = async () => {
  const date = S.ui.apptDate || todayStr();
  const list = await api('/appointments?date=' + date);
  return `<div class="card"><div class="hd" style="padding-bottom:12px"><div class="tools"><label class="f" style="flex-direction:row;align-items:center;gap:8px">Date<input type="date" id="appt-date" value="${esc(date)}"></label></div>
    ${can('receptionist', 'nurse') ? `<button class="btn primary" data-act="addAppt">${ic('plus', 16)}Book appointment</button>` : ''}</div>
    <div class="tbl"><table><thead><tr><th>Time</th><th>Patient</th><th>OPD</th><th>Doctor</th><th>Type</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.map((a) => `<tr><td class="mono">${esc(a.time)}</td><td><b>${esc(a.patient?.name)}</b></td><td>${esc(a.opd || a.doctor?.specialty)}${a.doctor?.opdRoom ? ` <span class="muted">· ${esc(a.doctor.opdRoom)}</span>` : ''}</td><td>${esc(a.doctor?.name)}</td><td>${esc(a.type)}</td><td>${sp(a.status)}</td>
      <td><div class="tools">${a.status === 'Scheduled' ? `<button class="btn sm" data-act="apptStatus" data-id="${a._id}" data-v="Checked-in">Check in</button>` : ''}${['Scheduled', 'Checked-in'].includes(a.status) ? `<button class="btn sm primary" data-act="apptStatus" data-id="${a._id}" data-v="Completed">Done</button><button class="btn sm danger" data-act="apptStatus" data-id="${a._id}" data-v="Cancelled">Cancel</button>` : ''}</div></td></tr>`).join('') || '<tr><td colspan="7" class="empty">No appointments on this date</td></tr>'}</tbody></table></div></div>`;
};
async function apptModal() {
  const [pts, docs] = await Promise.all([api('/patients'), api('/doctors')]);
  modal('Book appointment', `<form data-form="apptAdd" class="stack"><div class="form">
    ${field('Patient', 'patient', { req: 1, select: '<option value="">Select patient</option>' + opts(pts, '', (p) => `${p.name} (${p.phone || 'no phone'})`) })}
    ${field('Doctor / OPD', 'doctor', { req: 1, select: '<option value="">Select doctor</option>' + opts(docs, '', (d) => `${d.name} · ${d.specialty}`) })}
    ${field('Date', 'date', { type: 'date', req: 1, value: S.ui.apptDate || todayStr() })}${field('Time', 'time', { type: 'time', req: 1, value: '10:00' })}${field('Type', 'type', { value: 'Consultation' })}</div>
    <div class="err" id="f-err"></div><div class="row" style="justify-content:flex-end"><button class="btn primary">Book</button></div></form>`);
}

/* ===== doctors ===== */
const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
VIEWS.doctors = async () => {
  const list = await api('/doctors');
  return `<div class="row" style="margin-bottom:14px"><div class="muted">${list.filter((d) => d.present).length} of ${list.length} doctors are in the hospital now</div>${can() ? `<button class="btn primary" data-act="addDoctor">${ic('plus', 16)}Add doctor</button>` : ''}</div>
  <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr))">${list.map((d) => `<div class="card doc"><div class="row"><span class="av">${esc(initials(d.name))}</span>${sp(d.status)}</div><div><b style="font-size:15px">${esc(d.name)}</b><div class="muted">${esc(d.specialty)}</div></div>
    <dl><dt>OPD room</dt><dd>${esc(d.opdRoom || '-')}</dd><dt>Fee</dt><dd>${inr(d.fee)}</dd><dt>Phone</dt><dd>${esc(d.phone || '-')}</dd></dl>
    <div class="days">${d.days.map((on, i) => `<span class="${on ? 'on' : ''}">${DAYS[i]}</span>`).join('')}</div>
    <div class="row"><span>${d.present ? pill('In hospital', 'ok') : pill('Not in', 'mute')}</span>${can('doctor', 'receptionist') ? `<button class="btn sm" data-act="togglePresent" data-id="${d._id}" data-v="${d.present ? 0 : 1}">${d.present ? 'Mark not in' : 'Mark present'}</button>` : ''}</div></div>`).join('') || '<div class="empty">No doctors</div>'}</div>`;
};
function doctorModal() {
  modal('Add doctor', `<form data-form="doctorAdd" class="stack"><div class="form">${field('Name', 'name', { req: 1, ph: 'Dr. ...' })}
    <label class="f">Specialty<input name="specialty" list="specs" required><datalist id="specs">${['Cardiology', 'Neurology', 'Psychiatry', 'Orthopedics', 'Pediatrics', 'Gynecology', 'Dermatology', 'ENT', 'General Medicine', 'Emergency'].map((s) => `<option>${s}</option>`).join('')}</datalist></label>
    ${field('OPD room', 'opdRoom')}${field('Phone (for SMS alerts)', 'phone')}${field('Fee', 'fee', { type: 'number', min: 0 })}</div><div class="err" id="f-err"></div><div class="row" style="justify-content:flex-end"><button class="btn primary">Add</button></div></form>`);
}

/* ===== wards ===== */
VIEWS.wards = async () => {
  const { beds, summary } = await api('/beds');
  const sec = (t) => { const b = beds.filter((x) => x.type === t), s = summary[t];
    return `<div class="card" style="margin-bottom:14px"><div class="hd"><h2>${t === 'General' ? 'General ward' : t === 'ICU' ? 'ICU' : 'Private rooms'}</h2><div class="legend"><span>${s.total} total</span><span><i class="sw" style="background:var(--crit)"></i>${s.occupied} occupied</span><span><i class="sw" style="background:var(--ok)"></i>${s.free} free</span><span><i class="sw" style="background:var(--warn)"></i>${s.cleaning} cleaning</span></div></div>
    <div class="bd"><div class="beds">${b.map((x) => `<button class="bed ${x.status === 'occupied' ? 'o' : x.status === 'free' ? 'f' : 'c'}" data-act="bedClick" data-id="${x._id}" data-st="${x.status}" data-p="${x.patient?._id || ''}" title="${esc(x.number + (x.patient ? ' · ' + x.patient.name : ''))}">${esc(x.number.split('-')[1] || x.number)}</button>`).join('') || '<span class="muted">No beds yet</span>'}</div>
    ${can('receptionist') ? `<div style="margin-top:12px"><button class="btn sm" data-act="addBeds" data-t="${t}">${ic('plus', 14)}Add beds</button></div>` : ''}</div></div>`; };
  return `<div class="muted" style="margin-bottom:12px">Tap a free bed to admit a patient, an occupied bed to open the patient, a cleaning bed to release it.</div>${['ICU', 'General', 'Private'].map(sec).join('')}`;
};

/* ===== nurses ===== */
VIEWS.nurses = async () => {
  const date = S.ui.rosterDate || todayStr();
  const [r, nurses] = await Promise.all([api('/nurses/roster?date=' + date), api('/nurses')]);
  const canEdit = can('nurse');
  const nowCard = (label, x, tone) => `<div class="card" style="padding:14px 16px"><div class="row"><b>${label} · ${esc(x.shift)}</b>${pill(x.hours, tone)}</div><div class="big" style="margin-top:8px">${x.nurses.length}<span class="muted" style="font-size:14px"> nurses</span></div><div class="muted" style="font-size:12px;margin-top:4px">${x.nurses.map((n) => esc(n.name)).join(', ') || 'Nobody scheduled'}</div></div>`;
  return `<div class="grid cols2" style="margin-bottom:14px">${nowCard('On duty now', r.now, 'ok')}${nowCard('Next shift', r.next, r.next.nurses.length ? 'info' : 'crit')}</div>
  <div class="card" style="margin-bottom:14px"><div class="hd" style="padding-bottom:12px"><div class="tools"><label class="f" style="flex-direction:row;align-items:center;gap:8px">Roster for<input type="date" id="roster-date" value="${esc(date)}"></label>${r.total >= 10 && r.total <= 15 ? pill(r.total + ' nurses scheduled', 'ok') : pill(r.total + ' scheduled (aim 10 to 15)', 'warn')}</div>
    ${canEdit ? `<div class="tools"><button class="btn primary" data-act="genRoster">Auto-schedule</button><button class="btn" data-act="addRoster">Add nurse to shift</button><button class="btn" data-act="addNurse">New nurse</button></div>` : ''}</div>
    <div class="bd"><div class="grid cols2">${Object.entries(r.shifts).map(([s, v]) => `<div class="shiftcol"><div class="row"><b>${s}</b><span class="muted mono">${v.hours}</span></div>
      ${v.nurses.map((n) => `<div class="nurse-chip"><span>${esc(n.name)} <span class="muted">· ${esc(n.ward)}</span></span>${canEdit ? `<button class="btn sm icon" data-act="rmShift" data-id="${n.shiftId}" aria-label="Remove ${esc(n.name)}">${ic('x', 14)}</button>` : ''}</div>`).join('') || '<div class="muted" style="margin-top:8px">Empty</div>'}</div>`).join('')}</div></div></div>
  <div class="muted">${nurses.length} active nurses in the pool.</div>`;
};
async function rosterAddModal() {
  const nurses = await api('/nurses');
  modal('Add nurse to shift', `<form data-form="rosterAdd" class="stack"><div class="form">${field('Date', 'date', { type: 'date', req: 1, value: S.ui.rosterDate || todayStr() })}
    ${field('Shift', 'shift', { select: '<option>Morning</option><option>Evening</option><option>Night</option>' })}${field('Nurse', 'nurse', { req: 1, select: '<option value="">Choose nurse</option>' + opts(nurses, '', (n) => `${n.name} · ${n.ward}`) })}</div><div class="err" id="f-err"></div><div class="row" style="justify-content:flex-end"><button class="btn primary">Add</button></div></form>`);
}

/* ===== pharmacy ===== */
VIEWS.pharmacy = async () => {
  const { q = '', filter = '' } = S.ui.pharmacy || {};
  const { medicines, summary } = await api(`/pharmacy?q=${encodeURIComponent(q)}&filter=${filter}`);
  const kpi = (tone, v, l) => `<div class="card kpi"><span class="ic" style="background:var(--${tone}-soft);color:var(--${tone})">${ic('pill')}</span><div><b>${v}</b><span>${l}</span></div></div>`;
  const ex = { expired: pill('Expired', 'crit'), soon: null, ok: null };
  return `<div class="grid kpis">${kpi('info', summary.total, 'Medicines')}${kpi('crit', summary.low, 'Below minimum (red)')}${kpi('warn', summary.expiring, 'Expiring in 60 days')}${kpi('crit', summary.expired, 'Expired')}${kpi('ok', inr(summary.value), 'Stock value')}</div>
  <div class="card"><div class="hd" style="padding-bottom:12px"><div class="tools"><input type="search" id="ph-q" aria-label="Search medicines" placeholder="Search medicine or category" value="${esc(q)}">
    <div class="seg">${[['', 'All'], ['low', 'Low stock'], ['expiring', 'Expiry issues']].map(([v, l]) => `<button data-act="phFilter" data-v="${v}" aria-pressed="${filter === v}">${l}</button>`).join('')}</div></div>
    ${can('pharmacist') ? `<button class="btn primary" data-act="addMed">${ic('plus', 16)}Add medicine</button>` : ''}</div>
    <div class="legend" style="padding:0 16px 10px"><span><i class="sw" style="background:var(--crit)"></i>Below minimum (default 200)</span><span><i class="sw" style="background:var(--ok)"></i>Well stocked (500 or more)</span></div>
    <div class="tbl"><table><thead><tr><th>Medicine</th><th>Category</th><th>Quantity</th><th>Price</th><th>Expiry</th><th></th></tr></thead><tbody>
    ${medicines.map((m) => `<tr class="${m.level === 'low' ? 'row-low' : m.level === 'high' ? 'row-high' : ''}"><td><b>${esc(m.name)}</b></td><td>${esc(m.category || '-')}</td>
      <td><span class="mono">${m.quantity}</span> ${m.level === 'low' ? pill('Below ' + m.minQty, 'crit') : m.level === 'high' ? pill('Good', 'ok') : ''}</td><td>${inr(m.price)}</td>
      <td><span class="mono">${fdate(m.expiry)}</span> ${m.expiryState === 'expired' ? pill('Expired', 'crit') : m.expiryState === 'soon' ? pill(m.daysToExpiry + ' days left', 'warn') : ''}</td>
      <td>${can('pharmacist') ? `<div class="tools"><button class="btn sm" data-act="restock" data-id="${m._id}">+ Stock</button><button class="btn sm" data-act="editMed" data-id="${m._id}">Edit</button><button class="btn sm danger" data-act="delMed" data-id="${m._id}">Delete</button></div>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nothing to show</td></tr>'}</tbody></table></div></div>`;
};
function medModal(m = {}) {
  modal(m._id ? 'Edit medicine' : 'Add medicine', `<form data-form="medSave" data-id="${esc(m._id || '')}" class="stack"><div class="form">${field('Name', 'name', { req: 1, value: m.name })}${field('Category', 'category', { value: m.category })}
    ${field('Quantity', 'quantity', { type: 'number', min: 0, req: 1, value: m.quantity ?? 0 })}${field('Price (₹)', 'price', { type: 'number', min: 0, req: 1, value: m.price ?? 0 })}
    ${field('Expiry date', 'expiry', { type: 'date', req: 1, value: m.expiry ? String(m.expiry).slice(0, 10) : '' })}${field('Minimum qty (red below)', 'minQty', { type: 'number', min: 0, value: m.minQty ?? 200 })}${field('Good qty (green from)', 'maxQty', { type: 'number', min: 0, value: m.maxQty ?? 500 })}</div>
    <div class="err" id="f-err"></div><div class="row" style="justify-content:flex-end"><button class="btn primary">Save</button></div></form>`);
}

/* ===== events ===== */
const ACT = {
  nav: (el) => { S.page = el.dataset.id; location.hash = S.page; render(); window.scrollTo(0, 0); },
  theme: () => { const d = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = d; localStorage.setItem('theme', d); render(); },
  logout, closeModal,
  closeModalBg: (el, e) => { if (e.target === el) closeModal(); },
  ptFilter: (el) => { S.ui.patients = { ...(S.ui.patients || {}), status: el.dataset.v }; refresh(); },
  addPatient: addPatientModal,
  openPatient: (el) => patientModal(el.dataset.id),
  admitPatient: (el) => admitModal(el.dataset.id),
  discharge: async (el) => { if (!confirm('Discharge this patient and release the bed?')) return; await api(`/patients/${el.dataset.id}/discharge`, { method: 'POST' }); closeModal(); toast('Patient discharged'); refresh(); },
  setRecovery: async (el) => {
    const r = await api(`/patients/${el.dataset.id}/recovery`, { method: 'POST', body: { status: el.dataset.v, note: $('#rec-note')?.value } });
    toast(el.dataset.v === 'Worsening' ? `Alert sent: ${r.smsSent}/${r.smsTotal} SMS delivered` : 'Recovery status saved');
    patientModal(el.dataset.id); refresh();
  },
  openReport: async (el) => { const w = window.open('', '_blank'); try { w.location = await fetchBlob(el.dataset.id); } catch (e) { w?.close(); toast(e.message); } },
  addAppt: apptModal,
  apptStatus: async (el) => { await api('/appointments/' + el.dataset.id, { method: 'PATCH', body: { status: el.dataset.v } }); toast('Appointment ' + el.dataset.v.toLowerCase()); refresh(); },
  addDoctor: doctorModal,
  togglePresent: async (el) => { await api('/doctors/' + el.dataset.id, { method: 'PATCH', body: { present: el.dataset.v === '1' } }); refresh(); },
  bedClick: async (el) => {
    const { st, p, id } = el.dataset;
    if (st === 'occupied' && p) return patientModal(p);
    if (st === 'cleaning') { if (can('receptionist', 'nurse')) { await api('/beds/' + id, { method: 'PATCH', body: { status: 'free' } }); toast('Bed released'); refresh(); } return; }
    if (st === 'free' && can('receptionist', 'doctor', 'nurse')) {
      const pts = (await api('/patients')).filter((x) => x.status !== 'Admitted');
      modal('Admit patient to this bed', `<form data-form="bedAdmit" data-bed="${id}" class="stack">${field('Patient', 'patient', { req: 1, select: '<option value="">Choose patient</option>' + opts(pts, '', (x) => `${x.name} · ${x.condition || x.status}`) })}<div class="err" id="f-err"></div><div class="row" style="justify-content:flex-end"><button class="btn primary">Admit</button></div></form>`);
    }
  },
  addBeds: (el) => modal('Add beds', `<form data-form="bedsAdd" data-t="${el.dataset.t}" class="stack">${field('How many beds', 'count', { type: 'number', min: 1, value: 5, req: 1 })}<div class="err" id="f-err"></div><div class="row" style="justify-content:flex-end"><button class="btn primary">Add</button></div></form>`),
  genRoster: () => modal('Auto-schedule nurses', `<form data-form="genRoster" class="stack"><div class="form">${field('Start date', 'date', { type: 'date', req: 1, value: S.ui.rosterDate || todayStr() })}${field('Nurses per day (10 to 15)', 'count', { type: 'number', min: 10, value: 12 })}${field('Days to plan ahead', 'days', { type: 'number', min: 1, value: 3 })}</div>
    <div class="muted" style="font-size:12px">Spreads nurses evenly across Morning, Evening and Night, and rotates who works each day. Replaces any existing roster for those dates.</div><div class="err" id="f-err"></div><div class="row" style="justify-content:flex-end"><button class="btn primary">Schedule</button></div></form>`),
  addRoster: rosterAddModal,
  addNurse: () => modal('New nurse', `<form data-form="nurseAdd" class="stack"><div class="form">${field('Name', 'name', { req: 1 })}${field('Phone (for SMS alerts)', 'phone')}${field('Ward', 'ward', { select: '<option>General</option><option>ICU</option><option>Private</option>' })}</div><div class="err" id="f-err"></div><div class="row" style="justify-content:flex-end"><button class="btn primary">Add</button></div></form>`),
  rmShift: async (el) => { await api('/nurses/roster/' + el.dataset.id, { method: 'DELETE' }); refresh(); },
  phFilter: (el) => { S.ui.pharmacy = { ...(S.ui.pharmacy || {}), filter: el.dataset.v }; refresh(); },
  addMed: () => medModal(),
  editMed: async (el) => { const { medicines } = await api('/pharmacy'); medModal(medicines.find((m) => m._id === el.dataset.id)); },
  delMed: async (el) => { if (!confirm('Delete this medicine?')) return; await api('/pharmacy/' + el.dataset.id, { method: 'DELETE' }); toast('Deleted'); refresh(); },
  restock: (el) => modal('Add stock', `<form data-form="restock" data-id="${el.dataset.id}" class="stack">${field('Quantity received', 'qty', { type: 'number', min: 1, value: 100, req: 1 })}<div class="row" style="justify-content:flex-end"><button class="btn primary">Add stock</button></div></form>`),
};
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  if (el.tagName === 'A') e.preventDefault();
  try { await ACT[el.dataset.act]?.(el, e); } catch (err) { toast(err.message); }
});

const FORMS = {
  login: async (f) => { const r = await api('/auth/login', { method: 'POST', body: formObj(f) }); S.token = r.token; S.user = r.user; localStorage.setItem('token', r.token); localStorage.setItem('user', JSON.stringify(r.user)); render(); },
  patientAdd: async (f) => { const b = formObj(f); if (b.age) b.age = +b.age; await api('/patients', { method: 'POST', body: b }); closeModal(); toast('Patient registered'); refresh(); },
  admit: async (f) => { await api(`/patients/${f.dataset.id}/admit`, { method: 'POST', body: formObj(f) }); closeModal(); toast('Patient admitted'); refresh(); },
  bedAdmit: async (f) => { await api(`/patients/${formObj(f).patient}/admit`, { method: 'POST', body: { bedId: f.dataset.bed } }); closeModal(); toast('Patient admitted'); refresh(); },
  apptAdd: async (f) => { await api('/appointments', { method: 'POST', body: formObj(f) }); closeModal(); toast('Appointment booked'); refresh(); },
  doctorAdd: async (f) => { const b = formObj(f); if (b.fee) b.fee = +b.fee; await api('/doctors', { method: 'POST', body: b }); closeModal(); toast('Doctor added'); refresh(); },
  bedsAdd: async (f) => { await api('/beds', { method: 'POST', body: { type: f.dataset.t, count: +formObj(f).count } }); closeModal(); toast('Beds added'); refresh(); },
  nurseAdd: async (f) => { await api('/nurses', { method: 'POST', body: formObj(f) }); closeModal(); toast('Nurse added'); refresh(); },
  rosterAdd: async (f) => { await api('/nurses/roster', { method: 'POST', body: formObj(f) }); closeModal(); refresh(); },
  genRoster: async (f) => { const b = formObj(f); const r = await api('/nurses/roster/generate', { method: 'POST', body: b }); S.ui.rosterDate = b.date; closeModal(); toast(`${r.scheduled} shifts scheduled for ${r.days} day(s)`); refresh(); },
  medSave: async (f) => { const b = formObj(f); for (const k of ['quantity', 'price', 'minQty', 'maxQty']) if (b[k] != null) b[k] = +b[k]; const id = f.dataset.id; await api('/pharmacy' + (id ? '/' + id : ''), { method: id ? 'PATCH' : 'POST', body: b }); closeModal(); toast('Saved'); refresh(); },
  restock: async (f) => { await api(`/pharmacy/${f.dataset.id}/restock`, { method: 'POST', body: { qty: +formObj(f).qty } }); closeModal(); toast('Stock added'); refresh(); },
};
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('[data-form]'); if (!f) return; e.preventDefault();
  const btn = f.querySelector('button:not([type=button])'); btn && (btn.disabled = true);
  try { await FORMS[f.dataset.form](f); }
  catch (err) { const t = $('#f-err') || $('#login-err'); if (t) t.textContent = err.message; else toast(err.message); }
  finally { btn && (btn.disabled = false); }
});
document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'rep-file' && t.files[0]) {
    const fd = new FormData(); fd.append('image', t.files[0]); fd.append('title', t.files[0].name);
    try { await api(`/patients/${t.dataset.id}/reports`, { method: 'POST', form: fd }); toast('Report uploaded'); patientModal(t.dataset.id); } catch (err) { toast(err.message); }
  }
  if (t.id === 'appt-date') { S.ui.apptDate = t.value; refresh(); }
  if (t.id === 'roster-date') { S.ui.rosterDate = t.value; refresh(); }
});
let debounce;
document.addEventListener('input', (e) => {
  const t = e.target, map = { 'pt-q': 'patients', 'ph-q': 'pharmacy' };
  if (!map[t.id]) return;
  clearTimeout(debounce);
  debounce = setTimeout(async () => {
    S.ui[map[t.id]] = { ...(S.ui[map[t.id]] || {}), q: t.value };
    await loadView(); const n = $('#' + t.id); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
  }, 300);
});

/* ===== boot ===== */
const savedTheme = localStorage.getItem('theme');
document.documentElement.dataset.theme = savedTheme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const h = location.hash.slice(1); if (PAGES.some((p) => p.id === h)) S.page = h;
addEventListener('hashchange', () => { const x = location.hash.slice(1); if (PAGES.some((p) => p.id === x) && x !== S.page) { S.page = x; render(); } });
render();
