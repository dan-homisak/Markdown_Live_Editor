# Markdown Live Editor

Edit Markdown in VS Code the way you read it. Formatting syntax steps out of the way while you
read and comes back the moment your caret enters it, and tables become a small spreadsheet you
can type into, select and paste across. Your file stays plain Markdown the whole time.

![The live editor showing properties, formatted text, lists, tasks, callouts, a code block and a table](docs/images/live-preview.png)

- **Live preview.** Headings, emphasis, links, lists, tasks, quotes, callouts, code blocks and
  YAML properties render in place. Move the caret into any of them to edit the exact source.
- **Real table editing.** Click a cell and type. Move with Tab, Enter and the arrow keys, select
  ranges, insert and delete rows and columns, and copy to and from spreadsheets.
- **Find and replace.** `Ctrl+F` and `Ctrl+H` work as they do in VS Code, through text and
  table cells alike.
- **Multiple cursors.** `Ctrl+D`, `Ctrl+Shift+L`, `Alt+click` and the other multi-cursor
  commands of VS Code, for typing in many places at once.
- **Compare versions.** Pick an earlier save, a commit, a branch or another file from the title bar.
  Any Markdown comparison in VS Code is shown rendered, side by side or inline, with the colors,
  alignment and shortcuts of VS Code's own diff editor.
- **Note titles and dates.** After `[[`, your own title templates fill in a new note's name.
  After `@`, `@next friday` becomes a date. Both work in text and in table cells.
- **Spelling and grammar.** Underlines, with the corrections as the first rows of the right-click
  menu, on hover and at a double-clicked word, and a dictionary of your own. In text, callouts and
  table cells. Your text never leaves your computer.
- **Nothing proprietary.** Every edit is written straight to the `.md` file through VS Code's own
  document and Undo history. Switch back to the standard editor at any time.
- **Feels like VS Code.** Your font, theme, line numbers and selection colors carry over.

## Contents

