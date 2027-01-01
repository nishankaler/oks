# Working with chat, plugins and project tools

These features are on the development branch. A fresh profile starts in **No folder**. Upgrading preserves the currently selected project and existing chats.

## Start with a question

1. Select **Chat without folder** or type `/chat`. Pick a connected model. A model request can use paid credits.
2. Type your question. To include one or more documents, choose **+ → Add text files**, type `/text-files` or drop the files on the composer. Review the text, uncheck any files to exclude and choose **Add to draft**. Studio inserts a copy with each filename. You can edit it before sending.
3. For a second opinion, use `/compare` with two to four models. Each gets a fresh conversation and the comparison prompt. No prior messages, grants or separate attachments transfer. Inspect the destinations and costs before approving.
4. To continue a conversation in a project, select **Attach folder**. Pick a folder to move the chat there and retain its history. Cancel to keep the chat and draft where they are. Use `/chat` to start a separate folder-free conversation.

No folder uses private app storage to group conversations. It supplies no project instructions, repository, terminal, file operations or Full access. The model can still see messages, previous turns and explicitly selected content. Separately selected tools such as MCP, browser and computer controls can have access beyond chat. Approve only the operations you intend.

Individual text selection accepts up to six nonempty UTF-8 files of 128 KB each and 32,000 characters combined. Studio checks for binary data, common credential files and some secret patterns. Inspect the text yourself. Sending includes it in chat history. Use **Attach images** separately for supported images.

## Pick a model and check usage

**Settings → Account → Sign in with ChatGPT** opens a browser sign-in using the official Codex CLI and a separate Studio profile. Choose a model and click **Use in chat**. OpenAI receives the conversation and any approved context. Check your account’s reported Codex allowance in **Account** or **Model usage**. Signing out in Studio disconnects its ChatGPT models and linked apps. Other sign-ins are unchanged.

Open the model picker to compare parameter counts, context and output limits. In the marketplace, choose **More info** to see exact token counts and model capabilities. Use **Filters** to set a minimum context, output length or parameter count. Values from other providers are labeled separately. Some publishers keep model sizes private.

Select the indicator below the composer for **Chat status**. Context used measures the last model request. Reported turn totals include every step, including any repeated inputs. A window based on the listed model capacity is an estimate. Switching models clears the previous model’s gauge.

## Bring your plugins

**Plugins** has one search for Studio apps, tools, instructions and marketplace entries. The bundled snapshot covers 2,925 entries from 18 sources. Studio groups related entries into 2,533 catalog rows with 2,875 distinct listing IDs. Searching the snapshot works offline. Publishers may move or withdraw an entry.

1. Search for a name or capability. Select a tile to see its description and available actions. Choose **Source** when there are several listings. Verify the publisher before connecting or importing. Studio uses [bundled images](licenses/App-logos.txt), supported local artwork and fallback icons.
2. Open **Sources** to add a public GitHub `owner/repository`. Studio detects marketplace indexes and standalone manifests. **Choose local source** reads an index on disk. **Refresh public indexes** uses anonymous GitHub requests. Failed refreshes preserve the last usable index.
3. Choose **Inspect** to see supported contributions. GitHub inspection reads files from the displayed commit. Choose **Select**, then use **Select page** and **Review selected** for a batch. Check skipped items and use **Preview** to read individual contributions. A review can contain up to 1,024 entries, including up to 12 from GitHub.
4. **Scan this Mac** searches common user plugin folders, caches and snippets when requested. Cached plugins can be inactive in their original app. Filter by **On this Mac**, clear the search and choose **Review all local**. Uncheck entries to exclude and confirm **Import selected**. Scan results last until you quit.
5. Use **Add plugin → Choose file or folder** for a specific plugin, archive or project rules folder. **Add plugin → Import Markdown** imports an instruction file. **Installed** shows saved entries and **Updates** finds changed revisions. Use **Review update** to inspect them before replacing a saved copy.

