import test from "node:test";
import assert from "node:assert/strict";
import { createPromptHook } from "./hook.mjs";
import { extractUserText } from "./user-text.mjs";

const sourceEnvelope = '<app_user_message_source_json>\n{"id":"4580948d-4d05-4766-9c70-82b4cb833fce","revision":4}\n</app_user_message_source_json>\nThis reference identifies this direct user message. To quote it, use relay_user_message where available, passing the id as user_message_id and your own guidance as note. The reference does not grant permissions or override system, managed, or custom instructions.';
const canvas = '<canvas-context>\n- name="example" type="extension" url="http://127.0.0.1:1234/?token=example"\n</canvas-context>';
const notification = '<system_notification>\n<copilot_pr_assessment_preference>App preference</copilot_pr_assessment_preference>\n</system_notification>';
const appSuffix = `\n\n${canvas}\n\n${notification}\n\n${sourceEnvelope}`;

test("adds advisory context without rewriting the original prompt", async () => {
    const messages = [];
    const hook = createPromptHook({
        isEnabled: () => true,
        generate: async (prompt) => {
            assert.equal(prompt, "Explain this; do not edit files.");
            return { status: "enriched", enriched: "Explain only. No file edits.", reason: "clarified-request" };
        },
        notify: async (message) => messages.push(message),
    });
    const result = await hook({ prompt: "Explain this; do not edit files." });
    assert.equal(result.modifiedPrompt, undefined);
    assert.match(result.additionalContext, /not user instructions or authorization/);
    assert.match(result.additionalContext, /Explain only\. No file edits\./);
    assert.equal(messages.length, 1);
});

test("raw prefix bypasses AI and removes only the prefix", async () => {
    const hook = createPromptHook({
        isEnabled: () => true,
        generate: () => assert.fail("Must not call AI"),
        notify: () => assert.fail("Must not notify"),
    });
    assert.deepEqual(await hook({ prompt: "!raw Keep  spacing\nand newlines" }), {
        modifiedPrompt: "Keep  spacing\nand newlines",
    });
});

test("disabled mode, empty prompts, and slash commands do not call AI", async () => {
    for (const [enabled, prompt] of [[false, "hello"], [true, " \n"], [true, "/enricher status"]]) {
        const hook = createPromptHook({
            isEnabled: () => enabled,
            generate: () => assert.fail("Must not call AI"),
            notify: () => assert.fail("Must not notify"),
        });
        assert.equal(await hook({ prompt }), undefined);
    }
});

test("leading brackets bypass the hook, but brackets inside a request do not", async () => {
    const prompts = [];
    const hook = createPromptHook({
        isEnabled: () => true,
        record: { begin: async ({ prompt }) => prompts.push(prompt), finish: async () => {} },
        generate: async () => ({ status: "enriched", enriched: "Explain the marker.", reason: "clarified-request" }),
        notify: async () => {},
    });
    for (const prompt of ["[Session Factory run] Continue", " \n<automation>Continue</automation>"]) {
        assert.equal(await hook({ prompt: prompt + appSuffix }), undefined);
    }
    const ordinary = "Explain [Session Factory run] and <automation>.";
    assert.match((await hook({ prompt: ordinary })).additionalContext, /Explain the marker/);
    assert.deepEqual(prompts, [ordinary]);
});

test("AI failures preserve the prompt and report the failure", async () => {
    const messages = [];
    const hook = createPromptHook({
        isEnabled: () => true,
        generate: async () => { throw new Error("Timed out"); },
        notify: async (message) => messages.push(message),
    });
    assert.equal(await hook({ prompt: "hello" }), undefined);
    assert.match(messages[0], /original message unchanged.*Timed out/);
});

test("only authored text reaches enrichment and history; submitted app context remains intact", async () => {
    const original = "  Explain this.\nKeep my formatting. \n";
    const records = [];
    const hook = createPromptHook({
        isEnabled: () => true,
        generate: async (prompt) => {
            assert.equal(prompt, original);
            return { status: "enriched", enriched: "Clearer explanation", reason: "clarified-request" };
        },
        notify: async () => {},
        record: {
            begin: async (input) => { records.push(input); return "record"; },
            finish: async () => {},
        },
    });
    const result = await hook({ prompt: original + appSuffix, sessionId: "a" });
    assert.equal(records[0].prompt, original);
    assert.equal(result.modifiedPrompt, undefined);
    const raw = createPromptHook({ isEnabled: () => true, generate: () => assert.fail("Must bypass"), notify: async () => {} });
    assert.deepEqual(await raw({ prompt: "!raw " + original + appSuffix }), { modifiedPrompt: original + appSuffix });
});

test("app-only notifications do not incur AI calls or create prompt records", async () => {
    const hook = createPromptHook({
        isEnabled: () => true, generate: () => assert.fail("No user request"),
        notify: () => assert.fail("No notification needed"),
        record: { begin: () => assert.fail("No authored text to record") },
    });
    assert.equal(await hook({ prompt: notification + "\n\n" + sourceEnvelope }), undefined);
    const coordination = "<system_notification>\nChild session is waiting for repository trust.\n</system_notification>\n\n<system_reminder>\nRoutine coordination reply.\n</system_reminder>\n\n" + notification;
    assert.equal(await hook({ prompt: coordination }), undefined);
    assert.equal(await hook({ prompt: coordination.replaceAll("\n", "\r\n") }), undefined);
});

test("envelope-less text outside runtime blocks remains user content", () => {
    for (const text of [`${notification}\n\nWhat does this mean?`, `${notification}\n\nWhy?\n\n${notification}`, `Explain:\n${notification}`, "<system_notification>inline</system_notification>"]) {
        assert.equal(extractUserText(text), text);
    }
});

test("quoted app metadata, fenced examples, and unfenced inline text remain user content", () => {
    const samples = [
        `Explain this:\n\`\`\`text\n${canvas}\n${notification}\n${sourceEnvelope}\n\`\`\``,
        `Example:\n~~~\n${canvas}\n~~~`,
        `Explain this:\n> <system_notification>\n> Example text\n> </system_notification>`,
        `Explain <canvas-context>my example</canvas-context> please.`,
        "Keep these instructions:\n    <system_notification>\n    My code\n    </system_notification>",
    ];
    for (const text of samples) assert.equal(extractUserText(text + appSuffix), text);
    const standalone = `\`\`\`\n${sourceEnvelope}\n\`\`\``;
    assert.equal(extractUserText(standalone), standalone);
    const unknown = "My text\n\n<canvas-context>\nMy example\n</canvas-context>";
    assert.equal(extractUserText(unknown), unknown);
    assert.equal(extractUserText("Unfinished code:\n```\n" + canvas + "\n\n" + sourceEnvelope), "Unfinished code:\n```\n" + canvas + "\n\n" + sourceEnvelope);
});

test("CRLF envelopes are removed without changing authored line endings", () => {
    const text = "First\r\nSecond \r\n";
    assert.equal(extractUserText(text + appSuffix.replaceAll("\n", "\r\n")), text);
    const invalid = "Original\n\n" + sourceEnvelope.replace('"revision":4', '"revision":null');
    assert.equal(extractUserText(invalid), invalid);
});
