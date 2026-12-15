'use strict';
const $app = document.getElementById('app');
const state = { user: null, signupOpen: false, sites: [] };

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Number(n || 0).toLocaleString();
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.user) { state.user = null; render(); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// Runs an async action from a button, showing errors as a toast.
async function act(btn, fn) {
  if (btn) btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message); } finally { if (btn) btn.disabled = false; }
}

/* ---------- auth ---------- */

function renderAuth() {
  let mode = state.signupOpen && !state.hasLoggedInBefore ? 'signup' : 'login';
  const draw = () => {
    const signup = mode === 'signup';
    $app.innerHTML = `<main class="auth"><form class="card" id="auth">
      <a class="brand" style="color:var(--text);padding:0">Infin<span style="color:var(--accent)">Push</span></a>
      <h1 style="margin-top:14px">${signup ? 'Create your account' : 'Sign in'}</h1>
      <p class="muted">Web push notifications for your websites.</p>
      <label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
      <label for="password">Password</label>
      <input id="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" minlength="${signup ? 8 : 1}" required>
      <div class="error" id="err"></div>
      <div class="actions"><button class="btn primary" style="flex:1">${signup ? 'Create account' : 'Sign in'}</button></div>
      ${state.signupOpen ? `<p class="muted small" style="margin:14px 0 0">${signup ? 'Already have an account?' : 'New here?'}
        <a href="#" id="swap">${signup ? 'Sign in' : 'Create an account'}</a></p>` : ''}
    </form></main>`;
    $('#swap')?.addEventListener('click', (e) => { e.preventDefault(); mode = signup ? 'login' : 'signup'; draw(); });
    $('#auth').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('POST', `/auth/${mode}`, { email: $('#email').value, password: $('#password').value });
        await boot();
      } catch (err) { $('#err').textContent = err.message; }
    });
  };
  draw();
}

/* ---------- shell ---------- */

const NAV = [
  ['overview', 'Overview'], ['new', 'Send notification'], ['campaigns', 'Notifications'],
  ['subscribers', 'Subscribers'], ['segments', 'Segments'], ['setup', 'Setup & settings'],
];

function shell(site, page, html) {
  $app.innerHTML = `<div class="layout">
    <nav class="side">
      <a class="brand" href="#/sites">Infin<span>Push</span></a>
      ${site ? `<select id="site-pick" aria-label="Website">
        ${state.sites.map((s) => `<option value="${s.id}" ${s.id === site.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        <option value="all">All websites…</option></select>
        ${NAV.map(([k, label]) => `<a class="nav ${k === page ? 'on' : ''}" href="#/s/${site.id}/${k}">${label}</a>`).join('')}` : ''}
      <div class="spacer"></div>
      <div class="who">${esc(state.user.email)}</div>
      <a class="nav" href="#" id="logout">Sign out</a>
    </nav>
    <main class="main">${html}</main></div>`;
  $('#site-pick')?.addEventListener('change', (e) => {
    location.hash = e.target.value === 'all' ? '#/sites' : `#/s/${e.target.value}/${page}`;
  });
  $('#logout').addEventListener('click', async (e) => {
    e.preventDefault();
    await api('POST', '/auth/logout');
    state.user = null; state.hasLoggedInBefore = true;
    render();
  });
}

/* ---------- sites ---------- */

async function pageSites() {
  state.sites = (await api('GET', '/sites')).sites;
  shell(null, '', `
    <div class="head"><div><h1>Your websites</h1><p class="muted">Each website gets its own subscribers, keys and install code.</p></div></div>
    ${state.sites.length ? `<div class="card table-wrap"><table>
      <tr><th>Website</th><th>Domain</th><th class="num">Subscribers</th><th></th></tr>
      ${state.sites.map((s) => `<tr><td><b>${esc(s.name)}</b></td><td>${esc(s.domain)}</td><td class="num">${num(s.subscribers)}</td>
        <td class="num"><a class="btn sm" href="#/s/${s.id}/overview">Open</a></td></tr>`).join('')}</table></div>` : ''}
    <form class="card" id="add" style="max-width:520px">
      <h2>Add a website</h2>
      <label for="name">Name</label><input id="name" required maxlength="80" placeholder="My Store">
      <label for="domain">Domain</label><input id="domain" required placeholder="example.com">
      <label for="icon">Notification icon URL <span class="hint">(optional, square image, 192×192 or larger)</span></label>
      <input id="icon" type="url" placeholder="https://example.com/icon.png">
      <div class="actions"><button class="btn primary">Add website</button></div>
    </form>`);
  $('#add').addEventListener('submit', (e) => {
    e.preventDefault();
    act(e.submitter, async () => {
      const { site } = await api('POST', '/sites', { name: $('#name').value, domain: $('#domain').value, iconUrl: $('#icon').value });
      location.hash = `#/s/${site.id}/setup`;
    });
  });
}

