/* Just enough of a browser for the panel's modules to load and build elements. */

class Node_ {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.className = "";
    this.textContent = "";
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
}

export function installDom() {
  const defined = new Map();
  globalThis.HTMLElement = class HTMLElement extends Node_ {
    constructor() {
      super("div");
    }
  };
  globalThis.customElements = { define: (name, cls) => defined.set(name, cls), get: (n) => defined.get(n) };
  globalThis.document = { createElement: (tag) => new Node_(tag), head: new Node_("head") };
  globalThis.window = globalThis;
  return defined;
}
