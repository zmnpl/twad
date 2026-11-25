// desktop ui of twad; talks to wailsui.Service through the wails runtime
import { Call, Events } from "/wails/runtime.js";

const SERVICE = "github.com/zmnpl/twad/wailsui.Service.";
const api = new Proxy({}, {
  get: (_, method) => (...args) => Call.ByName(SERVICE + method, ...args),
});

// helpers
//#######################################################################

// h creates an element; props starting with "on" become listeners
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") {
      for (const [sk, sv] of Object.entries(v)) el.style.setProperty(sk.replace(/[A-Z]/g, c => "-" + c.toLowerCase()), sv);
    }
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return el;
}

// color tags as used by the terminal uis, like [orange]; others stay as they are
const TAG_COLORS = new Set(["title", "secondary", "primary", "tertiary", "white", "orange", "red"]);
function tagged(text, color = "primary") {
  const nodes = [];
  let last = 0;
  for (const m of (text ?? "").matchAll(/\[([a-z]+)\]/g)) {
    if (!TAG_COLORS.has(m[1])) continue;
    if (m.index > last) nodes.push(h("span", { class: "c-" + color }, text.slice(last, m.index)));
    color = m[1];
    last = m.index + m[0].length;
  }
  if (last < (text ?? "").length) nodes.push(h("span", { class: "c-" + color }, text.slice(last)));
  return nodes;
}

const fmt = (s, ...args) => { let i = 0; return s.replace(/%v/g, () => args[i++]); };
const errText = e => e?.message ?? String(e);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
const typingIn = el => el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA");

// move returns the new cursor for navigation keys; null for other keys
function move(e, cursor, n, page = 10) {
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  let c;
  switch (e.key) {
    case "ArrowDown": case "j": c = cursor + 1; break;
    case "ArrowUp": case "k": c = cursor - 1; break;
    case "PageDown": c = cursor + page; break;
    case "PageUp": c = cursor - page; break;
    case "Home": case "g": c = 0; break;
    case "End": case "G": c = n - 1; break;
    default: return null;
  }
  return clamp(c, 0, Math.max(0, n - 1));
}

// state
//#######################################################################

const $ = id => document.getElementById(id);

const ui = {
  texts: null,
  dict: {},
  state: { Games: [] },
  details: null, // stats of the selected game
  cursor: 0,     // selected game
  focus: "games", // games, side1 or side2

  content: null, // replaces the overview (help, options, ...)
  detail: null,  // replaces the side panes (add/edit)
  side1: null,   // shown instead of the mod list
  side2: null,   // shown instead of the stats
  dialog: null,

  mods: { cursor: 0, edit: false },
  idgames: null, // kept between openings
};

const selectedGame = () => ui.state.Games[ui.cursor];

async function reload() {
  try {
    ui.state = await api.State();
  } catch (e) {
    showError("Loading games failed", errText(e));
  }
  ui.state.Games ??= [];
  selectedGameChanged();
}

// selectedGameChanged updates everything showing details of the selected game
async function selectedGameChanged() {
  ui.cursor = clamp(ui.cursor, 0, ui.state.Games.length - 1);
  const g = selectedGame();
  ui.mods.cursor = clamp(ui.mods.cursor, 0, (g?.Mods?.length ?? 1) - 1);
  render();

  const cursor = ui.cursor;
  ui.details = null;
  if (!g) return;
  try {
    const details = await api.Details(cursor);
    if (cursor === ui.cursor) {
      ui.details = details;
      render();
    }
  } catch { /* the game vanished meanwhile */ }
}

// reset brings the ui back into its default state
function reset() {
  ui.content = null;
  ui.detail = null;
  ui.side1 = null;
  ui.side2 = null;
  ui.focus = "games";
  ui.mods.edit = false;
  closeDialog();
  reload();
}

function focusedPanel() {
  if (ui.content) return ui.content;
  if (ui.detail) return ui.detail;
  if (ui.focus === "side1") return side1Panel();
  if (ui.focus === "side2" && ui.side2) return ui.side2;
  return null;
}

function side1Panel() { return ui.side1 ?? modsPanel; }
function side2Panel() { return ui.side2 ?? statsPanel; }

// rendering
//#######################################################################

// renderBox shows a panel in a box; panels give a title and a body.
// Panels with inputs keep their nodes (static), everything else is rebuilt.
function renderBox(box, panel, focused) {
  if (!box.firstChild) box.append(h("h2", { class: "box-title" }), h("div", { class: "scroll" }));
  const [title, scroll] = box.children;
  title.textContent = panel.title?.() ?? "";
  title.hidden = !title.textContent;
  box.classList.toggle("focused", !!focused);
  box.classList.toggle("warn", !!panel.warn);

  if (box._panel !== panel) {
    box._panel = panel;
    scroll.scrollTop = 0;
    scroll.replaceChildren(...[panel.body()].flat().filter(Boolean));
  } else if (!panel.static) {
    scroll.replaceChildren(...[panel.body()].flat().filter(Boolean));
  }
  panel.refresh?.();
  scroll.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
}