/* ---------- overview ---------- */

async function pageOverview(site) {
  const s = await api('GET', `/sites/${site.id}/stats?tz=${new Date().getTimezoneOffset()}`);
  const max = Math.max(1, ...s.daily.map((d) => d.count));
  const share = (title, rows) => `<div class="card"><h2>${title}</h2>${rows.length ? rows.map((r) => `<div class="share">
    <span class="name">${esc(r.label || 'Unknown')}</span><span class="track"><i style="width:${(r.count / s.active) * 100}%"></i></span>
    <span class="v">${num(r.count)}</span></div>`).join('') : '<p class="muted">No subscribers yet.</p>'}</div>`;
  shell(site, 'overview', `
    <div class="head"><div><h1>${esc(site.name)}</h1><p class="muted">${esc(site.domain)}</p></div>
      <a class="btn primary" href="#/s/${site.id}/new">Send notification</a></div>
    ${s.active + s.unsubscribed === 0 ? `<div class="card"><h2>No subscribers yet</h2>
      <p class="muted">Install the code on ${esc(site.domain)} to start collecting subscribers.</p>
      <a class="btn" href="#/s/${site.id}/setup">Open setup</a></div>` : ''}
    <div class="grid g4">
      <div class="card stat"><div class="n">${num(s.active)}</div><div class="l">Active subscribers</div></div>
      <div class="card stat"><div class="n">${num(s.new7d)}</div><div class="l">New in 7 days · ${num(s.new24h)} today</div></div>
      <div class="card stat"><div class="n">${num(s.sent)}</div><div class="l">Notifications sent · ${num(s.campaigns)} campaigns</div></div>
      <div class="card stat"><div class="n">${pct(s.clicked, s.sent)}</div><div class="l">Click rate · ${num(s.clicked)} clicks</div></div>
    </div>
    <div class="card"><h2>New subscribers, last 30 days</h2>
      <div class="bars">${s.daily.map((d) => `<div title="${d.date}: ${d.count}" style="height:${(d.count / max) * 100}%"></div>`).join('')}</div>
      <div class="axis"><span>${s.daily[0].date}</span><span>${s.daily[s.daily.length - 1].date}</span></div></div>
    <div class="grid g3">${share('Devices', s.devices)}${share('Browsers', s.browsers)}${share('Operating systems', s.os)}</div>`);
}

/* ---------- campaigns ---------- */

