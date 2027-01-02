import { chooseComparison, comparedFile } from "./host/compareWith";
import { ComparisonSession, ComparisonStore } from "./host/comparisonSession";
import { diffSettingCommands } from "./host/diffSettings";
import { SavedTextProvider } from "./host/savedVersions";
import { DiffService } from "./host/diffService";
import { ProofingService } from "./host/proofingService";
import { proofingRules, ProofingStore } from "./host/proofingSettings";
import { isCheckProseMessage, isProofingActionMessage, NO_PROOFING, ProofingPageOptions, ProseIssuesMessage } from "./shared/proofing";
import { AutomaticComparisons, DiffTab } from "./host/automaticComparisons";
import { ComparisonCommandMessage, comparisonPlacement, ComparisonState, isMarkdownSide, StoredComparison } from "./shared/comparison";
import { DOCUMENT_ACCESS_SETTINGS, DocumentAccess, readDocumentAccess } from "./host/documentAccess";
import { HistoryAvailability } from "./shared/historyAvailability";
import { editorFontFeatureSettings, editorFontVariationSettings, editorLineHeight, inlineScriptJson, sanitizeCssValue } from "./shared/editorHtml";
import { DEFAULT_TABLE_SHORTCUTS, normalizeTableShortcuts, TableShortcuts } from "./shared/keyboardBinding";
import { normalizeTableResizeDelay } from "./shared/tableResizeDelay";
import * as fs from "fs";
import { randomUUID } from "crypto";
import * as vscode from "vscode";
import { VscodeCodeHighlighting } from "./highlighting/vscodeCodeHighlighting";
import { InitialCodeHighlighting, isCodeHighlightRequest } from "./shared/codeHighlighting";
import {
  mapNormalizedDocumentChangesToHost,
  normalizeDocumentText,
} from "./shared/documentChangeMapping";
import { validateDocumentChangeClaim } from "./shared/documentChangeValidation";
import { EditorSourcePosition, EditorViewState, isEditorViewState } from "./shared/editorViewState";
import { createNote, dailyNote, newNoteFromTitle, newNotesFolder, WINDOWS } from "./host/noteCreation";
import { newNotePath } from "./shared/newNotes";
import { findTableCellLink } from "./shared/tableCellLinks";
import { findLinkedFile, pathInFolder, WorkspaceNoteIndex } from "./host/workspaceNoteIndex";
import { extractNoteMetadata } from "./shared/noteMetadata";
import { isSuggestionRequest, replaceNoteTags, Suggestion, SuggestionResult, suggestNotes, suggestTags } from "./shared/noteSuggestions";
import { MAX_NOTE_BYTES, WorkspaceNoteMetadata } from "./host/workspaceNoteMetadata";
import { configuredDates, configuredNoteTitles, countsNotes, noteTitleContext, writeNoteTitles } from "./host/noteTitles";
import { DateCommand } from "./shared/dateSuggestions";
import { InlineSuggestionCommandMessage, InlineSuggestionOptions } from "./shared/inlineSuggestionOptions";
import { resolveWikiLinkPath, splitWikiDestination, wikiLinkExists } from "./shared/wikiLinkResolution";
import {
  isWikiLinkStatusRequest,
  RevealSourcePositionMessage,
  WikiLinksChangedMessage,
  WikiLinkStatusResult,
} from "./shared/wikiLinkStatus";
import { parseMarkdownTables } from "./shared/tableModel";
import {
  findMarkdownLinkAt, markdownLinkDefinitions,
  isMarkdownOpenLinkRequest,
  MarkdownLinkResult,
  MarkdownOpenLinkRequest,
  resolveMarkdownSourceLink,
  markdownFragmentOffset,
} from "./shared/markdownLinkValidation";
import {
  markdownRenderingParser,
  planTaskToggle,
} from "./editor/markdown/markdownSyntax";
import {
  DEFAULT_TABLE_NAVIGATION_MODIFIER_KEY,
  normalizeTableNavigationModifierKey,
  TableNavigationModifierKey,
} from "./shared/tableKeyboardNavigation";

const LIVE_EDITOR_VIEW_TYPE = "markdownLiveRenderTables.liveEditor";
/**
 * The same editor with the original beside it. Opened on the modified file. It is not offered for
 * ordinary files, and VS Code then shows this identifier where it names the editor of a tab.
 */
const LIVE_DIFF_VIEW_TYPE = "Markdown Diff Editor";
const DEBUG_SETTING = "debug";
const DEFAULT_COPY_MODE_SETTING = "clipboard.defaultCopyMode";
const DEFAULT_PASTE_MODE_SETTING = "clipboard.defaultPasteMode";
const TABLE_NAVIGATION_MODIFIER_KEY_SETTING =
  "tableNavigation.modifierKey";
const MARKDOWN_RENDERING_ENABLED_SETTING = "markdownRendering.enabled";
const REOPEN_ACTIVE_EDITOR_WITH_COMMAND = "reopenActiveEditorWith";
/** How long a suggestion waits for a folder's first listing, and for its notes to be read. */
const SUGGESTION_LISTING_WAIT_MS = 2000;
/** How long following a link to a missing note looks for it on the disk before creating it. Edits wait behind this. */
const NOTE_SEARCH_WAIT_MS = 5000;
const SUGGESTION_TAG_WAIT_MS = 2000;
/** Aliases are a bonus: the first suggestions do not wait long for them. */
const SUGGESTION_ALIAS_WAIT_MS = 250;
const DEFAULT_EDITOR_ID = "default";

const ORIGINAL_UNAVAILABLE = "The original of this comparison could not be read. It is shown as empty.";

let debugOutputChannel: vscode.OutputChannel | undefined;

/** Made when it is needed: the extension starts in windows that never see Markdown. */
function debugOutput(): vscode.OutputChannel {
  return debugOutputChannel ??= vscode.window.createOutputChannel("Markdown Live Editor");
}

const dateCommands: Readonly<Record<string, DateCommand>> = {
  parseDateAsWikilink: "wikilink", parseDateAsMarkdownLink: "markdownLink", parseDateAsText: "plain", parseTime: "parsedTime",
  insertDateAndTime: "now", insertDate: "today", insertTime: "time", insertDateFromPicker: "pick",
};

export function activate(context: vscode.ExtensionContext): void {
  const provider = new MarkdownLiveEditorProvider(context);
  const automatic = new AutomaticComparisons(stockComparisons(allTabs()));
  let toggleQueue: Promise<void> = Promise.resolve();

  context.subscriptions.push(
    { dispose: () => { debugOutputChannel?.dispose(); debugOutputChannel = undefined; } },
    ...(["undo", "redo"] as const).map(command => vscode.commands.registerCommand(
      `markdownLiveRenderTables.${command}`, () => provider.runHistoryCommand(command))),
    vscode.window.registerCustomEditorProvider(
      LIVE_EDITOR_VIEW_TYPE,
      provider,
      {
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: {
          retainContextWhenHidden: true,
        },
      },
    ),
    vscode.window.registerCustomEditorProvider(
      LIVE_DIFF_VIEW_TYPE,
      { resolveCustomTextEditor: (document, panel) => provider.resolveComparison(document, panel) },
      {
        supportsMultipleEditorsPerDocument: false,
        webviewOptions: {
          retainContextWhenHidden: true,
        },
      },
    ),
    ...(["nextChange", "previousChange", "collapseAllRegions", "showAllRegions"] as const).map(command => vscode.commands.registerCommand(
      `markdownLiveRenderTables.${command}`, () => provider.runComparisonCommand(command))),
    ...Object.entries(diffSettingCommands).map(([command, run]) => vscode.commands.registerCommand(`markdownLiveRenderTables.${command}`, async () => {
      await run(provider.activeComparison());
      // What was widened after it had become too narrow is still inline until this is chosen.
      if (command === "diffViewAutomatic") await provider.runComparisonCommand("automaticView");
    })),
    vscode.commands.registerCommand(
      "markdownLiveRenderTables.toggleEditor",
      async (uri?: vscode.Uri) => {
        const { activeTab } = vscode.window.tabGroups.activeTabGroup;
        // It is about to be shown rendered, which is what the button would do.
        if (activeTab && stockComparisons([activeTab]).some(front => automatic.isReplacing(front))) return toggleQueue;
        toggleQueue = toggleQueue.catch(() => {}).then(() => toggleEditor(uri, provider, automatic));
        await toggleQueue;
      },
    ),
    new SavedTextProvider(),
    vscode.commands.registerCommand("markdownLiveRenderTables.compareWith", (uri?: unknown) =>
      compareWith(uri instanceof vscode.Uri ? uri : undefined, context, provider, automatic)),
    vscode.window.tabGroups.onDidChangeTabs(({ opened, changed, closed }) => {
      automatic.closed(stockComparisons(closed), stockComparisons(allTabs()));
      const on = vscode.workspace.getConfiguration("markdownLiveRenderTables").get<boolean>("diff.openAutomatically", true);
      for (const comparison of stockComparisons([...opened, ...changed])) {
        if (!automatic.opensRendered(comparison)) continue;
        // One that is read raw now must not change later, while someone types in it.
        if (!on || isRenderedElsewhere(comparison)) { automatic.keepRaw(comparison); continue; }
        toggleQueue = automatic.replace(comparison, () => toggleQueue.catch(() => {}).then(() => openAutomatically(comparison, provider, automatic)))
          .catch(error => logDebug(`Showing a comparison rendered failed: ${error}`));
      }
    }),
    vscode.commands.registerCommand(
      "markdownLiveRenderTables.showDebugLog",
      () => {
        debugOutput().show(true);
      },
    ),
    vscode.commands.registerCommand(
      "markdownLiveRenderTables.toggleTaskCheckbox",
      () => provider.runMarkdownTaskCommand("toggle"),
    ),
    vscode.commands.registerCommand(
      "markdownLiveRenderTables.focusTaskCheckbox",
      () => provider.runMarkdownTaskCommand("focus"),
    ),
    vscode.commands.registerCommand(
      "markdownLiveRenderTables.openMarkdownLinkAtCaret",
      () => provider.runMarkdownLinkCommand(),
    ),
    vscode.commands.registerCommand("markdownLiveRenderTables.nextProofingIssue", () => provider.goToNextProofingIssue()),
    vscode.commands.registerCommand("markdownLiveRenderTables.toggleProofingUnderlines", () => provider.toggleProofingUnderlines()),
    ...(["find", "replace"] as const).map(action => vscode.commands.registerCommand(
      `markdownLiveRenderTables.${action}`, () => provider.runFindCommand(action))),
    vscode.commands.registerCommand("markdownLiveRenderTables.insertTable", () => provider.insertTable()),
    vscode.commands.registerCommand("markdownLiveRenderTables.insertNoteTitle", (template?: unknown) =>
      provider.insertNoteTitle(typeof template === "string" ? template : undefined)),
    // The Explorer gives what it was asked on; a keyboard shortcut can name a template or a day.
    vscode.commands.registerCommand("markdownLiveRenderTables.newNoteFromTitle", (target?: unknown) => provider.openNote((index, active) =>
      newNoteFromTitle(index, active, target instanceof vscode.Uri ? target : undefined, typeof target === "string" ? target : undefined))),
    vscode.commands.registerCommand("markdownLiveRenderTables.openDailyNote", (day?: unknown) =>
      provider.openNote((_index, active) => dailyNote(active, typeof day === "string" ? day : undefined))),
    ...Object.entries(dateCommands).map(([command, date]) => vscode.commands.registerCommand(`markdownLiveRenderTables.${command}`,
      () => provider.runSuggestionCommand({ type: "inlineSuggestionCommand", command: "insertDate", date }))),
  );
}

export function deactivate(): void {}

