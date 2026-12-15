import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { History } from "./history.mjs";
import { createUpdateChecker } from "./updates.mjs";
import { startHistoryServer } from "./server.mjs";

const day = 86400000;
const release = (tag_name = "v1.3.0", extra = {}) => ({
    ok: true, status: 200,
    json: async () => ({ tag_name, draft: false, prerelease: false, ...extra }),
});

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), "prompt-enricher-updates-"));
    const path = join(directory, "history.sqlite");
    const history = new History(path), connections = [history];
    t.after(async () => {
        for (const connection of connections) connection.close();
        await rm(directory, { recursive: true, force: true });
    });
    return { history, connections, path };
}

test("daily checks are shared across sessions and concurrent activation never waits on another process", async (t) => {
    const { history, connections, path } = await fixture(t);
    const other = new History(path);
    connections.push(other);
    let time = day, calls = 0, finish;
    const blocked = new Promise((resolve) => { finish = resolve; });
    const fetchRelease = async (url, options) => {
        calls++;
        assert.equal(url, "https://api.github.com/repos/sidanmor/copilot-prompt-enricher/releases/latest");
        assert.equal(options.credentials, "omit");
        assert.equal(options.redirect, "error");
        assert.equal(options.referrerPolicy, "no-referrer");
        assert.ok(options.signal instanceof AbortSignal);
        assert.equal(options.body, undefined);
        assert.equal(options.headers.Authorization, undefined);
        return blocked;
    };
    const checker = createUpdateChecker({ db: history.db, currentVersion: "1.2.0", now: () => time, fetchRelease });
    const second = createUpdateChecker({ db: other.db, currentVersion: "1.2.0", now: () => time, fetchRelease });
    const pending = checker.check();
    assert.equal(checker.check(), pending);
    assert.equal((await second.check()).available, false);
    assert.equal(calls, 1);
    finish(release());
    const result = await pending;
    assert.equal(result.available, true);
    assert.equal(result.latestVersion, "1.3.0");
    assert.equal(result.releaseUrl, "https://github.com/sidanmor/copilot-prompt-enricher/releases/tag/v1.3.0");
    assert.equal(second.status().available, true);
    time += day - 1;
    await second.check();
    assert.equal(calls, 1);
    time++;
    await second.check();
    assert.equal(calls, 2);
});

test("semantic comparison handles numeric segments, stable upgrades, build metadata, and downgrades", async (t) => {
    const { history } = await fixture(t);
    let time = 0;
    for (const [currentVersion, tag, available] of [
        ["1.9.0", "v1.10.0", true],
        ["1.9.9", "2.0.0", true],
        ["1.2.0", "v1.2.1", true],
        ["1.2.0-rc.1", "v1.2.0", true],
        ["1.2.0+local", "v1.2.0+release", false],
        ["1.2.0", "v1.2.0", false],
        ["2.0.0", "v1.10.0", false],
    ]) {
        time += day;
        const checker = createUpdateChecker({ db: history.db, currentVersion, now: () => time, fetchRelease: async () => release(tag) });
        const result = await checker.check();
        assert.equal(result.error, null, `${currentVersion}: ${tag}`);
        assert.equal(result.available, available, `${currentVersion}: ${tag}`);
    }
});

test("dismissal survives reopened providers, suppresses one version, and does not hide a later release", async (t) => {
    const { history, path, connections } = await fixture(t);
    let time = day, tag = "v1.3.0";
    const options = { currentVersion: "1.2.0", now: () => time, fetchRelease: async () => release(tag) };
    const checker = createUpdateChecker({ ...options, db: history.db });
    await checker.check();
    assert.throws(() => checker.dismiss("1.4.0"), { statusCode: 409 });
    assert.equal(checker.status().available, true);
    assert.equal(checker.dismiss("1.3.0").available, false);
    history.clear("a");
    assert.equal(checker.status().latestVersion, "1.3.0");
    assert.equal(checker.status().available, false);
    const other = new History(path);
    connections.push(other);
    const reopened = createUpdateChecker({ ...options, db: other.db });
    assert.equal((await reopened.check()).available, false);
    time += day;
    tag = "v1.4.0";
    assert.equal((await reopened.check()).available, true);
    assert.throws(() => checker.dismiss("1.3.0"), { statusCode: 409 });
    assert.equal(checker.status().available, true);
    const upgraded = createUpdateChecker({ ...options, db: history.db, currentVersion: "1.4.0" });
    assert.equal(upgraded.status().available, false);
});

