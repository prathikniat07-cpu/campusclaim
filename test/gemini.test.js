import assert from 'node:assert/strict';
import test from 'node:test';
import { createGemini } from '../matching.js';

const reports = [
  { type: 'lost', title: 'Bag', description: 'Green zipper' },
  { type: 'found', title: 'Bag', description: 'Green zipper' },
];
const response = (text) =>
  Response.json({ candidates: [{ content: { parts: [{ text }] } }] });

test('Gemini retries a partial response once and returns validated evidence', async (t) => {
  const completions = [
    '{"similarity":',
    '{"similarity":91,"summary":"Both have green zipper pulls."}',
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    response(completions.shift()),
  );
  const compare = createGemini({ key: 'test-key' });
  const result = await compare(...reports, [null, null]);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(result.similarity, 91);
});

test('Gemini respects rate-limit delays outside its retry window', async (t) => {
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response('', { status: 429, headers: { 'retry-after': '60' } }),
  );
  const compare = createGemini({ key: 'test-key' });
  await assert.rejects(compare(...reports, [null, null]), {
    providerFailure: 'http-429',
  });
  assert.equal(fetch.mock.callCount(), 1);
});
