/** What one row of the list compares a file with. `kind` and `ref` name it again later. */
export interface Version {
  kind: "disk" | "head" | "index" | "base" | "save" | "commit" | "branch" | "remote" | "tag" | "file";
  /** The commit, branch or tag; for a save the identifier of its entry. */
  ref?: string;
  /** What Git calls it, or the text of a commit's first line. */
  name: string;
  /** Short hash, where there is one. */
  hash?: string;
  /** Milliseconds since 1970. */
  time?: number;
  /** For `base`: the branch this one began from. */
  from?: string;
}

/** What the file can be compared with, as far as it is known yet. Each list is newest first. */
export interface Versions {
  /** The text on disk, while the document has changes that are not saved. */
  disk?: Version;
  head?: Version;
  index?: Version;
  base?: Version;
  saves: Version[];
  commits: Version[];
  branches: Version[];
  tags: Version[];
}
export const NO_VERSIONS: Versions = { saves: [], commits: [], branches: [], tags: [] };

/** A choice that can be made again for another file: not one save or one commit, which belong to a file. */
export interface RememberedChoice { kind: Version["kind"]; ref?: string }
const REPEATABLE = new Set<Version["kind"]>(["disk", "head", "index", "base", "branch", "remote", "tag"]);

export function rememberedChoice({ kind, ref }: Version): RememberedChoice | undefined {
  if (!REPEATABLE.has(kind)) return undefined;
  return kind === "branch" || kind === "remote" || kind === "tag" ? { kind, ref } : { kind };
}

export function readRememberedChoice(value: unknown): RememberedChoice | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { kind, ref } = value as Record<string, unknown>;
  if (!REPEATABLE.has(kind as Version["kind"]) || (ref !== undefined && typeof ref !== "string")) return undefined;
  return { kind: kind as Version["kind"], ref: ref as string | undefined };
}

export type Choice =
  | { type: "separator"; label: string }
  | { type: "version"; id: string; icon: string; label: string; description: string; version: Version }
  | { type: "more"; id: string; section: Section; label: string }
  | { type: "file"; id: string; icon: string; label: string }
  | { type: "revision"; id: string; icon: string; label: string; ref: string };
export type Section = "saves" | "commits" | "branches" | "tags";

/** So many rows of each section show until something is typed or the section is opened. */
export const SECTION_ROWS = 5;
const SECTION_LABELS: Record<Section, string> = { saves: "saved versions", commits: "commits of this file", branches: "branches", tags: "tags" };
const MORE_LABELS: Record<Section, string> = { saves: "Saved Versions", commits: "Commits", branches: "Branches", tags: "Tags" };
const ICONS: Record<Version["kind"], string> = {
  disk: "save", head: "git-commit", index: "git-commit", base: "git-merge", save: "save", commit: "git-commit",
  branch: "git-branch", remote: "cloud", tag: "tag", file: "file",
};
const FIXED_LABELS: Partial<Record<Version["kind"], string>> = {
  disk: "Last Save", head: "Last Commit", index: "Staged Changes", base: "Start of This Branch",
};

/** A commit by its hash or by the way to it, which the lists may not have. Git would read a dash in front as an option. */
const REVISION = /^(?!-)(?:[0-9a-f]{4,40}|(?:HEAD|@)(?:[~^]\d*)*|\S+[~^]\d*)$/iu;

/**
 * The rows of the list. While nothing is typed each section shows its newest rows and says how many more
 * there are. Typing searches all of them, so a branch is found that was not on show.
 */
export function comparisonChoices(versions: Versions, options: {
  remembered?: RememberedChoice; typed: string; opened: ReadonlySet<Section>; now: number; locale?: string;
}): Choice[] {
  const { remembered, typed, opened, now, locale } = options, choices: Choice[] = [];
  const row = (version: Version): Choice => ({
    type: "version", id: `${version.kind}:${version.ref ?? ""}`, icon: ICONS[version.kind], label: versionLabel(version, now, locale),
    description: describe(version, now, locale), version,
  });
  const all = [versions.disk, versions.index, versions.head, versions.base, ...versions.branches, ...versions.tags].filter(version => version !== undefined);
  const last = remembered && all.find(version => version.kind === remembered.kind && (remembered.ref === undefined || version.ref === remembered.ref));
  if (last) choices.push({ type: "separator", label: "recently used" }, row(last));
  const fixed = [versions.disk, versions.index, versions.head, versions.base].filter(version => version !== undefined && version !== last) as Version[];
  if (fixed.length) choices.push({ type: "separator", label: "this file" }, ...fixed.map(row));
  for (const section of ["saves", "commits", "branches", "tags"] as const) {
    const rows = versions[section].filter(version => version !== last);
    if (!rows.length) continue;
    // One row that says there is one more takes the same room as that row.
    const short = !typed && !opened.has(section) && rows.length > SECTION_ROWS + 1;
    choices.push({ type: "separator", label: SECTION_LABELS[section] }, ...rows.slice(0, short ? SECTION_ROWS : undefined).map(row));
    if (short) choices.push({ type: "more", id: `more:${section}`, section, label: `Show ${rows.length - SECTION_ROWS} More ${MORE_LABELS[section]}...` });
  }
  choices.push({ type: "separator", label: "something else" }, { type: "file", id: "file", icon: "file", label: "Another File..." });
  const revision = typed.trim();
  if (versions.head && REVISION.test(revision)) choices.push({ type: "revision", id: "revision", icon: "git-commit", label: `Commit ${revision}`, ref: revision });
  return choices;
}

