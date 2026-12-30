/** What a row of a list stands for; it picks the icon. */
export type SuggestRowType = "note" | "file" | "alias" | "tag" | "title" | "new" | "date" | "time" | "pick";

const SVG = "http://www.w3.org/2000/svg";
/** A page with a folded corner. */
const PAGE = "M4 1.5h5.5L12.5 4.5v10h-8.5z M9.5 1.5v3h3";

interface IconPath { readonly d: string; readonly filled?: boolean }
const PATHS: Record<Exclude<SuggestRowType, "tag">, readonly IconPath[]> = {
  note: [{ d: PAGE }],
  // An alias adds an arrow, another file a filled corner.
  alias: [{ d: PAGE }, { d: "M6 10.5h4.5 M8.5 8.5l2 2-2 2" }],
  file: [{ d: PAGE }, { d: "M9.5 1.5v3h3z", filled: true }],
  // A title is a line of text with its cursor; a new note adds a plus.
  title: [{ d: "M2 5h7 M2 8h7 M2 11h4 M12.5 3.5v9 M11 3.5h3 M11 12.5h3" }],
  date: [{ d: "M2.5 3.5h11v10h-11z M2.5 6.5h11 M5.5 2v3 M10.5 2v3" }],
  time: [{ d: "M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11z M8 5v3.25l2.25 1.5" }],
  pick: [{ d: "M2.5 3.5h11v10h-11z M2.5 6.5h11 M5.5 2v3 M10.5 2v3" }, { d: "M8.5 9h3v2.5h-3z", filled: true }],
  new: [{ d: PAGE }, { d: "M8.25 7v5 M5.75 9.5h5" }],
};

/** A small glyph before each suggestion, as the stock widget shows a kind icon. */
export function suggestIcon(document: Document, type: SuggestRowType): HTMLElement {
  const icon = document.createElement("span");
  icon.className = `mlrt-suggest-icon mlrt-suggest-${type}`;
  icon.setAttribute("aria-hidden", "true");
  if (type === "tag") {
    icon.textContent = "#";
    return icon;
  }
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  for (const { d, filled } of PATHS[type]) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("fill", filled ? "currentColor" : "none");
    if (!filled) {
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-linejoin", "round");
    }
    path.setAttribute("d", d);
    svg.append(path);
  }
  icon.append(svg);
  return icon;
}
