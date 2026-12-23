import { validateConfiguration, validatePreviewPrompt } from "./configuration.mjs";

export function createPreview({ history, generate, record }) {
    return async ({ sessionId, prompt, config }) => {
        validatePreviewPrompt(prompt);
        const snapshot = config === undefined ? history.configuration() : { revision: null, config: validateConfiguration(config) };
        const id = await record.begin({ sessionId, prompt, kind: "preview", configuration: snapshot });
        try {
            const enriched = await generate(prompt, snapshot.config);
            await record.finish(id, { status: enriched === null ? "skipped" : "enriched", enriched });
            return { original: prompt, enriched, configuration: snapshot, recordId: id };
        } catch (error) {
            await record.finish(id, { status: "failed", error: error.message });
            throw error;
        }
    };
}
