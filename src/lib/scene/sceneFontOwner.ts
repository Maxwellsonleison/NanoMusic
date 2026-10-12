/** Per-scene Mac font ownership: reuse exact URLs and discard late loads. */
export class SceneFontOwner {
  private generation = 0;
  private readonly pending = new Map<string, Promise<FontFace>>();
  private readonly loaded = new Set<FontFace>();

  load(url: string, family: string): Promise<FontFace> {
    const existing = this.pending.get(url);
    if (existing) return existing;
    const generation = this.generation;
    const font = new FontFace(family, `url("${url}")`);
    const promise = font.load().then(() => {
      if (generation !== this.generation) throw new DOMException("Scene font load was cancelled", "AbortError");
      document.fonts.add(font);
      this.loaded.add(font);
      return font;
    });
    this.pending.set(url, promise);
    return promise;
  }

  clear() {
    this.generation++;
    for (const font of this.loaded) document.fonts.delete(font);
    this.loaded.clear();
    this.pending.clear();
  }
}
