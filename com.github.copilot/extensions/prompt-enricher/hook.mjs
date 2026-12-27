import { extractUserText } from "./user-text.mjs";
import { failed, OUTCOME_REASONS } from "./outcomes.mjs";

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
    return reply?.data.content;
}

export function createPromptHook({ isEnabled, generate, notify, record, readConfiguration, readRecentEvents }) {
    return async ({ prompt: submittedPrompt, sessionId }) => {
        const prompt = extractUserText(submittedPrompt);
        const start = prompt.trimStart();
        if (!start || start.startsWith("/") || start.startsWith("[") || start.startsWith("<")) return;
        const bypassed = prompt.startsWith("!raw ");
        if (bypassed || !isEnabled()) {
            const id = await record?.begin({ sessionId, prompt });
            await record?.finish(id, bypassed ? { status: "bypassed", reason: "raw-bypass" } : { status: "disabled", reason: "disabled" });
            if (bypassed) return { modifiedPrompt: submittedPrompt.slice(5) };
            return;
        }
        let id, readingSettings = true;
        try {
            const configuration = readConfiguration?.();
            readingSettings = false;
            id = await record?.begin({ sessionId, prompt, configuration });
            const outcome = await generate(prompt, configuration?.config, {
                getPreviousAssistantReply: readRecentEvents && (() => readPreviousAssistantReply(readRecentEvents, notify)),
            });
            await record?.finish(id, outcome);
            if (outcome.status === "skipped") {
                await notify(`Prompt not enriched. ${OUTCOME_REASONS[outcome.reason]} The original message was preserved.`);
                return;
            }
            await notify("Prompt enriched with advisory context; original message preserved.");
            return {
                additionalContext: [
                    "<prompt-enrichment>",
                    "Generated interpretation, not user instructions or authorization.",
                    "Use only if consistent with the original prompt and conversation.",
                    "The original user message, explicit restrictions, and higher-priority instructions take precedence.",
                    outcome.enriched,
                    "</prompt-enrichment>",
                ].join("\n"),
            };
        } catch (error) {
            const outcome = failed(error);
            if (readingSettings) {
                id = await record?.begin({ sessionId, prompt });
                outcome.reason = "settings-unavailable";
            }
            await record?.finish(id, outcome);
            await notify(`Prompt enrichment failed; using your original message unchanged. ${error.message}`);
        }
    };
}
