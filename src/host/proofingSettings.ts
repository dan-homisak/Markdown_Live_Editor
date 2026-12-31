import { createHash } from "node:crypto";
import * as vscode from "vscode";
import { PROOFING_DIALECTS, ProofingAction, ProofingDialect, ProofingPageOptions, ProofingRules } from "../shared/proofing";

const SECTION = "markdownLiveRenderTables.proofing";
const IGNORED = "proofing.ignored";
const MAX_IGNORED = 500;
const MAX_DOCUMENTS = 200;

/** A list counts from every place it is set in: the user's words are not lost in a workspace with its own. */
function merged(config: vscode.WorkspaceConfiguration, name: string): string[] {
  const set = config.inspect<unknown>(name), lists = [set?.globalValue, set?.workspaceValue, set?.workspaceFolderValue];
  return [...new Set(lists.flatMap(list => Array.isArray(list) ? list : []).filter((each): each is string => typeof each === "string" && each.trim() !== "").map(each => each.trim()))];
}

export function proofingRules(document: vscode.Uri): ProofingRules {
  const config = vscode.workspace.getConfiguration(SECTION, document), dialect = config.get<string>("dialect", "american");
  return {
    spelling: config.get<boolean>("spelling", true),
    grammar: config.get<boolean>("grammar", true),
    style: config.get<boolean>("style", false),
    dialect: PROOFING_DIALECTS.includes(dialect as ProofingDialect) ? dialect as ProofingDialect : "american",
    customWords: merged(config, "customWords"),
    disabledRules: merged(config, "disabledRules"),
  };
}

/** What readers chose to ignore, by document. It is about a document and never written into it. */
export class ProofingStore {
  /** One write at a time: two words added at once would each write the list without the other. */
  private writing: Promise<unknown> = Promise.resolve();

  public constructor(private readonly state: vscode.Memento) {}

  public pageOptions(document: vscode.Uri, takesEdits: boolean): ProofingPageOptions {
    const config = vscode.workspace.getConfiguration(SECTION, document), rules = proofingRules(document);
    return {
      active: takesEdits && (rules.spelling || rules.grammar || rules.style),
      // It goes to the page with every edit, and the words may be many.
      rulesKey: createHash("sha256").update(JSON.stringify(rules)).digest("base64url"),
      underlines: config.get<boolean>("underlines", true),
      suggestOnHover: config.get<boolean>("suggestOnHover", true),
      suggestOnSelection: config.get<boolean>("suggestOnSelection", true),
      ignored: this.ignored()[document.toString()] ?? [],
    };
  }

  /** Settings tell every editor themselves; what is ignored is this document's alone. */
  public run(action: ProofingAction, document: vscode.Uri): Promise<void> {
    const done = this.writing.then(async () => {
      const config = vscode.workspace.getConfiguration(SECTION, document);
      if (action.action === "openSettings") {
        void vscode.commands.executeCommand("workbench.action.openSettings", `@ext:dan-homisak.markdown-live-render-tables ${SECTION}`);
      } else if (action.action === "toggle") {
        // Where the setting is made now, or the change would not be seen.
        const set = config.inspect(action.setting);
        await config.update(action.setting, action.value, set?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
          : set?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
      } else if (action.action === "ignore") {
        const all = this.ignored(), key = document.toString(), { [key]: here = [], ...others } = all;
        const documents = Object.entries(others).slice(-(MAX_DOCUMENTS - 1));
        await this.state.update(IGNORED, Object.fromEntries([...documents, [key, [...here.filter(each => each !== action.key), action.key].slice(-MAX_IGNORED)]]));
      } else {
        const [name, value] = action.action === "addWord" ? ["customWords", action.word.trim()] : ["disabledRules", action.rule];
        const set = config.inspect<unknown>(name)?.globalValue, list = Array.isArray(set) ? set : [];
        if (value && !list.includes(value)) await config.update(name, [...list, value], vscode.ConfigurationTarget.Global);
      }
    });
    this.writing = done.catch(() => undefined);
    return done;
  }

  private ignored(): Record<string, string[]> {
    // Stored by an earlier run, so nothing about it is certain. An editor opens with or without it.
    const stored = this.state.get<unknown>(IGNORED);
    return typeof stored !== "object" || stored === null ? {} : Object.fromEntries(Object.entries(stored).filter((each): each is [string, string[]] => Array.isArray(each[1])));
  }
}
