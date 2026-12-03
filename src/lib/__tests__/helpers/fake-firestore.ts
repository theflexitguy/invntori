import type { DocumentReference, Firestore } from "firebase-admin/firestore";

type Data = Record<string, unknown>;

interface Entry {
  data: Data;
  version: number;
}

/** In-memory Firestore with optimistic transactions, enough for the MCP tool handlers. */
export class FakeFirestore {
  private store = new Map<string, Entry>();
  private autoID = 0;
  /** Runs once, between a transaction's reads and its commit, to simulate a concurrent writer. */
  beforeCommit: (() => void) | null = null;
  /** The next batch commit rejects with this error and writes nothing. */
  failNextBatch: Error | null = null;
  transactionRuns = 0;

  constructor(seed: Record<string, Data> = {}) {
    for (const [path, data] of Object.entries(seed)) this.store.set(path, { data: { ...data }, version: 1 });
  }

  read(path: string): Data | undefined {
    return this.store.get(path)?.data;
  }

  write(path: string, data: Data, merge = false) {
    const prev = this.store.get(path);
    const base: Data = merge && prev ? { ...prev.data } : {};
    for (const [key, value] of Object.entries(data)) {
      const operand = (value as { operand?: unknown } | null)?.operand;
      base[key] = typeof operand === "number" ? Number(base[key] ?? 0) + operand : value;
    }
    this.store.set(path, { data: base, version: (prev?.version ?? 0) + 1 });
  }

  paths(prefix: string): string[] {
    return [...this.store.keys()].filter((p) => p.startsWith(prefix));
  }

  private version(path: string): number {
    return this.store.get(path)?.version ?? 0;
  }

  private snap(path: string) {
    const entry = this.store.get(path);
    return {
      id: path.split("/").pop()!,
      exists: entry !== undefined,
      ref: this.docRef(path),
      data: () => (entry ? { ...entry.data } : undefined),
      get: (field: string) => entry?.data[field],
    };
  }

  private docRef(path: string): DocumentReference {
    const ref = {
      path,
      id: path.split("/").pop()!,
      get: async () => this.snap(path),
      set: async (data: Data, opts?: { merge?: boolean }) => this.write(path, data, opts?.merge === true),
      update: async (data: Data) => this.update(path, data),
      collection: (name: string) => this.collectionRef(`${path}/${name}`),
    };
    return ref as unknown as DocumentReference;
  }

  private update(path: string, data: Data) {
    const prev = this.store.get(path);
    if (!prev) throw new Error(`No document to update: ${path}`);
    this.write(path, data, true);
  }

  private collectionRef(path: string) {
    const depth = path.split("/").length + 1;
    const children = () =>
      [...this.store.keys()].filter((p) => p.startsWith(`${path}/`) && p.split("/").length === depth);
    const query = (filters: [string, unknown][]): unknown => ({
      where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
      limit: () => query(filters),
      get: async () => {
        const docs = children()
          .filter((p) => filters.every(([f, v]) => this.store.get(p)!.data[f] === v))
          .map((p) => this.snap(p));
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    });
    return {
      ...(query([]) as object),
      doc: (id?: string) => this.docRef(`${path}/${id ?? `auto${++this.autoID}`}`),
      add: async (data: Data) => {
        const ref = this.docRef(`${path}/auto${++this.autoID}`);
        this.write(ref.path, data);
        return ref;
      },
    };
  }

  asFirestore(): Firestore {
    const db = {
      collection: (name: string) => this.collectionRef(name),
      batch: () => {
        const ops: (() => void)[] = [];
        const batch = {
          set: (ref: DocumentReference, data: Data, opts?: { merge?: boolean }) => (ops.push(() => this.write(ref.path, data, opts?.merge === true)), batch),
          update: (ref: DocumentReference, data: Data) => (ops.push(() => this.update(ref.path, data)), batch),
          delete: (ref: DocumentReference) => (ops.push(() => void this.store.delete(ref.path)), batch),
          commit: async () => {
            const failure = this.failNextBatch;
            this.failNextBatch = null;
            if (failure) throw failure;
            ops.forEach((op) => op());
          },
        };
        return batch;
      },
      runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        for (let attempt = 0; attempt < 5; attempt++) {
          this.transactionRuns++;
          const reads = new Map<string, number>();
          const writes: (() => void)[] = [];
          const tx = {
            get: async (ref: DocumentReference) => (reads.set(ref.path, this.version(ref.path)), this.snap(ref.path)),
            getAll: async (...refs: DocumentReference[]) =>
              refs.map((ref) => (reads.set(ref.path, this.version(ref.path)), this.snap(ref.path))),
            set: (ref: DocumentReference, data: Data, opts?: { merge?: boolean }) => void writes.push(() => this.write(ref.path, data, opts?.merge === true)),
            update: (ref: DocumentReference, data: Data) => void writes.push(() => this.update(ref.path, data)),
          };
          const result = await fn(tx);
          const hook = this.beforeCommit;
          this.beforeCommit = null;
          hook?.();
          if ([...reads].some(([path, v]) => this.version(path) !== v)) continue;
          writes.forEach((w) => w());
          return result;
        }
        throw new Error("transaction contention");
      },
    };
    return db as unknown as Firestore;
  }
}
