import {
  html,
  icon,
  icons,
  displayTime,
  empty,
  badge,
  picture,
  stat,
  statuses,
  reportRows,
  matchCard,
  sectionHeading,
} from './components.js';
import { initMotion } from './motion.js';
import { candidateComparison, recoveryProgress } from './review.js';

const $ = (selector, parent = document) => parent.querySelector(selector);
const content = $('#content');
const dialog = $('#dialog');
const hero = $('#landing-hero');
const loadingMessage = content.innerHTML;
const navigation = [
  ['overview', 'Overview', 'layout-dashboard'],
  ['reports', 'Item reports', 'clipboard-list'],
  ['matches', 'Matches', 'scan-line'],
  ['inbox', 'Inbox', 'bell'],
];
const setting = () => {
  try {
    return localStorage.getItem('campusclaim-mode') === 'live'
      ? 'live'
      : 'demo';
  } catch {
    return 'demo';
  }
};
let startup = window.campusclaimStartup;
delete window.campusclaimStartup;
let data;
let workspace = setting();
let page = 'overview';
let reportFilter = 'all';
let query = '';
let activeMatch;
let apiVersion = 0;
let renderPending = false;
let toastTimer;
let currentObjectUrl;

async function api(path, body) {
  const glue = path.includes('?') ? '&' : '?';
  const response = await fetch('/api/' + path + glue + 'mode=' + workspace, {
    ...(body === undefined
      ? { signal: AbortSignal.timeout(8_000) }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
  });
  const result = await response.json();
  if (!response.ok)
    throw Object.assign(
      new Error(result.error ?? 'This action could not be completed.'),
      result,
    );
  return result;
}

function toast(message, type = 'success') {
  const el = $('#toast');
  el.className = 'toast' + (type === 'error' ? ' error' : '');
  el.innerHTML =
    icon(type === 'error' ? 'circle-alert' : 'circle-check') +
    '<span>' +
    html(message) +
    '</span>';
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
}

async function refresh({ quiet = false } = {}) {
  const version = ++apiVersion;
  try {
    let result;
    if (startup?.mode === workspace) {
      const pending = startup;
      result = await pending.result;
      if (startup === pending) startup = undefined;
      if (version !== apiVersion) return;
    }
    result ??= await api('dashboard');
    if (version !== apiVersion) return;
    const differs = JSON.stringify(data) !== JSON.stringify(result);
    data = result;
    if (!quiet || differs || renderPending) render(quiet);
  } catch {
    if (!quiet && version === apiVersion) {
      content.setAttribute('aria-busy', 'false');
      content.innerHTML = empty(
        'circle-alert',
        'Workspace unavailable',
        'Check your connection and try again.',
        '<button class="button primary" data-action="retry">Retry</button>',
      );
    }
  }
}

function navContent() {
  const unread = data.matches.filter(
    (match) => match.lost.mine && !match.read,
  ).length;
  $('#main-nav').innerHTML = navigation
    .map(
      ([id, label, symbol]) =>
        `<a href="#${id}" class="nav-link${page === id ? ' selected' : ''}"${page === id ? ' aria-current="page"' : ''}>${icon(symbol)}<span>${label}</span>${id === 'inbox' && unread ? '<b>' + unread + '</b>' : ''}</a>`,
    )
    .join('');
  $('#crumb').textContent = navigation.find(([id]) => id === page)[1];
  $('#workspace-mode').textContent =
    workspace === 'demo' ? 'Demo workspace' : 'Live workspace';
  $('#workspace-hint').textContent =
    workspace === 'demo'
      ? 'Explore with sample reports'
      : 'Shared campus matching';
  $('#top-inbox').classList.toggle('has-unread', unread > 0);
  $('#top-inbox').setAttribute(
    'aria-label',
    unread ? 'Open inbox, ' + unread + ' unread' : 'Open inbox',
  );
}

document.addEventListener(
  'error',
  (event) => {
    if (!event.target.matches?.('img[data-item-photo]')) return;
    event.target.hidden = true;
    event.target.nextElementSibling.hidden = false;
  },
  true,
);

function overview() {
  const lost = data.reports.filter(
    (entry) => entry.type === 'lost' && entry.status === 'Open',
  ).length;
  const found = data.reports.filter(
    (entry) => entry.type === 'found' && entry.status === 'Open',
  ).length;
  const open = data.matches.filter((match) => match.status === 'suggested');
  const recovered = data.matches.filter(
    (match) => match.status === 'recovered',
  ).length;
  const leading =
    open[0] ??
    data.matches.find((match) =>
      ['verified', 'recovered'].includes(match.status),
    );
  return `<section aria-label="Workspace statistics" class="stats">
      ${stat('search', 'purple', lost, 'Open lost reports')}
      ${stat('package', 'blue', found, 'Open found reports')}
      ${stat('sparkles', 'orange', open.length, 'Potential matches')}
      ${stat('shield-check', 'green', recovered, 'Recovered items')}
    </section>
    <div class="overview-grid">
      <section class="suggested">${sectionHeading('Top match', 'Your highest-ranked match.', 'matches', 'All matches')}
        ${leading ? matchCard(leading) : empty('scan-line', 'No suggestions yet', 'We’ll look for matches when a report is submitted.')}
      </section>
      <section class="activity">${sectionHeading('Recent reports', workspace === 'demo' ? 'Item activity in your demo.' : 'Your latest item activity.', 'reports', 'All reports')}
        ${reportRows(data.reports.slice(0, 4))}
        <div class="privacy-note">${icon('shield-check')}<p><strong>Private ownership checks</strong><small>Only a verified claim unlocks pickup details.</small></p></div>
      </section>
    </div>`;
}

function reportsPage() {
  return `<div class="page-heading"><div><h1>Item reports</h1><p>Browse your lost and found reports and check their progress.</p></div></div>
    <div class="toolbar"><div class="tabs" aria-label="Filter reports">
      ${[
        ['all', 'All reports'],
        ['lost', 'Lost'],
        ['found', 'Found'],
      ]
        .map(
          ([id, label]) =>
            `<button type="button" aria-pressed="${reportFilter === id}" data-filter="${id}">${label}</button>`,
        )
        .join('')}
    </div><label class="search-box">${icon('search')}<span class="visually-hidden">Search reports</span><input id="report-search" type="search" placeholder="Search items…" value="${html(query)}"></label></div>
    <div id="filtered-reports" class="full-reports">${filteredRows()}</div>`;
}

function filteredRows() {
  return reportRows(
    data.reports.filter(
      (item) =>
        (reportFilter === 'all' || reportFilter === item.type) &&
        (item.title + ' ' + item.description + ' ' + item.location)
          .toLowerCase()
          .includes(query.toLowerCase().trim()),
    ),
  );
}

function relatedCandidates(lostId) {
  return data.matches.filter(
    (match) =>
      match.lost.id === lostId &&
      ['suggested', 'screened'].includes(match.status),
  );
}

function compareButton(lostId) {
  if (relatedCandidates(lostId).length < 2) return '';
  return `<button class="button ghost" data-compare="${html(lostId)}">${icon('scan-line')} Compare candidates</button>`;
}

function matchesPage() {
  const shown = data.matches.filter((match) => match.status !== 'screened');
  const comparable = shown.find(
    (match) =>
      match.status === 'suggested' &&
      relatedCandidates(match.lost.id).length > 1,
  );
  return `<div class="page-heading"><div><h1>Matches</h1><p>Compare the evidence and verify ownership before pickup.</p></div>
    ${comparable ? compareButton(comparable.lost.id) : ''}</div>
    <div class="matches-grid">${shown.length ? shown.map(matchCard).join('') : empty('scan-line', 'No matches yet', 'Matching runs automatically as lost and found reports arrive.')}</div>`;
}

function inboxPage() {
  const messages = data.matches
    .filter((match) =>
      ['suggested', 'verified', 'recovered'].includes(match.status),
    )
    .sort((a, b) => b.created.localeCompare(a.created));
  return `<div class="page-heading"><div><h1>Inbox</h1><p>Match suggestions and pickup updates for your reports.</p></div>
    ${messages.some((match) => !match.read && match.lost.mine) ? '<button class="button ghost" data-action="read">' + icon('check') + ' Mark all read</button>' : ''}</div>
    <div class="inbox-list">${
      messages.length
        ? messages
            .map(
              (
                match,
              ) => `<button class="inbox-row" data-match="${html(match.id)}">
      <span class="stat-icon purple">${icon(match.status === 'suggested' ? 'sparkles' : 'shield-check')}</span>
      <span class="message-body"><strong>${match.status === 'suggested' ? 'Potential match found' : statuses[match.status]}</strong><small>${html(match.found.title)} · ${html(match.found.location)}</small></span>
      <span class="message-time">${displayTime(match.created)}</span>
      ${!match.read && match.lost.mine ? '<span class="unread-dot" aria-label="Unread"></span>' : ''}
      ${icon('chevron-right', 'row-arrow')}</button>`,
            )
            .join('')
        : empty(
            'inbox',
            'You’re all caught up',
            'Updates will appear here when one of your items has a match.',
          )
    }</div>`;
}

function render(quiet = false) {
  if (!data) return;
  navContent();
  if (quiet && (dialog.open || content.contains(document.activeElement))) {
    renderPending = true;
    return;
  }
  renderPending = false;
  content.innerHTML = {
    overview,
    reports: reportsPage,
    matches: matchesPage,
    inbox: inboxPage,
  }[page]();
  motion.observe(content, !quiet);
  content.setAttribute('aria-busy', 'false');
}

function navigate() {
  const requested = location.hash.slice(1);
  if (requested === 'main') return;
  page = navigation.some(([id]) => id === requested) ? requested : 'overview';
  hero.hidden = page !== 'overview';
  $('#hero-demo').hidden = workspace !== 'demo';
  $('#sidebar').classList.remove('open');
  $('.mobile-menu').setAttribute('aria-expanded', 'false');
  render();
}

function modal(title, kicker, body, extraClass = '') {
  const wasOpen = dialog.open;
  dialog.className = extraClass;
  dialog.innerHTML = `<div class="dialog-inner"><div class="dialog-header"><div><p>${html(kicker)}</p><h2 id="dialog-title" tabindex="-1">${html(title)}</h2></div>
    <button class="icon-button" data-action="close" aria-label="Close dialog">${icon('x')}</button></div>${body}</div>`;
  if (wasOpen) $('#dialog-title', dialog).focus();
  else dialog.showModal();
}

function formError(form, message) {
  const alert = $('.form-error', form);
  alert.textContent = message;
  alert.hidden = false;
}

function buttonBusy(form, text) {
  const button = form.querySelector('button[type=submit]');
  const before = button.innerHTML;
  button.disabled = true;
  button.textContent = text;
  return () => {
    button.disabled = false;
    button.innerHTML = before;
  };
}

function localCampusValue(date = new Date()) {
  return new Date(date.getTime() + 330 * 60_000).toISOString().slice(0, 16);
}

function options(values, label) {
  return (
    '<option value="">' +
    label +
    '</option>' +
    values.map((value) => '<option>' + html(value) + '</option>').join('')
  );
}

function reportForm(type = 'lost') {
  if (!data) return;
  modal(
    type === 'lost' ? 'Report a lost item' : 'Report a found item',
    workspace === 'demo' ? 'DEMO WORKSPACE' : 'CAMPUS REPORTS',
    `
    <div class="tabs form-tabs" aria-label="Report type">
      <button data-action="lost" aria-pressed="${type === 'lost'}">${icon('search')} Lost item</button>
      <button data-action="found" aria-pressed="${type === 'found'}">${icon('package')} Found item</button>
    </div>
    <form id="report-form" data-type="${type}">
      <label>Item name<input name="title" required minlength="3" maxlength="60" placeholder="e.g. Black laptop backpack"></label>
      <div class="form-columns">
        <label>Category<select name="category" required>${options(data.categories, 'Choose category')}</select></label>
        <label>Campus location<select name="location" required>${options(data.locations, 'Choose location')}</select></label>
      </div>
      <label>${type === 'lost' ? 'Last seen' : 'Found at'} <small>(IST)</small><input name="when" type="datetime-local" required value="${localCampusValue()}"></label>
      <label>Description<textarea name="description" required minlength="10" maxlength="400" rows="3" placeholder="Color, brand, and distinguishing marks"></textarea></label>
      <label class="upload"><span>${icon('image')}<span>Item photo <small>(optional)</small><small class="upload-hint">JPEG, PNG or WebP · up to 2 MB</small></span></span>
        <input name="photo" type="file" accept="image/jpeg,image/png,image/webp">
        <img id="photo-preview" alt="Photo preview" hidden><small id="upload-status" role="status"></small></label>
      ${
        type === 'found'
          ? `<fieldset><legend>${icon('lock-keyhole')} Private ownership check</legend>
        <p>Choose a detail that’s hidden from the listing and the photo.</p>
        <label>Question<input name="question" required minlength="10" maxlength="160" placeholder="What’s attached to the inner key loop?"></label>
        <label>Expected answer<input name="answer" required minlength="3" maxlength="90" autocomplete="off" placeholder="e.g. red astronaut keychain"></label>
        <label>Staffed pickup point<select name="pickup" required>${options(data.pickupPoints, 'Choose pickup point')}</select></label>
      </fieldset>`
          : ''
      }
      <p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions"><button type="button" class="button ghost" data-action="close">Cancel</button>
      <button type="submit" class="button primary">${icon('plus')} Submit report</button></div>
    </form>`,
  );
}

function matchDialog(match) {
  if (!match) return;
  activeMatch = match;
  modal(
    match.found.title,
    'MATCH DETAILS',
    `
    ${recoveryProgress(match)}
    <div class="match-comparison">
      ${[match.lost, match.found]
        .map(
          (
            item,
          ) => `<figure><div class="comparison-photo">${picture(item)}</div>
        <figcaption><strong>${item.type === 'lost' ? 'Lost report' : 'Found report'}</strong><span>${html(item.location)}</span><small>${displayTime(item.when)}</small></figcaption>
      </figure>`,
        )
        .join('')}
    </div>
    <section class="explanation"><div class="explanation-head"><h3>${icon('sparkles')} Match evidence</h3><span class="explanation-badges">${badge(match.method, 'purple')}${match.caution ? badge('Needs a closer look', 'caution') : ''}</span></div>
      <meter min="0" max="100" value="${match.score}" aria-label="Match strength"></meter>
      <ul>${match.evidence.map((line) => '<li>' + icon('check') + html(line) + '</li>').join('')}</ul>
      ${match.caution ? `<p class="caution-note">${icon('circle-alert')}The AI reviewer flagged a possible conflicting detail — double-check the evidence above before relying on this score alone.</p>` : ''}</section>
    ${
      match.status === 'suggested'
        ? `<form id="verify-form">
        <h3>${icon('shield-check')} Verify ownership</h3>
        <p class="secondary">Your answer stays private. You have ${Math.max(0, 3 - match.attempts)} ${match.attempts === 2 ? 'try' : 'tries'} left.</p>
        ${
          match.attempts < 3
            ? `<label>${html(match.question)}<input name="answer" required maxlength="90" autocomplete="off" placeholder="Enter your answer"></label>
        <p class="form-error" role="alert" hidden></p><div class="dialog-actions"><button type="submit" class="button primary">${icon('lock-keyhole')} Verify my claim</button></div>`
            : '<p class="secondary">Ask the campus desk for help with this claim.</p>'
        }
      </form>`
        : ''
    }
    ${match.status === 'screened' ? '<p class="info-line">' + icon('shield-check') + ' This candidate scored below the suggestion threshold, so ownership verification is locked.</p>' : ''}
    ${['suggested', 'screened'].includes(match.status) ? `<div class="dialog-actions">${compareButton(match.lost.id)}</div>` : ''}
    ${match.status === 'unavailable' ? '<p class="info-line">' + icon('lock-keyhole') + ' This item or lost report already has a verified claim.</p>' : ''}
    ${
      match.status === 'verified'
        ? `<section class="pickup"><h3>${icon('circle-check')} Ownership verified</h3><p>Pickup at <strong>${html(match.pickup)}</strong>.</p>
      ${
        match.pickupCodeExpired
          ? '<p>The pickup code expired. ' +
            (match.lost.mine
              ? 'Generate a new code before pickup.'
              : 'Ask the claimant to generate a new code.') +
            '</p>'
          : match.code
            ? `<div class="pickup-code"><span>Pickup code</span><strong>${html(match.code)}</strong></div>`
            : '<p>Ask the claimant to show their six-digit pickup code.</p>'
      }
      ${match.pickupExpiresAt && !match.pickupCodeExpired ? `<p>Valid until ${displayTime(match.pickupExpiresAt)} IST.</p>` : ''}
      ${
        match.pickupCodeExpired && match.lost.mine
          ? '<form id="pickup-code-form"><p class="form-error" role="alert" hidden></p><div class="dialog-actions"><button type="submit" class="button ghost">Generate new pickup code</button></div></form>'
          : ''
      }
      </section>
      ${
        match.canHandover
          ? `<form id="handover-form"><label>${workspace === 'demo' ? 'Simulate staff handover' : 'Confirm handover'}<input name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required placeholder="Six-digit pickup code"></label>
        <p class="form-error" role="alert" hidden></p><div class="dialog-actions"><button type="submit" class="button primary">${icon('package-check')} Complete pickup</button></div></form>`
          : ''
      }`
        : ''
    }
    ${match.status === 'recovered' ? '<div class="pickup"><h3>' + icon('circle-check') + ' Item recovered</h3><p>The item has been handed over and both reports are closed.</p></div>' : ''}`,
  );
}

function reportDialog(item) {
  if (!item) return;
  modal(
    item.title,
    item.type === 'lost' ? 'LOST REPORT' : 'FOUND REPORT',
    `
    <div class="detail-summary"><div class="detail-photo">${picture(item)}</div><div>${badge(item.status, item.status === 'Open' ? 'purple' : 'green')}
      <p class="item-meta">${icon('map-pin')}${html(item.location)}</p><p class="item-meta">${icon('clock')}${displayTime(item.when)}</p></div></div>
    <p class="report-description">${html(item.description)}</p>
    ${item.mine && item.status === 'Open' ? `<div class="dialog-actions"><button class="button primary" data-scan="${html(item.id)}">${icon('rotate-ccw')} Scan for matches</button></div>` : ''}
    <p class="form-error" role="alert" hidden></p>`,
  );
}

function workspaceDialog() {
  modal(
    'Workspace settings',
    'CAMPUSCLAIM',
    `<p class="secondary">Demo reports are private to this browser. In the live workspace, your reports can match items submitted by other campus users. Keep using the same browser to access your reports.</p>
    <div class="workspace-options">
      <button class="mode-option" data-mode="demo" aria-pressed="${workspace === 'demo'}"><span class="stat-icon purple">${icon('flask-conical')}</span><span><strong>Demo workspace</strong><small>Sample items and a practice pickup</small></span>${workspace === 'demo' ? icon('check') : icon('chevron-right')}</button>
      <button class="mode-option" data-mode="live" aria-pressed="${workspace === 'live'}"><span class="stat-icon green">${icon('radio')}</span><span><strong>Live workspace</strong><small>Real reports and item recovery</small></span>${workspace === 'live' ? icon('check') : icon('chevron-right')}</button>
    </div>`,
  );
}

function demoDialog() {
  modal(
    'Try the backpack case',
    'GUIDED DEMO',
    `<p class="secondary">Start a fresh sample case, compare two found backpacks, and unlock a simulated pickup.</p>
    <ol class="demo-steps"><li>Run the match scan for the missing backpack.</li><li>Try an incorrect answer, then use <strong>red astronaut keychain</strong>.</li><li>Enter the revealed six-digit code to complete the handover.</li></ol>
    <p class="info-line">${icon('circle-alert')} Starting over clears reports in this private demo workspace.</p>
    <form id="demo-form"><p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions"><button type="submit" class="button primary">${icon('sparkles')} Start fresh demo</button></div></form>`,
  );
}

function photoData(file) {
  if (!file?.size) return Promise.resolve(undefined);
  if (
    !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
    file.size > 2_000_000
  )
    return Promise.reject(
      new Error('Choose a JPEG, PNG or WebP image under 2 MB.'),
    );
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () =>
      reject(new Error('The selected file couldn’t be opened.'));
    reader.readAsDataURL(file);
  });
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  const { action, nav, filter, match, report, mode, scan, compare } =
    button.dataset;
  if (nav) location.hash = nav;
  if (filter) {
    reportFilter = filter;
    $('.tabs', content)
      .querySelectorAll('button')
      .forEach((entry) =>
        entry.setAttribute('aria-pressed', entry.dataset.filter === filter),
      );
    $('#filtered-reports').innerHTML = filteredRows();
  }
  if (match) matchDialog(data.matches.find((entry) => entry.id === match));
  if (compare) {
    const candidates = relatedCandidates(compare);
    if (candidates.length > 1)
      modal(
        'Compare candidates',
        candidates[0].lost.title,
        candidateComparison(candidates),
        'comparison-dialog',
      );
  }
  if (report) reportDialog(data.reports.find((entry) => entry.id === report));
  if (mode) {
    dialog.close();
    if (workspace === mode) return;
    workspace = mode;
    try {
      localStorage.setItem('campusclaim-mode', mode);
    } catch {
      // The selected workspace still works for the current page.
    }
    data = undefined;
    query = '';
    reportFilter = 'all';
    content.innerHTML = loadingMessage;
    $('#hero-demo').hidden = workspace !== 'demo';
    content.setAttribute('aria-busy', 'true');
    location.hash = 'overview';
    await refresh();
  }
  if (scan) {
    button.disabled = true;
    try {
      const result = await api(
        'reports/' + encodeURIComponent(scan) + '/scan',
        {},
      );
      await refresh();
      dialog.close();
      toast(
        result.added
          ? 'Found ' + result.added + ' new match suggestions.'
          : 'Scan complete. No new matching reports.',
      );
    } catch (error) {
      formError(dialog, error.message);
    } finally {
      button.disabled = false;
    }
  }
  if (action === 'close') dialog.close();
  if (action === 'workspace') workspaceDialog();
  if (action === 'demo') demoDialog();
  if (['report', 'lost', 'found'].includes(action)) {
    if (!data) await refresh();
    reportForm(action === 'found' ? 'found' : 'lost');
  }
  if (action === 'retry') await refresh();
  if (action === 'menu') {
    const open = $('#sidebar').classList.toggle('open');
    button.setAttribute('aria-expanded', String(open));
  }
  if (action === 'read') {
    button.disabled = true;
    try {
      await api('inbox/read', {});
      await refresh();
      toast('Inbox marked as read.');
    } catch (error) {
      toast(error.message, 'error');
      button.disabled = false;
    }
  }
});

