import * as vscode from "vscode";
import { ComparisonMessage, comparisonFingerprint, ComparisonOptions, ComparisonState, NOT_COMPARED, readStoredComparisons,
  StoredComparison } from "../shared/comparison";
import { normalizeDocumentText } from "../shared/documentChangeMapping";
import type { DiffComputationOptions } from "./diffComputer";
import type { DiffService } from "./diffService";

const STORAGE_KEY = "comparisons";
/** More open comparisons than this lose their original when the window reloads. */
const STORED_LIMIT = 50;
/** Typing settles for this long before the changes are looked for again. */
const RECOMPUTE_DELAY_MS = 60;
/** A page that opens waits this long for its colors. After that it shows both texts, and the colors follow. */
const FIRST_DIFF_WAIT_MS = 250;

/**
 * Which original belongs to each open comparison. A custom editor is opened on one document, so
 * the other side is remembered here, in workspace storage: VS Code reopens the tab after a reload
 * knowing only the modified file.
 */
export class ComparisonStore {
  public constructor(private readonly storage: vscode.Memento) {}

  public get(modified: vscode.Uri): StoredComparison | undefined {
    return this.all().find(entry => entry.modified === modified.toString());
  }

  /** Beyond the limit, closed comparisons go first. */
  public async remember(comparison: StoredComparison, open: ReadonlySet<string>): Promise<void> {
    const others = this.all().filter(entry => entry.modified !== comparison.modified);
    const closed = others.filter(entry => !open.has(entry.modified)), over = Math.max(0, others.length + 1 - STORED_LIMIT);
    const dropped = new Set(closed.slice(0, over));
    await this.storage.update(STORAGE_KEY, [...others.filter(entry => !dropped.has(entry)), comparison]);
  }

  /** Forgets closed comparisons. While VS Code runs they stay, because a closed tab can be reopened. */
  public async keepOnly(open: ReadonlySet<string>): Promise<void> {
    const all = this.all(), kept = all.filter(entry => open.has(entry.modified));
    if (kept.length < all.length) await this.storage.update(STORAGE_KEY, kept);
  }

  private all(): StoredComparison[] {
    return readStoredComparisons(this.storage.get(STORAGE_KEY));
  }
}

/** What was compared, and what came of it. */
interface Found { originalText: string; modified: string; options: DiffComputationOptions; state: Promise<ComparisonState> }

/** What changes the look of a comparison. */
const LOOK_SETTINGS = ["diffEditor", "editor.renderLineHighlight", "editor.renderLineHighlightOnlyWhenFocus", "editor.hideCursorInOverviewRuler", "editor.overviewRulerBorder"];