class MarkdownLiveEditorProvider implements vscode.CustomTextEditorProvider {
  private readonly historiesByDocument = new Map<string, HistoryAvailability>();
  private readonly panelsByDocument = new Map<string, vscode.WebviewPanel>();
  private readonly mediaTextByFileName = new Map<string, string>();
  private readonly initialViewStates = new Map<string, EditorViewState>();
  private readonly viewStateReaders = new Map<string, () => Promise<EditorViewState | undefined>>();
  private readonly initialHighlightingByDocument = new Map<string, Promise<InitialCodeHighlighting | undefined>>();
  private highlightingWasm: string | undefined;
  private activeLiveDocumentUri: vscode.Uri | undefined;
  /** The active editor's key: a file can be open in the live editor and in a comparison at once. */
  private activeEditorKey: string | undefined;
  private readonly comparisonSessions = new Map<string, ComparisonSession>();
  private readonly comparisons: ComparisonStore;
  private readonly diffs: DiffService;
  private readonly proofing: ProofingService;
  private readonly proofingStore: ProofingStore;
  /** File names per workspace folder, for wikilinks. In memory only. */
  private readonly noteIndex = new WorkspaceNoteIndex();
  /** Tags and aliases of the notes in those folders, for suggestions. In memory only. */
  private readonly noteMetadata = new WorkspaceNoteMetadata();

  public constructor(private readonly context: vscode.ExtensionContext) {
    this.comparisons = new ComparisonStore(context.workspaceState);
    this.diffs = new DiffService(context.asAbsolutePath("dist/diffWorker.js"), error => logDebug(`Finding changes failed: ${error}`));
    this.proofing = new ProofingService(context.asAbsolutePath("dist/proofingWorker.js"), context.asAbsolutePath("dist/harper.wasm"),
      error => logDebug(`Checking spelling and grammar failed: ${error}`));
    this.proofingStore = new ProofingStore(context.workspaceState);
    void this.comparisons.keepOnly(openComparisons());
    // Raw grammar/theme data can be reused after its panel is disposed. Keep
    // only a few documents, and invalidate even while no live panel is open.
    const invalidate = (): void => this.initialHighlightingByDocument.clear();
    context.subscriptions.push(
      this.noteIndex,
      this.noteMetadata,
      vscode.window.onDidChangeActiveColorTheme(invalidate),
      vscode.extensions.onDidChange(invalidate),
      vscode.workspace.onDidChangeConfiguration(invalidate),
      vscode.window.tabGroups.onDidChangeTabs(({ closed }) => { for (const { input } of closed) void closeCompanion(input, this); }),
    );
  }

  private initialHighlighting(documentKey: string, highlighting: VscodeCodeHighlighting): Promise<InitialCodeHighlighting | undefined> {
    const cached = this.initialHighlightingByDocument.get(documentKey);
    if (cached) return cached;
    const pending = highlighting.configuration().then(configuration => {
      if (!configuration) {
        this.initialHighlightingByDocument.delete(documentKey);
        return undefined;
      }
      this.highlightingWasm ??= fs.readFileSync(this.context.asAbsolutePath("dist/onig.wasm")).toString("base64");
      return { configuration, wasm: this.highlightingWasm };
    }).catch(error => {
      this.initialHighlightingByDocument.delete(documentKey);
      logDebug(`Code highlighting initialization failed: ${String(error)}`);
      return undefined;
    });
    if (this.initialHighlightingByDocument.size >= 3) {
      this.initialHighlightingByDocument.delete(this.initialHighlightingByDocument.keys().next().value!);
    }
    this.initialHighlightingByDocument.set(documentKey, pending);
    return pending;
  }

  public comparisonFor(modified: vscode.Uri): StoredComparison | undefined {
    return this.comparisonSessions.get(editorKey(LIVE_DIFF_VIEW_TYPE, modified))?.source ?? this.comparisons.get(modified);
  }

  /** Says what the next rendered diff of this file compares it with. An open one changes at once. */
  public async rememberComparison(comparison: StoredComparison): Promise<void> {
    await this.comparisons.remember(comparison, openComparisons());
    const modified = vscode.Uri.parse(comparison.modified, true);
    const key = editorKey(LIVE_DIFF_VIEW_TYPE, modified);
    const open = this.comparisonSessions.get(key);
    const panel = this.panelsByDocument.get(key);
    if (open && panel) {
      panel.title = comparison.title;
      if (!await open.compareWith(comparison)) void vscode.window.showWarningMessage(ORIGINAL_UNAVAILABLE);
    }
  }

  /** Opens a comparison where the file is on show now, at the place that is in view there. */
  public async openComparison(comparison: StoredComparison, options: vscode.TextDocumentShowOptions): Promise<void> {
    const modified = vscode.Uri.parse(comparison.modified, true), key = editorKey(LIVE_DIFF_VIEW_TYPE, modified);
    if (!this.comparisonSessions.has(key)) {
      const view = await this.captureLiveView(modified);
      if (view && this.getActiveDocumentUri()?.toString() === modified.toString()) this.initialViewStates.set(key, view);
      else this.rememberSourceView(modified, LIVE_DIFF_VIEW_TYPE);
    }
    await this.rememberComparison(comparison);
    await this.showComparison(modified, options);
  }

  /** Opens the rendered diff of a remembered comparison, or shows the open one of the same file. */
  public async showComparison(modified: vscode.Uri, options: vscode.TextDocumentShowOptions): Promise<void> {
    await vscode.commands.executeCommand("vscode.openWith", modified, LIVE_DIFF_VIEW_TYPE, options);
  }

