const addBtn = document.getElementById("add");
const manageBtn = document.getElementById("manage");
const clearBtn = document.getElementById("clear");
const toggle = document.getElementById("toggle");
const countEl = document.getElementById("count");
const unavailableEl = document.getElementById("unavailable");

let tabId = null;

function setCount(n) {
  countEl.textContent = n === 1 ? "1 note" : `${n} notes`;
}

function setUnavailable() {
  addBtn.disabled = true;
  clearBtn.disabled = true;
  unavailableEl.style.display = "block";
  countEl.textContent = "";
}

// Messages the tab's content script. If it doesn't answer (extension was
// reloaded and the tab's script is orphaned), re-inject it and retry once.
async function messageTab(msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["vendor/marked.min.js", "vendor/purify.min.js", "content.js"]
    });
    return await chrome.tabs.sendMessage(tabId, msg);
  }
}

async function init() {
  const { enabled = true } = await chrome.storage.local.get("enabled");
  toggle.checked = enabled;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return setUnavailable();
  tabId = tab.id;

  try {
    const state = await messageTab({ type: "get-state" });
    setCount(state.count);
    clearBtn.disabled = state.count === 0;
  } catch {
    // Truly uninjectable page (chrome://, Web Store, PDF viewer, …).
    setUnavailable();
  }
}

toggle.addEventListener("change", () => {
  chrome.storage.local.set({ enabled: toggle.checked });
});

addBtn.addEventListener("click", async () => {
  try {
    await messageTab({ type: "add-note" });
    window.close();
  } catch {
    setUnavailable();
  }
});

// Mass minimize/expand across ALL pages (global, like the show/hide toggle).
// Content scripts pick the change up via storage.onChanged.
async function setAllMinimized(min) {
  const all = await chrome.storage.local.get(null);
  const updates = {};
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith("notes:") && Array.isArray(v) && v.length) {
      updates[k] = v.map((n) => ({ ...n, minimized: min }));
    }
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
}

document.getElementById("minimizeAll").addEventListener("click", () => setAllMinimized(true));
document.getElementById("expandAll").addEventListener("click", () => setAllMinimized(false));

manageBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("notes.html") });
  window.close();
});

clearBtn.addEventListener("click", async () => {
  if (!confirm("Delete all notes on this page?")) return;
  try {
    const res = await messageTab({ type: "clear-page" });
    setCount(res.count);
    clearBtn.disabled = true;
  } catch {
    setUnavailable();
  }
});

init();
