import test from "node:test";
import assert from "node:assert/strict";
import { createEnrichmentService } from "./generate.mjs";
import { defaultConfiguration } from "./configuration.mjs";
import { createPromptHook } from "./hook.mjs";

test("workers use the captured model or Auto by default without changing isolation", async () => {
    const sessions = [], prompts = [];
    let stops = 0, release;
    const waiting = new Promise((resolve) => { release = resolve; });
    const service = createEnrichmentService({
        createClient: async () => {
            await waiting;
            return {
                createSession: async (options) => {
                    sessions.push(options);
                    return { sendAndWait: async (input) => {
                        const [task, source] = input.prompt.split("\n\n");
                        assert.match(task, /Edit the sourceText .* into advisory context for the main assistant/);
                        prompts.push(JSON.parse(source));
                        return { data: { content: '{"advisoryContext":" Improved prompt "}' } };
                    } };
                },
                forceStop: async () => { stops++; },
            };
        },
    });
    const config = defaultConfiguration();
    config.model = "chosen-model";
    config.customInstructions = "Keep the original restriction.";
    const request = service.generateContext("Explain only.", config);
    config.model = "changed-after-start";
    release();
    assert.equal(await request, "Improved prompt");
    await service.generateContext("Another prompt.");
    assert.deepEqual(sessions.map(({ model }) => model), ["chosen-model", "auto"]);
    assert.deepEqual(sessions[0].tools, { availableTools: [] });
    assert.deepEqual(sessions[0].extensions, { enabled: false });
    assert.deepEqual(sessions[0].skills, { enabled: false });
    assert.equal(sessions[0].enableConfigDiscovery, false);
    assert.deepEqual(sessions[0].permissions.onRequest(), { kind: "reject" });
    assert.deepEqual(prompts[0], { sourceText: "Explain only.", customInstructions: "Keep the original restriction." });
    assert.equal(stops, 2);
});

test("implementation follow-ups defer the target to the conversation without rewriting the message or calling a model", async () => {
    const service = createEnrichmentService({ createClient: () => assert.fail("No model needed") });
    const hook = createPromptHook({ isEnabled: () => true, generate: service.generateContext, notify: async () => {} });
    for (const prompt of ["let's implement", "  Let\u2019s implement!  ", "Go ahead and implement that.", "Implement it"]) {
        const result = await hook({ prompt });
        assert.equal(result.modifiedPrompt, undefined);
        assert.match(result.additionalContext, /Resolve what to implement from the existing conversation/);
        assert.match(result.additionalContext, /preserve the scope and constraints/);
        assert.doesNotMatch(result.additionalContext, /\?/);
    }
});

test("a specific task still uses model enrichment and answer-shaped output is not attached", async () => {
    let content = '{"advisoryContext":"Keep the CSV export limited to visible rows."}';
    const messages = [];
    const service = createEnrichmentService({
        createClient: async () => ({
            createSession: async () => ({ sendAndWait: async () => ({ data: { content } }) }),
            forceStop: async () => {},
        }),
    });
    const hook = createPromptHook({ isEnabled: () => true, generate: service.generateContext, notify: async (message) => messages.push(message) });
    const request = { prompt: "Let's implement CSV export for visible rows." };
    assert.match((await hook(request)).additionalContext, /Keep the CSV export limited to visible rows/);
    for (const reply of ["What should we implement? Please provide the goal.", '{"answer":"Use this implementation."}']) {
        content = reply;
        assert.equal(await hook(request), undefined);
        assert.match(messages.at(-1), /original message unchanged.*expected format/);
    }
});

test("unavailable models fail explicitly, without falling back to Auto, and stop the worker", async () => {
    let calls = 0, stops = 0;
    const service = createEnrichmentService({
        createClient: async () => ({
            createSession: async ({ model }) => {
                calls++;
                assert.equal(model, "unavailable-model");
                throw new Error("Model unavailable for this account.");
            },
            forceStop: async () => { stops++; },
        }),
    });
    await assert.rejects(service.generateContext("Explain only.", { ...defaultConfiguration(), model: "unavailable-model" }), /Model unavailable/);
    assert.equal(calls, 1);
    assert.equal(stops, 1);
});

test("model discovery omits policy-disabled entries and does not create an inference session", async () => {
    let stops = 0;
    const service = createEnrichmentService({
        createClient: async () => ({
            listModels: async () => [
                { id: "auto", name: "Auto" },
                { id: "blocked", name: "Blocked", policy: { state: "disabled" } },
                { id: "z-model", name: "Z model", policy: { state: "enabled" }, billing: { multiplier: 1 } },
                { id: "a-model", name: "A model" },
            ],
            createSession: () => assert.fail("Listing models must not submit an inference task."),
            forceStop: async () => { stops++; },
        }),
    });
    assert.deepEqual(await service.listModels(), [{ id: "a-model", name: "A model" }, { id: "z-model", name: "Z model" }]);
    assert.equal(stops, 1);
});

test("model-list errors and timeouts propagate and stop the CLI client", async () => {
    let stops = 0, hang = false;
    const service = createEnrichmentService({
        createClient: async () => ({
            listModels: async () => {
                if (hang) return new Promise(() => {});
                throw new Error("SDK protocol version mismatch");
            },
            forceStop: async () => { stops++; },
        }),
    });
    await assert.rejects(service.listModels(), /SDK protocol version mismatch/);
    hang = true;
    await assert.rejects(service.listModels(5), /Loading enrichment models timed out/);
    assert.equal(stops, 2);
});