  /** The live editor or comparison whose tab is active, when its panel agrees. */
  private activeEditor(): { key: string; uri: vscode.Uri; panel: vscode.WebviewPanel } | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (!(input instanceof vscode.TabInputCustom) || !isLiveEditorViewType(input.viewType)) return undefined;
    const key = editorKey(input.viewType, input.uri);
    const panel = this.panelsByDocument.get(key);
    return panel?.active ? { key, uri: input.uri, panel } : undefined;
  }

  /**
   * After the active editor was left or closed. An editor that was hidden and shown again at once
   * gets no event for it, so the one that is active now is looked up.
   */
  private takeOverActiveEditor(): void {
    const editor = this.activeEditor();
    if (!editor) return;
    this.activeEditorKey = editor.key;
    this.activeLiveDocumentUri = editor.uri;
    this.updateHistoryButtons(editor.key);
  }

  /** The modified side of the comparison whose tab is active. */
  public activeComparison(): vscode.Uri | undefined {
    const active = this.activeEditor();
    return active && this.comparisonSessions.has(active.key) ? active.uri : undefined;
  }

  public async runComparisonCommand(command: ComparisonCommandMessage["command"]): Promise<void> {
    await this.activeEditor()?.panel.webview.postMessage({ type: "comparisonCommand", command } satisfies ComparisonCommandMessage);
  }

  public getActiveDocumentUri(): vscode.Uri | undefined {
    return this.activeLiveDocumentUri;
  }

  public getViewColumn(uri: vscode.Uri): vscode.ViewColumn | undefined {
    return this.panelsByDocument.get(uri.toString())?.viewColumn;
  }

  public rememberSourceView(uri: vscode.Uri, viewType = LIVE_EDITOR_VIEW_TYPE): void {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.uri.toString() !== uri.toString()) return;
    const top = editor.visibleRanges[0]?.start ?? editor.selection.active;
    this.initialViewStates.set(editorKey(viewType, uri), {
      top: { line: top.line, character: top.character },
      anchor: { line: editor.selection.anchor.line, character: editor.selection.anchor.character },
      head: { line: editor.selection.active.line, character: editor.selection.active.character },
    });
  }

  public captureLiveView(uri: vscode.Uri, viewType = LIVE_EDITOR_VIEW_TYPE): Promise<EditorViewState | undefined> {
    return this.viewStateReaders.get(editorKey(viewType, uri))?.() ?? Promise.resolve(undefined);
  }

  public async runMarkdownTaskCommand(
    action: HostMarkdownTaskCommandMessage["action"],
  ): Promise<void> {
    // The palette temporarily takes keyboard focus. The selected custom tab
    // and its active panel still identify the invoking editing context; a
    // previously active document alone is never enough to route an action.
    const editor = this.activeEditor();
    if (!editor || this.activeEditorKey !== editor.key) return;
    await editor.panel.webview.postMessage({
      type: "markdownTaskCommand",
      action,
    } satisfies HostMarkdownTaskCommandMessage);
  }

  private updateHistoryButtons(documentKey: string): void {
    const panel = this.panelsByDocument.get(documentKey);
    if (!panel?.active || this.activeEditorKey !== documentKey) return;
    const history = this.historiesByDocument.get(documentKey);
    void vscode.commands.executeCommand("setContext", "markdownLiveRenderTables.canUndo", history?.canUndo ?? false);
    void vscode.commands.executeCommand("setContext", "markdownLiveRenderTables.canRedo", history?.canRedo ?? false);
  }

  public async runHistoryCommand(command: "undo" | "redo"): Promise<void> {
    await this.activeEditor()?.panel.webview.postMessage({ type: "historyCommand", command });
  }

  /** Find and replace run in the webview; the palette only asks for the widget. */
  public async runFindCommand(action: "find" | "replace"): Promise<void> {
    await this.activeEditor()?.panel.webview.postMessage({ type: "findCommand", action });
  }

  public async goToNextProofingIssue(): Promise<void> {
    await this.activeEditor()?.panel.webview.postMessage({ type: "nextProofingIssue" });
  }

  public async toggleProofingUnderlines(): Promise<void> {
    const uri = this.activeEditor()?.uri;
    if (uri) await this.proofingStore.run({ action: "toggle", setting: "underlines", value: !this.proofingStore.pageOptions(uri, true).underlines }, uri);
  }

  /** Writes one template's title at the caret, or opens the list of them there. */
  public async insertNoteTitle(template: string | undefined): Promise<void> {
    const editor = this.activeEditor();
    if (!editor) return;
    if (template !== undefined) {
      const wanted = template.trim().toLowerCase();
      if (!configuredNoteTitles(editor.uri).some(({ name }) => name.toLowerCase() === wanted)) {
        void vscode.window.showInformationMessage(`There is no note title template named “${notificationText(template)}”.`);
        return;
      }
    }
    await this.runSuggestionCommand({ type: "inlineSuggestionCommand", command: "insertTitle", template });
  }

  public async insertTable(): Promise<void> {
    await this.activeEditor()?.panel.webview.postMessage({ type: "insertTable" });
  }

  public async runSuggestionCommand(message: InlineSuggestionCommandMessage): Promise<void> {
    await this.activeEditor()?.panel.webview.postMessage(message);
  }

  /** Asks for a note's title in the Explorer or for a day, creates the note when it is missing, and opens it. */
  public async openNote(find: (index: WorkspaceNoteIndex, active: vscode.Uri | undefined) => Promise<vscode.Uri | undefined>): Promise<void> {
    const active = this.activeEditor(), near = active?.uri ?? vscode.window.activeTextEditor?.document.uri;
    try {
      const uri = await find(this.noteIndex, near), open = uri && this.panelsByDocument.get(uri.toString());
      if (open) open.reveal(open.viewColumn, false);
      else if (uri) await vscode.commands.executeCommand("vscode.openWith", uri, LIVE_EDITOR_VIEW_TYPE, { preview: false });
    } catch (error) {
      logDebug(`Opening a new note failed: ${String(error)}`);
      void vscode.window.showErrorMessage("The note could not be created or opened.");
    }
  }

  public async runMarkdownLinkCommand(): Promise<void> {
    const editor = this.activeEditor();
    if (!editor || this.activeEditorKey !== editor.key) return;
    await editor.panel.webview.postMessage({ type: "markdownLinkCommand", action: "open" });
  }

  public resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
  ): Promise<void> {
    return this.openSession(document, webviewPanel, LIVE_EDITOR_VIEW_TYPE);
  }

  public async resolveComparison(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel): Promise<void> {
    const comparison = this.comparisons.get(document.uri);
    if (comparison) {
      await this.openSession(document, webviewPanel, LIVE_DIFF_VIEW_TYPE, comparison);
      return;
    }
    // Nothing says what this file was compared with, so the file itself is what is left to show.
    const viewColumn = webviewPanel.viewColumn;
    webviewPanel.dispose();
    void vscode.commands.executeCommand("vscode.openWith", document.uri, LIVE_EDITOR_VIEW_TYPE, { viewColumn });
  }

  /**
   * One open editor on `document`: the live editor, or the modified side of a comparison. Both
   * edit through the same claims, queue and acknowledgements below.
   */
  private async openSession(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    viewType: string,
    comparisonSource?: StoredComparison,
  ): Promise<void> {
    const webview = webviewPanel.webview;
    const styleText = ["liveEditor.css", "markdownPresentation.css", "markdownBlocks.css", ...(comparisonSource ? ["liveDiff.css"] : [])]
      .filter(fileName => fs.existsSync(vscode.Uri.joinPath(this.context.extensionUri, "media", fileName).fsPath))
      .map(fileName => this.readMediaText(fileName)).join("\n");
    const documentKey = document.uri.toString();
    const sessionKey = editorKey(viewType, document.uri);
    const history = this.historiesByDocument.get(sessionKey) ?? new HistoryAvailability(normalizeDocumentText(document.getText()));
    history.update(normalizeDocumentText(document.getText()));
    this.historiesByDocument.set(sessionKey, history);
    const initialViewState = this.initialViewStates.get(sessionKey);
    this.initialViewStates.delete(sessionKey);
    const clipboardDocumentToken = randomUUID();
    const disposables: vscode.Disposable[] = [];
    const codeHighlighting = new VscodeCodeHighlighting(this.context, document.uri);
    disposables.push(codeHighlighting);
    let highlightQueue: Promise<void> = Promise.resolve();
    let latestHighlightRequest = 0;
    let highlightConfigurationRequest = 0;
    let disposed = false;
    let readOnlyQueryGeneration = 0;
    // Remote/filesystem permission queries can outlive an editor opened and
    // immediately closed. Install disposal before the first asynchronous read.
    disposables.push(webviewPanel.onDidDispose(() => {
      disposed = true;
      readOnlyQueryGeneration++;
      this.noteIndex.release(clipboardDocumentToken);
      this.noteMetadata.release(clipboardDocumentToken);
      if (this.panelsByDocument.get(sessionKey) === webviewPanel) {
        this.panelsByDocument.delete(sessionKey);
        this.viewStateReaders.delete(sessionKey);
        if (this.activeEditorKey === sessionKey) {
          this.activeEditorKey = undefined;
          this.activeLiveDocumentUri = undefined;
          this.takeOverActiveEditor();
        }
      }
      vscode.Disposable.from(...disposables).dispose();
    }));
    const comparison = comparisonSource && new ComparisonSession(document, comparisonSource, this.diffs,
      message => { if (!disposed) void webview.postMessage(message); });
    if (comparison) disposables.push(comparison);
    const [initialAccess, originalFound] = await Promise.all([readDocumentAccess(document), comparison?.load() ?? true]);
    let access = initialAccess;
    if (disposed || document.isClosed) return;
    if (comparison) {
      this.comparisonSessions.set(sessionKey, comparison);
      disposables.push(new vscode.Disposable(() => {
        if (this.comparisonSessions.get(sessionKey) === comparison) this.comparisonSessions.delete(sessionKey);
      }));
      if (!originalFound) void vscode.window.showWarningMessage(ORIGINAL_UNAVAILABLE);
    }

    this.panelsByDocument.set(sessionKey, webviewPanel);
    if (webviewPanel.active) {
      this.activeEditorKey = sessionKey;
      this.activeLiveDocumentUri = document.uri;
    }

    this.updateHistoryButtons(sessionKey);
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };
    webviewPanel.title = comparisonSource?.title ?? document.fileName.split(/[\\/]/).pop() ?? "Markdown";

    let applyingFromWebview = false;
    let applyQueue: Promise<void> = Promise.resolve();
    let liveViewState = initialViewState;
    let viewStateRequest = 0;
    let webviewReady = false;
    const pendingViewStates = new Map<number, (state: EditorViewState | undefined) => void>();
    this.viewStateReaders.set(sessionKey, async () => {
      if (!webviewReady || disposed) return liveViewState;
      const requestId = ++viewStateRequest;
      return new Promise<EditorViewState | undefined>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingViewStates.delete(requestId);
          reject(new Error("The live editor is still finishing input. Try toggling again."));
        }, 1500);
        pendingViewStates.set(requestId, state => { clearTimeout(timer); resolve(state); });
        void webview.postMessage({ type: "captureViewState", requestId });
      });
    });
    disposables.push(new vscode.Disposable(() => {
      for (const finish of pendingViewStates.values()) finish(liveViewState);
      pendingViewStates.clear();
    }));
    let documentRevision = 0;
    let lastMarkdownLinkRequestId = 0;
    // Once a claim is rejected, every message sent before the webview receives
    // that rejection belongs to the invalidated optimistic branch. The
    // webview intentionally clears all of those pending echoes; this floor
    // guarantees the host cannot later apply one of them and diverge silently.
    let minimumWebviewBaseRevision = 0;

    /** Kept, because every acknowledged keystroke carries the options. Read again when they can have changed. */
    let proofingRead: { access: DocumentAccess; options: ProofingPageOptions } | undefined;
    const proofingOptions = (): ProofingPageOptions => {
      if (proofingRead?.access !== access) proofingRead = { access, options: this.proofingStore.pageOptions(document.uri, !comparison && access === "editable") };
      return proofingRead.options;
    };
    let proofing: { dispose(): void } | undefined;
    disposables.push({ dispose: () => proofing?.dispose() });

    const postDocument = (
      source: HostSetDocumentMessage["source"] = "host",
      ackId?: number,
    ): number => {
      if (disposed || document.isClosed) return documentRevision;
      documentRevision++;
      const text = normalizeDocumentText(document.getText());
      void webview.postMessage({
        type: "setDocument",
        text,
        revision: documentRevision,
        debug: isDebugEnabled(),
        editorOptions: getEditorOptions(
          document.uri,
          clipboardDocumentToken,
          access,
          !!comparison,
          proofingOptions(),
        ),
        source,
        ackId,
      } satisfies HostSetDocumentMessage);
      return documentRevision;
    };

    const rejectWebviewChange = (changeId?: number): void => {
      minimumWebviewBaseRevision = Math.max(
        minimumWebviewBaseRevision,
        postDocument("webviewReject", changeId),
      );
    };

    const postEditorOptions = (): void => {
      if (disposed || document.isClosed) return;
      void webview.postMessage({
        type: "setEditorOptions",
        editorOptions: getEditorOptions(
          document.uri,
          clipboardDocumentToken,
          access,
          !!comparison,
          proofingOptions(),
        ),
      } satisfies HostSetEditorOptionsMessage);
    };

    let metricsChanged = false;
    const postEditorMetrics = (): void => {
      void webview.postMessage({ type: "editorMetrics", metrics: getEditorMetrics(document.uri) });
    };

    const refreshReadOnly = async (): Promise<boolean> => {
      const generation = ++readOnlyQueryGeneration;
      const nextAccess = await readDocumentAccess(document);
      if (!disposed && !document.isClosed && generation === readOnlyQueryGeneration && nextAccess !== access) {
        access = nextAccess;
        postEditorOptions();
      }
      // A queued action validates its own query result. A concurrent older
      // ready/activation query must not change that decision via shared state.
      return nextAccess !== "editable";
    };

    const applyFromWebview = (message: ChangeMessage): void => {
      applyQueue = applyQueue
        .then(async () => {
          if (message.baseRevision < minimumWebviewBaseRevision) {
            logDebug(
              `drop invalidated webview change ${message.changeId ?? "unknown"}: base revision ${message.baseRevision} predates conflict floor ${minimumWebviewBaseRevision}`,
            );
            // The rejection that established the floor already cleared every
            // optimistic echo posted on the older revision. Do not emit a new
            // rejection here: doing so would raise the floor again and could
            // invalidate the first legitimate edit sent after the resync.
            return;
          }
          if (message.baseRevision > documentRevision) {
            logDebug(
              `reject webview change ${message.changeId ?? "unknown"}: future base revision ${message.baseRevision} > ${documentRevision}`,
            );
            rejectWebviewChange(message.changeId);
            return;
          }
          if (message.sourceAction === "markdownTaskToggle") {
            if (disposed || document.isClosed) return;
            const taskReadOnly = await refreshReadOnly();
            if (disposed || document.isClosed) return;
            if (taskReadOnly || !isSingleTaskToggleClaim(message)) {
              logDebug(
                `reject task change ${message.changeId ?? "unknown"}: ${taskReadOnly ? "read-only document" : "invalid task edit"}`,
              );
              rejectWebviewChange(message.changeId);
              return;
            }
          }
          if (access === "readOnly") {
            // The webview refuses to edit such a document. This is for an edit
            // made before it was told, and for the document's sake.
            logDebug(`reject webview change ${message.changeId ?? "unknown"}: read-only document`);
            rejectWebviewChange(message.changeId);
            return;
          }
          const authoritativeBeforeText = normalizeDocumentText(
            document.getText(),
          );
          const validation = validateDocumentChangeClaim(
            authoritativeBeforeText,
            message.changeGroups !== undefined
              ? {
                  beforeText: normalizeDocumentText(message.beforeText),
                  finalText: normalizeDocumentText(message.text),
                  changeGroups: message.changeGroups,
                }
              : {
                  beforeText: normalizeDocumentText(message.beforeText),
                  finalText: normalizeDocumentText(message.text),
                  changes: message.changes ?? [],
                },
          );
          if (!validation.ok) {
            logDebug(
              `reject webview change ${message.changeId ?? "unknown"}: ${validation.code}`,
            );
            vscode.window.showWarningMessage(
              "Markdown live editor stopped a conflicting edit and refreshed from the saved document.",
            );
            rejectWebviewChange(message.changeId);
            return;
          }

          applyingFromWebview = true;
          try {
            if (message.changeGroups !== undefined) {
              logDebug(
                `apply ${message.changeGroups.length} sequential change group(s) from webview at revision ${message.baseRevision}`,
              );
              let expectedBeforeGroup = authoritativeBeforeText;
              for (
                let groupIndex = 0;
                groupIndex < message.changeGroups.length;
                groupIndex++
              ) {
                const changeGroup = message.changeGroups[groupIndex];
                if (
                  normalizeDocumentText(document.getText()) !==
                  expectedBeforeGroup
                ) {
                  logDebug(
                    `stop webview change ${message.changeId ?? "unknown"}: document changed before sequential group ${groupIndex + 1}`,
                  );
                  vscode.window.showWarningMessage(
                    "Markdown live editor stopped a conflicting edit and refreshed from the saved document.",
                  );
                  rejectWebviewChange(message.changeId);
                  return;
                }
                const expectedAfterGroup = applyNormalizedChangeGroupToText(
                  expectedBeforeGroup,
                  changeGroup,
                );
                await applyDocumentChanges(document, changeGroup);
                if (
                  normalizeDocumentText(document.getText()) !==
                  expectedAfterGroup
                ) {
                  logDebug(
                    `stop webview change ${message.changeId ?? "unknown"}: document diverged after sequential group ${groupIndex + 1}`,
                  );
                  vscode.window.showWarningMessage(
                    "Markdown live editor detected a conflicting document update and refreshed safely.",
                  );
                  rejectWebviewChange(message.changeId);
                  return;
                }
                expectedBeforeGroup = expectedAfterGroup;
              }
            } else if (message.changes?.length) {
              logDebug(
                `apply ${message.changes.length} change(s) from webview at revision ${message.baseRevision}`,
              );
              await applyDocumentChanges(document, message.changes);
            } else {
              vscode.window.showWarningMessage(
                "Markdown live editor ignored a change without source ranges.",
              );
              logDebug("ignored change message without source ranges");
            }
          } finally {
            applyingFromWebview = false;
          }

          if (
            normalizeDocumentText(document.getText()) !==
            normalizeDocumentText(message.text)
          ) {
            vscode.window.showWarningMessage(
              "Markdown live editor detected a conflicting document update and refreshed safely.",
            );
            rejectWebviewChange(message.changeId);
            return;
          }
          postDocument("webviewAck", message.changeId);
        })
        .catch((error: unknown) => {
          applyingFromWebview = false;
          vscode.window.showErrorMessage(
            `Markdown live editor could not apply changes: ${String(error)}`,
          );
          // Resync the webview with the authoritative document state so an
          // apply failure cannot leave the two sides silently diverged.
          rejectWebviewChange(message.changeId);
        });
    };

    const isInvokingPanelActive = (): boolean => {
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return !disposed && !document.isClosed && webviewPanel.active &&
        this.panelsByDocument.get(sessionKey) === webviewPanel &&
        this.activeEditorKey === sessionKey &&
        input instanceof vscode.TabInputCustom && input.viewType === viewType &&
        input.uri.toString() === documentKey;
    };

    const openLinkFromWebview = (message: MarkdownOpenLinkRequest): void => {
      let settled = false;
      const finish = (ok: boolean, explanation?: string): void => {
        if (settled) return;
        settled = true;
        if (disposed) return;
        void webview.postMessage({ type: "markdownLinkResult", requestId: message.requestId,
          ok, message: explanation } satisfies MarkdownLinkResult);
        if (!ok && explanation && isInvokingPanelActive()) {
          void vscode.window.showInformationMessage(explanation);
        }
      };
      if (message.sessionToken !== clipboardDocumentToken || message.requestId <= lastMarkdownLinkRequestId) {
        finish(false, "This link request is no longer current.");
        return;
      }
      lastMarkdownLinkRequestId = message.requestId;
      applyQueue = applyQueue.then(async () => {
        if (!isInvokingPanelActive()) { finish(false); return; }
        if (!vscode.workspace.getConfiguration("markdownLiveRenderTables", document.uri)
          .get<boolean>(MARKDOWN_RENDERING_ENABLED_SETTING, true)) {
          finish(false, "Markdown link actions are disabled."); return;
        }
        const currentText = normalizeDocumentText(document.getText());
        const currentVersion = document.version;
        if (message.baseRevision < minimumWebviewBaseRevision || message.baseRevision > documentRevision ||
            normalizeDocumentText(message.beforeText) !== currentText || message.to > currentText.length) {
          finish(false, "The document changed before this link could be opened. Try again."); return;
        }
        const tree = markdownRenderingParser.parse(currentText), tables = parseMarkdownTables(currentText);
        const link = message.cell
          ? findTableCellLink(tables, message.cell, message.from, () => markdownLinkDefinitions(currentText, tree, tables))
          : findMarkdownLinkAt(currentText, tree, message.from, tables);
        if (!link || link.from !== message.from || link.to !== message.to) {
          finish(false, "There is no current Markdown link at this source range."); return;
        }
        const target = resolveMarkdownSourceLink(link,
          document.isUntitled ? null : document.uri.toString());
        if (!target.ok) { finish(false, target.reason); return; }
        let uri = vscode.Uri.parse(target.uri, true);
        if (target.kind === "external") {
          const opened = await vscode.env.openExternal(uri);
          finish(opened, opened ? undefined : "VS Code could not open this link.");
          return;
        }
        // A slow remote read may finish after the user switches editors or
        // edits. The obsolete request must not then steal focus.
        const stillCurrent = (): boolean => isInvokingPanelActive() && document.version === currentVersion &&
          normalizeDocumentText(document.getText()) === currentText &&
          vscode.workspace.getConfiguration("markdownLiveRenderTables", document.uri)
            .get<boolean>(MARKDOWN_RENDERING_ENABLED_SETTING, true);
        // Where a heading or block is, or null when the text has none.
        const fragmentPosition = (text: string, fragment: string): EditorSourcePosition | null => {
          const offset = markdownFragmentOffset(text, markdownRenderingParser.parse(text), fragment);
          if (offset === null) return null;
          const before = text.slice(0, offset).split("\n");
          return { line: before.length - 1, character: before[before.length - 1].length };
        };
        // An editor that VS Code could not open, after the request was answered.
        const openFailed = (error: unknown): void => {
          logDebug(`Opening a linked document failed: ${String(error)}`);
          if (isInvokingPanelActive()) void vscode.window.showInformationMessage("VS Code could not open this Markdown link.");
        };
        const missingFragment = (fragment: string): string => `The heading or block “${notificationText(fragment)}” was not found.`;
        // In a workspace folder a wikilink names a file anywhere in that
        // folder. The folder's listing decides which, by fixed rules and
        // without asking. A link to a heading of this note names no file and
        // needs no listing.
        const notePath = link.kind === "wiki" ? splitWikiDestination(link.destination).path : "";
        const vault = notePath ? this.noteIndex.for(document.uri, clipboardDocumentToken) : undefined;
        // Why a note that is not beside this one cannot be found, when the
        // listing cannot say that it is missing.
        let unlisted: string | undefined;
        let created = false;
        if (vault) {
          // Nothing waits for a listing here: edits queue behind this request.
          const notes = vault.notes;
          const found = notes ? resolveWikiLinkPath(notePath, vault.sourcePath, notes) : null;
          if (found !== null) {
            uri = found === vault.sourcePath ? document.uri : vscode.Uri.joinPath(vault.folder.uri, ...found.split("/"));
          } else if (notes?.complete) {
            const missing = `The note “${notificationText(notePath)}” was not found in this workspace folder.`;
            // A comparison shows changes and makes none.
            if (comparison) { finish(false, missing); return; }
            const wanted = newNotePath(notePath, vault.sourcePath, newNotesFolder(document.uri), WINDOWS);
            if ("problem" in wanted) { finish(false, `${missing} ${wanted.problem}`); return; }
            const search = findLinkedFile(vault.folder, notePath, vault.sourcePath).then(path => ({ path }));
            const other = await within(search, NOTE_SEARCH_WAIT_MS);
            if (!other) { finish(false, "The files of this workspace folder could not be searched. Try the link again in a moment."); return; }
            if (!stillCurrent()) { finish(false); return; }
            try {
              if (other.path !== null) uri = vscode.Uri.joinPath(vault.folder.uri, ...other.path.split("/"));
              else ({ uri, created } = await createNote(vault.folder, wanted.path));
            }
            catch (error) {
              logDebug(`Creating a note failed: ${String(error)}`);
              finish(false, `The note “${notificationText(notePath)}” could not be created.`);
              return;
            }
          } else {
            // No listing yet, or one that was cut off: neither can say a note
            // is missing. The link is looked up beside this note, as it is
            // outside a folder.
            unlisted = notes
              ? `The note “${notificationText(notePath)}” was not found beside this note or among the files of this workspace folder that could be listed.`
              : "The files of this workspace folder are still being listed. Try the link again in a moment.";
          }
        }
        if (uri.toString() === documentKey) {
          // A link into this note moves the caret here; no second editor opens.
          if (target.fragment) {
            const position = fragmentPosition(currentText, target.fragment);
            if (!position) { finish(false, missingFragment(target.fragment)); return; }
            void webview.postMessage({ type: "revealSourcePosition", position } satisfies RevealSourcePositionMessage);
          }
          finish(true);
          return;
        }
        let targetDocument: vscode.TextDocument;
        try { targetDocument = await vscode.workspace.openTextDocument(uri); }
        catch (error) {
          if (unlisted === undefined) throw error;
          finish(false, unlisted);
          return;
        }
        if (!stillCurrent()) { finish(false); return; }
        let position: EditorSourcePosition | undefined;
        // A note that was just created has no headings yet.
        if (target.fragment && !created) {
          const found = fragmentPosition(normalizeDocumentText(targetDocument.getText()), target.fragment);
          if (!found) { finish(false, missingFragment(target.fragment)); return; }
          position = found;
        }
        if (/\.(?:md|markdown)$/iu.test(uri.path)) {
          // A note opens in the editor the link was followed from.
          const targetKey = targetDocument.uri.toString();
          const openPanel = this.panelsByDocument.get(targetKey);
          if (openPanel) {
            openPanel.reveal(openPanel.viewColumn, false);
            if (position) void openPanel.webview.postMessage({ type: "revealSourcePosition", position } satisfies RevealSourcePositionMessage);
          } else {
            if (position) this.initialViewStates.set(targetKey, { top: position, anchor: position, head: position });
            // Not awaited: this runs inside the edit queue, and the command
            // settles only when VS Code has finished with the editors it
            // replaces. Edits must not wait for that.
            void vscode.commands.executeCommand("vscode.openWith", targetDocument.uri, LIVE_EDITOR_VIEW_TYPE,
              { viewColumn: webviewPanel.viewColumn, preserveFocus: false, preview: true }).then(undefined, (error: unknown) => {
              // An editor that never opened must not move a later one.
              this.initialViewStates.delete(targetKey);
              openFailed(error);
            });
          }
          finish(true);
          return;
        }
        const at = position && new vscode.Position(position.line, position.character);
        // Not awaited either, for the same reason.
        void vscode.window.showTextDocument(targetDocument, {
          viewColumn: webviewPanel.viewColumn,
          preserveFocus: false,
          preview: true,
          ...(at ? { selection: new vscode.Range(at, at) } : {}),
        }).then(undefined, openFailed);
        finish(true);
      }).catch(() => finish(false, "VS Code could not open this Markdown link."));
    };

    disposables.push(
      this.noteIndex.onDidChange(users => {
        // Files were created or deleted in the folder this editor asked about:
        // what it was told may be stale.
        if (!disposed && (!users || users.has(clipboardDocumentToken))) {
          void webview.postMessage({ type: "wikiLinksChanged" } satisfies WikiLinksChangedMessage);
        }
      }),
      vscode.window.onDidChangeActiveColorTheme(() => {
        codeHighlighting.invalidate();
        void webview.postMessage({ type: "refreshCodeHighlighting" });
      }),
      vscode.extensions.onDidChange(() => {
        codeHighlighting.invalidate();
        void webview.postMessage({ type: "refreshCodeHighlighting" });
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        // VS Code also raises this event when only the dirty state changes,
        // as on every save. The text is the same then. Sending it again
        // would hand the webview a snapshot that can cross an edit it has
        // already sent and roll that edit back.
        if (
          event.document.uri.toString() !== documentKey ||
          event.contentChanges?.length === 0
        ) {
          return;
        }
        history.update(normalizeDocumentText(event.document.getText()),
          event.reason === 1 ? "undo" : event.reason === 2 ? "redo" : undefined);
        this.updateHistoryButtons(sessionKey);
        if (!applyingFromWebview) {
          postDocument();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("markdownLiveRenderTables.proofing", document.uri)) {
          proofingRead = undefined;
          // Switched off, the engine's memory is given back. The next question starts it again.
          if (!proofingOptions().active) { proofing?.dispose(); proofing = undefined; }
        }
        const markdownEditorScope = {
          uri: document.uri,
          languageId: "markdown",
        };
        if (event.affectsConfiguration("editor.tokenColorCustomizations", markdownEditorScope) ||
            event.affectsConfiguration("workbench.colorCustomizations", document.uri) ||
            event.affectsConfiguration("workbench.colorTheme", document.uri)) {
          codeHighlighting.invalidate();
          void webview.postMessage({ type: "refreshCodeHighlighting" });
        }
        if (
          event.affectsConfiguration(
            "markdownLiveRenderTables.lineHighlight",
            document.uri,
          ) ||
          event.affectsConfiguration(
            "markdownLiveRenderTables.occurrenceHighlight",
            document.uri,
          ) ||
          event.affectsConfiguration(
            "markdownLiveRenderTables.clipboard",
            document.uri,
          ) ||
          event.affectsConfiguration("markdownLiveRenderTables.tableShortcuts", document.uri) ||
          event.affectsConfiguration("markdownLiveRenderTables.tableLayout", document.uri) ||
          event.affectsConfiguration("markdownLiveRenderTables.noteTitles", document.uri) ||
          event.affectsConfiguration("markdownLiveRenderTables.dates", document.uri) ||
          event.affectsConfiguration("markdownLiveRenderTables.proofing", document.uri) ||
          event.affectsConfiguration(
            "markdownLiveRenderTables.tableNavigation",
            document.uri,
          ) ||
          event.affectsConfiguration(
            "markdownLiveRenderTables.markdownRendering",
            document.uri,
          ) ||
          event.affectsConfiguration(
            "editor.accessibilitySupport",
            markdownEditorScope,
          ) ||
          event.affectsConfiguration("editor.multiCursorModifier", markdownEditorScope) ||
          event.affectsConfiguration("editor.wordWrap", markdownEditorScope) ||
          (comparison && event.affectsConfiguration("diffEditor.wordWrap", document.uri)) ||
          event.affectsConfiguration("editor.renderWhitespace", markdownEditorScope) ||
          event.affectsConfiguration("editor.roundedSelection", markdownEditorScope) ||
          event.affectsConfiguration(
            "editor.scrollBeyondLastLine",
            markdownEditorScope,
          )
        ) {
          postEditorOptions();
        }
        if (DOCUMENT_ACCESS_SETTINGS.some(name => event.affectsConfiguration(name, document.uri))) void refreshReadOnly();
        if (EDITOR_METRIC_SETTINGS.some(name => event.affectsConfiguration(`editor.${name}`, markdownEditorScope))) {
          metricsChanged = true;
          postEditorMetrics();
        }
      }),
      webviewPanel.onDidChangeViewState((event) => {
        if (event.webviewPanel.active) {
          this.activeEditorKey = sessionKey;
          this.activeLiveDocumentUri = document.uri;
          this.updateHistoryButtons(sessionKey);
          void refreshReadOnly();
          void comparison?.refresh();
        } else if (this.activeEditorKey === sessionKey) {
          this.takeOverActiveEditor();
        }
      }),
      webview.onDidReceiveMessage((message: unknown) => {
        if (isMessageRecord(message) && message.type === "viewState" && isEditorViewState(message.state)) {
          liveViewState = message.state;
          const requestId = message.requestId;
          if (typeof requestId === "number") {
            // The webview flushes edits before replying. Drain those edits
            // before disposing its panel so a quick toggle cannot lose input.
            void applyQueue.then(() => {
              pendingViewStates.get(requestId)?.(liveViewState);
              pendingViewStates.delete(requestId);
            });
          }
          return;
        }
        if (message && typeof message === "object" && "type" in message && message.type === "requestCodeHighlightingConfiguration") {
          const request = ++highlightConfigurationRequest;
          const themeName = "themeName" in message && typeof message.themeName === "string" ? message.themeName : undefined;
          void codeHighlighting.configuration(themeName).then(configuration => {
            if (configuration && !disposed && request === highlightConfigurationRequest)
              return webview.postMessage({ type: "codeHighlightingConfiguration", configuration });
            return undefined;
          }).catch(error => logDebug(`Code highlighting configuration failed: ${String(error)}`));
          return;
        }
        if (isCodeHighlightRequest(message)) {
          latestHighlightRequest = message.id;
          const pendingEdits = applyQueue;
          highlightQueue = highlightQueue.then(async () => {
            await pendingEdits;
            if (disposed || document.isClosed || message.id !== latestHighlightRequest) return;
            const source = normalizeDocumentText(document.getText());
            if (message.ranges.some(range => range.to > source.length || source.slice(range.from, range.to) !== range.text)) return;
            const version = document.version;
            const tokens = await codeHighlighting.highlight(source, message.ranges, message.themeName);
            if (!tokens || disposed || document.isClosed || version !== document.version || message.id !== latestHighlightRequest) return;
            await webview.postMessage({ type: "codeHighlighting", id: message.id, tokens });
          }).catch(error => {
            logDebug(`Code highlighting failed: ${String(error)}`);
          });
          return;
        }
        if (isReadyMessage(message)) {
          webviewReady = true;
          postDocument();
          void comparison?.state().then(state => { if (!disposed) void webview.postMessage({ type: "comparison", ...state }); });
          // A page that loads again starts from the metrics it was made with.
          if (metricsChanged) postEditorMetrics();
          void refreshReadOnly();
          return;
        }

        if (isDebugMessage(message)) {
          logDebug(`${message.event}: ${JSON.stringify(message.details)}`);
          return;
        }

        if (isMarkdownOpenLinkRequest(message)) {
          openLinkFromWebview(message);
          return;
        }

        if (isWikiLinkStatusRequest(message)) {
          // Which names exist is a question about the folder, not about the
          // text, so it does not wait behind edits. It changes nothing.
          if (message.sessionToken !== clipboardDocumentToken) return;
          const vault = document.isUntitled ? undefined : this.noteIndex.for(document.uri, clipboardDocumentToken);
          void (async () => {
            const notes = await vault?.listed;
            if (disposed) return;
            await webview.postMessage({
              type: "wikiLinkStatus",
              requestId: message.requestId,
              targets: message.targets,
              statuses: message.targets.map(target =>
                vault && notes ? wikiLinkExists(target, vault.sourcePath, notes) : null),
            } satisfies WikiLinkStatusResult);
          })().catch(error => logDebug(`Wikilink status failed: ${String(error)}`));
          return;
        }

        if (isCheckProseMessage(message)) {
          // Text to read about, not an edit: it changes nothing and does not wait behind edits.
          if (message.sessionToken !== clipboardDocumentToken || disposed) return;
          proofing ??= this.proofing.use();
          void this.proofing.check(proofingRules(document.uri), message.queries).then(issues => disposed ? undefined
            : webview.postMessage({ type: "proseIssues", requestId: message.requestId, issues } satisfies ProseIssuesMessage))
            .then(undefined, error => logDebug(`Checking spelling and grammar failed: ${String(error)}`));
          return;
        }

        if (isProofingActionMessage(message)) {
          if (message.sessionToken !== clipboardDocumentToken) return;
          void this.proofingStore.run(message, document.uri).then(() => {
            if (message.action !== "ignore") return;
            proofingRead = undefined;
            postEditorOptions();
          },
            error => void vscode.window.showErrorMessage(`The setting could not be changed: ${notificationText(String(error))}`));
          return;
        }

        if (isSuggestionRequest(message)) {
          // Like the question about which names exist, this reads the folder
          // and changes nothing, so it does not wait behind edits.
          if (message.sessionToken !== clipboardDocumentToken) return;
          const vault = document.isUntitled ? undefined : this.noteIndex.for(document.uri, clipboardDocumentToken);
          void (async () => {
            const answer = (items: Suggestion[]): Thenable<boolean> => webview.postMessage({
              type: "suggestions", requestId: message.requestId, items,
            } satisfies SuggestionResult);
            const title = message.kind === "title" ? message.title : undefined;
            if (title) {
              const wanted = title.template?.trim().toLowerCase();
              const templates = configuredNoteTitles(document.uri).filter(({ name }) => wanted === undefined || name.toLowerCase() === wanted);
              const notes = vault?.notes ?? (vault && templates.some(countsNotes) ? await within(vault.listed, SUGGESTION_LISTING_WAIT_MS) : undefined);
              if (disposed) return;
              const written = writeNoteTitles(templates, noteTitleContext(document.uri, { text: document.getText(), ...title }, notes));
              await answer(written.map(each => ({ label: each.name, detail: each.title, insert: each.title, type: "title", matches: [] })));
              return;
            }
            const listing = vault && (vault.notes ?? await within(vault.listed, SUGGESTION_LISTING_WAIT_MS));
            if (disposed) return;
            if (!vault || !listing) { await answer([]); return; }
            const notes = this.noteMetadata.for(vault.folder, listing, clipboardDocumentToken);
            // Tags exist only in what the notes say; a note's name needs no reading.
            await notes.settled(message.kind === "tag" ? SUGGESTION_TAG_WAIT_MS : SUGGESTION_ALIAS_WAIT_MS);
            if (disposed) return;
            if (message.kind === "note") {
              await answer(suggestNotes(message.query, vault.sourcePath, listing, notes.metadata));
              return;
            }
            // This note counts by its text now: what was read may hold a tag half typed,
            // and the tags in its properties are listed or being typed.
            const text = document.getText();
            const now = text.length <= MAX_NOTE_BYTES ? extractNoteMetadata(text, { properties: false }).tags : [];
            const tags = replaceNoteTags(notes.tags(), notes.metadata.get(vault.sourcePath)?.tags ?? [], now);
            await answer(suggestTags(message.query, tags, message.exclude));
          })().catch(error => logDebug(`Suggestions failed: ${String(error)}`));
          return;
        }

        if (isEditorCommandMessage(message)) {
          logDebug(`editor command requested: ${message.command}`);
          applyQueue = applyQueue
            .then(async () => {
              if (message.baseRevision < minimumWebviewBaseRevision) {
                logDebug(
                  `drop invalidated ${message.command}: base revision ${message.baseRevision} predates conflict floor ${minimumWebviewBaseRevision}`,
                );
                return;
              }
              if (
                message.baseRevision > documentRevision ||
                normalizeDocumentText(message.beforeText) !==
                  normalizeDocumentText(document.getText())
              ) {
                logDebug(
                  `reject ${message.command}: command snapshot does not match revision ${documentRevision}`,
                );
                rejectWebviewChange();
                return;
              }
              if (
                !webviewPanel.active ||
                this.activeEditorKey !== sessionKey
              ) {
                logDebug(
                  `drop ${message.command}: the requesting live editor is no longer active`,
                );
                return;
              }
              if (access === "readOnly") {
                logDebug(`drop ${message.command}: read-only document`);
                return;
              }
              await vscode.commands.executeCommand(message.command);
            })
            .catch((error: unknown) => {
              vscode.window.showErrorMessage(
                `Markdown live editor could not run ${message.command}: ${String(error)}`,
              );
            });
          return;
        }

        if (isOpenClipboardSettingsMessage(message)) {
          void vscode.commands.executeCommand(
            "workbench.action.openSettings",
            "@ext:dan-homisak.markdown-live-render-tables clipboard",
          );
          return;
        }

        if (isChangeMessage(message)) {
          // Always serialize the claim through the apply queue, even when its
          // final text happens to match the document *right now*. An earlier
          // queued edit may still be about to change the authoritative text;
          // bypassing the queue here would lose a rapid edit that restores an
          // older value (for example, type and immediately Backspace).
          applyFromWebview(message);
        }
      }),
    );

    const [initialHighlighting, comparisonState] = await Promise.all([this.initialHighlighting(documentKey, codeHighlighting), comparison?.state()]);
    if (disposed || document.isClosed) return;
    webview.html = getEditorHtml(
      webview,
      webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", "liveEditor.js")),
      styleText,
      normalizeDocumentText(document.getText()),
      document.uri,
      clipboardDocumentToken,
      access,
      initialHighlighting,
      initialViewState,
      comparisonState,
      proofingOptions(),
    );

  }

  private readMediaText(fileName: string): string {
    const cached = this.mediaTextByFileName.get(fileName);
    if (cached !== undefined) {
      return cached;
    }

    const fileUri = vscode.Uri.joinPath(
      this.context.extensionUri,
      "media",
      fileName,
    );
    const text = fs.readFileSync(fileUri.fsPath, "utf8");
    this.mediaTextByFileName.set(fileName, text);
    return text;
  }
}