function render() {
  if (!ui.texts) return;
  const st = ui.state;
  $("app").classList.toggle("small-header", st.HideHeader);

  const content = $("content");
  content.hidden = !ui.content;
  $("overview").hidden = !!ui.content;
  if (ui.content) {
    renderBox(content, ui.content, false);
    renderKeymap();
    return;
  }
  content._panel = null;

  // command preview
  const g = selectedGame();
  $("preview").replaceChildren(h("span", { class: "c-secondary" }, ui.texts.Preview + " "), ...tagged(g?.Command ?? ""));

  // games table
  const games = $("games");
  games.style.width = clamp(st.GameListRelativeWidth || 40, 1, 100) + "%";
  games.classList.toggle("focused", focusedPanel() === null);
  renderGames(games.querySelector("table"));
  games.querySelector(".sel")?.scrollIntoView({ block: "nearest" });

  // detail panes
  const detail = $("detail");
  detail.hidden = st.GameListRelativeWidth >= 100;
  detail.classList.toggle("form", !!ui.detail);
  $("side1").hidden = $("side2").hidden = !!ui.detail;
  let editor = $("editor");
  if (ui.detail) {
    if (!editor) detail.append(editor = h("section", { id: "editor", class: "box" }));
    editor.hidden = false;
    renderBox(editor, ui.detail, true);
  } else {
    if (editor) { editor.hidden = true; editor._panel = null; }
    renderBox($("side1"), side1Panel(), focusedPanel() === side1Panel());
    renderBox($("side2"), side2Panel(), ui.side2 !== null && focusedPanel() === ui.side2);
  }

  renderKeymap();
}

function renderGames(table) {
  const d = ui.dict;
  const head = h("tr", {}, ...[d.GameTableHeaderRating, d.GameTableHeaderName, d.GameTableHeaderSourcePort, d.GameTableHeaderIwad].map(t => h("th", {}, t)));
  const rows = ui.state.Games.map((g, i) => h("tr", {
    class: "row" + (i === ui.cursor ? " sel" : ""),
    onmousedown: () => selectGame(i),
    ondblclick: () => runGame(),
  },
    h("td", { class: "rating" }, g.Rating),
    h("td", { class: "name", title: g.Name }, g.Name),
    h("td", { class: "port" }, g.Port),
    h("td", { class: "iwad" }, g.Iwad),
  ));
  table.replaceChildren(h("thead", {}, head), h("tbody", {}, rows));
}

function selectGame(i) {
  if (ui.detail) return;
  ui.focus = "games";
  ui.mods.edit = false;
  if (i !== ui.cursor) {
    ui.cursor = i;
    ui.side1 = null;
    if (ui.side2 !== licensePanel) ui.side2 = null;
    selectedGameChanged();
    return;
  }
  render();
}

function renderKeymap() {
  const keys = keyGroups.flatMap(g => g.bindings).filter(b => b.footer).slice(0, 12);
  $("keymap").replaceChildren(...keys.map(b => h("button", {
    class: "key", tabindex: -1, title: b.desc,
    onmousedown: e => e.preventDefault(),
    onclick: () => trigger(b),
  }, h("b", {}, b.label), " " + b.desc)));
}

function setStatus(text) {
  $("status").textContent = text ? " " + text : "";
}

// key bindings
//#######################################################################

// bindings with an action can be triggered by key or by clicking them in the keymap
const keyGroups = [
  { title: "Basic Navigation", bindings: [
    { label: "Arrows (or jk)", desc: "Navigate" },
    { label: "TAB", desc: "Switch Focus", keys: ["Tab"], game: focusMods },
    { label: "ENTER", desc: "Confirm" },
    { label: "F1", desc: "Help/Keymap", footer: true, keys: ["F1"], run: showHelp },
    { label: "F2", desc: "IDGames Browser", keys: ["F2"], run: showIdgames },
    { label: "F3", desc: "Import Archive", keys: ["F3"], run: showZipSelect },
  ]},
  { title: "General Functions", bindings: [
    { label: "ESC", desc: "Reset UI", footer: true, run: reset },
    { label: "q", desc: "Quit", footer: true, run: () => api.Quit() },
    { label: "c", desc: "Credits/License", keys: ["c"], run: toggleLicense },
    { label: "o", desc: "Options", footer: true, keys: ["o"], run: showOptions },
    { label: "s", desc: "Sort Games Alphabetically", keys: ["s"], run: sortGames },
  ]},
  { title: "Launch Selected Game", bindings: [
    { label: "ENTER", desc: "Run Game", footer: true, keys: ["Enter"], game: runGame },
    { label: "F9", desc: "Run Last Savegame", footer: true, keys: ["F9"], game: quickload },
    { label: "w", desc: "Warp (+Record)", footer: true, keys: ["w"], game: showWarp },
  ]},
  { title: "Selected Game Details", bindings: [
    { label: "d", desc: "Demos", footer: true, keys: ["d"], game: showDemos },
    { label: "z", desc: "Savegames", footer: true, keys: ["z"], game: showSavegames },
    { label: "u", desc: "Visit Url", keys: ["u"], game: visitUrl },
  ]},
  { title: "Add/Edit Game", bindings: [
    { label: "e", desc: "Edit Game", keys: ["e"], game: editGame },
    { label: "m", desc: "Add Mod To Game", footer: true, keys: ["m"], game: showModTree },
    { label: "n", desc: "New Game", footer: true, keys: ["n"], run: newGame },
    { label: "DEL", desc: "Remove Game", footer: true, keys: ["Delete"], game: removeGame },
    { label: "+/-", desc: "Rate Game", keys: ["+"], game: () => rateGame(1) },
    { keys: ["-"], game: () => rateGame(-1) },
  ]},
];

// trigger runs a binding; actions on the selected game are skipped, when there is none
function trigger(b) {
  if (b.run) { b.run(); return true; }
  if (b.game) {
    if (selectedGame()) {
      // from the keymap, act on the games table
      if (focusedPanel() !== null && !ui.content && !ui.detail) ui.focus = "games";
      b.game();
    }
    return true;
  }
  return false;
}

