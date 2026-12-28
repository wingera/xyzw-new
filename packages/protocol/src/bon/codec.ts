const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ITEMS = 65536;
const MAX_NODES = 200000;
// Server catalogues can contain millions of values unrelated to the account.
// Bound traversal separately from the nodes retained in the result.
const MAX_SKIPPED = 3_000_000;
const MAX_CATALOG_STRINGS = 400_000;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function check(ok: boolean): asserts ok {
  if (!ok) throw new RangeError("Invalid BON value or size");
}

export class DataReader {
  private readonly buf: Buffer;
  private offset = 0;
  private strings: string[] = [];
  private nodes = 0;
  private skipped = 0;
  private stringLimit = MAX_NODES;
  constructor(bytes: Uint8Array) {
    check(bytes.length <= MAX_BYTES);
    this.buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private take(n: number) {
    check(n <= this.buf.length - this.offset);
    this.offset += n;
    return this.offset - n;
  }
  private byte() {
    return this.buf.readUInt8(this.take(1));
  }
  private length(max = MAX_BYTES) {
    let result = 0;
    for (let shift = 0; shift <= 21; shift += 7) {
      const b = this.byte();
      result += (b & 127) * 2 ** shift;
      check(result <= max);
      if (b < 128) return result;
    }
    throw new RangeError("Invalid BON length");
  }
  private read(
    depth: number,
    keep = true,
    fields?: ReadonlySet<string>,
    onTopKey?: (key: string) => void,
  ): unknown {
    check(depth <= 64);
    if (keep) check(++this.nodes <= MAX_NODES);
    else check(++this.skipped <= MAX_SKIPPED);
    const tag = this.byte();
    switch (tag) {
      case 0:
        return null;
      case 1:
        return this.buf.readInt32LE(this.take(4));
      case 2: {
        const n = this.buf.readBigInt64LE(this.take(8));
        return Number.isSafeInteger(Number(n)) ? Number(n) : n;
      }
      case 3:
      case 4: {
        const n =
          tag === 3
            ? this.buf.readFloatLE(this.take(4))
            : this.buf.readDoubleLE(this.take(8));
        check(Number.isFinite(n));
        return n;
      }
      case 5:
      case 7: {
        const n = this.length();
        const bytes = this.buf.subarray(this.take(n), this.offset);
        if (tag === 7) return keep ? new Uint8Array(bytes) : undefined;
        // BON references can point into an earlier, skipped field.
        check(this.strings.length < this.stringLimit);
        const str = utf8.decode(bytes);
        this.strings.push(str);
        return str;
      }
      case 6: {
        const b = this.byte();
        check(b <= 1);
        return b === 1;
      }
      case 8: {
        const size = this.length(MAX_ITEMS);
        const obj: Record<string, unknown> | undefined = keep ? {} : undefined;
        const seen = !keep || fields ? new Set<string>() : undefined;
        for (let i = 0; i < size; i++) {
          const key = this.read(depth + 1, keep);
          check(
            typeof key === "string" ||
              typeof key === "number" ||
              typeof key === "bigint",
          );
          const k = String(key);
          check(
            k !== "__proto__" &&
              k !== "constructor" &&
              k !== "prototype" &&
              !(seen ? seen.has(k) : Object.hasOwn(obj!, k)),
          );
          seen?.add(k);
          onTopKey?.(k);
          if (obj && (!fields || fields.has(k))) obj[k] = this.read(depth + 1);
          else this.read(depth + 1, false);
        }
        return obj;
      }
      case 9: {
        const size = this.length(MAX_ITEMS);
        const list: unknown[] | undefined = keep ? [] : undefined;
        for (let i = 0; i < size; i++) {
          const item = this.read(depth + 1, keep);
          list?.push(item);
        }
        return list;
      }
      case 10: {
        const date = new Date(Number(this.buf.readBigInt64LE(this.take(8))));
        check(Number.isFinite(date.getTime()));
        return date;
      }
      case 99: {
        const str = this.strings[this.length(this.stringLimit)];
        check(str !== undefined);
        return str;
      }
      default:
        throw new RangeError("Unknown BON type");
    }
  }
  decode() {
    const result = this.read(0);
    check(this.offset === this.buf.length);
    return result;
  }
  decodeServerList(
    fields: ReadonlySet<string>,
    onTopKey?: (key: string) => void,
  ) {
    check(this.buf[0] === 8);
    this.stringLimit = MAX_CATALOG_STRINGS;
    const result = this.read(0, true, fields, onTopKey);
    check(this.offset === this.buf.length);
    return result;
  }
}

export class DataWriter {
  private buf = Buffer.alloc(256);
  private offset = 0;
  private strings = new Map<string, number>();
  private nodes = 0;
  private reserve(n: number) {
    const start = this.offset;
    this.offset += n;
    check(this.offset <= MAX_BYTES);
    if (this.offset > this.buf.length) {
      const next = Buffer.alloc(
        Math.min(MAX_BYTES, Math.max(this.offset, this.buf.length * 2)),
      );
      this.buf.copy(next);
      this.buf = next;
    }
    return start;
  }
  private byte(b: number) {
    const i = this.reserve(1);
    this.buf[i] = b;
  }
  private length(n: number) {
    while (n >= 128) {
      this.byte(128 | (n & 127));
      n >>>= 7;
    }
    this.byte(n);
  }
  private write(value: unknown, depth: number) {
    check(depth <= 64 && ++this.nodes <= MAX_NODES);
    if (value === null) {
      this.byte(0);
      return;
    }
    if (typeof value === "boolean") {
      this.byte(6);
      this.byte(+value);
      return;
    }
    if (typeof value === "number") {
      check(Number.isFinite(value));
      if (!Number.isInteger(value)) {
        this.byte(4);
        const i = this.reserve(8);
        this.buf.writeDoubleLE(value, i);
        return;
      }
      check(Number.isSafeInteger(value));
      if ((value | 0) === value) {
        this.byte(1);
        const i = this.reserve(4);
        this.buf.writeInt32LE(value, i);
        return;
      }
      value = BigInt(value);
    }
    if (typeof value === "bigint" || value instanceof Date) {
      this.byte(value instanceof Date ? 10 : 2);
      const i = this.reserve(8);
      this.buf.writeBigInt64LE(
        typeof value === "bigint" ? value : BigInt(value.getTime()),
        i,
      );
      return;
    }
    if (typeof value === "string") {
      const index = this.strings.get(value);
      if (index !== undefined) {
        this.byte(99);
        this.length(index);
        return;
      }
      this.strings.set(value, this.strings.size);
      this.byte(5);
      const size = Buffer.byteLength(value);
      this.length(size);
      const i = this.reserve(size);
      this.buf.write(value, i, size, "utf8");
      return;
    }
    if (value instanceof Uint8Array) {
      this.byte(7);
      this.length(value.length);
      const i = this.reserve(value.length);
      this.buf.set(value, i);
      return;
    }
    if (Array.isArray(value)) {
      check(value.length <= MAX_ITEMS);
      this.byte(9);
      this.length(value.length);
      for (const item of value) this.write(item, depth + 1);
      return;
    }
    check(
      value !== null &&
        typeof value === "object" &&
        (value instanceof Map ||
          Object.getPrototypeOf(value) === Object.prototype ||
          Object.getPrototypeOf(value) === null),
    );
    const entries =
      value instanceof Map ? value : new Map(Object.entries(value));
    check(entries.size <= MAX_ITEMS);
    this.byte(8);
    this.length(entries.size);
    for (const [key, item] of entries) {
      check(
        typeof key === "string" ||
          typeof key === "number" ||
          typeof key === "bigint",
      );
      this.write(key, depth + 1);
      this.write(item, depth + 1);
    }
  }
  encode(value: unknown) {
    this.write(value, 0);
    return new Uint8Array(this.buf.subarray(0, this.offset));
  }
}
export const bon = {
  encode: (value: unknown) => new DataWriter().encode(value),
  decode: (bytes: Uint8Array) => new DataReader(bytes).decode(),
};
