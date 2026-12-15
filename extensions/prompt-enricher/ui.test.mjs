import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { defaultConfiguration } from "./configuration.mjs";

async function setupUI(t, { update = null, dismissError = null, copyError = null } = {}) {
    const styles = new Map(), classes = new Set(), windowListeners = new Map();
    const requests = [], copied = [];
    function element() {
        const listeners = new Map(), attributes = new Map();
        return {
            value: "", textContent: "", hidden: true, checked: false,
            style: { setProperty(name, value) { styles.set(name, value); } },
            classList: { add(name) { classes.add(name); }, remove(name) { classes.delete(name); } },
            addEventListener(name, handler) { listeners.set(name, handler); },
            dispatch(name, event) { return listeners.get(name)?.(event); },
            setAttribute(name, value) { attributes.set(name, value); },
            getAttribute(name) { return attributes.get(name); },
            append() {}, replaceChildren() {}, focus() {},
            setPointerCapture() {},
            getBoundingClientRect() { return { width: 224 }; },
        };
    }
    const nodes = new Map();
    const get = (id) => {
        if (!nodes.has(id)) nodes.set(id, element());
        return nodes.get(id);
    };
    get("kind").value = "all";
    get("update-command").textContent = "copilot plugin update prompt-enricher@sidanmor-prompt-enricher";
    get("recorded-only").checked = true;
    get("session-resizer").setAttribute("aria-valuemin", "180");
    get("session-resizer").setAttribute("aria-valuemax", "420");
    get("prompt-resizer").setAttribute("aria-valuemin", "180");
    get("prompt-resizer").setAttribute("aria-valuemax", "420");
    const configuration = { revision: 0, config: { ...defaultConfiguration(), model: "missing-model" } };
    const globals = {
        document: { getElementById: get, createElement: element, documentElement: element(), addEventListener() {} },
        location: { href: "http://127.0.0.1/?token=test", pathname: "/" },
        history: { replaceState() {} },
        sessionStorage: { getItem() { return null; }, setItem() {} },
        addEventListener(name, handler) { windowListeners.set(name, handler); },
        innerWidth: 1440,
        matchMedia: (query) => ({ matches: innerWidth <= Number(query.match(/\d+/)[0]) }),
        Option: class { constructor(text, value) { this.text = text; this.value = value; } },
        navigator: { clipboard: { async writeText(text) {
            if (copyError) throw new Error(copyError);
            copied.push(text);
        } } },
        setTimeout: () => 0,
        fetch: async (path, options) => {
            requests.push({ path, options });
            if (path === "api/updates/dismiss") {
                if (dismissError) return { ok: false, status: 409, json: async () => ({ error: dismissError }) };
                update = { ...update, available: false };
                return { ok: true, json: async () => update };
            }
            return {
                ok: true,
                json: async () => path === "api/models" ? { models: [{ id: "available-model", name: "Available model" }] } : {
                    configuration, sessions: [], sessionId: "a", record: null,
                    list: { records: [], total: 0, page: 0, pageSize: 25 },
                    version: "0", retentionDays: 30, update,
                },
            };
        },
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
    await import(`./ui.js?test=${encodeURIComponent(t.name)}`);
    await setImmediate();
    return { get, styles, classes, windowListeners, requests, copied, setUpdate(value) { update = value; } };
}

const availableUpdate = {
    currentVersion: "1.2.0", latestVersion: "1.3.0", available: true, error: null,
    releaseUrl: "https://github.com/sidanmor/copilot-prompt-enricher/releases/tag/v1.3.0",
};

test("update banner shows release notes and copies the command without installing anything", async (t) => {
    const { get, requests, copied } = await setupUI(t, { update: availableUpdate });
    assert.equal(get("update-banner").hidden, false);
    assert.match(get("update-message").textContent, /1\.3\.0.*installed: 1\.2\.0/);
    assert.equal(get("update-release").href, availableUpdate.releaseUrl);
    assert.equal(get("update-error").hidden, true);
    await get("copy-update").dispatch("click");
    assert.deepEqual(copied, ["copilot plugin update prompt-enricher@sidanmor-prompt-enricher"]);
    assert.match(get("update-feedback").textContent, /reload or restart/);
    assert.ok(requests.every(({ options }) => options.method !== "POST"));
});

test("dismissal sends only the displayed version and later releases can reappear", async (t) => {
    const { get, requests, setUpdate } = await setupUI(t, { update: availableUpdate });
    await get("dismiss-update").dispatch("click");
    const dismissal = requests.find(({ path }) => path === "api/updates/dismiss");
    assert.deepEqual(JSON.parse(dismissal.options.body), { version: "1.3.0" });
    assert.equal(get("update-banner").hidden, true);
    assert.equal(get("dismiss-update").disabled, false);
    setUpdate({ ...availableUpdate, latestVersion: "1.4.0" });
    await get("refresh").dispatch("click");
    assert.equal(get("update-banner").hidden, false);
    assert.match(get("update-message").textContent, /1\.4\.0/);
});

test("update failures stay visible without hiding history or claiming a dismissal or copy succeeded", async (t) => {
    const { get, setUpdate } = await setupUI(t, {
        update: { ...availableUpdate, error: "Could not check for plugin updates: Offline" },
        dismissError: "Update changed", copyError: "Clipboard denied",
    });
    assert.equal(get("update-error").hidden, false);
    assert.match(get("update-error-message").textContent, /Offline/);
    assert.equal(get("update-banner").hidden, false);
    assert.equal(get("error").hidden, true);
    await get("dismiss-update").dispatch("click");
    assert.equal(get("update-banner").hidden, false);
    assert.match(get("update-feedback").textContent, /Could not dismiss.*Update changed/);
    await get("copy-update").dispatch("click");
    assert.match(get("update-feedback").textContent, /Could not copy.*Clipboard denied/);
    setUpdate({ ...availableUpdate, available: false, error: null });
    await get("refresh").dispatch("click");
    assert.equal(get("update-banner").hidden, true);
    assert.equal(get("update-error").hidden, true);
});

test("model availability notice follows draft selection without refreshing models", async (t) => {
    const { get } = await setupUI(t);
    await get("settings-toggle").dispatch("click");
    await setImmediate();
    assert.equal(get("model-notice").hidden, false);
    for (const [model, hidden] of [["auto", true], ["available-model", true], ["missing-model", false]]) {
        get("enrichment-model").value = model;
        get("settings-form").dispatch("input");
        assert.equal(get("model-notice").hidden, hidden, model);
    }
});

test("Prompts and Sessions dividers resize independently and clamp to available space", async (t) => {
    const { get, styles, windowListeners } = await setupUI(t);
    const prompt = get("prompt-resizer"), session = get("session-resizer");
    const press = (node, key) => node.dispatch("keydown", { key, preventDefault() {} });
    assert.equal(styles.get("--prompts-width"), "224px");
    press(prompt, "ArrowRight");
    assert.equal(styles.get("--prompts-width"), "234px");
    assert.equal(styles.get("--sessions-width"), "208px");
    press(prompt, "End");
    assert.equal(styles.get("--prompts-width"), "420px");
    press(prompt, "Home");
    assert.equal(styles.get("--prompts-width"), "180px");
    press(prompt, "ArrowLeft");
    assert.equal(styles.get("--prompts-width"), "180px");
    press(prompt, "End");
    globalThis.innerWidth = 900;
    windowListeners.get("resize")();
    assert.equal(prompt.getAttribute("aria-valuemax"), "311");
    assert.equal(styles.get("--prompts-width"), "311px");
    press(session, "End");
    assert.equal(styles.get("--sessions-width"), "405px");
    assert.equal(prompt.getAttribute("aria-valuemax"), "222");
    assert.equal(styles.get("--prompts-width"), "222px");
    assert.equal(prompt.getAttribute("aria-valuetext"), "222 pixels");
});

test("Prompts dragging handles capture loss, cancellation and non-primary input", async (t) => {
    const { get, styles, classes } = await setupUI(t);
    const prompt = get("prompt-resizer");
    const event = { pointerId: 1, clientX: 100, button: 0, isPrimary: true, preventDefault() {} };
    prompt.dispatch("pointerdown", { ...event, button: 2 });
    assert.equal(classes.has("resizing-lists"), false);
    prompt.dispatch("pointerdown", { ...event, isPrimary: false });
    assert.equal(classes.has("resizing-lists"), false);
    for (const ending of ["pointerup", "pointercancel", "lostpointercapture"]) {
        prompt.dispatch("pointerdown", event);
        assert.equal(classes.has("resizing-lists"), true);
        prompt.dispatch("pointermove", { ...event, pointerId: 2, clientX: 300 });
        prompt.dispatch("pointermove", { ...event, clientX: 160 });
        assert.equal(styles.get("--prompts-width"), "284px");
        prompt.dispatch(ending, event);
        assert.equal(classes.has("resizing-lists"), false);
        prompt.dispatch("pointermove", { ...event, clientX: 300 });
        assert.equal(styles.get("--prompts-width"), "284px");
    }
});
