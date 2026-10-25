import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export async function discoverSceneProjects(library) {
  const scenes = [];
  for (const entry of await readdir(library, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(library, entry.name);
    try {
      const project = JSON.parse(await readFile(path.join(directory, 'project.json'), 'utf8'));
      // Preserve every declared Scene, including templates, unpacked projects
      // and broken entries: the renderer must report failures rather than
      // silently shrinking the acceptance inventory to scene.pkg files.
      if (typeof project.type === 'string' && project.type.toLowerCase() === 'scene') {
        scenes.push({ id: entry.name, title: project.title, entryFile: project.file, directory });
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return scenes.sort((a, b) => a.id.localeCompare(b.id));
}