function gamesKey(e) {
  const c = move(e, ui.cursor, ui.state.Games.length, 15);
  if (c !== null) {
    if (c !== ui.cursor) {
      ui.cursor = c;
      // demos, savegames and the mod tree belong to the game
      if (ui.side1) ui.side1 = null;
      if (ui.side2 !== licensePanel) ui.side2 = null;
      selectedGameChanged();
    }
    return true;
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return false;
  for (const g of keyGroups) {
    for (const b of g.bindings) {
      if (b.keys?.includes(e.key)) return trigger(b);
    }
  }
  return false;
}

document.addEventListener("keydown", e => {
  if (!ui.texts) return;
  if (e.key === "Escape") {
    e.preventDefault();
    if (ui.dialog) closeDialog();
    else reset();
    return;
  }
  // dialogs handle their keys themselves
  if (ui.dialog) return;

  const typing = typingIn(e.target);
  const p = focusedPanel();
  if (p) {
    if (p.key?.(e, typing)) e.preventDefault();
    return;
  }
  if (typing) return;
  if (e.key === "q" && !e.ctrlKey && !e.altKey && !e.metaKey) {
    api.Quit();
    return;
  }
  if (gamesKey(e)) e.preventDefault();
});

// keys which work in every panel, that doesn't take text
function generalKey(e) {
  if (e.key === "q" && !e.ctrlKey && !e.altKey && !e.metaKey) {
    api.Quit();
    return true;
  }
  return false;
}

// actions
//#######################################################################

async function call(title, f) {
  try {
    return await f();
  } catch (e) {
    showError(title, errText(e));
    return undefined;
  }
}

async function runGame() { await call("Starting game failed", () => api.Run(ui.cursor)); }
async function quickload() { await call("Starting game failed", () => api.Quickload(ui.cursor)); }

async function sortGames() {
  await call("Sorting failed", () => api.SortGames());
  reload();
}

async function rateGame(increment) {
  await call("Rating failed", () => api.Rate(ui.cursor, increment));
  reload();
}

function visitUrl() {
  if (selectedGame()?.Link) api.VisitURL(ui.cursor);
}

function removeGame() {
  const i = ui.cursor;
  const g = selectedGame();
  confirm(fmt(ui.dict.DeleteGameQuestion, g.Name), async () => {
    await call("Removing game failed", () => api.RemoveGame(i));
    reload();
  });
}

// confirm asks first; unless the user doesn't want to be warned
function confirm(title, onOk) {
  if (ui.state.DeleteWithoutWarning) {
    onOk();
    return;
  }
  showConfirm(title, onOk);
}

function focusMods() {
  if (selectedGame()?.Mods?.length) {
    ui.side1 = null;
    ui.focus = "side1";
    render();
  }
}

function toggleLicense() {
  if (ui.side2 === licensePanel) {
    reset();
    return;
  }
  ui.content = null;
  ui.side2 = licensePanel;
  ui.focus = "side2";
  render();
}

function showHelp() {
  reset();
  ui.content = helpPanel;
  render();
}

function showOptions() {
  ui.content = newOptionsPanel();
  render();
}

function newGame() {
  ui.content = null;
  ui.detail = newGamePanel(-1);
  render();
}

function editGame() {
  ui.detail = newGamePanel(ui.cursor);
  render();
}

async function showDemos() {
  const i = ui.cursor;
  const demos = await call("Loading demos failed", () => api.Demos(i));
  if (!demos?.length) {
    setStatus("No demos for " + selectedGame().Name);
    return;
  }
  ui.side1 = newDemosPanel(i, demos);
  ui.focus = "side1";
  render();
}

async function showSavegames() {
  const saves = await call("Loading savegames failed", () => api.Savegames(ui.cursor));
  if (!saves?.length) {
    setStatus("No savegames for " + selectedGame().Name);
    return;
  }
  ui.side1 = newSavesPanel(saves);
  ui.side2 = newLevelsPanel(saves[0]);
  ui.focus = "side1";
  render();
}

async function showModTree() {
  const i = ui.cursor;
  let root;
  try {
    root = await api.ModRoot();
  } catch (e) {
    showError(ui.dict.ModTreeErrWadDir, errText(e));
    return;
  }
  ui.side1 = null;
  ui.side2 = await newTreePanel(root, async path => {
    await call("Adding mod failed", () => api.AddMod(i, path));
    ui.side2 = null;
    ui.focus = "games";
    reload();
  });
  ui.focus = "side2";
  render();
}

// F3 picks an archive with the file dialog, then asks how to import it
async function showZipSelect() {
  const path = await call(ui.dict.ZipSelectTitle, () => api.PickArchive());
  if (path) showZipImport(path, "");
}

// panels of the overview
//#######################################################################

const modsPanel = {
  title: () => ui.dict.OverviewMods,
  body() {
    const g = selectedGame();
    const mods = g?.Mods ?? [];
    const focused = focusedPanel() === modsPanel;
    if (!mods.length) return h("div", { class: "empty" }, g ? "No mods yet; m adds one" : "");
    return [
      h("div", { class: "list" }, mods.map((m, i) => h("div", {
        class: "item" + (focused && i === ui.mods.cursor ? " sel" : "") + (ui.mods.edit && i === ui.mods.cursor ? " edit" : "") + (m.Ok ? "" : " warn"),
        title: m.Ok ? "" : "file not found",
        onmousedown: () => { ui.focus = "side1"; ui.side1 = null; ui.mods.cursor = i; render(); },
      }, h("div", { class: "main" }, m.Name), h("div", { class: "sub" }, m.Dir)))),
      focused ? h("div", { class: "hint" }, ui.mods.edit ? "ENTER done, arrows move the mod" : "ENTER reorder, DEL remove, m add") : null,
    ];
  },
  key(e, typing) {
    if (typing) return false;
    const g = selectedGame();
    const mods = g?.Mods ?? [];
    switch (e.key) {
      case "Tab":
        modsEditOff();
        ui.focus = "games";
        render();
        return true;
      case "Enter":
        if (ui.mods.edit) modsEditOff();
        else if (mods.length) ui.mods.edit = true;
        render();
        return true;
      case "Delete": {
        // when in edit mode, this is only confusing
        if (ui.mods.edit || !mods.length) return true;
        const gi = ui.cursor, mi = ui.mods.cursor;
        confirm(fmt(ui.dict.DeleteModQuestion, mods[mi].Name, g.Name), async () => {
          await call("Removing mod failed", () => api.RemoveMod(gi, mi));
          reload();
        });
        return true;
      }
      case "m":
        showModTree();
        return true;
    }
    const last = ui.mods.cursor;
    const c = move(e, last, mods.length);
    if (c === null) return generalKey(e);
    ui.mods.cursor = c;
    if (ui.mods.edit && c !== last) {
      // switch mod positions; the list gets reloaded after editing
      [mods[last], mods[c]] = [mods[c], mods[last]];
      call("Moving mod failed", () => api.MoveMod(ui.cursor, last, c));
    }
    render();
    return true;
  },
};

function modsEditOff() {
  if (ui.mods.edit) {
    ui.mods.edit = false;
    reload();
  }
}

const statsPanel = {
  title: () => "Stats",
  body() {
    const d = ui.details;
    if (!selectedGame() || !d) return [];
    const kv = list => h("div", { class: "kv" }, (list ?? []).flatMap(({ Key, Value }) =>
      [h("div", { class: "k" }, Key), h("div", { class: "v", title: Value }, Value || "-")]));
    return [
      h("div", { class: "section" }, "Overall"),
      kv(d.Overall),
      h("div", { class: "section" }, "Latest Savegame"),
      kv([{ Key: "# Maps", Value: String(d.Maps) }]),
      progress(d.Latest),
      h("div", { class: "section" }, "Pickups"),
      d.Pickups?.length ? kv(d.Pickups) : h("div", { class: "empty" }, "-"),
    ];
  },
};

// progress shows kills, items and secrets as bars
function progress(p) {
  const bar = (label, n, total) => {
    const pct = total > 0 ? Math.round(n / total * 100) : 0;
    return h("div", { class: "stat" },
      h("span", { class: "k" }, label),
      h("div", { class: "bar" + (total > 0 && n >= total ? " full" : "") }, h("div", { style: { width: pct + "%" } })),
      h("span", { class: "n" }, `${n}/${total}`));
  };
  return h("div", {}, bar("Kills", p.Kills, p.TotalKills), bar("Items", p.Items, p.TotalItems), bar("Secrets", p.Secrets, p.TotalSecrets));
}

function newDemosPanel(gameIndex, demos) {
  let cursor = 0;
  const p = {
    title: () => ui.dict.DemosHeader,
    body() {
      const focused = focusedPanel() === p;
      return [
        h("div", { class: "list" }, demos.map((d, i) => h("div", {
          class: "item" + (i === cursor ? " sel" : ""),
          onmousedown: () => { ui.focus = "side1"; cursor = i; render(); },
          ondblclick: () => play(i),
        }, h("div", { class: "main" }, d.Name), h("div", { class: "sub" }, d.Info)))),
        focused ? h("div", { class: "hint" }, "ENTER play, DEL remove, i import archive") : null,
      ];
    },
    key(e, typing) {
      if (typing) return false;
      switch (e.key) {
        case "Tab": ui.focus = "games"; render(); return true;
        // enter plays demo
        case "Enter": play(cursor); return true;
        case "Delete": {
          const name = demos[cursor].Name;
          confirm(name, async () => {
            const rest = await call("could not remove demo", () => api.RemoveDemo(gameIndex, name));
            if (rest === undefined) return;
            demos = rest;
            cursor = clamp(cursor, 0, demos.length - 1);
            if (!demos.length) reset();
            else render();
          });
          return true;
        }
        // start zip import from here
        case "i": showZipSelect(); return true;
      }
      const c = move(e, cursor, demos.length);
      if (c === null) return generalKey(e);
      cursor = c;
      render();
      return true;
    },
  };
  const play = i => call("Playing demo failed", () => api.PlayDemo(gameIndex, demos[i].Name));
  return p;
}

function newSavesPanel(saves) {
  let cursor = 0;
  const select = i => {
    cursor = i;
    ui.side2 = newLevelsPanel(saves[i]);
    render();
  };
  const p = {
    title: () => ui.dict.SavesHeader,
    body: () => h("div", { class: "list" }, saves.map((s, i) => h("div", {
      class: "item" + (i === cursor ? " sel" : ""),
      onmousedown: () => { ui.focus = "side1"; select(i); },
    }, h("div", { class: "main" }, s.Title || "-"), h("div", { class: "sub" }, s.Info)))),
    key(e, typing) {
      if (typing) return false;
      if (e.key === "Tab") { ui.focus = "side2"; render(); return true; }
      const c = move(e, cursor, saves.length);
      if (c === null) return generalKey(e);
      if (c !== cursor) select(c);
      return true;
    },
  };
  return p;
}

// stats of the levels of a savegame; totals first
function newLevelsPanel(save) {
  let cursor = 0;
  const p = {
    title: () => "Level Stats",
    body: () => save.Levels.map((l, i) => h("div", {
      class: "level" + (focusedPanel() === p && i === cursor ? " sel" : ""),
      onmousedown: () => { ui.focus = "side2"; cursor = i; render(); },
    },
      h("div", { class: "section" }, l.Name),
      h("div", { class: "kv" }, h("div", { class: "k" }, "Time"), h("div", { class: "v" }, l.Time)),
      progress(l))),
    key(e, typing) {
      if (typing) return false;
      if (e.key === "Tab") { ui.focus = "side1"; render(); return true; }
      const c = move(e, cursor, save.Levels.length, 5);
      if (c === null) return generalKey(e);
      cursor = c;
      render();
      return true;
    },
  };
  return p;
}

const licensePanel = {
  title: () => "Credits / License",
  body: () => h("div", { class: "text" }, tagged(ui.texts.Credits)),
  key(e, typing) {
    if (typing) return false;
    // c again toggles back
    if (e.key === "c") { reset(); return true; }
    const scroll = $("side2").querySelector(".scroll");
    if (e.key === "ArrowDown" || e.key === "j") scroll.scrollBy(0, 40);
    else if (e.key === "ArrowUp" || e.key === "k") scroll.scrollBy(0, -40);
    else if (e.key === "Tab") { ui.focus = "games"; render(); }
    else return generalKey(e);
    return true;
  },
};

// tree to pick files from; folders get loaded when expanded
async function newTreePanel(rootDir, onFile) {
  const root = { name: rootDir, path: rootDir, dir: true, depth: 0, expanded: false, children: null };
  let cursor = 0;

  const load = async n => {
    try {
      const entries = await api.ListMods(n.path);
      n.children = entries.map(e => ({ name: e.Name, path: e.Path, dir: e.Dir, depth: n.depth + 1, expanded: false, children: null }));
    } catch (e) {
      n.children = [{ name: errText(e), err: true, depth: n.depth + 1 }];
    }
    n.expanded = true;
  };
  const visible = () => {
    const out = [];
    const walk = n => {
      out.push(n);
      if (n.expanded) n.children?.forEach(walk);
    };
    walk(root);
    return out;
  };
  const activate = async (n, expandOnly) => {
    if (n.err) return;
    if (!n.dir) {
      if (!expandOnly) onFile(n.path);
      return;
    }
    if (n.expanded && !expandOnly) n.expanded = false;
    else if (n.children) n.expanded = true;
    else await load(n);
    render();
  };
  await load(root);

  const p = {
    title: () => ui.dict.ModTreeTitle,
    body() {
      const nodes = visible();
      cursor = clamp(cursor, 0, nodes.length - 1);
      return [
        h("div", { class: "list tree" }, nodes.map((n, i) => h("div", {
          class: "item" + (i === cursor ? " sel" : "") + (n.dir ? " dir" : "") + (n.err ? " err" : ""),
          style: { "--depth": n.depth },
          onmousedown: () => { ui.focus = "side2"; cursor = i; render(); },
          ondblclick: () => activate(n, false),
        }, h("div", { class: "main" }, (n.dir ? (n.expanded ? "▾ " : "▸ ") : "  ") + n.name)))),
        h("div", { class: "hint" }, "ENTER add mod / open folder, ← close folder"),
      ];
    },
    key(e, typing) {
      if (typing) return false;
      const nodes = visible();
      const n = nodes[cursor];
      switch (e.key) {
        case "Tab": ui.focus = "games"; render(); return true;
        case "Enter": case " ": activate(n, false); return true;
        case "ArrowRight": case "l": activate(n, true); return true;
        case "ArrowLeft": case "h": {
          // close the folder; or go to the parent
          if (n.dir && n.expanded && n !== root) n.expanded = false;
          else {
            for (let i = cursor - 1; i >= 0; i--) {
              if (nodes[i].depth < n.depth) { cursor = i; break; }
            }
          }
          render();
          return true;
        }
      }
      const c = move(e, cursor, nodes.length);
      if (c === null) return generalKey(e);
      cursor = c;
      render();
      return true;
    },
  };
  return p;
}

// content panels
//#######################################################################

const helpPanel = {
  title: () => "Help",
  body: () => h("div", { class: "help" }, keyGroups.map(g => h("div", { class: "group" },
    h("h3", {}, g.title),
    g.bindings.filter(b => b.label).map(b => h("div", {},
      h("button", { class: "key", tabindex: -1, onclick: () => { if (b.run || b.game) { reset(); trigger(b); } } }, h("b", {}, b.label), " " + b.desc)))))),
  key(e, typing) {
    if (typing) return false;
    // switch back to normal mode
    if (e.key === "F1") { reset(); return true; }
    return generalKey(e);
  },
};

const helloPanel = {
  title: () => "Welcome",
  body: () => h("div", { class: "text" }, tagged(ui.texts.Hello), "\n\n",
    h("button", { class: "btn", onclick: showOptions }, ui.dict.OptsHeader)),
  key(e, typing) {
    if (typing) return false;
    if (e.key === "o") { showOptions(); return true; }
    return generalKey(e);
  },
};

// forms
//#######################################################################

// field builds a labeled row of a form; note shows the result of a check next to the label
function field(label, control, { short = false } = {}) {
  const labelEl = h("label", {}, label);
  const note = h("span", { class: "note" });
  const row = h("div", { class: "field" + (short ? " short" : "") }, h("div", {}, labelEl, note), h("div", { class: "control" }, control));
  row.setNote = check => {
    note.textContent = check?.Msg ?? "";
    note.className = "note " + (check?.Ok ? "ok" : "bad");
  };
  row.setLabel = (text, warn) => {
    labelEl.textContent = text;
    labelEl.classList.toggle("warn", !!warn);
  };
  return row;
}

const input = (value, props = {}) => h("input", { type: "text", value: value ?? "", spellcheck: "false", autocomplete: "off", ...props });
const checkbox = checked => h("input", { type: "checkbox", checked });
function select(options, value) {
  return h("select", {}, options.map(o => h("option", { value: o, selected: o === value }, o || "-")));
}

// form builds a html form; the first button is the default, run on enter
function form({ text, warnText, fields = [], buttons = [], footer }) {
  const btns = buttons.map((b, i) => h("button", {
    class: "btn", type: i === 0 ? "submit" : "button",
    onclick: i === 0 ? null : e => { e.preventDefault(); b.run(); },
  }, b.label));
  const el = h("form", {
    class: "form",
    onsubmit: e => { e.preventDefault(); buttons[0]?.run(); },
    onkeydown: e => {
      // arrows switch between buttons, like in the terminal
      const i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        btns[(i + (e.key === "ArrowRight" ? 1 : btns.length - 1)) % btns.length].focus();
      }
    },
  },
    text ? h("div", { class: "text" }, text) : null,
    warnText ? h("div", { class: "text warn-text" }, warnText) : null,
    fields,
    btns.length ? h("div", { class: "buttons" }, btns) : null,
    footer ? h("div", { class: "footer" }, footer) : null);
  return el;
}

