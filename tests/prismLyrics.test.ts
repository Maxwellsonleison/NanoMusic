import { environmentAt, imageWord, story } from "../src/themes/prism/imagery.ts";
import { CutMemory, due, selectWorld, sequence, type World } from "../src/themes/prism/sequence.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AnalysisFrame } from "../src/types.ts";
import { arrange, cadence, direct, Dynamics, fingerprint, phraseAt, type Shot } from "../src/themes/prism/direction.ts";
import { compose } from "../src/themes/prism/score.ts";
import { linkWords } from "../src/themes/prism/lettering.ts";

const seed = fingerprint("潮汐");
const song = ["星光","潮水在倒数","越过这片海","把风留给我","再见","转身","越过这片海","把风留给我","晚安"];
const plan = (words: string[]) => arrange(words.map((text, i) => ({ text, time: i * 3 })), seed);
const phrases = plan(song);
const music = new Dynamics();
const measure = (s: string) => Array.from(s).reduce((n, c) => n + (/[a-z0-9 ]/i.test(c) ? .56 : 1), 0);

test("recurring runs form refrains, isolated repeats and chants do not", () => {
  assert.deepEqual(phrases.map(p => p.refrain), [false,false,true,true,false,false,true,true,false]);
  assert.ok(phrases[1].lift && phrases[5].lift);
  assert.ok(plan(["啊","出发","啊","抵达"]).every(p => !p.refrain));
  assert.ok(plan(["走","停","走","停","走","停"]).every(p => !p.refrain));
});

test("a returning refrain preserves its focus and changes the aperture", () => {
  const a = direct(phrases[2], seed, music), b = direct(phrases[6], seed, music);
  assert.equal(a.scene, "hook");
  assert.equal(a.accent, b.accent);
  assert.notEqual(a.eclipse, b.eclipse);
  assert.notEqual(a.motion, b.motion);
});

test("binary seek resolves pre-roll, joined timestamps, interlude, final hold and rewind", () => {
  const p = arrange([{time:2,text:"海"},{time:2,text:"Sea"},{time:13,text:"星光"},{time:14,text:""}],seed);
  assert.equal(phraseAt(p,1),-1);
  assert.equal(p[phraseAt(p,2)].text,"海  Sea");
  assert.equal(p[phraseAt(p,10)].text,"");
  assert.equal(p[phraseAt(p,13.5)].text,"星光");
  assert.equal(p[phraseAt(p,16)].text,"");
  assert.equal(phraseAt(p,2.01),0);
  assert.equal(phraseAt([],4),-1);
  const outro = arrange([{time:5,text:"海"}],seed,28);
  assert.equal(outro[phraseAt(outro,21)].text,"");
});

test("short cues cut cleanly even during a sustained peak", () => {
  const p = arrange([{time:0,text:"逆风"},{time:.42,text:"前行"}],seed);
  const d = new Dynamics();
  d.active = true;
  d.drive = 1;
  assert.equal(direct(p[0],seed,d).motion,"cut");
  assert.equal(direct(p[1],seed,d).scene,"hit");
});

function feed(d: Dynamics, level: number, seconds: number, fps = 60) {
  let max = 0;
  for (let i = 0; i < seconds * fps; i++) {
    d.sample({sourceActive:true, energy:level, mid:level, bass:level, beat:i % (fps / 2) === 0 ? .86 : 0} as AnalysisFrame,1/fps);
    max = Math.max(max, d.rise);
  }
  return max;
}

test("learns startup gain, reacts once to a sustained rise, then rearms after a lull", () => {
  for (const fps of [30,60]) {
    const d = new Dynamics();
    feed(d,.02,.1,fps);
    assert.equal(feed(d,.22,4,fps),0);
    assert.equal(direct(phrases[0],seed,d).scene,"verse");
    assert.equal(feed(d,.83,1,fps),1);
    assert.equal(direct(phrases[0],seed,d).scene,"hit");
    feed(d,.83,3,fps);
    assert.ok(feed(d,.83,6,fps)<.01);
    feed(d,.12,4,fps);
    assert.equal(feed(d,.9,1.5,fps),1);
  }
});

test("instrument-free fallback changes direction across a continuous stanza", () => {
  let last: Shot | undefined;
  const shots = plan(Array.from({length:10},(_,i)=>"远方"+i)).map(p => last = direct(p,seed,music,last));
  assert.ok(shots.some(s => s.scene === "horizon"));
  assert.equal(new Set(shots.map(s => s.side)).size,2);
});

test("shared words can travel between two plates while articles stay secondary", () => {
  const shot = direct(phrases[0],seed,music);
  const page = (s: string) => compose(s,shot,1280,720,measure);
  const link = linkWords(page("灯火落在水面"),page("水面藏着夜的心跳"));
  assert.equal(link?.from.text,"水面");
  const words = page("in the night").words;
  assert.equal(words.find(w => w.strong)?.text,"night");
});

