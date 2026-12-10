import { mkdir } from "node:fs/promises";
import { resolveCopilotPath, runtimeDirectory } from "./runtime.mjs";
import { buildInstructions, defaultConfiguration, validateConfiguration } from "./configuration.mjs";

async function createClient() {
    const { CopilotClient, RuntimeConnection } = await import("@microsoft/copilot-sdk");
    const directory = runtimeDirectory();
    const path = await resolveCopilotPath();
    await mkdir(directory, { recursive: true });
    return new CopilotClient({
        mode: "empty",
        runtime: RuntimeConnection.forSpawnedStdio({
            path,
            baseDirectory: directory,
            workingDirectory: directory,
        }),
        github: { useLoggedInUser: true },
    });
}

export function createEnrichmentService({ createClient }) {
    async function run(operation, timeoutMs, timeoutMessage) {
        const client = await createClient();
        let timer;
        try {
            return await Promise.race([
                operation(client),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
                }),
            ]);
        } finally {
            clearTimeout(timer);
            await client.forceStop();
        }
    }
    return {
        async generateContext(prompt, configuration = defaultConfiguration(), timeoutMs = 30000) {
            if (typeof prompt !== "string" || !prompt.trim()) throw new Error("A nonempty prompt is required.");
            const config = validateConfiguration(configuration);
            const instructions = buildInstructions(config);
            return run(async (client) => {
                const worker = await client.createSession({
                    model: config.model,
                    workingDirectory: runtimeDirectory(),
                    tools: { availableTools: [] },
                    extensions: { enabled: false },
                    skills: { enabled: false },
                    enableConfigDiscovery: false,
                    instructions: { skipCustomInstructions: true },
                    hooks: { enableRepositoryHooks: false },
                    permissions: { onRequest: () => ({ kind: "reject" }) },
                    systemMessage: { mode: "replace", content: instructions },
                    state: {
                        infiniteSessions: { enabled: false },
                        enableCrossSessionStore: false,
                        skipEmbeddingRetrieval: true,
                        embeddingCacheStorage: "in-memory",
                    },
                });
                const result = await worker.sendAndWait({ prompt: JSON.stringify({ sourceText: prompt, customInstructions: config.customInstructions }) }, timeoutMs);
                const context = result?.data.content?.trim();
                if (!context) throw new Error("The enrichment model returned no text.");
                if (context.length > 6000) throw new Error("The enrichment exceeded the context limit.");
                return context;
            }, timeoutMs, `AI enrichment timed out after ${timeoutMs / 1000} seconds.`);
        },
        async listModels(timeoutMs = 15000) {
            return run(async (client) => {
                const models = await client.listModels();
                return models.filter((model) => model.id !== "auto" && model.policy?.state !== "disabled")
                    .map(({ id, name }) => ({ id, name }))
                    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
            }, timeoutMs, "Loading enrichment models timed out. Check CLI sign-in and SDK/CLI compatibility, then retry.");
        },
    };
}

const service = createEnrichmentService({ createClient });
export const generateContext = service.generateContext;
export const listEnrichmentModels = service.listModels;
