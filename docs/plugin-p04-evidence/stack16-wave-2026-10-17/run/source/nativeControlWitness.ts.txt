// QA only. The registry must not become an owner of retired DOM/GL objects.
type Scalar = string | number | boolean | null;
export class WeakControlWitness {
  private ids = new WeakMap<object, number>();
  private rows = new Map<number, { weak: WeakRef<object>; meta: Record<string, Scalar> }>();
  private nextId = 0;
  remember(value: object, meta: Record<string, Scalar>) {
    const old = this.ids.get(value);
    if (old) return old;
    if (Object.values(meta).some((v) => v !== null && !["string", "number", "boolean"].includes(typeof v)))
      throw Error("QA metadata must contain only primitive values");
    const id = ++this.nextId;
    this.ids.set(value, id);
    this.rows.set(id, { weak: new WeakRef(value), meta: { ...meta } });
    return id;
  }
  snapshot(describe: (value: object) => Record<string, Scalar>) {
    return [...this.rows].map(([id, { weak, meta }]) => {
      const value = weak.deref();
      return { id, ...meta, alive: !!value, ...(value ? describe(value) : {}) };
    });
  }
}