test("mixed-script lyrics wrap within each stage and preserve graphemes", () => {
  const text = "穿过海岸 👩‍🚀 e\u0301 到世界的另一端 Supercalifragilisticexpialidocious";
  for (const [width,height] of [[360,800],[1440,780],[860,320]]) {
    for (const p of phrases) {
      const {words} = compose(text,direct(p,seed,music),width,height,measure);
      assert.equal(words.map(w=>w.text).join(""),text.replace(/\s/g,""));
      assert.ok(words.some(w=>w.text.includes("👩‍🚀")));
      assert.ok(words.some(w=>w.text.includes("e\u0301")));
      for (const word of words) {
        assert.ok(Math.abs(word.x) + word.w / 2 < width * .42);
        assert.ok(Math.abs(word.y) + word.size / 2 < height * .25);
        assert.ok(word.start < word.end && word.end <= 1);
      }
    }
  }
});

test("leading credits, role markers and short breathing gaps do not become shots", () => {
  const lines = [
    [0,"信 - 歌手"],[2,"作曲：作曲者"],[3,"人声录音师 Recording：Studio"],[5,"男："],
    [5.5,"天色渐晚"],[7,""],[7.45,"女：路过人间"],[10,""],[20,"写下再见"],
  ].map(([time,text]) => ({ time: Number(time), text: String(text) }));
  const p = arrange(lines, seed, 24, "信");
  assert.deepEqual(p.map(q => q.text), ["天色渐晚", "路过人间", "", "写下再见"]);
  assert.equal(phraseAt(p,5),-1);
  assert.ok(Math.abs(p[0].span-1.95) < .001);
  assert.equal(lines[6].text,"女：路过人间");
});

test("a repeated lead-in gives way to a stronger independent refrain", () => {
  const hook = ["日出","越过长街","点亮了","第一扇窗"];
  const lead = ["翻过这座山","望向海边"];
  const p = plan(["天明",...lead,...hook,"新的一天","走在桥上","等候",...lead,...hook,...hook,"结束"]);
  assert.ok(!p[1].refrain && p[2].lift);
  assert.equal(p[3].ordinal,0);
  assert.equal(p[16].ordinal,0);
  assert.equal(p[16].occurrence,2);
});

test("rewritten reprise needs both a shared opening and matching cadence", () => {
  const refrain = ["往前走","想起你的微笑","乘风出发","去看花开"];
  const p = plan(["初见",...refrain,"遥远",...refrain,"浪潮","往前走","抬头是星光","落下的雨","一起等待"]);
  assert.ok(p.slice(-4).every(line=>line.refrain && line.occurrence===2));
  const changed = arrange(p.map((line,i)=>({time:line.start + (i>11?(i-11)*2:0),text:line.text})),seed);
  assert.ok(changed.slice(-4).every(line=>!line.refrain));
});

test("instrumental direction covers an entire song without repeating the last two settings", () => {
  const plan = sequence([],seed,"",138);
  const seen: World[] = [];
  for (const arc of plan.arcs) {
    const choice = selectWorld(plan,arc.start,music,seen);
    assert.notEqual(choice.world,seen.at(-1));
    assert.notEqual(choice.world,seen.at(-2));
    seen.push(choice.world);
  }
  assert.ok(new Set(seen).size >= 3 && seen.length > 6);
});

test("steady energy does not replay a three-scene loop on every verse", () => {
  const p = sequence([],seed,"",200);
  const seen: World[] = [];
  for (const [i, arc] of p.arcs.entries()) {
    arc.world = (["aurora","wash","passage"] as const)[i % 3];
    seen.push(selectWorld(p,arc.start,music,seen.slice(-10)).world);
    if (i >= 5) assert.notDeepEqual(seen.slice(-6,-3),seen.slice(-3));
  }
});

test("a familiar pair can resolve differently on a later track without counting a seek as a cut", () => {
  const memory = new CutMemory();
  const score = sequence([],seed,"",130);
  const pair: World[] = ["wash","passage"];
  const choose = () => selectWorld(score,0,music,pair,undefined,[],memory).world;
  const initial = choose();
  memory.record(["passage"],initial);
  assert.equal(choose(),initial);
  memory.record(pair,initial);
  assert.notEqual(choose(),initial);
  for (let i=0;i<120;i++) memory.record(["aurora","silk"],"wash");
  assert.equal(choose(),initial);
});

