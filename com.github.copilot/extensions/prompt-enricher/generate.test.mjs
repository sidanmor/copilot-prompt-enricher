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
    const hook = createPromptHook({
        isEnabled: () => true, generate: service.generateContext, notify: async () => {},
        readRecentEvents: () => assert.fail("No prior reply needed"),
    });
    for (const prompt of ["let's implement", "  Let\u2019s implement!  ", "Go ahead and implement that.", "Implement it"]) {
        const result = await hook({ prompt });
        assert.equal(result.modifiedPrompt, undefined);
        assert.match(result.additionalContext, /Resolve what to implement from the existing conversation/);
        assert.match(result.additionalContext, /preserve the scope and constraints/);
        assert.doesNotMatch(result.additionalContext, /\?/);
    }
});

test("only contextual submissions send a bounded excerpt of the latest main assistant reply", async () => {
    const inputs = [], records = [];
    let reads = 0;
    const service = createEnrichmentService({
        createClient: async () => ({
            createSession: async () => ({ sendAndWait: async ({ prompt }) => {
                inputs.push(JSON.parse(prompt.split("\n\n")[1]));
                return { data: { content: '{"advisoryContext":"Preserve the API."}' } };
            } }),
            forceStop: async () => {},
        }),
    });
    const event = (content, extra = {}) => ({ type: "assistant.message", data: { content, ...extra } });
    const reply = "Option two: preserve the API. ".repeat(100);
    const hook = createPromptHook({
        isEnabled: () => true, generate: service.generateContext, notify: async () => {},
        record: { begin: async (record) => records.push(record), finish: async () => {} },
        readRecentEvents: async (options) => {
            reads++;
            assert.deepEqual(options, {
                direction: "backward", max: 16, types: ["assistant.message"], agentScope: "primary",
            });
            return { events: [
                event("Older reply"),
                event(reply, { reasoningText: "Do not forward reasoning" }),
                event("   "),
                event("Checking another file", { toolRequests: [{}] }),
                event("Progress update", { phase: "commentary" }),
                { ...event("Subagent reply"), agentId: "child" },
            ] };
        },
    });
    const followUp = "Use option two, but keep the API unchanged.";
    assert.equal((await hook({ prompt: followUp })).modifiedPrompt, undefined);
    await hook({ prompt: "Explain the CSV export." });
    await service.generateContext(followUp); // A preview has no session reader.
    assert.equal(reads, 1);
    assert.deepEqual(inputs, [
        { sourceText: followUp, customInstructions: "", previousAssistantReply: reply.slice(0, 2000) },
        { sourceText: "Explain the CSV export.", customInstructions: "" },
        { sourceText: followUp, customInstructions: "" },
    ]);
    assert.deepEqual(records.map(({ prompt }) => prompt), [followUp, "Explain the CSV export."]);
    assert.equal(records.some((record) => Object.hasOwn(record, "previousAssistantReply")), false);
});

test("a missing or unreadable prior reply leaves the current follow-up eligible for enrichment", async () => {
    const messages = [];
    const service = createEnrichmentService({
        createClient: async () => ({
            createSession: async () => ({ sendAndWait: async ({ prompt }) => {
                assert.equal(Object.hasOwn(JSON.parse(prompt.split("\n\n")[1]), "previousAssistantReply"), false);
                return { data: { content: '{"advisoryContext":"Resolve the reference from the conversation."}' } };
            } }),
            forceStop: async () => {},
        }),
    });
    for (const readRecentEvents of [async () => ({ events: [] }), async () => { throw new Error("Unsupported RPC"); }]) {
        const hook = createPromptHook({
            isEnabled: () => true, generate: service.generateContext, readRecentEvents,
            notify: async (message) => messages.push(message),
        });
        assert.match((await hook({ prompt: "Explain that." })).additionalContext, /Resolve the reference/);
    }
    assert.equal(messages.filter((message) => message.includes("Could not read the previous assistant reply")).length, 1);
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