// focusFirst focuses the first input or button of the element, once it's shown
function focusFirst(el) {
  requestAnimationFrame(() => el.querySelector("input, select, button")?.focus());
}

// formPanel shows a form as a panel; forms aren't rebuilt while shown
function formPanel(title, el) {
  let first = true;
  return {
    static: true,
    title: () => title,
    body: () => el,
    refresh() {
      if (first) { first = false; focusFirst(el); }
    },
    // forms never quit on q
    key: () => false,
  };
}

// add / edit game
function newGamePanel(i) {
  const d = ui.dict;
  const el = h("div", {}, h("div", { class: "empty" }, "Loading ..."));
  const panel = formPanel(i < 0 ? d.AddGame : d.EditGame, el);

  api.GameForm(i).then(async f => {
    const name = input(f.Name);
    const port = select(f.Ports, f.Port);
    const iwad = select(f.Iwads, f.Iwad);
    const ownCfg = checkbox(f.OwnCfg);
    const configs = h("datalist", { id: "shared-configs" });
    const sharedCfg = input(f.SharedConfig, { list: "shared-configs" });
    const link = input(f.Link);
    const env = input(f.Environment);
    const params = input(f.Params);

    const sharedRow = field("", [sharedCfg, configs]);
    let ext = "";
    // the label shows the expected extension; warns when an own config is used instead
    const updateShared = () => sharedRow.setLabel(fmt(d.AeSharedCfgT, ext), ownCfg.checked);
    // get shared configs for selected port
    const portChanged = async () => {
      const sc = await api.SharedConfigs(port.value);
      ext = sc.Extension;
      configs.replaceChildren(...(sc.Configs ?? []).map(c => h("option", { value: c })));
      updateShared();
    };
    port.addEventListener("change", portChanged);
    ownCfg.addEventListener("change", updateShared);
    await portChanged();

    el.replaceChildren(form({
      fields: [
        field(d.AeName, name),
        field(d.AeSourcePort, port),
        field(d.AeIWAD, iwad),
        field(d.AeOwnCfg, ownCfg),
        sharedRow,
        field(d.AeLink, link),
        field(d.AeEnvironment, env),
        field(d.AeOtherParams, params),
      ],
      buttons: [{ label: d.AeOkButton, run: async () => {
        try {
          ui.cursor = await api.SaveGame(i, {
            Name: name.value, Port: port.value, Iwad: iwad.value, OwnCfg: ownCfg.checked,
            SharedConfig: sharedCfg.value, Link: link.value, Environment: env.value, Params: params.value,
          });
          reset();
        } catch (e) {
          reset();
          showError("Saving games failed", errText(e));
        }
      }}],
      footer: d.AeEnvironmentDetail + "\n\n" + d.AeOtherParamsDetail,
    }));
    focusFirst(el);
  }).catch(e => {
    reset();
    showError("Editing game failed", errText(e));
  });
  return panel;
}

