import express from 'express';
import compression from 'compression';
import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.js';
import {
  errorResponse,
  fail,
  readText as text,
  validMatchId,
  validReportId,
  validateApiRequest,
  validateBody,
  workspaceMode as mode,
} from './lib/http.js';
import {
  homePage,
  publicDir,
  samplePhoto,
  scriptHash,
  styleHash,
} from './lib/site.js';
import { createScanner } from './lib/scan.js';
import { createDemoFixtures } from './lib/fixtures.js';
import { matchView, reportView } from './lib/views.js';
import { issuePickup, pickupExpired } from './lib/pickup.js';
import {
  answerKey,
  createGemini,
  normalize,
  preparePhoto,
} from './matching.js';

// Cloud Run (and Cloud Logging generally) parses a JSON stdout/stderr line
// with a "severity" field into a structured, filterable, alertable log
// entry; plain text just becomes an opaque TextPayload. Locally there's no
// log viewer doing that parsing, so keep it human-readable there instead.
const structuredLogs = Boolean(process.env.K_SERVICE || process.env.VERCEL);
function log(severity, message, fields = {}) {
  const sink = severity === 'ERROR' ? console.error : console.log;
  if (structuredLogs) sink(JSON.stringify({ severity, message, ...fields }));
  else sink('[' + severity + ']', message, fields);
}

const hour = 3_600_000;
const categories = [
  'Bags',
  'Electronics',
  'Keys',
  'Accessories',
  'Books & stationery',
  'Other',
];
const locations = [
  'Central Library',
  'Academic Block',
  'Student Cafeteria',
  'Sports Complex',
  'Main Gate',
  'Hostel Block',
];
const pickupPoints = [
  'Student Help Desk',
  'Main Gate Security',
  'Library Reception',
];
const equals = (a, b) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const normalizeAnswer = (value) =>
  normalize(value).replace(/^(?:a|an|the) /, '');
const iso = (timestamp) => new Date(timestamp).toISOString();

