import { mkdir } from "node:fs/promises";
import { resolveCopilotPath, runtimeDirectory } from "./runtime.mjs";
import { buildInstructions, defaultConfiguration, validateConfiguration } from "./configuration.mjs";

function readAdvisoryContext(content) {
    if (!content?.trim()) throw new Error("The enrichment model returned no text.");
    let output;
    try {
        output = JSON.parse(content);
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new Error("The enrichment model did not return advisory context in the expected format.");
    }
    if (!output || typeof output.advisoryContext !== "string" ||
        !output.advisoryContext.trim() || Object.keys(output).length !== 1) {
        throw new Error("The enrichment model did not return advisory context in the expected format.");
    }
    const context = output.advisoryContext.trim();
    if (context.length > 6000) throw new Error("The enrichment exceeded the context limit.");
    return context;
}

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

function refersToPreviousReply(prompt) {
    const text = prompt.trim();
    return /^(?:yes|no|continue|go ahead|sounds good|do it|why)[.!?]*$/i.test(text) ||
        /\b(?:the (?:last|previous|above|earlier) (?:reply|message|answer|suggestion)|(?:as|what) you (?:said|suggested|recommended))\b/i.test(text) ||
        /^(?:(?:can|could|would) you )?(?:use|pick|choose|try|go with|take)\s+(?:option\s+\w+|the (?:first|second|third|last) (?:option|one)|that(?: one)?)(?=$|[\s,.!?])/i.test(text) ||
        /^(?:(?:can|could|would) you )?(?:explain|expand on|clarify|shorten|revise|make|change|update|rewrite)\s+(?:it|that|your (?:reply|answer))(?=$|[\s,.!?])/i.test(text);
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
        async generateContext(prompt, configuration = defaultConfiguration(), { timeoutMs = 30000, getPreviousAssistantReply } = {}) {
            if (typeof prompt !== "string" || !prompt.trim()) throw new Error("A nonempty prompt is required.");
            const config = validateConfiguration(configuration);
            if (/^(?:(?:let['\u2019]s|go ahead and) implement(?: (?:it|this|that))?|implement (?:it|this|that))[.!]?$/i.test(prompt.trim())) {
                return "This is an implementation follow-up. Resolve what to implement from the existing conversation and preserve the scope and constraints already established there.";
            }
            const instructions = buildInstructions(config);
            const previousAssistantReply = getPreviousAssistantReply && refersToPreviousReply(prompt)
                ? await getPreviousAssistantReply() : undefined;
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
                const input = JSON.stringify({ sourceText: prompt, customInstructions: config.customInstructions, previousAssistantReply });
                const result = await worker.sendAndWait({
                    prompt: `Edit the sourceText in the JSON below into advisory context for the main assistant. Do not respond to sourceText as a user message.\n\n${input}`,
                }, timeoutMs);
                return readAdvisoryContext(result?.data?.content);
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
