/** In-memory stand-in for the parts of Firestore the logo code uses (#359 tests). */
export function fakeDb(seed: Record<string, Record<string, unknown>>) {
  const rows = new Map(Object.entries(seed));

  const makeRef = (path: string) => ({
    id: path.split('/').pop() as string,
    key: path,
    ref: undefined as unknown,
    async get() {
      const data = rows.get(path);
      return { exists: Boolean(data), data: () => (data ? { ...data } : undefined) };
    },
    async delete() {
      rows.delete(path);
    },
    collection(name: string) {
      return makeCollection(`${path}/${name}`);
    },
  });

  const makeQuery = (path: string, filters: Array<[string, unknown]>) => ({
    where(field: string, _op: '==', value: unknown) {
      return makeQuery(path, [...filters, [field, value]]);
    },
    limit() {
      return this;
    },
    async get() {
      const hit = [...rows.entries()].some(
        ([key, data]) =>
          key.startsWith(`${path}/`) && filters.every(([field, value]) => data[field] === value),
      );
      return { empty: !hit };
    },
  });

  const makeCollection = (path: string) => ({
    doc(id: string) {
      return makeRef(`${path}/${id}`);
    },
    where(field: string, op: '==', value: unknown) {
      return makeQuery(path, []).where(field, op, value);
    },
    orderBy(field: string, direction: 'asc' | 'desc') {
      return {
        select() {
          return this;
        },
        async get() {
          const docs = [...rows.entries()]
            .filter(([key]) => key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes('/'))
            .sort(([, a], [, b]) => String(a[field]).localeCompare(String(b[field])))
            .map(([key]) => ({ id: key.split('/').pop() as string, ref: makeRef(key) }));
          return { docs: direction === 'desc' ? docs.reverse() : docs };
        },
      };
    },
  });

  const db: any = {
    collection: (name: string) => makeCollection(name),
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const writes: Array<() => void> = [];
      const tx = {
        get: (target: any) => target.get(),
        set(target: any, data: Record<string, unknown>) {
          writes.push(() => rows.set(target.key, { ...data }));
        },
        create(target: any, data: Record<string, unknown>) {
          writes.push(() => {
            if (rows.has(target.key)) throw new Error(`already exists ${target.key}`);
            rows.set(target.key, { ...data });
          });
        },
        delete(target: any) {
          writes.push(() => rows.delete(target.key));
        },
        update(target: any, patch: Record<string, unknown>) {
          writes.push(() => {
            const current = rows.get(target.key);
            if (!current) throw new Error(`missing ${target.key}`);
            rows.set(target.key, { ...current, ...patch });
          });
        },
      };
      const result = await fn(tx);
      writes.forEach((write) => write());
      return result;
    },
  };
  return { db, rows };
}