async function pageCampaigns(site) {
  const { campaigns } = await api('GET', `/sites/${site.id}/campaigns`);
  shell(site, 'campaigns', `
    <div class="head"><div><h1>Notifications</h1><p class="muted">Everything sent or scheduled for ${esc(site.name)}.</p></div>
      <a class="btn primary" href="#/s/${site.id}/new">Send notification</a></div>
    <div class="card table-wrap">${campaigns.length ? `<table>
      <tr><th>Notification</th><th>Status</th><th>When</th><th class="num">Sent</th><th class="num">Delivered</th><th class="num">Clicks</th><th class="num">CTR</th><th></th></tr>
      ${campaigns.map((c) => `<tr>
        <td><b>${esc(c.title)}</b><div class="muted small">${esc(c.body).slice(0, 90)}</div>${c.source === 'api' ? '<span class="pill">API</span>' : ''}</td>
        <td><span class="pill ${c.status}">${c.status}</span></td>
        <td>${when(c.status === 'scheduled' ? c.scheduledAt : c.sentAt)}</td>
        <td class="num">${num(c.sent)}${c.failed ? `<div class="muted small">${num(c.failed)} failed</div>` : ''}</td>
        <td class="num">${num(c.delivered)}</td><td class="num">${num(c.clicked)}</td><td class="num">${pct(c.clicked, c.sent)}</td>
        <td class="num">${c.status === 'scheduled' ? `<button class="btn sm danger" data-cancel="${c.id}">Cancel</button>` : ''}</td>
      </tr>`).join('')}</table>` : '<div class="empty">Nothing sent yet.</div>'}</div>`);
  $$('[data-cancel]').forEach((b) => b.addEventListener('click', () => act(b, async () => {
    if (!confirm('Cancel this scheduled notification?')) return;
    await api('DELETE', `/sites/${site.id}/campaigns/${b.dataset.cancel}`);
    pageCampaigns(site);
  })));
  // Keep counters fresh while a send is running.
  if (campaigns.some((c) => c.status === 'sending')) {
    const here = location.hash;
    setTimeout(() => { if (location.hash === here) pageCampaigns(site).catch(() => {}); }, 3000);
  }
}

async function pageNew(site) {
  const { segments } = await api('GET', `/sites/${site.id}/segments`);
  shell(site, 'new', `
    <div class="head"><div><h1>Send notification</h1><p class="muted">To subscribers of ${esc(site.name)}.</p></div></div>
    <div class="composer">
      <form class="card" id="compose">
        <label for="title" style="margin-top:0">Title</label><input id="title" required maxlength="120" placeholder="Flash sale: 40% off today">
        <label for="body">Message</label><textarea id="body" maxlength="500" placeholder="Tap to see what's new."></textarea>
        <label for="url">Link <span class="hint">(opens when the notification is clicked)</span></label>
        <input id="url" type="url" placeholder="https://${esc(site.domain)}/">
        <div class="row">
          <div><label for="icon">Icon URL <span class="hint">(optional)</span></label><input id="icon" type="url" placeholder="${esc(site.iconUrl || 'Site icon')}"></div>
          <div><label for="image">Large image URL <span class="hint">(optional)</span></label><input id="image" type="url"></div>
        </div>
        <label>Buttons <span class="hint">(optional, shown on Chrome and Edge)</span></label>
        <div class="row"><input id="a1t" maxlength="40" placeholder="Button 1 text" aria-label="Button 1 text"><input id="a1u" type="url" placeholder="Button 1 link" aria-label="Button 1 link"></div>
        <div class="row" style="margin-top:8px"><input id="a2t" maxlength="40" placeholder="Button 2 text" aria-label="Button 2 text"><input id="a2u" type="url" placeholder="Button 2 link" aria-label="Button 2 link"></div>

        <label for="target">Audience</label>
        <select id="target"><option value="all">All subscribers</option>
          ${segments.map((s) => `<option value="${s.id}">Segment: ${esc(s.name)}</option>`).join('')}</select>
        <p class="muted small" id="reach" style="margin:6px 0 0"></p>

        <label>When</label>
        <label class="check"><input type="radio" name="when" value="now" checked>Send now</label>
        <label class="check"><input type="radio" name="when" value="later">Schedule</label>
        <input id="at" type="datetime-local" style="margin-top:8px;display:none" aria-label="Schedule time">
        <div><label class="check" style="margin-top:14px"><input type="checkbox" id="ri">Keep on screen until the subscriber interacts (desktop)</label></div>
        <div class="actions"><button class="btn primary" id="send">Send now</button></div>
      </form>
      <div class="preview"><div class="card"><h3>Preview</h3><div class="notif" id="preview"></div>
        <p class="muted small" style="margin:12px 0 0">Appearance varies by browser and operating system.</p></div></div>
    </div>`);

  const v = (id) => $(`#${id}`).value.trim();
  const preview = () => {
    const icon = v('icon') || site.iconUrl;
    const acts = [v('a1t'), v('a2t')].filter(Boolean);
    $('#preview').innerHTML = `${v('image') ? `<img class="hero" src="${esc(v('image'))}" alt="">` : ''}
      <div class="body">${icon ? `<img class="ico" src="${esc(icon)}" alt="">` : '<div class="ico"></div>'}
      <div><div class="t">${esc(v('title') || 'Notification title')}</div><div class="b">${esc(v('body') || 'Your message appears here.')}</div>
      <div class="d">${esc(site.domain)}</div></div></div>
      ${acts.length ? `<div class="acts">${acts.map((a) => `<span>${esc(a)}</span>`).join('')}</div>` : ''}`;
  };
  const target = () => (v('target') === 'all' ? { type: 'all' } : { type: 'segment', segmentId: Number(v('target')) });
  const reach = async () => {
    const { count } = await api('POST', `/sites/${site.id}/audience-count`, { target: target() });
    $('#reach').textContent = `${num(count)} subscriber${count === 1 ? '' : 's'} will receive this.`;
  };
  const later = () => $('input[name=when]:checked').value === 'later';
  $('#compose').addEventListener('input', preview);
  $('#target').addEventListener('change', () => reach().catch(() => {}));
  $$('input[name=when]').forEach((r) => r.addEventListener('change', () => {
    $('#at').style.display = later() ? '' : 'none';
    $('#send').textContent = later() ? 'Schedule' : 'Send now';
  }));
  preview();
  reach().catch(() => {});

  $('#compose').addEventListener('submit', (e) => {
    e.preventDefault();
    act($('#send'), async () => {
      if (later() && !v('at')) throw new Error('Pick a date and time');
      await api('POST', `/sites/${site.id}/campaigns`, {
        title: v('title'), body: v('body'), url: v('url'), icon: v('icon'), image: v('image'),
        actions: [{ title: v('a1t'), url: v('a1u') }, { title: v('a2t'), url: v('a2u') }],
        target: target(), requireInteraction: $('#ri').checked,
        scheduleAt: later() ? new Date(v('at')).getTime() : null,
      });
      toast(later() ? 'Notification scheduled' : 'Notification is being sent');
      location.hash = `#/s/${site.id}/campaigns`;
    });
  });
}

