import express from 'express';
import compression from 'compression';
import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.js';
import {
  compare,
  createGemini,
  normalize,
  photoFeatures,
  preparePhoto,
  shortlist,
} from './matching.js';

const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
// Start loading workspace data before parsing the stylesheet or full app module.
const startupScript = `(() => {
  let mode = 'demo';
  try {
    if (localStorage.getItem('campusclaim-mode') === 'live') mode = 'live';
  } catch {}
  const result = fetch('/api/dashboard?mode=' + mode, { signal: AbortSignal.timeout(8000) })
    .then((response) => response.ok ? response.json() : null)
    .catch(() => null);
  window.campusclaimStartup = { mode, result };
})();`;
const stylesheet = readFileSync(
  new URL('./public/styles.css', import.meta.url),
  'utf8',
);
const hash = (source) => createHash('sha256').update(source).digest('base64');
const styleHash = hash(stylesheet);
const scriptHash = hash(startupScript);
const homePage = readFileSync(
  new URL('./public/index.html', import.meta.url),
  'utf8',
)
  .replace(
    '<!-- dashboard-startup -->',
    () => '<script>' + startupScript + '</script>',
  )
  .replace(
    /<link[^>]+data-inline[^>]*>/,
    () => '<style>' + stylesheet + '</style>',
  );
