// The hub's own rules, read from database.rules.json and applied to a tree, for testing that the hub would take what the store
// writes and let it read what it reads. It knows as much of the rule language as that file uses. Not a test itself.
// Stricter than the hub in one thing: a rule that fails to evaluate counts as a no, whatever else stands in it.
import { readFileSync } from "node:fs";
import { withWrites } from "../store-rules.js";

const { rules: RULES } = JSON.parse(readFileSync(new URL("../../database.rules.json", import.meta.url), "utf8"));
/** What stands for the hub's time in a write. */
export const STAMP = { ".sv": "timestamp" };

const keysOf = (path) => path.split("/").filter(Boolean);
const valueAt = (tree, keys) => keys.reduce((node, key) => (node !== null && typeof node === "object" && Object.hasOwn(node, key) ? node[key] : null), tree) ?? null;

/** A place in a tree as the rules see it. */
class Snap {
  constructor(tree, keys) { Object.assign(this, { tree, keys, value: valueAt(tree, keys) }); }
  child(path) {
    if (typeof path !== "string") throw new Error("a place has a name");
    return new Snap(this.tree, [...this.keys, ...keysOf(path)]);
  }
  parent() {
    if (!this.keys.length) throw new Error("the root has no parent");
    return new Snap(this.tree, this.keys.slice(0, -1));
  }
  val() { return this.value; }
  exists() { return this.value !== null; }
  isString() { return typeof this.value === "string"; }
  isNumber() { return typeof this.value === "number"; }
  isBoolean() { return typeof this.value === "boolean"; }
  hasChild(path) { return this.child(path).exists(); }
  hasChildren(names) {
    if (this.value === null || typeof this.value !== "object") return false;
    return names ? names.every((name) => this.hasChild(name)) : Object.keys(this.value).length > 0;
  }
  getPriority() { return null; }
}

/** The texts of the rule language have a method that those of JavaScript lack, and `replace` replaces every one. */
function evaluate(rule, names) {
  if (typeof rule === "boolean") return rule;
  const source = rule.replaceAll(".replace(", ".replaceAll(");
  Object.defineProperty(String.prototype, "matches", { value(pattern) { return pattern.test(this); }, configurable: true });
  try {
    return new Function(...Object.keys(names), `return (${source});`)(...Object.values(names)) === true;
  } catch {
    return false;
  } finally {
    delete String.prototype.matches;
  }
}

/** The rules from the root down to a path, each with the names of the places above it: `[{ keys, node, wild }]`. */
function wayTo(keys) {
  const way = [{ keys: [], node: RULES, wild: {} }];
  for (const [i, key] of keys.entries()) {
    const { node, wild } = way.at(-1);
    const name = node && (Object.hasOwn(node, key) ? key : Object.keys(node).find((each) => each.startsWith("$")));
    way.push({ keys: keys.slice(0, i + 1), node: name ? node[name] : null, wild: name?.startsWith("$") ? { ...wild, [name]: key } : wild });
  }
  return way;
}

/** Who asks, as the rules see it; null for nobody. */
const authOf = (person) => person && { uid: person.uid, provider: person.signedUp ? "google.com" : "anonymous", token: { email: person.signedUp ? "pat@example.test" : null } };

/** Whether this identity (`{ uid, signedUp }`) may read a path. */
export function mayRead(tree, path, person) {
  const names = { auth: authOf(person), root: new Snap(tree, []), now: Date.now() };
  return wayTo(keysOf(path)).some(({ node, keys, wild }) => node?.[".read"] !== undefined && evaluate(node[".read"], { ...names, ...wild, data: new Snap(tree, keys) }));
}

/**
 * What becomes of the tree when this identity writes `{ path: value }` in one go.
 * @returns {{ tree: object }|{ refused: string }} the tree after it, or the place whose rule says no
 */
export function afterWrites(tree, writes, person) {
  const paths = Object.keys(writes);
  const doubled = paths.find((path) => paths.some((other) => other.startsWith(`${path}/`)));
  if (doubled) throw new Error(`${doubled} is written as a whole and in part: the library takes no such write`);
  const now = Date.now();
  const stamped = (value) => {
    if (value === null || typeof value !== "object") return value;
    return value[".sv"] === STAMP[".sv"] ? now : Object.fromEntries(Object.entries(value).map(([key, each]) => [key, stamped(each)]));
  };
  const after = withWrites(tree, Object.fromEntries(Object.entries(writes).map(([path, value]) => [path, stamped(value)])));
  const names = { auth: authOf(person), root: new Snap(tree, []), now };
  const passes = (kind, { node, keys, wild }) => evaluate(node[kind], { ...names, ...wild, data: new Snap(tree, keys), newData: new Snap(after, keys) });
  /** The first place at or under this one whose value the rules do not have. */
  function invalid({ node, keys, wild }) {
    const value = valueAt(after, keys);
    if (value === null) return null;
    if (node?.[".validate"] !== undefined && !passes(".validate", { node, keys, wild })) return keys.join("/");
    if (typeof value !== "object") return null;
    return Object.keys(value).map((key) => invalid(wayTo([...keys, key]).at(-1))).find(Boolean) ?? null;
  }
  for (const path of paths) {
    const way = wayTo(keysOf(path));
    if (!way.some((step) => step.node?.[".write"] !== undefined && passes(".write", step))) return { refused: `${path}: write` };
    const above = way.slice(0, -1).find((step) => step.node?.[".validate"] !== undefined && valueAt(after, step.keys) !== null && !passes(".validate", step));
    const wrong = above?.keys.join("/") ?? invalid(way.at(-1));
    if (wrong) return { refused: `${wrong}: validate` };
  }
  return { tree: after };
}