/**
 * Asks what to compare the file in front with, and shows it. The comparison opens in a tab of its own; one that is
 * open changes in place. It is rendered, except from a stock diff, which was chosen, and where the setting is off.
 */
async function compareWith(
  uri: vscode.Uri | undefined,
  context: vscode.ExtensionContext,
  provider: MarkdownLiveEditorProvider,
  automatic: AutomaticComparisons,
): Promise<void> {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab, input = tab?.input;
  const shown = uri ?? (input instanceof vscode.TabInputTextDiff ? input.modified
    : input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText ? input.uri : undefined);
  if (!shown || !isMarkdownSide(shown)) {
    void vscode.window.showWarningMessage("Open a Markdown file before choosing what to compare it with.");
    return;
  }
  const file = comparedFile(shown), rendered = input instanceof vscode.TabInputCustom && isLiveEditorViewType(input.viewType);
  let comparison: StoredComparison | undefined;
  try {
    comparison = await chooseComparison(context, file, rendered && input.viewType === LIVE_DIFF_VIEW_TYPE ? provider.comparisonFor(shown) : undefined);
  } catch (error) {
    logDebug(`Choosing what to compare with failed: ${error}`);
    void vscode.window.showErrorMessage(`"${file.path.split("/").pop()}" could not be compared.`);
  }
  if (!comparison) return;
  const viewColumn = tab?.group.viewColumn ?? vscode.ViewColumn.Active;
  const on = vscode.workspace.getConfiguration("markdownLiveRenderTables").get<boolean>("diff.openAutomatically", true);
  if (rendered || (on && !(input instanceof vscode.TabInputTextDiff))) {
    await provider.openComparison(comparison, { viewColumn, preview: false });
    return;
  }
  const original = vscode.Uri.parse(comparison.original, true), modified = vscode.Uri.parse(comparison.modified, true);
  automatic.keepRaw({ original, modified });
  await vscode.commands.executeCommand("vscode.diff", original, modified, comparison.title, { viewColumn, preview: false } satisfies vscode.TextDocumentShowOptions);
  // The stock diff that was in front has given its place, unless another extension waits on it.
  if (input instanceof vscode.TabInputTextDiff && comparisonPlacement(input.original, input.modified) === "replace" &&
      (input.original.toString() !== comparison.original || input.modified.toString() !== comparison.modified)) {
    await closeReplacedTab(viewColumn, other => other instanceof vscode.TabInputTextDiff &&
      other.original.toString() === input.original.toString() && other.modified.toString() === input.modified.toString(), false);
  }
}

