import { lineDiff } from "./diff.mjs";

const $ = (id) => document.getElementById(id);
const token = new URL(location.href).searchParams.get("token") || sessionStorage.getItem("enricher-token");
if (token) sessionStorage.setItem("enricher-token", token);
history.replaceState(null, "", location.pathname);
let sessions = [], selectedSession, selectedRecord, record, page = 0, revision = 0;
let controller, viewVersion = "", pollTimer;
let disposed = false;
let sessionSignature = "", recordSignature = "", detailSignature = "";
const date = (value) => new Date(value).toLocaleString();
function showError(error) { $("error").hidden = false; $("error").textContent = error.message; }
async function api(path, body, signal) {
    const response = await fetch(path, {
        headers: { "x-enricher-token": token, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
}
function button(title, subtitle, active, action) {
    const node = document.createElement("button");
    node.type = "button";
    node.title = title;
    node.setAttribute("aria-current", String(active));
    const strong = document.createElement("strong"), small = document.createElement("small");
    strong.textContent = title;
    small.textContent = subtitle;
    node.append(strong, small);
    node.addEventListener("click", action);
    return node;
}
function renderSessions() {
    const query = $("search").value.toLowerCase();
    const filtered = sessions.filter((s) => (s.name + s.id).toLowerCase().includes(query) && (!$("recorded-only").checked || s.count));
    $("session-count").textContent = filtered.length;
    const signature = JSON.stringify([filtered, selectedSession]);
    if (signature !== sessionSignature) {
        sessionSignature = signature;
        $("session-list").replaceChildren(...filtered.slice(0, 150).map((s) => button(
        s.name, s.count ? `${s.count} records / ${s.enrichedCount} enriched` : "History unavailable",
        s.id === selectedSession, () => {
            selectedSession = s.id; selectedRecord = null; record = null; page = 0;
            renderDetail();
            renderSessions(); refresh();
        },
        )));
        if (filtered.length > 150) {
            const note = document.createElement("p");
            note.textContent = "Showing 150 sessions. Search to narrow the list.";
            $("session-list").append(note);
        }
    }
    const selected = sessions.find((s) => s.id === selectedSession);
    $("session-name").textContent = selected?.name || "Session";
    $("session-note").textContent = selected?.count ? "Original prompts and their enriched context. Updates automatically." : "No recorded pairs. Older history is not reconstructed; this session may not have recording enabled.";
    $("clear").disabled = !selected?.count;
}
function renderDetail() {
    const signature = JSON.stringify([record, $("show-diff").checked]);
    if (signature === detailSignature) return;
    detailSignature = signature;
    $("detail").hidden = !record;
    $("empty").hidden = !!record;
    if (!record) return;
    $("status").textContent = record.status;
    $("status").dataset.status = record.status;
    $("record-meta").textContent = `${date(record.startedAt)} / ${record.kind}${record.durationMs === null ? "" : ` / ${(record.durationMs / 1000).toFixed(1)}s`}`;
    $("record-meta").title = `Instruction version: ${record.instructionVersion}`;
    $("original").textContent = record.original;
    const absent = {
        enriching: "Enrichment in progress...",
        bypassed: "Bypassed with !raw. No enriched context was generated.",
        disabled: "Enrichment was disabled. The original prompt was used.",
        failed: `Enrichment failed. The original prompt was used.\n${record.error || ""}`,
    };
    $("enriched").textContent = record.enriched ?? absent[record.status] ?? "No enrichment available.";
    $("copy-enriched").disabled = record.enriched === null;
    $("show-diff").disabled = record.enriched === null;
    $("diff").hidden = !$("show-diff").checked || record.enriched === null;
    $("diff").replaceChildren();
    if (!$("diff").hidden) {
        const lines = lineDiff(record.original, record.enriched);
        if (!lines) $("diff").textContent = "Diff unavailable for prompts over 300 lines. Both full texts remain visible above.";
        else for (const line of lines) {
            const span = document.createElement("span");
            span.className = line.type;
            span.textContent = `${line.type === "added" ? "+ " : line.type === "removed" ? "- " : "  "}${line.text}\n`;
            $("diff").append(span);
        }
    }
}
function renderRecords(list) {
    $("record-count").textContent = list.total;
    const signature = JSON.stringify([list.records, selectedRecord]);
    if (signature !== recordSignature) {
        recordSignature = signature;
        $("record-list").replaceChildren(...list.records.map((r) => button(
            r.preview || "(empty prompt)", `${r.status} / ${r.kind} / ${date(r.startedAt)}`, r.id === selectedRecord,
            () => {
                selectedRecord = r.id; record = null;
                renderDetail(); renderRecords(list); refresh();
            },
        )));
    }
    $("page").textContent = list.total ? `${page + 1} / ${Math.ceil(list.total / list.pageSize)}` : "0 / 0";
    $("previous").disabled = page === 0;
    $("next").disabled = (page + 1) * list.pageSize >= list.total;
}
async function refresh({ forceCatalog = false } = {}) {
    const current = ++revision;
    controller?.abort();
    const request = new AbortController();
    controller = request;
    $("refresh").textContent = "Refreshing...";
    $("refresh").setAttribute("aria-busy", "true");
    try {
        const query = new URLSearchParams({
            sessionId: selectedSession || "", recordId: selectedRecord || "",
            page: String(page), kind: $("kind").value, refreshCatalog: String(forceCatalog),
        });
        const data = await api(`api/view?${query}`, undefined, request.signal);
        if (current !== revision) return;
        sessions = data.sessions;
        selectedSession = data.sessionId;
        selectedRecord = data.record?.id;
        record = data.record;
        page = data.list.page;
        viewVersion = data.version;
        if (document.activeElement !== $("retention")) $("retention").value = String(data.retentionDays);
        renderSessions();
        renderRecords(data.list);
        renderDetail();
        $("sync-status").textContent = data.catalogLoading ? "Loading session names..." : "Local history";
        if (data.catalogError) showError(new Error(data.catalogError));
        else $("error").hidden = true;
    } catch (error) {
        if (!request.signal.aborted && current === revision) showError(error);
    }
    finally {
        if (current === revision) {
            controller = null;
            $("refresh").textContent = "Refresh";
            $("refresh").setAttribute("aria-busy", "false");
        }
    }
}
async function checkForChanges() {
    try {
        if (!disposed && !document.hidden && !controller) {
            const current = revision;
            const { version } = await api("api/version");
            if (current === revision && !controller && version !== viewVersion) await refresh();
        }
    } catch (error) { showError(error); }
    finally { if (!disposed) pollTimer = setTimeout(checkForChanges, 500); }
}
$("search").addEventListener("input", renderSessions);
$("recorded-only").addEventListener("change", renderSessions);
$("refresh").addEventListener("click", () => refresh({ forceCatalog: true }));
$("show-diff").addEventListener("change", renderDetail);
$("kind").addEventListener("change", () => { page = 0; selectedRecord = null; refresh(); });
for (const [id, delta] of [["previous", -1], ["next", 1]]) $(id).addEventListener("click", () => { page += delta; selectedRecord = null; refresh(); });
for (const [id, field] of [["copy-original", "original"], ["copy-enriched", "enriched"]]) {
    $(id).addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(record[field]); $("copy-result").textContent = "Copied."; }
        catch (error) { showError(new Error(`Could not copy: ${error.message}. Select the text to copy manually.`)); }
    });
}
$("clear").addEventListener("click", async () => {
    if (!confirm(`Delete recorded prompt pairs for "${$("session-name").textContent}" on this device? This does not delete the Copilot session.`)) return;
    try {
        await api("api/clear", { sessionId: selectedSession, confirm: true });
        selectedRecord = null; page = 0; await refresh();
    } catch (error) { showError(error); }
});
$("retention").addEventListener("change", async () => {
    const days = Number($("retention").value);
    if (!confirm(`Set retention to ${days ? `${days} days` : "until manually cleared"}? Older stored prompt pairs may be deleted immediately.`)) { refresh(); return; }
    try { await api("api/retention", { days }); await refresh(); }
    catch (error) { showError(error); }
});
refresh();
pollTimer = setTimeout(checkForChanges, 500);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
addEventListener("pagehide", () => { disposed = true; clearTimeout(pollTimer); controller?.abort(); });
