import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { History } from "./history.mjs";
import { createPromptHook } from "./hook.mjs";
import { createRecorder } from "./recorder.mjs";
import { startHistoryServer } from "./server.mjs";
import { localSessions } from "./catalog.mjs";
import { lineDiff } from "./diff.mjs";

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), "prompt-enricher-test-"));
    const path = join(directory, "history.sqlite");
    const history = new History(path);
    const connections = [history];
    t.after(async () => {
        for (const connection of connections) connection.close();
        await rm(directory, { recursive: true, force: true });
    });
    return { directory, path, history, connections };
}

test("independent session providers retain exact pairs even when results finish out of order", async (t) => {
    const { path, history, connections } = await fixture(t);
    const other = new History(path);
    connections.push(other);
    const messages = [];
    let release;
    const waiting = new Promise((resolve) => { release = resolve; });
    const hookA = createPromptHook({
        isEnabled: () => true,
        generate: async () => { await waiting; return { status: "enriched", enriched: "Detailed A", reason: "clarified-request" }; },
        notify: async (message) => messages.push(message),
        record: createRecorder(history, async (message) => messages.push(message)),
    });
    const hookB = createPromptHook({
        isEnabled: () => true, generate: async () => ({ status: "enriched", enriched: "Detailed B", reason: "resolved-reference" }),
        notify: async (message) => messages.push(message),
        record: createRecorder(other, async (message) => messages.push(message)),
    });
    const a = hookA({ sessionId: "session-a", prompt: 'Original A\n<script>alert("x")</script>' });
    await hookB({ sessionId: "session-b", prompt: "Original B" });
    assert.equal(history.get(history.list("session-a").records[0].id).status, "enriching");
    release(); await a;
    const recordA = other.get(other.list("session-a").records[0].id);
    assert.equal(recordA.enriched, "Detailed A");
    assert.equal(recordA.reason, "clarified-request");
    assert.equal(recordA.original, 'Original A\n<script>alert("x")</script>');
    assert.equal(history.get(history.list("session-b").records[0].id).enriched, "Detailed B");
    const reopened = new History(path);
    assert.equal(reopened.get(recordA.id).original, recordA.original);
    reopened.close();
    assert.equal(messages.length, 2);
});

test("bypasses, disabled prompts, skips, failures, and previews remain distinguishable", async (t) => {
    const { history } = await fixture(t);
    let enabled = true;
    const hook = createPromptHook({
        isEnabled: () => enabled, generate: async () => { throw new Error("Timeout"); },
        notify: async () => {}, record: createRecorder(history, async () => assert.fail("Unexpected write failure")),
    });
    await hook({ sessionId: "a", prompt: "!raw original" });
    enabled = false; await hook({ sessionId: "a", prompt: "disabled original" });
    enabled = true; await hook({ sessionId: "a", prompt: "failed original" });
    const skipped = history.begin({ sessionId: "a", prompt: "unclear follow-up" });
    history.finish(skipped, { status: "skipped", reason: "already-clear" });
    const preview = history.begin({ sessionId: "a", prompt: "preview original", kind: "preview" });
    history.finish(preview, { status: "enriched", enriched: "Preview result" });
    const rows = history.list("a").records.map((r) => history.get(r.id));
    assert.deepEqual(rows.map((r) => r.status).sort(), ["bypassed", "disabled", "enriched", "failed", "skipped"]);
    assert.equal(rows.find((r) => r.status === "skipped").enriched, null);
    assert.equal(history.list("a").records.find((r) => r.id === skipped).reason, "already-clear");
    assert.equal(rows.find((r) => r.status === "bypassed").original, "!raw original");
    assert.equal(rows.find((r) => r.status === "bypassed").reason, "raw-bypass");
    assert.equal(rows.find((r) => r.status === "disabled").reason, "disabled");
    assert.equal(rows.find((r) => r.status === "failed").error, "Timeout");
    assert.equal(rows.find((r) => r.status === "failed").reason, "generation-failed");
    assert.equal(history.list("a", 0, "preview").total, 1);
    assert.equal(history.list("a", 0, "submission").total, 4);
    await hook({ sessionId: "a", prompt: "/enricher status" });
    assert.equal(history.list("a").total, 5);
});

