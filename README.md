# Prompt Enricher for GitHub Copilot

Automatically clarify your Copilot prompts. Compare the original and improved
text, choose what to improve, and add your own editing preferences.

Your original message stays intact. Enrichment is **advisory context**, not
replacement instructions or permission to do extra work.

[Install](#install) | [Controls](#controls) |
[Settings](#customize-enrichment) | [Troubleshooting](#troubleshooting)

## Watch the one-minute demo

Install the plugin, open the canvas, and compare two examples: explaining code
and planning a login-bug fix.

https://github.com/user-attachments/assets/878e5763-6ad1-4c8c-9401-c399a1858e52

Demo uses illustrative prompts. Actual results and response times vary.

[Download video](docs/videos/prompt-enricher-demo.mp4) |
[English captions](docs/videos/prompt-enricher-demo.en.vtt)

## See it in action

Run `/enricher ui` to compare prompts, switch sessions, and copy either version.

![Prompt Enricher canvas showing the original login-bug planning request on the left and the expanded prompt on the right, with the instruction not to change code preserved.](docs/images/prompt-enricher-original-and-improved.png)

*Actual canvas with illustrative demo prompts.*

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

Both examples preserve the original restrictions. Copilot receives your original
message alongside the enrichment; a request to plan does not authorize edits.

## Requirements and supported surfaces

- A GitHub Copilot app/runtime with SDK extensions and prompt-submission hooks.
  The canvas also requires desktop app support for extension canvases; the
  terminal CLI alone has no side panel.
- A separately installed, signed-in [Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/cli-getting-started),
  available on `PATH`, and an account with Copilot model access.
- Node.js 22.13 or newer in the extension host (`node:sqlite`) and for development.

Supported in **enabled local sessions only**, not remote/cloud sessions, VS Code
Copilot Chat, or other plugin clients. Installation does not grant account access
or bypass organization policy.

## Install

1. Add the marketplace and install the plugin:

   ```sh
   copilot plugin marketplace add sidanmor/copilot-prompt-enricher
   copilot plugin install prompt-enricher@sidanmor-prompt-enricher
   ```

2. Restart or reload existing local sessions.
3. Submit a prompt, then run `/enricher ui` to see the result.

You can also add the marketplace and enable **prompt-enricher** through the app's
**Customize** controls, if your version provides them.

Direct installation still works in current CLI versions but is deprecated
upstream:

```sh
copilot plugin install sidanmor/copilot-prompt-enricher
```

**Migrating from the standalone extension:** disable or move your old
`$COPILOT_HOME/extensions/prompt-enricher` copy first to avoid duplicate controls
and hooks. The plugin reuses existing local history without uploading it.

## Controls

| Control | Effect |
| --- | --- |
| `!raw your prompt` | Skip enrichment once. The prefix is removed before submission. |
| `/enricher off` | Turn enrichment off in this session. |
| `/enricher on` | Turn it back on. |
| `/enricher status` | Show this session's state and last outcome. |
| `/enricher ui` | Open the local history canvas. |
| Ask Copilot to preview quoted sample text | Use `prompt_enricher` without submitting the sample as a task. |

Blank messages and slash commands make no model call. Enrichment resets to **on**
when the extension reloads; disable the plugin to turn it off across sessions.

History opens by default. Use **Settings** in the top bar to customize enrichment,
then **Back to history** to return. The Settings button stays visible while scrolling.
The canvas follows the app's selected theme, colors, and typography, including
style changes while it is open. Outside the app, it follows your system's light
or dark mode.

In **History**:

- **Recorded sessions only** starts checked. Uncheck it to show unrecorded sessions.
- Drag the Sessions or Prompts list's right-hand divider to resize it. You can
  also focus either divider and use Left/Right arrows, Home, or End. Prompts
  resizing hides when its layout stacks; narrow panels stay full-width.
- **Previous** / **Next** select adjacent prompts across 25-item list boundaries.
  The counter shows prompt position / filtered total, not page number.
- Each record shows original and improved text, status, duration, copy buttons,
  a line diff, and **Settings used**.

Recording continues with the canvas closed. History is not an approval step:
preview a sample separately if you want to inspect enrichment before using it.

## Customize enrichment

1. Run `/enricher ui` and open **Settings**.
2. Choose an **Enrichment model** (default: **Auto**) and check the capabilities
   you want. Add editing preferences in **Additional
   enrichment instructions** (up to **2,000 characters**).
3. Under **Try your current draft**, enter a **Sample prompt** and click
   **Preview enrichment**. Compare the original and result.
4. Click **Save changes** and wait for **Saved revision**. Closing the panel or
   returning to history does not save.

For shorter prompts with useful checks, uncheck **Expand useful detail** and
check **Emphasize verification and edge cases**. Try these additional instructions:

```text
Use plain language and at most three short bullet points.
Keep each bullet under twenty words.
Keep the no-code-change restriction explicit.
```

Use either [example prompt](#prompt-examples) as your sample, or watch the
[Settings walkthrough](#watch-the-settings-walkthrough).

### Choose a model

The dropdown loads models from your signed-in **CLI account**, which may differ
from the app's account. Use **Refresh models** to retry or update the list.
This only changes the enrichment worker, not your main conversation's model.

Previews use the draft model; **Save changes** applies it to future prompts across
enabled local sessions. Running requests keep their captured model. If a model
becomes unavailable, it stays selected and errors are reported, not silently
switched to Auto. Model availability, cost, and latency vary by account and policy.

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

Additional instructions start empty. Unchecking a capability stops proactive
additions, not requirements in your original prompt. With all capabilities off,
the editor still makes a minimal clarification. Use `/enricher off` to bypass it.

![Prompt Enricher Settings showing six enabled core improvements, three optional additions, custom instructions, and draft preview controls.](docs/images/prompt-enricher-settings.png)

### Save, discard, and restore

| Action | What changes |
| --- | --- |
| **Preview enrichment** | Uses the unsaved draft and a sample of up to 12,000 characters. Uses Copilot, records a preview in this panel's session, but saves no settings and submits no task. |
| **Save changes** | Applies the draft to future eligible requests across enabled local sessions sharing the same Copilot home. Makes no model call. |
| **Discard changes** | Replaces unsaved edits with the latest saved settings. Confirm when prompted. |
| **Restore defaults** | Resets the draft to Auto, six on / three off, and empty instructions. Save to apply, or discard to cancel. |

The `prompt_enricher` tool uses **saved** settings, not the canvas draft.
Keep custom instructions about editing style; never include secrets, credentials,
or sensitive project details.

**Save conflict?** Your draft is preserved and saving is disabled. Copy any custom
text you need, click **Discard changes**, then reapply your edits.

**Checking past results:** in **History**, expand **Settings used** for the
request's snapshot. Running requests keep their captured settings; older records
may have no snapshot. Previews made before saving say **Unsaved draft**.

Your original request and fixed protections outrank capabilities, which outrank
custom preferences. Settings guide the model; they do not guarantee exact wording
or grant tool permissions.

### Watch the Settings walkthrough

Choose capabilities, preview a sample, save or undo changes, and inspect settings.

https://github.com/user-attachments/assets/27b4eaac-6732-4156-b02b-e9b2096d7dba

98 seconds, with Andrew narration and English captions.
[Download MP4](docs/videos/prompt-enricher-settings.mp4) |
[English captions](docs/videos/prompt-enricher-settings.en.vtt)

*Actual canvas with isolated demo data. Copilot generated the preview before
recording; it is replayed with shortened waiting time. Actual wording and latency vary.*

## What the AI does

The editor clarifies objectives, constraints, and deliverables without inventing
facts or mandatory requirements. Optional ideas stay optional; questions stay
questions; plans stay plans. Quoted prompts are text to edit, not tasks to execute.

It receives your prompt and editing preferences, not your conversation history,
files, or attachments. The main assistant resolves those references. Enrichment
cannot override your request or safety rules.

**Cost and latency:** each enrichment or preview makes an extra call to the chosen
model (Auto by default),
using the signed-in CLI account (which may differ from the app's repository
account). It consumes Copilot usage and adds latency. After 30 seconds, generation
times out; errors are reported and your original prompt continues unchanged.

## How it works under the hood

A submission hook generates enrichment; a separate local canvas displays it.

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

See the [Under the hood guide](docs/under-the-hood.md) for execution flow, modules,
output limits, storage, and debugging. Editor instructions live in
[`configuration.mjs`](extensions/prompt-enricher/configuration.mjs);
[`generate.mjs`](extensions/prompt-enricher/generate.mjs) runs the isolated worker.

## Privacy and storage

- Prompt text and additional instructions go to Copilot's model service.
  **This is not offline inference.** The canvas adds no external uploads,
  analytics, or third-party assets.
- Automatic update checks request public release metadata from GitHub's API.
  GitHub receives normal connection metadata (such as your IP address), but no
  prompts, history, settings, session identifiers, or account credentials are sent.
- Prompt pairs, saved preferences, and per-request snapshots are stored locally at
  `$COPILOT_HOME/extension-data/prompt-enricher/history.sqlite`.
  `COPILOT_HOME` defaults to `~/.copilot`.
- Worker state is stored separately at
  `$COPILOT_HOME/extension-data/prompt-enricher/runtime`. Copilot may retain normal
  inference/session data there.
- Recognized trailing app metadata is excluded; unknown or ambiguous formats may
  remain. Quoted and fenced examples are preserved.
- The session catalog reads `session-state/*/workspace.yaml`, not transcripts.
  It cannot show prompt pairs from before activation.
- The loopback-only canvas uses a random token and host/origin checks. **Do not
  share its temporary URL** or use it as a permanent bookmark.
- Retention defaults to **30 days**; choose **7**, **30**, **90**, or **until cleared**.
  Cleanup runs during use, not while Copilot is closed.
- Clearing history requires confirmation and removes only the selected session's
  recorded pairs, not its Copilot session, transcripts, worker data, backups, or
  loaded views. It does not reset preferences; resetting preferences does not
  remove old snapshots.

The public repository includes no private history, local settings, or credentials.

## Update and uninstall

Prompt Enricher checks for a newer stable GitHub Release in the background when
the extension starts or its canvas opens, at most once every 24 hours across
local sessions sharing the same Copilot home. Checks time out after five seconds
and never run in the prompt-submission path.

When an update is available, the canvas shows a banner with **Release notes**,
**Copy command**, and **Dismiss this version**. Dismissal is saved on this device
across local sessions; a later version can show a new banner. No update is
installed automatically. Direct repository installations use the alternative
command shown in the banner.

Failed checks are reported in the extension log and canvas without stopping
enrichment or hiding history. Attempts, including failures, are cached for
24 hours; the last known release can still be shown while offline. Update metadata
and the dismissed version are stored in the local history database and are not
removed by clearing prompt history.

```sh
copilot plugin update prompt-enricher@sidanmor-prompt-enricher
copilot plugin uninstall prompt-enricher@sidanmor-prompt-enricher
```

Reload or restart existing sessions afterward. Uninstalling preserves local data;
clear recorded pairs in the canvas first if you want them removed.

For direct repository installations, use `prompt-enricher` instead of
`prompt-enricher@sidanmor-prompt-enricher` in these commands.

For notifications without opening the canvas, select **Watch > Custom >
Releases** on this GitHub repository. Users on older plugin versions must update
once before the in-plugin banner is available.

## Troubleshooting

- **CLI not found:** add it to `PATH` or set `COPILOT_CLI_PATH`, then restart
  Copilot. Point to a native executable (`copilot.exe` on Windows) or JavaScript
  entry point (`node_modules/@github/copilot/npm-loader.js` under the global npm
  prefix). The SDK cannot launch `.cmd` or `.bat` wrappers directly.
- **Enrichment fails:** check `/enricher status`, CLI sign-in, model access, and
  the extension log in the app.
- **Models do not load:** use **Refresh models** after checking CLI sign-in.
  For an SDK protocol-version error, update the Copilot app and run `copilot update`,
  then restart. Check that `COPILOT_CLI_PATH`, if set, points to the updated CLI.
- **After updating:** reload older sessions and panels to use the model-aware settings
  schema. Existing preferences migrate to Auto; historical snapshots are unchanged.
- **Canvas unavailable:** confirm your host supports extension canvases.
  Do not disable policy checks to work around compatibility issues.
- **Duplicate commands or canvases:** disable the old standalone extension or
  duplicate plugin, then reload.

## Development

The host supplies `@microsoft/copilot-sdk`; no npm dependencies are bundled.
Do not install the SDK into the extension to resolve host imports.

```sh
npm test
npm run check
copilot --plugin-dir . plugin list --json
```

The plugin uses the documented **legacy manifest format**: `extensions` points
to executable extension directories, unlike Agent Plugins 1.0 metadata.
`extension.mjs` eagerly registers the hook, tool, command, and canvas so automatic
enrichment works before opening the panel. See the [internals guide](docs/under-the-hood.md)
before changing activation.

### Publish an update

Keep the version in `plugin.json`, `package.json`, and both version fields in
`.github/plugin/marketplace.json` in sync. After merging and validating the new
version, create and push its tag, then publish a stable GitHub Release:

```sh
git tag vX.Y.Z
git push origin vX.Y.Z
gh release create vX.Y.Z --verify-tag --title "vX.Y.Z" --generate-notes --latest
```

Replace `X.Y.Z` with the actual semantic version. Drafts, prereleases, and tags
without a published release do not trigger update banners. The checker uses
GitHub's latest stable release, not the marketplace version or unreleased commits.
Use **Watch > Custom > Releases** to receive GitHub's release announcements.

Licensed under [MIT](LICENSE).
