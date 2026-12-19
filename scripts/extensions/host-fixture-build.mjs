// Only opt-in QA entries replace the presentation binding. All other imports,
// including the manager and the repository transport, use the ordinary build.
export function hostFixtureBuild() {
  return {
    name: "native-host-layers",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "./extensions/host/playerPresentation" && importer?.endsWith("/src/App.tsx")) {
        return this.resolve("./dev/hostFixture", importer);
      }
    },
    generateBundle(_, bundle) {
      const modules = Object.values(bundle).flatMap(chunk => chunk.type === "chunk" ? Object.keys(chunk.modules) : [])
        .map(id => id.replaceAll("\\", "/"));
      for (const file of ["dev/hostFixture.tsx", "extensions/host/PlayerEffectLayer.tsx", "extensions/host/PlayerLyricsLayer.tsx"]) {
        const matches = modules.filter(id => id.endsWith("/src/" + file));
        if (matches.length !== 1) this.error("Expected one copy of " + file + ", found " + matches.length);
      }
      for (const id of modules) {
        if (/\/(src\/dev\/playback|(?:scripts|src)\/extensions\/(?:format[12]|playback))\//.test(id))
          this.error("Legacy playback dependency in host fixture " + id);
      }
    },
  };
}
