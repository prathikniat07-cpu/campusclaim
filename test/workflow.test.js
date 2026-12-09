import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createApp } from '../server.js';
import { compare, normalize, shortlist } from '../matching.js';

const photo =
  'data:image/webp;base64,' +
  (
    await readFile(new URL('../public/assets/backpack.webp', import.meta.url))
  ).toString('base64');

async function useServer(t, gemini) {
  const directory = await mkdtemp(join(tmpdir(), 'campusclaim-test-'));
  const server = createApp({ directory, gemini }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  return function browser(mode = 'demo') {
    let cookie;
    return async (route, body) => {
      const response = await fetch(base + '/api/' + route + '?mode=' + mode, {
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { cookie } : {}),
        },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const payload = response.headers
        .get('content-type')
        .includes('application/json')
        ? await response.json()
        : await response.arrayBuffer();
      return { status: response.status, data: payload };
    };
  };
}

const item = (type, overrides = {}) => ({
  type,
  title: 'Black laptop backpack',
  description: 'Black backpack with neon zipper pulls.',
  category: 'Bags',
  location: 'Central Library',
  when: new Date(
    Date.now() - (type === 'lost' ? 65 : 35) * 60_000,
  ).toISOString(),
  photo,
  ...(type === 'found'
    ? {
        question: 'What is attached to the key loop?',
        answer: 'A red astronaut keychain',
        pickup: 'Library Reception',
      }
    : {}),
  ...overrides,
});

test('local ranking favors nearby similar reports and excludes mismatched categories', () => {
  const lost = item('lost');
  const correct = item('found');
  const distractor = item('found', {
    location: 'Sports Complex',
    description: 'Blue straps and white front pocket.',
  });
  assert(compare(lost, correct).score > compare(lost, distractor).score);
  assert.deepEqual(
    shortlist(lost, [distractor, { ...correct, category: 'Keys' }, correct]),
    [correct, distractor],
  );
  assert.equal(
    normalize('  RED! Astronaut keychain  '),
    'red astronaut keychain',
  );
});

test('seeded demo verifies privately, closes the handover, and isolates browsers', async (t) => {
  const browser = await useServer(t);
  const first = browser();
  const other = browser();
  const dashboard = (await first('dashboard')).data;
  assert.equal(dashboard.matches.length, 2);
  const [match, distractor] = dashboard.matches;
  assert(match.score > distractor.score);
  assert.equal(match.found.location, 'Central Library');
  assert(!JSON.stringify(dashboard).includes('red astronaut keychain'));
  assert.equal(match.pickup, undefined);
  assert.equal(
    (await first('matches/' + match.id + '/verify', { answer: 'Silver coin' }))
      .data.remaining,
    2,
  );
  const verified = await first('matches/' + match.id + '/verify', {
    answer: 'A RED astronaut keychain!',
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.data.match.pickup, 'Library Reception');
  const { code } = verified.data.match;
  assert.match(code, /^\d{6}$/);
  const invalidCode = code === '000001' ? '000002' : '000001';
  assert.equal(
    (await first('matches/' + match.id + '/handover', { code: invalidCode }))
      .status,
    422,
  );
  const recovered = await first('matches/' + match.id + '/handover', { code });
  assert.equal(recovered.data.match.status, 'recovered');
  assert.equal((await other('dashboard')).data.matches[0].status, 'suggested');
  assert.equal(
    (await first('dashboard')).data.reports.filter(
      (report) => report.status === 'Recovered',
    ).length,
    2,
  );
});

test('live reports automatically match with photos, limit access, and allow one verified claim', async (t) => {
  const seen = [];
  const browser = await useServer(t, async (lost, found, photos) => {
    seen.push({ lost, found, hasPhotos: photos.every(Buffer.isBuffer) });
    return { similarity: 95, summary: 'Both items have green zipper pulls.' };
  });
  const finder = browser('live');
  const first = browser('live');
  const rival = browser('live');
  await Promise.all([
    finder('dashboard'),
    first('dashboard'),
    rival('dashboard'),
  ]);
  assert.equal(
    (await first('reports', item('lost', { photo: 'invalid' }))).status,
    400,
  );
  const lost = await first('reports', item('lost'));
  assert.equal(lost.status, 201);
  await rival('reports', item('lost'));
  const found = await finder('reports', item('found'));
  assert.equal(found.data.added, 2);
  assert(seen.length >= 2 && seen.every(({ hasPhotos }) => hasPhotos));
  const target = 'photos/' + found.data.report.id;
  assert.equal((await browser('live')(target)).status, 404);
  assert.equal((await first(target)).status, 200);
  const matches = await Promise.all([first('dashboard'), rival('dashboard')]);
  assert(matches.every(({ data }) => data.matches[0].method === 'Gemini'));
  assert(
    matches.every(
      ({ data }) => !JSON.stringify(data).includes('red astronaut keychain'),
    ),
  );
  const clients = [first, rival];
  const checks = await Promise.all(
    clients.map((client, i) =>
      client('matches/' + matches[i].data.matches[0].id + '/verify', {
        answer: 'red astronaut keychain',
      }),
    ),
  );
  assert.deepEqual(checks.map((entry) => entry.status).sort(), [200, 409]);
  const winning = checks.find((entry) => entry.status === 200).data.match;
  const finderMatch = (await finder('dashboard')).data.matches[0];
  assert.equal(finderMatch.id, winning.id);
  assert.equal(finderMatch.code, undefined);
  const winnerClient =
    clients[checks.findIndex((entry) => entry.status === 200)];
  assert.equal(
    (
      await winnerClient('matches/' + winning.id + '/handover', {
        code: winning.code,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await finder('matches/' + winning.id + '/handover', {
        code: winning.code,
      })
    ).data.match.status,
    'recovered',
  );
});

test('provider failure preserves report creation and labels fallback results', async (t) => {
  const browser = await useServer(t, async () => {
    throw new Error('test provider outage');
  });
  const demo = browser();
  await demo('dashboard');
  assert.equal((await demo('demo', {})).status, 200);
  const { data } = await demo('dashboard');
  assert.equal(data.matches[0].method, 'Local signals');
  assert.equal(data.matches[0].found.id, 'sample-library');
});

test('a new lost report cannot reset failed ownership attempts against the same item', async (t) => {
  const browser = await useServer(t);
  const lost = browser('live');
  const finder = browser('live');
  await Promise.all([lost('dashboard'), finder('dashboard')]);
  await finder('reports', item('found'));
  await lost('reports', item('lost'));
  const match = (await lost('dashboard')).data.matches[0];
  for (let attempts = 0; attempts < 3; attempts++) {
    assert.equal(
      (
        await lost('matches/' + match.id + '/verify', {
          answer: 'wrong answer',
        })
      ).status,
      422,
    );
  }
  await lost(
    'reports',
    item('lost', { title: 'Black laptop backpack with buckles' }),
  );
  const next = (await lost('dashboard')).data.matches.find(
    (entry) => entry.id !== match.id,
  );
  assert.equal(next.attempts, 3);
  assert.equal(
    (
      await lost('matches/' + next.id + '/verify', {
        answer: 'red astronaut keychain',
      })
    ).status,
    429,
  );
});

test('private answers verify by meaning, not exact phrasing, but every word still counts', async (t) => {
  const browser = await useServer(t);
  const finder = browser('live');
  const claimant = browser('live');
  await Promise.all([finder('dashboard'), claimant('dashboard')]);
  await finder(
    'reports',
    item('found', { answer: 'A red astronaut keychain' }),
  );
  await claimant('reports', item('lost'));
  const match = (await claimant('dashboard')).data.matches[0];
  // Missing a significant word still fails, even though the words present
  // are an exact match for part of the answer.
  assert.equal(
    (
      await claimant('matches/' + match.id + '/verify', {
        answer: 'astronaut keychain',
      })
    ).data.remaining,
    2,
  );
  // Reordered, re-punctuated, and missing the leading article still passes:
  // every significant word is present, just not in the stored phrasing.
  const verified = await claimant('matches/' + match.id + '/verify', {
    answer: 'keychain, ASTRONAUT red!',
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.data.match.pickup, 'Library Reception');
});

test('a private answer with no significant words is rejected at creation', async (t) => {
  const browser = await useServer(t);
  const finder = browser('live');
  await finder('dashboard');
  const result = await finder('reports', item('found', { answer: 'the a an' }));
  assert.equal(result.status, 400);
});

test('shortlist still excludes a mismatched category, but includes the "Other" catch-all both ways', () => {
  const lost = item('lost');
  const correct = item('found');
  const wrongCategory = item('found', { category: 'Keys' });
  const catchAll = item('found', {
    category: 'Other',
    description: 'Unrelated item with no shared wording at all.',
  });
  const result = shortlist(lost, [wrongCategory, catchAll, correct]);
  assert(result.includes(correct));
  assert(result.includes(catchAll));
  assert(!result.includes(wrongCategory));
  const otherLost = item('lost', { category: 'Other' });
  assert(shortlist(otherLost, [correct]).includes(correct));
});

test('compare() discounts a hedged AI read and penalizes a cross-category match', () => {
  const lost = item('lost');
  const found = item('found');
  const confident = compare(lost, found, {
    similarity: 90,
    summary: 'Matches on color and zipper pulls.',
  });
  const hedged = compare(lost, found, {
    similarity: 90,
    summary: 'Matches on color, but a detail is unconfirmed.',
    caution: true,
  });
  assert(hedged.score < confident.score);
  assert.equal(hedged.caution, true);
  assert.equal(confident.caution, false);
  const mismatched = compare(lost, { ...found, category: 'Keys' });
  assert(mismatched.score < compare(lost, found).score);
  assert(
    mismatched.evidence.some((line) => line.includes('Different categories')),
  );
});

test('/healthz reports storage kind, Gemini configuration, and uptime', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'campusclaim-healthz-'));
  const server = createApp({ directory, secret: 'x'.repeat(32) }).listen(
    0,
    '127.0.0.1',
  );
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const response = await fetch(
    'http://127.0.0.1:' + server.address().port + '/healthz',
  );
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.storage, 'Local file');
  assert.equal(data.geminiConfigured, false);
  assert.equal(typeof data.uptimeSeconds, 'number');
});

test('the server exits cleanly on SIGTERM instead of being force-killed', async (t) => {
  const serverPath = fileURLToPath(new URL('../server.js', import.meta.url));
  const directory = await mkdtemp(join(tmpdir(), 'campusclaim-shutdown-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const port = 20000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: directory,
      SESSION_SECRET: 'x'.repeat(32),
    },
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
  });
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/healthz');
      if (response.ok) break;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill('SIGTERM');
  const [code, signal] = await once(child, 'exit');
  assert.equal(code, 0);
  assert.equal(signal, null);
});