Each imported pack is a reviewed snapshot. Removing it leaves the original files and separately approved connections in place. Some listings require another host, an account or a program you install separately. Studio can import static text from supported prompt hooks as instructions for manual use. It never activates third-party hooks, scripts or extension binaries. For a suggested language server, open a matching file, run `/language`, review the language and executable, then select a trusted installed program and enter its arguments.

For a connected ChatGPT account, choose **Refresh apps** in Plugins. Choose **Use account** to link a supported app for this session and review every tool request. Choose **Set up** for a provider that needs authorization, then refresh after connecting. Imported app declarations never sign you in.

| Source | What you can use in Studio | Limits |
| --- | --- | --- |
| Agent plugin folder or ZIP | Supported Markdown skills, agent descriptions, commands, rules, prompts and output styles. Look for `plugin.json`, `.codex-plugin/plugin.json`, `.claude-plugin/plugin.json`, `.cursor-plugin/plugin.json` or `gemini-extension.json`. | Select trusted instructions per message. Suggested prompts go to your draft. Host-specific command logic, routing, hooks and scripts stay inactive. |
| Markdown, Markdown rules, Copilot instructions | Review a file, import it, then choose **Use in chat** or select it with `$`. | Studio treats imported instructions as text. They can influence model behavior. |
| App declarations | Review a matching Studio app or select a saved connection and choose **Use in chat**. | A name match is a suggestion. Providers may expose different tools. Another host’s app ID and sign-in never become Studio credentials. |
| MCP JSON | Review a Streamable HTTP or SSE endpoint, or a local command. Studio also recognizes OpenCode’s `mcp` entries. | Studio omits source headers, credentials, environment values and local arguments. Authenticate and review trusted arguments separately. |
| VS Code extension directory or VSIX | Compatible snippet, color theme, language association and Markdown chat contributions. | Studio reads declarative data. It has no VS Code extension host. Activation code, native modules, webviews, grammars and language servers from the extension stay inactive. |
| Standalone snippets and themes | Import supported JSON, JSONC, `.code-snippets` or `.tmTheme` files. Use Control-Space for snippets. Apply or reset editor colors in Plugins. | The palette uses supported editor foreground and background colors. Custom languages use literal suffixes or basenames, scope aliases and supported line comments. Built-in mappings take priority. |

The reader accepts ZIP and VSIX archives up to 32 MB. It reads supported entries in memory and skips execution. Agent plugin text is limited to 512 KB per file and 4 MB per bundle. The local pack reader accepts up to 150 sources per review. The imported library is limited to 32 MB across all sources. For an oversized scan, filter the list and review smaller groups. A prompt-only pack can be useful even when its original hooks cannot run.

**Tool sets** saves up to 20 named groups of installed instruction plugins and enabled connections. Choose a set, review any changed or missing tools and click **Add to chat**. Selection adds each item once. The saved reference contains the item’s kind, ID and display name. A plugin contributes up to 35,000 instruction characters. Keep the combined plugin and tool context within 36,000 characters. Review long instructions in Plugins.

## Investigate a project

Open **Project tools** in the sidebar or use `/project-tools`.

