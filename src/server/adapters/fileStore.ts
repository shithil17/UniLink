// In plain terms, this is the storage boundary for course files: the rest of the app asks this module
// to save, inspect, stream, or delete bytes without needing to know Cloudflare's storage API.
// Keeping the boundary here means route handlers and the nightly cleanup use the same rules, and the
// in-memory implementation below lets tests simulate storage without a real bucket.
// The private object store for uploaded course files, behind an interface so routes and the cron never
// touch R2 directly and tests can make it fail. The real one wraps the `RESOURCE_FILES` R2 binding
// (simulated locally by Wrangler, so dev and tests need no bucket). Keys are made by the server and
// never leave it.

/** An object read back for a download. `body` streams; it is read once. */
export type StoredObject = { body: ReadableStream; size: number };

export interface FileStore {
  /**
   * Writes the bytes under `key`, replacing anything there, and returns the stored size. `size` is the
   * length the caller promised; a body of a different length fails. Throws when storage is unavailable.
   */
  put(key: string, body: ReadableStream, size: number, contentType: string): Promise<number>;
  /** The first `length` bytes, or null when there is no object. */
  head(key: string, length: number): Promise<Uint8Array | null>;
  /** The whole object, or null when there is none. */
  get(key: string): Promise<StoredObject | null>;
  /** Deletes the keys (missing ones are fine). Throws when storage is unavailable. */
  delete(keys: string[]): Promise<void>;
}

/** The R2 binding as a `FileStore`. */
export function r2FileStore(bucket: R2Bucket): FileStore {
  return {
    async put(key, body, size, contentType) {
      // A FixedLengthStream gives R2 the length up front and fails if the body is longer or shorter.
      const fixed = new FixedLengthStream(size);
      const [object] = await Promise.all([
        bucket.put(key, fixed.readable, {
          httpMetadata: { contentType, contentDisposition: "attachment" },
        }),
        body.pipeTo(fixed.writable),
      ]);
      return object?.size ?? 0;
    },
    async head(key, length) {
      const object = await bucket.get(key, { range: { offset: 0, length } });
      if (!object) return null;
      return new Uint8Array(await object.arrayBuffer());
    },
    async get(key) {
      const object = await bucket.get(key);
      return object ? { body: object.body, size: object.size } : null;
    },
    async delete(keys) {
      if (keys.length > 0) await bucket.delete(keys);
    },
  };
}

/** The store for this Worker, or null when the binding is missing (a misconfigured environment). */
export function fileStoreFromEnv(env: { RESOURCE_FILES?: R2Bucket }): FileStore | null {
  return env.RESOURCE_FILES ? r2FileStore(env.RESOURCE_FILES) : null;
}

/** An in-memory store for unit tests. `failing` makes every call throw, like R2 being down. */
export class MemoryFileStore implements FileStore {
  readonly objects = new Map<string, Uint8Array>();
  failing = false;

  private check() {
    if (this.failing) throw new Error("storage unavailable");
  }

  async put(key: string, body: ReadableStream, size: number) {
    this.check();
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());
    if (bytes.length !== size) throw new Error("length mismatch");
    this.objects.set(key, bytes);
    return bytes.length;
  }

  async head(key: string, length: number) {
    this.check();
    return this.objects.get(key)?.slice(0, length) ?? null;
  }

  async get(key: string) {
    this.check();
    const bytes = this.objects.get(key);
    return bytes ? { body: new Response(bytes).body as ReadableStream, size: bytes.length } : null;
  }

  async delete(keys: string[]) {
    this.check();
    for (const k of keys) this.objects.delete(k);
  }
}