export function versionLabel(version: Version, now: number, locale?: string): string {
  if (version.kind === "save") return savedAt(version.time ?? 0, now, locale);
  return FIXED_LABELS[version.kind] ?? version.name;
}

function describe(version: Version, now: number, locale?: string): string {
  const age = version.time === undefined ? "" : relativeTime(version.time, now, locale);
  const parts: Record<Version["kind"], (string | undefined)[]> = {
    disk: ["without the changes not saved yet"], index: ["what is staged for the next commit"],
    head: [version.hash, version.name, age], base: [version.from && `where it left ${version.from}`, version.hash],
    save: [age, version.name], commit: [version.hash, age], branch: [version.hash, age], remote: [version.hash, age], tag: [version.hash, age], file: [],
  };
  return parts[version.kind].filter(Boolean).join(" • ");
}

/** What stands in the title of the comparison for this version. */
export function versionTitle(version: Version, now: number, locale?: string): string {
  if (version.kind === "commit") return version.hash ?? version.name;
  if (version.kind === "head") return version.hash ? `Last Commit, ${version.hash}` : "Last Commit";
  if (version.kind === "base") return version.from ? `Start from ${version.from}` : versionLabel(version, now, locale);
  if (version.kind === "save") return `Saved ${versionLabel(version, now, locale)}`;
  return versionLabel(version, now, locale);
}

/** The time alone for today, and the date with it for any other day. The year stands where it is not this one. */
export function savedAt(time: number, now: number, locale?: string): string {
  const then = new Date(time), today = new Date(now);
  const clock = then.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `Today, ${clock}`;
  if (days === 1) return `Yesterday, ${clock}`;
  const date = then.toLocaleDateString(locale, { month: "short", day: "numeric", ...(then.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
  return `${date}, ${clock}`;
}

export function relativeTime(time: number, now: number, locale?: string): string {
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 60) return "now";
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
  for (const [unit, size] of [["year", 31_536_000], ["month", 2_592_000], ["week", 604_800], ["day", 86_400], ["hour", 3600]] as const) {
    if (seconds >= size) return format.format(-Math.floor(seconds / size), unit);
  }
  return format.format(-Math.floor(seconds / 60), "minute");
}

/** VS Code names the folder of a file's saves by this hash of its address. */
export function savedVersionsFolder(address: string): string {
  let hash = step(149_417, 0);
  for (let index = 0; index < address.length; index++) hash = step(address.charCodeAt(index), hash);
  return hash.toString(16);
}
const step = (value: number, hash: number): number => (((hash << 5) - hash) + value) | 0;

export interface SavedEntry { id: string; time: number; source?: string }
export interface SavedFile { name: string; modified: number }

/**
 * The saves of a file, newest first, put together as VS Code does it. The folder says which there are. The listing in it
 * says when and why each was made, but VS Code writes that only every few minutes, so the newest saves are not in it. It
 * is not an API: nothing in it is taken for granted, and a form that is not known leaves the times of the files.
 */
export function savedEntries(files: readonly SavedFile[], address: string, listing?: { json: string; modified: number }): SavedEntry[] {
  let known: Record<string, unknown> = {};
  try { known = Object(listing && JSON.parse(listing.json)) as Record<string, unknown>; } catch { /* As if there were none. */ }
  // The folder of another file whose address has the same hash.
  if (typeof known.resource === "string" && known.resource !== address) return [];
  const details = new Map<unknown, { timestamp?: unknown; source?: unknown }>();
  if (known.version === 1 && Array.isArray(known.entries)) for (const entry of known.entries) if (entry && typeof entry === "object") details.set((entry as { id?: unknown }).id, entry as object);
  return files.flatMap(({ name, modified }): SavedEntry[] => {
    if (!/^[A-Za-z0-9]{4}(?:\.[^.]*)?$/u.test(name)) return [];
    const { timestamp, source } = details.get(name) ?? {};
    // A save soon after another one takes its place, and then the listing has the time of the first.
    const listed = typeof timestamp === "number" && modified <= listing!.modified;
    return [{ id: name, time: listed ? timestamp : modified, source: typeof source === "string" ? source : undefined }];
  }).sort((a, b) => b.time - a.time);
}
