import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ConfigurationError, validateConfiguration, validatePreviewPrompt } from "./configuration.mjs";

export async function startHistoryServer({ history, currentSessionId, catalog, preview, models }) {
    const token = randomBytes(32).toString("hex");
    const assets = new Map(await Promise.all([
        ["", "ui.html", "text/html; charset=utf-8"],
        ["ui.js", "ui.js", "text/javascript; charset=utf-8"],
        ["ui.css", "ui.css", "text/css; charset=utf-8"],
        ["diff.mjs", "diff.mjs", "text/javascript; charset=utf-8"],
        ["configuration.mjs", "configuration.mjs", "text/javascript; charset=utf-8"],
        ["outcomes.mjs", "outcomes.mjs", "text/javascript; charset=utf-8"],
    ].map(async ([route, file, type]) => [route, { type, body: await readFile(new URL(file, import.meta.url)) }])));
    let cachedCatalog = [];
    let catalogTime = 0;
    let catalogPending;
    let catalogError = null;
    let catalogRevision = 0;
    function refreshCatalog(force = false) {
        if (catalogPending || (!force && Date.now() - catalogTime < 30000)) return;
        // Discovery never blocks prompt selection or the first history response.
        catalogPending = Promise.resolve().then(catalog).then((sessions) => {
            cachedCatalog = sessions;
            catalogError = null;
        }, (error) => {
            catalogError = `Session names could not be refreshed: ${error.message}`;
        }).finally(() => {
            catalogTime = Date.now();
            catalogRevision++;
            catalogPending = null;
        });
    }
    const revision = () => `${history.revision()}:${catalogRevision}`;
    function sessionSnapshot(forceCatalog = false) {
        refreshCatalog(forceCatalog);
        const merged = new Map(cachedCatalog.map((item) => [item.id, { ...item, count: 0, enrichedCount: 0 }]));
        for (const item of history.sessions()) merged.set(item.id, { ...merged.get(item.id), name: merged.get(item.id)?.name || item.id, ...item });
        if (!merged.has(currentSessionId)) merged.set(currentSessionId, { id: currentSessionId, name: "Current session", count: 0, enrichedCount: 0, lastActivity: 0 });
        return {
            currentSessionId, retentionDays: history.retention(),
            sessions: [...merged.values()].sort((a, b) => b.lastActivity - a.lastActivity),
            catalogLoading: !!catalogPending, catalogError,
        };
    }
    let origin;
    let previewing = false;
    let modelsPending;
    const server = createServer(async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        // The app mirrors its theme through inline stylesheets, not inline scripts.
        res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; style-src-elem 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'");
        const json = (status, value) => {
            res.writeHead(status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(value));
        };
        try {
            if (req.headers.host !== new URL(origin).host) return json(403, { error: "Invalid host." });
            if (req.headers.origin && req.headers.origin !== origin) return json(403, { error: "Invalid origin." });
            const url = new URL(req.url, origin);
            const route = url.pathname.slice(1);
            if (req.method === "GET" && route === "favicon.ico") {
                res.writeHead(204);
                return res.end();
            }
            // The static shell can reload without a URL token; all data APIs still require it.
            if (req.method === "GET" && assets.has(route)) {
                const asset = assets.get(route);
                res.writeHead(200, { "Content-Type": asset.type });
                return res.end(asset.body);
            }
            const supplied = req.headers["x-enricher-token"] || url.searchParams.get("token") || "";
            if (typeof supplied !== "string" || !/^[0-9a-f]{64}$/.test(supplied) ||
                !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) return json(403, { error: "Invalid access token." });
            if (req.method === "GET" && route === "api/sessions") {
                return json(200, sessionSnapshot());
            }
            if (req.method === "GET" && route === "api/version") {
                refreshCatalog();
                return json(200, { version: revision() });
            }
            if (req.method === "GET" && route === "api/configuration") return json(200, history.configuration());
            if (req.method === "GET" && route === "api/models") {
                if (!models) return json(503, { error: "Model discovery is unavailable in this host." });
                if (!modelsPending) modelsPending = Promise.resolve().then(models).finally(() => { modelsPending = null; });
                return json(200, { models: await modelsPending });
            }
            if (req.method === "GET" && route === "api/view") {
                // A concurrent write during assembly must remain visible to the next version check.
                const version = revision();
                const snapshot = sessionSnapshot(url.searchParams.get("refreshCatalog") === "true");
                const sessionId = url.searchParams.get("sessionId") || currentSessionId;
                const kind = url.searchParams.get("kind") || "all";
                const direction = url.searchParams.get("direction") || "";
                if (!["", "previous", "next"].includes(direction)) return json(400, { error: "Invalid prompt navigation direction." });
                let list, record;
                history.maintain();
                // Keep the selected prompt, its rank, and its page in one read snapshot.
                history.db.exec("BEGIN");
                try {
                    list = history.list(sessionId, Number(url.searchParams.get("page") || 0), kind);
                    if (list.page > 0 && !list.records.length) {
                        list = history.list(sessionId, Math.max(0, Math.ceil(list.total / list.pageSize) - 1), kind);
                    }
                    const recordId = url.searchParams.get("recordId");
                    record = recordId ? history.get(recordId) : null;
                    if (record && record.sessionId === sessionId && (kind === "all" || record.kind === kind)) {
                        const offset = direction === "previous" ? -1 : direction === "next" ? 1 : 0;
                        const position = Math.max(0, Math.min(list.total - 1, history.position(record, kind) + offset));
                        const recordPage = Math.floor(position / list.pageSize);
                        if (recordPage !== list.page) list = history.list(sessionId, recordPage, kind);
                        if (direction) {
                            const target = list.records[position % list.pageSize];
                            record = target ? history.get(target.id) : null;
                        }
                    } else record = null;
                    if (!record) {
                        record = list.records[0] ? history.get(list.records[0].id) : null;
                    }
                } finally {
                    history.db.exec("ROLLBACK");
                }
                const view = { ...snapshot, sessionId, list, record, version };
                try { view.configuration = history.configuration(); }
                catch (error) {
                    if (!(error instanceof ConfigurationError)) throw error;
                    view.configurationError = error.message;
                }
                return json(200, view);
            }
            if (req.method === "GET" && route === "api/records") {
                return json(200, history.list(url.searchParams.get("sessionId"), Number(url.searchParams.get("page") || 0), url.searchParams.get("kind") || "all"));
            }
            if (req.method === "GET" && route === "api/record") return json(200, history.get(url.searchParams.get("id")));
            if (req.method === "POST" && ["api/clear", "api/retention", "api/configuration", "api/preview"].includes(route)) {
                if (req.headers["content-type"] !== "application/json") return json(415, { error: "JSON body required." });
                const chunks = [];
                let length = 0;
                const limit = ["api/configuration", "api/preview"].includes(route) ? 65536 : 4096;
                for await (const chunk of req) {
                    length += chunk.length;
                    if (length > limit) return json(413, { error: "Request too large." });
                    chunks.push(chunk);
                }
                let input;
                try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
                catch (error) {
                    if (error instanceof SyntaxError) return json(400, { error: "Invalid JSON body." });
                    throw error;
                }
                if (!input || typeof input !== "object" || Array.isArray(input)) return json(400, { error: "JSON object required." });
                if (route === "api/configuration") return json(200, history.saveConfiguration(input.config, input.expectedRevision));
                if (route === "api/preview") {
                    validatePreviewPrompt(input.prompt);
                    const config = validateConfiguration(input.config);
                    if (!preview) return json(503, { error: "AI preview is unavailable in this host." });
                    if (previewing) return json(409, { error: "A preview is already running in this panel. Wait for it to finish." });
                    previewing = true;
                    try { return json(200, await preview({ prompt: input.prompt, config })); }
                    finally { previewing = false; }
                }
                if (route === "api/clear") {
                    if (input.confirm !== true) return json(400, { error: "Confirmation required." });
                    history.clear(input.sessionId);
                } else history.setRetention(input.days);
                return json(200, { updated: true });
            }
            return json(404, { error: "Not found." });
        } catch (error) {
            json(error instanceof ConfigurationError ? error.statusCode : 500, { error: error.message });
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    return {
        url: `${origin}/?token=${token}`,
        close: () => new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
            server.closeIdleConnections();
        }),
    };
}
