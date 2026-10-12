import * as THREE from "three";
import { sceneMediaTextureSize } from "./sceneMediaTextures.ts";
import type { SceneMediaTexture } from "./sceneMediaTextures.ts";

/** Player-owned artwork only. Package scripts never supply a URL. Decoding
 * happens asynchronously; the Frame Evaluator commits a prepared texture. */
export class SceneMediaTextureOwner {
  private url?: string;
  private generation = 0;
  private disposed = false;
  private pending?: { texture?: THREE.Texture };
  private current?: THREE.Texture;
  private previous?: THREE.Texture;
  private changedAtSeconds = 0;
  private loading?: HTMLImageElement;

  setUrl(url: string | undefined) {
    if (this.disposed || this.url === url) return;
    this.url = url;
    const generation = ++this.generation;
    this.cancelLoad();
    this.pending?.texture?.dispose();
    this.pending = undefined;
    if (!url) { this.pending = {}; return; }
    const image = new Image();
    // Tauri asset URLs are a distinct origin. Match its texture-loader CORS
    // contract so the bounded Canvas remains legal to upload to WebGL.
    image.crossOrigin = "anonymous";
    this.loading = image;
    image.onload = () => {
      if (this.disposed || generation !== this.generation) return;
      this.loading = undefined;
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = sceneMediaTextureSize(image.naturalWidth, image.naturalHeight);
      const context = canvas.getContext("2d");
      if (!context) return;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const texture = new THREE.CanvasTexture(canvas);
      texture.name = "nanomusic-media-thumbnail";
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.minFilter = texture.magFilter = THREE.LinearFilter;
      texture.generateMipmaps = false;
      this.pending?.texture?.dispose();
      this.pending = { texture };
    };
    image.onerror = () => {
      if (!this.disposed && generation === this.generation) { this.loading = undefined; this.pending = {}; }
    };
    image.src = url;
  }

  commitFrame(seconds = 0) {
    if (!this.pending) return;
    this.previous?.dispose();
    this.previous = this.current;
    this.current = this.pending.texture;
    this.changedAtSeconds = seconds;
    this.pending = undefined;
    if (!this.current) {
      this.previous?.dispose();
      this.previous = undefined;
    }
  }

  elapsedSeconds(seconds: number) {
    return this.current ? Math.max(0, seconds - this.changedAtSeconds) : undefined;
  }

  texture(name: SceneMediaTexture) {
    return name === "$mediaThumbnail" ? this.current : this.previous;
  }

  dispose() {
    this.disposed = true;
    this.generation += 1;
    this.cancelLoad();
    this.pending?.texture?.dispose();
    this.current?.dispose();
    this.previous?.dispose();
    this.pending = undefined;
    this.current = this.previous = undefined;
  }

  private cancelLoad() {
    if (!this.loading) return;
    this.loading.onload = this.loading.onerror = null;
    this.loading.removeAttribute("src");
    this.loading = undefined;
  }
}
