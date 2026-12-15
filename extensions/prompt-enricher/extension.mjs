import { joinSession, createCanvas } from "@microsoft/copilot-sdk/extension";
import { homedir } from "node:os";
import { join } from "node:path";
import { generateContext, listEnrichmentModels } from "./generate.mjs";
import { createPromptHook } from "./hook.mjs";
import { History } from "./history.mjs";
import { createRecorder } from "./recorder.mjs";
import { localSessions } from "./catalog.mjs";
import { startHistoryServer } from "./server.mjs";
import { createPreview } from "./preview.mjs";
import { createUpdateChecker } from "./updates.mjs";

let enabled = true;
let lastResult = "No prompts processed yet.";
const home = process.env.COPILOT_HOME || join(homedir(), ".copilot");
const history = new History(join(home, "extension-data", "prompt-enricher", "history.sqlite"));
const updates = createUpdateChecker({ db: history.db });
const recorder = createRecorder(history, (message) => session.log(message));
const preview = createPreview({ history, generate: generateContext, record: recorder });
const servers = new Map();
const canvas = createCanvas({
    id: "prompt-enricher-history",
    displayName: "Prompt Enricher",
    description: "Browse locally recorded original prompts and enriched context across Copilot sessions.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    actions: [{
        name: "summary",
        description: "Get recorded session counts without exposing prompt text.",
        handler: () => ({ sessions: history.sessions(), retentionDays: history.retention() }),
    }],
    open: async ({ instanceId, sessionId }) => {
        checkForUpdates();
        if (!servers.has(instanceId)) {
            const pending = startHistoryServer({
                history, currentSessionId: sessionId, catalog: () => localSessions(home),
                preview: (input) => preview({ ...input, sessionId }),
                models: listEnrichmentModels,
                updates,
            });
            servers.set(instanceId, pending);
            try { await pending; }
            catch (error) { servers.delete(instanceId); throw error; }
        }
        return { url: (await servers.get(instanceId)).url, title: "Prompt Enricher", status: "Local prompt history" };
    },
    onClose: async ({ instanceId }) => {
        const pending = servers.get(instanceId);
        if (pending) {
            servers.delete(instanceId);
            await (await pending).close();
        }
    },
});
function checkForUpdates() {
    void updates.check().then((result) => {
        if (result.error) return session.log(result.error);
    }, (error) => session.log(`Plugin update check failed: ${error.message}`))
        .catch((error) => process.stderr.write(`Could not report plugin update status: ${error.message}\n`));
}
const session = await joinSession({
    canvases: { definitions: [canvas] },
    hooks: {
        handlers: {
            onUserPromptSubmitted: createPromptHook({
                isEnabled: () => enabled,
                generate: generateContext,
                record: recorder,
                readConfiguration: () => history.configuration(),
                notify: async (message) => {
                    lastResult = message;
                    await session.log(message);
                },
            }),
        },
    },
    interaction: {
        commands: [{
            name: "enricher",
            description: "Automatic AI prompt enrichment: on, off, status, or ui (open history).",
            handler: async ({ args }) => {
                const action = args.trim().toLowerCase() || "status";
                if (action === "ui") {
                    await session.rpc.canvas.open({ canvasId: "prompt-enricher-history", instanceId: "prompt-enricher-view", input: {} });
                    return;
                }
                if (action === "on") enabled = true;
                else if (action === "off") enabled = false;
                else if (action !== "status") {
                    await session.log("Usage: /enricher on|off|status|ui");
                    return;
                }
                await session.log(`Prompt enricher ${enabled ? "on" : "off"}. ${lastResult}`);
            },
        }],
    },
    tools: {
        definitions: [{
            name: "prompt_enricher",
            description: "Check automatic prompt enrichment status or preview AI enrichment of sample text without submitting it as a user prompt.",
            parameters: {
                type: "object",
                properties: { prompt: { type: "string", description: "Optional sample text to enrich." } },
                additionalProperties: false,
            },
            handler: async ({ prompt }) => {
                if (prompt === undefined) return { textResultForLlm: JSON.stringify({ enabled, lastResult }), resultType: "success" };
                try {
                    const result = await preview({ sessionId: session.sessionId, prompt });
                    return { textResultForLlm: result.enriched, resultType: "success" };
                } catch (error) {
                    return { textResultForLlm: `Enrichment failed: ${error.message}`, resultType: "failure" };
                }
            },
        }],
    },
});
checkForUpdates();