/* ---------- subscribers ---------- */

async function pageSubscribers(site, page = 1) {
  const d = await api('GET', `/sites/${site.id}/subscribers?page=${page}`);
  const pages = Math.max(1, Math.ceil(d.total / d.pageSize));
  shell(site, 'subscribers', `
    <div class="head"><div><h1>Subscribers</h1><p class="muted">${num(d.total)} active on ${esc(site.name)}.</p></div></div>
    <div class="card table-wrap">${d.subscribers.length ? `<table>
      <tr><th>Subscribed</th><th>Device</th><th>Browser</th><th>Location</th><th>Tags</th><th>Last seen</th></tr>
      ${d.subscribers.map((s) => `<tr><td>${when(s.createdAt)}</td><td style="text-transform:capitalize">${esc(s.device)} · ${esc(s.os)}</td>
        <td>${esc(s.browser)}</td><td>${esc([s.country, s.timezone].filter(Boolean).join(' · ') || '—')}</td>
        <td>${s.tags.map((t) => `<span class="pill">${esc(t)}</span>`).join('') || '—'}</td><td>${when(s.lastSeenAt)}</td></tr>`).join('')}
      </table>` : '<div class="empty">No subscribers yet. Install the code from Setup to start collecting them.</div>'}</div>
    ${pages > 1 ? `<div class="actions"><button class="btn" id="prev" ${page <= 1 ? 'disabled' : ''}>Previous</button>
      <span class="muted" style="align-self:center">Page ${page} of ${pages}</span>
      <button class="btn" id="next" ${page >= pages ? 'disabled' : ''}>Next</button></div>` : ''}`);
  $('#prev')?.addEventListener('click', () => pageSubscribers(site, page - 1));
  $('#next')?.addEventListener('click', () => pageSubscribers(site, page + 1));
}

/* ---------- segments ---------- */

