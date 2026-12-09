import { workspaceMode as mode } from './http.js';
import { pickupExpired } from './pickup.js';

/** Serialize only fields the report and claim screens are allowed to receive. */
export function reportView(report, req) {
  // Existing demo sessions may predate the keys and glasses photos.
  const legacySamplePhoto =
    report.owner === 'demo-campus-desk' &&
    ['sample-keys', 'sample-glasses'].includes(report.id)
      ? report.id
      : null;
  const photo =
    report.seedImage === true
      ? 'backpack'
      : report.seedImage || legacySamplePhoto;
  return {
    id: report.id,
    type: report.type,
    title: report.title,
    description: report.description,
    category: report.category,
    location: report.location,
    when: report.when,
    created: report.created,
    mine: report.owner === req.owner,
    status: report.recovered
      ? 'Recovered'
      : report.reserved
        ? 'Pickup ready'
        : 'Open',
    image: photo
      ? '/assets/' + photo + '.webp'
      : report.features
        ? '/api/photos/' + report.id + '?mode=' + mode(req)
        : null,
  };
}

export function matchView(match, state, req, now = Date.now()) {
  const lost = state.reports[match.lost];
  const found = state.reports[match.found];
  const isOwner = lost.owner === req.owner;
  const verified = ['verified', 'recovered'].includes(match.status);
  const pickupReady = match.status === 'verified';
  const expired = pickupReady && pickupExpired(match, now);
  const stateName =
    match.status === 'suggested' &&
    ((lost.reserved && lost.reserved !== match.id) ||
      (found.reserved && found.reserved !== match.id))
      ? 'unavailable'
      : match.status;
  return {
    id: match.id,
    lost: reportView(lost, req),
    found: reportView(found, req),
    status: stateName,
    score: match.score,
    evidence: match.evidence,
    signals: match.signals,
    method: match.method,
    caution: Boolean(match.caution),
    created: match.created,
    read: Boolean(match.read),
    attempts: found.verification?.[lost.owner] ?? match.attempts,
    question: isOwner && stateName === 'suggested' ? found.question : undefined,
    pickup: verified ? found.pickup : undefined,
    code: pickupReady && !expired && isOwner ? match.code : undefined,
    pickupExpiresAt: pickupReady ? match.codeExpiresAt : undefined,
    pickupCodeExpired: expired,
    verifiedAt: match.verifiedAt,
    recoveredAt: match.recoveredAt,
    canHandover:
      pickupReady &&
      !expired &&
      (found.owner === req.owner || mode(req) === 'demo'),
  };
}