/** Holds the original of one open comparison and keeps the page's diff in step with both sides. */
export class ComparisonSession implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private original: vscode.TextDocument | undefined;
  private originalText = "";
  private sentOriginal: string | undefined;
  private loads = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private found: Found | undefined;
  private sending = false;
  private sendAgain = false;

  public constructor(
    private readonly document: vscode.TextDocument,
    private comparison: StoredComparison,
    private readonly diffs: DiffService,
    private readonly post: (message: ComparisonMessage) => void,
  ) {
    this.disposables.push(
      diffs.use(),
      vscode.workspace.onDidChangeTextDocument(event => {
        if (event.contentChanges?.length === 0) return;
        // By address: VS Code lets go of a document that no editor shows, and the next one is another object.
        if (this.isOriginal(event.document)) {
          this.originalText = normalizeDocumentText(event.document.getText());
          this.schedule();
        } else if (event.document.uri.toString() === this.document.uri.toString()) {
          this.schedule();
        }
      }),
      // Only an open document reports its changes, for example the next commit.
      vscode.workspace.onDidCloseTextDocument(document => { if (this.isOriginal(document)) void this.refresh(); }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (LOOK_SETTINGS.some(name => event.affectsConfiguration(name, { uri: this.document.uri, languageId: "markdown" }))) this.schedule();
      }),
    );
  }

  public get source(): StoredComparison { return this.comparison; }

  /** Reads the original. False when it is gone, for example a revision that no longer exists. */
  public async load(): Promise<boolean> {
    const load = ++this.loads;
    try {
      const original = await vscode.workspace.openTextDocument(vscode.Uri.parse(this.comparison.original, true));
      if (this.disposed || load !== this.loads) return true;
      this.original = original;
      this.originalText = normalizeDocumentText(original.getText());
      return true;
    } catch {
      return false;
    }
  }

  /** The tab was asked to compare the same file with something else. */
  public async compareWith(comparison: StoredComparison): Promise<boolean> {
    this.comparison = comparison;
    this.original = undefined;
    if (await this.refresh()) return true;
    // The former original must not stand under the new title.
    this.originalText = "";
    this.schedule();
    return false;
  }

  private isOriginal(document: vscode.TextDocument): boolean {
    return !!this.original && document.uri.toString() === this.original.uri.toString();
  }

  /**
   * VS Code lets go of a document no editor shows, and its content can change after that: the
   * committed version moves with every commit. Coming back to the tab reads it again.
   */
  public async refresh(): Promise<boolean> {
    if (!await this.load()) return false;
    this.schedule();
    return true;
  }

  /** The whole state, for a page that starts now. */
  public async state(): Promise<ComparisonState> {
    const { originalText, state } = this.find();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), FIRST_DIFF_WAIT_MS); });
    const first = await Promise.race([state, waited]);
    clearTimeout(timer);
    this.sentOriginal = originalText;
    if (first) return { ...first, originalText };
    this.schedule();
    return { originalText, diff: { blocks: [], exact: false }, modifiedText: NOT_COMPARED, options: this.options() };
  }

  public dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    vscode.Disposable.from(...this.disposables).dispose();
  }

  private schedule(): void {
    if (this.disposed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.send(), RECOMPUTE_DELAY_MS);
  }

  /** One comparison at a time. What changed meanwhile is compared once, when that one is done. */
  private async send(): Promise<void> {
    this.sendAgain = true;
    if (this.sending) return;
    this.sending = true;
    while (this.sendAgain && !this.disposed && !this.document.isClosed) {
      this.sendAgain = false;
      const { originalText, state } = this.find();
      const answer = await state;
      if (this.disposed || this.sendAgain) continue;
      this.post({ type: "comparison", ...answer, originalText: originalText === this.sentOriginal ? undefined : originalText });
      this.sentOriginal = originalText;
    }
    this.sending = false;
  }

  /** Compares the texts as they are now, unless that is what was compared last. */
  private find(): Found {
    const { originalText } = this, modified = normalizeDocumentText(this.document.getText());
    const settings = vscode.workspace.getConfiguration("diffEditor", this.document.uri);
    const options: DiffComputationOptions = {
      ignoreTrimWhitespace: settings.get<boolean>("ignoreTrimWhitespace", true),
      maxComputationTimeMs: Math.max(0, settings.get<number>("maxComputationTime", 5000)),
    };
    const last = this.found;
    const same = last?.originalText === originalText && last.modified === modified &&
      last.options.ignoreTrimWhitespace === options.ignoreTrimWhitespace && last.options.maxComputationTimeMs === options.maxComputationTimeMs;
    const diff = same ? last.state.then(state => state.diff) : this.diffs.compute(originalText, modified, options);
    const state = diff.then(diff => ({ diff, modifiedText: comparisonFingerprint(modified), options: this.options() }));
    return this.found = { originalText, modified, options, state };
  }

  private options(): ComparisonOptions {
    const settings = vscode.workspace.getConfiguration("diffEditor", this.document.uri);
    const editor = vscode.workspace.getConfiguration("editor", { uri: this.document.uri, languageId: "markdown" }), caretLine = editor.get<string>("renderLineHighlight", "line");
    return {
      caretLine: { text: caretLine === "line" || caretLine === "all", numbers: caretLine === "gutter" || caretLine === "all", focusedOnly: editor.get<boolean>("renderLineHighlightOnlyWhenFocus", false),
        ruler: !editor.get<boolean>("hideCursorInOverviewRuler", false), rulerBorder: editor.get<boolean>("overviewRulerBorder", true) },
      view: {
        sideBySide: settings.get<boolean>("renderSideBySide", true),
        inlineWhenNarrow: settings.get<boolean>("useInlineViewWhenSpaceIsLimited", true),
        breakpoint: settings.get<number>("renderSideBySideInlineBreakpoint", 900),
      },
      regions: {
        enabled: settings.get<boolean>("hideUnchangedRegions.enabled", false),
        contextLines: Math.max(0, settings.get<number>("hideUnchangedRegions.contextLineCount", 3)),
        minimumLines: Math.max(1, settings.get<number>("hideUnchangedRegions.minimumLineCount", 3)),
        revealLines: Math.max(1, settings.get<number>("hideUnchangedRegions.revealLineCount", 20)),
      },
      indicators: settings.get<boolean>("renderIndicators", true), arrows: settings.get<boolean>("renderGutterMenu", true),
    };
  }
}
