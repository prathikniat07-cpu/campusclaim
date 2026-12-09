import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { Firestore } from '@google-cloud/firestore';

export const empty = () => ({ reports: {}, matches: {}, limits: {} });

export function createStore({
  project,
  credentials,
  directory,
  dataset = 'campusclaim',
}) {
  if (project) {
    const db = new Firestore({
      projectId: project,
      credentials,
      preferRest: true,
    });
    const scopes = db.collection(dataset);
    return {
      kind: 'Firestore',
      async read(scope) {
        return (await scopes.doc(scope).get()).data() ?? empty();
      },
      async update(scope, change, photo) {
        const doc = scopes.doc(scope);
        return db.runTransaction(async (tx) => {
          const state = (await tx.get(doc)).data() ?? empty();
          const response = change(state);
          checkSize(state);
          tx.set(doc, state);
          if (photo)
            tx.create(doc.collection('photos').doc(photo.id), {
              bytes: photo.bytes,
            });
          return response;
        });
      },
      async photo(scope, id) {
        const snap = await scopes.doc(scope).collection('photos').doc(id).get();
        return snap.get('bytes');
      },
    };
  }

  const pending = new Map();
  const path = (scope) => join(directory, scope + '.json');
  async function read(scope) {
    try {
      return JSON.parse(await readFile(path(scope), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return empty();
      throw error;
    }
  }
  return {
    kind: 'Local file',
    read,
    async update(scope, change, photo) {
      const operation = (pending.get(scope) ?? Promise.resolve())
        .catch(() => {})
        .then(async () => {
          await mkdir(directory, { recursive: true });
          const state = await read(scope);
          const response = change(state);
          checkSize(state);
          if (photo)
            await writeFile(
              join(directory, scope + '-' + photo.id + '.webp'),
              photo.bytes,
            );
          await writeFile(path(scope) + '.tmp', JSON.stringify(state));
          await rename(path(scope) + '.tmp', path(scope));
          return response;
        });
      pending.set(scope, operation);
      try {
        return await operation;
      } finally {
        if (pending.get(scope) === operation) pending.delete(scope);
      }
    },
    async photo(scope, id) {
      try {
        return await readFile(join(directory, scope + '-' + id + '.webp'));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
  };
}

function checkSize(state) {
  if (Buffer.byteLength(JSON.stringify(state)) > 650_000) {
    throw Object.assign(
      new Error(
        'This workspace is full. Contact the campus desk to archive old reports.',
      ),
      { status: 507 },
    );
  }
}
