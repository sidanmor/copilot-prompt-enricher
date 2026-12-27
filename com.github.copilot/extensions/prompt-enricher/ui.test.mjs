import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { defaultConfiguration } from "./configuration.mjs";

async function setupUI(t, view = {}) {
    const styles = new Map(), classes = new Set(), windowListeners = new Map();
    function element() {
        const listeners = new Map(), attributes = new Map();
        return {
            value: "", textContent: "", hidden: true, checked: false, dataset: {}, children: [],
            style: { setProperty(name, value) { styles.set(name, value); } },
            classList: { add(name) { classes.add(name); }, remove(name) { classes.delete(name); } },
            addEventListener(name, handler) { listeners.set(name, handler); },
            dispatch(name, event) { return listeners.get(name)?.(event); },
            setAttribute(name, value) { attributes.set(name, value); },
            getAttribute(name) { return attributes.get(name); },
            append(...children) { this.children.push(...children); },
            replaceChildren(...children) { this.children = children; },
            focus() {},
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
        setTimeout: () => 0,
        fetch: async (path) => ({
            ok: true,
            json: async () => path === "api/models" ? { models: [{ id: "available-model", name: "Available model" }] } : {
                configuration, sessions: [], sessionId: "a", record: null,
                list: { records: [], total: 0, page: 0, pageSize: 25 },
                version: "0", retentionDays: 30,
                ...view,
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
    await import(`./ui.js?test=${encodeURIComponent(t.name)}`);
    await setImmediate();
    return { get, styles, classes, windowListeners };
}

test("header renders a decorative layered prompt icon in the badge color", async () => {
    const [html, css] = await Promise.all(
        ["ui.html", "ui.css"].map((file) => readFile(new URL(file, import.meta.url), "utf8")),
    );
    const header = html.match(/<header>([\s\S]*?)<\/header>/)?.[1] ?? "";
    const icon = header.match(/<div class="mark" aria-hidden="true">\s*(<svg\b[\s\S]*?<\/svg>)\s*<\/div>/)?.[1];
    assert.ok(icon, "expected a decorative inline SVG in the header badge");
    const outline = icon.match(/<g\b[^>]*\bstroke="currentColor"[^>]*>([\s\S]*?)<\/g>/)?.[1];
    assert.ok(outline, "bubble outlines should inherit the badge color");
    assert.equal(outline.match(/<path\b/g)?.length, 2, "expected two bubble outlines");
    assert.match(outline, /<line\b/, "expected a text line");
    assert.match(icon, /<path\b[^>]*\bfill="currentColor"/, "spark should inherit the badge color");
    const badgeStyle = css.match(/\.mark\s*\{([^}]+)\}/)?.[1] ?? "";
    assert.match(badgeStyle, /\bbackground:\s*var\(--accent\)/);
    assert.match(badgeStyle, /(?:^|;)\s*color:\s*var\(--surface\)/);
});

test("the named canvas registers a 16 px PNG launcher icon", async () => {
    const entry = new URL("./extension.mjs", import.meta.url);
    const source = await readFile(entry, "utf8");
    const registration = source.match(/createCanvas\(\{([\s\S]*?)\n\}\)/)?.[1] ?? "";
    assert.match(registration, /displayName:\s*"Prompt Enricher"/);
    const path = registration.match(/icon:\s*"(assets\/[^"]+\.png)"/)?.[1];
    assert.ok(path, "expected a PNG icon path relative to the extension");
    const png = await readFile(new URL(path, entry));
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [16, 16]);
});

test("history renders when settings cannot load and Settings explains why editing is disabled", async (t) => {
    const { get } = await setupUI(t, {
        configuration: undefined,
        configurationError: "Invalid saved settings.",
        sessions: [{ id: "a", name: "Recorded session", count: 1, enrichedCount: 1 }],
    });
    assert.equal(get("session-count").textContent, 1);
    assert.equal(get("session-name").textContent, "Recorded session");
    assert.equal(get("error").hidden, true);
    await get("settings-toggle").dispatch("click");
    assert.equal(get("settings-fields").disabled, true);
    assert.equal(get("settings-state").textContent, "Settings unavailable: Invalid saved settings.");
});

test("History explains a skip in the list and detail and does not guess a legacy reason", async (t) => {
    const record = {
        id: "latest", status: "skipped", reason: "already-clear", original: "push to main",
        enriched: null, durationMs: 2, startedAt: Date.now(), kind: "submission",
    };
    const view = {
        record, list: {
            records: [{ ...record, preview: record.original }], total: 1, page: 0, pageSize: 25,
        },
    };
    const { get } = await setupUI(t, view);
    assert.equal(get("record-reason").hidden, false);
    assert.match(get("record-reason").textContent, /Already clear; no model call/);
    assert.match(get("record-list").children[0].children[1].textContent, /Already clear; no model call/);
    assert.match(get("enriched").textContent, /original prompt was used/);
    view.record = { ...record, reason: null };
    await get("refresh").dispatch("click");
    await setImmediate();
    assert.equal(get("record-reason").textContent, "Reason not recorded.");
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
