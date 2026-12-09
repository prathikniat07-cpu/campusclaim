import { compare, shortlist, suggestionThreshold } from '../matching.js';
import { samplePhoto } from './site.js';

export const pairId = (lost, found) => lost.id + '_' + found.id;
export function createMatch(id, lost, found, signals) {
  return {
    id,
    lost: lost.id,
    found: found.id,
    ...signals,
    status: 'suggested',
    attempts: 0,
    created: new Date().toISOString(),
  };
}

/** Rank at most three candidates and save results only if the reports still exist and are open. */
export function createScanner({ store, gemini, onFallback }) {
  return async function scan(scope, report, current) {
    if (report.reserved || report.recovered) return 0;
    const candidates = shortlist(
      report,
      Object.values(current.reports).filter(
        (item) => item.owner !== report.owner,
      ),
    );
    const alreadyScreened = (state, id) => {
      const method = state.scanMisses?.[id];
      return method === 'Gemini' || (!gemini && Boolean(method));
    };
    const pairs = candidates
      .map((candidate) => {
        const [lost, found] =
          report.type === 'lost' ? [report, candidate] : [candidate, report];
        return { lost, found, id: pairId(lost, found) };
      })
      .filter(({ id }) => !current.matches[id] && !alreadyScreened(current, id))
      .slice(0, 3);
    if (!pairs.length) return 0;
    const photoReads = new Map();
    function photoFor(item) {
      if (item.seedImage) return samplePhoto(item.seedImage).bytes;
      if (!item.features) return null;
      if (!photoReads.has(item.id))
        photoReads.set(item.id, store.photo(scope, item.id));
      return photoReads.get(item.id);
    }
    const matches = await Promise.all(
      pairs.map(async ({ lost, found, id }) => {
        let ai;
        if (gemini) {
          try {
            const photos = await Promise.all([lost, found].map(photoFor));
            ai = await gemini(lost, found, photos);
          } catch (error) {
            const known = /^(?:http-[0-9]{3}|invalid-response)$/.test(
              error?.providerFailure ?? '',
            );
            onFallback(
              known
                ? error.providerFailure
                : error?.name === 'TimeoutError'
                  ? 'timeout'
                  : 'unavailable',
            );
          }
        }
        return createMatch(id, lost, found, compare(lost, found, ai));
      }),
    );
    return store.update(scope, (state) => {
      let count = 0;
      for (const match of matches) {
        const lost = state.reports[match.lost];
        const found = state.reports[match.found];
        if (
          !lost ||
          !found ||
          lost.reserved ||
          found.reserved ||
          state.matches[match.id] ||
          alreadyScreened(state, match.id)
        )
          continue;
        if (
          lost.created !== current.reports[match.lost]?.created ||
          found.created !== current.reports[match.found]?.created
        )
          continue;
        if (match.score < suggestionThreshold) {
          if (
            scope.startsWith('demo-') &&
            lost.id === 'sample-lost' &&
            found.id.startsWith('sample-')
          ) {
            state.matches[match.id] = {
              ...match,
              status: 'screened',
              read: true,
            };
          } else if (!gemini || match.method === 'Gemini') {
            state.scanMisses ??= {};
            state.scanMisses[match.id] = match.method;
          }
          continue;
        }
        if (state.scanMisses) delete state.scanMisses[match.id];
        state.matches[match.id] = match;
        count++;
      }
      return count;
    });
  };
}