async function toggleEditor(
  uri: vscode.Uri | undefined,
  provider: MarkdownLiveEditorProvider,
  automatic: AutomaticComparisons,
): Promise<void> {
  const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const activeInput = activeTab?.input;

  if (activeTab && activeInput instanceof vscode.TabInputTextDiff) {
    await openRenderedComparison(activeTab, activeInput, provider);
    return;
  }

  if (activeTab && activeInput instanceof vscode.TabInputCustom && activeInput.viewType === LIVE_DIFF_VIEW_TYPE) {
    await openStockComparison(activeTab, activeInput.uri, provider, automatic);
    return;
  }

  if (
    activeInput instanceof vscode.TabInputCustom &&
    isLiveEditorViewType(activeInput.viewType)
  ) {
    await openSourceEditor(uri ?? activeInput.uri, provider, activeTab);
    return;
  }

  if (activeInput instanceof vscode.TabInputText) {
    await openLiveEditor(uri ?? activeInput.uri, provider, activeTab);
    return;
  }

  const activeTextUri = vscode.window.activeTextEditor?.document.uri;
  const activeLiveUri = provider.getActiveDocumentUri();
  if (activeTextUri) {
    await openLiveEditor(
      uri ?? activeTextUri,
      provider,
      vscode.window.tabGroups.activeTabGroup.activeTab,
    );
    return;
  }
  await openSourceEditor(
    uri ?? activeLiveUri,
    provider,
    vscode.window.tabGroups.activeTabGroup.activeTab,
  );
}