test("instrumental cuts wait briefly for a beat while lyric cues stay locked", () => {
  const [opening, shot] = sequence([],seed,"",100).arcs;
  const d = new Dynamics();
  assert.equal(due(shot,shot.start,d),true);
  d.active = true;
  assert.equal(due(opening,0,d),true);
  assert.equal(due(shot,shot.start,d),false);
  assert.equal(due(shot,shot.start+.75,d),true);
  d.pulse = .9;
  assert.equal(due(shot,shot.start-.1,d),false);
  assert.equal(due(shot,shot.start+.1,d),true);
});

test("contrasting imagery and timing choose distinct opening settings", () => {
  const openings = ["风雪山水江河花雨", "霓虹灯夜街車窓", "舞台的鼓点踏着节拍跳", "燃烧战斗冲破黑暗撞醒"].map(title =>
    selectWorld(sequence(plan(song),seed,title,120),0,music).world);
  assert.equal(new Set(openings).size,4);
});

test("neighbouring ballads get different openings and chorus directions from their imagery", () => {
  const words = ["细雨过江","水光","白云","落花","寒山","晚风","白云","落花"];
  const p = arrange(words.map((text,i) => ({text,time:5*i})),seed);
  const rain = sequence(p,seed,"雨季",40), moon = sequence(p,seed,"月影",40);
  assert.equal(rain.style,moon.style);
  assert.notEqual(rain.arcs[0].world,moon.arcs[0].world);
  assert.notEqual(selectWorld(rain,10,music).world,selectWorld(moon,10,music).world);
  const first = selectWorld(rain,0,music);
  assert.notEqual(selectWorld(rain,0,music,[],first.world).world,first.world);
  const previousRefrain = selectWorld(rain,30,music).world;
  const returning = selectWorld(rain,30,music,["silk"],"wash",[previousRefrain]);
  assert.notEqual(returning.world,previousRefrain);
  assert.notEqual(returning.world,"silk");
});

test("the lead-in contracts before a chorus and only its opening carries an accent", () => {
  const d = new Dynamics();
  const [lead, hook, body] = phrases.slice(1,4);
  assert.ok(cadence(lead,hook,hook.start-.03,d,false).gather > .8);
  assert.equal(cadence(lead,hook,hook.start-1,d,false).gather,0);
  const fast = cadence(hook,body,hook.start,d,false);
  const soft = cadence(hook,body,hook.start,d,true);
  assert.ok(fast.landing < soft.landing && fast.accent > soft.accent);
  assert.equal(cadence(body,undefined,body.start,d,false).accent,0);
  assert.equal(cadence(hook,body,hook.start+1,d,false).accent,0);
  d.pulse = 1;
  assert.ok(cadence(hook,body,hook.start,d,false).accent > fast.accent);
});

test("a silent tail cannot keep driving the camera", () => {
  const d = new Dynamics();
  feed(d,.8,3);
  feed(d,0,1.5);
  assert.ok(d.drive < .01);
});

test("motion follows sustained brightness without jumping on a single loud frame", () => {
  const slow = new Dynamics(), bright = new Dynamics();
  const sample = (d: Dynamics, treble: number) =>
    d.sample({sourceActive:true,energy:.7,mid:.68,bass:.8,treble,beat:0} as AnalysisFrame,1/60);
  for (let i = 0; i < 300; i++) {
    sample(slow,.34);
    sample(bright,.78);
  }
  assert.ok(bright.pace > slow.pace + .25);
  assert.equal(slow.drive,bright.drive);
  const prior = slow.travel;
  sample(slow,.99);
  assert.ok(Math.abs(slow.travel - prior) < .01);
  assert.ok(5 + slow.travel > 0);
});

test("short titles stay intact, possessives and kana endings do not take the accent", () => {
  const shot = direct(phrases[2],seed,music);
  const title = compose("走向 星光彼岸",shot,1280,720,measure,"星光彼岸");
  assert.equal(title.words[title.focus].text,"星光彼岸");
  const line = compose("你的 星光",shot,1280,720,measure);
  assert.equal(line.words[line.focus].text,"星光");
  const jp = compose("忘れないで",shot,1280,720,measure);
  assert.equal(jp.words.map(w=>w.text).join(""),"忘れないで");
  assert.ok(jp.words.every(w=>w.text!=="で" && w.text!=="ない"));
});

test("the returning hook can give the closing phrase a row of its own", () => {
  const first = direct(phrases[2],seed,music);
  const reprise = direct(phrases[6],seed,music);
  const line = "微光 穿过 海面";
  const a = compose(line,first,1440,720,measure), b = compose(line,reprise,1440,720,measure);
  assert.equal(a.words.at(-1)?.row,0);
  assert.equal(b.words.at(-1)?.row,1);
  assert.equal(b.words[b.focus].text,"海面");
});

