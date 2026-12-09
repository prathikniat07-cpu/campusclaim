import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { BlobPreconditionFailedError, get, put } from '@vercel/blob';
import { Firestore } from '@google-cloud/firestore';

export const empty = () => ({ reports: {}, matches: {}, limits: {} });

function createBlobStore(dataset, token) {
  const access = { access: 'private', token };
  const statePath = (scope) => `${dataset}/state/${scope}.json`;
  const photoPath = (scope, id) => `${dataset}/photos/${scope}/${id}.webp`;

  async function readVersion(scope) {
    const result = await get(statePath(scope), {
      ...access,
      useCache: false,
      // Compressed reads return weak ETags, which cannot guard an overwrite.
      headers: { 'accept-encoding': 'identity' },
    });
    if (!result) return { state: empty(), etag: null };
    const { etag } = result.blob;
    if (!etag || etag.startsWith('W/')) {
      await result.stream?.cancel();
      throw new Error(
        'Blob storage did not provide an exact document version.',
      );
    }
    return { state: await new Response(result.stream).json(), etag };
  }

  return {
    kind: 'Private Vercel Blob',
    async read(scope) {
      return (await readVersion(scope)).state;
    },
    async update(scope, change, photo) {
      let photoWritten = false;
      for (let attempt = 0; attempt < 8; attempt++) {
        const { state, etag } = await readVersion(scope);
        const response = change(state);
        checkSize(state);
        if (photo && !photoWritten) {
          await put(photoPath(scope, photo.id), photo.bytes, {
            ...access,
            contentType: 'image/webp',
          });
          photoWritten = true;
        }
        try {
          await put(statePath(scope), JSON.stringify(state), {
            ...access,
            contentType: 'application/json',
            ...(etag ? { allowOverwrite: true, ifMatch: etag } : {}),
          });
          return response;
        } catch (error) {
          // A different instance may have updated or created the document.
          if (error instanceof BlobPreconditionFailedError) continue;
          if (!etag && (await readVersion(scope)).etag) continue;
          throw error;
        }
      }
      throw Object.assign(new Error('The report is busy. Please try again.'), {
        status: 409,
      });
    },
    async photo(scope, id) {
      const result = await get(photoPath(scope, id), access);
      return result
        ? Buffer.from(await new Response(result.stream).arrayBuffer())
        : null;
    },
  };
}

export function createStore({
  project,
  credentials,
  blobToken,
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
            // tx.set (not tx.create): Firestore retries this callback whole
            // on contention, and a create would throw ALREADY_EXISTS on a
            // retried attempt that ran far enough to see its own prior
            // (uncommitted-at-the-time) write reflected by a stale read.
            // A plain set keeps the retry idempotent.
            tx.set(doc.collection('photos').doc(photo.id), {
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

  if (blobToken) return createBlobStore(dataset, blobToken);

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
