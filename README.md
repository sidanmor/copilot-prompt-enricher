# Prompt Enricher for GitHub Copilot

Automatically improve the prompts you write to Copilot, and compare your original
text with the actual AI-generated result in a local **Prompt Enricher** canvas.

Your original request stays intact. An isolated Copilot model call adds a clearer,
more detailed, structured prompt as **advisory context**, not replacement
instructions or permission to do extra work.

## Watch the one-minute demo

See how to install the plugin, open the canvas, and compare two original requests
with their improved prompts: explaining code and planning a login-bug fix.

https://github.com/user-attachments/assets/878e5763-6ad1-4c8c-9401-c399a1858e52

**Turn sound on** for Andrew's US English narration
(`en-US-AndrewMultilingualNeural`). The 59-second video includes on-screen English
captions; use fullscreen to read the prompt comparisons.
[Download the MP4](docs/videos/prompt-enricher-demo.mp4) or
[download English captions](docs/videos/prompt-enricher-demo.en.vtt).

*Recorded canvas views use the illustrative examples below, not private session
history or a timed live model call. AI-generated wording and timing vary.*

For checkboxes, custom instructions, draft previews, and saving, see the
[Settings walkthrough](#watch-the-settings-walkthrough).

## See it in action

Open `/enricher ui` to compare your original prompt with the improved advisory
context, switch between sessions, and copy either version.

![Prompt Enricher canvas showing the original login-bug planning request on the left and the expanded prompt on the right, with the instruction not to change code preserved.](docs/images/prompt-enricher-original-and-improved.png)

*The actual canvas UI, populated with illustrative demo prompts only. Examples
below show the intended style; AI-generated wording and timing vary.*

## Prompt examples

### Explain code without changing it

**You write:**

```text
Explain this function. Do not edit any files.
```

**Example improved prompt:**

```text
Explain the function provided in this conversation without editing any files.
Describe its purpose, inputs, return value, and important branches or edge cases.
Use the existing code context; if the function is not available, ask me to
identify it. Keep the response focused on explanation, not implementation.
```

The explanation becomes more specific while preserving the no-edit restriction.
The editor does not invent the function's contents.

### Plan a bug fix before implementation

**You write:**

```text
Help me plan a fix for the login bug. Don't change code yet.
```

**Example improved prompt:**

```text
Help me plan a fix for the login bug described in this conversation.
Do not change code yet.

Use the existing context to identify the observed behavior, expected behavior,
and relevant login flow. Distinguish confirmed facts from hypotheses;
do not assume a root cause.

Outline a focused investigation, the proposed fix once the cause is established,
and tests that would demonstrate the bug is resolved without breaking existing
login behavior. Ask only for essential missing details that cannot be found in
the conversation or available code.
```

This adds a useful structure without turning a planning request into permission
to implement. In both examples, Copilot still receives your original message
alongside the advisory enrichment.

## Requirements and supported surfaces

- A GitHub Copilot app/runtime supporting SDK extensions, prompt-submission hooks,
  and extension canvases. The canvas requires the desktop app; a terminal CLI
  alone does not provide its side panel.
- A separately installed, signed-in [Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/cli-getting-started),
  available on `PATH`, and an account with Copilot model access.
- The extension host must support Node.js 22.13 or newer (`node:sqlite`).
  Development tests require that Node.js version too.

The plugin runs in **local sessions where it is enabled**. Existing sessions may
need a reload or restart after installation. Remote/cloud sessions, VS Code's
Copilot Chat, and other plugin clients are not supported by this implementation.
Plugin installation does not grant access to accounts or bypass organization policy.

## Install

Add this repository as a marketplace, then install the plugin:

```sh
copilot plugin marketplace add sidanmor/copilot-prompt-enricher
copilot plugin install prompt-enricher@sidanmor-prompt-enricher
```

Direct repository installation also works in current CLI versions, but is
deprecated upstream in favor of marketplace installation:

```sh
copilot plugin install sidanmor/copilot-prompt-enricher
```

In the Copilot app, use **Customize** to add the marketplace and enable
**prompt-enricher**, if those controls are available in your app version.
Restart or reload existing local sessions, then submit a prompt and open:

```text
/enricher ui
```

**Migrating from the standalone extension:** disable or move your old
`$COPILOT_HOME/extensions/prompt-enricher` copy before enabling this plugin.
Do not load both copies: they register the same hook, command, tool, and canvas.
The plugin reuses the existing history location; installation does not import
or upload your data.

## Controls

| Control | Effect |
| --- | --- |
| `!raw your prompt` | Skip enrichment once; remove the `!raw ` prefix. |
| `/enricher off` | Turn enrichment off in this session. |
| `/enricher on` | Turn it back on. |
| `/enricher status` | Show this session's state and last outcome. |
| `/enricher ui` | Open the local history canvas. |
| Ask Copilot to preview enrichment for quoted sample text | Use the `prompt_enricher` tool without submitting that sample as a task. |

Slash commands and blank messages do not trigger an AI call. Session on/off state
resets to **on** when the extension reloads. Disable the plugin to turn it off
across sessions.

The canvas shows session names, submissions/previews, original and improved text,
status, duration, copy buttons, and a bounded line diff. Readable prompt cards sit
side by side on wide screens and stack in narrow panels. Colors follow the app
theme, with light/dark system defaults when viewed outside the app.
**Recorded sessions only** is checked by default. Uncheck it to include sessions
without recorded prompt pairs.
**Previous** and **Next** select the adjacent prompt, including across the
25-item list boundaries. The counter shows the selected prompt's position out of
the filtered total, not a page number.
It records even when
closed. Session metadata loads in the background; idle refreshes check a cheap
revision rather than repeatedly rebuilding the entire view.

The history comparison is observational. It does **not** provide approval-before-submission:
preview a sample separately when you want to inspect a result first.

## Customize enrichment

Open `/enricher ui`, then select **Settings**. Check or uncheck capabilities and
add up to **2,000 characters** of your own editing preferences.

### Watch the Settings walkthrough

See how to choose capabilities, add instructions, preview a sample, save or undo
changes, restore defaults, and inspect a request's **Settings used** snapshot.

https://github.com/user-attachments/assets/27b4eaac-6732-4156-b02b-e9b2096d7dba

**Turn sound on** for Andrew's US English narration
(`en-US-AndrewMultilingualNeural`). The 98-second walkthrough includes on-screen
English captions.
[Download the Settings MP4](docs/videos/prompt-enricher-settings.mp4) or
[download English captions](docs/videos/prompt-enricher-settings.en.vtt).

*Recorded in the actual canvas UI with isolated demo settings and synthetic
session data. The preview was generated by Copilot before recording and replayed
for the walkthrough; waiting time is shortened. Actual wording and latency vary.*

### Step-by-step: choose, preview, then save

1. Open a local Copilot session with the plugin enabled, run `/enricher ui`, and
   select the **Settings** tab next to **History**.
2. Choose the capabilities you want. For a less expansive prompt that still
   suggests useful checks, uncheck **Expand useful detail** and check
   **Emphasize verification and edge cases**. These changes are an unsaved draft.
3. Enter editing preferences in **Additional enrichment instructions**. For example:

   ```text
   Use plain language and at most three short bullet points.
   Keep each bullet under twenty words.
   Keep the no-code-change restriction explicit.
   ```

4. Scroll to **Try your current draft** and enter this **Sample prompt**:

   ```text
   Help me plan a fix for the login bug. Don't change code yet.
   ```

5. Click **Preview enrichment**. Compare **Original sample** with **Enriched
   preview**, especially the instruction not to change code. Adjust the draft and
   preview again if needed. Each preview uses Copilot model usage and is recorded
   in this panel's session history, but does not save settings or submit a task.
6. Click **Save changes** when you are satisfied. Wait for the **Saved revision**
   status. Future eligible prompts use the saved preferences; simply closing the
   panel or switching tabs does not save anything.
7. To inspect an earlier result, select **History**, open a prompt record, and
   expand **Settings used**. It shows the settings captured for that request, not
   whatever is saved now. A preview made before saving is labeled **Unsaved draft**.

The sample is a request to *plan*, not permission to implement. The editor cannot
see the login code or earlier conversation; the main assistant resolves that
context. Different model calls can produce different wording.

### Default capabilities

| Capability | Default |
| --- | --- |
| Clarify the objective | On |
| Structure requirements and deliverables | On |
| Expand useful detail | On |
| Suggest a useful approach | On |
| Clarify success criteria | On |
| Highlight missing context | On |
| Add illustrative examples | Off |
| Suggest alternatives and trade-offs | Off |
| Emphasize verification and edge cases | Off |

The six enabled defaults carry forward the original editor's behavior. Additional
instructions start empty. For example: "Prefer plain language and concise bullet
points." Unchecked options stop proactive additions, never requirements already in
your original prompt. With everything unchecked, the editor makes only a minimal,
faithful clarification; `/enricher off` still bypasses automatic enrichment.

![Prompt Enricher Settings showing six enabled core improvements, three optional additions, custom instructions, and draft preview controls.](docs/images/prompt-enricher-settings.png)

### Save, discard, and restore

| Action | What changes |
| --- | --- |
| **Preview enrichment** | Generates a result using the current draft and a sample of up to 12,000 characters. Does not save preferences. |
| **Save changes** | Saves this draft for future eligible requests. Makes no model call. |
| **Discard changes** | Drops unsaved edits and loads the latest saved settings. Confirm when prompted. |
| **Restore defaults** | Puts the six-on/three-off defaults and empty additional instructions into the draft. Click **Save changes** to apply them, or **Discard changes** to cancel. |

The separate `prompt_enricher` tool uses **saved** settings, not an unsaved canvas
draft. Keep custom instructions about editing style; do not enter secrets,
credentials, or sensitive project details.

**Save changes** makes preferences apply to future requests in all enabled local
sessions using the same Copilot home on this device. Saving makes no model call.
Requests already running keep their settings snapshot. If another panel saves
first, your draft is preserved and **Save changes** is disabled. Copy any custom
text you want to keep, choose **Discard changes** to load the latest settings,
then reapply your edits. Conflicting saves never silently overwrite another panel.
Session on/off state remains separate and resets on extension reload as before.
After updating the plugin, reload extensions or restart older sessions so they
load the version that supports these settings.

The original request and fixed protections take precedence over capability
settings, which take precedence over custom preferences. These are instructions
to the AI editor, not deterministic output guarantees or new tool permissions.
History's **Settings used** shows each new request's snapshot; older entries say
settings were not recorded. Closing or switching tabs never saves a draft.

## What the AI does

The prompt editor expands useful details and clarifies objectives, constraints,
deliverables, and completion criteria without inventing facts or mandatory
requirements. Optional ideas stay optional. Questions stay questions, plans stay
plans, and quoted prompts remain material to edit, not commands to execute.
Simple messages stay concise.

The editor cannot read your conversation or attachments. References must be
resolved by the main assistant using its existing context. Generated context
cannot override your original request or the assistant's safety rules.

There is no 180-word limit. Output is requested within 5,000 characters and rejected
above 6,000. The exact instructions are in
[`configuration.mjs`](extensions/prompt-enricher/configuration.mjs);
[`generate.mjs`](extensions/prompt-enricher/generate.mjs) applies them to the
isolated worker.

**Cost and latency:** each enriched submission or explicit preview makes an
additional model call using `auto` and the locally signed-in CLI account. That
account can differ from the app's selected repository account. Calls add latency
and consume Copilot usage. Generation has a 30-second timeout; failures are
reported and the original prompt continues unchanged.

## How it works under the hood

The plugin has two independent paths: a submission hook that generates enrichment,
and a local canvas that displays the recorded result. Closing the canvas does not
stop recording.

```mermaid
flowchart LR
    Prompt["Your submitted prompt"] --> Hook["Submission hook"]
    Hook -->|Authored text only| Worker["Isolated Copilot CLI worker"]
    Worker <-->|Model request and response| Service["Copilot model service"]
    Worker -->|Improved prompt| Hook
    Hook -->|Original message plus advisory context| Main["Main Copilot session"]
    Hook -->|Original, result, status| DB[("Local SQLite history")]
    DB --> Server["Loopback HTTP server"]
    Server --> Canvas["Prompt Enricher canvas"]
```

For the execution sequence, module map, storage and privacy boundaries, canvas
refresh flow, and instructions for debugging or changing the plugin, read the
[Under the hood guide](docs/under-the-hood.md).

## Privacy and storage

- Prompt text is sent to Copilot's model service to generate enrichment. This is
  **not offline inference**. The dashboard itself adds no external uploads,
  analytics, or third-party assets.
- Original/improved pairs are stored locally at
  `$COPILOT_HOME/extension-data/prompt-enricher/history.sqlite`.
  `COPILOT_HOME` defaults to `~/.copilot`.
- Saved preferences and per-request settings snapshots are in that same local
  database. Additional instructions are sent to the model with enriched prompts;
  do not enter secrets. Clearing session history does not reset saved preferences.
  Resetting preferences does not remove snapshots from older records.
- Worker runtime state lives under
  `$COPILOT_HOME/extension-data/prompt-enricher/runtime`, outside the installed
  plugin. Copilot can retain normal inference/session data there.
- Recognized trailing app metadata is excluded from enrichment and originals.
  Extraction is conservative because the hook exposes no separate authored-text
  field; ambiguous or unknown formats can remain. Quoted/fenced examples are kept.
- The session catalog reads `session-state/*/workspace.yaml` metadata only, not
  transcripts. Sessions predating activation have no recorded pairs.
- The loopback-only dashboard uses a random access token, host/origin checks,
  restricted assets, and text-only prompt rendering. Do not share its temporary
  URL or treat it as a permanent Dashboard bookmark.
- Retention defaults to 30 days; choose 7, 30, 90, or until cleared. Cleanup occurs
  during use, not on a timer when Copilot is closed.
- Clearing history requires confirmation and affects only the selected session's
  recorded pairs. It does not delete the Copilot session, worker inference data,
  transcripts, backups, or already-loaded views.

The published repository contains source and synthetic tests only, not your
prompt history, runtime state, local settings, or credentials.

## Update and uninstall

```sh
copilot plugin update prompt-enricher@sidanmor-prompt-enricher
copilot plugin uninstall prompt-enricher@sidanmor-prompt-enricher
```

Reload/restart existing sessions after an update or uninstall. Uninstalling the
plugin does not erase its separate local data. Use the canvas's clear controls
before uninstalling if you want to remove recorded pairs.
For a direct repository installation, use just `prompt-enricher` instead of the
`plugin@marketplace` name in these commands.

## Troubleshooting

If the CLI is not found, install it on `PATH` or set `COPILOT_CLI_PATH` to its
native executable or JavaScript entry point, then restart Copilot. Native Windows
installations use `copilot.exe`; npm installations can use
`node_modules/@github/copilot/npm-loader.js` in the global npm prefix. Batch
wrappers (`.cmd`/`.bat`) cannot be launched directly by the SDK.

If enrichment fails, check `/enricher status`, CLI sign-in, model access, and the
extension's log in the app. Missing canvas support is a host compatibility issue,
not a reason to disable policy checks. If commands or canvases collide, remove
the old standalone copy or another instance of the plugin.

## Development

No npm dependencies are bundled. The host supplies `@microsoft/copilot-sdk`;
do not install it into the extension just to make host imports resolve.

```sh
npm test
npm run check
copilot --plugin-dir . plugin list --json
```

This plugin uses Copilot's documented **legacy manifest format** because its
`extensions` field configures executable extension directories. The similarly
named Agent Plugins 1.0 field instead contains client-specific metadata.
The eager `extension.mjs` registers its hook, tool, command, and canvas together;
there is intentionally no lazy activation manifest that would leave the
automatic hook dormant.

Licensed under [MIT](LICENSE).
