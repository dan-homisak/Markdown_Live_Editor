import * as vscode from "vscode";
import type { Version, Versions } from "../shared/comparisonChoices";

/** The parts used here of the API of VS Code's built-in Git extension, version 1. */
interface GitCommit { hash: string; message: string; commitDate?: Date; authorDate?: Date }
interface GitRef { type: 0 | 1 | 2; name?: string; commit?: string; remote?: string; commitDetails?: { commitDate?: Date } }
interface GitChange { uri: vscode.Uri }
export interface GitRepository {
  state: { HEAD?: { name?: string; commit?: string }; indexChanges: GitChange[] };
  log(options: { path: string; maxEntries: number }): Promise<GitCommit[]>;
  getCommit(ref: string): Promise<GitCommit>;
  getRefs(query: { sort: "committerdate"; includeCommitDetails: boolean }): Promise<GitRef[]>;
  getBranchBase(name: string): Promise<{ name?: string; remote?: string } | undefined>;
  getMergeBase(one: string, other: string): Promise<string | undefined>;
}
interface GitApi {
  state: "uninitialized" | "initialized";
  onDidChangeState: vscode.Event<GitApi["state"]>;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
  getRepository(uri: vscode.Uri): GitRepository | null;
  getRepositoryRoot(uri: vscode.Uri): Promise<vscode.Uri | null>;
  openRepository(root: vscode.Uri): Promise<GitRepository | null>;
}

const COMMIT_LIMIT = 200;
const READY_TIMEOUT_MS = 5000;
const shortHash = (hash: string): string => hash.slice(0, 7);
const firstLine = (message: string): string => message.split(/\r?\n/u, 1)[0];

/** The versions Git has of one file. `null` where Git is off, or the file is in no repository. */
export class GitVersions {
  private constructor(private readonly api: GitApi, private readonly repository: GitRepository, private readonly file: vscode.Uri) {}

  public static async of(file: vscode.Uri): Promise<GitVersions | null> {
    const extension = vscode.extensions.getExtension<{ enabled: boolean; getAPI(version: 1): GitApi }>("vscode.git");
    if (!extension || file.scheme === "untitled") return null;
    try {
      const { enabled, getAPI } = await extension.activate().then(git => ({ enabled: git.enabled, getAPI: () => git.getAPI(1) }));
      if (!enabled) return null;
      const api = getAPI();
      await ready(api);
      let repository = api.getRepository(file);
      if (!repository) {
        // Git looks for a repository when a text editor opens, and a live editor is none.
        const root = await api.getRepositoryRoot(file);
        repository = root && await api.openRepository(root);
      }
      return repository && new GitVersions(api, repository, file);
    } catch {
      return null;
    }
  }

  /** Each part comes on its own: a long history does not hold back the branches. */
  public parts(): Promise<Partial<Versions>>[] {
    const none = (): Partial<Versions> => ({});
    return [this.head().catch(none), this.commits().catch(none), this.refs().catch(none), this.base().catch(none)];
  }

  public uri({ kind, ref = "" }: Version): vscode.Uri {
    // In full, because a branch and a tag can have the same name.
    const folder = kind === "branch" ? "refs/heads/" : kind === "remote" ? "refs/remotes/" : kind === "tag" ? "refs/tags/" : "";
    return this.api.toGitUri(this.file, folder + ref);
  }

  /** The commit that something typed means. */
  public async commit(ref: string): Promise<Version | undefined> {
    try {
      return toCommit(await this.repository.getCommit(ref));
    } catch {
      return undefined;
    }
  }

  private async head(): Promise<Partial<Versions>> {
    const { HEAD, indexChanges } = this.repository.state;
    const staged = indexChanges.some(({ uri }) => uri.toString() === this.file.toString());
    const index: Version | undefined = staged ? { kind: "index", ref: "", name: "Staged Changes" } : undefined;
    if (!HEAD?.commit) return { index };
    const { name, hash, time } = toCommit(await this.repository.getCommit("HEAD"));
    return { index, head: { kind: "head", ref: "HEAD", name, hash, time } };
  }

  private async commits(): Promise<Partial<Versions>> {
    return { commits: (await this.repository.log({ path: this.file.fsPath, maxEntries: COMMIT_LIMIT })).map(toCommit) };
  }

  private async refs(): Promise<Partial<Versions>> {
    const current = this.repository.state.HEAD?.name;
    const refs = await this.repository.getRefs({ sort: "committerdate", includeCommitDetails: true });
    const versions = refs.flatMap(({ type, name, commit, commitDetails }): Version[] => {
      // The current branch is the last commit, and the remote's HEAD is one of its branches.
      if (!name || (type === 0 && name === current) || (type === 1 && name.endsWith("/HEAD"))) return [];
      return [{ kind: type === 0 ? "branch" : type === 1 ? "remote" : "tag", ref: name, name, hash: commit && shortHash(commit), time: commitDetails?.commitDate?.getTime() }];
    });
    return { branches: versions.filter(({ kind }) => kind !== "tag"), tags: versions.filter(({ kind }) => kind === "tag") };
  }

  /** Where the current branch left the one it was made from. */
  private async base(): Promise<Partial<Versions>> {
    const { HEAD } = this.repository.state;
    if (!HEAD?.name || !HEAD.commit) return {};
    const from = await this.repository.getBranchBase(HEAD.name).catch(() => undefined);
    // Git knows it only for a branch from a remote. Without one it is the main branch, by its usual names.
    const names = from?.name ? [from.remote ? `${from.remote}/${from.name}` : from.name] : ["main", "master"].filter(name => name !== HEAD.name);
    for (const name of names) {
      const commit = await this.repository.getMergeBase(HEAD.commit, name);
      if (!commit) continue;
      // Without commits of its own the branch begins at the last commit.
      return commit === HEAD.commit ? {} : { base: { kind: "base", ref: commit, name, hash: shortHash(commit), from: name } };
    }
    return {};
  }
}

function toCommit({ hash, message, commitDate, authorDate }: GitCommit): Version {
  return { kind: "commit", ref: hash, hash: shortHash(hash), name: firstLine(message) || shortHash(hash), time: (commitDate ?? authorDate)?.getTime() };
}

/** Right after VS Code starts, Git is still looking for repositories. */
function ready(api: GitApi): Promise<void> {
  if (api.state === "initialized") return Promise.resolve();
  return new Promise(resolve => {
    const finish = (): void => { clearTimeout(timer); listener.dispose(); resolve(); };
    const listener = api.onDidChangeState(state => { if (state === "initialized") finish(); }), timer = setTimeout(finish, READY_TIMEOUT_MS);
  });
}