async function pageSegments(site) {
  const [{ segments }, facets] = await Promise.all([api('GET', `/sites/${site.id}/segments`), api('GET', `/sites/${site.id}/facets`)]);
  const describe = (r) => [
    r.tags.length && `tag: ${r.tags.join(' or ')}`, r.devices.length && `device: ${r.devices.join(', ')}`,
    r.browsers.length && `browser: ${r.browsers.join(', ')}`, r.os.length && `OS: ${r.os.join(', ')}`,
    r.subscribedWithinDays && `subscribed in last ${r.subscribedWithinDays} days`,
  ].filter(Boolean).join(' · ');
  const checks = (name, values) => values.map((x) => `<label class="check"><input type="checkbox" name="${name}" value="${esc(x)}">${esc(x)}</label>`).join('');
  shell(site, 'segments', `
    <div class="head"><div><h1>Segments</h1><p class="muted">Groups of subscribers you can target when sending.</p></div></div>
    <div class="card table-wrap">${segments.length ? `<table><tr><th>Segment</th><th>Conditions</th><th class="num">Subscribers</th><th></th></tr>
      ${segments.map((s) => `<tr><td><b>${esc(s.name)}</b></td><td>${esc(describe(s.rules))}</td><td class="num">${num(s.count)}</td>
        <td class="num"><button class="btn sm danger" data-del="${s.id}">Delete</button></td></tr>`).join('')}</table>` : '<div class="empty">No segments yet.</div>'}</div>
    <form class="card" id="seg" style="max-width:640px">
      <h2>New segment</h2>
      <p class="muted">Subscribers must match every condition you fill in.</p>
      <label for="sname">Name</label><input id="sname" required maxlength="80" placeholder="Mobile sports fans">
      <label for="stags">Tags <span class="hint">(comma separated, matches any)</span></label>
      <input id="stags" placeholder="sports, news" list="taglist">
      <datalist id="taglist">${facets.tags.map((t) => `<option value="${esc(t.tag)}">`).join('')}</datalist>
      ${facets.tags.length ? `<p class="muted small" style="margin:6px 0 0">In use: ${facets.tags.slice(0, 12).map((t) => `${esc(t.tag)} (${t.count})`).join(', ')}</p>` : ''}
      <label>Device</label>${checks('devices', ['desktop', 'mobile', 'tablet'])}
      ${facets.browsers.length ? `<label>Browser</label>${checks('browsers', facets.browsers)}` : ''}
      ${facets.os.length ? `<label>Operating system</label>${checks('os', facets.os)}` : ''}
      <label for="sdays">Subscribed in the last <span class="hint">(days, optional)</span></label>
      <input id="sdays" type="number" min="1" max="3650" style="max-width:140px">
      <div class="actions"><button class="btn primary">Create segment</button></div>
    </form>`);
  const picked = (name) => $$(`input[name=${name}]:checked`).map((i) => i.value);
  $('#seg').addEventListener('submit', (e) => {
    e.preventDefault();
    act(e.submitter, async () => {
      await api('POST', `/sites/${site.id}/segments`, {
        name: $('#sname').value,
        rules: {
          tags: $('#stags').value.split(',').map((t) => t.trim()).filter(Boolean),
          devices: picked('devices'), browsers: picked('browsers'), os: picked('os'),
          subscribedWithinDays: Number($('#sdays').value) || 0,
        },
      });
      toast('Segment created');
      pageSegments(site);
    });
  });
  $$('[data-del]').forEach((b) => b.addEventListener('click', () => act(b, async () => {
    if (!confirm('Delete this segment?')) return;
    await api('DELETE', `/sites/${site.id}/segments/${b.dataset.del}`);
    pageSegments(site);
  })));
}

/* ---------- setup ---------- */

