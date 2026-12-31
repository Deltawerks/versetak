// A page that knows only what the views use, for testing what a press does. Not a test itself.

class FakeElement {
  constructor(tag) {
    Object.assign(this, { tag, id: "", parentElement: null, children: [], dataset: {}, attributes: {}, listeners: {}, own: "", title: "", className: "", hidden: false, open: false });
    this.style = { setProperty() {} };
    const names = () => this.className.split(" ").filter(Boolean);
    this.classList = {
      add: (name) => { if (!names().includes(name)) this.className = [...names(), name].join(" "); },
      remove: (name) => { this.className = names().filter((each) => each !== name).join(" "); },
      contains: (name) => names().includes(name),
      toggle: (name, on = !names().includes(name)) => this.classList[on ? "add" : "remove"](name),
    };
  }
  get textContent() { return this.children.length ? this.children.map((child) => child.textContent ?? child).join("") : this.own; }
  set textContent(text) { this.children = []; this.own = text; }
  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children.at(-1) ?? null; }
  get nextSibling() { return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] ?? null; }
  append(...items) { for (const item of items) this.insertBefore(item, null); }
  insertBefore(item, next) {
    item.remove?.();
    if (item instanceof FakeElement) item.parentElement = this;
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, item);
  }
  replaceChildren(...items) { this.children = []; this.own = ""; this.append(...items); }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }
  contains(other) { return other === this || this.children.some((child) => child instanceof FakeElement && child.contains(other)); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  focus() { globalThis.document.activeElement = this; }
  /** Whether it is one of the tags in a list of selectors: all that is asked of an element here. */
  matches(selectors) { return selectors.split(",").some((selector) => selector.trim() === this.tag); }
  /** The groups of a list are all that is asked for. */
  querySelectorAll(tag) { return tag === "optgroup" ? this.children.filter((child) => child.tag === tag) : []; }
  get options() { return this.children; }
  /** Anything but a class finds an element that nobody looks at. */
  querySelector(selector) { return selector.startsWith(".") ? this.all(selector.slice(1))[0] ?? null : new FakeElement(""); }
  replaceWith(item) {
    const parent = this.parentElement;
    parent?.insertBefore(item, this);
    this.remove();
  }
  reset() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; }
  get content() { return new FakeElement("template"); }
  cloneNode() { return this; }
  showModal() { this.open = true; }
  close() {
    this.open = false;
    this.fire("close");
  }
  fire(type, event = {}) { for (const listener of this.listeners[type] ?? []) listener({ target: this, preventDefault() {}, ...event }); }
  /** A press, which goes up to the parents until one stops it. */
  click() {
    let stopped = false;
    const event = { target: this, detail: 1, stopPropagation: () => { stopped = true; }, preventDefault() {} };
    for (let at = this; at && !stopped; at = at.parentElement) for (const listener of at.listeners.click ?? []) listener(event);
  }
  /** `selector`: one class. */
  closest(selector) { return this.classList.contains(selector.slice(1)) ? this : this.parentElement?.closest(selector) ?? null; }
  /** Everything inside with this class. */
  all(name) {
    return this.children.filter((child) => child instanceof FakeElement)
      .flatMap((child) => [...(child.classList.contains(name) ? [child] : []), ...child.all(name)]);
  }
}

/** Puts a page in place for one test, with an element for each id. @returns {(id: string) => FakeElement} */
export function fakePage(t) {
  const byId = new Map();
  const element = (id) => {
    if (!byId.has(id)) {
      byId.set(id, new FakeElement("div"));
      new FakeElement("div").append(byId.get(id));
    }
    return byId.get(id);
  };
  const openDialogs = () => [...byId.values()].filter(({ open }) => open);
  const page = new FakeElement("document");
  Object.assign(page, {
    activeElement: null, hidden: false, body: new FakeElement("body"), documentElement: new FakeElement("html"),
    getElementById: element, createElement: (tag) => new FakeElement(tag), createElementNS: (_, tag) => new FakeElement(tag),
    querySelector: (selector) => (selector === "dialog[open]" ? openDialogs()[0] ?? null : null),
    querySelectorAll: (selector) => (selector === "dialog[open]" ? openDialogs() : []),
    fonts: new FakeElement("fonts"),
  });
  const observer = class { observe() {} };
  const globals = {
    document: page, MutationObserver: observer, ResizeObserver: observer, Image: function Image() { return new FakeElement("img"); },
    addEventListener() {}, scrollTo() {}, getComputedStyle: () => ({ fontSize: "16px", columnGap: "0px" }),
  };
  // One clock for all, also where a test moves the time. A test of a clock that is set apart from the steady one does that itself.
  t.mock.method(performance, "now", () => Date.now());
  const before = Object.fromEntries(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => {
    for (const [name, was] of Object.entries(before)) {
      if (was) Object.defineProperty(globalThis, name, was);
      else delete globalThis[name];
    }
  });
  return element;
}

/** A page that is hidden, so that nothing waits for the pace, for a test that needs no more of it than that. */
export function hiddenPage(t) {
  Object.assign(globalThis, { document: { hidden: true, addEventListener() {} }, addEventListener() {} });
  t.after(() => { delete globalThis.document; delete globalThis.addEventListener; });
}

/**
 * What is to be seen and heard of an element: a line for each thing in it that says something, in order. What is hidden is
 * left out, and so is what only holds the others together.
 */
export function shown(element) {
  if (!(element instanceof FakeElement) || element.hidden || element.classList.contains("unknown")) return [];
  const said = { ...element.dataset, ...element.attributes, ...(element.title && { title: element.title }) };
  for (const drawn of ["d", "viewBox", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "preserveAspectRatio", "aria-hidden", "class"]) delete said[drawn];
  const own = element.children.length ? element.children.filter((child) => typeof child === "string" && child.trim()).join("") : element.own;
  const line = own || Object.keys(said).length ? [[element.className || element.tag, own, ...Object.entries(said).map(([key, value]) => `${key}=${value}`)].filter(Boolean).join(" | ")] : [];
  return [...line, ...element.children.flatMap(shown)];
}