// options
function newOptionsPanel() {
  const d = ui.dict;
  const el = h("div", {}, h("div", { class: "empty" }, "Loading ..."));
  const panel = formPanel(d.OptsHeader, el);

  // checked runs a check of the service whenever the input changes
  const checked = (row, inp, check) => {
    const run = async () => row.setNote(await check(inp.value));
    inp.addEventListener("input", run);
    run();
  };
  const browse = (inp, pick) => h("button", {
    class: "btn small", type: "button",
    onclick: async () => {
      const picked = await call("Choosing failed", pick);
      if (picked) {
        inp.value = picked;
        inp.dispatchEvent(new Event("input"));
      }
    },
  }, "…");

  api.Options().then(o => {
    const wadDir = input(o.WadDir);
    const wadRow = field(d.OptsPathLabel, [wadDir, browse(wadDir, () => api.PickWadDir(wadDir.value))]);
    checked(wadRow, wadDir, v => api.CheckWadDir(v));

    const iwads = input(o.Iwads);
    const portInputs = o.Ports.map(sp => input(sp));
    const portRows = portInputs.map(inp => {
      const row = field(d.OptsSourcePortLabel, [inp, browse(inp, () => api.PickSourcePort())]);
      checked(row, inp, v => api.CheckSourcePort(v));
      return row;
    });

    const termColors = checkbox(o.UseTerminalColors);
    const dontWarn = checkbox(o.DeleteWithoutWarning);
    const hideHeader = checkbox(o.HideHeader);
    const relWidth = input(String(o.GameListRelativeWidth), { type: "number", min: 1, max: 100 });

    el.replaceChildren(form({
      fields: [
        wadRow,
        field(d.OptsIwadsLabel, iwads),
        ...portRows,
        field(d.OptsUseTerminalColors + " (terminal uis)", termColors),
        field(d.OptsDontWarn, dontWarn),
        field(d.OptsHideHeader, hideHeader),
        field(d.OptsGamesListRelativeWitdh, relWidth, { short: true }),
      ],
      buttons: [{ label: d.OptsOkButtonLabel, run: async () => {
        try {
          await api.SaveOptions({
            WadDir: wadDir.value,
            Iwads: iwads.value,
            Ports: portInputs.map(p => p.value),
            UseTerminalColors: termColors.checked,
            DeleteWithoutWarning: dontWarn.checked,
            HideHeader: hideHeader.checked,
            GameListRelativeWidth: parseInt(relWidth.value, 10) || 0,
          });
          reset();
        } catch (e) {
          showError("Saving options failed", errText(e));
        }
      }}],
    }));
    focusFirst(el);
  });
  return panel;
}

