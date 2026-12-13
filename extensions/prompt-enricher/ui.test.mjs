import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { defaultConfiguration } from "./configuration.mjs";

test("model availability notice follows draft selection without refreshing models", async (t) => {
    function element() {
        const listeners = new Map(), attributes = new Map();
        return {
            value: "", textContent: "", hidden: true, checked: false,
            style: { setProperty() {} },
            addEventListener(name, handler) { listeners.set(name, handler); },
            dispatch(name) { return listeners.get(name)?.(); },
            setAttribute(name, value) { attributes.set(name, value); },
            getAttribute(name) { return attributes.get(name); },
            append() {}, replaceChildren() {}, focus() {},
        };
    }
    const nodes = new Map();
    const get = (id) => {
        if (!nodes.has(id)) nodes.set(id, element());
        return nodes.get(id);
    };
    get("kind").value = "all";
    get("recorded-only").checked = true;
    get("session-resizer").setAttribute("aria-valuemin", "180");
    get("session-resizer").setAttribute("aria-valuemax", "420");
    const configuration = { revision: 0, config: { ...defaultConfiguration(), model: "missing-model" } };
    const globals = {
        document: { getElementById: get, createElement: element, documentElement: element(), addEventListener() {} },
        location: { href: "http://127.0.0.1/?token=test", pathname: "/" },
        history: { replaceState() {} },
        sessionStorage: { getItem() { return null; }, setItem() {} },
        addEventListener() {},
        innerWidth: 1440,
        matchMedia: () => ({ matches: false }),
        Option: class { constructor(text, value) { this.text = text; this.value = value; } },
        setTimeout: () => 0,
        fetch: async (path) => ({
            ok: true,
            json: async () => path === "api/models" ? { models: [{ id: "available-model", name: "Available model" }] } : {
                configuration, sessions: [], sessionId: "a", record: null,
                list: { records: [], total: 0, page: 0, pageSize: 25 },
                version: "0", retentionDays: 30,
            },
        }),
    };
    const descriptors = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    t.after(() => {
        for (const [key, descriptor] of Object.entries(descriptors)) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    });
    for (const [key, value] of Object.entries(globals))
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    await import("./ui.js");
    await setImmediate();
    await get("settings-toggle").dispatch("click");
    await setImmediate();
    assert.equal(get("model-notice").hidden, false);
    for (const [model, hidden] of [["auto", true], ["available-model", true], ["missing-model", false]]) {
        get("enrichment-model").value = model;
        get("settings-form").dispatch("input");
        assert.equal(get("model-notice").hidden, hidden, model);
    }
});