function isLiveEditorViewType(viewType: string): boolean {
  return viewType === LIVE_EDITOR_VIEW_TYPE || viewType === LIVE_DIFF_VIEW_TYPE;
}

/** The live editor keeps the plain address as its key. */
function editorKey(viewType: string, uri: vscode.Uri): string {
  return viewType === LIVE_EDITOR_VIEW_TYPE ? uri.toString() : `${viewType} ${uri.toString()}`;
}

/** A rendered diff beside another extension's comparison goes with it, unless there is something to save. */
async function closeCompanion(closed: unknown, provider: MarkdownLiveEditorProvider): Promise<void> {
  if (!(closed instanceof vscode.TabInputTextDiff) || comparisonPlacement(closed.original, closed.modified) !== "beside") return;
  // The same file can be shown rendered beside another original. That one has nothing to do with this tab.
  if (provider.comparisonFor(closed.modified)?.original !== closed.original.toString()) return;
  const modified = closed.modified.toString(), tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs);
  if (tabs.some(({ input }) => input instanceof vscode.TabInputTextDiff && input.modified.toString() === modified)) return;
  if (vscode.workspace.textDocuments.some(document => document.isDirty && document.uri.toString() === modified)) return;
  const companions = tabs.filter(({ input }) => input instanceof vscode.TabInputCustom && input.viewType === LIVE_DIFF_VIEW_TYPE && input.uri.toString() === modified);
  if (companions.length > 0) await vscode.window.tabGroups.close(companions, true);
}

const SHOWN_TIMEOUT_MS = 1000;

/** The files that have a rendered comparison open. */
function openComparisons(): Set<string> {
  return new Set(allTabs().flatMap(({ input }) => input instanceof vscode.TabInputCustom && input.viewType === LIVE_DIFF_VIEW_TYPE ? [input.uri.toString()] : []));
}

interface StockComparison extends DiffTab<vscode.Uri> { tab: vscode.Tab; input: vscode.TabInputTextDiff }

function allTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap(group => group.tabs);
}

function stockComparisons(tabs: readonly vscode.Tab[]): StockComparison[] {
  return tabs.flatMap(tab => tab.input instanceof vscode.TabInputTextDiff
    ? [{ tab, input: tab.input, original: tab.input.original, modified: tab.input.modified, isActive: tab.isActive }] : []);
}

/** The rendered comparison of a file in another group, which showing this one would take away from there. */
function isRenderedElsewhere({ modified, tab }: StockComparison): boolean {
  return allTabs().some(({ input, group }) => input instanceof vscode.TabInputCustom && input.viewType === LIVE_DIFF_VIEW_TYPE &&
    input.uri.toString() === modified.toString() && group.viewColumn !== tab.group.viewColumn);
}

/** Shows a stock comparison rendered that has just come up. The focus stays where it is. */
async function openAutomatically(opened: StockComparison, provider: MarkdownLiveEditorProvider, automatic: AutomaticComparisons): Promise<void> {
  const { viewColumn } = opened.tab.group, original = opened.original.toString(), modified = opened.modified.toString();
  const same = (other: StockComparison): boolean => other.original.toString() === original && other.modified.toString() === modified;
  // The tab can become another one meanwhile, for example a pinned one after a double click.
  const current = (): StockComparison | undefined => stockComparisons(allTabs()).find(other => other.isActive && other.tab.group.viewColumn === viewColumn && same(other));
  let shown = false;
  // The second click of a double click can open the diff again after it was replaced.
  for (let attempt = 0; attempt < 2 && current(); attempt++) {
    await untilShown(original, modified, () => !current());
    const now = current();
    if (now) shown = await openRenderedComparison(now.tab, now.input, provider, () => !!current()) || shown;
  }
  // One that could not be closed stays as it is.
  if (shown && stockComparisons(allTabs()).some(same)) automatic.keepRaw(opened);
}

/** A stock diff gets the focus once both texts are in it. Replaced any sooner, it leaves the focus nowhere. */
function untilShown(original: string, modified: string, left: () => boolean): Promise<void> {
  const ready = (): boolean => {
    const visible = new Set(vscode.window.visibleTextEditors.map(({ document }) => document.uri.toString()));
    return (visible.has(original) && visible.has(modified)) || left();
  };
  if (ready()) return Promise.resolve();
  return new Promise(resolve => {
    const check = (): void => { if (ready()) finish(); };
    const listeners = [vscode.window.onDidChangeVisibleTextEditors(check), vscode.window.tabGroups.onDidChangeTabs(check)];
    // One of the texts may never come, for example when a version is gone.
    const timer = setTimeout(finish, SHOWN_TIMEOUT_MS);
    function finish(): void {
      clearTimeout(timer);
      for (const listener of listeners) listener.dispose();
      resolve();
    }
  });
}

/**
 * Whether the keyboard is in this stock diff. A click in a list opens a diff and leaves the focus in the
 * list, a command moves it into the diff, and no API tells which it was. The dry run of this command
 * answers only when some diff has the focus. Without an answer nothing takes the focus.
 */
async function diffHasFocus({ original, modified }: vscode.TabInputTextDiff): Promise<boolean> {
  const active = vscode.window.activeTextEditor?.document.uri.toString();
  if (active !== original.toString() && active !== modified.toString()) return false;
  try {
    return !!await vscode.commands.executeCommand("diffEditor.switchSide", { dryRun: true });
  } catch {
    return false;
  }
}

/**
 * Shows a stock Markdown diff rendered: in its place, or beside it when its owner needs the tab. Where
 * nobody asked for it, `inFront` says whether the diff still is, and the focus stays where it is.
 */
async function openRenderedComparison(
  tab: vscode.Tab,
  input: vscode.TabInputTextDiff,
  provider: MarkdownLiveEditorProvider,
  inFront?: () => boolean,
): Promise<boolean> {
  const placement = comparisonPlacement(input.original, input.modified);
  if (!placement) return false;
  // A diff that has just opened stands at the start until it knows its changes, and then goes to the first one.
  if (!inFront || !vscode.window.activeTextEditor?.selection.active.isEqual(new vscode.Position(0, 0))) provider.rememberSourceView(input.modified, LIVE_DIFF_VIEW_TYPE);
  const { viewColumn } = tab.group;
  const comparison = { original: input.original.toString(), modified: input.modified.toString(), title: tab.label };
  const isStockTab = (other: unknown): boolean => other instanceof vscode.TabInputTextDiff &&
    other.original.toString() === comparison.original && other.modified.toString() === comparison.modified;
  // VS Code asks about unsaved changes before it closes a comparison, unless the same group also has
  // the file itself open.
  const sourceIsOpen = tab.group.tabs.some(other => other.input instanceof vscode.TabInputText &&
    other.input.uri.toString() === comparison.modified);
  await provider.rememberComparison(comparison);
  // Asked as late as possible, because someone can go elsewhere at any time.
  const preserveFocus = !!inFront && !await diffHasFocus(input);
  if (inFront && !inFront()) return false;
  if (placement === "replace" && tab.isDirty && !sourceIsOpen) {
    await vscode.window.showTextDocument(input.modified, { viewColumn, preview: false, preserveFocus });
    await closeReplacedTab(viewColumn, isStockTab, true);
    // Turning the plain tab into the comparison takes the focus, and works on whatever editor is active.
    const { activeTabGroup } = vscode.window.tabGroups, front = activeTabGroup.activeTab?.input;
    if (!preserveFocus && activeTabGroup.viewColumn === viewColumn && front instanceof vscode.TabInputText && front.uri.toString() === comparison.modified) {
      await reopenActiveEditorWith(LIVE_DIFF_VIEW_TYPE);
    } else await provider.showComparison(input.modified, { viewColumn, preserveFocus: true, preview: false });
    return true;
  }
  await provider.showComparison(input.modified,
    { viewColumn, preserveFocus, preview: tab.isPreview && placement === "replace" });
  if (placement === "replace") await closeReplacedTab(viewColumn, isStockTab, sourceIsOpen);
  return true;
}

