import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";
import { mkdir } from "node:fs/promises";
import { resolveCopilotPath, runtimeDirectory } from "./runtime.mjs";
import { buildInstructions, defaultConfiguration, validateConfiguration } from "./configuration.mjs";

export async function generateContext(prompt, configuration = defaultConfiguration(), timeoutMs = 30000) {
    if (typeof prompt !== "string" || !prompt.trim()) throw new Error("A nonempty prompt is required.");
    const config = validateConfiguration(configuration);
    const instructions = buildInstructions(config);
    const directory = runtimeDirectory();
    const path = await resolveCopilotPath();
    await mkdir(directory, { recursive: true });
    const client = new CopilotClient({
        mode: "empty",
        runtime: RuntimeConnection.forSpawnedStdio({
            path,
            baseDirectory: directory,
            workingDirectory: directory,
        }),
        github: { useLoggedInUser: true },
    });
    let timer;
    try {
        return await Promise.race([
            (async () => {
                const worker = await client.createSession({
                    model: "auto",
                    workingDirectory: directory,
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
            })(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`AI enrichment timed out after ${timeoutMs / 1000} seconds.`)), timeoutMs);
            }),
        ]);
    } finally {
        clearTimeout(timer);
        await client.forceStop();
    }
}
