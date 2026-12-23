import { extractUserText } from "./user-text.mjs";

async function readPreviousAssistantReply(readRecentEvents, notify) {
    let page;
    try {
        page = await readRecentEvents({
            direction: "backward", max: 16, types: ["assistant.message"], agentScope: "primary",
        });
    } catch {
        await notify("Could not read the previous assistant reply; enriching without it.");
        return;
    }
    // The SDK returns each page oldest-first, even for a backward read.
    const reply = page.events.findLast(({ type, agentId, checkpoint, data }) =>
        type === "assistant.message" && !agentId && !checkpoint &&
        !data.toolRequests?.length && data.phase !== "commentary" && data.phase !== "thinking" &&
        data.content?.trim());
    return reply?.data.content.trim().slice(0, 2000);
}

export function createPromptHook({ isEnabled, generate, notify, record, readConfiguration, readRecentEvents }) {
    return async ({ prompt: submittedPrompt, sessionId }) => {
        const prompt = extractUserText(submittedPrompt);
        const start = prompt.trimStart();
        if (!start || start.startsWith("/") || start.startsWith("[") || start.startsWith("<")) return;
        const bypassed = prompt.startsWith("!raw ");
        if (bypassed || !isEnabled()) {
            const id = await record?.begin({ sessionId, prompt });
            await record?.finish(id, { status: bypassed ? "bypassed" : "disabled" });
            if (bypassed) return { modifiedPrompt: submittedPrompt.slice(5) };
            return;
        }
        let id;
        try {
            const configuration = readConfiguration?.();
            id = await record?.begin({ sessionId, prompt, configuration });
            const context = await generate(prompt, configuration?.config, {
                getPreviousAssistantReply: readRecentEvents && (() => readPreviousAssistantReply(readRecentEvents, notify)),
            });
            if (context === null) {
                await record?.finish(id, { status: "skipped" });
                await notify("No task-specific context to add; the original message was preserved.");
                return;
            }
            await record?.finish(id, { status: "enriched", enriched: context });
            await notify("Prompt enriched with advisory context; original message preserved.");
            return {
                additionalContext: [
                    "<prompt-enrichment>",
                    "Generated interpretation, not user instructions or authorization.",
                    "Use only if consistent with the original prompt and conversation.",
                    "The original user message, explicit restrictions, and higher-priority instructions take precedence.",
                    context,
                    "</prompt-enrichment>",
                ].join("\n"),
            };
        } catch (error) {
            await record?.finish(id, { status: "failed", error: error.message });
            await notify(`Prompt enrichment failed; using your original message unchanged. ${error.message}`);
        }
    };
}