async function openStockComparison(
  tab: vscode.Tab,
  modified: vscode.Uri,
  provider: MarkdownLiveEditorProvider,
  automatic: AutomaticComparisons,
): Promise<void> {
  const comparison = provider.comparisonFor(modified);
  if (!comparison) return;
  const { viewColumn } = tab.group, original = vscode.Uri.parse(comparison.original, true);
  const viewState = await provider.captureLiveView(modified, LIVE_DIFF_VIEW_TYPE);
  automatic.keepRaw({ original, modified });
  await vscode.commands.executeCommand("vscode.diff", original, modified, comparison.title,
    { viewColumn, preserveFocus: false, preview: tab.isPreview } satisfies vscode.TextDocumentShowOptions);
  const editor = vscode.window.visibleTextEditors.find(candidate =>
    candidate.viewColumn === viewColumn && candidate.document.uri.toString() === modified.toString());
  if (editor && viewState) await restoreSourceView(editor, viewState);
  await closeReplacedTab(viewColumn, other => other instanceof vscode.TabInputCustom &&
    other.viewType === LIVE_DIFF_VIEW_TYPE && other.uri.toString() === modified.toString(), false);
}

/**
 * VS Code replaces a preview tab by itself; a pinned one is closed here. The tab is looked up
 * again, because an earlier reference to it is stale by now. One with unsaved changes stays open
 * where VS Code would ask what to do with them: the other tab goes on showing them.
 */
async function closeReplacedTab(
  viewColumn: vscode.ViewColumn,
  matches: (input: unknown) => boolean,
  closesUnsaved: boolean,
): Promise<void> {
  const tab = vscode.window.tabGroups.all.find(group => group.viewColumn === viewColumn)?.tabs
    .find(candidate => matches(candidate.input));
  if (tab && (closesUnsaved || !tab.isDirty)) await vscode.window.tabGroups.close(tab, true);
}

async function openLiveEditor(
  uri: vscode.Uri | undefined,
  provider: MarkdownLiveEditorProvider,
  tabToClose?: vscode.Tab,
): Promise<void> {
  const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (!targetUri) {
    vscode.window.showWarningMessage(
      "Open a markdown file before opening the live editor.",
    );
    return;
  }

  const viewColumn =
    vscode.window.activeTextEditor?.viewColumn ??
    provider.getViewColumn(targetUri) ??
    vscode.ViewColumn.Active;

  provider.rememberSourceView(targetUri);

  if (tabToClose && tabMatchesUri(tabToClose, targetUri)) {
    await reopenActiveEditorWith(LIVE_EDITOR_VIEW_TYPE);
    return;
  }

  await vscode.commands.executeCommand(
    "vscode.openWith",
    targetUri,
    LIVE_EDITOR_VIEW_TYPE,
    {
      viewColumn,
      preserveFocus: false,
    },
  );
}

async function openSourceEditor(
  uri: vscode.Uri | undefined,
  provider: MarkdownLiveEditorProvider,
  tabToClose?: vscode.Tab,
): Promise<void> {
  const targetUri =
    uri ??
    provider.getActiveDocumentUri() ??
    vscode.window.activeTextEditor?.document.uri;
  if (!targetUri) {
    vscode.window.showWarningMessage(
      "Open a live markdown editor before returning to source.",
    );
    return;
  }

  const viewColumn = provider.getViewColumn(targetUri) ?? vscode.ViewColumn.Active;
  const viewState = await provider.captureLiveView(targetUri);
  if (tabToClose && tabMatchesUri(tabToClose, targetUri)) {
    await reopenActiveEditorWith(DEFAULT_EDITOR_ID);
  }
  const editor = vscode.window.activeTextEditor?.document.uri.toString() === targetUri.toString()
    ? vscode.window.activeTextEditor
    : await vscode.window.showTextDocument(targetUri, { viewColumn, preview: false, preserveFocus: false });
  if (editor && viewState) await restoreSourceView(editor, viewState);
}

async function restoreSourceView(editor: vscode.TextEditor, viewState: EditorViewState): Promise<void> {
  const position = (value: { line: number; character: number }): vscode.Position =>
    editor.document.validatePosition(new vscode.Position(value.line, value.character));
  editor.selection = new vscode.Selection(position(viewState.anchor), position(viewState.head));
  const top = position(viewState.top);
  const currentTop = editor.visibleRanges[0]?.start.line;
  if (currentTop !== undefined) {
    // revealRange(AtTop) adds cursor/sticky-header context (usually five
    // lines). Scroll by source lines to restore the actual reading position
    // without pulling an offscreen caret back into view.
    const delta = top.line - currentTop;
    await vscode.commands.executeCommand("editorScroll", {
      to: delta < 0 ? "up" : "down", by: "line", value: Math.abs(delta), revealCursor: false,
    });
  } else {
    editor.revealRange(new vscode.Range(top, top), vscode.TextEditorRevealType.AtTop);
  }
}

function tabMatchesUri(tab: vscode.Tab, uri: vscode.Uri): boolean {
  const input = tab.input;
  return (
    (input instanceof vscode.TabInputText &&
      input.uri.toString() === uri.toString()) ||
    (input instanceof vscode.TabInputCustom &&
      input.uri.toString() === uri.toString())
  );
}

async function applyDocumentChanges(
  document: vscode.TextDocument,
  changes: readonly DocumentChange[],
): Promise<void> {
  if (changes.length === 0) {
    return;
  }

  const edit = new vscode.WorkspaceEdit();
  for (const change of mapNormalizedDocumentChangesToHost(
    document.getText(),
    changes,
    document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n",
  )) {
    edit.replace(
      document.uri,
      new vscode.Range(
        new vscode.Position(change.from.line, change.from.character),
        new vscode.Position(change.to.line, change.to.character),
      ),
      change.text,
    );
  }

  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    throw new Error("VS Code rejected the document edit.");
  }
}

/**
 * Replays one already-validated simultaneous change group. The host uses the
 * intermediate result as a versionless precondition between sequential
 * workspace edits, preventing a later group from applying stale offsets after
 * an intervening formatter, extension, or source-editor edit.
 */
function applyNormalizedChangeGroupToText(
  source: string,
  changes: readonly DocumentChange[],
): string {
  const parts: string[] = [];
  let cursor = 0;
  for (const change of changes) {
    parts.push(source.slice(cursor, change.from), change.text);
    cursor = change.to;
  }
  parts.push(source.slice(cursor));
  return parts.join("");
}

interface ReadyMessage {
  type: "ready";
}

interface DocumentChange {
  from: number;
  to: number;
  text: string;
}

interface ChangeMessage {
  type: "change";
  changeId?: number;
  beforeText: string;
  text: string;
  changes?: DocumentChange[];
  changeGroups?: DocumentChange[][];
  baseRevision: number;
  sourceAction?: "markdownTaskToggle";
}

interface DebugMessage {
  type: "debug";
  event: string;
  details: unknown;
}

interface EditorCommandMessage {
  type: "editorCommand";
  command: "undo" | "redo";
  beforeText: string;
  baseRevision: number;
}

interface HostSetDocumentMessage {
  type: "setDocument";
  text: string;
  revision: number;
  debug: boolean;
  source?: "host" | "webviewAck" | "webviewReject";
  ackId?: number;
  editorOptions: ReturnType<typeof getEditorOptions>;
}

interface HostSetEditorOptionsMessage {
  type: "setEditorOptions";
  editorOptions: ReturnType<typeof getEditorOptions>;
}

interface HostMarkdownTaskCommandMessage {
  type: "markdownTaskCommand";
  action: "toggle" | "focus";
}

interface OpenClipboardSettingsMessage {
  type: "openClipboardSettings";
}

/** The promise's value, or undefined if it has not settled after `timeout` ms. */
function within<T>(promise: Promise<T>, timeout: number): Promise<T | undefined> {
  return new Promise<T | undefined>(resolve => {
    const timer = setTimeout(() => resolve(undefined), timeout);
    promise.then(value => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(undefined); });
  });
}

function isReadyMessage(message: unknown): message is ReadyMessage {
  return isMessageRecord(message) && message.type === "ready";
}

function isChangeMessage(message: unknown): message is ChangeMessage {
  return (
    isMessageRecord(message) &&
    message.type === "change" &&
    (message.changeId === undefined ||
      (typeof message.changeId === "number" &&
        Number.isInteger(message.changeId) &&
        message.changeId > 0)) &&
    typeof message.beforeText === "string" &&
    typeof message.text === "string" &&
    (message.sourceAction === undefined ||
      message.sourceAction === "markdownTaskToggle") &&
    (message.changes === undefined ||
      (Array.isArray(message.changes) &&
        message.changes.every(isDocumentChange))) &&
    (message.changeGroups === undefined ||
      (Array.isArray(message.changeGroups) &&
        message.changeGroups.every(
          (changeGroup) =>
            Array.isArray(changeGroup) && changeGroup.every(isDocumentChange),
        ))) &&
    typeof message.baseRevision === "number" &&
    Number.isInteger(message.baseRevision) &&
    message.baseRevision >= 0
  );
}

function isDocumentChange(change: unknown): change is DocumentChange {
  if (!isMessageRecord(change)) {
    return false;
  }

  const from = change.from;
  const to = change.to;
  return (
    typeof from === "number" &&
    Number.isInteger(from) &&
    from >= 0 &&
    typeof to === "number" &&
    Number.isInteger(to) &&
    to >= from &&
    typeof change.text === "string"
  );
}

function isDebugMessage(message: unknown): message is DebugMessage {
  return (
    isMessageRecord(message) &&
    message.type === "debug" &&
    typeof message.event === "string" &&
    "details" in message
  );
}

function isEditorCommandMessage(
  message: unknown,
): message is EditorCommandMessage {
  return (
    isMessageRecord(message) &&
    message.type === "editorCommand" &&
    (message.command === "undo" || message.command === "redo") &&
    typeof message.beforeText === "string" &&
    typeof message.baseRevision === "number" &&
    Number.isInteger(message.baseRevision) &&
    message.baseRevision >= 0
  );
}

function isOpenClipboardSettingsMessage(
  message: unknown,
): message is OpenClipboardSettingsMessage {
  return isMessageRecord(message) && message.type === "openClipboardSettings";
}

/**
 * Text from a document, made safe to show in a notification. VS Code turns
 * `[label](command:...)` there into a link that runs the command, so no
 * bracket from the document may reach one; a long name is shortened.
 */