// dialogs
//#######################################################################

function showDialog(title, body, { warn = false, wide = false } = {}) {
  const layer = $("dialog-layer");
  const box = h("section", { class: "box dialog" + (warn ? " warn" : "") + (wide ? " wide" : "") },
    h("h2", { class: "box-title" }, title), h("div", { class: "dialog-body" }, body));
  layer.replaceChildren(box);
  layer.hidden = false;
  ui.dialog = { previous: document.activeElement };
  focusFirst(box);
}

function closeDialog() {
  if (!ui.dialog) return;
  const layer = $("dialog-layer");
  layer.hidden = true;
  layer.replaceChildren();
  ui.dialog.previous?.focus?.();
  ui.dialog = null;
}

// click outside closes
$("dialog-layer").addEventListener("mousedown", e => {
  if (e.target === e.currentTarget) closeDialog();
});

// showConfirm asks the user to confirm an action; either choice closes the dialog
function showConfirm(title, onOk) {
  showDialog(title, form({
    buttons: [
      { label: ui.dict.ConfirmText, run: () => { closeDialog(); onOk(); } },
      { label: ui.dict.AbortText, run: closeDialog },
    ],
  }));
}

// showError shows errors prominently on the screen
// if a function is supplied, the user gets the choice to proceed
// without fixing what might have cause this on his/her own risk
function showError(title, text, yolo) {
  const d = ui.dict;
  const buttons = yolo
    ? [{ label: d.ErrYolo, run: () => { closeDialog(); yolo(); } }, { label: d.ErrNotYet, run: closeDialog }]
    : [{ label: d.ErrAbort ?? "Ok", run: closeDialog }];
  showDialog(`${d.ErrTitleStart ?? "ERROR"} - ${title}`, form({ text, buttons }), { warn: true });
}

