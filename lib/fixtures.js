import { answerKey, compare } from '../matching.js';
import { createMatch, pairId } from './scan.js';
import { samplePhoto } from './site.js';

const iso = (timestamp) => new Date(timestamp).toISOString();

/** Demo data is scoped to a single browser session. */
export function createDemoFixtures(digest) {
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
        proof: digest('proof', id, answerKey(answer)),
        proofVersion: 2,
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
    state.scanMisses = {};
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

  return { sampleLost, seed };
}
