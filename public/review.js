import {
  badge,
  displayTime,
  html,
  icon,
  picture,
  statuses,
} from './components.js';

export function candidateComparison(candidates) {
  return `<div class="candidate-grid">${candidates
    .map((match) => {
      const { found, signals } = match;
      return `<article class="candidate">
      <div class="candidate-photo">${picture(found)}</div>
      <div class="candidate-copy">
        <h3>${html(found.title)}</h3>
        <p>${badge(String(match.score) + '/100', 'purple')} ${badge(match.method, 'purple')}</p>
        <dl>
          <div><dt>Location</dt><dd>${html(found.location)}${signals ? ' · ' + html(signals.location) : ''}</dd></div>
          <div><dt>Timing</dt><dd>${html(signals?.time ?? displayTime(found.when))}</dd></div>
          <div><dt>Item details</dt><dd>${html(signals?.item ?? found.description)}</dd></div>
        </dl>
        <p class="candidate-status">${html(statuses[match.status])}</p>
        <button class="button subtle" data-match="${html(match.id)}" aria-label="Review evidence for ${html(found.title)} at ${html(found.location)}">${icon('scan-line')} Review evidence</button>
      </div>
    </article>`;
    })
    .join('')}</div>`;
}

export function recoveryProgress(match) {
  if (['screened', 'unavailable'].includes(match.status)) return '';
  const stage =
    match.status === 'recovered' ? 3 : match.status === 'verified' ? 2 : 1;
  const steps = [
    ['Match found', match.created],
    ['Ownership verified', match.verifiedAt],
    ['Pickup complete', match.recoveredAt],
  ];
  return `<ol class="recovery-progress" aria-label="Recovery progress">
    ${steps
      .map(
        ([label, time], index) =>
          `<li${index === stage ? ' aria-current="step"' : ''} class="${index < stage ? 'completed' : ''}">
        ${icon(index < stage ? 'circle-check' : 'clock')}
        <span><strong>${label}</strong>
        <small>${time ? displayTime(time) : index < stage ? 'Complete' : index === stage ? 'Next step' : 'Pending'}</small></span>
      </li>`,
      )
      .join('')}
  </ol>`;
}
