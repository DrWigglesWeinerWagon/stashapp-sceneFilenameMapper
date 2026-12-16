# Scene Filename Mapper

A [Stash](https://github.com/stashapp/stash) UI plugin that matches a regular expression against scene filenames and maps the captured text to scene metadata fields, including **custom fields**. Each mapping can post-process the captured text with a secondary regex before it is saved. Everything is previewed before it is written.

Version: **0.2.1**

Stash's built-in *Scene Filename Parser* only fills a fixed set of fields. This plugin lets you fill others (Studio Code, Director, Details, URLs, custom fields) and transform values on the way in.

## Features

- Adds a **Filename Mapper** button to the Scenes list toolbar (after the Regex Replace plugin's button if installed, otherwise after SceneTagger's, otherwise appended to the toolbar, with a floating button as a last resort).
- Works on the scenes currently loaded on the page, or only on the ticked scenes if any are selected.
- Match the regex against the filename without extension, the filename with extension, the full path, or the parent folder name.
- Named groups (`(?<title>…)`) and numbered groups.
- Any number of **mappings**, each with:
  - a **Source** template combining captured groups and literal text (`$<y>-$<m>-$<d>`),
  - a **Target** field,
  - an optional **secondary regex** (find, replace with, flags) applied to the source text before saving.
- Targets: Title, Studio Code, Details, Director, Date, URL(s), Studio, Performers, Tags, and any **custom field** (free-text name; created on first save).
- Studios, performers and tags are matched by name or alias (case-insensitive). Missing ones are skipped, or created if you tick the option.
- Dates may be `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Anything else is flagged and skipped.
- Preview shows, per scene, the matched text and a before/after diff, plus a list of filenames that did not match.
- Remembers your last pattern, mappings and options, and keeps the **last 10 filename regexes** in a *Recent regexes* dropdown.
- Built-in **How to build a regex** popup with a cheat sheet and ready-to-use example patterns.
- Hover tooltips on the flag letters.

## Requirements

- A recent Stash release with plugin UI support.
- The **URL(s)** target uses the scene `urls` list.
- The **Custom field** target needs a Stash version that supports custom fields on scenes. If it is not supported, the preview says so and writes nothing.
- Partial dates (`YYYY`, `YYYY-MM`) require a Stash version that stores them. If the server rejects a value, that scene is listed as failed after Apply and the rest are unaffected.
- A modern browser (named groups and lookbehind are used by the example patterns).

## Installation

1. Find your Stash config directory and its `plugins` folder (create it if needed). For Docker, this is inside the volume mounted as `/root/.stash` (or your configured config path).
2. Copy these three files into a folder such as `plugins/sceneFilenameMapper/`:
   - `sceneFilenameMapper.yml`
   - `sceneFilenameMapper.js`
   - `sceneFilenameMapper.css`
3. In Stash, go to **Settings → Plugins** and click **Reload Plugins**.
4. Hard-refresh the browser (Ctrl+Shift+R).

## Usage

1. Go to **Scenes** and (optionally) tick the scenes to process.
2. Click **Filename Mapper**.
3. Choose what to **Match against** and enter the **Filename regex**. Use the **How to build a regex** button for help, or **Recent regexes…** to reuse an earlier pattern.
4. Add one or more **mappings**: a Source template, a Target, and optionally a secondary regex.
5. Choose the options (see below) and click **Preview**.
6. Check the diff and the unmatched list, then click **Apply to N scene(s)**. Use **Reload page** afterwards to see the new values.

> There is no undo. Take a backup of your Stash database before processing many scenes.

### Source templates and replacement syntax

The same syntax is used in the Source field and in the secondary "Replace with" field.

| Token | Meaning |
| --- | --- |
| `$<name>` | Named capture group |
| `$1` … `$99` | Numbered capture group |
| `$0` or `$&` | Whole match |
| `$$` | A literal `$` |
| `\U` … `\E` | Upper-case until `\E` |
| `\L` … `\E` | Lower-case until `\E` |
| `\u` / `\l` | Upper-case / lower-case the next character |
| `\\` | A literal backslash |

### Secondary regex

If *Secondary find* is filled in, it is applied to the Source text with the given flags (for example `g` to replace every match) and the *Replace with* template before the value is saved. An empty replacement deletes the matches. Typical uses:

- turn dots or underscores into spaces: find `[._]`, replace with one space, flags `g`
- change a date format: find `(\d{2})\.(\d{2})\.(\d{4})`, replace `$3-$2-$1`
- Title Case a value: find `\p{L}[\p{L}\p{N}']*`, replace `\u\L$&`, flags `gu`

### Lists (URLs, performers, tags)

The text is split with the **Split on** regex (default `\s*,\s*`) and each item is **added** to the scene's existing values. Existing values are never removed.

### Options

| Option | Effect |
| --- | --- |
| Only fill empty fields | Never overwrite a value the scene already has (single-value fields, studio and custom fields). |
| Create studios, performers and tags that don't exist yet | Missing names are created at Apply time. Otherwise they are skipped and shown in the preview. |
| Only the N selected scene(s) | Shown when scenes are ticked; limits the run to those scenes. |

A mapping that produces an empty value is ignored, so it never blanks a field.

### Flags

The filename regex offers `i` (ignore case), `u` (Unicode mode, enables `\p{L}`) and `s` (dot matches newline). Hover over a flag for a reminder. Secondary regex flags are typed in directly (`g`, `i`, `m`, `s`, `u`).

## Worked example

Filename (without extension): `[Acme] Some Title (2024-05-17)`

Filename regex:

```
^\[(?<studio>[^\]]+)\]\s*(?<title>.+?)\s*\((?<date>\d{4}-\d{2}-\d{2})\)$
```

| Source | Target |
| --- | --- |
| `$<studio>` | Studio |
| `$<title>` | Title |
| `$<date>` | Date |

Result: studio *Acme*, title *Some Title*, date *2024-05-17*.

Dotted filenames such as `acme.2024.05.17.some.title`:

```
^(?<studio>[^.]+)\.(?<y>\d{4})\.(?<m>\d{2})\.(?<d>\d{2})\.(?<title>.+)$
```

| Source | Target | Secondary |
| --- | --- | --- |
| `$<studio>` | Studio | |
| `$<y>-$<m>-$<d>` | Date | |
| `$<title>` | Title | find `\.`, replace with one space, flags `g` |

More examples are built into the **How to build a regex** popup, each with a **Use this regex** button.

## Limitations

- Only the scenes **loaded on the current page** are processed.
- Only the **first file** of each scene is used for matching.
- The regex engine is the browser's (JavaScript), so Perl/PCRE-only features are not available.
- Saved patterns, mappings and the recent-regex list are kept in your browser's local storage, so they are per browser and not shared between devices.
- Changes are written with one `sceneUpdate` per scene, so large batches take a moment.
- The toolbar selectors can change between Stash releases. If the button floats at the bottom right, adjust the `ANCHORS` list at the top of the JS file.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Button does not appear | Reload plugins and hard-refresh. Check the browser console for errors. |
| Nothing matches | Open **Show unmatched** in the preview to see the exact text being matched, and check the **Match against** setting. |
| "Custom fields not supported" | Your Stash version does not expose custom fields on scenes. |
| Performers or tags skipped as "not found" | Tick the create option, or create them in Stash first. Names are matched exactly (case-insensitive) against names and aliases. |
| Date skipped as invalid | Dates must be `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Use a secondary regex to reformat. |

## Changelog

- **0.2.1**: Guard against the script being run twice.
- **0.2.0**: How-to regex popup, history of the last 10 filename regexes, `YYYY` and `YYYY-MM` accepted as dates, tooltips on flag letters.
- **0.1.0**: Initial version.

## License

Released under the MIT License.
