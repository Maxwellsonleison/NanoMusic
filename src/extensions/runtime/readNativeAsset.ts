// One owned native handle per read; it never escapes into the URL cache.
export async function readNativeThemeAsset(
  transport: (request: Record<string, unknown>) => Promise<unknown>,
  instance: string,
  path: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const asset = await transport({ op: "asset", instance, path }) as {handle: string; size: number};
  let failed = false;
  try {
    const bytes = new Uint8Array(asset.size);
    for (let offset = 0; offset < asset.size; offset += 1048576) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      const encoded = await transport({op: "read", instance, handle: asset.handle,
        offset, length: Math.min(1048576, asset.size - offset)}) as string;
      bytes.set(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)), offset);
    }
    return bytes;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await transport({op: "releaseAsset", instance, handle: asset.handle});
    } catch (error) {
      // A concurrent instance revocation must not replace the original failure.
      if (!failed) throw error;
    }
  }
}