function notificationText(value: string): string {
  const plain = value.replace(/[\[\]\\\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
  return plain.length > 80 ? `${plain.slice(0, 80)}…` : plain;
}

function isMessageRecord(message: unknown): message is Record<string, unknown> {
  return Boolean(message) && typeof message === "object";
}

function isDebugEnabled(): boolean {
  return vscode.workspace
    .getConfiguration("markdownLiveRenderTables")
    .get<boolean>(DEBUG_SETTING, false);
}

function logDebug(message: string): void {
  if (!isDebugEnabled()) {
    return;
  }

  debugOutput().appendLine(`[${new Date().toISOString()}] ${message}`);
}

async function reopenActiveEditorWith(editorId: string): Promise<void> {
  await vscode.commands.executeCommand(
    REOPEN_ACTIVE_EDITOR_WITH_COMMAND,
    editorId,
  );
}

function getEditorHtml(
  webview: vscode.Webview,
  scriptUri: vscode.Uri,
  styleText: string,
  initialText: string,
  documentUri: vscode.Uri,
  clipboardDocumentToken: string,
  access: DocumentAccess,
  initialHighlighting?: InitialCodeHighlighting,
  initialViewState?: EditorViewState,
  comparison?: ComparisonState,
  proofing: ProofingPageOptions = NO_PROOFING,
): string {
  const nonce = getNonce();
  const initialDocumentScript = inlineScriptJson(initialText);
  const editorMetricsCss = getEditorMetricsCss(documentUri);
  const editorOptionsScript = inlineScriptJson(
    getEditorOptions(documentUri, clipboardDocumentToken, access, !!comparison, proofing),
  );
  const highlightingScript = inlineScriptJson(initialHighlighting);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' 'wasm-unsafe-eval' ${webview.cspSource};"
  >
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    :root {
${editorMetricsCss}
    }
${styleText}
  </style>
  <title>Markdown Live Editor</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}">
    window.__MLRT_INITIAL_DOCUMENT__ = ${initialDocumentScript};
    window.__MLRT_EDITOR_OPTIONS__ = ${editorOptionsScript};
    window.__MLRT_CODE_HIGHLIGHTING__ = ${highlightingScript};
    window.__MLRT_INITIAL_VIEW_STATE__ = ${inlineScriptJson(initialViewState)};
    window.__MLRT_COMPARISON__ = ${inlineScriptJson(comparison)};
  </script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

/** Settings the page takes its own metrics from. The font's family, size and
 * weight are not among them: VS Code injects those as webview variables. */
const EDITOR_METRIC_SETTINGS = ["lineHeight", "letterSpacing", "padding", "cursorWidth", "fontLigatures", "fontVariations", "fontSize"] as const;

function getEditorMetricsCss(documentUri: vscode.Uri): string {
  return Object.entries(getEditorMetrics(documentUri)).map(([name, value]) => `      ${name}: ${value};`).join("\n");
}

function getEditorMetrics(documentUri: vscode.Uri): Record<string, string> {
  // `[markdown]` overrides count, as they do in the stock editor.
  const editorConfig = vscode.workspace.getConfiguration("editor", { uri: documentUri, languageId: "markdown" });
  const fontSize = clampNumber(
    editorConfig.get<number>("fontSize", 14),
    6,
    100,
  );
  const configuredLineHeight = clampNumber(
    editorConfig.get<number>("lineHeight", 0),
    0,
    300,
  );
  const cursorWidth = clampNumber(
    editorConfig.get<number>("cursorWidth", 1),
    1,
    10,
  );
  const letterSpacing = clampNumber(
    editorConfig.get<number>("letterSpacing", 0),
    -10,
    20,
  );
  const padding = editorConfig.get<{ top?: number; bottom?: number }>(
    "padding",
    {},
  );
  const paddingTop = clampNumber(padding.top ?? 0, 0, 200);
  const paddingBottom = clampNumber(padding.bottom ?? 0, 0, 200);
  const fontFamily = sanitizeCssValue(
    editorConfig.get<string>("fontFamily", "monospace"),
    "monospace",
  );
  const fontWeight = sanitizeCssValue(
    editorConfig.get<string>("fontWeight", "normal"),
    "normal",
  );
  const fontFeatureSettings = editorFontFeatureSettings(editorConfig.get<boolean | string>("fontLigatures", false));
  const fontVariationSettings = editorFontVariationSettings(editorConfig.get<boolean | string>("fontVariations", false));
  return {
    "--mlrt-editor-font-family": `var(--vscode-editor-font-family, ${fontFamily})`,
    "--mlrt-editor-font-size": `var(--vscode-editor-font-size, ${fontSize}px)`,
    "--mlrt-editor-font-weight": `var(--vscode-editor-font-weight, ${fontWeight})`,
    "--mlrt-editor-line-height": editorLineHeight(configuredLineHeight, process.platform === "darwin"),
    "--mlrt-editor-letter-spacing": `${letterSpacing}px`,
    "--mlrt-editor-font-feature-settings": `${fontFeatureSettings}`,
    "--mlrt-editor-font-variation-settings": `${fontVariationSettings}`,
    "--mlrt-editor-cursor-width": `${cursorWidth}px`,
    "--mlrt-editor-top-padding": `${paddingTop}px`,
    "--mlrt-editor-bottom-padding": `${paddingBottom}px`,
    "--mlrt-editor-gutter-left-padding": `2.5ch`,
    "--mlrt-editor-line-number-width": `3ch`,
    "--mlrt-editor-gutter-right-padding": `26px`,
    "--mlrt-editor-right-padding": `var(--mlrt-editor-gutter-right-padding)`,
    "--mlrt-editor-gutter-width": `calc(var(--mlrt-editor-gutter-left-padding) + var(--mlrt-editor-line-number-width) + var(--mlrt-editor-gutter-right-padding))`,
    "--mlrt-live-content-width": `calc(100vw - var(--mlrt-editor-right-padding))`,
    "--mlrt-live-gutter-width": `var(--mlrt-editor-gutter-width)`,
  };
}

/**
 * Line wrapping in the live editor follows the effective `editor.wordWrap`
 * for markdown files (VS Code defaults markdown to "on"), so the webview
 * matches what the stock editor would do for the same document.
 */
function getEditorOptions(
  documentUri: vscode.Uri,
  clipboardDocumentToken: string,
  access: DocumentAccess,
  isComparison: boolean,
  proofing: ProofingPageOptions,
): {
  lineWrapping: boolean;
  lineHighlight: boolean;
  occurrenceHighlight: boolean;
  renderWhitespace: "none" | "boundary" | "selection" | "trailing" | "all";
  roundedSelection: boolean;
  scrollBeyondLastLine: boolean;
  clipboardDocumentToken: string;
  defaultCopyMode: "smart" | "rich" | "plain" | "markdown";
  defaultPasteMode: "auto" | "rich" | "plain" | "markdown";
  tableNavigationModifierKey: TableNavigationModifierKey;
  tableShortcuts: TableShortcuts;
  tableResizeDelay: number;
  markdownRendering: {
    enabled: boolean;
    showHeadingMarkers: boolean;
    screenReaderOptimized: boolean;
    readOnly: boolean;
    refusesEdits: boolean;
  };
  markdownLinks: {
    documentUri: string | null;
    multiCursorModifier: "alt" | "ctrlCmd";
    isMac: boolean;
  };
  inlineSuggestions: InlineSuggestionOptions;
  proofing: ProofingPageOptions;
} {
  const editorConfig = vscode.workspace.getConfiguration("editor", {
    uri: documentUri,
    languageId: "markdown",
  });
  // A comparison may wrap differently from other editors, as the stock one may.
  const comparisonWrap = isComparison
    ? vscode.workspace.getConfiguration("diffEditor", documentUri).get<string>("wordWrap", "inherit") : "inherit";
  const wordWrap = comparisonWrap === "inherit" ? editorConfig.get<string>("wordWrap", "on") : comparisonWrap;
  const extensionConfig = vscode.workspace.getConfiguration(
    "markdownLiveRenderTables",
    documentUri,
  );
  const workspaceFolder = vscode.workspace.getWorkspaceFolder(documentUri);
  return {
    lineWrapping: wordWrap !== "off",
    // A comparison marks the caret's line as the stock one does, by VS Code's own setting (caretLine.ts).
    lineHighlight: !isComparison && extensionConfig.get<boolean>("lineHighlight.enabled", false),
    occurrenceHighlight: extensionConfig.get<boolean>("occurrenceHighlight.enabled", true),
    roundedSelection: editorConfig.get<boolean>("roundedSelection", true),
    renderWhitespace: readEnumSetting(
      editorConfig.get<string>("renderWhitespace", "selection"),
      ["none", "boundary", "selection", "trailing", "all"] as const,
      "selection",
    ),
    scrollBeyondLastLine: editorConfig.get<boolean>(
      "scrollBeyondLastLine",
      true,
    ),
    clipboardDocumentToken,
    proofing,
    markdownLinks: {
      documentUri: documentUri.scheme === "untitled" ? null : documentUri.toString(),
      multiCursorModifier: editorConfig.get<string>("multiCursorModifier", "alt") === "ctrlCmd" ? "ctrlCmd" : "alt",
      isMac: process.platform === "darwin",
    },
    inlineSuggestions: {
      titles: configuredNoteTitles(documentUri).map(({ name, shortcut }) => ({ name, shortcut })),
      dates: configuredDates(documentUri),
      notePath: workspaceFolder ? pathInFolder(workspaceFolder, documentUri) ?? "" : "",
    },
    markdownRendering: {
      showHeadingMarkers: extensionConfig.get<boolean>("markdownRendering.showHeadingMarkers", true),
      enabled: extensionConfig.get<boolean>(
        MARKDOWN_RENDERING_ENABLED_SETTING,
        true,
      ),
      // Auto-detected accessibility is exposed to webviews through VS Code's
      // injected body class. This covers the explicit host preference too.
      screenReaderOptimized:
        editorConfig.get<string>("accessibilitySupport", "auto") === "on",
      readOnly: access !== "editable",
      refusesEdits: access === "readOnly",
    },
    tableResizeDelay: normalizeTableResizeDelay(extensionConfig.get<number>("tableLayout.typingResizeDelay", 0)),
    tableShortcuts: normalizeTableShortcuts(Object.fromEntries(Object.entries(DEFAULT_TABLE_SHORTCUTS).map(([name, key]) =>
      [name, extensionConfig.get<string>(`tableShortcuts.${name}`, key)]))),
    tableNavigationModifierKey: normalizeTableNavigationModifierKey(
      extensionConfig.get<string>(
        TABLE_NAVIGATION_MODIFIER_KEY_SETTING,
        DEFAULT_TABLE_NAVIGATION_MODIFIER_KEY,
      ),
    ),
    defaultCopyMode: readEnumSetting(
      extensionConfig.get<string>(DEFAULT_COPY_MODE_SETTING, "smart"),
      ["smart", "rich", "plain", "markdown"] as const,
      "smart",
    ),
    defaultPasteMode: readEnumSetting(
      extensionConfig.get<string>(DEFAULT_PASTE_MODE_SETTING, "auto"),
      ["auto", "rich", "plain", "markdown"] as const,
      "auto",
    ),
  };
}

function isSingleTaskToggleClaim(message: ChangeMessage): boolean {
  if (message.changeGroups !== undefined || message.changes?.length !== 1) {
    return false;
  }
  const change = message.changes[0];
  const source = normalizeDocumentText(message.beforeText);
  const planned = planTaskToggle(
    source,
    markdownRenderingParser.parse(source),
    change.from - 1,
    parseMarkdownTables(source),
  );
  return (
    planned !== null &&
    planned.from === change.from &&
    planned.to === change.to &&
    planned.insert === change.text
  );
}

function readEnumSetting<const T extends readonly string[]>(
  value: string,
  allowed: T,
  fallback: T[number],
): T[number] {
  return allowed.includes(value) ? (value as T[number]) : fallback;
}

function clampNumber(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) {
    return minimum;
  }

  return Math.min(maximum, Math.max(minimum, value));
}

function getNonce(): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let nonce = "";
  for (let index = 0; index < 32; index++) {
    nonce += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return nonce;
}
