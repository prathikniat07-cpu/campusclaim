import { compare, shortlist } from '../matching.js';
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
                    ? store.photo(scope, item.id)
                    : null,
              ),
            );
            ai = await gemini(lost, found, photos);
          } catch {
            onFallback();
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
  };
}