// warp
function showWarp() {
  const d = ui.dict;
  const i = ui.cursor;
  const g = selectedGame();

  api.WarpInfo(i).then(info => {
    const warp = input("", { maxlength: 6, style: { flex: "none", width: "8em" } });
    // only digits and spaces, like the terminal uis accept them
    let lastWarp = "";
    warp.addEventListener("input", () => {
      if (/^[\d\s]{0,6}$/.test(warp.value)) lastWarp = warp.value;
      else warp.value = lastWarp;
    });
    const map = select(info.Maps ?? [""], "");
    const skill = h("select", {}, ui.texts.Skills.map((s, n) => h("option", { value: n, selected: n === info.Skill }, s)));
    const demo = input("");
    const demoRow = field(d.DemoText, demo);
    demo.addEventListener("input", async () => {
      const exists = await api.DemoExists(i, demo.value);
      demoRow.setLabel(exists ? d.DemoTextOverwrite : d.DemoText, exists);
    });

    showDialog(g.Name, form({
      fields: [field(d.WarpText, warp), field(d.MapSelectText, map), field(d.SkillText, skill), demoRow],
      buttons: [{ label: d.WarpOkButton, run: async () => {
        reset();
        await call("Starting game failed", () => api.Warp(i, {
          Warp: warp.value.trim(), Map: map.value, Skill: parseInt(skill.value, 10), Demo: demo.value.trim(),
        }));
      }}],
    }));
  }).catch(e => showError("Warp failed", errText(e)));
}

// zip import
async function showZipImport(archive, folderNameSuggest) {
  const d = ui.dict;
  const name = input(folderNameSuggest || await api.ImportName(archive));
  const row = field(d.ZipImportToLabel, name);
  const check = async () => row.setNote(await api.CheckImportName(name.value));
  name.addEventListener("input", check);
  check();

  const base = archive.split(/[\\/]/).pop();
  showDialog(`${d.ZipImportTitle} ${base}`, form({
    warnText: d.ZipImportSecurityWarn,
    fields: [row],
    buttons: [
      { label: d.ZipImportFormOk, run: async () => {
        const folder = name.value;
        closeDialog();
        try {
          await api.ImportArchive(archive, folder);
          setStatus(`Imported ${base} to ${folder}`);
        } catch (e) {
          showError(d.ZipImportFailed, errText(e));
        }
      }},
      { label: d.ZipImportCancel, run: closeDialog },
    ],
  }), { wide: true });
}

// idgames browser
//#######################################################################

function showIdgames() {
  ui.idgames ??= newIdgames();
  ui.content = ui.idgames;
  render();
  ui.idgames.open();
}

