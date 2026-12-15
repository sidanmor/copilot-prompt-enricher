import { lineDiff } from "./diff.mjs";
import { CAPABILITIES, CUSTOM_INSTRUCTIONS_LIMIT, PREVIEW_PROMPT_LIMIT, defaultConfiguration, validateConfiguration, validatePreviewPrompt } from "./configuration.mjs";

const $ = (id) => document.getElementById(id);
const token = new URL(location.href).searchParams.get("token") || sessionStorage.getItem("enricher-token");
if (token) sessionStorage.setItem("enricher-token", token);
history.replaceState(null, "", location.pathname);
let sessions = [], selectedSession, selectedRecord, record, page = 0, revision = 0;
let controller, viewVersion = "", pollTimer;
let disposed = false;
let sessionSignature = "", recordSignature = "", detailSignature = "";
let updateSignature = "", availableUpdate;
let currentList;
let baseConfiguration, latestConfiguration, settingsDirty = false, settingsBusy = "", previewingSettings = false;
let availableModels = [], modelsLoaded = false, modelsLoading = false;
const date = (value) => new Date(value).toLocaleString();
function showError(error) { $("error").hidden = false; $("error").textContent = error.message; }
async function api(path, body, signal, timeout = 10000) {
    const response = await fetch(path, {
        headers: { "x-enricher-token": token, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    });
    const data = await response.json();
    if (!response.ok) {
        const error = new Error(data.error || `Request failed (${response.status}).`);
        error.status = response.status;
        throw error;
    }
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
    const snapshot = record.configuration;
    $("record-settings-summary").textContent = snapshot
        ? `${snapshot.revision === null ? "Unsaved draft" : `Saved revision ${snapshot.revision}`} / ${record.instructionVersion}`
        : "Settings not recorded for this entry.";
    $("record-settings-text").hidden = !snapshot;
    $("record-settings-text").textContent = snapshot
        ? [...CAPABILITIES.map(({ id, label }) => `${snapshot.config.capabilities[id] ? "On" : "Off"}: ${label}`),
            "", `Enrichment model: ${snapshot.config.model ?? "auto (legacy default)"}`,
            "", "Additional instructions:", snapshot.config.customInstructions || "(none)"].join("\n")
        : "";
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
    currentList = list;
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
    updatePromptNavigation();
}
function renderUpdate(update) {
    const signature = JSON.stringify(update ?? null);
    if (signature === updateSignature) return;
    updateSignature = signature;
    availableUpdate = update?.available ? update : null;
    $("update-banner").hidden = !availableUpdate;
    $("update-error").hidden = !update?.error;
    $("update-error-message").textContent = update?.error ? `${update.error} Checks are limited to once every 24 hours.` : "";
    $("update-feedback").textContent = "";
    if (!availableUpdate) return;
    $("update-message").textContent = `Prompt Enricher ${update.latestVersion} is available (installed: ${update.currentVersion}).`;
    $("update-release").href = update.releaseUrl;
}
function updatePromptNavigation() {
    const index = currentList?.records.findIndex((item) => item.id === selectedRecord) ?? -1;
    const position = index < 0 ? -1 : currentList.page * currentList.pageSize + index;
    const total = currentList?.total || 0;
    $("page").textContent = `${position + 1} / ${total}`;
    $("previous").disabled = !!controller || position <= 0;
    $("next").disabled = !!controller || position < 0 || position + 1 >= total;
}
async function refresh({ forceCatalog = false, direction = "" } = {}) {
    const current = ++revision;
    controller?.abort();
    const request = new AbortController();
    controller = request;
    updatePromptNavigation();
    $("refresh").textContent = "Refreshing...";
    $("refresh").setAttribute("aria-busy", "true");
    try {
        const query = new URLSearchParams({
            sessionId: selectedSession || "", recordId: selectedRecord || "",
            page: String(page), kind: $("kind").value, refreshCatalog: String(forceCatalog), direction,
        });
        const data = await api(`api/view?${query}`, undefined, request.signal);
        if (current !== revision) return;
        acceptConfiguration(data.configuration);
        renderUpdate(data.update);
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
    } finally {
        if (current === revision) {
            controller = null;
            updatePromptNavigation();
            $("refresh").textContent = "Refresh";
            $("refresh").setAttribute("aria-busy", "false");
        }
    }
}
function readDraft() {
    return {
        schemaVersion: 2,
        model: $("enrichment-model").value,
        capabilities: Object.fromEntries(CAPABILITIES.map(({ id }) => [id, $(`capability-${id}`).checked])),
        customInstructions: $("custom-instructions").value,
    };
}
function writeDraft(config) {
    renderModelOptions(config.model);
    for (const { id } of CAPABILITIES) $(`capability-${id}`).checked = config.capabilities[id];
    $("custom-instructions").value = config.customInstructions;
}
function populateDraft(snapshot) {
    baseConfiguration = structuredClone(snapshot);
    writeDraft(snapshot.config);
    settingsDirty = false;
}
function updateSettingsState() {
    const conflict = baseConfiguration && latestConfiguration.revision !== baseConfiguration.revision;
    const busy = Boolean(settingsBusy);
    $("settings-fields").disabled = !baseConfiguration || busy;
    $("save-settings").disabled = !settingsDirty || busy || conflict;
    $("discard-settings").disabled = !baseConfiguration || busy || (!settingsDirty && !conflict);
    $("reset-settings").disabled = !baseConfiguration || busy;
    $("refresh-models").disabled = !baseConfiguration || busy || modelsLoading;
    $("preview-settings").disabled = !baseConfiguration || previewingSettings || busy || !$("sample-prompt").value.trim();
    $("custom-count").textContent = `${$("custom-instructions").value.length} / ${CUSTOM_INSTRUCTIONS_LIMIT}`;
    const model = $("enrichment-model").value;
    $("model-notice").hidden = !modelsLoaded || model === "auto" || availableModels.some((item) => item.id === model);
    if (baseConfiguration) {
        $("settings-state").textContent = settingsBusy
            || (conflict ? "Changed in another panel. Your draft is preserved; discard to load the latest settings."
                : settingsDirty ? "Unsaved changes" : `Saved revision ${baseConfiguration.revision}`);
    }
}
function acceptConfiguration(snapshot) {
    latestConfiguration = snapshot;
    if (!baseConfiguration || (!settingsDirty && !settingsBusy)) populateDraft(snapshot);
    updateSettingsState();
}
function showSettingsError(error) {
    $("settings-error").textContent = error.message;
    $("settings-error").hidden = false;
}
function renderModelOptions(model) {
    const options = [new Option("Auto (default)", "auto"),
        ...availableModels.map((item) => new Option(`${item.name} (${item.id})`, item.id))];
    if (!options.some((option) => option.value === model)) options.push(new Option(`${model} (not in current list)`, model));
    $("enrichment-model").replaceChildren(...options);
    $("enrichment-model").value = model;
}
async function loadModels() {
    if (modelsLoading) return;
    modelsLoading = true;
    $("models-error").hidden = true;
    $("models-state").textContent = "Loading models from the signed-in CLI account...";
    updateSettingsState();
    try {
        const data = await api("api/models", undefined, undefined, 20000);
        availableModels = data.models;
        modelsLoaded = true;
        renderModelOptions($("enrichment-model").value);
        $("models-state").textContent = availableModels.length
            ? `${availableModels.length} models loaded from the signed-in CLI account.`
            : "No additional models returned. Auto remains available.";
    } catch (error) {
        $("models-error").textContent = `Could not load models: ${error.message}`;
        $("models-error").hidden = false;
        $("models-state").textContent = "Your model choice is unchanged. Use Refresh models to retry.";
    } finally {
        modelsLoading = false;
        updateSettingsState();
    }
}
$("refresh-models").addEventListener("click", loadModels);
for (const item of CAPABILITIES) {
    const label = document.createElement("label");
    label.className = "capability";
    const input = document.createElement("input"), content = document.createElement("span");
    input.type = "checkbox"; input.id = `capability-${item.id}`;
    const title = document.createElement("strong"), help = document.createElement("small");
    title.textContent = item.label; help.textContent = item.description;
    content.append(title, help); label.append(input, content);
    $(item.default ? "core-capabilities" : "optional-capabilities").append(label);
}
$("custom-instructions").maxLength = CUSTOM_INSTRUCTIONS_LIMIT;
$("sample-prompt").maxLength = PREVIEW_PROMPT_LIMIT;
$("settings-form").addEventListener("input", () => {
    settingsDirty = JSON.stringify(readDraft()) !== JSON.stringify(baseConfiguration.config);
    updateSettingsState();
});
$("sample-prompt").addEventListener("input", updateSettingsState);
$("settings-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if ($("save-settings").disabled) return;
    $("settings-error").hidden = true;
    settingsBusy = "Saving..."; updateSettingsState();
    try {
        const snapshot = await api("api/configuration", {
            config: validateConfiguration(readDraft()), expectedRevision: baseConfiguration.revision,
        });
        latestConfiguration = snapshot; populateDraft(snapshot);
    } catch (error) {
        showSettingsError(error);
        if (error.status === 409) {
            try { latestConfiguration = await api("api/configuration"); }
            catch (readError) { showSettingsError(new Error(`${error.message} Could not reload settings: ${readError.message}`)); }
        }
    } finally { settingsBusy = ""; updateSettingsState(); }
});
$("discard-settings").addEventListener("click", async () => {
    if (settingsDirty && !confirm("Discard your unsaved enrichment settings and load the latest saved settings?")) return;
    settingsBusy = "Loading saved settings..."; updateSettingsState();
    try {
        latestConfiguration = await api("api/configuration");
        populateDraft(latestConfiguration);
        $("settings-error").hidden = true;
    } catch (error) { showSettingsError(error); }
    finally { settingsBusy = ""; updateSettingsState(); }
});
$("reset-settings").addEventListener("click", () => {
    writeDraft(defaultConfiguration());
    settingsDirty = JSON.stringify(readDraft()) !== JSON.stringify(baseConfiguration.config);
    updateSettingsState();
});
$("preview-settings").addEventListener("click", async () => {
    if ($("preview-settings").disabled) return;
    $("settings-error").hidden = true;
    $("settings-preview").hidden = true;
    previewingSettings = true; updateSettingsState();
    $("preview-state").textContent = "Generating a preview with your current draft...";
    try {
        const config = validateConfiguration(readDraft()), prompt = validatePreviewPrompt($("sample-prompt").value);
        const result = await api("api/preview", { prompt, config }, undefined, 45000);
        $("sample-original").textContent = result.original;
        $("sample-enriched").textContent = result.enriched;
        $("settings-preview").hidden = false;
        $("preview-state").textContent = JSON.stringify(readDraft()) === JSON.stringify(config) && $("sample-prompt").value === prompt
            ? "Preview complete. Settings were not saved; the sample was not submitted as a task."
            : "Preview uses the draft captured when it started. Your draft or sample has since changed.";
    } catch (error) {
        showSettingsError(error);
        $("preview-state").textContent = "Preview failed. Your saved settings and main session are unchanged.";
    } finally { previewingSettings = false; updateSettingsState(); }
});
function showSettings(open) {
    $("settings-toggle").setAttribute("aria-expanded", String(open));
    $("history-panel").hidden = open;
    $("settings-panel").hidden = !open;
    $(open ? "back-to-history" : "settings-toggle").focus();
    if (open && !modelsLoaded) loadModels();
}
$("settings-toggle").addEventListener("click", () => showSettings($("settings-panel").hidden));
$("back-to-history").addEventListener("click", () => showSettings(false));
function setupListResizer({ resizerId, panelId, property, defaultWidth, availableWidth, onResize = () => {} }) {
    const resizer = $(resizerId);
    let preferredWidth, drag;
    function update() {
        const min = Number(resizer.getAttribute("aria-valuemin"));
        const max = Math.max(min, Math.min(420, Math.floor(availableWidth() * 0.45)));
        const width = Math.max(min, Math.min(max, preferredWidth ?? defaultWidth()));
        resizer.setAttribute("aria-valuemax", String(max));
        resizer.setAttribute("aria-valuenow", String(width));
        resizer.setAttribute("aria-valuetext", `${width} pixels`);
        document.documentElement.style.setProperty(property, `${width}px`);
    }
    resizer.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        drag = { pointerId: event.pointerId, x: event.clientX, width: $(panelId).getBoundingClientRect().width };
        resizer.setPointerCapture(event.pointerId);
        resizer.focus();
        document.documentElement.classList.add("resizing-lists");
    });
    resizer.addEventListener("pointermove", (event) => {
        if (drag?.pointerId !== event.pointerId) return;
        preferredWidth = Math.round(drag.width + event.clientX - drag.x);
        update(); onResize();
    });
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
        resizer.addEventListener(name, (event) => {
            if (drag?.pointerId !== event.pointerId) return;
            drag = null;
            preferredWidth = Number(resizer.getAttribute("aria-valuenow"));
            document.documentElement.classList.remove("resizing-lists");
        });
    }
    resizer.addEventListener("keydown", (event) => {
        const width = Number(resizer.getAttribute("aria-valuenow"));
        const targets = {
            ArrowLeft: width - 10, ArrowRight: width + 10,
            Home: Number(resizer.getAttribute("aria-valuemin")),
            End: Number(resizer.getAttribute("aria-valuemax")),
        };
        if (!Object.hasOwn(targets, event.key)) return;
        event.preventDefault();
        preferredWidth = targets[event.key];
        update(); onResize();
    });
    update();
    return update;
}
const resizeSessionList = setupListResizer({
    resizerId: "session-resizer", panelId: "sessions-panel", property: "--sessions-width",
    defaultWidth: () => matchMedia("(max-width: 850px)").matches ? 180 : 208,
    availableWidth: () => innerWidth,
    onResize: () => resizePromptList(),
});
const resizePromptList = setupListResizer({
    resizerId: "prompt-resizer", panelId: "prompts-panel", property: "--prompts-width",
    defaultWidth: () => matchMedia("(max-width: 1250px)").matches ? 200 : 224,
    availableWidth: () => innerWidth - Number($("session-resizer").getAttribute("aria-valuenow")),
});
addEventListener("resize", () => {
    resizeSessionList();
    resizePromptList();
});
addEventListener("beforeunload", (event) => {
    if (settingsDirty) { event.preventDefault(); event.returnValue = ""; }
});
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
$("dismiss-update").addEventListener("click", async () => {
    if (!availableUpdate || $("dismiss-update").disabled) return;
    $("dismiss-update").disabled = true;
    try {
        const update = await api("api/updates/dismiss", { version: availableUpdate.latestVersion });
        renderUpdate(update);
        $("settings-toggle").focus();
        await refresh();
    } catch (error) {
        $("update-feedback").textContent = `Could not dismiss this update: ${error.message}`;
    } finally { $("dismiss-update").disabled = false; }
});
$("copy-update").addEventListener("click", async () => {
    try {
        await navigator.clipboard.writeText($("update-command").textContent);
        $("update-feedback").textContent = "Copied. Run in your terminal, then reload or restart sessions.";
    } catch (error) {
        $("update-feedback").textContent = `Could not copy: ${error.message}. Select the command to copy manually.`;
    }
});
$("refresh").addEventListener("click", () => refresh({ forceCatalog: true }));
$("show-diff").addEventListener("change", renderDetail);
$("kind").addEventListener("change", () => { page = 0; selectedRecord = null; refresh(); });
for (const id of ["previous", "next"]) $(id).addEventListener("click", () => {
    if (!$(id).disabled) refresh({ direction: id });
});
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
