import { Channel, invoke } from "@tauri-apps/api/core";
import { fail, perform, References, Rejected, type Data, type Host, type Job } from "./actions";
import { themes } from "./themes";

type Peer = { client: string; pid: number; scopes: string[]; refs: References };
type Event =
  ({ type: "job" } & Job) | { type: "connect"; client: string; pid: number } | { type: "closed"; client: string };
type Review = { expires: number; peer: Peer; message: string; answer: (approved?: boolean) => void };
type State = { generation?: string; scopes: string[]; peers: Peer[]; pairing: number; review?: Review; log: string[] };
let state: State = { scopes: [], peers: [], pairing: 0, log: [] };
let host: Host | undefined;
export function bindHost(next?: Host) {
  host = next;
}
const current = () => host ?? fail("HOST_NOT_READY");
const listeners = new Set<() => void>();
export const snapshot = () => state;
export const isEnabled = () => !!state.generation;
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function update(patch: Partial<State>, event?: string) {
  const now = Date.now();
  const log = (patch.log ?? state.log).filter((item) => Date.parse(item.slice(0, 24)) > now - 604800000);
  if (event) log.unshift(new Date(now).toISOString() + "  " + event);
  state = { ...state, ...patch, log: log.slice(0, 500) };
  listeners.forEach((fn) => fn());
}
const send = <T = boolean>(op: string, data: Data = {}, channel?: Channel<Event>) =>
  invoke<T>("automation", { request: { op, generation: state.generation, ...data }, channel: channel ?? null });
export const config = () => send<Data>("config").then((value) => JSON.stringify(value, null, 2));
export const clearLog = () => update({ log: [] });
export async function enable() {
  const channel = new Channel<Event>();
  const info = await send<Pick<State, "generation" | "scopes">>("enable", {}, channel);
  channel.onmessage = (event) => {
    if (state.generation !== info.generation) return;
    if (event.type === "connect") {
      const peer = { client: event.client, pid: event.pid, scopes: [], refs: new References() };
      update({ peers: [...state.peers, peer], pairing: 0 }, "connect " + peer.pid);
    } else {
      const peer = state.peers.find((p) => p.client === event.client);
      if (!peer) return;
      if (event.type === "closed") drop(peer);
      else void run(peer, event);
    }
  };
  update(info, "enable");
}
function drop(peer: Peer) {
  if (state.review?.peer === peer) state.review.answer();
  update({ peers: state.peers.filter((p) => p !== peer) }, "disconnect " + peer.pid);
}
export async function disable() {
  await send("off");
  state.review?.answer();
  update({ generation: undefined, scopes: [], peers: [], pairing: 0 }, "disable");
}
export async function pair(open: boolean) {
  await send(open ? "pair" : "cancelPair");
  update({ pairing: open ? Date.now() + 60000 : 0 });
}
export async function permissions(peer: Peer, scopes: string[]) {
  if (!state.peers.includes(peer)) return;
  const client = peer.client;
  if (!scopes.length) {
    drop(peer);
    await send("revoke", { client });
    return;
  }
  await send("grant", { client, scopes });
  if (state.review?.peer === peer) state.review.answer();
  update(
    { peers: state.peers.map((p) => (p === peer ? { ...p, scopes } : p)) },
    "grant " + peer.pid + " " + scopes.join(" "),
  );
}

let writing = false;
async function run(peer: Peer, job: Job) {
  const { client, id, name } = job;
  const generation = state.generation;
  const expires = Math.min(job.expiresAtMs, Date.now() + job.budgetMs);
  const valid = () => state.generation === generation && state.peers.includes(peer) && Date.now() < expires;
  const claim = async () => {
    if (!valid()) fail("REVOKED");
    await send("claim", { client, id, generation }).catch(() => fail("REVOKED"));
    if (!valid()) fail("REVOKED");
  };
  function confirm(message: string) {
    if (!valid()) fail("REVOKED");
    if (state.review) fail("BUSY");
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => answer(), expires - Date.now());
      function answer(value?: boolean) {
        if (state.review?.answer !== answer) return;
        clearTimeout(timer);
        update({ review: undefined });
        if (Date.now() >= expires) reject(new Rejected("EXPIRED"));
        else if (!value) reject(new Rejected("USER_DECLINED"));
        else resolve();
      }
      update({ review: { peer, message, answer, expires } });
    });
  }
  let result: Data;
  const write = !!job.args.operationKey;
  // Approval dialogs must not hold the playback control lock.
  const serial = write && !job.confirm && name !== "pause";
  const locked = serial && !writing;
  if (locked) writing = true;
  try {
    if (serial && !locked) fail("BUSY");
    const ctx = { claim, valid, confirm };
    const data =
      name === "list_themes" || name === "set_theme"
        ? await themes(job, peer.refs, ctx, current().language)
        : await perform(job, peer.refs, current, ctx);
    result = { status: "succeeded", data };
  } catch (error) {
    const code =
      error instanceof Rejected
        ? error.message
        : error && typeof error === "object" && "code" in error && error.code === "REVISION_CONFLICT"
          ? "REVISION_CONFLICT"
          : ["REVISION_CONFLICT", "INVALID_ARGUMENT", "BUSY", "NOT_FOUND"].includes(String(error))
            ? String(error)
            : write
              ? "OUTCOME_UNKNOWN"
              : "HOST_NOT_READY";
    result = {
      status:
        code === "EXPIRED"
          ? "expired"
          : code === "USER_DECLINED"
            ? "cancelled"
            : code === "OUTCOME_UNKNOWN"
              ? "unknown"
              : "failed",
      error: { code },
    };
  } finally {
    if (locked) writing = false;
  }
  const delivered = await send("complete", { client, id, result, generation }).catch(() => false);
  update({}, [peer.pid, name, delivered ? result.status : "disconnected"].join(" "));
}
