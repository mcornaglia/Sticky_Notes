(() => {
  "use strict";

  // Page identity: origin + pathname + query string (params sorted so the
  // same set in a different order maps to the same notes). Hash/#fragment
  // intentionally ignored.
  const pageKey = () => {
    const params = new URLSearchParams(location.search);
    params.sort();
    const qs = params.toString();
    return location.origin + location.pathname + (qs ? "?" + qs : "");
  };
  const storageKey = (key) => "notes:" + key;

  const COLORS = {
    yellow: { bg: "#fef3a8", header: "#f5e27a" },
    green:  { bg: "#c9f2c0", header: "#a8e39a" },
    pink:   { bg: "#fcd5e5", header: "#f5b1cf" },
    blue:   { bg: "#c8e6fb", header: "#a3d3f5" }
  };
  const DEFAULT_COLOR = "yellow";
  const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;

  // Inline Lucide icons (lucide.dev, ISC license) — stroke follows currentColor.
  const ICONS = {
    pin: '<line x1="12" x2="12" y1="17" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    paperclip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    minus: '<path d="M5 12h14"/>',
    stickyNote: '<path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z"/><path d="M15 3v4a2 2 0 0 0 2 2h4"/>'
  };
  const iconSvg = (name) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ` +
    `stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
    ICONS[name] + "</svg>";

  let currentKey = pageKey();
  let notes = [];
  let enabled = true;
  let suppressStorageEvent = false;
  // note.id -> { el, textarea, view, attachStrip, anchorBtn }
  const noteEls = new Map();
  let anchorTimer = null;
  // Note currently being dragged: updateAnchors() must not reposition it,
  // or the periodic anchor refresh snaps it back mid-drag.
  let draggingNote = null;

  // ---------------------------------------------------------------- Shadow DOM

  // Only one copy of this script may run per document. An extension reload
  // orphans the previous copy in open tabs; when the popup re-injects us,
  // announce the takeover so a still-alive older copy tears down, and sweep
  // leftover UI (including hosts from versions without the data attribute,
  // matched by their signature z-index).
  let dead = false;
  const TAKEOVER_EVENT = "page-sticky-notes-takeover";
  document.dispatchEvent(new CustomEvent(TAKEOVER_EVENT));
  for (const el of document.querySelectorAll(
    '[data-page-sticky-notes], html > div[style*="2147483646"]'
  )) el.remove();

  const host = document.createElement("div");
  host.setAttribute("data-page-sticky-notes", "");
  host.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;z-index:2147483646;";
  const shadow = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; }
    .container.picking .note { pointer-events: none; }
    .note {
      position: absolute;
      display: flex;
      flex-direction: column;
      min-width: 200px;
      min-height: 130px;
      border-radius: 6px;
      box-shadow: 0 4px 14px rgba(0,0,0,.25);
      font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
      font-size: 14px;
      overflow: hidden;
      resize: both;
      pointer-events: auto;
    }
    .note-header {
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 5px 8px;
      cursor: grab;
      user-select: none;
      flex: none;
    }
    .note-header:active { cursor: grabbing; }
    .color-dot {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      border: 1px solid rgba(0,0,0,.25);
      cursor: pointer;
      padding: 0;
      flex: none;
    }
    .color-dot:hover { transform: scale(1.2); }
    .spacer { flex: 1; }
    .icon-btn {
      border: none;
      background: none;
      cursor: pointer;
      line-height: 0;
      padding: 1px 2px;
      flex: none;
      color: rgba(0,0,0,.45);
    }
    .icon-btn svg { width: 14px; height: 14px; display: inline-block; }
    .icon-btn:hover { color: rgba(0,0,0,.8); }
    .anchor-btn.anchored { color: #1a73e8; }
    .anchor-btn.anchored:hover { color: #1a73e8; }
    .anchor-btn.broken { color: #c0392b; }
    .delete-btn:hover { color: #c0392b; }
    .note-scroll {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
    }
    .note-body {
      flex: 1;
      width: 100%;
      min-height: 60px;
      border: none;
      outline: none;
      resize: none;
      background: transparent;
      padding: 8px;
      font: inherit;
      color: #333;
      box-sizing: border-box;
    }
    .note-view {
      flex: 1;
      padding: 8px;
      color: #333;
      cursor: text;
      overflow-wrap: break-word;
      line-height: 1.4;
    }
    .note-view h1, .note-view h2, .note-view h3 { margin: 4px 0; line-height: 1.2; }
    .note-view h1 { font-size: 1.3em; }
    .note-view h2 { font-size: 1.15em; }
    .note-view h3 { font-size: 1.05em; }
    .note-view p { margin: 4px 0; }
    .note-view ul, .note-view ol { margin: 4px 0; padding-left: 20px; }
    .note-view blockquote {
      margin: 4px 0;
      padding: 2px 8px;
      border-left: 3px solid rgba(0,0,0,.25);
      opacity: .8;
    }
    .note-view code {
      background: rgba(0,0,0,.08);
      border-radius: 3px;
      padding: 1px 4px;
      font-family: Consolas, monospace;
      font-size: .9em;
    }
    .note-view pre {
      background: rgba(0,0,0,.08);
      border-radius: 4px;
      padding: 6px 8px;
      overflow-x: auto;
      margin: 4px 0;
    }
    .note-view pre code { background: none; padding: 0; }
    .note-view a { color: #1a55c4; }
    .note-view hr { border: none; border-top: 1px solid rgba(0,0,0,.2); margin: 6px 0; }
    .note-view table { border-collapse: collapse; margin: 4px 0; font-size: .95em; max-width: 100%; }
    .note-view th, .note-view td { border: 1px solid rgba(0,0,0,.3); padding: 2px 6px; }
    .note-view th { background: rgba(0,0,0,.06); }
    .note-view img { max-width: 100%; }
    .note-view input[type="checkbox"] { margin: 0 5px 0 0; vertical-align: middle; }
    .note-view li.task-list-item { list-style: none; margin-left: -16px; }
    .note-view:empty::before { content: "Write a note\\2026"; opacity: .45; }
    .attachments {
      flex: none;
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 0 8px 8px;
    }
    .attachment {
      position: relative;
      max-width: 100%;
    }
    .attachment img, .attachment video {
      display: block;
      max-width: 100%;
      max-height: 140px;
      border-radius: 4px;
      border: 1px solid rgba(0,0,0,.15);
    }
    .attachment img { cursor: zoom-in; }
    .attachment .remove {
      position: absolute;
      top: -6px;
      right: -6px;
      width: 18px;
      height: 18px;
      border: none;
      border-radius: 50%;
      background: #c0392b;
      color: #fff;
      font-size: 12px;
      line-height: 18px;
      text-align: center;
      cursor: pointer;
      padding: 0;
      display: none;
    }
    .attachment:hover .remove { display: block; }
    .note-badge {
      position: absolute;
      width: 30px;
      height: 30px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      border: 1px solid rgba(0,0,0,.2);
      box-shadow: 0 2px 8px rgba(0,0,0,.3);
      cursor: grab;
      pointer-events: auto;
      color: rgba(0,0,0,.6);
      user-select: none;
    }
    .note-badge:active { cursor: grabbing; }
    .note-badge svg { width: 15px; height: 15px; }
    .note-badge:hover { transform: scale(1.12); }
    .arrows {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      overflow: visible;
    }
    .pick-highlight {
      position: fixed;
      pointer-events: none;
      background: rgba(111, 168, 220, .35);
      border: 1px solid #1a73e8;
      border-radius: 2px;
      display: none;
      box-sizing: border-box;
    }
    .pick-label {
      position: fixed;
      pointer-events: none;
      background: #2b2b2b;
      color: #fff;
      font-family: Consolas, monospace;
      font-size: 11px;
      padding: 3px 7px;
      border-radius: 3px;
      white-space: nowrap;
      display: none;
      box-shadow: 0 2px 6px rgba(0,0,0,.4);
    }
    .pick-label .tag { color: #9a7fd5; }
    .pick-label .dims { color: #8ab4f8; }
    .lightbox {
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,.85);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: zoom-out;
      pointer-events: auto;
      z-index: 10;
    }
    .lightbox img { max-width: 92vw; max-height: 92vh; }
  `;
  shadow.appendChild(style);

  const container = document.createElement("div");
  container.className = "container";
  shadow.appendChild(container);

  // Keep keystrokes inside the notes. Pages with global hotkeys (YouTube's
  // player, Gmail, GitHub…) listen on document; events leaving the shadow
  // root are retargeted to the host div, so those pages can't tell the user
  // is typing in a text field and fire their shortcuts. Stop keyboard and
  // clipboard events at the shadow boundary. Mouse events are NOT stopped —
  // note dragging relies on document-level mousemove/mouseup listeners.
  for (const type of ["keydown", "keyup", "keypress", "paste", "copy", "cut"]) {
    container.addEventListener(type, (e) => e.stopPropagation());
  }

  // Fixed-position SVG layer for anchor arrows; drawn in viewport coordinates
  // and redrawn on scroll/resize. First child of container so notes render on top.
  const SVG_NS = "http://www.w3.org/2000/svg";
  const arrowSvg = document.createElementNS(SVG_NS, "svg");
  arrowSvg.setAttribute("class", "arrows");
  arrowSvg.innerHTML = `
    <defs>
      <marker id="arrow-blue" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
        <path d="M0,0 L8,4 L0,8 z" fill="#1a73e8"/>
      </marker>
      <marker id="arrow-grey" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
        <path d="M0,0 L8,4 L0,8 z" fill="rgba(90,90,90,.65)"/>
      </marker>
      <marker id="arrow-white" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
        <path d="M0,0 L8,4 L0,8 z" fill="rgba(255,255,255,.75)"/>
      </marker>
    </defs>`;
  container.appendChild(arrowSvg);

  const pickHighlight = document.createElement("div");
  pickHighlight.className = "pick-highlight";
  container.appendChild(pickHighlight);

  const pickLabel = document.createElement("div");
  pickLabel.className = "pick-label";
  container.appendChild(pickLabel);

  // A newer copy of this script took over: stop rendering and let go.
  document.addEventListener(TAKEOVER_EVENT, () => {
    dead = true;
    host.remove();
    if (anchorTimer) {
      clearInterval(anchorTimer);
      anchorTimer = null;
    }
  });

  function mountHost() {
    if (!dead && !host.isConnected && document.documentElement) {
      document.documentElement.appendChild(host);
    }
  }

  // ------------------------------------------------------------------ storage

  function loadAndRender() {
    const key = storageKey(currentKey);
    chrome.storage.local.get({ [key]: [], enabled: true }, (data) => {
      notes = data[key];
      enabled = data.enabled;
      render();
    });
  }

  function persist() {
    suppressStorageEvent = true;
    chrome.storage.local.set({ [storageKey(currentKey)]: notes }, () => {
      if (chrome.runtime.lastError) {
        alert("Page Sticky Notes: could not save (" + chrome.runtime.lastError.message + ")");
      }
      suppressStorageEvent = false;
    });
  }

  const debounceTimers = new Map();
  function debounced(id, fn, ms) {
    clearTimeout(debounceTimers.get(id));
    debounceTimers.set(id, setTimeout(fn, ms));
  }

  // --------------------------------------------------------------- markdown

  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // Full markdown via marked (GFM: tables, task lists, strikethrough,
  // autolinks…), sanitized with DOMPurify. Both are bundled in vendor/ and
  // load before this script. Sanitizing keeps a pasted <img onerror=…> or
  // similar from ever running in the page.
  function renderMarkdown(src) {
    const html = marked.parse(src, { gfm: true, breaks: true, async: false });
    return DOMPurify.sanitize(html);
  }

  // --------------------------------------------------------- element anchors

  // Unique CSS selector for an element: prefer a unique #id on the element or
  // an ancestor, fall back to an nth-of-type path from the root.
  function cssPath(el) {
    if (el.id && document.querySelectorAll("#" + CSS.escape(el.id)).length === 1) {
      return "#" + CSS.escape(el.id);
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id && document.querySelectorAll("#" + CSS.escape(node.id)).length === 1) {
        parts.unshift("#" + CSS.escape(node.id));
        return parts.join(" > ");
      }
      let part = node.localName;
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((c) => c.localName === node.localName);
        if (siblings.length > 1) {
          part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      node = parent;
    }
    parts.unshift("html");
    return parts.join(" > ");
  }

  function findAnchorTarget(note) {
    if (!note.anchor) return null;
    try {
      return document.querySelector(note.anchor.selector);
    } catch {
      return null;
    }
  }

  // Repositions anchored notes next to their target elements and redraws
  // arrows. Runs on scroll/resize (rAF-throttled) and on a slow interval to
  // catch silent layout shifts.
  // Minimized notes render as a badge without header buttons, so the pin
  // button may not exist.
  function setPinState(ui, cls, title) {
    if (!ui.anchorBtn) return;
    ui.anchorBtn.classList.remove("anchored", "broken");
    if (cls) ui.anchorBtn.classList.add(cls);
    ui.anchorBtn.title = title;
  }

  function updateAnchors() {
    const lines = [];
    for (const note of notes) {
      const ui = noteEls.get(note.id);
      if (!ui) continue;
      if (!note.anchor) {
        setPinState(ui, null, "Attach to an element (drag onto the page)");
        continue;
      }
      const target = findAnchorTarget(note);
      if (!target || !target.getClientRects().length) {
        setPinState(ui, "broken", "Anchored element not found on this page (click to detach)");
        continue;
      }
      setPinState(ui, "anchored", "Anchored — click to detach");

      const rect = target.getBoundingClientRect();
      if (note !== draggingNote) {
        note.x = Math.max(0, rect.left + window.scrollX + note.anchor.dx);
        note.y = Math.max(0, rect.top + window.scrollY + note.anchor.dy);
        ui.el.style.left = note.x + "px";
        ui.el.style.top = note.y + "px";
      }

      const noteRect = ui.el.getBoundingClientRect();
      lines.push({
        x1: noteRect.left + noteRect.width / 2,
        y1: noteRect.top + noteRect.height / 2,
        x2: rect.left + rect.width / 2,
        y2: rect.top + rect.height / 2
      });
    }
    drawArrows(lines);
  }

  // Grey arrows on light pages, white on dark ones. Walks up from body until
  // an opaque background is found; a fully transparent stack means white.
  function pageIsDark() {
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const m = getComputedStyle(el).backgroundColor
        .match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (!m || (m[4] !== undefined && parseFloat(m[4]) === 0)) continue;
      const lum = (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255;
      return lum < 0.5;
    }
    return false;
  }

  function drawArrows(lines, tempLine) {
    for (const old of arrowSvg.querySelectorAll("line")) old.remove();
    const anchorColor = pageIsDark() ? "rgba(255,255,255,.75)" : "rgba(90,90,90,.65)";
    const anchorMarker = pageIsDark() ? "url(#arrow-white)" : "url(#arrow-grey)";
    const all = tempLine ? [...lines, tempLine] : lines;
    for (const l of all) {
      const temp = l === tempLine;
      const line = document.createElementNS(SVG_NS, "line");
      line.setAttribute("x1", l.x1);
      line.setAttribute("y1", l.y1);
      line.setAttribute("x2", l.x2);
      line.setAttribute("y2", l.y2);
      line.setAttribute("stroke", temp ? "#1a73e8" : anchorColor);
      line.setAttribute("stroke-width", temp ? "2" : "1.5");
      line.setAttribute("stroke-dasharray", temp ? "5 4" : "4 4");
      line.setAttribute("marker-end", temp ? "url(#arrow-blue)" : anchorMarker);
      arrowSvg.appendChild(line);
    }
  }

  let anchorRafPending = false;
  function scheduleAnchorUpdate() {
    if (anchorRafPending) return;
    anchorRafPending = true;
    requestAnimationFrame(() => {
      anchorRafPending = false;
      updateAnchors();
    });
  }

  function syncAnchorTimer() {
    const needed = enabled && notes.some((n) => n.anchor);
    if (needed && !anchorTimer) {
      anchorTimer = setInterval(updateAnchors, 600);
    } else if (!needed && anchorTimer) {
      clearInterval(anchorTimer);
      anchorTimer = null;
    }
  }

  // DevTools-style element picking: drag from the note's anchor button, the
  // element under the cursor is highlighted with a size label, release to attach.
  let suppressAnchorClick = false;
  function startPick(note, startEvent) {
    const ui = noteEls.get(note.id);
    container.classList.add("picking");
    document.documentElement.style.cursor = "crosshair";
    let hovered = null;
    let moved = false;
    const startX = startEvent.clientX;
    const startY = startEvent.clientY;

    const noteCenter = () => {
      const r = ui.el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };

    const highlight = (el, ev) => {
      if (!el || el === document.documentElement || el === document.body) {
        pickHighlight.style.display = "none";
        pickLabel.style.display = "none";
        return;
      }
      const r = el.getBoundingClientRect();
      pickHighlight.style.display = "block";
      pickHighlight.style.left = r.left + "px";
      pickHighlight.style.top = r.top + "px";
      pickHighlight.style.width = r.width + "px";
      pickHighlight.style.height = r.height + "px";

      const id = el.id ? "#" + el.id : "";
      const cls = el.classList.length ? "." + [...el.classList].slice(0, 2).join(".") : "";
      pickLabel.innerHTML =
        `<span class="tag">${escapeHtml(el.localName + id + cls)}</span> ` +
        `<span class="dims">${Math.round(r.width)} × ${Math.round(r.height)}</span>`;
      pickLabel.style.display = "block";
      const labelY = r.top > 30 ? r.top - 26 : r.bottom + 6;
      pickLabel.style.left = Math.max(4, r.left) + "px";
      pickLabel.style.top = labelY + "px";
    };

    const onMove = (ev) => {
      if (Math.abs(ev.clientX - startX) > 4 || Math.abs(ev.clientY - startY) > 4) moved = true;
      hovered = document.elementFromPoint(ev.clientX, ev.clientY);
      if (hovered === host) hovered = null;
      highlight(hovered, ev);
      const c = noteCenter();
      drawArrows([], { x1: c.x, y1: c.y, x2: ev.clientX, y2: ev.clientY, dashed: true });
    };

    const finish = (attach) => {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("mouseup", onUp, true);
      document.removeEventListener("keydown", onKey, true);
      container.classList.remove("picking");
      document.documentElement.style.cursor = "";
      pickHighlight.style.display = "none";
      pickLabel.style.display = "none";

      // A click that never left the button is not an attach gesture, and the
      // click event that follows mouseup must not immediately detach.
      suppressAnchorClick = true;
      setTimeout(() => { suppressAnchorClick = false; }, 0);

      if (attach && moved && hovered && hovered !== document.documentElement && hovered !== document.body) {
        const rect = hovered.getBoundingClientRect();
        note.anchor = {
          selector: cssPath(hovered),
          dx: note.x - (rect.left + window.scrollX),
          dy: note.y - (rect.top + window.scrollY)
        };
        persist();
      }
      syncAnchorTimer();
      updateAnchors();
    };

    const onUp = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      finish(true);
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") finish(false);
    };

    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mouseup", onUp, true);
    document.addEventListener("keydown", onKey, true);
    onMove(startEvent);
  }

  // ------------------------------------------------------------- attachments

  function attachFile(note, file) {
    if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
      alert("Page Sticky Notes: only images and videos can be attached.");
      return;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      alert("Page Sticky Notes: file too large (max 12 MB).");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      note.attachments = note.attachments || [];
      note.attachments.push({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        kind: file.type.startsWith("video/") ? "video" : "image",
        name: file.name || "pasted",
        dataUrl: reader.result
      });
      persist();
      renderAttachments(note);
    };
    reader.readAsDataURL(file);
  }

  function openLightbox(dataUrl) {
    const box = document.createElement("div");
    box.className = "lightbox";
    const img = document.createElement("img");
    img.src = dataUrl;
    box.appendChild(img);
    box.addEventListener("click", () => box.remove());
    shadow.appendChild(box);
  }

  function renderAttachments(note) {
    const ui = noteEls.get(note.id);
    if (!ui || !ui.attachStrip) return;
    ui.attachStrip.replaceChildren();
    for (const att of note.attachments || []) {
      const wrap = document.createElement("div");
      wrap.className = "attachment";

      let media;
      if (att.kind === "video") {
        media = document.createElement("video");
        media.src = att.dataUrl;
        media.controls = true;
        media.preload = "metadata";
      } else {
        media = document.createElement("img");
        media.src = att.dataUrl;
        media.title = att.name;
        media.addEventListener("click", () => openLightbox(att.dataUrl));
      }
      wrap.appendChild(media);

      const remove = document.createElement("button");
      remove.className = "remove";
      remove.textContent = "×";
      remove.title = "Remove attachment";
      remove.addEventListener("click", () => {
        note.attachments = note.attachments.filter((a) => a.id !== att.id);
        persist();
        renderAttachments(note);
      });
      wrap.appendChild(remove);
      ui.attachStrip.appendChild(wrap);
    }
  }

  function captureScreenshot(note) {
    // Hide our own UI so the screenshot shows the bare page.
    host.style.visibility = "hidden";
    setTimeout(() => {
      chrome.runtime.sendMessage({ type: "capture-tab" }, (res) => {
        host.style.visibility = "";
        if (!res || res.error || !res.dataUrl) {
          alert("Page Sticky Notes: screenshot failed" + (res?.error ? " (" + res.error + ")" : "."));
          return;
        }
        note.attachments = note.attachments || [];
        note.attachments.push({
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          kind: "image",
          name: "screenshot.png",
          dataUrl: res.dataUrl
        });
        persist();
        renderAttachments(note);
      });
    }, 60); // one frame for the visibility change to paint
  }

  // ---------------------------------------------------------------- rendering

  function render() {
    mountHost();
    for (const old of container.querySelectorAll(".note, .note-badge")) old.remove();
    noteEls.clear();
    container.style.display = enabled ? "" : "none";
    for (const note of notes) container.appendChild(buildNote(note));
    syncAnchorTimer();
    updateAnchors();
  }

  function setEditMode(note, editing) {
    const ui = noteEls.get(note.id);
    if (!ui) return;
    if (editing) {
      ui.view.style.display = "none";
      ui.textarea.style.display = "";
      ui.textarea.focus();
    } else {
      ui.view.innerHTML = renderMarkdown(note.text);
      for (const a of ui.view.querySelectorAll("a")) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      ui.textarea.style.display = "none";
      ui.view.style.display = "";
    }
  }

  // Swap a note's element in place after a state change (minimize/restore).
  function rebuildNote(note) {
    const old = noteEls.get(note.id);
    const fresh = buildNote(note); // re-registers the noteEls entry
    if (old && old.el.isConnected) old.el.replaceWith(fresh);
    else container.appendChild(fresh);
    updateAnchors();
  }

  // Minimized: a small round badge at the note's position; the anchor arrow
  // (if any) keeps pointing from the badge to its element. Click to restore.
  function buildBadge(note) {
    const colors = COLORS[note.color] || COLORS[DEFAULT_COLOR];
    const el = document.createElement("div");
    el.className = "note-badge";
    el.style.left = note.x + "px";
    el.style.top = note.y + "px";
    el.style.background = colors.bg;
    el.innerHTML = iconSvg("stickyNote");
    const snippet = (note.text || "").trim();
    el.title = snippet ? snippet.slice(0, 120) : "Sticky note (click to expand)";

    // Drag to move; a click without movement restores the full note.
    let dragged = false;
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      draggingNote = note;
      dragged = false;
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = note.x;
      const origY = note.y;

      const onMove = (ev) => {
        if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) dragged = true;
        if (!dragged) return;
        note.x = Math.max(0, origX + ev.clientX - startX);
        note.y = Math.max(0, origY + ev.clientY - startY);
        el.style.left = note.x + "px";
        el.style.top = note.y + "px";
        if (note.anchor) scheduleAnchorUpdate();
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        draggingNote = null;
        if (!dragged) return;
        if (note.anchor) {
          const target = findAnchorTarget(note);
          if (target) {
            const r = target.getBoundingClientRect();
            note.anchor.dx = note.x - (r.left + window.scrollX);
            note.anchor.dy = note.y - (r.top + window.scrollY);
          }
        }
        persist();
        updateAnchors();
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
    el.addEventListener("click", () => {
      if (dragged) return; // drag release, not a restore click
      note.minimized = false;
      persist();
      rebuildNote(note);
    });
    noteEls.set(note.id, { el, textarea: null, view: null, attachStrip: null, anchorBtn: null });
    return el;
  }

  function buildNote(note) {
    if (note.minimized) return buildBadge(note);

    const colors = COLORS[note.color] || COLORS[DEFAULT_COLOR];

    const el = document.createElement("div");
    el.className = "note";
    el.style.left = note.x + "px";
    el.style.top = note.y + "px";
    el.style.width = note.width + "px";
    el.style.height = note.height + "px";
    el.style.background = colors.bg;

    const header = document.createElement("div");
    header.className = "note-header";
    header.style.background = colors.header;

    for (const name of Object.keys(COLORS)) {
      const dot = document.createElement("button");
      dot.className = "color-dot";
      dot.title = name;
      dot.style.background = COLORS[name].bg;
      dot.addEventListener("click", () => {
        note.color = name;
        el.style.background = COLORS[name].bg;
        header.style.background = COLORS[name].header;
        persist();
      });
      header.appendChild(dot);
    }

    const spacer = document.createElement("div");
    spacer.className = "spacer";
    header.appendChild(spacer);

    const minBtn = document.createElement("button");
    minBtn.className = "icon-btn";
    minBtn.innerHTML = iconSvg("minus");
    minBtn.title = "Minimize to icon";
    minBtn.addEventListener("click", () => {
      note.minimized = true;
      persist();
      rebuildNote(note);
    });
    header.appendChild(minBtn);

    // Anchor: drag onto the page to attach, click to detach.
    const anchorBtn = document.createElement("button");
    anchorBtn.className = "icon-btn anchor-btn";
    anchorBtn.innerHTML = iconSvg("pin");
    anchorBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (note.anchor) return; // click-to-detach handled on click
      startPick(note, e);
    });
    anchorBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (suppressAnchorClick) return;
      if (note.anchor) {
        note.anchor = null;
        persist();
        syncAnchorTimer();
        updateAnchors();
      }
    });
    header.appendChild(anchorBtn);

    const shotBtn = document.createElement("button");
    shotBtn.className = "icon-btn";
    shotBtn.innerHTML = iconSvg("camera");
    shotBtn.title = "Attach a screenshot of the visible page";
    shotBtn.addEventListener("click", () => captureScreenshot(note));
    header.appendChild(shotBtn);

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/*,video/*";
    fileInput.multiple = true;
    fileInput.style.display = "none";
    fileInput.addEventListener("change", () => {
      for (const f of fileInput.files) attachFile(note, f);
      fileInput.value = "";
    });

    const clipBtn = document.createElement("button");
    clipBtn.className = "icon-btn";
    clipBtn.innerHTML = iconSvg("paperclip");
    clipBtn.title = "Attach an image or video file (or paste an image while editing)";
    clipBtn.addEventListener("click", () => fileInput.click());
    header.appendChild(clipBtn);
    header.appendChild(fileInput);

    const del = document.createElement("button");
    del.className = "icon-btn delete-btn";
    del.innerHTML = iconSvg("x");
    del.title = "Delete note";
    del.addEventListener("click", () => {
      notes = notes.filter((n) => n.id !== note.id);
      noteEls.delete(note.id);
      el.remove();
      persist();
      syncAnchorTimer();
      updateAnchors();
    });
    header.appendChild(del);
    el.appendChild(header);

    const scroll = document.createElement("div");
    scroll.className = "note-scroll";

    const textarea = document.createElement("textarea");
    textarea.className = "note-body";
    textarea.placeholder = "Write a note… (markdown supported)";
    textarea.value = note.text;
    textarea.addEventListener("input", () => {
      note.text = textarea.value;
      debounced(note.id, persist, 400);
    });
    textarea.addEventListener("blur", () => setEditMode(note, false));
    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Escape") textarea.blur();
    });
    textarea.addEventListener("paste", (e) => {
      for (const item of e.clipboardData?.items || []) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) attachFile(note, f);
          e.preventDefault();
        }
      }
    });
    scroll.appendChild(textarea);

    const view = document.createElement("div");
    view.className = "note-view";
    view.addEventListener("click", (e) => {
      if (e.target.closest("a")) return; // let links work
      setEditMode(note, true);
    });
    scroll.appendChild(view);

    const attachStrip = document.createElement("div");
    attachStrip.className = "attachments";
    scroll.appendChild(attachStrip);

    el.appendChild(scroll);

    // Dragging via the header. Positions are page coordinates, so notes
    // stay anchored to the document and scroll with it.
    header.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      e.preventDefault();
      draggingNote = note;
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = note.x;
      const origY = note.y;

      const onMove = (ev) => {
        note.x = Math.max(0, origX + ev.clientX - startX);
        note.y = Math.max(0, origY + ev.clientY - startY);
        el.style.left = note.x + "px";
        el.style.top = note.y + "px";
        if (note.anchor) scheduleAnchorUpdate();
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        draggingNote = null;
        // Dragging an anchored note re-bases its offset from the element.
        if (note.anchor) {
          const target = findAnchorTarget(note);
          if (target) {
            const r = target.getBoundingClientRect();
            note.anchor.dx = note.x - (r.left + window.scrollX);
            note.anchor.dy = note.y - (r.top + window.scrollY);
          }
        }
        persist();
        updateAnchors();
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    // Persist manual resizes (CSS resize: both).
    const ro = new ResizeObserver(() => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (w && h && (w !== note.width || h !== note.height)) {
        note.width = w;
        note.height = h;
        debounced(note.id + ":size", persist, 400);
      }
    });
    ro.observe(el);

    noteEls.set(note.id, { el, textarea, view, attachStrip, anchorBtn });
    renderAttachments(note);
    setEditMode(note, note.text.trim() === "");
    return el;
  }

  // ------------------------------------------------------------------ actions

  function addNote() {
    const cascade = (notes.length % 8) * 24;
    const note = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      text: "",
      x: Math.max(0, window.scrollX + window.innerWidth / 2 - 120 + cascade),
      y: Math.max(0, window.scrollY + window.innerHeight / 3 + cascade),
      width: 240,
      height: 170,
      color: DEFAULT_COLOR,
      anchor: null,
      attachments: [],
      createdAt: Date.now()
    };
    notes.push(note);
    persist();
    mountHost();
    const el = buildNote(note);
    container.appendChild(el);
    if (enabled) noteEls.get(note.id).textarea.focus();
  }

  function handleUrlChange() {
    const key = pageKey();
    if (key !== currentKey) {
      currentKey = key;
      loadAndRender();
    }
  }

  // ----------------------------------------------------------------- wiring

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (dead) return;
    switch (msg.type) {
      case "add-note":
        if (!enabled) {
          // Adding a note while hidden would be invisible; re-enable globally.
          chrome.storage.local.set({ enabled: true });
          enabled = true;
          container.style.display = "";
        }
        addNote();
        sendResponse({ ok: true, count: notes.length });
        break;
      case "get-state":
        sendResponse({ ok: true, count: notes.length, enabled });
        break;
      case "clear-page":
        notes = [];
        render();
        persist();
        sendResponse({ ok: true, count: 0 });
        break;
      case "url-changed":
        handleUrlChange();
        break;
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.enabled) {
      enabled = changes.enabled.newValue !== false;
      container.style.display = enabled ? "" : "none";
      syncAnchorTimer();
    }
    // Another tab on the same page edited notes — re-render from storage.
    if (!suppressStorageEvent && changes[storageKey(currentKey)]) {
      notes = changes[storageKey(currentKey)].newValue || [];
      render();
    }
  });

  // SPA fallbacks; background.js also notifies on tab URL changes.
  window.addEventListener("popstate", handleUrlChange);
  document.addEventListener("scroll", scheduleAnchorUpdate, true);
  window.addEventListener("resize", scheduleAnchorUpdate);

  loadAndRender();
})();
