/** QA-only matched-byte control. Both arms preload exactly the same scalar
 * records AND numeric arrays before warmup; only preparation per send differs. */
export function createSerializationReplay(records: readonly unknown[], hashes: readonly string[]) {
  if (records.length === 0 || records.length !== hashes.length) throw Error("Invalid replay payload inventory");
  const freeze = (value: unknown): unknown => {
    if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
    return value;
  };
  const frozen = records.map(record => freeze(record));
  const encoded = frozen.map(record => Object.freeze(Array.from(new TextEncoder().encode(JSON.stringify(record, null, 2)))));
  return Object.freeze({
    count: frozen.length,
    bytes(index: number, mode: "S" | "P") {
      if (!Number.isInteger(index) || index < 0 || index >= frozen.length) throw Error("Replay index out of range");
      return mode === "P" ? encoded[index]! : Array.from(new TextEncoder().encode(JSON.stringify(frozen[index], null, 2)));
    },
    sha256(index: number) { return hashes[index]!; },
  });
}
