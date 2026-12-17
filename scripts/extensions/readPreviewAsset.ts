// CLI diagnostics only. Never send a preview token to the desktop repository.
export async function readPreviewAsset(
  transport: (request: Record<string, unknown>) => Promise<unknown>,
  session: string,
  path: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const asset = await transport({ op: "asset", session, path }) as {handle: string; size: number};
  let failed = false;
  try {
    const bytes = new Uint8Array(asset.size);
    for (let offset = 0; offset < asset.size; offset += 1048576) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      const { data } = await transport({op: "read", session, handle: asset.handle,
        offset, length: Math.min(1048576, asset.size - offset)}) as {data: string};
      const chunk = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      if (chunk.length !== Math.min(1048576, asset.size - offset)) throw Error("Truncated preview asset");
      bytes.set(chunk, offset);
    }
    return bytes;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await transport({op: "releaseAsset", session, handle: asset.handle});
    } catch (error) {
      // A concurrent session revocation must not replace the original failure.
      if (!failed) throw error;
    }
  }
}