- [Getting started](#getting-started)
- [Live preview](#live-preview)
- [Note titles](#note-titles)
- [Dates](#dates)
- [Tables](#tables)
- [Find and replace](#find-and-replace)
- [Multiple cursors](#multiple-cursors)
- [Copy and paste](#copy-and-paste)
- [Spelling and grammar](#spelling-and-grammar)
- [Comparing versions](#comparing-versions)
- [Settings](#settings)
- [Commands](#commands)
- [Limitations](#limitations)
- [Privacy and safety](#privacy-and-safety)
- [Building from source](#building-from-source)

## Getting started

Requires VS Code 1.101 or later.

1. Install the extension from a `.vsix` package: in the Extensions view choose
   **Install from VSIX…**, or run `code --install-extension <file>.vsix`. To build the package
   yourself, see [Building from source](#building-from-source).
2. Open a `.md` or `.markdown` file.
3. Select the eye icon in the editor title bar, or press `Ctrl+Alt+M` (`Cmd+Ctrl+M` on macOS).

The same button and shortcut switch back to VS Code's standard editor. Your scroll position and
caret travel with you. To change the shortcut, open **Keyboard Shortcuts** and search for
**Markdown Live Editor: Toggle Markdown Live Editor**.

**Spaces that vanish when you save** are removed by VS Code, not by this editor: **Format on Save**
with a formatter such as Prettier does it, and so does `files.trimTrailingWhitespace`. To keep them
in Markdown and go on formatting other files, add this to your `settings.json`:

```json
"[markdown]": {
  "editor.formatOnSave": false,
  "files.trimTrailingWhitespace": false
}
```

The sample documents in [`samples/`](samples/) are a quick way to try everything.

## Live preview

At rest the document reads as formatted text. Put the caret inside a construct, or select across
it, and its exact Markdown appears for editing; move away and it renders again. Nothing about
this changes the file: opening, scrolling, selecting and folding never mark a document as edited.

| Markdown | At rest | While editing |
| --- | --- | --- |
| Headings | Colored by level, at the editor's text size. `#` markers stay visible by default | Markers always editable; a setting hides them at rest |
| Bold, italic, strikethrough | Styled text, markers hidden | Markers shown for the construct under the caret |
| Inline code | Code styling, backticks hidden | Backticks shown |
| Links and wikilinks | The label only; `[[Note\|Alias]]` shows the alias | The full link source |
| Lists | Bullets or numbers with indent guides | Markers editable in place |
| Tasks | A checkbox; completed items are struck through | The `[ ]` or `[x]` source |
| Quotes | An inset guide for every nesting level | The `>` prefix on the active row |
| Callouts | Icon, title and tint; `+` and `-` make them foldable | The `> [!TYPE]` header |
| Fenced code | Highlighted code with the language shown in the corner | Both fence lines |
| YAML front matter | Syntax-colored properties in a frame | Edited in place as YAML |
| `[TOC]` | A linked list of the document's headings | The marker |
| Footnotes | Numbered references linked to their definitions | The `[^label]` source |
| Tables | A rendered, editable grid | See [Tables](#tables) |

Horizontal rules, escaped characters and character entities render as well. HTML and
embedded notes are shown as written. An image is not displayed: only its description shows, and its
source when the caret is in it. An image or a link without a description shows its source.

Line numbers are never part of a selection. A click on a line number puts the caret at the start
of that line, and a drag that starts there selects the document's text from that line on. Beside a
table, a click selects the row.

### Formatting a selection

Select text and type a formatting character. The selection is kept, so pressing the key again
extends the markers.

| Type | Result |
| --- | --- |
| `*` or `_` | Italic, then bold, then bold italic |
| `` ` `` | Inline code, then double backticks, then a fenced code block |
| `[` | `[text]()`, then `[[text]]` |
| `!` | `![text]()`; on a link or wikilink, turns it into an image or embed |
| `~`, `=`, `$`, `^` | Surrounds the text; repeat for `~~strikethrough~~` or `==highlight==` |
| `(`, `{`, `<`, `'`, `"` | Surrounds the text with the matching pair |

This works inside table cells too, where backticks stay inline. Highlight, math and superscript
markers are inserted as source; whether they render depends on the viewer you publish with.
Typing without a selection behaves as usual.

### Lists and tasks

- `Enter` continues a bullet, a numbered item or an unchecked task. On an empty item it outdents,
  or leaves the list at the top level.
- `Tab` and `Shift+Tab` (or `Ctrl+]` and `Ctrl+[`, `Cmd` on macOS) nest and unnest an item
  together with its children.
- `Backspace` at the start of an item's text outdents it, or removes the marker at the top level.
- `Home` goes to the start of the item's text first, then to the start of the line. Up and Down
  follow the rendered rows and keep the caret out of the indentation.
- Click a checkbox to toggle a task. That is one edit and one Undo step. From the keyboard, use
  **Toggle Task Checkbox at Caret**, or **Focus Task Checkbox at Caret** and then `Space`.
- A click beside a checkbox puts the caret at the start of the task's text. To edit the
  `- [x]` source, move the caret into it with the Left arrow.

Numbered lists display consecutive numbers starting from the first number in the source;
editing a number shows it as written.

### Links

Click a rendered link to open it. While the caret is inside a link you are editing it, so a
plain click keeps editing: use `Ctrl+click` (`Cmd+click` on macOS; `Alt+click` if
`editor.multiCursorModifier` is `ctrlCmd`), or run **Open Markdown Link at Caret**.

Web addresses and `mailto:` links open in your browser or mail client. File links, reference
links and wikilinks open in VS Code at the heading or `^block` they point to. A link to another
Markdown file opens it in the live editor. A link to a heading of the note you are in moves the
caret there.

Links in table cells open the same way. A click beside the link edits the cell, and
`Ctrl+click` (`Cmd+click` on macOS) selects the cell.

### Wikilinks

A wikilink reaches any note in the folder you have open in VS Code. That folder is the vault,
in Obsidian's terms.

| You write | It opens |
| --- | --- |
| `[[Note]]` | `Note.md`, wherever it is in the folder. Capital letters do not matter |
| `[[folder/Note]]` | The note at that path from the folder's root, or any note whose path ends that way |
| `[[./Note]]`, `[[../Note]]` | The note at that path from the current note's own folder |
| `[[/Note]]` | The note at the folder's root, and no other |
| `[[Note#Heading]]`, `[[Note#^block]]` | The note, at that heading or block |
| `[[#Heading]]` | That heading in the note you are in |
| `[[notes.txt]]` | Any other file, by its full name: only `.md` may be left out. A text file opens in the ordinary editor. An image or other binary file is found, so its link is not dimmed, but it does not open |

When several notes share a name, the one at the folder's root opens, then the one beside the
current note, then the one nearest the root. You are never asked to choose.

Type `[[`, in text or in a table cell, and the closing `]]` appears after the caret, with a list
of the folder's notes below it and your [title templates](#note-titles) above it. Keep typing to
narrow the list: a note matches by its name, by a folder in its path, or by one of its aliases.
Use Up and Down to move, `Enter` or a click to choose, `Escape` to close, `Ctrl+Space` to bring
the list back. The note is written with the shortest name that opens it, `[[Plan]]`, or
`[[projects/Plan]]` when another note shares the name, and the caret moves past `]]`. An alias
writes `[[Plan|Roadmap]]`; in a table cell, where a plain `|` would end the cell,
`[[Plan\|Roadmap]]`. Images, PDFs and other attachments are offered by their full name; other
files are not. Typing `]` steps over the closing brackets, and Backspace right after `[[` takes
the `]]` away again. The list looks like VS Code's own suggestions, in your color theme.

A wikilink to a note that does not exist is dimmed. Following it creates the empty note and
opens it: at the path the link gives, or beside the note you are in unless
`newNotes.folder` names another folder. Only `.md` files inside the workspace folder are created,
and never over a file that is there. The folder is searched for the name first, hidden files
included. A folder too large to list in full gets no new notes this way, and neither does a link
followed from a rendered comparison. A followed link opens in VS Code's preview tab, as a file
you click in the Explorer does.

Nothing is stored for this. The editor lists the file names in the folder when a document first
needs them, keeps them in memory, and lists them again after files are created or deleted. For
aliases and tags it reads the folder's notes the first time you ask for suggestions there, and
reads a note again when it is saved; a note larger than 2 MB is skipped. What it learns stays in
memory and is forgotten when the last live editor in the folder closes. It writes no index,
cache or settings file.
`node_modules` folders and anything `files.exclude` hides are left out. A folder with more than
50,000 files is listed only that far; a note beyond that is still found beside the current note,
and its link is not dimmed. In the first moment after a folder is opened, a link to a note that
is not beside the current one may answer that the folder is still being listed. A file opened
outside any folder finds its wikilinks beside itself, and none of them is dimmed.

### Code blocks

Code is colored with VS Code's own language grammars and your color theme, so a block looks the
way it does in the standard editor. Where those are unavailable, built-in grammars cover
JavaScript, TypeScript, JSON, shell, Python and YAML; other languages are shown as plain code.

The language name sits in the corner of each block. Hover over it, or focus it with the
keyboard, and it becomes **Copy**, which copies the code without its fences.

### Properties

YAML front matter at the top of a file is shown as colored source inside a frame.

- Type `---` on the first line to create a properties block.
- On an empty row, suggestions offer common keys such as `tags` and `aliases`. Use Up, Down and
  `Enter` to pick one, `Escape` to dismiss, `Ctrl+Space` to bring them back. Any name works: type
  it followed by `:`.
- In a `tags` list, and in `tags: a, b` or `tags: [a, b]`, suggestions offer the tags used in the
  folder's notes, in their properties or as `#tags` in their text, most used first and without
  the ones the note already has. On an empty item the list opens with nothing chosen, so `Enter`
  still ends the list: press Down to reach it. A tag typed out in full needs one `Enter`.
- `Enter` continues a list; an empty item ends it. `Tab` and `Shift+Tab` indent by two spaces.
- Invalid YAML, including duplicate keys, is underlined with an explanation on hover.
- When you leave the block after editing, valid YAML is tidied to two-space indentation with
  values, comments and quoting preserved, numbers and wikilinks included. A file is never reformatted just by opening it.

### Callouts

A quote that starts with `> [!NOTE]` becomes a callout. Types are matched without regard to
case and include `note`, `tip`, `important`, `warning` and `caution`, plus the usual aliases
such as `info`, `todo`, `success`, `question`, `danger` and `bug`. Text after the type becomes
the title. Add `+` or `-` after the brackets to make the callout foldable; folding changes only
what you see, never the file.

## Note titles

Title templates write the name of a new note for you, and leave the caret after it so that you
can go on typing. Define as many as you like in the setting `noteTitles.templates`: a name, and a
title with dynamic text. Two are there from the start, a timestamp and a date.

After `[[` they are listed above the caret, each with the title it writes in blue, and the notes
below it. Up goes from the first note to
the templates, Down comes back. `Enter` or a click inserts the title inside the link; type the
rest of the name, and `Enter` finishes the link. Nothing is created until you follow the link.

- **With a shortcut.** Give a template a key in `noteTitles.shortcuts`. It inserts the title in the
  link you are typing, or starts a new link with it anywhere else, table cells included. In a cell
  a [table shortcut](#settings) with the same key comes first.
- **From the Explorer.** Right-click a folder or a file and choose **New Note from Title
  Template...**. Pick a template, finish the name in the box and press `Enter`. The box says while
  you type if the name is taken or not allowed. In VS Code's Keyboard Shortcuts the command can be
  bound with a template's name as its argument.

| In a title | It writes |
| --- | --- |
| `{{date}}`, `{{date:YYYY-MM-DD}}` | Today, in the format of `dates.format` or in its own |
| `{{date(next monday):MMM D}}` | The day the words name |
| `{{time}}`, `{{time:HHmm}}` | The time |
| `{{title}}`, `{{folder}}`, `{{workspace}}` | The current note, its folder, the workspace folder |
| `{{heading}}` | The nearest heading above the caret |
| `{{property:status}}` | A property of the current note |
| `{{selection}}` | The selected text |
| `{{number}}`, `{{number:000}}` | The next number not in use after the same beginning, in the whole folder |
| `{{random}}`, `{{random:6}}` | Random letters and digits |

A value that is not there is left out. Characters that a link or a file name cannot hold are
replaced or left out. A template that counts notes is offered once the whole folder is listed.
VS Code cannot remove a default entry from a settings table; give it an empty title to hide it.

## Dates

Type `@` and a date in words, in text or in a table cell: `@tomorrow`, `@next friday`,
`@in 5 days`, `@3 weeks ago`, `@mid june`, `@end of march`, `@today at 5pm`, `@time:+15 minutes`.
A list shows each phrase and, in blue, the date it writes; `Enter` writes it. An `@` alone lists the
dates in `dates.suggestions`. Text that is not a date, such as `@anna` or a mail address, shows no list and
stays as it is, and so does everything in code.

A date is plain text. To have dates written as links to notes, turn on `dates.link`:

| You type | Written with links on | It opens |
| --- | --- | --- |
| `@today` | `[[2026-12-30]]` | The note of the day |
| `@now` | `[[2026-12-30 15-49\|2026-12-30 15:49]]` | A note of its own for that time. Its name has a `-`, because a file name cannot hold a `:` |
| `@now`, with `dates.timeNote` set to `day` | `[[2026-12-30\|2026-12-30 15:49]]` | The note of the day |

`Shift+Enter` then keeps your words as the link's text: `[[2026-12-31|tomorrow]]`.

**Pick a date…** at the end of the list, or the command **Insert Date from Picker...**, opens a
small calendar at the caret. Type a date in words or use the arrow keys and `Page Up` and `Page
Down`; `Enter` inserts it. The format and the link can be changed there for the dates you pick.

The **Parse Date in Selection** commands turn words that are already in the text into a wikilink,
a Markdown link or a plain date. Without a selection they take the word at the caret. **Open Daily
Note...** asks for a day in words and opens its note, creating it if needed.

Dates are read in English, and `5/3` is May 3. A weekday alone is the next one to come. The
section **Dates** of the [settings](#settings) changes the trigger, the formats, the first day of
the week, and how dates are linked.

## Tables

Click a cell to edit its Markdown. When you leave the cell it renders again, including emphasis,
code and links.

Columns size themselves to their text and follow it as you type. If that movement distracts,
set a [typing resize delay](#settings): the columns then keep their widths while you type, the
text wraps inside its cell, and the table resizes once you pause or move to another cell.

### Moving around

| Key | Action |
| --- | --- |
| `Tab` / `Shift+Tab` | Next or previous cell; `Tab` in the last cell adds a row |
| `Enter` | Down one row; leaves the table after the last row |
| `Shift+Enter` | Line break inside the cell |
| Arrow keys | Move through text; cross into the next cell at a cell's edge |
| `Home` / `End` | Start or end of the visible row of text; with cells selected, the first or last cell of the row |
| `F2` + arrow key | Jump straight to the neighboring cell (the key is [configurable](#settings)) |
| `Escape` | Select the current cell |

Wide tables scroll sideways on their own, with a trackpad, `Shift`+wheel or the scrollbar.

### Selecting

- With a cell selected, arrow keys, `Home` and `End` move the selection, and with `Shift` they extend it.
- Drag across cells, or `Shift`+click, to select a range.
- Click a row or column handle and choose **Select row** or **Select column**, or click a row's line
  number.
- `Ctrl`+click (`Cmd` on macOS) adds or removes cells, rows and columns from the selection.

### Rows, columns and tables

| Action | How |
| --- | --- |
| Insert a row below or above | `Ctrl+Enter`, `Ctrl+Shift+Enter` |
| Insert a column right or left | `Alt+Enter`, `Alt+Shift+Enter` |
| Clear the selected cells | `Backspace` |
| Clear, then remove, selected rows or columns | `Delete`, pressed again once they are empty |
| Move a row or column | Drag its handle; with whole rows or columns selected, all of them move together |
| Move the row with the caret, or the selected rows | `Alt+Up`, `Alt+Down` |
| Insert, select, move or delete a row or column from a menu | Click its handle |
| Align a column left, center or right | Click its handle |
| Sort the rows by a column, once | Click the column's handle |
| Duplicate a row, or insert copied rows below it | Click the row's handle; copied rows also from a cell's right-click menu |
| Clear or delete from a menu | Right-click a cell |
| Add a table | Type a header row such as <code>&#124; Name &#124; Date &#124;</code> and press `Enter`, use the command **Insert Table**, or right-click a line of text and choose **Insert table (2 × 2)** |
| Join two tables | Delete the blank line between two tables with the same number of columns |
| Remove a table | Right-click and choose **Delete table**; **Clear table** keeps its shape |

While you drag, the row or column follows the pointer and the others make room, so you see the
result before you let go. Near the edge of the window the document scrolls along. `Escape` puts
everything back. The header row stays where it is: rows are moved and sorted below it. A column
takes its alignment along. In a comparison that shows extra or hidden rows nothing is dragged; the
menu and the keys still move rows and columns of the file there.

Sorting writes the new order into the file once; it is not a view that stays sorted. A column of
numbers is sorted by value and a column of dates by date, anything else as text, and empty cells
go last. Rows that are equal keep their order.

`Backspace` never changes a table's shape. `Delete` on a partial range only clears it. Inserting
a row above the header makes a new blank header and turns the old one into the first body row.
When two tables are joined, the second table's header becomes an ordinary row. Tables with
different column counts are not joined; you are told the two counts instead.

**Undo** and **Redo** are in the editor title bar and on their usual shortcuts. They use
VS Code's own history for the file, so they work the same in both editors. The place that
changed is brought into view.

### Your document is protected

A document VS Code treats as read-only, by its file system, `files.readonlyInclude` or
`files.readonlyFromPermissions`, can be read, searched and copied from but not changed. A file
that only lacks write permission can be edited, and VS Code asks what to do when you save it. A
read-only state set for one session only is not visible to extensions, so it has no effect here.

Each table edit is checked against the document at the moment it is applied and must land
exactly on the cell or table it was made for. If the file changed underneath, for example from
another program, the edit is refused, the table reloads from the file, and a status message
says why. Text outside the table is never touched.

## Find and replace

`Ctrl+F` opens find and `Ctrl+H` opens find and replace (`Cmd+F` and `Cmd+Option+F` on
macOS). The widget works like the one in VS Code's standard editor: match case, whole word and
regular expressions, a count of the matches, and the selected text or the word at the caret as
the first query. It opens from a table cell as well as from text.

| Key | Action |
| --- | --- |
| `Enter`, `F3` | Next match |
| `Shift+Enter`, `Shift+F3` | Previous match |
| `Alt+C`, `Alt+W`, `Alt+R` | Match case, whole word, regular expression |
| `Enter` in the replace box | Replace the current match and move to the next |
| `Ctrl+Alt+Enter` | Replace all |
| `Escape` | Close, with the caret on the current match |

On macOS, `Cmd+G` and `Shift+Cmd+G` move between matches, `Cmd+Enter` replaces all, and the options are
`Option+Cmd+C`, `Option+Cmd+W` and `Option+Cmd+R`.

- **Find searches the Markdown itself.** Text inside hidden syntax, such as the address of a
  link, is found, and its source is revealed when it becomes the current match.
- **Tables are searched cell by cell**, as the text a cell shows while you edit it. Pipes, the
  row of dashes under the header and padding are not searched, and a match never spans two
  cells.
- **Replace all is one edit.** It covers text and table cells together, and one Undo takes it
  back. Text written into a cell is encoded as if you had typed it: a `|` becomes `&#124;` and
  a line break `<br>`, so a table always keeps its shape. The whole cell is written that way,
  as it is when you edit a cell by hand: elsewhere in a changed cell, `<br/>` becomes `<br>`,
  `&vert;` becomes `&#124;` and a non-breaking space becomes a space.
- With a regular expression, a replacement can use `$1` to `$99` for groups, `$&` for the whole
  match, `$$` for a dollar sign, and `\n`, `\t` and `\\` for a line break, a tab and a
  backslash.
- Up to 20,000 matches are counted; beyond that the count ends in `+`.
- `Ctrl+Z` and `Ctrl+Y` (`Cmd+Z` and `Shift+Cmd+Z` on macOS) in the find or the replace box undo and
  redo what you typed in that box. To undo a replacement, press `Ctrl+Z` in the text.
- Replace is unavailable in a read-only document.

**Find** and **Replace** are also in the Command Palette, where you can give them keys of your
own. Find in selection, preserve case and search history are not available.

## Multiple cursors

The multi-cursor commands of VS Code's standard editor work in text. Whatever you type, delete
or paste happens at every cursor, as one edit that one Undo takes back.

| Action | How |
| --- | --- |
| Select the word at the caret, then add its next occurrence | `Ctrl+D` |
| Select every occurrence of the selection, or of the find query while find is open | `Ctrl+Shift+L`, or `Alt+Enter` in the find box |
| Select every occurrence of the word at the caret | `Ctrl+F2` |
| Add a cursor above or below | `Ctrl+Alt+Up`, `Ctrl+Alt+Down` |
| Add a cursor with the mouse | `Alt+click` |
| Select a column | `Shift+Alt+drag` |
| Return to one cursor | `Escape` |

On macOS use `Cmd` where the table says `Ctrl`. On Linux a cursor above or below is
`Shift+Alt+Up` or `Shift+Alt+Down`. If `editor.multiCursorModifier` is `ctrlCmd`,
`Ctrl+click` (`Cmd+click`) adds a cursor and `Alt+click` opens a link, as in VS Code.

- A search for occurrences that starts from a caret matches the whole word with its case. One
  that starts from selected text matches any occurrence, unless Match Case or Whole Word is on
  in find.
- **Cursors live in text, not in tables.** A table cell is edited on its own. The occurrence
  commands leave out matches inside table cells and tell you how many there were; **Replace
  All** changes those too. A cursor added above or below steps over a table.
- Several selections are copied one to a line. Pasted text goes one line to each cursor when it
  has as many lines as there are cursors, and whole to every cursor otherwise. With several
  cursors, paste is plain text.
- List continuation and the other conveniences of a single caret wait until there is one
  cursor again; with several, `Enter` starts a plain new line at each.

Undoing the last cursor (`Ctrl+U`) is not available.

## Copy and paste

Copy and paste work across Markdown editors, spreadsheets and word processors. The right-click
menu offers every format; **Copy** and **Paste** on the keyboard use your defaults.

| Copy as | Use it for |
| --- | --- |
| Smart (default) | Spreadsheets: lists stay inside their cells |
| Rich | Word processors: nested lists stay real lists |
| Plain Text | Anywhere formatting is unwanted |
| Markdown | Other Markdown tools |

Paste is automatic by default. It prefers the editor's own lossless data, then rich content,
then Markdown, then plain text, and can be forced to one of them from the menu. Pasted text
keeps fill-in blanks such as `____` and identifiers such as `snake_case` as written.

A range pasted into one cell makes the table grow when it needs more rows or columns. With several
cells selected, the copied range must fit the selection exactly or repeat evenly in it; otherwise
nothing is pasted, and a message says so. To add the copied rows as new ones instead of writing over
cells, choose **Insert copied rows below**.

Rich content is converted to Markdown, with `#` headings and one space after a list marker.
Automatic paste takes the plain text unchanged instead in three cases, where converting would
only damage it:

- The text was copied in a code editor, VS Code's own included: the rich version is the same
  text with colors.
- The plain text is already Markdown and the rich version is a rendering of it, as Markdown
  editors and chat assistants copy. The plain text must contain all of the rendered text and
  write its headings, lists, tables, links and emphasis in Markdown syntax.
- The caret or the selection is in the text of a code block or of inline code.

With nothing selected, **Copy** and **Cut** on the keyboard take the whole line, and **Paste**
puts it back as a line above the one with the caret.

**Paste Rich** always converts, inside code too.

## Spelling and grammar

Misspelled words have a red wavy line and grammar mistakes a blue one, in your theme's colors. A
word is not marked while you are still typing it. There are four ways to a correction:

- **Right-click the word.** The corrections are the first rows of the menu, with the best one already
  chosen: `Enter` writes it, and the arrow keys go to the others. When there is no correction to
  offer, nothing is chosen.
- **Rest the pointer on it.** A small card shows what is wrong and the corrections to click.
- **Double-click it**, or select the marked word or phrase. The same card opens there. `Down`, `Up` and
  `Enter` choose, `Escape` closes it, and typing replaces the word as usual.
- **Press `Alt+F7`** to go to the next issue, from the text into tables and on.

A correction is one Undo step and changes only that word.

The same menu has three more rows for an issue:

- **Add to Dictionary** puts the word into `proofing.customWords` in your user settings, where you can
  edit the list. A workspace can have a list of its own, and both count. A word in lower case is also
  right with a capital, and a name such as `Brevika` only with it. For grammar the row is **Don't Check
  for This**, which turns that one rule off.
- **Ignore Once** leaves this one place alone, and **Ignore All** this word or phrase in the whole
  document. VS Code remembers both for the document; nothing is written into the file.

At the end of every right-click menu are the switches **Underline Spelling and Grammar** and
**Suggestions on Hover**. With the underlines off the text looks finished, and the corrections are still
in the menu and at a selected word.

Prose is checked wherever it stands: paragraphs, headings, lists, tasks, quotes, callouts with their
titles, open or folded, table cells, footnotes, the text of links and wikilinks, image descriptions,
text between HTML tags, and sentences in properties. Code, addresses, note names, tags, HTML tags and
comments are left alone, and so are words in capitals, with digits, or written like `fileName` or
`a/path`. Comparisons and files that cannot be edited are not checked.

The language is English, in the variety `proofing.dialect` names. The checking is done by
[Harper](https://writewithharper.com), which is part of the extension.

## Comparing versions

**Choose what to compare with** by the compare icon in the title bar, which every Markdown file has at
all times, or by the command **Compare with...**. One list has everything, and typing searches all of
it:

- **Last Save**, while the file has changes you have not saved, **Staged Changes**, **Last Commit**, and
  **Start of This Branch**: where the branch you are on left the one it was made from.
- Earlier saves of the file, as VS Code keeps them for its Timeline, with what made them.
- Commits that changed the file, all branches, on your computer and on the remote, and tags. Type a
  hash or something like `HEAD~3` for a commit that is not in the list.
- Another Markdown file.

The branch or the like you chose last stands first, so `Enter` takes it again. The file keeps its own
tab. In a comparison that is open the icon changes what it compares with, in the same tab.

A comparison can also be opened as you always do: from Source Control or the Timeline, with **Compare
Selected**, or from an extension such as GitLens. It opens rendered, with the original on the left
and the changed file on the right. The eye icon in the title bar, or `Ctrl+Alt+M` (`Cmd+Ctrl+M` on
macOS), switches to the raw comparison and back. One you switched to raw stays raw until you close it.
To have comparisons open raw, turn `diff.openAutomatically` off; the eye icon works either way.

- **Changed lines and characters** have the colors your theme gives VS Code's diff editor, and
  the `+` and `-` beside the line numbers. Lines that only one side has leave a hatched gap on the
  other, so matching lines stay at the same height while you scroll.
- **A change in hidden syntax shows that syntax.** When `**` became `__`, or only the address of a
  link changed, both sides show the source of that construct.
- **Tables are compared by row, column and cell.** A row that changed is colored and has its `+` or
  `-`, the cells that differ have a stronger color, and the characters that differ in them the
  strongest. An added or removed row leaves a hatched row on the other side, an added or removed
  column is colored as a whole, and matching rows have the same height on both sides. A row in which
  only the spacing between the pipes changed is colored with no cell marked.
- **`Alt+F5` and `Shift+Alt+F5`**, or the arrows in the title bar, go to the next and the previous
  change. The strip on the right marks every change in the document; click it to go there.
- **The right side is the file itself.** Edit it as in the live editor, with the same Undo and
  Save. The left side can be selected, copied and searched, not changed. When the right side is an
  earlier version, it cannot be changed either.
- **Bring changes over with the arrows** between the two sides. They appear while the pointer is
  there: each one puts the original's text back for the change beside it. Select something on the
  right first, and a single arrow brings over only that: words, lines, cells, or text in a cell. In a
  table, a row or a column that was added or removed comes over when it is selected as a whole.
  Each arrow is one Undo step.
- Drag the divider to give one side more room, and double-click it to make them equal again.
- **The inline view** shows one text, with the original's lines above the ones that replaced them. It
  comes by itself when the window is narrow. Choose **Inline**, **Side by Side** or **Automatic**
  under **Diff View** in the `…` menu of the title bar. A table shows its old rows in the table itself,
  above the new ones; when columns were added or removed, the old table stands above the new one.
  Removed lines can be selected and copied, old rows inside a table cannot.
- **Unchanged regions can be collapsed** with the map icon in the title bar. A bar says how many lines
  are left out and under which headings. Click its upper or lower edge to show 20 more lines, drag it
  to show as many as you like, or select its icon to show them all. A long table keeps its header and the
  rows around a change. Going to a hidden line, also with Find, shows it.

Some extensions keep a comparison open while they wait for you to accept or reject it, and so does
`git difftool`. Such a tab always opens raw and stays as it is. The eye icon opens the rendered
comparison in a second tab beside it. What you change there is part of the proposal; go back with
the eye icon to accept or reject it. The second tab closes with the first. Going back to raw with
unsaved changes also leaves the rendered tab open, because VS Code would ask you to save before
closing it.

The comparison follows VS Code's own `diffEditor.wordWrap`, `diffEditor.renderIndicators`,
`diffEditor.renderGutterMenu` (the arrows), `diffEditor.ignoreTrimWhitespace` and
`diffEditor.maxComputationTime`. As in VS Code, spaces at the start and the end of a line are not
compared unless `diffEditor.ignoreTrimWhitespace` is off. The commands for the inline view and for
unchanged regions change VS Code's settings for them, so raw and rendered comparisons always agree:
`diffEditor.renderSideBySide`, `diffEditor.useInlineViewWhenSpaceIsLimited` and
`diffEditor.hideUnchangedRegions.enabled`. The rest of `diffEditor.hideUnchangedRegions` and
`diffEditor.renderSideBySideInlineBreakpoint` are followed as well.

## Settings

Open VS Code's Settings and search for `Markdown Live Editor`: they stand under **Extensions**, in the
sections below. In `settings.json` every name starts with `markdownLiveRenderTables.`.

**Editor**

| Setting | Default | What it does |
| --- | --- | --- |
| `markdownRendering.enabled` | `true` | Live preview. Turn it off for plain source everywhere except tables, which stay editable |
| `markdownRendering.showHeadingMarkers` | `true` | Keep heading `#` markers visible. Turn it off to hide them until the caret is in the heading |
| `lineHighlight.enabled` | `false` | Highlight the line the caret is on, outside tables. A comparison follows `editor.renderLineHighlight` instead, as the stock diff does |
| `occurrenceHighlight.enabled` | `true` | Highlight other occurrences of the word at the caret or of the selected text, as VS Code does, with the same look in text and in table cells |
| `debug` | `false` | Write diagnostics to the **Markdown Live Editor** output channel |

**Dates**

| Setting | Default | What it does |
| --- | --- | --- |
| `dates.enabled` | `true` | List [dates](#dates) while you type one in words after the trigger |
| `dates.trigger` | `@` | The character that opens the list. Empty turns it off |
| `dates.format` | `YYYY-MM-DD` | How a date is written, in the tokens of Obsidian's date settings. Text in `[brackets]` is kept. With links on, also the name of the day's note |
| `dates.appendTime` | `true` | Write the time after the date when the words name one, as `@now` does |
| `dates.timeFormat` | `HH:mm` | How a time is written |
| `dates.separator` | a space | What stands between a date and its time |
| `dates.link` | `false` | Write dates as links to notes, `[[2026-12-30]]`. Off, they are plain text |
| `dates.timeNote` | `own` | With links on: `own` gives each date with a time a note of its own, `day` links it to the note of the day |
| `dates.timeNoteFormat` | `YYYY-MM-DD HH-mm` | With links on: the name of a time's own note |
| `dates.linkFolder` | empty | With links on: the folder the link names |
| `dates.linkAlias` | empty | With links on: the text a link to a day shows, for example `MMM D` |
| `dates.weekStart` | `sunday` | The first day of the week, for phrases such as `next week` and for the picker |
| `dates.suggestions` | six dates | What `@` alone lists |
| `dates.showDatePicker` | `true` | Offer **Pick a date…** at the end of the list |

**New Notes**

| Setting | Default | What it does |
| --- | --- | --- |
| `noteTitles.templates` | `Timestamp`, `Date` | [Titles for new notes](#note-titles), by name |
| `noteTitles.shortcuts` | none | A key for a template, by the template's name, for example `Ctrl+Alt+T` |
| `newNotes.folder` | empty | Where a note goes that a link names without a folder. Empty is beside the note you are in, `/` the workspace folder's root |
| `dailyNotes.folder` | empty | The folder of the notes **Open Daily Note** opens. Empty is the workspace folder's root |
| `dailyNotes.format` | `YYYY-MM-DD` | The name of a daily note. A `/` names a folder |

**Tables**

| Setting | Default | What it does |
| --- | --- | --- |
| `tableLayout.typingResizeDelay` | `0` | Milliseconds typing in a table cell must pause before the columns resize, up to `5000`. `0` resizes on every keystroke |
| `tableNavigation.modifierKey` | `F2` | Key held with an arrow to jump between cells, for example `Control`, `Ctrl+Space` or `KeyQ` |
| `tableShortcuts.insertRowBelow` | `Ctrl+Enter` | Each of these shortcuts takes modifiers plus a key, or an empty string to disable it |
| `tableShortcuts.insertRowAbove` | `Ctrl+Shift+Enter` | |
| `tableShortcuts.insertColumnRight` | `Alt+Enter` | |
| `tableShortcuts.insertColumnLeft` | `Alt+Shift+Enter` | |
| `tableShortcuts.moveRowUp` | `Alt+ArrowUp` | Moves the row with the caret, or the selected rows. A key that is also set for inserting or for `tableNavigation.modifierKey` keeps that meaning |
| `tableShortcuts.moveRowDown` | `Alt+ArrowDown` | |
| `tableShortcuts.moveColumnLeft` | empty | Moves the column with the caret, or the selected columns |
| `tableShortcuts.moveColumnRight` | empty | |

**Copy and Paste**

| Setting | Default | What it does |
| --- | --- | --- |
| `clipboard.defaultCopyMode` | `smart` | `smart`, `rich`, `plain` or `markdown` |
| `clipboard.defaultPasteMode` | `auto` | `auto`, `rich`, `plain` or `markdown` |

**Spelling and Grammar**

| Setting | Default | What it does |
| --- | --- | --- |
| `proofing.spelling` | `true` | Check spelling |
| `proofing.grammar` | `true` | Check grammar |
| `proofing.style` | `false` | Also give advice about style: Oxford commas, long sentences, wordy phrases, capitals in headings and rules that are often wrong |
| `proofing.underlines` | `true` | Show the wavy lines. Without them the corrections are still in the right-click menu and at a selected word |
| `proofing.suggestOnHover` | `true` | Show the card when the pointer rests on a marked word |
| `proofing.suggestOnSelection` | `true` | Show the card when a marked word or phrase is selected |
| `proofing.dialect` | `american` | `american`, `british`, `canadian`, `australian` or `indian` |
| `proofing.customWords` | `[]` | Words that are right although the dictionary does not have them |
| `proofing.disabledRules` | `[]` | Grammar rules that are not checked. Take one out to have it checked again |

**Comparisons**

| Setting | Default | What it does |
| --- | --- | --- |
| `diff.openAutomatically` | `true` | Show comparisons of Markdown files rendered when they open. Turn it off to have them open raw; the eye icon switches either way |

The editor also follows VS Code's own `editor.wordWrap`, `editor.roundedSelection`,
`editor.renderWhitespace`, `editor.multiCursorModifier` and font settings. A change to them, or
to their `[markdown]` values, applies to editors that are already open. The font's family, size
and weight are the ones VS Code gives every extension page, without `[markdown]` values.

## Commands

Available from the Command Palette under **Markdown Live Editor**.

| Command | Default shortcut |
| --- | --- |
| Toggle Markdown Live Editor | `Ctrl+Alt+M` (`Cmd+Ctrl+M` on macOS) |
| Toggle Task Checkbox at Caret | |
| Focus Task Checkbox at Caret | |
| Open Markdown Link at Caret | |
| Insert Table | |
| Insert Note Title... | |
| New Note from Title Template... | In the Explorer's context menu |
| Open Daily Note... | |
| Insert Date from Picker... | |
| Insert Current Date, Insert Current Time, Insert Current Date and Time | |
| Parse Date in Selection as Wikilink, as Markdown Link, as Plain Text | |
| Parse Time in Selection | |
| Find | `Ctrl+F` (`Cmd+F` on macOS) |
| Replace | `Ctrl+H` (`Cmd+Option+F` on macOS) |
| Undo, Redo | VS Code's own shortcuts |
| Go to Next Spelling or Grammar Issue | `Alt+F7` |
| Toggle Spelling and Grammar Underlines | |
| Compare with... | The compare icon in the title bar |
| Next Change, Previous Change | `Alt+F5`, `Shift+Alt+F5` in a rendered comparison |
| Toggle Inline View, Toggle Collapse Unchanged Regions | |
| Collapse All Unchanged Regions, Show All Unchanged Regions | |
| Show Debug Log | |

## Limitations

- HTML is shown as text, not rendered.
- Images and embedded notes are not displayed; their source stays editable.
- Math and diagrams are not rendered.
- It is an editor, not a vault: there is no graph and no backlinks panel, and renaming a note
  does not update the links to it. Suggestions after `[[` offer notes and their aliases, not a
  note's headings or blocks. A new note is empty: templates write titles, not contents.
- Titles and dates are offered in the live editor, not in VS Code's standard editor, and dates are
  read in English only.
- Spelling and grammar are checked in English only and in the live editor only, and nothing is corrected
  without being asked. The engine takes about 400 MB of memory while a live editor is open.
- A file can be open in one live editor at a time, and in one rendered comparison.
- `code --wait --diff` can stop waiting when its comparison is shown rendered. If a script uses it on
  Markdown files, turn `diff.openAutomatically` off.
- A rendered comparison cannot stage single changes; switch to the raw comparison for that. Links
  open from the changed file only.
- VS Code's screen-reader mode shows literal Markdown markers instead of hiding them. Behavior
  with a screen reader, and with input methods for languages such as Chinese and Japanese, has
  been tested only through automation, not with the real tools.

## Privacy and safety

- The editor makes no network requests and collects no telemetry.
- Spelling and grammar are checked on your computer, by an engine inside the extension that cannot reach
  the network. The words you add are in your settings, and ignored issues in VS Code's workspace storage.
- To suggest tags and aliases it reads the Markdown files in your workspace folder. What it reads
  stays in memory.
- For a rendered comparison, VS Code's workspace storage keeps the address and the title of the
  original, so that the tab survives a restart. It keeps no content, and it forgets closed
  comparisons when VS Code starts again.
- **Compare with...** reads VS Code's list of the file's earlier saves from your user data folder, and
  asks VS Code's Git extension for commits and branches. It changes neither, and remembers only the
  name of the branch or tag you chose last. In a remote window the saves are not listed.
- Documents are never executed: HTML is inert, code blocks only display, and images are not
  fetched.
- A new note is created only when you follow a link to it, name it from a template or open a day's
  note: an empty `.md` file inside your workspace folder, never over a file that is there.
- Links open through VS Code. Script, command and data links are refused.
- Pasted rich content is sanitized before it becomes Markdown.

## Building from source

```sh
npm ci
npm test
npm run package
```

`npm run package` writes `markdown-live-render-tables-latest.vsix`, ready to install. Project
documentation for contributors starts in [AGENTS.md](AGENTS.md): architecture, testing and the
design specification are under [`docs/`](docs/).

## License

[MIT](LICENSE). Bundled third-party software is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