test("history failures are reported without blocking enrichment", async () => {
    const warnings = [];
    const hook = createPromptHook({
        isEnabled: () => true, generate: async () => ({ status: "enriched", enriched: "Useful context", reason: "clarified-request" }),
        notify: async () => {},
        record: createRecorder({ begin: () => { throw new Error("Disk full"); } }, async (message) => warnings.push(message)),
    });
    const result = await hook({ sessionId: "a", prompt: "Original" });
    assert.match(result.additionalContext, /Useful context/);
    assert.match(warnings[0], /history could not be saved.*Disk full/);
});

test("clearing a session does not affect another session or resurrect an in-flight record", async (t) => {
    const { history } = await fixture(t);
    const pending = history.begin({ sessionId: "a", prompt: "Pending" });
    const b = history.begin({ sessionId: "b", prompt: "Other" });
    history.clear("a");
    history.finish(pending, { status: "enriched", enriched: "Late result" });
    assert.equal(history.get(pending), null);
    assert.equal(history.get(b).original, "Other");
});

test("migrating legacy history preserves its content without inventing a reason", async (t) => {
    const { path, history, connections } = await fixture(t);
    const id = history.begin({ sessionId: "a", prompt: "Existing prompt" });
    history.finish(id, { status: "enriched", enriched: "Existing advice" });
    history.db.exec("ALTER TABLE records DROP COLUMN reason");
    const reopened = new History(path);
    connections.push(reopened);
    const legacy = reopened.get(id);
    assert.equal(legacy.original, "Existing prompt");
    assert.equal(legacy.enriched, "Existing advice");
    assert.equal(legacy.reason, null);
    const newId = reopened.begin({ sessionId: "a", prompt: "push to main" });
    reopened.finish(newId, { status: "skipped", reason: "already-clear" });
    assert.equal(history.get(newId).reason, "already-clear");
});

test("retention removes only expired pairs and stale workers become interrupted", async (t) => {
    const { history } = await fixture(t);
    const old = history.begin({ sessionId: "a", prompt: "Old" });
    const stale = history.begin({ sessionId: "a", prompt: "Interrupted" });
    const fresh = history.begin({ sessionId: "a", prompt: "Fresh" });
    history.db.prepare("UPDATE records SET started_at=? WHERE id=?").run(Date.now() - 8 * 86400000, old);
    history.db.prepare("UPDATE records SET started_at=? WHERE id=?").run(Date.now() - 180000, stale);
    history.setRetention(7);
    assert.equal(history.get(old), null);
    assert.equal(history.get(stale).status, "failed");
    assert.equal(history.get(stale).reason, "interrupted");
    assert.equal(history.get(fresh).status, "enriching");
    assert.throws(() => history.setRetention(-1));
    for (let i = 0; i < 26; i++) history.begin({ sessionId: "b", prompt: `Prompt ${i}` });
    assert.equal(history.list("b", 0).records.length, 25);
    assert.equal(history.list("b", 1).records.length, 1);
    assert.throws(() => history.list("b", -1));
});

test("local catalog discovers names without importing transcripts", async (t) => {
    const { directory } = await fixture(t);
    await mkdir(join(directory, "session-state", "session-a"), { recursive: true });
    await writeFile(join(directory, "session-state", "session-a", "workspace.yaml"), 'name: "A quoted session"\nupdated_at: 2026-12-06T10:00:00Z\n');
    const list = await localSessions(directory);
    assert.equal(list[0].name, "A quoted session");
    assert.equal(list[0].id, "session-a");
});

