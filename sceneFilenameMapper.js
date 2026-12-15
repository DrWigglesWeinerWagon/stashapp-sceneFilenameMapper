/*
 * Scene Filename Mapper
 * Version: 0.2.1
 *
 * Changelog
 *   0.2.1  Guard against the script being run twice (Stash can re-run plugin scripts).
 *   0.2.0  How-to regex help button, history of last 10 filename regexes,
 *          YYYY and YYYY-MM accepted as dates, tooltips on flag letters.
 *   0.1.0  Initial version.
 */
(function () {
  "use strict";

  // Stash can re-run plugin scripts while it polls tasks; running twice would stack page observers.
  if (window.__sceneFilenameMapperLoaded) return;
  window.__sceneFilenameMapperLoaded = true;

  const VERSION = "0.2.1";
  const BTN_ID = "sfm-open-button";
  const STORE_KEY = "sceneFilenameMapper.state.v1";
  const HISTORY_KEY = "sceneFilenameMapper.history.v1";
  const HISTORY_MAX = 10;
  // Accepts YYYY, YYYY-MM and YYYY-MM-DD (month 01-12, day 01-31)
  const DATE_RE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;

  // type: scalar (single text field), list (several values), entity (single, by name), custom
  const TARGETS = [
    { key: "title", label: "Title", type: "scalar" },
    { key: "code", label: "Studio Code", type: "scalar" },
    { key: "details", label: "Details", type: "scalar" },
    { key: "director", label: "Director", type: "scalar" },
    { key: "date", label: "Date (YYYY, YYYY-MM or YYYY-MM-DD)", type: "scalar" },
    { key: "urls", label: "URL(s)", type: "list" },
    { key: "studio", label: "Studio (by name)", type: "entity" },
    { key: "performers", label: "Performers (by name)", type: "list" },
    { key: "tags", label: "Tags (by name)", type: "list" },
    { key: "custom", label: "Custom field…", type: "custom" },
  ];
  const TARGET_BY_KEY = Object.fromEntries(TARGETS.map((t) => [t.key, t]));

  const MATCH_MODES = [
    { key: "stem", label: "Filename without extension" },
    { key: "basename", label: "Filename with extension" },
    { key: "path", label: "Full path" },
    { key: "folder", label: "Parent folder name" },
  ];

  const ENT = {
    studios: { find: "findStudios", list: "studios", alias: "aliases", create: "studioCreate", input: "StudioCreateInput", label: "Studio" },
    performers: { find: "findPerformers", list: "performers", alias: "alias_list", create: "performerCreate", input: "PerformerCreateInput", label: "Performers" },
    tags: { find: "findTags", list: "tags", alias: "aliases", create: "tagCreate", input: "TagCreateInput", label: "Tags" },
  };

  const baseURL = (() => {
    let b = document.querySelector("base")?.getAttribute("href") || "/";
    if (!b.endsWith("/")) b += "/";
    return b;
  })();

  async function gql(query, variables) {
    const res = await fetch(baseURL + "graphql", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json();
    if (json.errors && json.errors.length) {
      throw new Error(json.errors.map((e) => e.message).join("; "));
    }
    return json.data;
  }

  // ---------- tiny DOM helper ----------
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, "");
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const c of children.flat()) {
      if (c == null) continue;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return el;
  }

  const lc = (s) => String(s).toLowerCase();
  const uniq = (arr) => Array.from(new Set(arr));

  // ---------- page scraping ----------
  function onScenesList() {
    return /\/scenes\/?$/.test(location.pathname);
  }

  function getEntries() {
    const root = document.querySelector("#root") || document.body;
    const map = new Map();
    root.querySelectorAll('a[href*="/scenes/"]').forEach((a) => {
      if (a.closest("#sfm-overlay, #srr-overlay, nav, .navbar")) return;
      const m = (a.getAttribute("href") || "").match(/\/scenes\/(\d+)(?:[/?#]|$)/);
      if (!m) return;
      const id = parseInt(m[1], 10);
      const box = a.closest(".scene-card, .grid-card, .wall-item, tr");
      const selected = !!(box && box.querySelector('input[type="checkbox"]:checked'));
      const prev = map.get(id);
      map.set(id, selected || !!prev);
    });
    return map;
  }

  function getSceneIds(onlySelected) {
    return Array.from(getEntries().entries())
      .filter(([, sel]) => !onlySelected || sel)
      .map(([id]) => id);
  }

  // ---------- replacement templates ----------
  // Template syntax (used for the Source and for secondary "replace with"):
  //   $<name> named group, $1..$99 numbered group, $0 or $& whole match, $$ literal $
  //   \U upper-case until \E, \L lower-case until \E, \u / \l next character, \\ literal backslash
  function expand(tpl, ctx) {
    const { match, caps, groups, input, offset } = ctx;
    let out = "";
    let mode = null;
    let once = null;
    const emit = (text) => {
      for (const ch of text) {
        let c = ch;
        if (mode === "U") c = ch.toUpperCase();
        else if (mode === "L") c = ch.toLowerCase();
        if (once) {
          c = once === "u" ? ch.toUpperCase() : ch.toLowerCase();
          once = null;
        }
        out += c;
      }
    };

    for (let i = 0; i < tpl.length; ) {
      const c = tpl[i];
      if (c === "\\" && i + 1 < tpl.length) {
        const n = tpl[i + 1];
        if (n === "U" || n === "L") { mode = n; i += 2; continue; }
        if (n === "E") { mode = null; i += 2; continue; }
        if (n === "u" || n === "l") { once = n; i += 2; continue; }
        if (n === "\\") { emit("\\"); i += 2; continue; }
      } else if (c === "$" && i + 1 < tpl.length) {
        const n = tpl[i + 1];
        if (n === "$") { emit("$"); i += 2; continue; }
        if (n === "&") { emit(match); i += 2; continue; }
        if (n === "`") { emit(input.slice(0, offset)); i += 2; continue; }
        if (n === "'") { emit(input.slice(offset + match.length)); i += 2; continue; }
        const d = tpl.slice(i + 1).match(/^\d{1,2}/);
        if (d) {
          let num = d[0];
          if (num.length === 2 && parseInt(num, 10) > caps.length) num = num[0];
          const k = parseInt(num, 10);
          if (k === 0) { emit(match); i += 1 + num.length; continue; }
          if (k >= 1 && k <= caps.length) { emit(caps[k - 1] ?? ""); i += 1 + num.length; continue; }
        }
        const g = tpl.slice(i + 1).match(/^<([^>]+)>/);
        if (g) { emit((groups && groups[g[1]]) ?? ""); i += g[0].length + 1; continue; }
      }
      emit(c);
      i++;
    }
    return out;
  }

  function applyReplace(str, re, tpl) {
    return str.replace(re, (...args) => {
      let groups;
      if (args[args.length - 1] !== null && typeof args[args.length - 1] === "object") groups = args.pop();
      const input = args.pop();
      const offset = args.pop();
      return expand(tpl, { match: args[0], caps: args.slice(1), groups, input, offset });
    });
  }

  // ---------- scene helpers ----------
  function matchText(scene, mode) {
    const p = scene.files && scene.files[0] && scene.files[0].path;
    if (!p) return null;
    const parts = p.split(/[\\/]/);
    const base = parts.pop();
    if (mode === "path") return p;
    if (mode === "basename") return base;
    if (mode === "folder") return parts.pop() || "";
    return base.replace(/\.[^.]+$/, "");
  }

  function sceneLabel(s) {
    if (s.title) return s.title;
    const p = s.files && s.files[0] && s.files[0].path;
    if (p) return p.split(/[\\/]/).pop();
    return "Scene #" + s.id;
  }

  const SCENE_FIELDS =
    "id title code details director date urls studio { id name } performers { id name } tags { id name } files { path }";

  async function fetchScenes(ids) {
    const q = (extra) =>
      `query ($ids: [Int!]) { findScenes(scene_ids: $ids, filter: { per_page: -1 }) { scenes { ${SCENE_FIELDS} ${extra} } } }`;
    try {
      const d = await gql(q("custom_fields"), { ids });
      return { scenes: d.findScenes.scenes, customSupported: true };
    } catch (e) {
      if (!/custom_fields/i.test(e.message)) throw e;
      const d = await gql(q(""), { ids });
      return { scenes: d.findScenes.scenes, customSupported: false };
    }
  }

  // ---------- studio / performer / tag lookup ----------
  async function lookupName(type, name, cache) {
    const key = lc(name);
    if (cache[type].has(key)) return cache[type].get(key);
    const e = ENT[type];
    const data = await gql(
      `query ($q: String!) { ${e.find}(filter: { q: $q, per_page: 25 }) { ${e.list} { id name ${e.alias} } } }`,
      { q: name }
    );
    const list = data[e.find][e.list];
    const hit =
      list.find((x) => lc(x.name) === key) ||
      list.find((x) => (x[e.alias] || []).some((a) => lc(a) === key));
    const res = hit ? { id: hit.id, name: hit.name } : null;
    cache[type].set(key, res);
    return res;
  }

  async function ensureEntity(type, name, cache) {
    const found = await lookupName(type, name, cache);
    if (found) return found.id;
    const e = ENT[type];
    const data = await gql(`mutation ($input: ${e.input}!) { ${e.create}(input: $input) { id name } }`, { input: { name } });
    const created = data[e.create];
    cache[type].set(lc(name), { id: created.id, name: created.name });
    return created.id;
  }

  // ---------- saved state ----------
  function loadState() {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    } catch (e) {
      return null;
    }
  }
  function saveState(s) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(s));
    } catch (e) {
      /* ignore */
    }
  }

  // ---------- regex history (last 10 filename regexes used) ----------
  function loadHistory() {
    try {
      const v = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch (e) {
      return [];
    }
  }

  function pushHistory(p) {
    if (!p) return;
    const list = [p].concat(loadHistory().filter((x) => x !== p)).slice(0, HISTORY_MAX);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    } catch (e) {
      /* ignore */
    }
  }

  // ---------- flag tooltips ----------
  const FLAG_HELP = {
    i: "i – Ignore case: “a” also matches “A”.",
    u: "u – Unicode mode: enables \\p{L}-style classes (any letter, any language) and handles non-basic characters correctly.",
    s: "s – Dot matches newline: “.” also matches line breaks (rarely needed for filenames).",
  };

  // ---------- regex how-to popup ----------
  const REGEX_TOKENS = [
    [".", "any single character"],
    ["\\d  \\w  \\s", "a digit; a letter, digit or underscore; a whitespace character"],
    ["[abc]  [a-z]  [^abc]", "one of the listed characters; one in a range; anything except those"],
    ["*  +  ?  {2,4}", "0 or more; 1 or more; optional; between 2 and 4 times"],
    ["+?  *?", "lazy: match as little as possible (handy for titles)"],
    ["^  $", "start / end of the text"],
    ["a|b", "either a or b"],
    ["(…)", "capture group, numbered 1, 2, 3… from the left"],
    ["(?<name>…)", "named capture group; use it as $<name> in a mapping"],
    ["(?:…)", "group without capturing"],
    ["\\.  \\(  \\[  \\-", "put a backslash before a special character to match it literally"],
    ["\\p{L}", "any letter in any language (needs the u flag)"],
  ];

  const HOWTO_EXAMPLES = [
    {
      name: "[Studio] Title (YYYY-MM-DD)",
      sample: "[Acme] Some Title (2024-05-17)",
      pattern: "^\\[(?<studio>[^\\]]+)\\]\\s*(?<title>.+?)\\s*\\((?<date>\\d{4}-\\d{2}-\\d{2})\\)$",
      maps: "$<studio> → Studio, $<title> → Title, $<date> → Date",
    },
    {
      name: "Studio - Performers - Title",
      sample: "Acme - Jane Doe, John Roe - Some Title",
      pattern: "^(?<studio>[^-]+?)\\s+-\\s+(?<performers>[^-]+?)\\s+-\\s+(?<title>.+)$",
      maps: "$<studio> → Studio, $<performers> → Performers (split on commas), $<title> → Title",
    },
    {
      name: "studio.YYYY.MM.DD.title (dots)",
      sample: "acme.2024.05.17.some.title",
      pattern: "^(?<studio>[^.]+)\\.(?<y>\\d{4})\\.(?<m>\\d{2})\\.(?<d>\\d{2})\\.(?<title>.+)$",
      maps: "Source $<y>-$<m>-$<d> → Date. For the title, add a secondary find \\. with replacement (a space) and flag g",
    },
    {
      name: "Title (YYYY): year only",
      sample: "Some Title (2024)",
      pattern: "^(?<title>.+?)\\s*\\((?<year>\\d{4})\\)$",
      maps: "$<title> → Title, $<year> → Date (a year on its own is accepted)",
    },
    {
      name: "Code at the start",
      sample: "ABC-123 Some Title",
      pattern: "^(?<code>[A-Z]{2,5}-\\d{2,5})\\s+(?<title>.+)$",
      maps: "$<code> → Studio Code, $<title> → Title",
    },
  ];

  function openHelp(onUse) {
    if (document.getElementById("sfm-help-overlay")) return;
    const close = () => overlay.remove();

    const tokenTable = h(
      "table",
      { class: "sfm-help-table" },
      REGEX_TOKENS.map(([tok, desc]) => h("tr", {}, h("td", {}, h("code", {}, tok)), h("td", {}, desc)))
    );

    const examples = HOWTO_EXAMPLES.map((ex) =>
      h(
        "div",
        { class: "sfm-example" },
        h("div", { class: "sfm-example-head" }, h("strong", {}, ex.name), h("button", { class: "btn btn-secondary btn-sm", onclick: () => { onUse(ex.pattern); close(); } }, "Use this regex")),
        h("div", { class: "sfm-muted" }, "Matches: ", h("code", {}, ex.sample)),
        h("pre", { class: "sfm-code" }, ex.pattern),
        h("div", { class: "sfm-muted" }, "Mappings: " + ex.maps)
      )
    );

    const dialog = h(
      "div",
      { class: "sfm-dialog sfm-help-dialog", role: "dialog" },
      h("div", { class: "sfm-help-title" }, h("h4", {}, "How to build a filename regex"), h("button", { class: "btn btn-secondary btn-sm", onclick: close }, "Close")),
      h("h5", {}, "Step by step"),
      h(
        "ol",
        {},
        h("li", {}, "Look at a real filename (shown after “Match against”, by default without the extension)."),
        h("li", {}, "Write a pattern for the whole name, starting with ^ and ending with $ so it must match everything."),
        h("li", {}, "Wrap each part you want to keep in a named group, e.g. (?<title>.+?). Names are up to you."),
        h("li", {}, "In Mappings, point a Source such as $<title> at a Target field."),
        h("li", {}, "Click Preview. Use “Show unmatched” to see which filenames didn’t fit, then adjust the pattern.")
      ),
      h("h5", {}, "Building blocks"),
      tokenTable,
      h("h5", {}, "Examples"),
      examples,
      h(
        "h5",
        {},
        "Tips"
      ),
      h(
        "ul",
        {},
        h("li", {}, "Special characters like . ( ) [ ] - need a backslash to match literally."),
        h("li", {}, "Use .+? (lazy) for text before a fixed separator, and .+ for the last part."),
        h("li", {}, "Test on a single scene first by ticking just that scene."),
        h("li", {}, "Your last 10 regexes are kept in the “Recent regexes” list.")
      )
    );

    const overlay = h("div", { id: "sfm-help-overlay", onmousedown: (e) => e.target === overlay && close() }, dialog);
    document.body.appendChild(overlay);
  }

  // ---------- mapping rows ----------
  function createMappingRow(init, onRemove, onChange) {
    const source = h("input", { type: "text", class: "form-control", placeholder: "Source, e.g. $<title> or $<y>-$<m>-$<d>" });
    const target = h("select", { class: "form-control sfm-target" }, TARGETS.map((t) => h("option", { value: t.key }, t.label)));
    const custom = h("input", { type: "text", class: "form-control", placeholder: "Custom field name" });
    const split = h("input", { type: "text", class: "form-control", placeholder: "Split on (regex)" });
    const secFind = h("input", { type: "text", class: "form-control", placeholder: "Secondary find (regex, optional)" });
    const secRepl = h("input", { type: "text", class: "form-control", placeholder: "Replace with (empty deletes)" });
    const secFlags = h("input", {
      type: "text",
      class: "form-control sfm-flags",
      placeholder: "flags",
      title: "Flags: g = replace all matches, i = ignore case, m = ^ and $ match at each line, s = dot matches newline, u = Unicode",
    });

    const v0 = Object.assign(
      { source: "", target: "title", custom: "", split: "\\s*,\\s*", secFind: "", secRepl: "", secFlags: "g" },
      init || {}
    );
    source.value = v0.source;
    target.value = v0.target;
    custom.value = v0.custom;
    split.value = v0.split;
    secFind.value = v0.secFind;
    secRepl.value = v0.secRepl;
    secFlags.value = v0.secFlags;

    function sync() {
      const t = TARGET_BY_KEY[target.value];
      custom.style.display = t.type === "custom" ? "" : "none";
      split.style.display = t.type === "list" ? "" : "none";
    }
    sync();

    [source, target, custom, split, secFind, secRepl, secFlags].forEach((el) => {
      el.addEventListener("input", onChange);
      el.addEventListener("change", onChange);
    });
    target.addEventListener("change", sync);

    const row = {
      el: h(
        "div",
        { class: "sfm-map" },
        h(
          "div",
          { class: "sfm-map-main" },
          source,
          h("span", { class: "sfm-arrow" }, "→"),
          target,
          custom,
          split,
          h("button", { class: "btn btn-secondary btn-sm", title: "Remove mapping", onclick: () => onRemove(row) }, "✕")
        ),
        h("div", { class: "sfm-map-sec" }, h("span", { class: "sfm-muted" }, "Then replace"), secFind, secRepl, secFlags)
      ),
      get: () => ({
        source: source.value,
        target: target.value,
        custom: custom.value,
        split: split.value,
        secFind: secFind.value,
        secRepl: secRepl.value,
        secFlags: secFlags.value,
      }),
    };
    return row;
  }

  function compileMappings(rows) {
    if (!rows.length) throw new Error("Add at least one mapping.");
    return rows.map((r, i) => {
      const v = r.get();
      const n = i + 1;
      const t = TARGET_BY_KEY[v.target];
      if (!v.source) throw new Error(`Mapping ${n}: source is empty.`);
      if (t.type === "custom" && !v.custom.trim()) throw new Error(`Mapping ${n}: enter a custom field name.`);
      let secRe = null;
      if (v.secFind) {
        try {
          secRe = new RegExp(v.secFind, v.secFlags);
        } catch (e) {
          throw new Error(`Mapping ${n}: secondary regex is invalid: ${e.message}`);
        }
      }
      let splitRe = null;
      if (t.type === "list" && v.split) {
        try {
          splitRe = new RegExp(v.split);
        } catch (e) {
          throw new Error(`Mapping ${n}: split regex is invalid: ${e.message}`);
        }
      }
      return { source: v.source, target: t, customName: v.custom.trim(), secRe, secRepl: v.secRepl, splitRe };
    });
  }

  // ---------- core logic ----------
  function collectAssignments(m, compiled) {
    const a = { scalars: {}, urls: [], studio: null, performers: [], tags: [], custom: {} };
    for (const c of compiled) {
      let v = expand(c.source, { match: m[0], caps: m.slice(1), groups: m.groups, input: m.input, offset: m.index });
      if (c.secRe) v = applyReplace(v, c.secRe, c.secRepl);
      v = v.trim();
      if (!v) continue;
      const t = c.target;
      if (t.type === "scalar") a.scalars[t.key] = v;
      else if (t.type === "entity") a.studio = v;
      else if (t.type === "custom") a.custom[c.customName] = v;
      else {
        const parts = (c.splitRe ? v.split(c.splitRe) : [v]).map((s) => (s || "").trim()).filter(Boolean);
        a[t.key].push(...parts);
      }
    }
    return a;
  }

  function describe(scene, a, opts, cache) {
    const items = [];
    const only = opts.onlyEmpty;

    for (const [key, val] of Object.entries(a.scalars)) {
      const label = TARGET_BY_KEY[key].label;
      const before = scene[key] || "";
      if (only && before) continue;
      if (val === before) continue;
      if (key === "date" && !DATE_RE.test(val)) {
        items.push({ label: label + " (invalid, skipped)", before, after: val, ok: false });
        continue;
      }
      items.push({ label, before, after: val, ok: true, kind: "scalar", key, value: val });
    }

    if (a.urls.length) {
      const existing = scene.urls || [];
      const add = uniq(a.urls).filter((u) => !existing.includes(u));
      if (add.length) {
        items.push({
          label: "URL(s)",
          before: existing.join("\n"),
          after: existing.concat(add).join("\n"),
          ok: true,
          kind: "urls",
          add,
        });
      }
    }

    if (a.studio) {
      const res = cache.studios.get(lc(a.studio));
      const before = scene.studio ? scene.studio.name : "";
      const skip = (only && scene.studio) || (res && scene.studio && res.id === scene.studio.id);
      if (!skip) {
        if (!res && !opts.createMissing) {
          items.push({ label: "Studio (not found, skipped)", before, after: a.studio, ok: false });
        } else {
          items.push({ label: "Studio", before, after: a.studio + (res ? "" : " (new)"), ok: true, kind: "studio", name: a.studio });
        }
      }
    }

    for (const type of ["performers", "tags"]) {
      const names = uniq(a[type]);
      if (!names.length) continue;
      const existing = scene[type] || [];
      const adds = [];
      const missing = [];
      for (const n of names) {
        const res = cache[type].get(lc(n));
        if (res) {
          if (!existing.some((e) => e.id === res.id)) adds.push(n);
        } else if (opts.createMissing) adds.push(n);
        else missing.push(n);
      }
      const label = ENT[type].label;
      if (adds.length) {
        const names2 = existing.map((e) => e.name).concat(adds.map((n) => (cache[type].get(lc(n)) ? n : n + " (new)")));
        items.push({
          label,
          before: existing.map((e) => e.name).join(", "),
          after: names2.join(", "),
          ok: true,
          kind: "names",
          type,
          add: adds,
        });
      }
      if (missing.length) items.push({ label: label + " (not found, skipped)", before: "", after: missing.join(", "), ok: false });
    }

    for (const [name, val] of Object.entries(a.custom)) {
      const before = scene.custom_fields && scene.custom_fields[name] != null ? String(scene.custom_fields[name]) : "";
      if (only && before) continue;
      if (val === before) continue;
      items.push({ label: "Custom: " + name, before, after: val, ok: true, kind: "custom", name, value: val });
    }
    return items;
  }

  async function buildInput(scene, items, cache) {
    const input = { id: String(scene.id) };
    for (const it of items) {
      if (!it.ok) continue;
      if (it.kind === "scalar") input[it.key] = it.value;
      else if (it.kind === "urls") input.urls = (scene.urls || []).concat(it.add);
      else if (it.kind === "studio") {
        const id = await ensureEntity("studios", it.name, cache);
        if (id) input.studio_id = id;
      } else if (it.kind === "names") {
        const ids = (scene[it.type] || []).map((x) => x.id);
        for (const n of it.add) {
          const id = await ensureEntity(it.type, n, cache);
          if (id && !ids.includes(id)) ids.push(id);
        }
        input[it.type === "performers" ? "performer_ids" : "tag_ids"] = ids;
      } else if (it.kind === "custom") {
        if (!input.custom_fields) input.custom_fields = { partial: {} };
        input.custom_fields.partial[it.name] = it.value;
      }
    }
    return input;
  }

  // ---------- modal ----------
  function openModal() {
    if (document.getElementById("sfm-overlay")) return;

    const allCount = getSceneIds(false).length;
    const selCount = getSceneIds(true).length;
    const saved = loadState() || {};
    const cache = { studios: new Map(), performers: new Map(), tags: new Map() };
    let plan = [];
    let currentOpts = null;

    const matchSel = h("select", { class: "form-control" }, MATCH_MODES.map((m) => h("option", { value: m.key }, m.label)));
    matchSel.value = saved.matchMode || "stem";

    const pattern = h("input", {
      type: "text",
      class: "form-control",
      placeholder: "e.g. ^\\[(?<studio>[^\\]]+)\\]\\s*(?<title>.+?)\\s*\\((?<date>\\d{4}-\\d{2}-\\d{2})\\)$",
    });
    pattern.value = saved.pattern || "";

    const savedFlags = saved.flags || "i";
    const flagBoxes = ["i", "u", "s"].map((fl) => ({
      fl,
      input: h("input", { type: "checkbox", checked: savedFlags.includes(fl) }),
    }));

    const onlyEmpty = h("input", { type: "checkbox", checked: !!saved.onlyEmpty });
    const createMissing = h("input", { type: "checkbox", checked: !!saved.createMissing });
    const onlySel = h("input", { type: "checkbox", checked: selCount > 0 });

    const mappingsBox = h("div", { class: "sfm-maps" });
    const rows = [];

    function invalidate() {
      plan = [];
      applyBtn.disabled = true;
      applyBtn.textContent = "Apply";
    }

    function addRow(init) {
      const row = createMappingRow(
        init,
        (r) => {
          rows.splice(rows.indexOf(r), 1);
          r.el.remove();
          invalidate();
        },
        invalidate
      );
      rows.push(row);
      mappingsBox.appendChild(row.el);
      invalidate();
    }

    const status = h("div", { class: "sfm-status" });
    const preview = h("div", { class: "sfm-preview" });
    const applyBtn = h("button", { class: "btn btn-danger", disabled: true, onclick: doApply }, "Apply");
    const previewBtn = h("button", { class: "btn btn-primary", onclick: doPreview }, "Preview");

    function close() {
      overlay.remove();
    }

    function getFlags() {
      return flagBoxes.filter((b) => b.input.checked).map((b) => b.fl).join("");
    }

    function persist() {
      saveState({
        matchMode: matchSel.value,
        pattern: pattern.value,
        flags: getFlags(),
        onlyEmpty: onlyEmpty.checked,
        createMissing: createMissing.checked,
        mappings: rows.map((r) => r.get()),
      });
    }

    async function doPreview() {
      invalidate();
      preview.replaceChildren();
      status.textContent = "";
      persist();

      if (!pattern.value) return (status.textContent = "Enter a regular expression for the filename.");
      let re;
      let compiled;
      try {
        re = new RegExp(pattern.value, getFlags());
      } catch (e) {
        return (status.textContent = "Invalid filename regex: " + e.message);
      }
      pushHistory(pattern.value);
      refreshRecent();
      try {
        compiled = compileMappings(rows);
      } catch (e) {
        return (status.textContent = e.message);
      }

      const ids = getSceneIds(onlySel.checked && selCount > 0);
      if (!ids.length) return (status.textContent = "No scenes found on this page.");

      previewBtn.disabled = true;
      try {
        status.textContent = `Loading ${ids.length} scene(s)…`;
        const { scenes, customSupported } = await fetchScenes(ids);
        if (!customSupported && compiled.some((c) => c.target.type === "custom")) {
          throw new Error("This Stash version does not appear to support custom fields on scenes.");
        }

        const mode = matchSel.value;
        const matched = [];
        const unmatched = [];
        for (const s of scenes) {
          const text = matchText(s, mode);
          const m = text == null ? null : re.exec(text);
          if (!m) unmatched.push({ scene: s, text });
          else matched.push({ scene: s, text, assign: collectAssignments(m, compiled) });
        }

        // resolve names for studio / performers / tags
        const need = { studios: [], performers: [], tags: [] };
        matched.forEach(({ assign }) => {
          if (assign.studio) need.studios.push(assign.studio);
          need.performers.push(...assign.performers);
          need.tags.push(...assign.tags);
        });
        for (const type of Object.keys(need)) {
          const names = uniq(need[type]);
          for (let i = 0; i < names.length; i++) {
            status.textContent = `Looking up ${ENT[type].label.toLowerCase()} ${i + 1} / ${names.length}…`;
            await lookupName(type, names[i], cache);
          }
        }

        currentOpts = { onlyEmpty: onlyEmpty.checked, createMissing: createMissing.checked };
        plan = [];
        let nothing = 0;
        for (const { scene, text, assign } of matched) {
          const items = describe(scene, assign, currentOpts, cache);
          if (items.length) plan.push({ scene, text, items });
          else nothing++;
        }

        const applicable = plan.filter((p) => p.items.some((i) => i.ok));
        status.replaceChildren(
          `${applicable.length} of ${scenes.length} scene(s) would change. ` +
            `${unmatched.length} did not match the pattern` +
            (nothing ? `, ${nothing} matched with nothing to change` : "") +
            ".",
          unmatched.length
            ? h(
                "details",
                {},
                h("summary", {}, "Show unmatched"),
                h("pre", {}, unmatched.slice(0, 50).map((u) => (u.text == null ? sceneLabel(u.scene) + " (no file)" : u.text)).join("\n") + (unmatched.length > 50 ? "\n…" : ""))
              )
            : ""
        );
        renderPreview();
        applyBtn.disabled = applicable.length === 0;
        applyBtn.textContent = `Apply to ${applicable.length} scene(s)`;
      } catch (e) {
        status.textContent = "Error: " + e.message;
      } finally {
        previewBtn.disabled = false;
      }
    }

    function renderPreview() {
      preview.replaceChildren(
        ...plan.map((p) =>
          h(
            "div",
            { class: "sfm-change" },
            h("div", { class: "sfm-scene" }, sceneLabel(p.scene) + "  (#" + p.scene.id + ")"),
            h("div", { class: "sfm-muted sfm-src" }, p.text),
            p.items.map((it) =>
              h(
                "div",
                { class: "sfm-diff" + (it.ok ? "" : " sfm-skip") },
                h("span", { class: "sfm-field" }, it.label),
                h("pre", { class: "sfm-before" }, it.before || "(empty)"),
                h("pre", { class: "sfm-after" }, it.after)
              )
            )
          )
        )
      );
    }

    async function doApply() {
      const todo = plan.filter((p) => p.items.some((i) => i.ok));
      if (!todo.length) return;
      applyBtn.disabled = true;
      previewBtn.disabled = true;
      let done = 0;
      const failed = [];
      for (let i = 0; i < todo.length; i++) {
        const p = todo[i];
        status.textContent = `Updating ${i + 1} / ${todo.length}…`;
        try {
          const input = await buildInput(p.scene, p.items, cache);
          await gql(`mutation ($input: SceneUpdateInput!) { sceneUpdate(input: $input) { id } }`, { input });
          done++;
        } catch (e) {
          failed.push(`#${p.scene.id}: ${e.message}`);
        }
      }
      status.replaceChildren(
        `Updated ${done} scene(s)` + (failed.length ? `, ${failed.length} failed.` : ". "),
        failed.length ? h("pre", {}, failed.join("\n")) : "",
        h("button", { class: "btn btn-secondary btn-sm", onclick: () => location.reload() }, "Reload page")
      );
      plan = [];
      previewBtn.disabled = false;
      applyBtn.textContent = "Apply";
    }

    // restore mappings (or start with one)
    (saved.mappings && saved.mappings.length ? saved.mappings : [{ source: "$<title>", target: "title" }]).forEach((m) => addRow(m));

    [pattern, matchSel, onlyEmpty, createMissing, onlySel, ...flagBoxes.map((b) => b.input)].forEach((el) => {
      el.addEventListener("input", invalidate);
      el.addEventListener("change", invalidate);
    });

    const recentSel = h("select", {
      class: "form-control sfm-recent",
      title: "Last 10 filename regexes used",
      onchange: () => {
        const i = recentSel.value;
        if (i === "") return;
        const p = loadHistory()[parseInt(i, 10)];
        if (p != null) pattern.value = p;
        recentSel.value = "";
        invalidate();
      },
    });

    function refreshRecent() {
      const hist = loadHistory();
      recentSel.replaceChildren(
        h("option", { value: "" }, hist.length ? "Recent regexes…" : "No recent regexes"),
        ...hist.map((p, i) => h("option", { value: String(i), title: p }, p.length > 70 ? p.slice(0, 67) + "…" : p))
      );
    }
    refreshRecent();

    const helpBtn = h(
      "button",
      {
        class: "btn btn-secondary btn-sm",
        title: "Open a guide to building a regular expression",
        onclick: () =>
          openHelp((p) => {
            pattern.value = p;
            invalidate();
          }),
      },
      "How to build a regex"
    );

    const dialog = h(
      "div",
      { class: "sfm-dialog", role: "dialog" },
      h("h4", {}, "Filename → metadata mapper ", h("small", { class: "sfm-muted" }, "v" + VERSION)),
      h("p", { class: "sfm-muted" }, `${allCount} scene(s) loaded on this page` + (selCount ? `, ${selCount} selected.` : ".")),
      h("div", { class: "sfm-row" }, h("label", {}, "Match against"), matchSel),
      h(
        "div",
        { class: "sfm-row" },
        h("label", {}, "Filename regex (use named groups like (?<title>…) or numbered groups)"),
        h("div", { class: "sfm-pattern-row" }, pattern, recentSel)
      ),
      h(
        "div",
        { class: "sfm-row sfm-flags-row" },
        h(
          "div",
          {},
          h("strong", {}, "Flags"),
          flagBoxes.map((b) => h("label", { class: "sfm-inline sfm-tip", "data-tip": FLAG_HELP[b.fl] }, b.input, " " + b.fl))
        ),
        helpBtn
      ),
      h("div", { class: "sfm-row" }, h("strong", {}, "Mappings"), mappingsBox, h("button", { class: "btn btn-secondary btn-sm", onclick: () => addRow() }, "+ Add mapping")),
      h(
        "p",
        { class: "sfm-muted sfm-help" },
        "Source: $<name>, $1…$99, $0 (whole match); mix text freely, e.g. $<y>-$<m>-$<d>. ",
        "Case: \\U \\L \\E \\u \\l. The optional secondary regex runs on the source text before saving. ",
        "Lists (URLs, performers, tags) are split with the regex shown and added to existing values. ",
        "Dates may be YYYY, YYYY-MM or YYYY-MM-DD."
      ),
      h("div", { class: "sfm-row" }, h("label", { class: "sfm-inline" }, onlyEmpty, " Only fill empty fields (don’t overwrite existing values)")),
      h("div", { class: "sfm-row" }, h("label", { class: "sfm-inline" }, createMissing, " Create studios, performers and tags that don’t exist yet")),
      selCount > 0 ? h("div", { class: "sfm-row" }, h("label", { class: "sfm-inline" }, onlySel, ` Only the ${selCount} selected scene(s)`)) : "",
      h("div", { class: "sfm-buttons" }, previewBtn, applyBtn, h("button", { class: "btn btn-secondary", onclick: close }, "Close")),
      status,
      preview
    );

    const overlay = h("div", { id: "sfm-overlay", onmousedown: (e) => e.target === overlay && close() }, dialog);
    document.body.appendChild(overlay);
    pattern.focus();
  }

  // ---------- button injection ----------
  const ANCHORS = [
    // After the Regex Replace plugin's button, if installed
    { find: () => document.getElementById("srr-open-button"), position: "after" },
    // After SceneTagger's button, found by its label
    {
      find: () =>
        Array.from(document.querySelectorAll("button")).find(
          (b) => b.id !== BTN_ID && /^\s*Scene Tagger/.test(b.textContent || "")
        ),
      position: "after",
    },
    { selector: ".filtered-list-toolbar.btn-toolbar", position: "append" },
    { selector: ".filtered-list-toolbar", position: "append" },
    { selector: ".btn-toolbar", position: "append" },
  ];

  function findAnchor() {
    for (const a of ANCHORS) {
      const el = a.find ? a.find() : document.querySelector(a.selector);
      if (el) return { el, position: a.position };
    }
    return null;
  }

  function placeButton(btn, anchor) {
    const { el, position } = anchor;
    if (position === "before") {
      if (btn.nextElementSibling === el) return;
      el.parentElement.insertBefore(btn, el);
    } else if (position === "after") {
      if (btn.previousElementSibling === el) return;
      el.after(btn);
    } else {
      if (btn.parentElement === el && el.lastElementChild === btn) return;
      el.appendChild(btn);
    }
    btn.classList.remove("sfm-floating");
  }

  function ensureButton() {
    let btn = document.getElementById(BTN_ID);
    if (!onScenesList()) {
      if (btn) btn.remove();
      return;
    }
    if (!btn) {
      btn = h("button", { id: BTN_ID, class: "btn btn-secondary sfm-toolbar-btn", title: "Map filename parts to scene metadata (v" + VERSION + ")", onclick: openModal }, "Filename Mapper");
    }
    const anchor = findAnchor();
    if (anchor) {
      placeButton(btn, anchor);
    } else if (!btn.isConnected || !btn.classList.contains("sfm-floating")) {
      btn.classList.add("sfm-floating");
      document.body.appendChild(btn);
    }
  }

  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      ensureButton();
    });
  }).observe(document.body, { childList: true, subtree: true });

  ensureButton();
})();
