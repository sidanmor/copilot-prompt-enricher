export const OUTCOME_REASONS = Object.freeze({
    "automated-handoff": "Automated handoff; no model call.",
    "already-clear": "Already clear; no model call.",
    "missing-prior-reply": "No previous reply was available to resolve the reference.",
    "ambiguous-confirmation": "The previous reply did not contain a single unambiguous confirmation question.",
    "no-useful-context": "No useful task-specific context to add.",
    "resolved-reference": "Resolved a reference to the previous reply.",
    "clarified-request": "Added task-specific clarification.",
    "optional-suggestions": "Added optional task-specific suggestions.",
    "raw-bypass": "Bypassed with !raw.",
    "disabled": "Enrichment was disabled for this session.",
    "invalid-output": "Invalid model output.",
    "settings-unavailable": "Saved enrichment settings could not be read.",
    "generation-failed": "The enrichment worker could not complete the request.",
    "interrupted": "Enrichment was interrupted.",
});

export class EnrichmentOutputError extends Error {}

export function skipped(reason) {
    return { status: "skipped", enriched: null, reason };
}

export function failed(error) {
    return {
        status: "failed", error: error.message,
        reason: error instanceof EnrichmentOutputError ? "invalid-output" : "generation-failed",
    };
}
