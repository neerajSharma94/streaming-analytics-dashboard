/** Compact, growable storage for the in-browser demo: typed-array columns, string interning, a min-heap. */

type TypedArray = Float64Array | Float32Array | Uint32Array | Uint16Array | Uint8Array;
type TypedArrayCtor<T extends TypedArray> = new (length: number) => T;

/** Append-only typed-array column that doubles its capacity as it fills. */
export class Column<T extends TypedArray> {
  a: T;
  n = 0;

  constructor(
    private ctor: TypedArrayCtor<T>,
    capacity = 4096,
  ) {
    this.a = new ctor(capacity);
  }

  push(v: number): number {
    if (this.n === this.a.length) {
      const next = new this.ctor(this.a.length * 2);
      next.set(this.a);
      this.a = next;
    }
    this.a[this.n] = v;
    return this.n++;
  }

  get(i: number): number {
    return this.a[i]!;
  }

  set(i: number, v: number): void {
    this.a[i] = v;
  }
}

export const f64 = (cap?: number) => new Column(Float64Array, cap);
export const u32 = (cap?: number) => new Column(Uint32Array, cap);
export const u16 = (cap?: number) => new Column(Uint16Array, cap);
export const u8 = (cap?: number) => new Column(Uint8Array, cap);

/** Maps strings to small integers. With `nullable`, id 0 stands for null. */
export class Interner {
  readonly list: (string | null)[] = [];
  private map = new Map<string, number>();

  constructor(nullable = false) {
    if (nullable) this.list.push(null);
  }

  id(s: string | null): number {
    if (s === null) return 0;
    let id = this.map.get(s);
    if (id === undefined) {
      id = this.list.length;
      this.list.push(s);
      this.map.set(s, id);
    }
    return id;
  }

  find(s: string): number | undefined {
    return this.map.get(s);
  }

  value(id: number): string | null {
    return this.list[id] ?? null;
  }

  get size(): number {
    return this.list.length;
  }
}

/** Binary min-heap keyed by `ts`. Holds the events of sessions that are still unfolding. */
export class Heap<T extends { ts: number }> {
  private items: T[] = [];

  get size(): number {
    return this.items.length;
  }

  peek(): T | undefined {
    return this.items[0];
  }

  push(item: T): void {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.ts <= a[i]!.ts) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }

  pop(): T | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0 && last) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.ts < a[m]!.ts) m = l;
        if (r < a.length && a[r]!.ts < a[m]!.ts) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}

/** First index in a sorted column whose value is >= x. */
export function lowerBound(col: Column<Float64Array>, x: number, lo = 0, hi = col.n): number {
  const a = col.a;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
