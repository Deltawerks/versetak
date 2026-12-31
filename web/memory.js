// What this browser remembers between visits. Storage can be blocked: then a choice lasts for this visit only.

const visit = new Map();
const inTab = new Map();

/** Remembers a text; null forgets it. */
export function remember(key, value) {
  visit.set(key, value);
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* kept in `visit` */ }
}

/** The same for this tab only: it survives a reload and is gone when the tab closes. */
export function rememberInTab(key, value) {
  inTab.set(key, value);
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch { /* storage is blocked or full: kept until a reload */ }
}

/** @returns {string|null} */
export function recallInTab(key) {
  if (inTab.has(key)) return inTab.get(key);
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** True the first time it is asked for this key in this tab, a reload included. */
export function onceInTab(key) {
  if (recallInTab(key)) return false;
  rememberInTab(key, "yes");
  return true;
}

/** What is stored now, also by another tab. @returns {string|null} */
export function recallFresh(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return visit.get(key) ?? null;
  }
}

const keysOf = (storage) => Array.from({ length: storage.length }, (_, i) => storage.key(i));
const keptIn = (map) => [...map.keys()].filter((key) => map.get(key) !== null);

/** The keys that begin with this and have something stored now, also by another tab. @returns {string[]} */
export function keysFrom(prefix) {
  const isOurs = (key) => key?.startsWith(prefix);
  try {
    return keysOf(localStorage).filter(isOurs);
  } catch {
    return keptIn(visit).filter(isOurs);
  }
}

/** The same of what is kept for this tab only. @returns {string[]} */
export function keysInTab(prefix) {
  let stored = [];
  try {
    stored = keysOf(sessionStorage).filter((key) => !inTab.has(key));
  } catch { /* storage is blocked */ }
  return [...stored, ...keptIn(inTab)].filter((key) => key?.startsWith(prefix));
}

/** @returns {string|null} */
export function recall(key) {
  if (visit.has(key)) return visit.get(key);
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
