import { clamp, mix, smooth, type Dynamics, type Phrase } from "./direction.ts";

// These cues describe properties of the space. Several can coexist on one line.
// They are deliberately conservative: e.g. "train" isn't rain, 火花 isn't 花.
const cues = {
  water: /海岸线?|海辺|海边|看海|大海|海洋|海浪|潮汐|潮水|波涛|波浪|江河|江水|河畔|湖|溪|轻舟|搁浅|水面|水潺潺|波打ち際|\b(?:sea|coast|shore|ocean|waves?|tide|river|lake)\b/iu,
  sunset: /黄昏|日落|夕阳|晚霞|暮色|落日|夕暮れ|夕焼け|\b(?:dusk|sunset|twilight)\b/iu,
  lamps: /上元|元宵|灯笼|灯火|灯球|火树银花|良宵|万家灯|灯会|花灯|提灯|祭り|\b(?:lanterns?|festival)\b/iu,
  rain: /雨|涙|泪水|\b(?:rain(?:ing|y)?|downpour|storm|tears)\b/iu,
  moon: /月光|月亮|明月|月下|月色|月夜|月影|月明|(?<![一二三四五六七八九十\d])月$|月が|\bmoon(?:light)?\b/iu,
  rise: /飞|翔|翅膀|冲破|天空|云端|自由|绽放|抬头|天际|飞跃|空へ|翼|飛ぶ|\b(?:fly(?:ing)?|dreams?|soar|sky|rise|wings?|freedom|higher)\b/iu,
  ground: /脚下|脚步|地面|大地|坠落|落地|足元|落ち|\b(?:ground|earth|stand|fall(?:ing)?|feet|land)\b/iu,
  spin: /旋转|回旋|空翻|翻身|舞动|舞台|舞步|起舞|回る|踊り|\b(?:dance|dancing|spin(?:ning)?|twirl|whirl)\b/iu,
  strain: /战|撕|撞|击|创伤|枪|破碎|火花|黑暗|痛|裂|挣扎|壊|嘘|苦し|叫び|\b(?:fight|break|burn|shatter|fear|pain)\b/iu,
  memory: /思念|从前|回忆|曾经|身边|想念|独自|再见|孤独|沉默|彷徨|忧伤|别离|故乡|当年|遠く|記憶|寂し|切な|\b(?:alone|remember|memories|yesterday|past|miss|lost)\b/iu,
};
type Key = keyof typeof cues;
const keys = Object.keys(cues) as Key[];
type Image = Record<Key, number>;
type Knot = { start: number; target: Image; duration: number };
export type Story = { intro: Image; knots: Knot[]; instrumental: boolean };

export function imageWord(word: string) {
  return keys.some(k => cues[k].test(word));
}

export function compoundImage(word: string) {
  return keys.some(k => word.match(cues[k])?.[0] === word);
}

function read(text: string) {
  const image = {} as Image;
  for (const k of keys) image[k] = Number(cues[k].test(text));
  return image;
}

// Compile once. A cue leaves an afterimage and the next line can colour the
// end of this one. The envelope is indexed by time, including after a seek.
export function story(song: Phrase[], title: string): Story {
  const intro = read(title);
  const knots = song.map(({ start, text, span, fast }) => ({
    start, target: read(text), duration: Math.min(span, fast ? .9 : 2.1),
  }));
  for (const key of keys) {
    let echo = 0, hits = 0;
    for (const [i, knot] of knots.entries()) {
      hits += knot.target[key];
      const gap = knot.start - (knots[i - 1]?.start ?? 0);
      echo = Math.max(knot.target[key], echo * Math.exp(-gap / 7));
      knot.target[key] = echo;
    }
    const base = Math.max(intro[key] * (hits ? .16 : .34), Math.min(.18, hits * .035));
    intro[key] = Math.max(intro[key] * .88, base);
    let preview = 0;
    for (let i = knots.length - 1; i >= 0; i--) {
      const { start, target } = knots[i];
      const gap = (knots[i + 1]?.start ?? start) - start;
      preview = Math.max(target[key], preview * Math.exp(-gap / 3.8));
      target[key] = base + (1 - base) * preview;
    }
  }
  return { intro, knots, instrumental: !song.some(p => p.text) };
}

export type Environment = ReturnType<typeof environmentAt>;

// Keep the glass and its lettering in one palette. Only the small changes
// inside that palette follow the current line.
export function paletteHue(hue: number, env: Environment) {
  const tint = env.temperature > 0 ? 29 - 43 * env.phase * env.sunset : 194 + 28 * env.moon;
  return hue + ((tint - hue + 540) % 360 - 180) * smooth(Math.abs(env.temperature) * 1.5);
}

export function environmentAt(story: Story, index: number, time: number, duration: number, music: Dynamics) {
  const to = story.knots[index];
  const previous = story.knots[index - 1];
  const from = previous?.target ?? story.intro;
  const t = to ? smooth((time - to.start) / to.duration) : 0;
  const decay = (age: number) => 1 - .7 * smooth((age - 6) / 12);
  const release = to ? decay(time - to.start) : 1;
  const carry = previous && to ? decay(to.start - previous.start) : 1;
  const value = (key: Key) => to ? mix(from[key] * carry, to.target[key] * release, t) : from[key];
  const phase = duration > 0 ? smooth(time / duration) : 0;
  const water = value("water"), sunset = value("sunset"), rain = value("rain");
  const lamps = value("lamps"), moon = value("moon");
  const memory = value("memory"), strain = value("strain");
  // Musical dynamics still shape the shot with no recognisable words.
  const air = music.brightness - .5;
  const lift = value("rise") - value("ground") + (story.instrumental ? air * .86 : 0);
  const open = clamp(.12 + .68 * music.swell + .28 * air + .44 * lift - .3 * memory + .49 * music.bloom +
    (story.instrumental ? .4 * (music.swell + air - .4) : 0));
  const spin = value("spin");
  const force = clamp(.56 * strain + .73 * music.impact + .24 * music.swell - .26 * memory);
  const tide = clamp(water + .52 * rain + .61 * moon);
  const horizon = .84 - .153 * tide + .063 * open + .062 * lift + .023 * Math.sin(time * .25);
  const warm = Math.max(story.intro.sunset, story.intro.lamps);
  const cool = Math.max(story.intro.rain, story.intro.moon);
  const temperature = (warm - cool) / .88;
  return { water, sunset, lamps, rain, moon, memory, lift, spin, open, force, tide, phase, horizon, temperature,
    instrumental: story.instrumental };
}