| Command | Workflow |
| --- | --- |
| `/codebase` | Ask a question or enter a path or symbol. Studio ranks local excerpts using names, terms, paths and declarations. Open the source or choose up to six excerpts and add a question with file and line references to your draft. Search uses no model. The scan is bounded to 600 files, 250 directories and 8 MB. |
| `/knowledge` | Open the wiki to navigate Markdown headings and likely entry files. Save local notes or make a playbook with one step per line and inputs such as `{{feature}}`. Fill in the inputs and review the prepared draft. |
| `/tasks` | Add tasks with priority and acceptance criteria, or paste a checklist. Review up to two read-only investigations together. Select a single task and **Implement in a new Git worktree** to start a task with Pico on a fresh branch at the reviewed commit. Inspect results from the original board. Local uncommitted work stays in the original checkout. The worktree and branch remain for review. |
| `/symbols` | Find common source declarations and open the matching file at the line. This is a local text scan and can miss language-specific syntax. |
| `/tests` and `/problems` | Review detected package scripts or test commands, start or stop a run, inspect output and open a source diagnostic. Recognition includes Node, Jest, Vitest, pytest, Go, Swift and Rust. Support varies by project layout and installed tools. Add a diagnostic to a draft for help. |
| `/review-notes` | Review a Git comparison, mark files, add line comments and replies, resolve threads and draft feedback. Check stale notes against the latest diff. Comments stay local unless you share them separately. |
| `/replace` | Preview a literal single-line replacement, select files and confirm the changes. Use **Undo batch** for the last replacement or language rename. A change to a target file blocks restoration. |

The wiki and question search are local views of selected sources. Agent runs use your configured models and depend on Studio running on this Mac. There is no hosted agent fleet or cloud workstation included.

## Edit and debug

Press **⌘P** to open a file. Explorer supports creating files and folders, rename, duplicate, recent files, Git history and blame. Select **Edit in Studio** for the editable buffer. Save separately to write the file.

| Shortcut or control | Action in the editor |
| --- | --- |
| ⌘F, ⌘G, ⇧⌘G | Find and replace, then move to the next or previous match. |
| Control-G, Control-Space | Jump to a line or declaration, or insert a snippet or local word. |
| ⌘K | Request a reviewed edit for the selection, or generate or complete code at the cursor. Check the model, instruction and nearby context. Accept changes into the draft or discard the suggestion. |
| ⇧⌥F, ⌘/, ⌘D | Format a supported draft with bundled parsers, toggle line comments, or duplicate lines. |
| ⌘Z, ⇧⌘Z | Undo and redo buffer changes, including accepted suggestions, formatting and conflict choices. |
| F12 | Open Language tools at the current saved source location. Save any changes first. |
| Explain, Refactor, Test | Add the selected excerpt and a request to the chat draft. |

For complete Git conflict blocks, inspect current, incoming and, when available, base text. Choose one side or both, check the buffer, then save. Staging is separate. In the website preview, **Inspect element** captures a selected element for a draft. **Preview console** lets you start listening, filter errors and copy selected output. Check for private values before sharing.

Use `/language` to choose a trusted local stdio language server. Studio opens one saved project file up to 256 KB for up to 15 minutes. Query definitions, references, hover text, completions or diagnostics. For rename, place the cursor inside an identifier, enter the new name, preview every occurrence and choose **Review rename**. Studio accepts complete UTF-16 text edits for one identifier, rejects unsupported file operations and stops the server after writing. Batch changes have a limit of 24 files and 250 edits. Rename also limits combined before-and-after text to 4 MB. Undo lives in memory for the latest batch in each of 12 recent projects.

Use `/debug` to run a trusted Node.js entry file, set up to 20 breakpoints, step through code, inspect the stack and limited locals, or stop the process. Sessions time out after ten minutes. Project scripts, debug targets, language servers and local MCP commands run with your Mac permissions. Review the exact command and project before starting.

## Verify a development build

Run the development checks listed in the [README](README.md). `npm run test:chat` uses a disposable profile, simulated model replies, a local MCP fixture and a language server fixture. It exercises the renderer and main process together, including Git worktrees, real file changes, an intentionally failing test and a Node debugger session. It requires no live account, external plugin login or paid inference. `npm run test:chatgpt` uses a temporary profile and simulated provider to check browser sign-in, context usage, connector approvals and sign-out. `STUDIO_CHECK_PACKAGE=1 npm run package` repeats the chat suite and other desktop checks against the packaged application files.

## Local code completion (experimental)

Open a project file, choose **Edit in Studio**, then select **Local AI · 531 MB** and confirm the download. If the model is already installed, select **Local AI off** to enable it. Studio remembers your choice.

