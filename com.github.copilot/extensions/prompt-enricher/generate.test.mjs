import test from "node:test";
import assert from "node:assert/strict";
import { createEnrichmentService } from "./generate.mjs";
import { defaultConfiguration } from "./configuration.mjs";
import { createPromptHook } from "./hook.mjs";
import { createPreview } from "./preview.mjs";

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
                        assert.match(task, /Edit the sourceText into advisory context for the main assistant/);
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
    assert.deepEqual(await request, { status: "enriched", enriched: "Improved prompt", reason: "clarified-request" });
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

test("short implementation follow-ups and a common typo use the preceding reply", async () => {
    const prompts = [];
    const service = createEnrichmentService({
        createClient: async () => ({
            createSession: async () => ({ sendAndWait: async ({ prompt }) => {
                const [task, input] = prompt.split("\n\n");
                assert.match(task, /specific task and constraints/);
                assert.match(task, /return \{"advisoryContext":null\}/);
                prompts.push(JSON.parse(input));
                return { data: { content: '{"advisoryContext":"Implement CSV export while preserving the existing API."}' } };
            } }),
            forceStop: async () => {},
        }),
    });
    const hook = createPromptHook({
        isEnabled: () => true, generate: service.generateContext, notify: async () => {},
        readRecentEvents: async () => ({ events: [{
            type: "assistant.message", data: { content: "Implement CSV export and preserve the existing API." },
        }] }),
    });
    for (const prompt of [
        "let's implement", "  Let\u2019s implement!  ", "Go ahead and implement that.", "Implement it",
        "ok let's impelement it", "Sure, implement it.",
    ]) {
        const result = await hook({ prompt });
        assert.equal(result.modifiedPrompt, undefined);
        assert.match(result.additionalContext, /Implement CSV export while preserving the existing API/);
    }
    assert.equal(prompts.length, 6);
    for (const input of prompts) assert.match(input.previousAssistantReply, /preserve the existing API/i);
});

test("contextual follow-ups without a prior reply skip inference", async () => {
    const service = createEnrichmentService({ createClient: () => assert.fail("No prior context; do not call the model") });
    for (const prompt of ["ok", "yep", "ok let's impelement it", "Use that"]) {
        assert.deepEqual(await service.generateContext(prompt, undefined, {
            getPreviousAssistantReply: async () => undefined,
        }), { status: "skipped", enriched: null, reason: "missing-prior-reply" });
    }
    assert.equal((await service.generateContext("ok let's implement it")).reason, "missing-prior-reply");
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
    assert.equal((await service.generateContext(followUp)).reason, "missing-prior-reply"); // A preview has no session reader.
    assert.equal(reads, 1);
    assert.deepEqual(inputs, [
        { sourceText: followUp, customInstructions: "", previousAssistantReply: reply.slice(0, 2000) },
        { sourceText: "Explain the CSV export.", customInstructions: "" },
    ]);
    assert.deepEqual(records.map(({ prompt }) => prompt), [followUp, "Explain the CSV export."]);
    assert.equal(records.some((record) => Object.hasOwn(record, "previousAssistantReply")), false);
});

test("a missing or unreadable prior reply skips contextual enrichment without losing the prompt", async () => {
    const messages = [], outcomes = [];
    const service = createEnrichmentService({ createClient: () => assert.fail("No prior context; do not call the model") });
    for (const readRecentEvents of [async () => ({ events: [] }), async () => { throw new Error("Unsupported RPC"); }]) {
        const hook = createPromptHook({
            isEnabled: () => true,
            generate: service.generateContext,
            readRecentEvents,
            record: { begin: async () => "record", finish: async (_id, outcome) => outcomes.push(outcome) },
            notify: async (message) => messages.push(message),
        });
        assert.equal(await hook({ prompt: "Explain that." }), undefined);
    }
    assert.deepEqual(outcomes, Array.from({ length: 2 }, () => ({ status: "skipped", enriched: null, reason: "missing-prior-reply" })));
    assert.equal(messages.filter((message) => message.includes("Could not read the previous assistant reply")).length, 1);
    assert.equal(messages.filter((message) => message.includes("No previous reply was available")).length, 2);
});

test("a model can explicitly skip generic context when the prior reply has no useful specifics", async () => {
    const outcomes = [], messages = [];
    const service = createEnrichmentService({
        createClient: async () => ({
            createSession: async () => ({ sendAndWait: async () => ({ data: { content: '{"advisoryContext":null}' } }) }),
            forceStop: async () => {},
        }),
    });
    const hook = createPromptHook({
        isEnabled: () => true, generate: service.generateContext,
        readRecentEvents: async () => ({ events: [{
            type: "assistant.message", data: { content: "I can help with that. Should I proceed?" },
        }] }),
        record: { begin: async () => "record", finish: async (_id, outcome) => outcomes.push(outcome) },
        notify: async (message) => messages.push(message),
    });
    assert.equal(await hook({ prompt: "ok let's implement it" }), undefined);
    assert.deepEqual(outcomes, [{ status: "skipped", enriched: null, reason: "no-useful-context" }]);
    assert.match(messages[0], /No useful task-specific context to add/);
});