function persistentSecret(directory) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (
    process.env.K_SERVICE ||
    process.env.VERCEL ||
    process.env.CAMPUSCLAIM_GCP_PROJECT
  ) {
    throw new Error('Set a strong SESSION_SECRET for shared cloud instances.');
  }
  mkdirSync(directory, { recursive: true });
  const path = join(directory, '.session-key');
  try {
    writeFileSync(path, randomBytes(32).toString('hex'), {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return readFileSync(path, 'utf8');
}

function googleCredentials() {
  const value = process.env.GOOGLE_CLOUD_CREDENTIALS_JSON;
  if (!value) return undefined;
  try {
    const { type, client_email, private_key } = JSON.parse(value);
    if (
      type !== 'service_account' ||
      typeof client_email !== 'string' ||
      !client_email ||
      typeof private_key !== 'string' ||
      !private_key.startsWith('-----BEGIN PRIVATE KEY-----')
    ) {
      throw new Error();
    }
    return { client_email, private_key };
  } catch {
    throw new Error(
      'GOOGLE_CLOUD_CREDENTIALS_JSON must contain a valid service account JSON key.',
    );
  }
}

export function createApp(options = {}) {
  const now = options.now ?? Date.now;
  const directory =
    options.directory ?? resolve(process.env.DATA_DIR ?? '.data');
  const project = process.env.CAMPUSCLAIM_GCP_PROJECT;
  const credentials = googleCredentials();
  const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
  if (
    process.env.VERCEL &&
    !options.store &&
    !(project ? credentials : blobToken)
  ) {
    throw new Error(
      'Connect a private Vercel Blob store or configure Firestore for persistent storage.',
    );
  }
  const secret = options.secret ?? persistentSecret(directory);
  if (Buffer.byteLength(secret) < 32)
    throw new Error('SESSION_SECRET must be at least 32 bytes.');
  const store =
    options.store ??
    createStore({ project, credentials, blobToken, directory });
  const gemini =
    options.gemini ??
    createGemini({
      project: process.env.VERTEX_PROJECT ?? project,
      credentials,
      key: process.env.GEMINI_API_KEY,
      model: process.env.GEMINI_MODEL,
      location: process.env.VERTEX_LOCATION,
    });
  const scan = createScanner({
    store,
    gemini,
    onFallback: (reason) =>
      log('WARNING', 'Match analysis used local scoring', { reason }),
  });
  const digest = (...values) =>
    createHmac('sha256', secret).update(JSON.stringify(values)).digest('hex');
  const { sampleLost, seed } = createDemoFixtures(digest);
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': `default-src 'self'; script-src 'self' 'sha256-${scriptHash}'; style-src 'self' 'sha256-${styleHash}'; img-src 'self' blob:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    next();
  });
  let probeExpires = 0;
  let storageProbe;
  function storeHealthy() {
    if (store.kind === 'Local file') return true;
    if (Date.now() >= probeExpires) {
      probeExpires = Date.now() + 30_000;
      storageProbe = store.read('healthz-probe').then(
        () => true,
        () => {
          log('ERROR', 'Storage health probe failed');
          return false;
        },
      );
    }
    return storageProbe;
  }
  app.get('/healthz', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const healthy = await storeHealthy();
    res.status(healthy ? 200 : 503).json({
      ok: healthy,
      storage: store.kind,
      geminiConfigured: Boolean(gemini),
      uptimeSeconds: Math.round(process.uptime()),
    });
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    validateApiRequest(
      req,
      Boolean(process.env.K_SERVICE || process.env.VERCEL),
    );
    const token = req.headers.cookie?.match(
      /(?:^|;\s*)cc_session=([a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/,
    );
    if (token && equals(digest('session', token[1]), token[2])) {
      req.owner = token[1];
    } else {
      req.owner = randomBytes(16).toString('hex');
      res.cookie('cc_session', req.owner + '.' + digest('session', req.owner), {
        httpOnly: true,
        sameSite: 'lax',
        secure: Boolean(process.env.K_SERVICE || process.env.VERCEL),
        maxAge: 30 * 24 * hour,
        path: '/',
      });
    }
    req.scope = mode(req) === 'demo' ? 'demo-' + req.owner : 'live';
    next();
  });
  app.use('/api', express.json({ limit: '3mb' }));

  async function read(req) {
    const state = await store.read(req.scope);
    if (mode(req) === 'live' || Object.keys(state.reports).length) return state;
    return store.update(req.scope, (current) => {
      if (!Object.keys(current.reports).length) seed(current, req.owner, true);
      return current;
    });
  }

  function charge(state, owner, key, limit) {
    const now = Date.now();
    for (const [id, record] of Object.entries(state.limits)) {
      if (record.until <= now) delete state.limits[id];
    }
    const id = key + '-' + owner;
    const record = state.limits[id] ?? { count: 0, until: now + hour };
    if (record.count >= limit)
      fail(429, 'You’ve reached the limit for now. Try again in an hour.');
    state.limits[id] = { ...record, count: record.count + 1 };
  }

  app.get('/api/dashboard', async (req, res) => {
    const state = await read(req);
    const entries = Object.values(state.reports);
    const reports = entries
      .filter(
        (report) =>
          report.owner === req.owner ||
          (mode(req) === 'demo' && report.id.startsWith('sample-')),
      )
      .sort((a, b) => b.created.localeCompare(a.created))
      .map((report) => reportView(report, req));
    const matches = Object.values(state.matches)
      .filter(
        (match) =>
          (state.reports[match.lost].owner === req.owner &&
            (match.status !== 'screened' || mode(req) === 'demo')) ||
          (state.reports[match.found].owner === req.owner &&
            ['verified', 'recovered'].includes(match.status)),
      )
      .map((match) => matchView(match, state, req, now()))
      .sort((a, b) => b.score - a.score);
    res.json({
      reports,
      matches,
      categories,
      locations,
      pickupPoints,
      mode: mode(req),
      gemini: Boolean(gemini),
      storage: store.kind,
    });
  });

  app.get('/api/photos/:id', async (req, res) => {
    if (!validReportId(req.params.id)) fail(404, 'Photo unavailable.');
    const state = await read(req);
    const report = Object.hasOwn(state.reports, req.params.id)
      ? state.reports[req.params.id]
      : null;
    if (!report || !report.features) fail(404, 'Photo unavailable.');
    const involved = Object.values(state.matches).some(
      (match) =>
        (match.found === report.id &&
          match.status !== 'screened' &&
          state.reports[match.lost].owner === req.owner) ||
        (match.lost === report.id &&
          ['verified', 'recovered'].includes(match.status) &&
          state.reports[match.found].owner === req.owner),
    );
    if (req.owner !== report.owner && !involved)
      fail(404, 'Photo unavailable.');
    const bytes = report.seedImage
      ? samplePhoto(report.seedImage).bytes
      : await store.photo(req.scope, report.id);
    if (!bytes) fail(404, 'Photo unavailable.');
    res.type('webp').send(Buffer.from(bytes));
  });

  app.post('/api/reports', async (req, res) => {
    const body = validateBody(req.body, [
      'type',
      'title',
      'description',
      'category',
      'location',
      'when',
      'photo',
      'question',
      'answer',
      'pickup',
    ]);
    const type = body.type;
    if (!['found', 'lost'].includes(type)) fail(400, 'Choose a report type.');
    const title = text(body, 'title', 'Item name', 3, 60);
    const description = text(body, 'description', 'Description', 10, 400);
    if (
      !categories.includes(body.category) ||
      !locations.includes(body.location)
    )
      fail(400, 'Choose a category and campus location.');
    const when =
      typeof body.when === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(body.when)
        ? Date.parse(body.when)
        : NaN;
    if (
      !Number.isFinite(when) ||
      when > Date.now() + 0.25 * hour ||
      when < Date.now() - 30 * 24 * hour
    )
      fail(400, 'Enter an item time within the past 30 days.');
    const id = randomUUID();
    const report = {
      id,
      type,
      title,
      description,
      category: body.category,
      location: body.location,
      when: iso(when),
      created: iso(Date.now()),
      owner: req.owner,
    };
    if (type === 'found') {
      report.question = text(body, 'question', 'Ownership question', 10, 160);
      const rawAnswer = text(body, 'answer', 'Private answer', 3, 90);
      const answer = normalizeAnswer(rawAnswer);
      const key = answerKey(rawAnswer);
      if (
        answer.length < 3 ||
        !key ||
        [report.question, description, title].some((field) => {
          const publicWords = new Set(normalize(field).split(' '));
          return key.split(' ').every((word) => publicWords.has(word));
        })
      )
        fail(
          400,
          'Keep the private answer out of the question and public item details.',
        );
      // Hashing the sorted set of significant words (not the raw phrase)
      // lets a claimant answer in their own words — reordered, with an
      // article added, or with a stray connector word — without weakening
      // the check: every meaningful word must still be present.
      report.proof = digest('proof', id, key);
      report.proofVersion = 2;
      if (!pickupPoints.includes(body.pickup))
        fail(400, 'Choose a staffed pickup point.');
      report.pickup = body.pickup;
    }
    await read(req);
    await store.update(req.scope, (state) =>
      charge(state, req.owner, 'report', 8),
    );
    const photo = await preparePhoto(body.photo);
    if (photo) report.features = photo.features;
    const state = await store.update(
      req.scope,
      (current) => {
        current.reports[id] = report;
        return current;
      },
      photo && { id, bytes: photo.bytes },
    );
    let added = 0;
    try {
      added = await scan(req.scope, report, state);
    } catch {
      log('ERROR', 'Automatic scan could not finish');
    }
    res.status(201).json({ report: reportView(report, req), added });
  });

  app.post('/api/reports/:id/scan', async (req, res) => {
    validateBody(req.body);
    if (!validReportId(req.params.id)) fail(404, 'Report unavailable.');
    const current = await read(req);
    const report = current.reports[req.params.id];
    if (report?.owner !== req.owner) fail(404, 'Report unavailable.');
    await store.update(req.scope, (state) =>
      charge(state, req.owner, 'scan', 8),
    );
    res.json({ added: await scan(req.scope, report, current) });
  });

  app.post('/api/demo', async (req, res) => {
    validateBody(req.body);
    if (mode(req) !== 'demo') fail(404, 'Demo unavailable.');
    const current = await store.update(req.scope, (state) => {
      charge(state, req.owner, 'demo', 15);
      seed(state, req.owner, false);
      const lost = sampleLost(req.owner);
      state.reports[lost.id] = lost;
      return state;
    });
    await scan(req.scope, current.reports['sample-lost'], current);
    res.json({ sample: 'sample-lost' });
  });

  app.post('/api/inbox/read', async (req, res) => {
    validateBody(req.body);
    await read(req);
    await store.update(req.scope, (state) => {
      for (const match of Object.values(state.matches)) {
        if (state.reports[match.lost].owner === req.owner) match.read = true;
      }
    });
    res.json({ ok: true });
  });

  app.post('/api/matches/:id/verify', async (req, res) => {
    if (!validMatchId(req.params.id)) fail(404, 'Match unavailable.');
    const answer = text(
      validateBody(req.body, ['answer']),
      'answer',
      'Answer',
      2,
      90,
    );
    const result = await store.update(req.scope, (state) => {
      const match = state.matches[req.params.id];
      const lost = state.reports[match?.lost];
      const found = state.reports[match?.found];
      if (lost?.owner !== req.owner || !found) fail(404, 'Match unavailable.');
      if (match.status === 'verified' || match.status === 'recovered')
        return { match: matchView(match, state, req, now()) };
      if (match.status !== 'suggested')
        fail(409, 'This comparison did not qualify for a claim.');
      if (lost.reserved || found.reserved)
        fail(409, 'This item already has a verified claim.');
      found.verification ??= {};
      const attempts = found.verification[req.owner] ?? match.attempts;
      if (attempts >= 3)
        fail(429, 'No tries left. Ask the campus desk for help.');
      charge(state, found.id, 'verify-item', 18);
      found.verification[req.owner] = attempts + 1;
      match.attempts = attempts + 1;
      const answerHash = digest('proof', found.id, answerKey(answer));
      const legacyHash =
        found.proofVersion === 2
          ? null
          : digest('proof', found.id, normalizeAnswer(answer));
      if (
        !equals(answerHash, found.proof) &&
        !(legacyHash && equals(legacyHash, found.proof))
      )
        return { remaining: 3 - match.attempts };
      match.status = 'verified';
      match.verifiedAt = iso(now());
      issuePickup(match, now());
      lost.reserved = match.id;
      found.reserved = match.id;
      return { match: matchView(match, state, req, now()) };
    });
    return res.status(result.match ? 200 : 422).json(result);
  });

  app.post('/api/matches/:id/pickup-code', async (req, res) => {
    validateBody(req.body);
    if (!validMatchId(req.params.id)) fail(404, 'Pickup unavailable.');
    const matchViewResult = await store.update(req.scope, (state) => {
      const match = state.matches[req.params.id];
      const lost = state.reports[match?.lost];
      if (lost?.owner !== req.owner || match.status !== 'verified')
        fail(404, 'Pickup unavailable.');
      if (pickupExpired(match, now())) issuePickup(match, now());
      return matchView(match, state, req, now());
    });
    res.json({ match: matchViewResult });
  });

  app.post('/api/matches/:id/handover', async (req, res) => {
    if (!validMatchId(req.params.id)) fail(404, 'Pickup unavailable.');
    const { code } = validateBody(req.body, ['code']);
    if (typeof code !== 'string' || !/^\d{6}$/.test(code))
      fail(400, 'Enter the six-digit pickup code.');
    const result = await store.update(req.scope, (state) => {
      const match = state.matches[req.params.id];
      const found = state.reports[match?.found];
      const lost = state.reports[match?.lost];
      const allowed =
        found &&
        (found.owner === req.owner ||
          (mode(req) === 'demo' && lost.owner === req.owner));
      if (!allowed) fail(404, 'Pickup unavailable.');
      if (match.status === 'recovered')
        return { match: matchView(match, state, req, now()) };
      if (match.status !== 'verified' || !match.code)
        fail(404, 'Pickup unavailable.');
      if (pickupExpired(match, now()))
        fail(409, 'The pickup code expired. Ask the claimant to refresh it.');
      if (match.handoverAttempts >= 5)
        fail(429, 'Too many pickup code attempts. Contact the campus desk.');
      match.handoverAttempts++;
      if (!equals(match.code, code))
        return { error: 'That pickup code didn’t match.' };
      match.status = 'recovered';
      match.recoveredAt = iso(now());
      delete match.code;
      delete match.codeExpiresAt;
      found.recovered = lost.recovered = true;
      return { match: matchView(match, state, req, now()) };
    });
    res.status(result.match ? 200 : 422).json(result);
  });

  app.use('/api', () => fail(404, 'That action was not found.'));
  app.use(compression());
  app.get(['/', '/index.html'], (_req, res) => {
    res.set('Cache-Control', 'no-cache').type('html').send(homePage);
  });
  app.use(
    express.static(publicDir, {
      maxAge: '1h',
      setHeaders(res, path) {
        if (/\.(html|css|js)$/.test(path)) res.set('Cache-Control', 'no-cache');
      },
    }),
  );
  app.use((error, _req, res, _next) => {
    const { status, message } = errorResponse(error);
    if (status === 500)
      log('ERROR', 'Unhandled request error', { type: error.name });
    res.status(status).json({ error: message });
  });
  return app;
}

let deployedApp;
export default function handleRequest(req, res) {
  deployedApp ??= createApp();
  return deployedApp(req, res);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const port = Number(process.env.PORT ?? 3000);
  const server = createApp().listen(port, '0.0.0.0', () =>
    log('INFO', 'CampusClaim listening', { port }),
  );
  // Cloud Run sends SIGTERM before it stops routing traffic to this
  // instance and gives a short grace period before SIGKILL. Without a
  // handler, Node's default action is to die immediately, which can cut
  // off an in-flight request or a Firestore write mid-transaction.
  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    log('INFO', 'Shutting down gracefully', { signal });
    const forced = setTimeout(() => {
      log('ERROR', 'Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 9_000);
    forced.unref();
    server.close((error) => {
      if (error) {
        log('ERROR', 'Error while closing server', { error: error.message });
        return process.exit(1);
      }
      process.exit(0);
    });
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
