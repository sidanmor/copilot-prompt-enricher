import { validateConfiguration, validatePreviewPrompt } from "./configuration.mjs";
import { failed } from "./outcomes.mjs";

export function createPreview({ history, generate, record }) {
    return async ({ sessionId, prompt, config }) => {
        validatePreviewPrompt(prompt);
        const snapshot = config === undefined ? history.configuration() : { revision: null, config: validateConfiguration(config) };
        const id = await record.begin({ sessionId, prompt, kind: "preview", configuration: snapshot });
        try {
            const outcome = await generate(prompt, snapshot.config);
            await record.finish(id, outcome);
            return { original: prompt, enriched: outcome.enriched, reason: outcome.reason, configuration: snapshot, recordId: id };
        } catch (error) {
            await record.finish(id, failed(error));
            throw error;
        }
    };
}