document.addEventListener('input', (event) => {
  if (event.target.id !== 'report-search') return;
  query = event.target.value;
  $('#filtered-reports').innerHTML = filteredRows();
});

dialog.addEventListener('change', async (event) => {
  if (event.target.name !== 'photo') return;
  const preview = $('#photo-preview');
  const status = $('#upload-status');
  if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
  currentObjectUrl = null;
  preview.hidden = true;
  preview.removeAttribute('src');
  status.textContent = '';
  const file = event.target.files[0];
  if (!file) return;
  if (
    file.size > 2_000_000 ||
    !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
  ) {
    status.textContent = 'Choose a JPEG, PNG or WebP image under 2 MB.';
    return;
  }
  const url = URL.createObjectURL(file);
  currentObjectUrl = url;
  preview.src = url;
  try {
    await preview.decode();
    if (currentObjectUrl === url) preview.hidden = false;
  } catch {
    if (currentObjectUrl === url)
      status.textContent =
        'This photo could not be opened. Choose another file.';
  }
});

dialog.addEventListener('close', () => {
  if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
  currentObjectUrl = null;
});

dialog.addEventListener('submit', async (event) => {
  const form = event.target;
  event.preventDefault();
  const input = Object.fromEntries(new FormData(form));
  $('.form-error', form).hidden = true;
  const restore = buttonBusy(
    form,
    form.id === 'report-form' || form.id === 'demo-form'
      ? 'Scanning reports…'
      : 'Checking…',
  );
  try {
    if (form.id === 'report-form') {
      const payload = {
        ...input,
        type: form.dataset.type,
        when: new Date(input.when + ':00+05:30').toISOString(),
        photo: await photoData(input.photo),
      };
      const result = await api('reports', payload);
      await refresh();
      location.hash =
        result.added && payload.type === 'lost' ? 'matches' : 'reports';
      dialog.close();
      toast(
        result.added
          ? 'Report submitted. Matching items were found.'
          : 'Report submitted. We’ll look for incoming matches.',
      );
    }
    if (form.id === 'verify-form') {
      const result = await api(
        'matches/' + encodeURIComponent(activeMatch.id) + '/verify',
        input,
      );
      matchDialog(result.match);
      await refresh();
      toast('Ownership verified. Pickup details unlocked.');
    }
    if (form.id === 'pickup-code-form') {
      const result = await api(
        'matches/' + encodeURIComponent(activeMatch.id) + '/pickup-code',
        {},
      );
      matchDialog(result.match);
      await refresh();
      toast('New pickup code available.');
    }
    if (form.id === 'handover-form') {
      const result = await api(
        'matches/' + encodeURIComponent(activeMatch.id) + '/handover',
        input,
      );
      matchDialog(result.match);
      await refresh();
      toast('Handover complete. Item marked as recovered.');
    }
    if (form.id === 'demo-form') {
      await api('demo', {});
      await refresh();
      location.hash = 'matches';
      dialog.close();
      toast('Demo scan complete. Review the top backpack match.');
    }
  } catch (error) {
    if (form.id === 'verify-form' && typeof error.remaining === 'number') {
      activeMatch.attempts = 3 - error.remaining;
      matchDialog(activeMatch);
      const nextForm = $('#verify-form');
      if (error.remaining) {
        formError(
          nextForm,
          'That answer didn’t match. ' +
            error.remaining +
            (error.remaining === 1 ? ' try left.' : ' tries left.'),
        );
        $('input', nextForm).focus();
      } else {
        toast('No verification tries left for this match.', 'error');
      }
      await refresh();
    } else {
      formError(form, error.message);
    }
  } finally {
    restore();
  }
});

const motion = initMotion(hero);

window.addEventListener('hashchange', navigate);
icons(document);
navigate();
refresh();
setInterval(() => {
  if (!document.hidden && data && workspace === 'live')
    refresh({ quiet: true });
}, 15_000);
