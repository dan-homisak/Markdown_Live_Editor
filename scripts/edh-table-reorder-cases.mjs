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
export async function runTableReorderCases({ live, wb, evaluateJson, liveExpression, qaDir, theme, writeSettings }) {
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
  const shot = async (title, axis) => {
    const name = theme ? `${title}-${theme.toLowerCase().replace(/[^a-z]+/g, "-")}` : title;
    const area = await run("const r = rect(wrapper); return JSON.stringify({ x: r.left, y: r.top, width: r.width, height: r.height, frame: [window.innerWidth, window.innerHeight] });");
    // Other webviews can be open beside the editor: its frame is the one of its size.
    const frame = await evaluateJson(wb, `(() => { const size = ${JSON.stringify(area.frame)};
      const off = each => Math.abs(each.width - size[0]) + Math.abs(each.height - size[1]);
      const [r] = [...document.querySelectorAll('iframe')].map(each => each.getBoundingClientRect()).filter(each => each.width > 0).sort((a, b) => off(a) - off(b));
      return JSON.stringify({ x: r.left, y: r.top }); })()`);
    const clip = { x: Math.max(0, frame.x + area.x - 60), y: frame.y + area.y - 40, width: 420, scale: 2 };
    if (axis === "window") Object.assign(clip, { x: frame.x, y: frame.y, width: area.frame[0], height: area.frame[1], scale: 1 });
    else clip.height = Math.min(area.height + (axis === "menu" ? 250 : 80), area.frame[1]);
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
    const second = await run("return JSON.stringify(rect(wrapper.querySelectorAll('th.mlrt-table-cell')[1]).width);");
    const layout = () => run("return JSON.stringify([rect(wrapper).height, rect(wrapper.querySelector('.mlrt-table')).top, view.contentHeight]);");
    const before = await layout();
    await drag("columns", 0, { x: second * 0.8 }, { held: async () => {
      assert.deepEqual(await layout(), before, "the drag of a column changes no layout");
      assert.deepEqual((await motion()).lifted, ["Task", "Write", "Review", "Ship", "Rest"]);
      await shot("column-held", "columns");
    } });
    await until(() => first(3), ["| Due | Task | Points |", "| :---: | :--- | ---: |", "| 2026-03-01 | Write | 10 |"],
      "the column moves with its alignment");
    await rest("the columns settle");
    await undo("a dragged column is one host Undo");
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
    // Rows that are added to the selection one by one are whole rows as well.
    const number = row => run(`return JSON.stringify(center(wrapper.querySelectorAll('tr')[${row}].querySelector('.mlrt-table-source-line')));`);
    for (const [row, modifiers] of [[2, 0], [3, PRIMARY]]) {
      const point = await number(row);
      await mouse("mousePressed", point, { modifiers });
      await mouse("mouseReleased", point, { modifiers });
      await sleep(80);
    }
    await drag("rows", 3, { y: -height }, { held: async () => assert.equal((await motion()).lifted.length, 6, "rows selected one by one come along together") });
    await until(() => first(6), [head, line, review, ship, write, restRow], "and move together");
    await undo("as one host Undo");
    await key("Escape");
    done("DRAG SELECTED ROWS");
  }
  {
    await clickCell(1, 0);
    // What the row passes over must not show through it, in the cell with the caret least of all.
    await run(`win.__lifted = null;
      new win.MutationObserver((_, observer) => {
        const cells = [...wrapper.querySelectorAll('.mlrt-table-lifted')];
        if (!cells.some(cell => cell === root.activeElement)) return;
        win.__lifted = cells.map(cell => win.getComputedStyle(cell).backgroundColor);
        observer.disconnect();
      }).observe(wrapper, { subtree: true, attributes: true, attributeFilter: ['class'] });
      return JSON.stringify(true);`);
    await key("ArrowDown", ALT);
    const fills = await until(() => run("return JSON.stringify(Array.isArray(win.__lifted));"), true, "the cells of the row are lifted").then(() => run("return JSON.stringify(win.__lifted);"));
    assert.ok(fills.length === 3 && fills.every(fill => /^rgb\(/.test(fill)), `every cell of a moving row is opaque: ${JSON.stringify(fills)}`);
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
    // With the column selected, the old last row goes first, and its cell was a corner of the selection.
    await choose("columns", 1, "select-column");
    await choose("columns", 1, "sort-descending");
    await until(() => first(6), [head, line, restRow, write, ship, review], "a selected column sorts too");
    await sleep(320);
    assert.deepEqual(await run("return JSON.stringify([...wrapper.querySelectorAll('.mlrt-table-cell-selected')].map(cell => cell.innerText.trim()));"),
      ["Due", "2026-04-01", "2026-03-01", "2026-02-10", "2026-01-15"], "and the whole column is still selected");
    await undo("as one host Undo");
    await clickCell(1, 0);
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
    // A paste for something else, after another selection, is no longer the one that was waited for.
    await choose("rows", 1, "insert-copied-rows");
    await sleep(120);
    await clickCell(2, 0);
    await run(`const data = new win.DataTransfer(); data.setData('text/plain', 'word');
      root.activeElement.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); return JSON.stringify(true);`);
    await until(async () => (await first(6)).length === 6 && (await first(6))[3].includes("word") && (await first(6))[5] === restRow, true, "it goes into the cell, and no row is inserted");
    await undo("as one host Undo");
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
    await key("z", PRIMARY);
    await until(text, typed, "one Undo takes back what was typed in the cell");
    await key("z", PRIMARY);
    await until(text, `${original}| Name | Date |`, "one Undo takes back the table, and the typed line stays");
    await undo("and one more the line");
    // Typed directly above a table, whose header is no row of the new one.
    const place = original.indexOf(head);
    await run(`view.focus(); view.dispatch({ selection: { anchor: ${original.indexOf(head) - 1} } }); return JSON.stringify(true);`);
    await live.send("Input.insertText", { text: "| Name | Date |" });
    await key("Enter");
    const above = `${original.slice(0, place - 1)}| Name | Date |\n| --- | --- |\n|  |  |\n\n${original.slice(place)}`;
    await until(text, above, "the table below stays one of its own");
    for (const wanted of [`${original.slice(0, place - 1)}| Name | Date |\n${original.slice(place)}`, original]) { await key("z", PRIMARY); await until(text, wanted, "each is one Undo"); }
    await sleep(320);
    done("TYPED TABLE");
  }
  {
    // What the Insert Table command sends, with the caret in the text and in a cell.
    const command = () => run("win.dispatchEvent(new win.MessageEvent('message', { data: { type: 'insertTable' } })); return JSON.stringify(true);");
    const inserted = () => run("return JSON.stringify(root.querySelectorAll('.mlrt-table-widget').length);");
    const tables = await inserted();
    await run("view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } }); return JSON.stringify(true);");
    await command();
    await until(inserted, tables + 1, "the command inserts a table at the caret");
    assert.equal(await run("return JSON.stringify(Boolean(root.activeElement?.closest('.mlrt-table-cell')));"), true, "with the caret in it");
    await undo("the inserted table is one host Undo");
    await clickCell(2, 1);
    await command();
    await until(inserted, tables + 1, "from a cell it inserts one below that table");
    assert.deepEqual(await first(6), REORDER_FIXTURE.slice(0, 6), "and leaves that table as it is");
    await undo("and that is one host Undo");
    done("INSERT TABLE");
  }
  {
    // A navigation key that was set before the move keys existed goes on going from cell to cell.
    await writeSettings({ "markdownLiveRenderTables.tableNavigation.modifierKey": "Alt" });
    await sleep(900);
    await clickCell(2, 0);
    await key("ArrowDown", ALT);
    await until(async () => (await motion()).active, "Ship", "Alt+Down goes to the cell below");
    assert.equal(await text(), original, "and moves nothing");
    await writeSettings();
    await sleep(900);
    await key("ArrowUp", ALT);
    await until(() => first(6), [head, line, write, ship, review, restRow], "with the default key it moves the row again");
    await undo("as one host Undo");
    done("KEY SETTINGS");
  }
  {
    // A table that is wider and longer than the window, without the host: it is only looked at.
    await run("win.__MLRT_TEST_SET_HOST_ISOLATION__(true); return JSON.stringify(true);");
    const columns = Array.from({ length: 40 }, (_, column) => column), cell = (row, column) => column === 0 ? `row ${row}` : column === 2 && row % 3 === 0 ? "a longer text that takes more than one line in its cell" : `${row}.${column}`;
    const big = [`| ${columns.map(column => `Column ${column}`).join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`,
      ...Array.from({ length: 120 }, (_, row) => `| ${columns.map(column => cell(row, column)).join(" | ")} |`)].join("\n");
    await run(`win.dispatchEvent(new win.MessageEvent('message', { data: { type: 'setDocument', text: ${JSON.stringify(`${big}\n\nend\n`)}, revision: 997001, debug: false } }));
      return JSON.stringify(true);`);
    const outside = (cell, revision) => run(`win.dispatchEvent(new win.MessageEvent('message', { data: { type: 'setDocument', text: view.state.doc.toString().replace(${JSON.stringify(cell)}, 'from outside'), revision: ${revision}, debug: false } })); return JSON.stringify(true);`);
    await until(() => run("return JSON.stringify(wrapper?.querySelectorAll('tr').length ?? 0);"), 121, "the long table is shown");
    await sleep(200);
    const place = () => run(`const scroll = wrapper.querySelector('.mlrt-table-scroll');
      return JSON.stringify({ top: view.scrollDOM.scrollTop, left: scroll.scrollLeft, over: scroll.scrollWidth - scroll.clientWidth, bottom: rect(view.scrollDOM).bottom, right: rect(scroll).right });`);
    const start = await place();
    assert.ok(start.over > 300, `the table is wider than the window: ${JSON.stringify(start)}`);
    const from = await handleAt("rows", 2);
    await mouse("mousePressed", from);
    for (const y of [from.y + 20, from.y + 80, start.bottom - 30, start.bottom - 6]) { await mouse("mouseMoved", { x: from.x, y }); await sleep(30); }
    await sleep(700);
    const scrolled = await place();
    assert.ok(scrolled.top > start.top + 200, "held at the edge of the window a row scrolls it");
    const seen = await run(`const lift = rect(wrapper.querySelector('.mlrt-table-drag-lift')), cell = rect(wrapper.querySelector('.mlrt-table-lifted'));
      return JSON.stringify({ lift: lift.top, cell: cell.top, bottom: lift.bottom });`);
    assert.ok(Math.abs(seen.lift - seen.cell) <= 1.5 && Math.abs(seen.lift - (start.bottom - 6)) < 60, `the row stays under the pointer: ${JSON.stringify(seen)}`);
    await shot("long-held", "window");
    const frames = await run(`return (async () => { const times = []; let last = win.performance.now();
      for (let n = 0; n < 40; n++) { await new Promise(next => win.requestAnimationFrame(next)); const now = win.performance.now(); times.push(now - last); last = now; }
      return JSON.stringify(times.sort((a, b) => a - b)); })();`);
    console.log("LONG TABLE FRAMES", JSON.stringify({ median: frames[20], worst: frames.at(-1) }));
    await mouse("mouseReleased", { x: from.x, y: start.bottom - 6 });
    await rest("the long table settles");
    const order = await run("return JSON.stringify([...wrapper.querySelectorAll('tbody tr')].map(row => row.querySelector('.mlrt-table-cell').innerText.trim()));");
    assert.ok(order.indexOf("row 1") > 10 && order.length === 120 && new Set(order).size === 120, "the row is where the view went, and every row is still there");
    await run("view.scrollDOM.scrollTop = 0; return JSON.stringify(true);");
    await sleep(200);
    // The table begins on the first line, so there is no room for the handle above it.
    const headerText = await run("const r = rect(wrapper.querySelectorAll('th.mlrt-table-cell')[0]); return JSON.stringify({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 + 2 });");
    await live.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...headerText, buttons: 0 });
    await sleep(180);
    assert.equal(await run("return JSON.stringify(wrapper.querySelector('.mlrt-table-col-indicator').dataset.state);"), "line", "in the header's text no handle is in the way");
    const column = await handleAt("columns", 0);
    assert.ok(column.y > 4, `the handle is in the window: ${JSON.stringify(column)}`);
    await shot("first-line-handle", "window");
    await mouse("mousePressed", column);
    for (const x of [column.x + 20, column.x + 90, start.right - 30, start.right - 8]) { await mouse("mouseMoved", { x, y: column.y }); await sleep(30); }
    await sleep(500);
    const aside = await place();
    assert.ok(aside.left > start.left + 60, `held at the side of a wide table a column scrolls it: ${JSON.stringify([start, aside])}`);
    const handle = await run(`const handle = rect(wrapper.querySelector('[data-dragging="true"]')), lift = rect(wrapper.querySelector('.mlrt-table-drag-lift'));
      return JSON.stringify([(handle.left + handle.right) / 2, (lift.left + lift.right) / 2]);`);
    assert.ok(Math.abs(handle[0] - handle[1]) < 2, `the handle stays on its column: ${handle}`);
    await shot("wide-held", "window");
    await key("Escape");
    await mouse("mouseReleased", { x: 5, y: 5 });
    await rest("the wide table settles");
    // With a part of the header scrolled away the handle is at the edge of the window.
    await run("wrapper.querySelector('.mlrt-table-scroll').scrollLeft = 0; view.scrollDOM.scrollTop = rect(wrapper.querySelector('th')).height * 0.4; return JSON.stringify(true);");
    await sleep(200);
    const cut = await run("const r = rect(wrapper.querySelectorAll('th.mlrt-table-cell')[0]), w = rect(view.scrollDOM); return JSON.stringify({ x: (r.left + r.right) / 2, y: w.top + 4, top: r.top - w.top });");
    assert.ok(cut.top < -4, `a part of the header is out of the window: ${cut.top}`);
    for (const x of [cut.x - 3, cut.x]) { await live.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y: cut.y, buttons: 0 }); await sleep(120); }
    assert.equal(await run("return JSON.stringify(wrapper.querySelector('.mlrt-table-col-indicator').dataset.state);"), "dots", "its handle stays out at the edge of the window");
    await shot("header-cut-handle", "window");
    await run("view.scrollDOM.scrollTop = 0; return JSON.stringify(true);");
    await sleep(200);
    done("LONG AND WIDE");

    await run("wrapper.querySelector('.mlrt-table-scroll').scrollLeft = 0; return JSON.stringify(true);");
    await drag("rows", 2, { y: 60 }, { drop: false, held: () => outside("| 3.3 |", 997002).then(() => sleep(120)) });
    await rest("a change from outside ends the drag");
    const changed = await text();
    await mouse("mouseReleased", { x: 5, y: 5 });
    await sleep(100);
    assert.ok((await text()) === changed && changed.includes("from outside"), "nothing is dropped into the changed table");
    const opener = await handleAt("rows", 2);
    await mouse("mousePressed", opener);
    await mouse("mouseReleased", opener);
    await outside("| 4.3 |", 997003);
    await sleep(120);
    const stale = await text();
    const open = await run("const item = wrapper.querySelector('[data-action=\"move-row-down\"]'); item?.click(); return JSON.stringify(Boolean(item));");
    await sleep(100);
    assert.equal(await text(), stale, `a menu from before the change moves nothing (it was ${open ? "still open" : "closed"})`);
    console.log("MENU AFTER A CHANGE FROM OUTSIDE", open ? "was still open and refused" : "was closed");
    // The same for the menu of a cell.
    await run(`const cell = wrapper.querySelectorAll('tr')[2].querySelectorAll('.mlrt-table-cell')[0], at = center(cell);
      cell.dispatchEvent(new win.MouseEvent('contextmenu', { clientX: at.x, clientY: at.y, button: 2, bubbles: true, cancelable: true })); return JSON.stringify(true);`);
    const insertRows = "[...wrapper.ownerDocument.querySelectorAll('[role=\"menuitem\"]')].find(item => item.textContent.includes('Insert copied rows below'))";
    await until(() => run(`return JSON.stringify(Boolean(${insertRows}));`), true, "the menu of the cell");
    await outside("| 5.3 |", 997004);
    await sleep(120);
    const later = await text();
    assert.ok(await run(`const item = ${insertRows}; item?.click(); return JSON.stringify(Boolean(item));`), "it is still open");
    await sleep(200);
    assert.equal(await text(), later, "a cell's menu from before the change inserts nothing");
    assert.ok(await run("return JSON.stringify([...wrapper.ownerDocument.querySelectorAll('[role=\"status\"], [role=\"alert\"]')].some(each => each.textContent.includes('menu was open')));"), "and says why");
    done("CHANGES FROM OUTSIDE");
  }
}