const sampleAssets = {
  backpack: new URL('./public/assets/backpack.webp', import.meta.url),
  'backpack-lost': new URL(
    './public/assets/backpack-lost.webp',
    import.meta.url,
  ),
  'backpack-sports': new URL(
    './public/assets/backpack-sports.webp',
    import.meta.url,
  ),
  'sample-keys': new URL('./public/assets/sample-keys.webp', import.meta.url),
  'sample-glasses': new URL(
    './public/assets/sample-glasses.webp',
    import.meta.url,
  ),
};
const samplePhotos = {};
for (const [name, path] of Object.entries(sampleAssets)) {
  const bytes = readFileSync(path);
  samplePhotos[name] = { bytes, features: await photoFeatures(bytes) };
}
function samplePhoto(name) {
  // The original fixture used a boolean reference to its only photo.
  return samplePhotos[name === true ? 'backpack' : name];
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
const mode = (req) => (req.query.mode === 'live' ? 'live' : 'demo');
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const equals = (a, b) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const normalizeAnswer = (value) =>
  normalize(value).replace(/^(?:a|an|the) /, '');
const iso = (timestamp) => new Date(timestamp).toISOString();
const pairId = (lost, found) => lost.id + '_' + found.id;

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
  const directory =
    options.directory ?? resolve(process.env.DATA_DIR ?? '.data');
  const project = process.env.CAMPUSCLAIM_GCP_PROJECT;
  const credentials = googleCredentials();
  if (process.env.VERCEL && !options.store && (!project || !credentials)) {
    throw new Error(
      'Configure CAMPUSCLAIM_GCP_PROJECT and GOOGLE_CLOUD_CREDENTIALS_JSON for persistent storage on Vercel.',
    );
  }
  const secret = options.secret ?? persistentSecret(directory);
  if (Buffer.byteLength(secret) < 32)
    throw new Error('SESSION_SECRET must be at least 32 bytes.');
  const store =
    options.store ?? createStore({ project, credentials, directory });
  const gemini =
    options.gemini ??
    createGemini({
      project: process.env.VERTEX_PROJECT ?? project,
      credentials,
      key: process.env.GEMINI_API_KEY,
      model: process.env.GEMINI_MODEL,
      location: process.env.VERTEX_LOCATION,
    });
  const digest = (...values) =>
    createHmac('sha256', secret).update(JSON.stringify(values)).digest('hex');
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
  app.get('/healthz', (_req, res) =>
    res.json({
      ok: true,
      storage: store.kind,
      geminiConfigured: Boolean(gemini),
    }),
  );
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'POST' && !req.is('application/json'))
      return next(Object.assign(new Error('Expected JSON.'), { status: 415 }));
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

  function sampleReports(owner) {
    const now = Date.now();
    const sample = ({
      id,
      type = 'found',
      title,
      description,
      location,
      ago,
      category = 'Bags',
      image,
      question,
      answer,
    }) => ({
      id,
      type,
      title,
      description,
      location,
      category,
      when: iso(now - ago * 60_000),
      created: iso(now - ago * 60_000),
      owner: type === 'lost' ? owner : 'demo-campus-desk',
      ...(image && { seedImage: image, features: samplePhoto(image).features }),
      ...(question && {
        question,
        proof: digest('proof', id, normalizeAnswer(answer)),
        pickup: 'Library Reception',
      }),
    });
    return [
      sample({
        id: 'sample-library',
        title: 'Black laptop backpack',
        description:
          'Charcoal black laptop backpack with green zipper pulls and side buckles.',
        location: 'Central Library',
        ago: 35,
        image: 'backpack',
        question: 'What is attached to the inner key loop?',
        answer: 'red astronaut keychain',
      }),
      sample({
        id: 'sample-sports',
        title: 'Black school backpack',
        description:
          'Black backpack with blue zipper pulls and a striped front pocket.',
        location: 'Sports Complex',
        ago: 54,
        image: 'backpack-sports',
        question: 'What word is written inside the front pocket?',
        answer: 'orbit',
      }),
      sample({
        id: 'sample-keys',
        title: 'Keys with blue tag',
        description: 'Three keys with a blue tag.',
        location: 'Academic Block',
        ago: 90,
        category: 'Keys',
        image: 'sample-keys',
        question: 'What shape is the keyring?',
        answer: 'hexagon',
      }),
      sample({
        id: 'sample-glasses',
        title: 'Round reading glasses',
        description: 'Dark round frames in a soft case.',
        location: 'Student Cafeteria',
        ago: 185,
        category: 'Accessories',
        image: 'sample-glasses',
        question: 'What pattern lines the case?',
        answer: 'red stars',
      }),
    ];
  }

  function sampleLost(owner) {
    return {
      id: 'sample-lost',
      type: 'lost',
      title: 'Black laptop backpack',
      description:
        'Charcoal black laptop backpack with green zipper pulls and side buckles.',
      category: 'Bags',
      location: 'Central Library',
      when: iso(Date.now() - 70 * 60_000),
      created: iso(Date.now()),
      owner,
      seedImage: 'backpack-lost',
      features: samplePhoto('backpack-lost').features,
    };
  }

  function seed(state, owner, withLost) {
    state.reports = Object.fromEntries(
      sampleReports(owner).map((report) => [report.id, report]),
    );
    state.matches = {};
    if (!withLost) return;
    const lost = sampleLost(owner);
    state.reports[lost.id] = lost;
    for (const found of [
      state.reports['sample-library'],
      state.reports['sample-sports'],
    ]) {
      const id = pairId(lost, found);
      state.matches[id] = createMatch(id, lost, found, compare(lost, found));
    }
  }

  async function read(req) {
    const state = await store.read(req.scope);
    if (mode(req) === 'live' || Object.keys(state.reports).length) return state;
    return store.update(req.scope, (current) => {
      if (!Object.keys(current.reports).length) seed(current, req.owner, true);
      return current;
    });
  }

  function reportView(report, req) {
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

  function matchView(match, state, req) {
    const lost = state.reports[match.lost];
    const found = state.reports[match.found];
    const isOwner = lost.owner === req.owner;
    const verified = ['verified', 'recovered'].includes(match.status);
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
      method: match.method,
      created: match.created,
      read: Boolean(match.read),
      attempts: found.verification?.[lost.owner] ?? match.attempts,
      question:
        isOwner && stateName === 'suggested' ? found.question : undefined,
      pickup: verified ? found.pickup : undefined,
      code: verified && isOwner ? match.code : undefined,
      canHandover:
        match.status === 'verified' &&
        (found.owner === req.owner || mode(req) === 'demo'),
    };
  }

  function createMatch(id, lost, found, signals) {
    return {
      id,
      lost: lost.id,
      found: found.id,
      ...signals,
      status: 'suggested',
      attempts: 0,
      created: iso(Date.now()),
    };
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

  async function scan(req, report, current) {
    if (report.reserved || report.recovered) return 0;
    const candidates = shortlist(
      report,
      Object.values(current.reports).filter(
        (item) => item.owner !== report.owner,
      ),
    );
    const pairs = candidates
      .map((candidate) => {
        const [lost, found] =
          report.type === 'lost' ? [report, candidate] : [candidate, report];
        return { lost, found, id: pairId(lost, found) };
      })
      .filter(({ id }) => !current.matches[id])
      .slice(0, 3);
    if (!pairs.length) return 0;
    const matches = await Promise.all(
      pairs.map(async ({ lost, found, id }) => {
        let ai;
        if (gemini) {
          try {
            const photos = await Promise.all(
              [lost, found].map((item) =>
                item.seedImage
                  ? samplePhoto(item.seedImage).bytes
                  : item.features
                    ? store.photo(req.scope, item.id)
                    : null,
              ),
            );
            ai = await gemini(lost, found, photos);
          } catch (error) {
            console.warn('Match analysis used local scoring:', error.message);
          }
        }
        return createMatch(id, lost, found, compare(lost, found, ai));
      }),
    );
    return store.update(req.scope, (state) => {
      let count = 0;
      for (const match of matches) {
        const lost = state.reports[match.lost];
        const found = state.reports[match.found];
        if (
          !lost ||
          !found ||
          lost.reserved ||
          found.reserved ||
          state.matches[match.id]
        )
          continue;
        if (
          lost.created !== current.reports[match.lost]?.created ||
          found.created !== current.reports[match.found]?.created
        )
          continue;
        if (match.score < 48) continue;
        state.matches[match.id] = match;
        count++;
      }
      return count;
    });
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
          state.reports[match.lost].owner === req.owner ||
          (state.reports[match.found].owner === req.owner &&
            ['verified', 'recovered'].includes(match.status)),
      )
      .map((match) => matchView(match, state, req))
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
    const state = await read(req);
    const report = Object.hasOwn(state.reports, req.params.id)
      ? state.reports[req.params.id]
      : null;
    if (!report || !report.features) fail(404, 'Photo unavailable.');
    const involved = Object.values(state.matches).some(
      (match) =>
        (match.found === report.id &&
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

  function text(body, key, label, min, max) {
    const value = typeof body[key] === 'string' ? body[key].trim() : '';
    if (value.length < min || value.length > max)
      fail(400, label + ' must be ' + min + '–' + max + ' characters.');
    return value;
  }

  app.post('/api/reports', async (req, res) => {
    const body = req.body ?? {};
    const type = body.type;
    if (!['found', 'lost'].includes(type)) fail(400, 'Choose a report type.');
    const title = text(body, 'title', 'Item name', 3, 60);
    const description = text(body, 'description', 'Description', 10, 400);
    if (
      !categories.includes(body.category) ||
      !locations.includes(body.location)
    )
      fail(400, 'Choose a category and campus location.');
    const when = Date.parse(body.when);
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
      const answer = normalizeAnswer(
        text(body, 'answer', 'Private answer', 3, 90),
      );
      if (
        answer.length < 3 ||
        normalize(report.question).includes(answer) ||
        normalize(description).includes(answer) ||
        normalize(title).includes(answer)
      )
        fail(
          400,
          'Keep the private answer out of the question and public item details.',
        );
      report.proof = digest('proof', id, answer);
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
      added = await scan(req, report, state);
    } catch (error) {
      console.error('Automatic scan could not finish:', error.message);
    }
    res.status(201).json({ report: reportView(report, req), added });
  });

  app.post('/api/reports/:id/scan', async (req, res) => {
    const current = await read(req);
    const report = current.reports[req.params.id];
    if (report?.owner !== req.owner) fail(404, 'Report unavailable.');
    await store.update(req.scope, (state) =>
      charge(state, req.owner, 'scan', 8),
    );
    res.json({ added: await scan(req, report, current) });
  });

  app.post('/api/demo', async (req, res) => {
    if (mode(req) !== 'demo') fail(404, 'Demo unavailable.');
    const current = await store.update(req.scope, (state) => {
      charge(state, req.owner, 'demo', 15);
      seed(state, req.owner, false);
      const lost = sampleLost(req.owner);
      state.reports[lost.id] = lost;
      return state;
    });
    await scan(req, current.reports['sample-lost'], current);
    res.json({ sample: 'sample-lost' });
  });

  app.post('/api/inbox/read', async (req, res) => {
    await read(req);
    await store.update(req.scope, (state) => {
      for (const match of Object.values(state.matches)) {
        if (state.reports[match.lost].owner === req.owner) match.read = true;
      }
    });
    res.json({ ok: true });
  });

  app.post('/api/matches/:id/verify', async (req, res) => {
    const response = normalizeAnswer(
      text(req.body ?? {}, 'answer', 'Answer', 2, 90),
    );
    const result = await store.update(req.scope, (state) => {
      const match = state.matches[req.params.id];
      const lost = state.reports[match?.lost];
      const found = state.reports[match?.found];
      if (lost?.owner !== req.owner || !found) fail(404, 'Match unavailable.');
      if (match.status === 'verified' || match.status === 'recovered')
        return { match: matchView(match, state, req) };
      if (lost.reserved || found.reserved)
        fail(409, 'This item already has a verified claim.');
      found.verification ??= {};
      const attempts = found.verification[req.owner] ?? match.attempts;
      if (attempts >= 3)
        fail(429, 'No tries left. Ask the campus desk for help.');
      charge(state, found.id, 'verify-item', 18);
      found.verification[req.owner] = attempts + 1;
      match.attempts = attempts + 1;
      if (!equals(digest('proof', found.id, response), found.proof))
        return { remaining: 3 - match.attempts };
      match.status = 'verified';
      match.code = String(randomInt(100000, 1000000));
      match.handoverAttempts = 0;
      lost.reserved = match.id;
      found.reserved = match.id;
      return { match: matchView(match, state, req) };
    });
    return res.status(result.match ? 200 : 422).json(result);
  });

  app.post('/api/matches/:id/handover', async (req, res) => {
    const code = req.body?.code;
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
      if (!allowed || !match.code) fail(404, 'Pickup unavailable.');
      if (match.status === 'recovered')
        return { match: matchView(match, state, req) };
      if (match.handoverAttempts >= 5)
        fail(429, 'Too many pickup code attempts. Contact the campus desk.');
      match.handoverAttempts++;
      if (!equals(match.code, code))
        return { error: 'That pickup code didn’t match.' };
      match.status = 'recovered';
      found.recovered = lost.recovered = true;
      return { match: matchView(match, state, req) };
    });
    res.status(result.match ? 200 : 422).json(result);
  });

  app.use('/api', (_req, _res, next) =>
    next(
      Object.assign(new Error('That action was not found.'), { status: 404 }),
    ),
  );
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
    const status = error.status ?? 500;
    if (status >= 500) console.error(error.message);
    const message =
      status === 413
        ? 'The upload is too large. Use an image under 2 MB.'
        : status === 500
          ? 'Something went wrong. Please try again.'
          : error.message;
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
  createApp().listen(port, '0.0.0.0', () =>
    console.log('CampusClaim listening on port ' + port),
  );
}
