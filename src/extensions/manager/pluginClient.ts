import type { PluginManifest, PluginSettingsPreview } from "../contracts/plugin.ts";
import type { ThemeSettings } from "../contracts/package.ts";
import type { ManagerSnapshot } from "./pluginSnapshot.ts";

export type Transport = (request: Record<string, unknown>) => Promise<unknown>;
export type Quality = { id: string; label: string; format: string };
export type Item = { id: string; title: string; artist: string; qualities: Quality[] };
export type Review = { proof: string; directory: string; items: { title: string; artist: string; quality: Quality }[] };
export type Task = {
  id: string;
  title: string;
  quality: Quality;
  state: string;
  reason?: string | null;
  downloaded: number;
  total?: number | null;
  savedPath?: string | null;
  filename?: string | null;
  replacementFor?: string | null;
  discardable?: boolean;
  packageId: string;
  sourceId: string;
  sourceDigest: string | null;
  compatibility: "continue" | "reparse" | "missingSource" | null;
};
export type ContinueResult = { id: string; accepted: boolean; error?: { code: string; message: string } };

type Profile = { version: string; author: string; hostApi: string; networkMethods: string[] };
export type ContributionContract = { dataVersion: number | null; readableDataVersions: number[]; formats: string[] };
export type UpdateReview = PluginSettingsPreview & {
  impact: {
    current: Profile;
    candidate: Profile;
    contributions: {
      kind: PluginManifest["contributions"][number]["type"];
      id: string;
      before: ContributionContract | null;
      after: ContributionContract | null;
    }[];
  };
  reviewId: string;
  removedSkin: string | null;
  tasks: { resumable: number; reparse: number; missingSource: number; missingSourceIds: string[]; active: number };
};

type Target = { id: string; digest: string; revision: number };
type Query = { query: string };
type Source = Query & { package: string; source: string };
type Page = { items: Item[]; hasMore: boolean };
type Lyrics = { id: string; title: string; artist: string; album: string; durationMs?: number };
type NetworkApproval = { domains: string[]; mediaDelivery: NonNullable<PluginManifest["mediaDelivery"]> };
export type PackageChanges = {
  toggle: { id: string; enabled: boolean };
  remove: { id: string; keepSettings: boolean };
  pluginSettings: { id: string; digest: string; settings: ThemeSettings };
  pluginDiscardUpdate: { id: string; digest: string };
  sourceEnable: { id: string; digest: string } & NetworkApproval;
};

type Commands = {
  pluginUpdateSettings: [Target, UpdateReview];
  pluginUpdate: [Target & NetworkApproval & {
    reviewId: string;
    settingsOverrides: Record<string, string | boolean | number>;
  }, ManagerSnapshot];
  sourceSearch: [Source & { path: string; artist: string; title: string; album: string }, Lyrics[]];
  sourceFetch: [Query & { candidate: string }, { previewId: string; content: string }];
  sourceApply: [Query & { preview: string }, void];
  sourceCancel: [Query, void];
  audioCancel: [Query, void];
  audioDefaultDirectory: [Record<string, never>, { directory: string }];
  audioPickDirectory: [{ english: boolean }, { directory: string } | null];
  audioOpenDirectory: [{ path: string }, { opened: boolean }];
  audioClearCompleted: [{ id?: string }, { removed: number }];
  audioTasks: [{ offset: number }, Task[]];
  audioNext: [Query, Page];
  audioRecover: [Query & { id: string; input: string }, Page];
  audioResolve: [Source & { input: string }, Page];
  audioPropose: [Query & { selections: { itemId: string; qualityId: string; filename?: string }[]; english: boolean; directory?: string }, Review];
  audioConfirm: [{ operationId: string; proof: string }, string[]];
  audioDismissReview: [{ proof: string }, void];
  audioContinueBatch: [{ ids: string[] }, ContinueResult[]];
  audioDiscard: [{ id: string; keepFiles: boolean }, void];
  audioImport: [{ id: string; operationId: string }, string];
  audioPause: [{ id: string }, void];
  audioContinue: [{ id: string }, void];
};

export type UpdateApproval = Commands["pluginUpdate"][0];

// Search and resolve results are deliverable only after a fresh authority read.
// Cancellation and task controls must never wait for another package's worker.
export class PluginClient {
  private transport: Transport;
  private refresh: () => Promise<unknown>;

  constructor(transport: Transport, refresh: () => Promise<unknown>) {
    this.transport = transport;
    this.refresh = refresh;
  }

  request = async <K extends keyof Commands>(op: K, values: Commands[K][0]): Promise<Commands[K][1]> => {
    const verify = ["sourceSearch", "sourceFetch", "audioResolve", "audioRecover", "audioNext"].includes(op);
    let result: unknown;
    try {
      result = await this.transport({ op, ...values });
    } catch (error) {
      if (verify || op === "pluginUpdateSettings") await this.refresh().catch(() => undefined);
      throw error;
    }
    if (verify) await this.refresh();
    return result as Commands[K][1];
  };
}
