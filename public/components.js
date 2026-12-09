const categoryIcon = {
  Bags: 'backpack',
  Electronics: 'headphones',
  Keys: 'key-round',
  Accessories: 'glasses',
  'Books & stationery': 'book-open',
  Other: 'package',
};
export const statuses = {
  suggested: 'Ready to verify',
  verified: 'Pickup ready',
  recovered: 'Recovered',
  unavailable: 'Claimed elsewhere',
  screened: 'Below suggestion threshold',
};
export const html = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ],
  );
export const icon = (name, className = '') =>
  `<svg class="icon ${className}" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><use href="/assets/icons.svg#${name}"></use></svg>`;
export const icons = (root) =>
  root.querySelectorAll('[data-icon]').forEach((element) => {
    if (!element.querySelector('svg'))
      element.insertAdjacentHTML('afterbegin', icon(element.dataset.icon));
  });
const shortDate = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Kolkata',
});
const shortTime = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});
export const displayTime = (value) =>
  shortDate.format(new Date(value)) + ', ' + shortTime.format(new Date(value));
export function empty(name, title, description, button = '') {
  return `<div class="empty"><span>${icon(name)}</span><h3>${title}</h3><p>${description}</p>${button}</div>`;
}

export function badge(label, color) {
  return `<span class="badge ${color}">${html(label)}</span>`;
}

export function picture(report) {
  const title = html(report.title);
  const placeholder = (message, hidden = false) =>
    `<span class="item-placeholder" role="img" aria-label="${message}: ${title}"${hidden ? ' hidden' : ''}>${icon(categoryIcon[report.category] ?? 'package')}</span>`;
  if (!report.image) return placeholder('No photo supplied');
  return `<img data-item-photo decoding="async" src="${html(report.image)}" alt="${title}">${placeholder('Photo unavailable', true)}`;
}

export function stat(symbol, color, value, label) {
  return `<article class="stat"><span class="stat-icon ${color}">${icon(symbol)}</span><div><strong>${value}</strong><span>${label}</span></div></article>`;
}

export function reportRows(reports) {
  if (!reports.length)
    return empty(
      'clipboard-list',
      'No reports here yet',
      'Create a report to start looking for a match.',
    );
  return `<div class="report-list">${reports
    .map(
      (report) => `
    <button class="report-row" data-report="${html(report.id)}">
      <span class="report-thumb">${picture(report)}</span>
      <span class="report-title"><strong>${html(report.title)}</strong><small>${icon('map-pin')}${html(report.location)}</small></span>
      ${badge(report.type === 'lost' ? 'Lost' : 'Found', report.type === 'lost' ? 'orange' : 'green')}
      <span class="report-time">${displayTime(report.when)}</span>
      ${icon('chevron-right', 'row-arrow')}
    </button>`,
    )
    .join('')}</div>`;
}

export function matchCard(match) {
  return `<article class="match-card">
    <div class="match-image">${picture(match.found)}
      <span class="score-badge">${icon('sparkles')}${match.score}/100</span>
    </div>
    <div class="match-info">
      <div class="match-top">${badge(statuses[match.status], match.status === 'verified' || match.status === 'recovered' ? 'green' : 'purple')}${match.caution ? badge('Needs a closer look', 'caution') : ''}</div>
      <h3>${html(match.found.title)}</h3>
      <p class="item-meta">${icon('map-pin')}${html(match.found.location)}<span>·</span>${displayTime(match.found.when)}</p>
      <div class="signals">${match.evidence
        .slice(0, 2)
        .map((line) => '<span>' + icon('check') + html(line) + '</span>')
        .join('')}</div>
      <button class="button subtle match-button" data-match="${html(match.id)}">${match.status === 'suggested' ? 'Review match' : 'View details'}${icon('arrow-right')}</button>
    </div>
  </article>`;
}

export function sectionHeading(title, description, target, link) {
  return `<div class="section-heading"><div><h2>${title}</h2><p>${description}</p></div>
  ${target ? `<a class="text-link" href="#${target}">${link}${icon('arrow-right')}</a>` : ''}</div>`;
}