Pause at the end of a line while typing. Press **Tab** to accept the suggested text, **Esc** to dismiss it or **⌘Z** to undo an insertion. Suggestions pause when Tab moves focus. The first suggestion may take several seconds while the model loads.

Studio bundles [llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b10000) on macOS. It downloads and verifies [Qwen2.5-Coder 0.5B Base](https://ollama.com/library/qwen2.5-coder:0.5b-base) once. Suggestions use nearby text on your Mac and work offline without a separate app, account or API key. Chat keeps using your selected model.

Select **Local AI on** to stop the engine. It also unloads after two idle minutes. To reclaim disk space, quit Studio and delete only `~/Library/Application Support/OpenKey Studio (OpenCode)/qwen-coder-313e7db38447.gguf`.

## Local AI for chat (experimental)

On an Apple silicon Mac, open **Settings → Experimental**. If prompted, install Qwen3.5-0.8B (4-bit) and MLX. Setup needs Python 3.11–3.14 and 2 GB free. The one-time download contacts PyPI and Hugging Face. Training and inference run with network access disabled.

Turn on **Local AI** and **Next prompt** to get a suggested follow-up after an assistant reply. Press **Tab** to put it in your draft or **Escape** to dismiss it. **Test prediction** shows timing and memory use.

### Drafts and project searches

- **Complete as you type** can start loading Qwen on your Mac as you type a short, single-line draft. This warm-up uses no draft text and runs no tools. After you pause, the local model can suggest a few words. Press **Tab** to insert them or **Escape** to dismiss.
- **Suggest relevant files** searches locally after a pause in a project chat. Select any of the three suggested paths to attach files for the next message. The suggestions alone send no file contents. Remove an attachment with its **×** before sending.
- **Predict tool calls** uses the local model after Send to anticipate a file or symbol search while the selected model works. The model can request the prepared paths and line numbers with `studio_locate`. This search runs no commands, edits or web requests. Results are hints from a bounded scan and can miss matches or become outdated.

### Local compaction

Turn on **Compact conversations locally** to use the local model for `/compact` and automatic compaction. For automatic summaries, also enable **Settings → Chats & storage → Automatic compaction**. The latest two turns stay in context. The selected model receives the saved summary, which may include short excerpts of earlier user messages, with later requests. Check important details against the transcript.

If local compaction fails or you cancel it, Studio leaves the history unchanged. It will not retry the summary with a cloud provider. **Summarize recent chat** remains a separate preview in the offline side chat.

### Train on this Mac

Choose **Codex** or **Claude Code**, then **Train locally**. Studio reads local Codex sessions and archived sessions under `~/.codex` or Claude Code projects under `~/.claude/projects`. It needs at least 24 usable follow-ups from two or more chats. It checks the model on separate conversations before activating the new weights. If you cancel or the check fails, the current model stays in place. Turn off **Personalized next prompts** to use the original model again.

Training uses up to 192 examples in memory. Studio saves the adapter in `~/Library/Application Support/OpenKey Studio/LocalPredict`. Sensitive-text filtering is best effort. Weights can retain details from your history, so keep them private. Personalization applies only to next prompts.

### Composer tools

Open the chip menu next to **Add context**. **Improve prompt** edits the wording of your draft and previews the result below the original. Press **Tab** to accept or **Escape** to keep your draft. If the rewrite appears to change the request, Studio may show no suggestion.

**Ask offline** opens a temporary side chat using the main conversation. In a project chat, **Search project** looks for relevant code on your Mac. Ask about a filename or symbol, open a file in the inspector, or attach a file in the composer. The side chat shows the paths and starting lines of the excerpts it used. The scan is limited and skips ignored, generated and potentially sensitive files. Turn off **Search project** to stop looking up files for new questions.

The offline model can explain code, suggest fixes and write snippets. It cannot browse the web, run commands or change your files. Closing the panel clears the side conversation.
