# Under the hood

[Back to the README](../README.md#how-it-works-under-the-hood)

Prompt Enricher is an SDK extension shipped inside a Copilot plugin. It does not
replace the main assistant or rewrite its system prompt. It intercepts submitted
text, asks a separate model session to improve it, and returns advisory context.
The canvas displays history, edits shared preferences, and generates explicit
draft previews. It does not approve or resubmit main-session prompts.

## Architecture and startup

The [README architecture diagram](../README.md#how-it-works-under-the-hood) shows
the two paths: enrichment and history display.

1. Copilot discovers [`plugin.json`](../plugin.json), an
   [Agent Plugins 1.0](https://agent-plugins.org/specification) manifest. Copilot
   loads client-specific extensions from the fixed
   `com.github.copilot/extensions/` directory, which contains the
   `prompt-enricher` extension directory.
   [The marketplace manifest](../.github/plugin/marketplace.json) supplies catalog
   metadata and the plugin's repository-relative installation source.
2. The host launches
   [`extension.mjs`](../com.github.copilot/extensions/prompt-enricher/extension.mjs). There is no lazy
   `extension.json`: the submission hook must register before a canvas or tool is
   requested. Host permissions, plugin enablement, and organization policy still
   determine whether it can launch.
3. The extension resolves Copilot home, opens the shared history database, and
   creates its recorder. The database initializes its tables and cleans recognized
   app envelopes out of older submission originals.
4. `joinSession()` registers `onUserPromptSubmitted`, `/enricher`, the
   `prompt_enricher` tool, and the `prompt-enricher-history` canvas together.
   The canvas declaration supplies a 16 px PNG launcher icon relative to
   `extension.mjs`; Copilot owns the launcher and its “Prompt Enricher” label.
5. Each extension process starts with `enabled = true` and a fresh `lastResult`.
   These are session-process state, not persistent global preferences. Independent
   session processes share the database file, not these variables.

The host provides `@microsoft/copilot-sdk`; the repository has no npm runtime
dependencies to install. It also uses Node built-ins, including `node:sqlite`.
See [requirements](../README.md#requirements-and-supported-surfaces) for host and
Node compatibility.

## What happens when you send a prompt

This sequence shows an eligible submission with recording available. Blank
messages, slash commands, disabled enrichment, and bypasses branch earlier.

```mermaid
sequenceDiagram
    actor User
    participant Host as Main Copilot session
    participant Hook as Submission hook
    participant DB as Local SQLite history
    participant Worker as Isolated CLI worker
    participant Model as Copilot model service

    User->>Host: Submit prompt
    Host->>Hook: onUserPromptSubmitted(prompt, sessionId)
    Hook->>Hook: Extract authored text and check eligibility
    Hook->>DB: Read saved configuration and begin record with snapshot
    opt Recognized contextual follow-up
        Hook->>Host: Read recent main-assistant message events
        Host-->>Hook: Latest eligible reply excerpt, if available
    end
    Hook->>Worker: Authored text, captured configuration, optional reply excerpt
    Worker->>Model: Editor instructions and JSON input
    Model-->>Worker: Improved prompt
    Worker->>Worker: Reject empty or oversized output
    Worker->>Worker: Stop worker runtime in finally
    alt Generation succeeds
        Worker-->>Hook: Improved prompt
        Hook->>DB: Finish record as enriched
        Hook-->>Host: additionalContext with advisory wrapper
    else Generation fails or times out
        Worker-->>Hook: Error
        Hook->>DB: Finish record as failed
        Hook-->>Host: Report failure; no added context
    end
    Note over Host,Hook: Original request remains the main task
    Host->>Host: Continue the user's turn
```

### Input extraction and early exits

[`user-text.mjs`](../com.github.copilot/extensions/prompt-enricher/user-text.mjs) implements
`extractUserText()`. The hook receives app-composed text, not a separate
authored-text field. The parser recognizes a specific trailing message-source
reference with a valid UUID and revision, then removes adjacent known app blocks.
It preserves authored whitespace and line endings, fenced examples, and
unrecognized formats. A submission with no message-source reference that consists
only of `<system_notification>` and `<system_reminder>` blocks (runtime
coordination updates such as child-session status) has no authored text. When
history opens, it applies the same extraction to older submission records, removing
those that have no authored text, so the canvas lists only messages you wrote. It is
not a general XML sanitizer or a perfect authorship
detector: intentionally identical unwrapped examples can be ambiguous.

[`hook.mjs`](../com.github.copilot/extensions/prompt-enricher/hook.mjs) applies these decisions in order:

| Input or state | Model call | History outcome | Effect on the main message |
| --- | --- | --- | --- |
| Empty authored text, or first non-whitespace character is `/`, `[`, or `<` | No | No record | Unchanged |
| Authored text starts with `!raw ` | No | `bypassed` | Remove the five-character prefix only |
| Enrichment disabled for the session | No | `disabled` | Unchanged |
| Recognized HydraFusion critique handoff or already-clear push command | No | `skipped` | Unchanged |
| Contextual follow-up with no previous reply | No | `skipped` | Unchanged |
| Bare confirmation with a short, unambiguous yes/no question | No | `enriched` | Add the quoted prior reply as a reference, not permission |
| Bare confirmation without such a question | No | `skipped` | Unchanged |
| Eligible submission | Yes | `enriching`, then `enriched`, `skipped`, or `failed` | Add useful context on success; otherwise unchanged |

Bypass/disabled outcomes are recorded without reading enrichment preferences.
Eligible requests capture preferences before recording or inference; failures
reading preferences report an error and preserve the original rather than silently
using unknown settings. Bypass detection requires the prefix at the start, without leading
spaces. Its `modifiedPrompt` slices the submitted message, preserving attached
app context. Normal enrichment does not return a `modifiedPrompt`.

### The isolated model worker

[`configuration.mjs`](../com.github.copilot/extensions/prompt-enricher/configuration.mjs) composes
the fixed protections and enabled/disabled capability instructions.
[`generate.mjs`](../com.github.copilot/extensions/prompt-enricher/generate.mjs) owns
`generateContext()`. Short implementation follow-ups use the previous-reply
lookup, including the `impelement` typo. Bare confirmations are resolved locally
only from a short reply with a single recognizable confirmation question.
When the lookup has no usable reply, enrichment is skipped. Eligible model calls
create a new `CopilotClient`
with `mode: "empty"` and a spawned-stdio runtime. It is not a warm shared worker.

The worker session uses the captured configuration's `model` (default `"auto"`) and receives
an explicit editing request followed by JSON containing `sourceText`, `customInstructions`,
and `previousAssistantReply` when relevant.
User preferences remain JSON data, not concatenated into the system message.
It has no available tools; extensions, skills, repository hooks, configuration
discovery, and host/repository custom-instruction discovery are disabled.
Its permission callback rejects requests. The editor instructions use
`systemMessage: { mode: "replace", ... }` on this **separate worker only**;
the main user's session keeps its existing system instructions.

On recognized contextual follow-ups, the hook reads one backward page of up to
16 main-assistant message events from the active session via the SDK. It sends
at most 2,000 UTF-16 code units of text from the newest eligible reply in
`previousAssistantReply`, not reasoning, tool data, or other messages. The worker
treats this excerpt as untrusted context for resolving references, not authority.
If the lookup is unavailable, the hook reports it and skips enrichment rather than
sending a generic fallback. Standalone prompts and previews skip the lookup. If the
model cannot extract concrete task-specific details, it returns a null advisory
context; the hook records a skip and leaves the original message unchanged. The worker does not receive a
transcript or attachment contents. It uses
the locally signed-in CLI account to contact Copilot's model service. This adds a
model request and usage before the main assistant continues. It is not offline
inference.

The instructions request `advisoryContext` (a useful string or null) and may
allow a `suggestions` object keyed by capability. The worker ignores suggestions
in disabled categories and prefixes enabled ones with **Optional**. For
follow-ups, only the reference resolution is accepted. A verbatim or
formatting-only restatement is dropped. Code rejects unstructured replies, blank
fields, and more than 6,000 JavaScript string code units (`.length`) of rendered
context. There is no automatic retry. Format validation does not verify that the
remaining prose preserves intent.
The hook wraps the result in `<prompt-enrichment>` with explicit warnings that it
is interpretation, not user instructions or authorization.

Worker session creation and inference are raced against a 30-second timer.
`client.forceStop()` runs in `finally`. Runtime discovery, directory preparation,
and shutdown can add overhead, so this is not a strict end-to-end wall-clock
guarantee.

[`runtime.mjs`](../com.github.copilot/extensions/prompt-enricher/runtime.mjs) resolves the executable:
`COPILOT_CLI_PATH` takes precedence; otherwise it searches `PATH` (`Path` is also
accepted) for a native CLI. On Windows it can also use the global npm installation's
`node_modules/@github/copilot/npm-loader.js`. Explicit `.cmd`/`.bat` wrappers are
rejected because the SDK cannot launch them directly.

Opening Settings loads `GET /api/models` on demand. A separate, short-lived
CLI client calls `listModels()` using the same account/runtime as enrichment,
without creating an inference session or sending prompt text. Policy-disabled
models are omitted; Auto is always a UI option. Concurrent loads in one panel
share a request. Discovery times out after 15 seconds and always stops its client;
failures stay visible and can be retried with **Refresh models**.
The list is not an entitlement guarantee: access can change, and generation
errors never silently substitute another model.

### Status and explicit previews

`/enricher on|off|status|ui` changes session state or opens history. The
`prompt_enricher` tool accepts `{}` for status, or
`{"prompt":"Explain what a unit test is."}` for a preview. These are tool arguments,
not slash commands or HTTP endpoints.

Previews call the same generator and record `kind: "preview"` using the current
session ID. They preserve sample text verbatim, do not apply hook-only
bypass rules such as `!raw`, and can run even when automatic enrichment is off.
They apply the generator's same early skips and return advisory
text to the caller without submitting the sample as a new main task. `lastResult`
tracks hook notifications, not a complete log of preview or bypass activity.

### Shared preferences and draft previews

The browser and server import the same capability definitions, defaults, and
validators from `configuration.mjs`. Seven core improvements default on, including
prompt patterns; examples, trade-offs, and extra verification default off. When
prompt patterns are enabled, `buildInstructions()` appends the ten
`PROMPT_PATTERNS` templates and matching rules to the worker's system message.
Custom preferences default empty
and are limited to 2,000 JavaScript string code units. Unknown flags, unsupported
schemas, and non-boolean choices are rejected rather than silently ignored.

`History.configuration()` reads a dedicated `enrichment_configuration` row.
`saveConfiguration(config, expectedRevision)` atomically updates only a matching
revision. A stale save receives HTTP 409. This is separate from the existing
integer-valued retention settings. Providers read the saved configuration afresh
for each request; in-flight requests do not change when a different panel saves.

The Settings UI keeps its draft separate from saved configuration. Polling updates
clean forms but preserves dirty drafts and reports conflicting revisions. Save
does not invoke AI; Restore defaults changes only the draft; Discard reloads saved
values. Unsaved drafts do not survive a page reload, and the UI requests the
browser's standard unsaved-changes warning.

[`preview.mjs`](../com.github.copilot/extensions/prompt-enricher/preview.mjs) supplies the common
preview path. Tool previews capture saved settings; canvas previews validate an
explicit draft without saving it. Both call the same isolated generator, preserve
the sample text verbatim, and record a settings snapshot. Preview samples have a
12,000-character limit. Each panel server permits one running preview at a time,
without blocking configuration saves or history reads. The browser allows
45 seconds for this explicit model request instead of the normal ten-second
history-read timeout.

Settings are editor guidance, not a semantic enforcement engine. Fixed protections
and the original request outrank capability settings; settings outrank custom
preferences. No checkbox grants tools or permits task execution.

## History and data boundaries

Let **home** mean `COPILOT_HOME`, defaulting to `~/.copilot`.

| Location | Owner and contents |
| --- | --- |
| `home/extension-data/prompt-enricher/history.sqlite` | Shared local prompt pairs, settings snapshots, outcomes, preferences, and retention |
| `home/extension-data/prompt-enricher/runtime/` | Separate worker working directory and Copilot runtime data |
| `home/session-state/*/workspace.yaml` | Main-session names and timestamps, read by the catalog |
| Installed plugin directory | Source and UI assets; not the destination for prompt history |

These are logical paths; the code uses `node:path` for platform separators.
The database is ordinary local SQLite, not encrypted by the plugin. SQLite WAL,
a five-second busy timeout, and `secure_delete=ON` are enabled; these do not erase
transcripts, runtime data, backups, or every possible filesystem copy.

[`history.mjs`](../com.github.copilot/extensions/prompt-enricher/history.mjs) stores records with a
random UUID, source session ID, `submission`/`preview` kind, original text,
enriched text, status, outcome reason, timestamps, duration, error, and
instruction version. New records evaluated by the generator include their configuration
snapshot and use `configurable-v6` as their instruction-version label. Legacy
records keep their stored versions and are not assigned a reason retroactively.
Schema migration adds missing nullable columns under a write transaction so
simultaneous providers cannot race the column migration.
Duration measures the recorded operation, not model inference alone.

Settings schema version 2 adds `model`. Existing version-1 preferences migrate to
Auto under the startup write transaction, preserving capabilities and custom text
and advancing the saved revision. Historical JSON snapshots are not rewritten.
Older panels must reload; version-1 saves are rejected instead of erasing a model
selection they cannot represent. **Settings used** displays the captured model,
or identifies Auto as the legacy default for pre-model snapshots.

Saved settings missing a newer capability, such as prompt patterns, gain that
capability's default at startup, keeping other choices and advancing the revision.
Each process reads only the capabilities it knows and preserves other saved
checkbox values when saving. Older snapshots show capabilities they did not
capture as **Not recorded**. If saved settings are invalid, the canvas still
loads history and reports the settings error separately without changing them.

`finish()` updates only a still-`enriching` row. Clearing a session while a request
is running cannot resurrect its deleted record. Defaults retain 30 days; allowed
values are 7, 30, 90, and 0 (until cleared). Maintenance runs during history use,
at most once a minute per connection, or immediately after a retention change.
It deletes expired rows and marks still-running rows older than two minutes as
interrupted failures. Nothing schedules cleanup while the plugin is stopped.

Startup cleanup strips recognized app metadata from older submission originals
and deletes app-only submission records. It does not regenerate older enrichment
or sanitize explicit preview samples. Older enriched text may still reflect
metadata present when it was originally generated.

[`recorder.mjs`](../com.github.copilot/extensions/prompt-enricher/recorder.mjs) reports begin/finish
write errors without stopping enrichment when the notification succeeds.
Database construction itself happens before registration and is not protected by
this recorder: a startup database failure can prevent the extension from loading.
A recorded enrichment is evidence of generation, not proof the main turn completed.
Clearing session records does not reset shared preferences; resetting preferences
does not erase historical snapshots containing older custom instructions.

## How the canvas stays responsive

```mermaid
flowchart TD
    Open["Canvas open callback"] --> Server["One loopback server per panel instance"]
    Server --> UI["Serve HTML, CSS, JS and diff helper"]
    UI -->|GET api/view| View["Combined view snapshot"]
    DB[("Shared SQLite history")] --> View
    Catalog["Background catalog scan"] --> View
    Metadata["workspace.yaml metadata only"] --> Catalog
    View -->|Sessions, page, selected pair, revision| UI
    UI -->|GET api/version while visible| Version["Cheap change check"]
    Version -->|Changed: request another view| UI
```

`extension.mjs` stores a pending server promise by `instanceId`, deduplicating
concurrent opens. `onClose` closes that server. Panel IDs are transient; history is
keyed by record/session IDs, so closing a panel does not delete pairs.

The host mirrors its canvas theme attributes and semantic color/typography tokens
onto the document. `ui.css` consumes those tokens directly, so app style changes
apply without reloading or discarding drafts. `data-color-mode` takes precedence
over the OS preference; standalone pages use system light/dark defaults. Palette
aliases resolve on both the root and body to support either token injection scope.
List entries, controls, captions, secondary headings, and prompt text inherit the
app's body typography directly, without canvas-specific size reductions or line
spacing. The main title and code diff use the documented title/code tokens.
The content security policy allows inline stylesheet elements for the host's
mirrored theme and Rampa palette. Inline scripts and style attributes remain
blocked, and stylesheet/network sources remain restricted to the canvas origin.

[`server.mjs`](../com.github.copilot/extensions/prompt-enricher/server.mjs) binds to
`127.0.0.1` on an OS-selected port and generates a 32-byte random access token.
The initial document URL carries the token. The UI stores it in `sessionStorage`,
removes it from the visible URL, and uses `x-enricher-token` for API requests.
Host/origin checks, a restrictive content security policy, and text rendering
limit exposure. The static HTML shell and JS/CSS assets contain no history and do
not require the token, so browser reload can recover it from `sessionStorage`.
Every data API still requires the token. A new browser session without it can
load the shell but cannot read history or change settings. This is local access protection,
not user-account authentication or an encrypted storage boundary.

| Internal route | Purpose |
| --- | --- |
| `GET /api/view` | Sessions, paginated list, selected record, revision, and either settings or a settings error |
| `GET /api/version` | Lightweight database/catalog change revision |
| `GET /api/configuration` | Current saved configuration and revision |
| `GET /api/models` | Discover enabled models through the signed-in CLI account; no inference task |
| `POST /api/configuration` | Validate and save `{ config, expectedRevision }`; stale revision returns 409 |
| `POST /api/preview` | Generate `{ prompt, config }` using the draft; does not save settings or submit a main task |
| `GET /api/sessions`, `/api/records`, `/api/record` | Separate read endpoints retained by the server |
| `POST /api/clear` | Delete one session's pairs; JSON requires `sessionId` and `confirm: true` |
| `POST /api/retention` | Set retention using JSON `{ "days": 7 }`, for example |

These are implementation details, not a stable public integration API. Use the
canvas controls rather than saving a server URL or distributing its token.

[`catalog.mjs`](../com.github.copilot/extensions/prompt-enricher/catalog.mjs) reads session metadata
with at most 16 concurrent readers. The server caches catalog results for
30 seconds and deduplicates scans. A manual Refresh requests a new background
scan; views never wait for it. Catalog errors are surfaced while recorded history
remains available. No transcripts or worker-session history are imported.

[`ui.js`](../com.github.copilot/extensions/prompt-enricher/ui.js) checks revisions about every
500 ms while visible and idle; it requests a full view only when the revision
changes or the user navigates/refreshes. History requests have a ten-second timeout.
Obsolete view requests are aborted and revision checks suppress stale responses.
Lists load 25 records at a time. Previous/Next selects adjacent prompts across
those boundaries; the counter shows the selected prompt's position in the
filtered total. `/api/view` accepts `direction=previous|next` and anchors selection
to the supplied record ID, so new arrivals do not cause duplicate navigation.
The session list displays at most 150 matches
with search to narrow them. [`diff.mjs`](../com.github.copilot/extensions/prompt-enricher/diff.mjs)
compares lines locally, declining inputs over 300 lines each.

The database revision combines this connection's writes with SQLite's
`data_version` for other connections. The server captures it **before** assembling
the view, so a completion racing with assembly is noticed by the next check.

## Debugging and extending the plugin

From the repository root, use the existing commands:

```sh
npm test
npm run check
copilot --plugin-dir . plugin list --json
```

The last command checks plugin discovery; it does not exercise a model or prove a
canvas host is available. Avoid activating this local mount and an installed copy
in the same session. Use a disposable `COPILOT_HOME` when testing installs or
seeding demo history, and never publish real database files or loopback tokens.

| Change or investigation | Start here |
| --- | --- |
| Registration, session controls, canvas lifecycle | [`extension.mjs`](../com.github.copilot/extensions/prompt-enricher/extension.mjs) |
| Which submissions run and what the assistant receives | [`hook.mjs`](../com.github.copilot/extensions/prompt-enricher/hook.mjs), [`hook.test.mjs`](../com.github.copilot/extensions/prompt-enricher/hook.test.mjs) |
| App envelope parsing | [`user-text.mjs`](../com.github.copilot/extensions/prompt-enricher/user-text.mjs), parser cases in `hook.test.mjs` |
| Prompt quality, model isolation, timeout | [`generate.mjs`](../com.github.copilot/extensions/prompt-enricher/generate.mjs) |
| Capabilities, defaults, instruction composition, validation | [`configuration.mjs`](../com.github.copilot/extensions/prompt-enricher/configuration.mjs), [`configuration.test.mjs`](../com.github.copilot/extensions/prompt-enricher/configuration.test.mjs) |
| Shared saved/draft preview behavior | [`preview.mjs`](../com.github.copilot/extensions/prompt-enricher/preview.mjs) |
| Executable discovery and writable runtime directory | [`runtime.mjs`](../com.github.copilot/extensions/prompt-enricher/runtime.mjs), [`runtime.test.mjs`](../com.github.copilot/extensions/prompt-enricher/runtime.test.mjs) |
| Stored data, retention, API, revision races, catalog failures | [`history.test.mjs`](../com.github.copilot/extensions/prompt-enricher/history.test.mjs) and the modules it imports |
| Canvas layout, requests, copy, and diff | [`ui.html`](../com.github.copilot/extensions/prompt-enricher/ui.html), [`ui.css`](../com.github.copilot/extensions/prompt-enricher/ui.css), [`ui.js`](../com.github.copilot/extensions/prompt-enricher/ui.js) |

For a failed submission, start with `/enricher status` and its history outcome.
If the extension never loads, inspect its log using the app's extension
diagnostics; database or registration failures happen before commands can work.
Logs use `session.log()` for notifications. Never add `console.log()` to an
extension: stdout carries SDK JSON-RPC. Use synthetic text for troubleshooting;
this code does not intentionally log original or enriched prompt bodies.

For slow generation, inspect the worker path and account/model access.
For slow history, inspect `/api/view` and `/api/version` in browser network tools,
without copying access tokens into bug reports. Session names loading slowly
should not block prompt display.

When changing editor instructions, preserve the outer-task/intent rules, worker
isolation, and original-message precedence. Update the stored instruction-version
label when appropriate so future records identify the changed editor.
Renderer assets are read into memory when a panel server starts: restart the
extension or open a fresh panel instance after asset edits. Reload/restart the
session after registration or hook changes.

## Limits of this explanation

The diagrams describe this repository's code, not Copilot's internal model
routing, account-level billing, or service-side retention policies. `auto` model
selection and SDK launch/authentication behavior belong to the installed host.
This project has no separate encryption layer, conversation-aware editor,
approval-before-send gate, historical reconstruction, or guaranteed remote/cloud
session support. See [privacy and storage](../README.md#privacy-and-storage) for
the user-facing boundaries.
