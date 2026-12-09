import { randomInt } from 'node:crypto';

const windowMs = 24 * 60 * 60 * 1000;

/** Start a one-day pickup window without changing ownership verification. */
export function issuePickup(match, now) {
  const previous = match.code;
  let code = String(randomInt(100000, 1000000));
  while (code === previous) code = String(randomInt(100000, 1000000));
  match.code = code;
  match.codeExpiresAt = new Date(now + windowMs).toISOString();
  match.handoverAttempts = 0;
}

export function pickupExpired(match, now) {
  // Old claims had no expiry. Base their window on the verified or match time.
  const expires = match.codeExpiresAt
    ? Date.parse(match.codeExpiresAt)
    : Date.parse(match.verifiedAt ?? match.created) + windowMs;
  return !Number.isFinite(expires) || now >= expires;
}