test("reversed headers and split licence notices do not shift the first sung line", () => {
  const rows = ["乐队-远航","OP：出版","封面：画师","未经许可不得翻唱","或使用）","在风里","封面：又翻开一页","未经许可不得翻唱"]
    .map((text,time)=>({text,time}));
  const result = arrange(rows,seed,8,"远航");
  assert.deepEqual(result.map(p=>p.text),["在风里","封面：又翻开一页"]);
  assert.equal(result[0].start,5);
  assert.equal(arrange([{time:1,text:"The Band – Let Go (Live)"},{time:7,text:"Stay"}],seed,11,"Let Go (Live)")[0].start,7);
  assert.equal(arrange([{time:1,text:"再见-朋友"}],seed,4,"海上")[0].text,"再见-朋友");
});

test("a repeated verse can coexist with a stronger back-to-back chorus", () => {
  const verse = ["清晨","远山","小巷","木门"], chorus = ["听见浪潮","越过海岸","风吹来","漫天星光"];
  const p = plan([...verse,...chorus,...verse,...chorus,...chorus]);
  assert.deepEqual(p.filter(q=>q.entrance).map(q=>q.start),[12,36,48]);
  assert.equal(p[8].refrain,false);
  assert.equal(direct(p[4],seed,music).echo,false);
  assert.equal(direct(p[16],seed,music).echo,true);
  const score = sequence(p,seed,"",60);
  const seen: World[] = [];
  for (const t of [12,36,48]) {
    const picked = selectWorld(score,t,music,[],undefined,seen);
    seen.push(picked.world);
  }
  assert.equal(new Set(seen).size,3);
});

test("image envelopes cross a line boundary smoothly, decay and resolve after rewind", () => {
  const rows = [{time:3,text:"sunset by the ocean"},{time:6,text:"rain"},{time:9,text:"somewhere"},{time:35,text:"飞向天空"}];
  const p = arrange(rows,seed,44), track = story(p,"");
  const at = (t: number) => environmentAt(track,phraseAt(p,t),t,44,music);
  assert.ok(at(5.3).water>.95 && at(5.3).sunset>.95);
  assert.ok(at(8.9).rain>.95 && at(8.9).water>.4);
  const before = at(6-1e-6), after = at(6+1e-6);
  assert.ok(Math.abs(after.water - before.water)<.001);
  assert.ok(Math.abs(at(35-1e-6).rain - at(35).rain)<.001);
  assert.ok(at(32).water<.18 && at(38).lift>.95);
  assert.deepEqual(at(6+1e-6),after);
  assert.ok(!imageWord("train") && !imageWord("三月") && !imageWord("烛"));
  assert.ok(imageWord("提灯") && imageWord("夕焼け") && imageWord("moonlight"));
});

test("the same instrumental shot evolves with sustained sound without a jump on one transient", () => {
  const quiet = new Dynamics(), loud = new Dynamics();
  const field = story([],"");
  const at = (d: Dynamics) => environmentAt(field,-1,42,130,d);
  feed(quiet,.21,5); feed(loud,.86,5);
  assert.ok(at(loud).open > at(quiet).open + .28);
  const prior = at(quiet);
  feed(quiet,1,1/60);
  assert.ok(Math.abs(at(quiet).open - prior.open) < .01);
});

test("a compressed track can lift on sustained treble and a beat without an amplitude spike", () => {
  const d = new Dynamics();
  const sample = (treble: number,beat: number) => d.sample({
    sourceActive:true,energy:.75,bass:.86,mid:.7,treble,beat
  } as AnalysisFrame,1/60);
  for (let i=0;i<480;i++) sample(.35,0);
  assert.equal(d.rise,0);
  for (let i=0;i<100;i++) sample(.8,0);
  assert.equal(d.rise,0);
  sample(.8,.9);
  assert.equal(d.rise,1);
  for (let i=0;i<600;i++) sample(.8,i%30===0?.9:0);
  assert.ok(d.rise<.01);
});

test("a compound lyric image has priority over a pronoun", () => {
  const shot = direct(phrases[2],seed,music);
  const line = compose("我们 望向 海岸线",shot,1280,720,measure);
  assert.equal(line.words[line.focus].text,"海岸线");
});

test("sound relief travels through the depth planes at the same speed on 30 and 60 Hz displays", () => {
  for (const fps of [30,60]) {
    const d = new Dynamics();
    feed(d,.85,2,fps);
    const peak = d.trace(.5);
    feed(d,0,1,fps);
    assert.ok(d.trace(0)<.01);
    assert.ok(peak>.4 && Math.abs(d.trace(1.5)-peak)<.001);
    feed(d,0,9,fps);
    assert.ok(d.trace(8)<.01);
    assert.equal(new Dynamics().trace(3),0);
  }
});
