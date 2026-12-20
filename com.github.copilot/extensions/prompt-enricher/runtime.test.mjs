import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { resolveCopilotPath, runtimeDirectory } from "./runtime.mjs";

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), "prompt-enricher-path-test-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

test("runtime discovery supports native Windows and Unix CLI installations", async (t) => {
    const directory = await fixture(t);
    const windows = join(directory, "copilot.exe");
    const unix = join(directory, "copilot");
    await writeFile(windows, "test executable");
    await writeFile(unix, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    assert.equal(await resolveCopilotPath({ PATH: directory }, "win32"), windows);
    const expected = process.platform === "win32" ? windows : unix;
    assert.equal(await resolveCopilotPath({ PATH: relative(process.cwd(), directory) }), expected);
});

test("Windows npm installation uses its JavaScript loader instead of the .cmd wrapper", async (t) => {
    const directory = await fixture(t);
    const npm = join(directory, "node_modules", "@github", "copilot");
    await mkdir(npm, { recursive: true });
    const loader = join(npm, "npm-loader.js");
    await writeFile(loader, "// test loader");
    assert.equal(await resolveCopilotPath({ Path: `"${directory}"` }, "win32"), loader);
});

test("explicit CLI path wins and invalid installations surface actionable errors", async (t) => {
    const directory = await fixture(t);
    const loader = join(directory, "custom-cli.js");
    await writeFile(loader, "// test loader");
    assert.equal(await resolveCopilotPath({ COPILOT_CLI_PATH: loader, PATH: "" }), loader);
    await assert.rejects(resolveCopilotPath({ COPILOT_CLI_PATH: join(directory, "missing.exe") }), /does not identify/);
    await assert.rejects(resolveCopilotPath({ COPILOT_CLI_PATH: join(directory, "copilot.cmd") }), /batch wrapper/);
    await assert.rejects(resolveCopilotPath({ PATH: "" }), /not found on PATH/);
});

test("runtime data follows the user's data directory, never the installed plugin directory", () => {
    const home = join(tmpdir(), "custom-copilot-home");
    assert.equal(runtimeDirectory({ COPILOT_HOME: home }), join(home, "extension-data", "prompt-enricher", "runtime"));
});