async function pageSetup(site) {
  const origin = location.origin;
  const c = site.config, p = c.prompt, w = c.welcome;
  const snippet = `<script src="${origin}/sdk/push.js" data-key="${site.appKey}" async></script>`;
  const sw = `importScripts('${origin}/sdk/sw.js');`;
  const curl = `curl -X POST ${origin}/api/v1/notifications \\
  -H "Authorization: Bearer ${site.apiKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"Hello","body":"Sent from the API","url":"https://${site.domain}/"}'`;
  shell(site, 'setup', `
    <div class="head"><div><h1>Setup & settings</h1><p class="muted">${esc(site.name)} · ${esc(site.domain)}</p></div></div>
    <div class="card"><h2>Install on ${esc(site.domain)}</h2>
      <ol class="steps">
        <li><b>Add the service worker file.</b> Create a file named <code>${esc(c.swPath.slice(1))}</code> in the root folder of the website,
          so it opens at <code>https://${esc(site.domain)}${esc(c.swPath)}</code>, with this single line:
          <pre class="code" id="sw-code">${esc(sw)}</pre>
          <button class="btn sm" data-copy="sw-code">Copy</button> <button class="btn sm" id="sw-dl">Download file</button></li>
        <li><b>Add the script to every page</b>, just before <code>&lt;/head&gt;</code>:
          <pre class="code" id="snip-code">${esc(snippet)}</pre><button class="btn sm" data-copy="snip-code">Copy</button></li>
        <li><b>Visit the website over HTTPS</b> and allow notifications. You will appear under Subscribers.</li>
      </ol>
      <p class="muted">Want to try it first? <a href="/demo.html?key=${esc(site.appKey)}" target="_blank" rel="noopener">Open the test page</a> and subscribe there.</p>
    </div>

    <form class="card" id="settings">
      <h2>Website</h2>
      <div class="row"><div><label for="name">Name</label><input id="name" required maxlength="80" value="${esc(site.name)}"></div>
        <div><label for="domain">Domain</label><input id="domain" required value="${esc(site.domain)}"></div></div>
      <label for="icon">Default notification icon URL</label><input id="icon" type="url" value="${esc(site.iconUrl)}">
      <label for="swpath">Service worker path <span class="hint">(change only if the site already has its own service worker)</span></label>
      <input id="swpath" value="${esc(c.swPath)}">
      <div><label class="check" style="margin-top:14px"><input type="checkbox" id="utm" ${c.utm ? 'checked' : ''}>Add UTM tracking parameters to links</label></div>

      <h2 style="margin-top:26px">Opt-in prompt</h2>
      <div class="row">
        <div><label for="ptype">Style</label><select id="ptype">
          <option value="box" ${p.type === 'box' ? 'selected' : ''}>Branded box, then browser prompt</option>
          <option value="native" ${p.type === 'native' ? 'selected' : ''}>Browser prompt only</option></select></div>
        <div><label for="pdelay">Show after (seconds)</label><input id="pdelay" type="number" min="0" max="600" value="${p.delay}"></div>
        <div><label for="prep">Ask again after (days)</label><input id="prep" type="number" min="0" max="365" value="${p.repromptDays}"></div>
      </div>
      <label for="ptitle">Box title</label><input id="ptitle" maxlength="80" value="${esc(p.title)}">
      <label for="pmsg">Box message</label><input id="pmsg" maxlength="200" value="${esc(p.message)}">
      <div class="row">
        <div><label for="pallow">Allow button</label><input id="pallow" maxlength="20" value="${esc(p.allowText)}"></div>
        <div><label for="pdeny">Dismiss button</label><input id="pdeny" maxlength="20" value="${esc(p.denyText)}"></div>
        <div><label for="pcolor">Button color</label><input id="pcolor" type="color" value="${esc(p.color)}"></div>
      </div>

      <h2 style="margin-top:26px">Welcome notification</h2>
      <label class="check"><input type="checkbox" id="won" ${w.enabled ? 'checked' : ''}>Send a notification right after someone subscribes</label>
      <label for="wtitle">Title</label><input id="wtitle" maxlength="120" value="${esc(w.title)}">
      <label for="wbody">Message</label><input id="wbody" maxlength="500" value="${esc(w.body)}">
      <label for="wurl">Link</label><input id="wurl" type="url" value="${esc(w.url)}" placeholder="https://${esc(site.domain)}/">
      <div class="actions"><button class="btn primary">Save settings</button></div>
    </form>

    <div class="card"><h2>REST API</h2>
      <p class="muted">Send notifications from your own backend, CMS or automation tool. Keep this key secret.</p>
      <pre class="code" id="key-code">${esc(site.apiKey)}</pre>
      <button class="btn sm" data-copy="key-code">Copy key</button> <button class="btn sm danger" id="rotate">Generate new key</button>
      <pre class="code" id="curl-code" style="margin-top:14px">${esc(curl)}</pre><button class="btn sm" data-copy="curl-code">Copy</button>
      <p class="muted small">Optional fields: <code>icon</code>, <code>image</code>, <code>actions</code> ([{title, url}]), <code>scheduleAt</code> (ISO time),
        <code>ttl</code> (seconds), <code>requireInteraction</code>, <code>target</code> ({"type":"segment","segmentId":1} or
        {"type":"rules","rules":{"tags":["news"]}}).</p>
    </div>

    <div class="card"><h2>JavaScript API</h2>
      <p class="muted">Available on pages where the script is installed.</p>
      <pre class="code">InfinPush.addTags(['sports', 'premium']);   // tag this visitor for segments
InfinPush.removeTags(['premium']);
InfinPush.showPrompt();                      // show the opt-in prompt now, e.g. from your own button
InfinPush.isSubscribed().then(console.log);
InfinPush.unsubscribe();</pre></div>

    <div class="card"><h2>Delete website</h2><p class="muted">Removes this website with all its subscribers and history. This cannot be undone.</p>
      <button class="btn danger" id="del">Delete ${esc(site.name)}</button></div>`);

  $$('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    await navigator.clipboard.writeText($(`#${b.dataset.copy}`).textContent);
    toast('Copied');
  }));
  $('#sw-dl').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`${sw}\n`], { type: 'application/javascript' }));
    a.download = c.swPath.split('/').pop();
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('#settings').addEventListener('submit', (e) => {
    e.preventDefault();
    act(e.submitter, async () => {
      await api('PATCH', `/sites/${site.id}`, {
        name: $('#name').value, domain: $('#domain').value, iconUrl: $('#icon').value,
        config: {
          swPath: $('#swpath').value, utm: $('#utm').checked,
          prompt: {
            type: $('#ptype').value, delay: Number($('#pdelay').value), repromptDays: Number($('#prep').value),
            title: $('#ptitle').value, message: $('#pmsg').value, allowText: $('#pallow').value, denyText: $('#pdeny').value, color: $('#pcolor').value,
          },
          welcome: { enabled: $('#won').checked, title: $('#wtitle').value, body: $('#wbody').value, url: $('#wurl').value },
        },
      });
      toast('Settings saved');
      render();
    });
  });
  $('#rotate').addEventListener('click', (e) => act(e.target, async () => {
    if (!confirm('Generate a new API key? The current key stops working immediately.')) return;
    await api('PATCH', `/sites/${site.id}`, { rotateApiKey: true });
    render();
  }));
  $('#del').addEventListener('click', (e) => act(e.target, async () => {
    if (prompt(`Type the website name (${site.name}) to delete it and all its subscribers.`) !== site.name) return;
    await api('DELETE', `/sites/${site.id}`);
    location.hash = '#/sites';
  }));
}

/* ---------- router ---------- */

const PAGES = { overview: pageOverview, campaigns: pageCampaigns, new: pageNew, subscribers: pageSubscribers, segments: pageSegments, setup: pageSetup };

async function render() {
  if (!state.user) return renderAuth();
  const m = /^#\/s\/(\d+)\/(\w+)/.exec(location.hash);
  try {
    if (m && PAGES[m[2]]) {
      state.sites = (await api('GET', '/sites')).sites;
      const site = state.sites.find((s) => s.id === Number(m[1]));
      if (!site) { location.hash = '#/sites'; return; }
      await PAGES[m[2]](site);
    } else if (!location.hash && (state.sites = (await api('GET', '/sites')).sites).length === 1) {
      location.hash = `#/s/${state.sites[0].id}/overview`;
    } else {
      await pageSites();
    }
  } catch (e) {
    if (state.user) toast(e.message);
  }
}

async function boot() {
  const me = await api('GET', '/auth/me');
  state.user = me.user;
  state.signupOpen = me.signupOpen;
  render();
}

window.addEventListener('hashchange', render);
boot();
