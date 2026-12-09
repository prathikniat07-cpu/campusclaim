import assert from 'node:assert/strict';

const origin = new URL(process.argv[2]).origin;
assert.match(origin, /^https?:\/\//);
const requireGemini = process.argv.includes('--require-gemini');
const healthResponse = await fetch(origin + '/healthz', {
  signal: AbortSignal.timeout(20_000),
});
assert.equal(healthResponse.status, 200);
const health = await healthResponse.json();
assert(health.ok);
if (requireGemini)
  assert(health.geminiConfigured, 'Gemini should be configured');

let cookie;
async function request(route, body, expected = 200) {
  const response = await fetch(origin + '/api/' + route + '?mode=demo', {
    signal: AbortSignal.timeout(30_000),
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body ? { 'content-type': 'application/json', origin } : {}),
    },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  assert.equal(response.status, expected, route);
  cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  return response.json();
}

await request('dashboard');
await request('demo', {});
const comparison = await request('dashboard');
const library = comparison.matches.find(
  (match) => match.found.location === 'Central Library',
);
const sports = comparison.matches.find(
  (match) => match.found.location === 'Sports Complex',
);
assert(
  library && sports,
  'Both demo backpacks should have comparison evidence',
);
assert(library.score > sports.score);
if (requireGemini) assert.equal(library.method, 'Gemini');
assert.equal(library.pickup, undefined);
const route = 'matches/' + encodeURIComponent(library.id);
assert.equal(
  (await request(route + '/verify', { answer: 'silver coin' }, 422)).remaining,
  2,
);
const verified = (
  await request(route + '/verify', { answer: 'red astronaut keychain' })
).match;
assert.equal(verified.status, 'verified');
assert.equal(verified.pickup, 'Library Reception');
assert.match(verified.code, /^\d{6}$/);
assert(verified.pickupExpiresAt && verified.verifiedAt);
const recovered = (await request(route + '/handover', { code: verified.code }))
  .match;
assert.equal(recovered.status, 'recovered');
assert(recovered.recoveredAt);
assert.equal(recovered.code, undefined);

console.log(
  JSON.stringify(
    {
      url: origin,
      storage: health.storage,
      provider: library.method,
      comparison: [
        { location: library.found.location, score: library.score },
        {
          location: sports.found.location,
          score: sports.score,
          status: sports.status,
        },
      ],
      incorrectAnswerRejected: true,
      recovered: true,
    },
    null,
    2,
  ),
);