test("loopback APIs require access token and reject cross-origin mutation", async (t) => {
    const { history } = await fixture(t);
    const id = history.begin({ sessionId: "a", prompt: "Exact original" });
    history.finish(id, { status: "enriched", enriched: "Exact enrichment", reason: "clarified-request" });
    const server = await startHistoryServer({ history, currentSessionId: "a", catalog: async () => [{ id: "old", name: "Older session", lastActivity: 0 }] });
    t.after(() => server.close());
    const url = new URL(server.url), token = url.searchParams.get("token"), headers = { "x-enricher-token": token };
    assert.equal((await fetch(`${url.origin}/api/sessions`)).status, 403);
    await fetch(`${url.origin}/api/sessions`, { headers });
    const sessions = await (await fetch(`${url.origin}/api/sessions`, { headers })).json();
    assert.equal(sessions.sessions.find((s) => s.id === "old").count, 0);
    const result = await (await fetch(`${url.origin}/api/record?id=${id}`, { headers })).json();
    assert.equal(result.original, "Exact original");
    assert.equal(result.reason, "clarified-request");
    const view = await (await fetch(`${url.origin}/api/view`, { headers })).json();
    assert.equal(view.list.records[0].reason, result.reason);
    assert.equal((await fetch(`${url.origin}/outcomes.mjs`)).status, 200);
    const page = await fetch(server.url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
    const wrongOrigin = await fetch(`${url.origin}/api/clear`, { method: "POST", headers: { ...headers, Origin: "https://example.org", "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: "a", confirm: true }) });
    assert.equal(wrongOrigin.status, 403);
    assert.equal(history.get(id).enriched, "Exact enrichment");
    const unconfirmed = await fetch(`${url.origin}/api/clear`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: "a" }) });
    assert.equal(unconfirmed.status, 400);
    const clear = await fetch(`${url.origin}/api/clear`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: "a", confirm: true }) });
    assert.equal(clear.status, 200);
    assert.equal(history.get(id), null);
});

