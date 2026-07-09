const COLORS = { yellow: "#fef3a8", green: "#c9f2c0", pink: "#fcd5e5", blue: "#c8e6fb" };

const listEl = document.getElementById("list");
const emptyEl = document.getElementById("empty");
const searchEl = document.getElementById("search");
const selectAllEl = document.getElementById("selectAll");
const statsEl = document.getElementById("stats");
const deleteBtn = document.getElementById("deleteSelected");

let pages = [];                 // [{ key, url, notes: [...] }]
const selected = new Set();     // "storageKey|noteId" joined with newline (never in URLs/ids)
const SEP = "\n";
const selId = (key, noteId) => key + SEP + noteId;

async function load() {
  const all = await chrome.storage.local.get(null);
  pages = Object.entries(all)
    .filter(([k, v]) => k.startsWith("notes:") && Array.isArray(v) && v.length)
    .map(([k, v]) => ({ key: k, url: k.slice("notes:".length), notes: v }))
    .sort((a, b) => a.url.localeCompare(b.url));

  // Drop selections pointing at notes that no longer exist.
  const alive = new Set();
  for (const p of pages) for (const n of p.notes) alive.add(selId(p.key, n.id));
  for (const id of selected) if (!alive.has(id)) selected.delete(id);

  render();
}

function noteMatches(page, note) {
  const f = searchEl.value.trim().toLowerCase();
  if (!f) return true;
  return page.url.toLowerCase().includes(f) ||
         (note.text || "").toLowerCase().includes(f);
}

function visibleNotes() {
  const out = [];
  for (const p of pages) {
    for (const n of p.notes) if (noteMatches(p, n)) out.push({ page: p, note: n });
  }
  return out;
}

function render() {
  listEl.replaceChildren();
  let shown = 0;
  let total = 0;

  for (const page of pages) {
    total += page.notes.length;
    const matching = page.notes.filter((n) => noteMatches(page, n));
    if (!matching.length) continue;
    shown += matching.length;

    const group = document.createElement("div");
    group.className = "page-group";

    const head = document.createElement("div");
    head.className = "page-head";
    const link = document.createElement("a");
    link.href = page.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = page.url;
    head.appendChild(link);
    const count = document.createElement("span");
    count.className = "page-count";
    count.textContent = matching.length === page.notes.length
      ? `${page.notes.length} note${page.notes.length === 1 ? "" : "s"}`
      : `${matching.length} of ${page.notes.length} notes`;
    head.appendChild(count);
    group.appendChild(head);

    for (const note of matching) {
      const row = document.createElement("div");
      row.className = "note-row";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = selected.has(selId(page.key, note.id));
      cb.addEventListener("change", () => {
        cb.checked ? selected.add(selId(page.key, note.id))
                   : selected.delete(selId(page.key, note.id));
        syncToolbar();
      });
      row.appendChild(cb);

      const swatch = document.createElement("div");
      swatch.className = "swatch";
      swatch.style.background = COLORS[note.color] || COLORS.yellow;
      row.appendChild(swatch);

      const main = document.createElement("div");
      main.className = "note-main";
      const text = document.createElement("div");
      const snippet = (note.text || "").trim();
      text.className = "note-text" + (snippet ? "" : " empty");
      text.textContent = snippet ? snippet.slice(0, 300) : "(empty note)";
      main.appendChild(text);
      const meta = document.createElement("div");
      meta.className = "note-meta";
      const bits = [];
      if (note.createdAt) bits.push(new Date(note.createdAt).toLocaleString());
      if (note.anchor) bits.push("anchored");
      if (note.minimized) bits.push("minimized");
      const na = (note.attachments || []).length;
      if (na) bits.push(`${na} attachment${na === 1 ? "" : "s"}`);
      meta.textContent = bits.join(" - ");
      main.appendChild(meta);
      row.appendChild(main);

      const del = document.createElement("button");
      del.className = "row-delete";
      del.title = "Delete this note";
      del.textContent = "×";
      del.addEventListener("click", () => deleteNotes([{ key: page.key, ids: [note.id] }], false));
      row.appendChild(del);

      group.appendChild(row);
    }
    listEl.appendChild(group);
  }

  emptyEl.hidden = shown > 0;
  statsEl.textContent = searchEl.value.trim()
    ? `${shown} of ${total} notes`
    : `${total} note${total === 1 ? "" : "s"}`;
  syncToolbar();
}

function syncToolbar() {
  deleteBtn.disabled = selected.size === 0;
  deleteBtn.textContent = selected.size
    ? `Delete selected (${selected.size})`
    : "Delete selected";
  const vis = visibleNotes();
  selectAllEl.checked =
    vis.length > 0 && vis.every(({ page, note }) => selected.has(selId(page.key, note.id)));
}

// batch: [{ key, ids: [noteId, ...] }]
async function deleteNotes(batch, confirmFirst) {
  const n = batch.reduce((s, b) => s + b.ids.length, 0);
  if (confirmFirst && !confirm(`Delete ${n} note${n === 1 ? "" : "s"}?`)) return;

  const updates = {};
  const removals = [];
  for (const { key, ids } of batch) {
    const page = pages.find((p) => p.key === key);
    if (!page) continue;
    const remaining = page.notes.filter((note) => !ids.includes(note.id));
    remaining.length ? (updates[key] = remaining) : removals.push(key);
    for (const id of ids) selected.delete(selId(key, id));
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
  if (removals.length) await chrome.storage.local.remove(removals);
  // storage.onChanged triggers the reload/re-render.
}

deleteBtn.addEventListener("click", () => {
  const byKey = new Map();
  for (const id of selected) {
    const [key, noteId] = id.split(SEP);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(noteId);
  }
  deleteNotes([...byKey].map(([key, ids]) => ({ key, ids })), true);
});

selectAllEl.addEventListener("change", () => {
  for (const { page, note } of visibleNotes()) {
    selectAllEl.checked ? selected.add(selId(page.key, note.id))
                        : selected.delete(selId(page.key, note.id));
  }
  render();
});

searchEl.addEventListener("input", render);

// Stays in sync with edits made from any tab while this page is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && Object.keys(changes).some((k) => k.startsWith("notes:"))) load();
});

load();