test('API rejects cross-site writes, malformed JSON, unsupported content types and invalid ids', async (t) => {
  const server = createApp({
    secret: 'test-only-session-secret-for-http-rules',
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = (headers, body) =>
    fetch(url + '/api/demo', { method: 'POST', headers, body });
  assert.equal(
    (
      await post(
        { 'content-type': 'application/json', origin: 'https://other.example' },
        '{}',
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await post(
        { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
        '{}',
      )
    ).status,
    403,
  );
  const malformed = await post(
    { 'content-type': 'application/json' },
    '{"sensitive_placeholder":',
  );
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    error: 'The request is malformed.',
  });
  assert.equal(
    (await post({ 'content-type': 'text/plain' }, '{}')).status,
    415,
  );
  assert.equal(
    (await post({ 'content-type': 'application/json' }, '[]')).status,
    400,
  );
  assert.equal(
    (await fetch(url + '/api/dashboard?mode=live&mode=demo')).status,
    400,
  );
  assert.equal((await fetch(url + '/api/photos/%2F..%2F.env')).status, 404);
});

test('an upload whose declared format differs from its actual bytes is rejected', async (t) => {
  const browser = await useServer(t);
  const client = browser('live');
  const result = await client(
    'reports',
    item('lost', { photo: photo.replace('image/webp', 'image/png') }),
  );
  assert.equal(result.status, 400);
});