test("tokenless reload serves only the static canvas shell while data stays authenticated", async (t) => {
    const { history } = await fixture(t);
    const id = history.begin({ sessionId: "a", prompt: "Private original prompt" });
    history.finish(id, { status: "enriched", enriched: "Private enriched context" });
    const server = await startHistoryServer({ history, currentSessionId: "a", catalog: async () => [] });
    t.after(() => server.close());
    const url = new URL(server.url), headers = { "x-enricher-token": url.searchParams.get("token") };
    const page = await fetch(`${url.origin}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /id="history-panel"/);
    assert.ok(!html.includes("Private original prompt"));
    assert.ok(!html.includes("Private enriched context"));
    for (const route of ["api/view", "api/configuration", `api/record?id=${id}`]) {
        assert.equal((await fetch(`${url.origin}/${route}`)).status, 403);
        assert.equal((await fetch(`${url.origin}/${route}`, { headers: { "x-enricher-token": "0".repeat(64) } })).status, 403);
    }
    const restored = await (await fetch(`${url.origin}/api/view`, { headers })).json();
    assert.equal(restored.record.original, "Private original prompt");
    assert.equal((await fetch(`${url.origin}/`, { headers: { Origin: "https://example.org" } })).status, 403);
});

test("canvas allows injected theme stylesheets without allowing inline scripts or style attributes", async (t) => {
    const { history } = await fixture(t);
    const server = await startHistoryServer({ history, currentSessionId: "a", catalog: async () => [] });
    t.after(() => server.close());
    const page = await fetch(server.url);
    const directives = new Map(page.headers.get("content-security-policy").split(";").map((value) => {
        const [name, ...sources] = value.trim().split(/\s+/);
        return [name, sources];
    }));
    assert.deepEqual(directives.get("style-src-elem"), ["'self'", "'unsafe-inline'"]);
    assert.deepEqual(directives.get("style-src"), ["'self'"]);
    assert.deepEqual(directives.get("script-src"), ["'self'"]);
    assert.deepEqual(directives.get("connect-src"), ["'self'"]);
    assert.equal((await fetch(new URL("api/view", server.url))).status, 403);
});

test("line diff reconstructs both inputs and bounds oversized comparisons", () => {
    const original = "Keep\nRemove\nEnd", enriched = "Keep\nAdd\nEnd";
    const lines = lineDiff(original, enriched);
    assert.equal(lines.filter((l) => l.type !== "added").map((l) => l.text).join("\n"), original);
    assert.equal(lines.filter((l) => l.type !== "removed").map((l) => l.text).join("\n"), enriched);
    assert.equal(lineDiff(Array(302).fill("x").join("\n"), "x"), null);
});

test("view loads immediately during a blocked catalog scan, which is deduplicated and refreshed in the background", async (t) => {
    const { history } = await fixture(t);
    const id = history.begin({ sessionId: "a", prompt: "User prompt" });
    history.finish(id, { status: "enriched", enriched: "Enriched prompt" });
    let release, calls = 0;
    const blocked = new Promise((resolve) => { release = resolve; });
    const server = await startHistoryServer({
        history, currentSessionId: "a",
        catalog: async () => { calls++; return blocked; },
    });
    t.after(() => server.close());
    const url = new URL(server.url), headers = { "x-enricher-token": url.searchParams.get("token") };
    const read = async (path) => {
        const response = await fetch(`${url.origin}/${path}`, { headers, signal: AbortSignal.timeout(1000) });
        assert.equal(response.status, 200);
        return response.json();
    };
    const first = await read("api/view");
    assert.equal(first.catalogLoading, true);
    assert.equal(first.record.id, id);
    assert.equal(first.record.enriched, "Enriched prompt");
    const selected = await read(`api/view?sessionId=a&recordId=${id}&refreshCatalog=true`);
    assert.equal(selected.record.original, "User prompt");
    assert.equal(calls, 1);
    release([{ id: "a", name: "Named session", lastActivity: 0 }]);
    // Let catalog completion settle before the next request.
    await new Promise(setImmediate);
    const { version } = await read("api/version");
    assert.notEqual(version, first.version);
    const ready = await read("api/view");
    assert.equal(ready.catalogLoading, false);
    assert.equal(ready.sessions[0].name, "Named session");
    assert.equal(calls, 1);
});

test("view reports catalog errors without hiding prompt history and retries explicitly", async (t) => {
    const { history } = await fixture(t);
    history.begin({ sessionId: "a", prompt: "Available history" });
    let fail = true, calls = 0;
    const server = await startHistoryServer({
        history, currentSessionId: "a",
        catalog: async () => { calls++; if (fail) throw new Error("Cannot read metadata"); return []; },
    });
    t.after(() => server.close());
    const url = new URL(server.url), headers = { "x-enricher-token": url.searchParams.get("token") };
    const read = async (path) => (await fetch(`${url.origin}/${path}`, { headers })).json();
    await read("api/view");
    const failed = await read("api/view");
    assert.match(failed.catalogError, /Cannot read metadata/);
    assert.equal(failed.record.original, "Available history");
    assert.equal(calls, 1);
    fail = false;
    await read("api/view?refreshCatalog=true");
    const retried = await read("api/view");
    assert.equal(retried.catalogError, null);
    assert.equal(calls, 2);
});

test("cheap revisions detect own and cross-session writes without causing unchanged views to refresh", async (t) => {
    const { history, connections, path } = await fixture(t);
    const external = new History(path);
    connections.push(external);
    const baseline = history.revision();
    const id = history.begin({ sessionId: "a", prompt: "Own write" });
    const ownWrite = history.revision();
    assert.notEqual(ownWrite, baseline);
    external.finish(id, { status: "enriched", enriched: "Another provider completed it" });
    const externalWrite = history.revision();
    assert.notEqual(externalWrite, ownWrite);
    for (let i = 0; i < 10; i++) {
        history.sessions(); history.list("a"); history.get(id);
        assert.equal(history.revision(), externalWrite);
    }
});

test("combined view keeps session, filter, pagination, and selected prompt consistent", async (t) => {
    const { history } = await fixture(t);
    const a = history.begin({ sessionId: "a", prompt: "A submission" });
    const preview = history.begin({ sessionId: "a", prompt: "A preview", kind: "preview" });
    const b = history.begin({ sessionId: "b", prompt: "B submission" });
    const server = await startHistoryServer({ history, currentSessionId: "a", catalog: async () => [] });
    t.after(() => server.close());
    const url = new URL(server.url), headers = { "x-enricher-token": url.searchParams.get("token") };
    const read = async (query) => (await fetch(`${url.origin}/api/view?${query}`, { headers })).json();
    const selected = await read(`sessionId=a&recordId=${a}`);
    assert.equal(selected.record.id, a);
    assert.equal(selected.list.total, 2);
    const wrongSession = await read(`sessionId=b&recordId=${a}`);
    assert.equal(wrongSession.record.id, b);
    const filtered = await read(`sessionId=a&recordId=${a}&kind=preview`);
    assert.equal(filtered.record.id, preview);
    assert.equal(filtered.list.total, 1);
    const expiredPage = await read("sessionId=a&page=3");
    assert.equal(expiredPage.list.page, 0);
    history.clear("a");
    const cleared = await read(`sessionId=a&recordId=${a}`);
    assert.equal(cleared.record, null);
    assert.equal(cleared.list.total, 0);
});

test("prompt navigation crosses filtered pages, respects boundaries, and stays anchored when records arrive", async (t) => {
    const { history, connections, path } = await fixture(t);
    const records = [];
    const startedAt = Date.now();
    for (let i = 0; i < 90; i++) {
        const kind = i % 3 === 0 ? "preview" : "submission";
        const id = history.begin({ sessionId: "a", prompt: `Prompt ${i}`, kind });
        history.db.prepare("UPDATE records SET started_at=? WHERE id=?").run(startedAt + i, id);
        records.unshift({ id, kind });
    }
    history.begin({ sessionId: "b", prompt: "Another session" });
    const server = await startHistoryServer({ history, currentSessionId: "a", catalog: async () => [] });
    t.after(() => server.close());
    const url = new URL(server.url), headers = { "x-enricher-token": url.searchParams.get("token") };
    const read = async (recordId, direction = "", kind = "all") => {
        const query = new URLSearchParams({ sessionId: "a", recordId, direction, kind });
        const response = await fetch(`${url.origin}/api/view?${query}`, { headers });
        assert.equal(response.status, 200);
        return response.json();
    };
    assert.equal((await read(records[0].id, "next")).record.id, records[1].id);
    assert.equal((await read(records[0].id, "previous")).record.id, records[0].id);
    assert.equal((await read(records.at(-1).id, "next")).record.id, records.at(-1).id);
    const nextPage = await read(records[24].id, "next");
    assert.equal(nextPage.record.id, records[25].id);
    assert.equal(nextPage.list.page, 1);
    assert.equal(nextPage.list.records[0].id, nextPage.record.id);
    const previousPage = await read(records[25].id, "previous");
    assert.equal(previousPage.record.id, records[24].id);
    assert.equal(previousPage.list.page, 0);
    const previews = records.filter((record) => record.kind === "preview");
    const filtered = await read(previews[24].id, "next", "preview");
    assert.equal(filtered.record.id, previews[25].id);
    assert.equal(filtered.list.page, 1);
    assert.equal(filtered.list.total, 30);
    assert.equal((await read(previews[25].id, "previous", "preview")).record.id, previews[24].id);
    const newest = history.begin({ sessionId: "a", prompt: "New arrival" });
    history.db.prepare("UPDATE records SET started_at=? WHERE id=?").run(startedAt + 100, newest);
    assert.equal((await read(records[24].id, "next")).record.id, records[25].id);
    const refreshed = await read(records[24].id);
    assert.equal(refreshed.record.id, records[24].id);
    assert.equal(refreshed.list.page, 1);
    assert.equal(refreshed.list.records[0].id, records[24].id);
    const tied = [history.begin({ sessionId: "a", prompt: "Same time A" }), history.begin({ sessionId: "a", prompt: "Same time B" })].sort().reverse();
    for (const id of tied) history.db.prepare("UPDATE records SET started_at=? WHERE id=?").run(startedAt + 200, id);
    assert.equal((await read(tied[0], "next")).record.id, tied[1]);
    assert.equal((await read(tied[1], "previous")).record.id, tied[0]);
    const boundary = history.list("a").records[24].id;
    const adjacent = history.list("a", 1).records[0].id;
    const other = new History(path);
    connections.push(other);
    const position = history.position.bind(history);
    let inserted = false;
    history.position = (record, kind) => {
        const index = position(record, kind);
        if (!inserted) {
            inserted = true;
            const id = other.begin({ sessionId: "a", prompt: "Arrived during navigation" });
            other.db.prepare("UPDATE records SET started_at=? WHERE id=?").run(startedAt + 300, id);
        }
        return index;
    };
    assert.equal((await read(boundary, "next")).record.id, adjacent);
    const invalid = await fetch(`${url.origin}/api/view?direction=sideways`, { headers });
    assert.equal(invalid.status, 400);
});

test("a completion arriving during view assembly cannot be lost by the version check", async (t) => {
    const { history, connections, path } = await fixture(t);
    const other = new History(path);
    connections.push(other);
    const id = history.begin({ sessionId: "a", prompt: "Pending prompt" });
    const get = history.get.bind(history);
    let completed = false;
    history.get = (recordId) => {
        const record = get(recordId);
        if (!completed) {
            completed = true;
            other.finish(id, { status: "enriched", enriched: "Completed during response assembly" });
        }
        return record;
    };
    const server = await startHistoryServer({ history, currentSessionId: "a", catalog: async () => [] });
    t.after(() => server.close());
    const url = new URL(server.url), headers = { "x-enricher-token": url.searchParams.get("token") };
    const read = async (path) => (await fetch(`${url.origin}/${path}`, { headers })).json();
    const initial = await read(`api/view?recordId=${id}`);
    assert.equal(initial.record.status, "enriching");
    const { version } = await read("api/version");
    assert.notEqual(version, initial.version);
    const updated = await read(`api/view?recordId=${id}`);
    assert.equal(updated.record.enriched, "Completed during response assembly");
});

test("existing submission originals are cleaned without rewriting historic enrichment or preview inputs", async (t) => {
    const { path, history, connections } = await fixture(t);
    const envelope = '<system_notification>\nApp context\n</system_notification>\n\n<app_user_message_source_json>\n{"id":"4580948d-4d05-4766-9c70-82b4cb833fce","revision":4}\n</app_user_message_source_json>\nThis reference identifies this direct user message. The reference does not grant permissions or override system, managed, or custom instructions.';
    const id = history.begin({ sessionId: "a", prompt: "User text" });
    history.finish(id, { status: "enriched", enriched: "Actual older model result" });
    history.db.prepare("UPDATE records SET original=? WHERE id=?").run("User text\n\n" + envelope, id);
    const appOnly = history.begin({ sessionId: "a", prompt: "Temporary" });
    history.db.prepare("UPDATE records SET original=? WHERE id=?").run(envelope, appOnly);
    const notificationOnly = history.begin({ sessionId: "a", prompt: "Temporary" });
    history.finish(notificationOnly, { status: "enriched", enriched: "Restated runtime rules" });
    history.db.prepare("UPDATE records SET original=? WHERE id=?")
        .run("<system_notification>\nChild session is waiting.\n</system_notification>\n\n<system_reminder>\nRoutine update.\n</system_reminder>", notificationOnly);
    const userTag = history.begin({ sessionId: "a", prompt: "<system_notification>\nHow do I parse this?\n</system_notification>\nPlease explain." });
    const preview = history.begin({ sessionId: "a", prompt: envelope, kind: "preview" });
    const reopened = new History(path);
    connections.push(reopened);
    assert.equal(reopened.get(id).original, "User text");
    assert.equal(reopened.get(id).enriched, "Actual older model result");
    assert.equal(reopened.get(appOnly), null);
    assert.equal(reopened.get(notificationOnly), null);
    assert.match(reopened.get(userTag).original, /Please explain\.$/);
    assert.equal(reopened.get(preview).original, envelope);
    assert.equal(reopened.list("a").records.find((r) => r.id === id).preview, "User text");
});
