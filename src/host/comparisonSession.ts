import * as vscode from "vscode";
import { ComparisonMessage, comparisonFingerprint, ComparisonOptions, ComparisonState, readStoredComparisons,
  StoredComparison } from "../shared/comparison";
import { normalizeDocumentText } from "../shared/documentChangeMapping";
import { computeDocumentDiff, DiffComputationOptions } from "./diffComputer";

const STORAGE_KEY = "comparisons";
/** More open comparisons than this lose their original when the window reloads. */
const STORED_LIMIT = 50;
/** Typing settles for this long before the changes are looked for again. */
const RECOMPUTE_DELAY_MS = 60;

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

  public async remember(comparison: StoredComparison): Promise<void> {
    const others = this.all().filter(entry => entry.modified !== comparison.modified);
    await this.storage.update(STORAGE_KEY, [...others, comparison].slice(-STORED_LIMIT));
  }

  private all(): StoredComparison[] {
    return readStoredComparisons(this.storage.get(STORAGE_KEY));
  }
}

/** Holds the original of one open comparison and keeps the page's diff in step with both sides. */
export class ComparisonSession implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private original: vscode.TextDocument | undefined;
  private originalText = "";
  private sentOriginal: string | undefined;
  private loads = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  public constructor(
    private readonly document: vscode.TextDocument,
    private comparison: StoredComparison,
    private readonly post: (message: ComparisonMessage) => void,
  ) {
    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument(event => {
        if (event.contentChanges?.length === 0) return;
        if (event.document === this.original) {
          this.originalText = normalizeDocumentText(event.document.getText());
          this.schedule();
        } else if (event.document.uri.toString() === this.document.uri.toString()) {
          this.schedule();
        }
      }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration("diffEditor", this.document.uri)) this.schedule();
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
    return this.refresh();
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
  public state(): ComparisonState {
    this.sentOriginal = this.originalText;
    return { ...this.compute(), originalText: this.originalText };
  }

  public dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    vscode.Disposable.from(...this.disposables).dispose();
  }

  private schedule(): void {
    if (this.disposed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.disposed || this.document.isClosed) return;
      const originalText = this.originalText === this.sentOriginal ? undefined : this.originalText;
      this.sentOriginal = this.originalText;
      this.post({ type: "comparison", ...this.compute(), originalText });
    }, RECOMPUTE_DELAY_MS);
  }

  private compute(): ComparisonState {
    const modified = normalizeDocumentText(this.document.getText());
    const settings = vscode.workspace.getConfiguration("diffEditor", this.document.uri);
    const computation: DiffComputationOptions = {
      ignoreTrimWhitespace: settings.get<boolean>("ignoreTrimWhitespace", true),
      maxComputationTimeMs: Math.max(0, settings.get<number>("maxComputationTime", 5000)),
    };
    const options: ComparisonOptions = { indicators: settings.get<boolean>("renderIndicators", true) };
    return { diff: computeDocumentDiff(this.originalText, modified, computation),
      modifiedText: comparisonFingerprint(modified), options };
  }
}