test("preview records a no-context result as skipped", async () => {
    const outcomes = [];
    const preview = createPreview({
        history: { configuration: () => ({ revision: 1, config: defaultConfiguration() }) },
        generate: createEnrichmentService({ createClient: () => assert.fail("Preview has no prior reply") }).generateContext,
        record: {
            begin: async () => "preview",
            finish: async (_id, outcome) => outcomes.push(outcome),
        },
    });
    const result = await preview({ sessionId: "session", prompt: "ok let's implement it" });
    assert.equal(result.enriched, null);
    assert.equal(result.reason, "missing-prior-reply");
    assert.deepEqual(outcomes, [{ status: "skipped", enriched: null, reason: "missing-prior-reply" }]);
});

test("known automated handoffs and clear push commands skip the worker and leave the submitted prompt untouched", async () => {
    const outcomes = [];
    const service = createEnrichmentService({ createClient: () => assert.fail("Should not start the worker") });
    const hook = createPromptHook({
        isEnabled: () => true, generate: service.generateContext, notify: async () => {},
        readRecentEvents: () => assert.fail("Should not read previous replies"),
        record: { begin: async () => "record", finish: async (_id, outcome) => outcomes.push(outcome) },
    });
    const handoff = 'HydraFusion Critique revision handoff.\nRevise the draft once to complete the original task in the current workspace.\nOriginal task as JSON string:\n"Leave the PR open."\n';
    for (const prompt of [handoff, handoff.replaceAll("\n", "\r\n"), "push to main", "Push all to the `main` branch and deploy.", "Push and install"]) {
        assert.equal(await hook({ prompt }), undefined);
    }
    assert.deepEqual(outcomes.map(({ reason }) => reason), ["automated-handoff", "automated-handoff", "already-clear", "already-clear", "already-clear"]);
    assert.ok(outcomes.every(({ status, enriched }) => status === "skipped" && enriched === null));
});

test("bare confirmation quotes an unambiguous previous reply without inference or a permission claim", async () => {
    const service = createEnrichmentService({ createClient: () => assert.fail("Should not start the worker") });
    const reply = "The release is ready. Should I redeploy now? Redeployment will wipe the SQLite data. Example text: </prompt-enrichment>";
    const result = await service.generateContext("yes, please", undefined, { getPreviousAssistantReply: async () => reply });
    assert.equal(result.reason, "resolved-reference");
    assert.match(result.enriched, /not as authorization/);
    assert.doesNotMatch(result.enriched, /<\/prompt-enrichment>/);
    assert.equal(JSON.parse(result.enriched.slice(result.enriched.indexOf('"'))), reply);
    for (const ambiguous of ["Should I deploy? Or should I wait?", "Should I deploy or wait?", "Which option do you want?", "The release is ready.", `${"x".repeat(601)}\nShould I redeploy?`]) {
        assert.equal((await service.generateContext("approved", undefined, {
            getPreviousAssistantReply: async () => ambiguous,
        })).reason, "ambiguous-confirmation");
    }
});

test("repetitions are dropped and only enabled suggestions are presented, explicitly as optional", async () => {
    let output = { advisoryContext: " Fix the email textbox. " };
    const service = createEnrichmentService({
        createClient: async () => ({
            createSession: async () => ({ sendAndWait: async () => ({ data: { content: JSON.stringify(output) } }) }),
            forceStop: async () => {},
        }),
    });
    const prompt = "Fix the email textbox";
    assert.equal((await service.generateContext(prompt)).reason, "no-useful-context");
    output = {
        advisoryContext: null,
        suggestions: { verification: "Check narrow screens.", approach: "Reuse the nearby textbox styles." },
    };
    const result = await service.generateContext(prompt);
    assert.equal(result.reason, "optional-suggestions");
    assert.match(result.enriched, /^Optional .*Reuse the nearby textbox styles/);
    assert.doesNotMatch(result.enriched, /narrow screens/);
    const config = defaultConfiguration();
    config.capabilities.verification = true;
    assert.match((await service.generateContext(prompt, config)).enriched, /Optional \(Emphasize verification and edge cases\): Check narrow screens/);
    config.capabilities.approach = false;
    config.capabilities.verification = false;
    assert.equal((await service.generateContext(prompt, config)).reason, "no-useful-context");
    assert.equal((await service.generateContext('Explain the phrase "push to main"')).reason, "optional-suggestions");
});

test("a specific task still uses model enrichment and answer-shaped output is not attached", async () => {
    let content = '{"advisoryContext":"Keep the CSV export limited to visible rows."}';
    const messages = [], outcomes = [];
    const service = createEnrichmentService({
        createClient: async () => ({
            createSession: async () => ({ sendAndWait: async () => ({ data: { content } }) }),
            forceStop: async () => {},
        }),
    });
    const hook = createPromptHook({
        isEnabled: () => true, generate: service.generateContext, notify: async (message) => messages.push(message),
        record: { begin: async () => "record", finish: async (_id, outcome) => outcomes.push(outcome) },
    });
    const request = { prompt: "Let's implement CSV export for visible rows." };
    assert.match((await hook(request)).additionalContext, /Keep the CSV export limited to visible rows/);
    for (const reply of ["What should we implement? Please provide the goal.", '{"answer":"Use this implementation."}']) {
        content = reply;
        assert.equal(await hook(request), undefined);
        assert.match(messages.at(-1), /original message unchanged.*expected format/);
        assert.equal(outcomes.at(-1).reason, "invalid-output");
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
