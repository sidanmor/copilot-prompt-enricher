# Prompt Enricher for GitHub Copilot

Automatically clarify your Copilot prompts. Compare the original and improved
text, choose what to improve, and add your own editing preferences.

Your original message stays intact. Enrichment is **advisory context**, not
replacement instructions or permission to do extra work.

> [!IMPORTANT]
> **Before you install, you need all three:**
>
> 1. The **GitHub Copilot desktop app**. Local app sessions only; VS Code
>    Copilot Chat and remote or cloud sessions are not supported.
> 2. The **[Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/cli-getting-started)**
>    installed separately, **signed in**, and available on your `PATH`
>    (`copilot --version` must work in a new terminal), or pointed to by
>    `COPILOT_CLI_PATH`.
> 3. **Node.js 22.13 or newer** (`node --version`).
>
> If any of these is missing, enrichment is skipped or the canvas does not open.
> See [Requirements](#requirements-and-supported-surfaces) and
> [Troubleshooting](#troubleshooting).

[Install](#install) | [Controls](#controls) |
[Settings](#customize-enrichment) | [Troubleshooting](#troubleshooting)

## Install

Run these two commands in a terminal to add the marketplace and install Prompt Enricher:

```sh
copilot plugin marketplace add sidanmor/copilot-prompt-enricher
copilot plugin install prompt-enricher@sidanmor-prompt-enricher
```

Restart or reload existing local Copilot sessions. Submit a prompt, then run
`/enricher ui` to see the result.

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

## Controls

| Control | Effect |
| --- | --- |
| `!raw your prompt` | Skip enrichment once. The prefix is removed before submission. |
| `/enricher off` | Turn enrichment off in this session. |
| `/enricher on` | Turn it back on. |
| `/enricher status` | Show this session's state and last outcome. |
| `/enricher ui` | Open the local history canvas. |
| Ask Copilot to preview quoted sample text | Use `prompt_enricher` without submitting the sample as a task. |

Blank messages, slash commands, and runtime-only notifications make no model call.
Automatic enrichment also passes through prompts whose first non-whitespace character
is `[` or `<`, such as `[Session Factory run]`. Recognized HydraFusion critique
handoffs and already-clear commands such as `push to main` are recorded as
skipped without a model call. Enrichment resets to **on**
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
  a line diff, and **Settings used**. New records also show a reason such as
  **Already clear**, **Resolved a reference**, or **Invalid model output**.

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
| Apply matching prompt patterns | On |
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
the editor only makes a minimal clarification when it materially helps.
Use `/enricher off` to bypass it.

### Prompt patterns

With **Apply matching prompt patterns** on, the editor checks whether your
prompt clearly matches one of ten patterns. If it does, it adapts the useful
parts of that pattern as advisory context. Prompts that match none, such as
most coding tasks, are improved normally.
Your own deliverables, counts, and constraints always win over a template.

| Pattern | Used when you... | Structure |
| --- | --- | --- |
| Problem Solver | describe a problem you're struggling with | Root causes vs. symptoms, what you control, root-cause solutions |
| Professional Editor | ask to edit or rewrite your text | Weak wording, repetition, weak claims; sharper rewrite in your style |
| Future Simulator | consider an action or decision | Optimistic, pessimistic, and most likely scenarios, and how to improve odds |
| Expose My Blind Spots | want critique of your thinking | Biases, unsupported assumptions, alternative perspectives |
| Personal Tutor | want to learn a topic | Basics to advanced, examples, exercises, understanding checks |
| Creative Engine | ask for ideas | 15 non-obvious ideas ranked by novelty, potential, feasibility; top three developed |
| Researcher | ask for in-depth analysis | Facts vs. interpretations vs. assumptions, gaps, evidence strength |
| Time Optimizer | share tasks or habits | Time wasters, what to eliminate or automate, a better routine |
| Team of Experts | face a multi-faceted problem | Five expert views, agreements, disagreements, combined solution |
| Self-Critical Answer Checker | ask a question where accuracy matters | Answer, self-critique, then an improved answer |

The templates are defined in `PROMPT_PATTERNS` in
[`configuration.mjs`](com.github.copilot/extensions/prompt-enricher/configuration.mjs).

![Prompt Enricher Settings showing six enabled core improvements, three optional additions, custom instructions, and draft preview controls.](docs/images/prompt-enricher-settings.png)

### Save, discard, and restore

| Action | What changes |
| --- | --- |
| **Preview enrichment** | Uses the unsaved draft and a sample of up to 12,000 characters. Records a preview in this panel's session, but saves no settings and submits no task. |
| **Save changes** | Applies the draft to future eligible requests across enabled local sessions sharing the same Copilot home. Makes no model call. |
| **Discard changes** | Replaces unsaved edits with the latest saved settings. Confirm when prompted. |
| **Restore defaults** | Resets the draft to Auto, seven on / three off, and empty instructions. Save to apply, or discard to cancel. |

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

The editor adds advisory context only when it can materially clarify a request,
without answering it or inventing requirements. Unsolicited suggestions are
labeled optional and filtered by the enabled capabilities. Plans stay plans.
Quoted prompts are text to edit, not tasks to execute.

It receives your prompt and editing preferences. On recognized short follow-ups
such as “ok, let's implement it” or “use option two,” it can also receive up to
2,000 characters from the most recent assistant reply in that session. It does
not receive the full conversation, files, or attachments. Previews and standalone
prompts do not include prior replies. The enricher adds only task-specific details
supported by that reply; if context is missing or adds no value, it skips the
model call or returns no enrichment. For a bare confirmation such as “yes,”
enrichment quotes a short, unambiguous preceding reply locally, preserving any
warning without asserting authorization. Otherwise it skips the confirmation.
Enrichment cannot override your request or safety rules.

**Cost and latency:** model-generated enrichments and previews make an extra call
to the chosen model (Auto by default),
using the signed-in CLI account (which may differ from the app's repository
account). It consumes Copilot usage and adds latency. After 30 seconds, generation
times out; errors are reported and your original prompt continues unchanged.

## How it works under the hood

A submission hook generates enrichment; a separate local canvas displays it.

```mermaid
flowchart LR
    Prompt["Your submitted prompt"] --> Hook["Submission hook"]
    Hook -->|Authored text and optional prior reply excerpt| Worker["Isolated Copilot CLI worker"]
    Worker <-->|Model request and response| Service["Copilot model service"]
    Worker -->|Improved prompt| Hook
    Hook -->|Original message plus advisory context| Main["Main Copilot session"]
    Hook -->|Original, result, status| DB[("Local SQLite history")]
    DB --> Server["Loopback HTTP server"]
    Server --> Canvas["Prompt Enricher canvas"]
```

See the [Under the hood guide](docs/under-the-hood.md) for execution flow, modules,
output limits, storage, and debugging. Editor instructions live in
[`configuration.mjs`](com.github.copilot/extensions/prompt-enricher/configuration.mjs);
[`generate.mjs`](com.github.copilot/extensions/prompt-enricher/generate.mjs) runs the isolated worker.

## Privacy and storage

- Prompt text, additional instructions, and any prior reply excerpt used for a
  follow-up go to Copilot's model service. The excerpt is not saved separately
  in the local prompt-pair database. Use `!raw ` or disable enrichment if you do
  not want to send this context to the enrichment worker.
  **This is not offline inference.** The canvas adds no external uploads,
  analytics, or third-party assets.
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

```sh
copilot plugin update prompt-enricher@sidanmor-prompt-enricher
copilot plugin uninstall prompt-enricher@sidanmor-prompt-enricher
```

Reload or restart existing sessions afterward. Uninstalling preserves local data;
clear recorded pairs in the canvas first if you want them removed.

For direct repository installations, use `prompt-enricher` instead of
`prompt-enricher@sidanmor-prompt-enricher` in these commands.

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

The plugin uses an [Agent Plugins 1.0](https://agent-plugins.org/specification)
manifest. Copilot loads the executable extension from the fixed
`com.github.copilot/extensions/prompt-enricher/` directory. The manifest's
`extensions.com.github.copilot.logo` is `assets/preview.png`; keep the copies at the
plugin root and in the extension's `assets/` identical.
`extension.mjs` eagerly registers the hook, tool, command, and canvas so automatic
enrichment works before opening the panel. See the [internals guide](docs/under-the-hood.md)
before changing activation.

Licensed under [MIT](LICENSE).
