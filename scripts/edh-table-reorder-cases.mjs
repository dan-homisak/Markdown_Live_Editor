import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";

/** The second table of the structure check's document. */
export const REORDER_FIXTURE = [
  "| Task | Due | Points |",
  "| :--- | :---: | ---: |",
  "| Write | 2026-03-01 | 10 |",
  "| Review | 2026-01-15 | 9 |",
  "| Ship | 2026-02-10 | 100 |",
  "| Rest | 2026-04-01 | - |",
  "",
  "The end.",
  "",
];

/**
 * Rows and columns that are dragged, moved by key and menu, sorted, aligned, duplicated, inserted
 * and typed, in the real document: every step is undone by the host in one step.
 */
export async function runTableReorderCases({ live, wb, evaluateJson, liveExpression, qaDir }) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const mac = process.platform === "darwin";
  const ALT = 1, PRIMARY = mac ? 4 : 2, SHIFT = 8;
  const run = body => evaluateJson(live, liveExpression(`
    const view = win.__MLRT_EDITOR_VIEW__;
    const wrapper = [...root.querySelectorAll('.mlrt-table-widget')].find(each => each.querySelector('th.mlrt-table-cell')?.innerText.trim() !== 'Key');
    const center = element => { const r = rect(element); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
    ${body}`));
  const text = () => run("return JSON.stringify(view.state.doc.toString());");
  const original = await text();
  const rowsOf = async () => (await text()).split("\n").slice(original.split("\n").indexOf(REORDER_FIXTURE[0])).slice(0, 12);
  const first = async count => (await rowsOf()).slice(0, count);
  const until = async (read, wanted, message) => {
    let value;
    for (let attempt = 0; attempt < 40; attempt++) {
      value = await read();
      try { assert.deepEqual(value, wanted); return; } catch { await sleep(50); }
    }
    assert.deepEqual(value, wanted, message);
  };
  const codes = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Escape: 27, Tab: 9, Enter: 13, z: 90 };
  const key = async (name, modifiers = 0) => {
    const common = { key: name, modifiers, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: codes[name] };
    await live.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...common });
    await live.send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
    await sleep(60);
  };
  const mouse = (type, point, extra = {}) => live.send("Input.dispatchMouseEvent",
    { type, x: point.x, y: point.y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
  const undo = async message => {
    await key("z", PRIMARY);
    await until(text, original, message);
    await sleep(320);
  };
  const clickCell = async (row, column) => {
    const point = await run(`return JSON.stringify(center(wrapper.querySelectorAll('tr')[${row}].querySelectorAll('.mlrt-table-cell')[${column}]));`);
    await mouse("mousePressed", point);
    await mouse("mouseReleased", point);
    await sleep(80);
  };
  /** Brings the handle of a row or column out and gives where it is. */
  const handleAt = async (axis, index) => {
    const indicator = axis === "rows" ? ".mlrt-table-row-indicator" : ".mlrt-table-col-indicator";
    for (let attempt = 0; attempt < 4; attempt++) {
      const near = await run(`const cell = ${axis === "rows" ? `wrapper.querySelectorAll('tr')[${index}]` : `wrapper.querySelectorAll('th.mlrt-table-cell')[${index}]`};
        const c = center(cell), r = rect(cell), w = rect(wrapper);
        return JSON.stringify(${axis === "rows" ? "{ x: w.left + 6, y: c.y }" : "{ x: c.x, y: r.top + 4 }"});`);
      await live.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...near, buttons: 0 });
      await sleep(180);
      const handle = await run(`const handle = wrapper.querySelector('${indicator}');
        return JSON.stringify({ shown: !handle.hidden && handle.dataset.state === 'dots' && win.getComputedStyle(handle).visibility === 'visible',
          draggable: handle.dataset.draggable, cursor: win.getComputedStyle(handle).cursor, ...center(handle) });`);
      if (handle.shown) return handle;
    }
    throw new Error(`The handle of ${axis} ${index} did not come out`);
  };
  const shot = async (name, axis) => {
    const area = await run("const r = rect(wrapper); return JSON.stringify({ x: r.left, y: r.top, width: r.width, height: r.height, frame: [window.innerWidth, window.innerHeight] });");
    // Other webviews can be open beside the editor: its frame is the one of its size.
    const frame = await evaluateJson(wb, `(() => { const size = ${JSON.stringify(area.frame)};
      const off = each => Math.abs(each.width - size[0]) + Math.abs(each.height - size[1]);
      const [r] = [...document.querySelectorAll('iframe')].map(each => each.getBoundingClientRect()).filter(each => each.width > 0).sort((a, b) => off(a) - off(b));
      return JSON.stringify({ x: r.left, y: r.top }); })()`);
    const clip = { x: Math.max(0, frame.x + area.x - 60), y: frame.y + area.y - 40, width: 420, height: area.height + (axis === "menu" ? 250 : 80), scale: 2 };
    const { result } = await wb.send("Page.captureScreenshot", { format: "png", clip });
    if (result?.data) {
      await writeFile(path.join(qaDir, `edh-reorder-${name}.png`), Buffer.from(result.data, "base64"));
      console.log(`Saved qa/edh-reorder-${name}.png`);
    }
  };
  /** Takes a handle, goes `by` pixels in steps, and lets `held` look before the button is released. */
  const drag = async (axis, index, by, { held, drop = true } = {}) => {
    const from = await handleAt(axis, index);
    await mouse("mousePressed", from);
    let point = from;
    for (let step = 1; step <= 8; step++) {
      point = { x: from.x + (by.x ?? 0) * step / 8, y: from.y + (by.y ?? 0) * step / 8 };
      await mouse("mouseMoved", point);
      await sleep(25);
    }
    await sleep(220);
    await held?.();
    if (drop) await mouse("mouseReleased", point);
    return point;
  };
  const motion = () => run(`return JSON.stringify({
    reordering: wrapper.dataset.reordering ?? null, settling: wrapper.classList.contains('mlrt-table-reordering'),
    lifted: [...wrapper.querySelectorAll('.mlrt-table-lifted')].map(cell => cell.innerText.trim()),
    slot: wrapper.querySelectorAll('.mlrt-table-drop-slot').length, lift: wrapper.querySelectorAll('.mlrt-table-drag-lift').length,
    moved: [...wrapper.querySelectorAll('.mlrt-table-cell, .mlrt-table-source-line')].filter(cell => cell.style.transform).length,
    menu: wrapper.querySelectorAll('.mlrt-table-structure-menu').length,
    active: root.activeElement?.innerText?.trim() ?? '' });`);
  const atRest = { reordering: null, settling: false, lifted: [], slot: 0, lift: 0, moved: 0, menu: 0 };
  const rest = async message => until(async () => { const { active: _, ...state } = await motion(); return state; }, atRest, message);
  const height = await run("return JSON.stringify(rect(wrapper.querySelectorAll('tr')[1]).height);");
  const [head, line, write, review, ship, restRow] = REORDER_FIXTURE;

  // Typed text is the content of the cell, which a selection of its own takes first.
  const done = name => console.log(`TABLE REORDER ${name}: ok`);

  {
    const handle = await handleAt("rows", 1);
    assert.deepEqual([handle.draggable, handle.cursor], ["true", "grab"], "a row's handle says that it can be dragged");
    assert.equal((await handleAt("rows", 0)).draggable, "false", "the header row stays");
    const layout = () => run("return JSON.stringify([rect(wrapper).height, rect(wrapper.querySelector('.mlrt-table')).top, view.contentHeight]);");
    const before = await layout();
    await drag("rows", 1, { y: height * 1.7 }, { held: async () => {
      const state = await motion();
      assert.equal(state.reordering, "rows");
      assert.deepEqual(state.lifted, ["Write", "2026-03-01", "10"]);
      assert.deepEqual([state.slot, state.lift], [1, 1]);
      assert.deepEqual(await layout(), before, "a drag changes no layout");
      assert.equal(await text(), original, "the document is untouched until the drop");
      // Where the row is seen and how it is filled, frame by frame, from just before the drop.
      await run(`const cells = () => [...wrapper.querySelectorAll('.mlrt-table-cell')].find(cell => cell.innerText.trim() === '2026-03-01');
        const began = win.performance.now(), frames = win.__MLRT_LANDING__ = [];
        const sample = () => { const cell = cells(), at = win.performance.now() - began;
          if (cell) frames.push({ at, top: cell.getBoundingClientRect().top, fill: win.getComputedStyle(cell).backgroundColor });
          if (at < 1500) win.requestAnimationFrame(sample); };
        sample(); return JSON.stringify(true);`);
    } });
    await until(() => first(6), [head, line, review, ship, write, restRow], "the row is where it was dropped");
    await rest("nothing of the drag stays behind");
    assert.equal((await motion()).active, "Write", "the caret is in the row that was moved");
    await shot("row-landed", "rows");
    await sleep(900);
    const landing = await run("const frames = win.__MLRT_LANDING__; delete win.__MLRT_LANDING__; return JSON.stringify(frames);");
    const end = landing.at(-1), fills = [...new Set(landing.map(frame => frame.fill))];
    console.log("LANDING", JSON.stringify({ frames: landing.length, fills: fills.length, first: fills.slice(0, 4), end }));
    assert.ok(fills.length > 4, "the row that landed is tinted, and the tint fades");
    assert.equal(end.fill, "rgba(0, 0, 0, 0)", "and is gone");
    assert.ok(landing.every(frame => Math.abs(frame.top - end.top) <= height), "the row never jumps away from where it was let go");
    await undo("a dragged row is one host Undo");
    done("DRAG ROW");
  }
  {
    await drag("rows", 1, { y: height * 1.7 }, { drop: false, held: async () => {
      await shot("row-held", "rows");
      await key("Escape");
    } });
    await mouse("mouseReleased", { x: 5, y: 5 });
    await rest("a cancelled drag between two places settles");
    await drag("rows", 4, { y: -height * 9 }, { held: () => shot("row-past-the-top", "rows") });
    await until(() => first(6), [head, line, restRow, write, review, ship], "dragged past the header it is the first row below it");
    await undo("Undo after a drag to the top");
    await drag("rows", 2, { y: height }, { drop: false, held: () => key("Escape") });
    await rest("Escape puts everything back");
    await mouse("mouseReleased", { x: 5, y: 5 });
    await sleep(80);
    assert.equal(await text(), original, "a cancelled drag edits nothing");
    await drag("rows", 2, { y: height * 0.4 });
    await rest("a row that is let go close to its place goes back");
    assert.equal(await text(), original);
    const point = await handleAt("rows", 2);
    await mouse("mousePressed", point);
    await mouse("mouseReleased", point);
    await sleep(80);
    assert.equal((await motion()).menu, 1, "a click still opens the menu");
    await shot("row-menu", "menu");
    await key("Escape");
    done("CANCEL AND CLICK");
  }
  {
    const width = await run("return JSON.stringify(rect(wrapper.querySelectorAll('th.mlrt-table-cell')[0]).width);");
    const second = await run("return JSON.stringify(rect(wrapper.querySelectorAll('th.mlrt-table-cell')[1]).width);");
    await drag("columns", 0, { x: second * 0.8 }, { held: async () => {
      assert.deepEqual((await motion()).lifted, ["Task", "Write", "Review", "Ship", "Rest"]);
      await shot("column-held", "columns");
    } });
    await until(() => first(3), ["| Due | Task | Points |", "| :---: | :--- | ---: |", "| 2026-03-01 | Write | 10 |"],
      "the column moves with its alignment");
    await rest("the columns settle");
    await undo("a dragged column is one host Undo");
    assert.ok(width > 0);
    done("DRAG COLUMN");
  }
  {
    const from = await handleAt("rows", 1);
    await mouse("mousePressed", from);
    await mouse("mouseReleased", from);
    await run("wrapper.querySelector('[data-action=\"select-row\"]').click(); return JSON.stringify(true);");
    await key("ArrowDown", SHIFT);
    assert.equal(await run("return JSON.stringify(wrapper.dataset.selectedStructure ?? null);"), "rows");
    await drag("rows", 2, { y: height }, { held: async () => {
      assert.equal((await motion()).lifted.length, 6, "both selected rows come along");
      await shot("rows-held", "rows");
    } });
    await until(() => first(6), [head, line, ship, write, review, restRow], "two rows move together");
    await rest("two rows settle");
    assert.deepEqual(await run("return JSON.stringify([...wrapper.querySelectorAll('.mlrt-table-cell-selected')].map(cell => cell.innerText.trim()));"),
      ["Write", "2026-03-01", "10", "Review", "2026-01-15", "9"], "the selection goes with its rows");
    await shot("rows-landed", "rows");
    await undo("two dragged rows are one host Undo");
    await key("Escape");
    done("DRAG SELECTED ROWS");
  }
  {
    await clickCell(1, 0);
    await key("ArrowDown", ALT);
    await key("ArrowDown", ALT);
    await until(() => first(6), [head, line, review, ship, write, restRow], "the key moves the row, and again while it still glides");
    assert.equal((await motion()).active, "Write");
    await key("ArrowUp", ALT);
    await until(() => first(6), [head, line, review, write, ship, restRow], "and back up");
    for (let step = 0; step < 2; step++) { await key("z", PRIMARY); await sleep(150); }
    await undo("each key press is one host Undo");
    await clickCell(0, 0);
    await key("ArrowDown", ALT);
    await sleep(150);
    assert.equal(await text(), original, "the header row does not move");
    done("KEYS");
  }
  const menu = async (axis, index, action) => {
    const point = await handleAt(axis, index);
    await mouse("mousePressed", point);
    await mouse("mouseReleased", point);
    await sleep(60);
    const item = await run(`const item = wrapper.querySelector('[data-action=${JSON.stringify(action)}]');
      if (!item) return JSON.stringify(null);
      return JSON.stringify({ disabled: item.disabled, ...center(item) });`);
    assert.ok(item, `${action} is in the menu`);
    return item;
  };
  const choose = async (axis, index, action) => {
    const item = await menu(axis, index, action);
    assert.equal(item.disabled, false, `${action} can be used`);
    await mouse("mousePressed", item);
    await mouse("mouseReleased", item);
  };
  {
    assert.equal((await menu("rows", 1, "move-row-up")).disabled, true, "the first row cannot go above the header");
    await key("Escape");
    assert.equal((await menu("columns", 2, "move-column-right")).disabled, true, "the last column has nowhere to go");
    await shot("column-menu", "menu");
    await key("Escape");
    await choose("columns", 2, "move-column-left");
    await until(() => first(3), ["| Task | Points | Due |", "| :--- | ---: | :---: |", "| Write | 10 | 2026-03-01 |"], "the menu moves a column");
    await undo("a column moved by the menu is one host Undo");
    await choose("columns", 0, "align-center");
    await until(() => first(3), [head, "| :---: | :---: | ---: |", write], "aligning changes the delimiter row only");
    assert.equal(await run("return JSON.stringify(win.getComputedStyle(wrapper.querySelector('td.mlrt-table-cell')).textAlign);"), "center");
    await undo("aligning is one host Undo");
    await choose("columns", 2, "sort-ascending");
    await until(() => first(6), [head, line, review, write, ship, restRow], "numbers sort by value, and what is missing is last");
    await undo("sorting is one host Undo");
    await choose("columns", 1, "sort-descending");
    await until(() => first(6), [head, line, restRow, write, ship, review], "dates sort by date");
    await undo("sorting by date is one host Undo");
    await choose("rows", 2, "duplicate-row");
    await until(() => first(7), [head, line, write, review, review, ship, restRow], "the copy is directly below");
    await rest("the rows below have made room");
    await undo("duplicating is one host Undo");
    done("MENUS");
  }
  {
    // The clipboard of the machine is left alone: the page's own reading of it is replaced.
    await run(`win.__MLRT_CLIPBOARD_READ__ = { text: 'One\\t2026-05-01\\t1\\nTwo\\t2026-06-01\\t2' };
      Object.defineProperty(win.navigator, 'clipboard', { configurable: true, value: { read: async () => {
        const text = win.__MLRT_CLIPBOARD_READ__.text;
        if (text === null) throw new Error('not allowed');
        return [{ types: ['text/plain'], getType: async () => new win.Blob([text], { type: 'text/plain' }) }];
      } } }); return JSON.stringify(true);`);
    await choose("rows", 1, "insert-copied-rows");
    const inserted = [head, line, write, "| One | 2026-05-01 | 1 |", "| Two | 2026-06-01 | 2 |", review, ship, restRow];
    await until(() => first(8), inserted, "copied rows are inserted and nothing is written over");
    await undo("inserting copied rows is one host Undo");
    await run("win.__MLRT_CLIPBOARD_READ__.text = null; return JSON.stringify(true);");
    await choose("rows", 1, "insert-copied-rows");
    await sleep(120);
    assert.equal(await text(), original, "without the clipboard nothing is inserted yet");
    await run(`const data = new win.DataTransfer(); data.setData('text/plain', 'One\\t2026-05-01\\t1\\nTwo\\t2026-06-01\\t2');
      (root.activeElement ?? wrapper).dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      return JSON.stringify(true);`);
    await until(() => first(8), inserted, "the paste that follows inserts them");
    await undo("and is one host Undo too");
    await run("delete win.navigator.clipboard; delete win.__MLRT_CLIPBOARD_READ__; return JSON.stringify(true);");
    done("INSERT COPIED ROWS");
  }
  {
    await clickCell(4, 2);
    await key("Tab");
    await until(() => first(7), [head, line, write, review, ship, restRow, "|  |  |  |"], "Tab in the last cell adds a row");
    assert.equal(await run("const cell = root.activeElement; return JSON.stringify([cell.dataset.rowIndex, cell.dataset.column].join());"), "4,0");
    await undo("the added row is one host Undo");
    done("TAB");
  }
  {
    await run("view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } }); return JSON.stringify(true);");
    await live.send("Input.insertText", { text: "| Name | Date |" });
    await key("Enter");
    const typed = `${original}| Name | Date |\n| --- | --- |\n|  |  |`;
    await until(text, typed, "Enter after a header row makes a table");
    assert.equal(await run("const cell = root.activeElement; return JSON.stringify([cell.dataset.rowKind, cell.dataset.rowIndex, cell.dataset.column].join());"), "body,0,0");
    await live.send("Input.insertText", { text: "Ada" });
    await key("Tab");
    await until(text, typed.replace("|  |  |", "| Ada |  |"), "typing goes on in the first cell");
    for (let step = 0; step < 6 && (await text()) !== original; step++) { await key("z", PRIMARY); await sleep(200); }
    assert.equal(await text(), original, "Undo takes the typed table back");
    done("TYPED TABLE");
  }
}