function newIdgames() {
  let results = [];
  let cursor = 0;
  let loading = false, loaded = false, error = "", downloading = false;
  const details = new Map(); // full data by id

  const search = input("", { placeholder: "title, file name or author" });
  const files = h("table");
  const filesBox = h("section", { class: "box" }, h("h2", { class: "box-title" }, "Files"), h("div", { class: "scroll" }, files));
  const detail = h("div", { class: "details" });
  const detailBox = h("section", { class: "box" }, h("h2", { class: "box-title" }, "Details (PGUP/PGDN)"), h("div", { class: "scroll" }, detail));
  const dlPath = h("span");
  const root = h("div", { class: "idgames" },
    h("section", { class: "box search" }, h("h2", { class: "box-title" }, "Search idgames (TAB to switch, ENTER to search)"), search,
      h("button", { class: "btn small", type: "button", onclick: () => runSearch() }, "Search")),
    h("div", { class: "body" }, filesBox, detailBox),
    h("div", { class: "dlpath" }, h("b", {}, "Download to: "), dlPath));

  const rating = r => { const n = clamp(Math.trunc(r), 0, 5); return "*".repeat(n) + "-".repeat(5 - n); };

  const show = () => {
    filesBox.classList.toggle("focused", document.activeElement !== search);
    let rows;
    if (loading) rows = [h("tr", {}, h("td", {}, "Loading ..."))];
    else if (error) rows = [h("tr", {}, h("td", { class: "c-red" }, error))];
    else if (loaded && !results.length) rows = [h("tr", {}, h("td", {}, "Nothing found"))];
    else rows = results.map((g, i) => h("tr", {
      class: "row" + (i === cursor ? " sel" : ""),
      onmousedown: () => { search.blur(); select(i); },
      ondblclick: () => download(),
    }, h("td", { class: "rating" }, rating(g.rating)), h("td", { class: "title", title: g.title }, g.title),
      h("td", { class: "author" }, g.author), h("td", { class: "date" }, g.date)));
    files.replaceChildren(h("thead", {}, h("tr", {}, ["Rating", "Title", "Author", "Date"].map(t => h("th", {}, t)))), h("tbody", {}, rows));
    files.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
    showDetails();
  };

  // stylize the text file a bit
  const showDetails = () => {
    let g = results[cursor];
    if (!g || loading) { detail.replaceChildren(); return; }
    g = details.get(g.id) ?? g;
    let text = g.textfile || `Title: ${g.title}\nAuthor: ${g.author}\nDate: ${g.date}\nSize: ${g.size}\n\n${g.description ?? ""}`;
    text = text.replaceAll("\r", "");
    detail.replaceChildren(...text.split("\n").flatMap(line => {
      const m = line.match(/^(\S.*?):(.*)/);
      if (line.trim().startsWith("=====")) return [h("span", { class: "tk" }, line), "\n"];
      if (m) return [h("span", { class: "tk" }, m[1] + ":"), m[2], "\n"];
      return [line, "\n"];
    }));
  };

  // fetch the full data of the selected file; search results lack the text file
  const select = async i => {
    if (i !== cursor) detailBox.querySelector(".scroll").scrollTop = 0;
    cursor = i;
    show();
    const g = results[i];
    if (!g || details.has(g.id)) return;
    try {
      details.set(g.id, await api.IdgamesDetails(g.id));
      if (results[cursor]?.id === g.id) showDetails();
    } catch { /* keep what the list has */ }
  };

  const load = async f => {
    loading = true; error = "";
    show();
    try {
      results = (await f()) ?? [];
    } catch (e) {
      results = [];
      error = errText(e);
    }
    loading = false; loaded = true;
    select(0);
  };

  const runSearch = () => {
    const query = search.value.trim();
    if (query.length < 3) {
      error = "Query must at least be 3 characters.";
      show();
      return;
    }
    search.blur();
    load(() => api.IdgamesSearch(query));
  };

  // download fetches the file in the background and reports the progress in the status line
  const download = () => {
    const g = results[cursor];
    if (downloading || !g) return;
    showConfirm(`Download ${g.title}?`, async () => {
      downloading = true;
      try {
        const path = await api.IdgamesDownload(g.id);
        // suggest import of downloaded archive
        showZipImport(path, g.title);
      } catch (e) {
        showError("Download Failed", errText(e));
      } finally {
        downloading = false;
      }
    });
  };

  search.addEventListener("focus", show);
  search.addEventListener("blur", show);

  return {
    static: true,
    title: () => "IDGames Browser",
    body: () => root,
    async open() {
      dlPath.textContent = await api.IdgamesDownloadPath();
      if (!loaded && !loading) load(() => api.IdgamesLatest());
      else show();
    },
    key(e, typing) {
      if (e.key === "Tab") {
        if (typing) search.blur(); else search.focus();
        return true;
      }
      if (typing) {
        if (e.key === "Enter") { runSearch(); return true; }
        return false;
      }
      const scroll = detailBox.querySelector(".scroll");
      switch (e.key) {
        case "/": search.focus(); return true;
        case "PageDown": scroll.scrollBy(0, scroll.clientHeight * 0.8); return true;
        case "PageUp": scroll.scrollBy(0, -scroll.clientHeight * 0.8); return true;
        case "Enter": download(); return true;
      }
      const c = move(e, cursor, results.length);
      if (c === null) return generalKey(e);
      if (c !== cursor) select(c);
      return true;
    },
  };
}

// start
//#######################################################################

Events.On("twad:status", ev => setStatus(ev.data));
Events.On("twad:games-changed", () => reload());

async function start() {
  try {
    ui.texts = await api.Texts();
  } catch (e) {
    document.body.textContent = "twad: " + errText(e);
    return;
  }
  ui.dict = ui.texts.Dict;
  $("logo").replaceChildren(...tagged(ui.texts.Logo.split("\n").map(l => " " + l).join("\n")));
  $("subtitle").replaceChildren(...tagged(ui.texts.Subtitle));

  // settings - only when first start of app
  if (ui.texts.Hello) ui.content = helloPanel;
  await reload();
}

start();