test("missing releases are normal; rate limits, offline errors, and malformed releases are reported and cached", async (t) => {
    const { history } = await fixture(t);
    let time = day, calls = 0;
    const checker = createUpdateChecker({
        db: history.db, currentVersion: "1.2.0", now: () => time,
        fetchRelease: async () => { calls++; return { ok: false, status: 404, json: () => assert.fail("404 has no release") }; },
    });
    assert.equal((await checker.check()).error, null);
    assert.equal(checker.status().available, false);
    for (const [fetchRelease, message] of [
        [async () => ({ ok: false, status: 403 }), /HTTP 403/],
        [async () => { throw new Error("Offline"); }, /Offline/],
        [async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("Invalid JSON"); } }), /Invalid JSON/],
        [async () => release("v01.3.0"), /semantic versioning/],
        [async () => release("latest"), /semantic versioning/],
        [async () => release("v1.3.0", { draft: true }), /stable, published/],
        [async () => release("v1.3.0", { prerelease: true }), /stable, published/],
        [async () => release("v1.3.0-rc.1"), /stable, published/],
    ]) {
        time += day;
        const failing = createUpdateChecker({ db: history.db, currentVersion: "1.2.0", now: () => time, fetchRelease });
        const result = await failing.check();
        assert.match(result.error, message);
        assert.equal(result.available, false);
        await checker.check();
        assert.equal(calls, 1, "failed attempts are also throttled across sessions");
    }
    time += day;
    const recovered = createUpdateChecker({ db: history.db, currentVersion: "1.2.0", now: () => time, fetchRelease: async () => release() });
    assert.equal((await recovered.check()).error, null);
    assert.equal(recovered.status().available, true);
    time += day;
    const offline = createUpdateChecker({
        db: history.db, currentVersion: "1.2.0", now: () => time,
        fetchRelease: async () => { throw new Error("Offline"); },
    });
    const cached = await offline.check();
    assert.match(cached.error, /Offline/);
    assert.equal(cached.available, true, "last known release remains usable offline");
});

test("release requests use a five-second timeout and surface cancellation without rejecting enrichment", async (t) => {
    const { history } = await fixture(t);
    const controller = new AbortController();
    t.mock.method(AbortSignal, "timeout", (milliseconds) => {
        assert.equal(milliseconds, 5000);
        return controller.signal;
    });
    const checker = createUpdateChecker({
        db: history.db, currentVersion: "1.2.0",
        fetchRelease: async (_url, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    });
    const checking = checker.check();
    controller.abort(new DOMException("Release check timed out", "TimeoutError"));
    assert.match((await checking).error, /timed out/);
    assert.equal(checker.status().available, false);
});

test("history stays responsive during checks and dismissal is authenticated, origin-protected, and shared", async (t) => {
    const { history } = await fixture(t);
    history.begin({ sessionId: "a", prompt: "History remains available" });
    let finish;
    const updates = createUpdateChecker({
        db: history.db, currentVersion: "1.2.0",
        fetchRelease: () => new Promise((resolve) => { finish = resolve; }),
    });
    const server = await startHistoryServer({ history, currentSessionId: "a", catalog: async () => [], updates });
    t.after(() => server.close());
    const url = new URL(server.url), headers = { "x-enricher-token": url.searchParams.get("token") };
    const checking = updates.check();
    const read = async () => {
        const response = await fetch(`${url.origin}/api/view`, { headers, signal: AbortSignal.timeout(1000) });
        assert.equal(response.status, 200);
        return response.json();
    };
    const first = await read();
    assert.equal(first.record.original, "History remains available");
    assert.equal(first.update.available, false);
    finish(release("v1.3.0", { html_url: "https://example.org/untrusted" }));
    await checking;
    const ready = await read();
    assert.notEqual(ready.version, first.version);
    assert.equal(ready.update.available, true);
    assert.match(ready.update.releaseUrl, /^https:\/\/github\.com\/sidanmor\/copilot-prompt-enricher\/releases\/tag\//);
    const dismiss = (extraHeaders, version = "1.3.0") => fetch(`${url.origin}/api/updates/dismiss`, {
        method: "POST", headers: { "Content-Type": "application/json", ...extraHeaders },
        body: JSON.stringify({ version }),
    });
    assert.equal((await dismiss({})).status, 403);
    assert.equal((await dismiss({ ...headers, Origin: "https://example.org" })).status, 403);
    assert.equal((await dismiss(headers, "1.4.0")).status, 409);
    assert.equal((await read()).update.available, true);
    const dismissed = await dismiss(headers);
    assert.equal(dismissed.status, 200);
    assert.equal((await dismissed.json()).available, false);
    const latest = await read();
    assert.equal(latest.update.available, false);
    assert.equal(latest.record.original, "History remains available");
});
