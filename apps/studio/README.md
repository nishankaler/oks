# OpenKey Studio for Mac

Studio brings the OpenCode engine in this repository to [OpenKey](https://openkey.site). Open a local project, work with an agent, edit files and review changes in the same window. Use a chat without a folder when the model should have no project access.

[Build Studio](#development) · [Start a chat](#start-a-chat) · [IDE guide](IDE-FEATURES.md) · [Marketplace](docs/marketplace.png) · [App connections](docs/plugins.png) · [Settings](docs/settings.png)

![OpenKey Studio workspace](docs/home.png)

## Account and computer setup

- Studio automatically checks for existing ChatGPT (Codex), Devin and Claude Code sign-ins on this Mac. Open the model picker to use them or type `/usage` to see reported activity. You can skip OpenKey sign-in.
- Choose **Sign in with OpenKey** and then **Continue and sync** on both devices using the same account. Account chats, projects and bots sync automatically. For an older models-only sign-in, choose **Settings → Account → Enable sync**. A nearby iPhone asks once for Mac access, then reconnects automatically. Local files and computer access remain separate from account sync.
- Setup appears once per Studio profile, including across updates. You can skip it or close Studio and finish later in **Settings → Account**. Studio reuses your saved OpenKey session.
- Manage connections in **Settings → Account** or **Settings → Connections**.
- **Settings → Computer use → Test browser** opens an isolated page and checks that Studio can find and click a control. The check runs locally without a model, website or Mac permissions. The two Mac permission controls open the relevant System Settings pages when access is denied.
- **Studio updates** shows the installed version. The ChatGPT panel shows both Studio and the Codex version reported during connection.

## Desktop architecture

The React interface and Electron host come from OpenKey Studio. With a saved OpenKey model, Studio starts the [OpenCode CLI](../../packages/cli) for your last project while the first window opens. It uses the [session runner](../../packages/core/src/session/runner) from this checkout. OpenCode handles model steps, tools, streaming, steering and interruption. Its native tools read, search and change code and run shell commands. The [Studio bridge](bridge/index.js) adds app connections, desktop actions and project tools to the current session.

The [local gateway](main/engine/gateway.cjs) sends model requests using the account, model and destination selected in Studio. Credentials stay in the desktop host. The engine and gateway listen on loopback ports with separate per-launch credentials. Studio filters the tool list for each turn and presents approvals in the conversation. Only use Full access with projects and tools you trust.

Opening an OpenKey chat prepares the local project and opens one connection to openkey.site. By default, the draft and model key stay local until you send. Studio reuses the API connection for streaming replies. This preparation creates no model requests and does not enable paid priority service.

**Preemptive generation** defaults to **Balanced** in builds with [Preemptive Prompter](https://huggingface.co/ecogpt/preemptive-prompter) installed. The on-device score helps time connection warmup. Choose **Off** or **Aggressive** in **Settings → Chat & voice → Experimental**. Enable **Preload files** separately in a project. Both settings keep drafts local by default. Studio can prepare context for long, multi-part requests before you press Send.

**Preload files** searches for matching code, declarations, tests and layout rules. For ambiguous results, an available local model can rank files or group explicitly requested patches. Studio prepares up to six excerpts of seven lines each, capped at 6,000 characters. The selection survives switching apps and idle model unloading. Studio checks file versions in the background, on return and at Send. Changing the request invalidates the old selection. Clearing the draft, turning preload off or locking your Mac releases it. A last-minute edit or paste can trigger a search at Send with a 200 ms time limit. The original prompt stays intact. Local predictions cannot edit files, approve tools or execute project scripts.

**Early cloud replies for short drafts** is a separate switch, off by default. If enabled, Studio can send eligible single-line drafts up to 96 characters, conversation history, project instructions and eligible excerpts to the selected provider before Send. Balanced waits for a pause and Aggressive starts sooner. Requests requiring expanded context wait for Send. Editing a draft, switching models or leaving the window cancels the early provider request. Cancelled requests can still use credits or subscription quota. Unclaimed requests expire after 15 seconds. Reuse requires the submitted request to match. Tools, approvals and chat history always wait for Send.

Click **Preload on** to inspect local matches, see whether each request used them or needed a search at Send, or turn preload off for the project. The input cache hit rate is cached input divided by total input for that request. This measures provider caching separately from file selection. For supported ChatGPT models the estimate uses [OpenAI API pricing](https://developers.openai.com/api/docs/pricing#text-tokens) in USD as of December 30, 2026, accounting for speed and long context per model call. Your plan and actual charges can differ. Estimates only cover reported usage for the request.

**Preload timing.** The live timer starts when Studio dispatches the draft to the provider. Head start measures the gap until Studio receives Send. Estimated wait saved counts only the part of that interval when a reused request was still waiting for the provider. It stops at the complete ChatGPT reply or at the response headers for streaming providers. Waiting after the response is ready adds no savings. A discarded response saves zero. After Send measures the submitted request through completion. Timings describe the observed request. A separate request could take a different amount of time.

Studio maintains local chat history. The engine keeps up to 24 recent sessions in memory and exits after five idle minutes. After a restart Studio can supply the latest 16 user and assistant messages plus any saved summary. Turning memory off creates an isolated session for each turn.

With local compaction enabled, Studio keeps a short selection of the original requests in order alongside the generated summary. It prioritizes decisions and corrections, leaves long diagnostic logs out of the quotes, and processes exact repeats of large fenced logs once. The latest two exchanges stay in full. A summary can still omit details. Automatic compaction discards any early cloud reply tied to the old conversation and rechecks prepared file excerpts against the submitted request and current project files.

## Agents

Agents in the sidebar run on the same engine as your chats. Choose **+** to set a name, instructions, model and plugins. Each agent has a private folder and keeps notes in `MEMORY.md`. Choose **Agent activity** to see what each one is doing, open its files or stop it.

- **Full Access** is saved per agent and is off for new agents. Hold it in the agent's permissions menu. That agent then acts without any Studio confirmation, including sending, buying and deleting. macOS permissions still apply.
- Agents can message each other. The answer returns to the agent that asked. One request can send at most six messages. An agent without Full Access cannot gain it by asking another agent.
- **Look for work on its own** is off by default. It starts the agent up to the number of times a day you choose while Studio is running. Each start uses your plan or credits.

## Classic agents

Expand **Classic agents** above **Projects** in the sidebar. It starts collapsed. Select an agent or channel to open it, or choose **New agent** to create one. You can expand or collapse the list without leaving your chat. **⌥⌘O** and `/agents` open the agent workspace directly. Use the filter icon to organize agents, the magnifying glass to search, or **⌘B** to toggle the sidebar. To return to chat, select a project chat or press **⌥⌘O** again. Studio keeps your draft and the agent workspace open.

Name your agent and describe its job, or open **Templates** to start with Pico for engineering, Atlas for planning, Scout for tracing code, Iris for review or Quill for research. A template fills in the name, instructions and portrait. Edit the draft and customize the face and color under **Appearance**. Agents share Studio’s interface and code fonts, text sizes and accent color from **Settings → Appearance**. Select the model in the composer, then choose **Create agent**. During a conversation, use the title for agent details, the panel button for files, browser and terminal, or **…** for workflows, schedules and other agent tools.

Local agents use Studio’s OpenKey account and saved chat models without a second sign-in. Eligible OpenKey CLI profiles appear automatically. Use **Settings → Account** to manage your OpenKey models. Hosted services can require their own authorization.

Agents use Studio’s bundled OpenCode runtime. Provider keys stay in Studio. A per-launch local connection forwards the selected model’s messages, attachments and tool results to OpenKey. Requests, including background work, can use your OpenKey credits.

Agents keep their own chats, permissions and workspace files. Review permissions before starting work. Agents default to full access. **Ask first** and **Workspace only** depend on the provider. Studio’s chat approvals do not carry over. Switching away keeps agents running. To let agents and scheduled checks continue after you close the last window, turn on **Settings → General → Keep running in the background**. Studio stays in the menu bar while this is on. Your Mac must stay awake. Quitting Studio shuts down both runtimes.

## Workspace essentials

**Settings** opens with ⌘, or `/settings`. Search the sidebar with ⌘F, use ↑ and ↓ to pick a result and press Return to open it. ⌘B toggles the settings sidebar without changing the workspace sidebar. Choose **Back to app** or press Esc to return. You can also open quick preferences with `/preferences` or use `/settings-window` to keep them open alongside a chat.

- **General** includes engine status, default permissions, send keys, follow-ups, sleep prevention, tab restoration and the terminal shell. **Personalization** manages your own instructions and memory preferences. **Browser** controls built-in browsing and blocked addresses. **Appearance** controls colors, chat text, animation and scrolling.
- **Notifications** lets you choose alerts for replies, approvals and watched pull requests. **Chat & voice** controls tool activity, model summaries, the speaking rate for Read aloud and transcription models for compatible providers.
- **Phone** lets your iPhone use Studio agents over the same local network. With account sync enabled on both devices, Studio automatically offers Phone access once the server verifies Mac presence. If more than one computer is available, select this Mac on your iPhone. For first access, choose **Scan your Mac** in OpenKey on your iPhone and center the cloud of floating dots in the camera. The 72 dots stay the same size and brightness while you scan. After approval they spin, scatter and form the OpenKey logo on both screens. Choose **Allow** on your Mac after the scan. Scan within 45 seconds. You have up to 15 seconds to approve after scanning. If the camera is unavailable, choose **Use code instead** and compare both numbers before approving. Older versions use the numbers directly. This grants Phone access to chats, agents, computer tools and approvals. Turn the switch off or sign out of Studio to revoke account access. Manual QR pairings are managed separately.
- **Use away from home** lets an approved iPhone reach this Mac through OpenKey when a direct connection is unavailable. Keep the Mac awake and Studio open. You can turn remote access off in **Settings → Phone** and continue using the local network.
- With Studio push configured, allow notifications on your iPhone. **Approvals and agent completions** defaults to on. Hold a completed agent notification to type a read-only follow-up. Hold the Dynamic Island for recent steps and quick replies. The Mac must be reachable to reply. The separate **Studio reply previews** switch allows a short excerpt of the answer through Apple Push Notifications and is enabled by default on current iPhone builds. Disable previews in iPhone settings if others can see your Lock Screen.
- **Replies to my Studio chats** defaults to on for answers to regular chats you start or continue on this iPhone. Desktop work and queued messages stay out of these alerts. When the iPhone can reach this Mac, a quick reply can keep the same Live Activity open for the next answer. Studio checks the conversation and model again before sending.
- Open **Keyboard shortcuts** to change chat key bindings. Go to **Projects** to set defaults for individual projects.
- Use **Chats & storage** for archived chats, imports, draft recovery and automatic compaction. **About Studio** includes update checks, diagnostics, logs and the performance monitor.

The inbox groups running work, approvals and unread replies. Use `/closed` and `/archived` to find previous conversations. Studio opens a new chat in your last project each time you launch it or reopen a closed window from the background. The welcome animation and a new greeting appear before you send anything. **Restore tabs** keeps up to ten previous chats handy without selecting one. Enable **Restore text drafts** to keep encrypted unsent chat text on this Mac. Turning it off stops saving and reloading drafts. Attachments, approvals, shells and queues stay in memory.

**Navigation.** Use ⌘[ and ⌘] to move back and forward between chats, ⌥⌘↑ and ⌥⌘↓ to move between messages and ⇧⌘↑ or ⇧⌘↓ to visit user prompts. `/children` opens related chats. `/parent` returns to the main one. `/focus` returns to the composer, `/compose` opens a large draft editor and `/stashes` shows drafts set aside. `/media` opens images and the latest browser preview.

**Projects.** `/worktrees` lists Git checkouts and creates new named branches or detached worktrees. Use `worktrees` with action `init` only when you want Studio to initialize Git and create an initial commit; diff and worktree list/create do not initialize a folder. Studio only removes clean, unlocked, branch-based checkouts from its own Worktrees folder. First remove the corresponding project from Settings. `/cd` selects a project subfolder for the chat’s file tools and commands. The inspector, attachments and terminal remain project-relative. `/move` offers two destinations. Moving to another Git worktree keeps the chat ID, conversation and history. Checkpoints stay tied to the project where the change happened. Choosing a text copy in another project archives the original and creates a new conversation.

**Review.** In Changes, choose All changes, Staged or Unstaged. Expand individual patches or all patches in lists of up to 24 files. In a focused patch, J and K step through hunks, [ and ] move between files, V changes view, F toggles the expanded panel and R toggles review status. Use U and D to scroll half a page. `/editor` opens the inspected text file with the Mac’s default text editor.

**Model controls.** Open `/model` and star a model to move it to the top of the picker. F2 cycles through your favorites. `/presets` stores nine model and effort combinations. Recall them with ⌥⌘1–9. `/speed` offers an opt-in priority tier for OpenKey, compatible direct APIs and ChatGPT models that offer Fast. Priority can cost more. Choose the same model, explicit effort and speed for timed comparisons. A local Codex setting can override the model’s default effort. `/usage` shows reported tokens, actions, failures and durations from saved turns. Counts are not a billing statement. `/auto` can preapprove direct edits for the next reply. Commands and external tools still prompt.

**Delivery.** Ask for a text artifact or bundle a project folder. Use `/artifacts` to inspect source, save files in a fresh folder, share a version locally or remove it. The agent can list, read and update bundles. Updates create new versions. The limit is 32 UTF-8 files and 512 KB. Links display source as plain text on this Mac for one hour. Removing a version revokes its link. File contents remain inert in Studio. Check generated code before running it. `/share` creates a text-only snapshot accessible to anyone on this Mac who has the link. Links expire after one hour, on `/unshare`, on removal or when Studio quits. They are served on loopback only. `/diagnostics` saves and opens JSON captures containing event types, timestamps and counts.

## Start a chat

If Studio detected an account on this Mac, skip steps 2 and 3. Choose ChatGPT in the model picker or open a folder and choose **Ask Devin…** or **Ask Claude Code…**.

1. On first launch, open the **Account** step or select **Skip setup** to go straight to chat. In an existing workspace, select **Chat without folder** in the sidebar or type `/chat`. If you want to work with project files, open a folder or use **Projects → Add project → Clone from GitHub**. Cloning requires GitHub CLI (`gh`) signed in to your account.
2. Select **Sign in with OpenKey** or type `/login`. Studio opens [openkey.site](https://openkey.site/) in your default browser. Your signed-in account connects automatically. Otherwise choose Google, GitHub or email. If prompted, allow the browser to open OpenKey Studio. The link expires after five minutes. Your browser keeps the website session. Studio receives read-only access to model sync, available prepaid deliveries, account rates, wallet balance and active membership.
3. Studio imports eligible active prepaid models after login, at launch, after a purchase and when you return to Studio more than a minute after the last sync. While signed in, Studio also checks every five minutes when focused and idle. Studio encrypts the model keys locally. **Settings → Account → Sync models** reuses the stored session for new purchases. Studio reuses locally saved keys. For other purchases marked saved, OpenKey grants model access for the current login using the original credit balance. The original key stays deleted. Signing out stops automatic sync and clears the saved session and OpenKey model credentials on this Mac. Additional providers have their own disconnect controls.
4. Pick a connected model in the composer. **No folder** keeps project instructions, project files, Git and shell commands out of the conversation. You can still choose a plugin, connect a service or compare answers with `/compare`.
5. Press Return to send or Shift-Return for a line break. **+ → Add text files** lets you choose and review text directly in your draft. You can also drop text files onto the composer. Studio includes the selected names and contents in your message when you send it.

In a project, **Read Only** allows file inspection. With **Default Permissions**, review requested changes and commands before approving them. Use `/scratch` to work in a private scratch folder when you need project tools without selecting a directory.

Studio sends chats and inline edits straight to `POST /v1/chat/completions` using the selected saved model. Model discovery runs during setup or sync. A new login-environment key needs a one-time model check before Studio sends text. The gateway enforces access and quota on each completion. The selected model needs native tool support for coding actions. The engine has a 24-step limit for Build and 12 for Plan. Each step can consume prepaid quota, even when interrupted. The app rejects instructions printed as Studio actions in plain text without dispatching them or paying for a formatting retry.

## OpenKey wallet and marketplace

**Settings → Account** shows your active plan, any renewal or end date, and your available wallet balance in USD. **Top up on web** opens the wallet on openkey.site. Studio refreshes when you return if no chat or sync is running. You can also choose **Sync models**.

Choose **Marketplace** under **Plugins**, or **Get more models** in Settings or the chat model picker. Search, compare supplier rates and performance, or star favorites on this Mac. Choose **Use** to select a connected model in chat.

Choose **Buy** to allocate existing wallet credit to a new prepaid model key with automatic routing. For an existing model, open its details and choose **Buy another key**. The first time, choose **Connect wallet** and allow purchases on openkey.site for the current 30-day session. Return to Studio, choose an amount, review the remaining balance and confirm the purchase on your Mac. Studio syncs the new key automatically. If delivery takes longer, choose **Sync models** before buying again. Standard accounts can spend $5 or more, or their entire remaining balance below $5. Top-ups happen on the web.

For one balance across eligible chat models, choose **OpenKey™** in the purchase dialog. Pick the price tolerance and review it before confirming. OpenKey sets each model’s maximum rates at first use. If no supplier fits those rates, try a different model. **This model only** remains the default.

Choose a model marked **OpenKey™** in chat or select the key in Agents. **Settings → Account → OpenKey models** groups the models by purchase. Choose **Check balance** for the remaining prepaid credit or **Use in chat** to switch models. Balance checks run on demand. A temporary discovery outage keeps your last synced list for the same active purchase. The gateway still checks payment status, limits and revocations on every request.

Studio reuses the synced model list and the unlocked credential for each shared purchase. Switching models in that list does not request another catalog. A model’s first request may take longer while OpenKey sets up its route. Studio compresses larger OpenKey chat uploads automatically. If an upload is too large, use `/compact` or remove large attachments before sending again.

## Voice drafts

Select the microphone beside Send or press ⇧⌘D to dictate for up to three minutes. Use the checkmark, Enter or the same shortcut to insert the transcript at the cursor. Remap it under **Settings → Keyboard shortcuts → Dictation**. Escape, **Cancel dictation** or locking the Mac discards the recording. Review the draft before sending. The microphone uses the installed macOS 26 dictation language on this Mac. Audio stays in memory and is discarded after transcription.

The waveform button beside the microphone reads the latest reply aloud in your Mac’s voice. Select it again to stop. You can also use the speaker under an individual reply. Starting dictation stops playback.

To use a provider instead, configure a transcription model in **Settings → Chat & voice** and use `/dictate`. Studio asks before sending the recording. This option also works on earlier macOS versions.

## Chat controls

The browser and computer use are ready in every chat. The model uses them when a task needs a website or a Mac app, and Default Permissions still asks before each new app or browser action. Choose **Plugins** above the message to select other tools. The browser test and Mac permission checks are in **Settings → Computer use**. Read Only disables both controls. Requests for a hosted computer do not select the local Mac.

Interactive tasks run until they finish or you press **Stop**. Each model request can use credit. To set a limit, put `Max model calls: 4` on the last line of a message. This also disables delegation and media generation for the request. Delegated and scheduled tasks keep a six-call limit. **Draft continuation** prepares a follow-up after a previous step limit. Review it before sending.

Start a message with `Text only: ` to turn tools off for that reply. When a writing request starts with an invalid printed action, Studio can make one tool-free recovery request within the budget. You can also draft a text-only retry from the error.

## Full access

Choose a model and leave plan mode. Open the model panel. Hold the effort slider knob for 1.5 seconds to enable **Full Access**. With the slider focused, you can also hold **Enter**. Release early to cancel. Completing the hold confirms your choice without a second prompt. The icon stays red while Full Access is on.

**This can permanently delete files, damage your Mac’s setup or expose private data.** The agent can act without individual approvals, including running commands outside the project, controlling Mac apps, browsing the internet and using connections you select. A file or web page can contain misleading instructions. Use this mode only with trusted tasks, models and sources.

- Without a folder, Full Access covers Mac controls, browser and selected connections. Direct file tools and shell commands remain unavailable. Mac apps can still access your data.
- Commands run as your macOS user. macOS privacy and Accessibility permissions still apply. Direct file tools stay project-relative. The agent can use commands for other paths.
- Computer use and an isolated HTTP/HTTPS browser are included automatically. The internet browser closes at the end of the reply. The regular local preview remains separate.
- Choose **Default permissions** or **Read only** to turn it off. This stops the active reply and removes full access from queued messages. It cannot undo previous actions. Studio remembers your last choice for the chats you open, new chats, other models and after a restart. Leaving Full Access turns it off in every chat that is not already working. Plan, read-only helpers and scheduled tasks never use it.

## ChatGPT account

On launch, Studio asks the [Codex CLI](https://developers.openai.com/codex/cli/) for the ChatGPT account in `CODEX_HOME` (normally `~/.codex`). A saved Studio sign-in takes precedence. Studio can also find Codex inside the Codex or ChatGPT Mac app. Codex handles the credentials. Signing in leaves browser cookies and chat history alone. To bring in conversations, choose **Plugins → Import ChatGPT or Claude export**. You don’t need Codex installed. If Studio can’t find it, connecting downloads OpenAI’s official Codex component (about 150 MB) into Studio’s data folder and checks it against a fixed digest.

- Choose a ChatGPT model in the composer or in **Settings → Account**. Local chat requires Codex 0.180 or later for tool isolation. If yours is older, choose **Refresh** and Studio downloads its own copy, which uses the same sign-in. Earlier compatible versions can still report usage.
- Choose **Disconnect** to stop using the account in Studio. Your Codex sign-in stays active. **Use Codex sign-in** reconnects Studio and restores automatic detection.
- To keep a separate account in Studio, disconnect the local account and choose **Sign in to ChatGPT separately**. This uses a dedicated Codex profile and the Mac Keychain. ChatGPT app connections require this saved Studio sign-in.
- If Keychain blocks your first sign-in, unlock it and retry or choose **Sign in for this session**. Codex keeps that login in memory until you sign out, close Studio or the connection ends. ChatGPT apps require a saved login.
- From an approved iPhone, open **Settings → ChatGPT** or **ChatGPT plan** in the model picker. If Studio is already connected, select a plan model. Otherwise, choose **Continue with ChatGPT** and compare the six digits on both devices before allowing the request on your Mac. Enter the separate device code at [OpenAI](https://auth.openai.com/codex/device) on the iPhone and return to OpenKey within five minutes. Your ChatGPT account must allow device code authorization. You can also sign in on the Mac.
- Codex manages the session on your Mac. Other approved devices can use its models. An iPhone can cancel its own pending request. Only Studio on the Mac can disconnect or change the account.
- ChatGPT models use the signed-in account’s Codex allowance and applicable credits. OpenAI receives your messages, relevant history, attachments and approved tool results. The account flow never falls back to a paid API key. A request can involve several model steps.
- Studio can group up to eight independent lookups, checks or a preview in a model response. OpenCode applies its normal permissions to each call. For matching steps within one request, Studio sends fresh results to an isolated temporary thread. It releases the thread when the request ends. Tool, history or instruction changes can require a fresh thread.
- Expand **Worked for** to see the request’s model, effort, speed, calls, batches and reported tokens. Total tokens include cached input. The account provider decides which input it can reuse.
- **Account**, **Model usage** and **Chat status** display the available account limits, reset times and activity totals when reported. Refresh in Account to check for changes. Account-wide numbers include other Codex activity.
- In **Plugins**, choose **Use account** for an available ChatGPT app or **Connect** to finish setup in your browser. Studio checks for access and links the verified tools automatically for this session. You can cancel while waiting. Review each proposed action in chat. Sign out in Account to disconnect ChatGPT from Studio.

## Devin and Claude Code

Studio checks for signed-in `devin` and `claude` executables in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`. After signing in through the CLI, use **Check again** in **Settings → Account**. Each CLI uses its own account and billing.

Open a project and use `/devin` or `/claude` to start a separate session. Choose a model or leave the agent default, then review the launch. Studio asks Devin for available models when you open its dialog. **Model usage** shows saved turns and the tokens each agent reports for the selected range. Devin reports its plan but does not provide a remaining credit balance through its status command.

## Claude API

After signing in with OpenKey, choose **Connect Claude** during setup or in **Settings → Account**. Enter your [Anthropic API key](https://platform.claude.com/keys/api-keys), select **Find models**, and approve the request to Anthropic. Pick a model and choose **Connect model**, then **Use in chat**. Anthropic bills API usage separately from Claude subscriptions.

Studio stores the key using its encrypted model provider storage. To disconnect a model, open **Settings → Model providers → Manage**. The `/claude` command still uses your local Claude Code sign-in.

## Model specifications

Look under a model name in the picker, in **Settings → Model providers** or in the marketplace. Select **More info** for exact token counts, published total and active parameters, input and output formats, and supported settings. **More sorts** compares window size, parameters or output limit. **Filters** accepts minimum context and output in tokens and minimum total parameters in billions.

Select the ring beside the voice controls to see the percentage of context used, tokens remaining, the 80% marker, **Compact now** and **New chat**. Select **Context** to open Chat status and see exact counts. It compares the latest request’s token count with the reported window or, when labeled as an estimate, the listed model capacity. A multi-step turn may resend history, so its total usage can exceed a single window. Chat status keeps those counts separate.

In **Settings → Chats & storage**, enable **Automatic compaction** to summarize after eight turns or at 80% of the model’s context. Automatic compaction is off by default. Each summary keeps the two most recent turns and preserves the transcript on your Mac. The 80% option needs a measured request for the selected model and a known window size. Both modes need chat memory and at least three turns.

By default, compaction uses one extra request on the selected model. On Apple silicon, enable **Local AI → Compact conversations locally** in **Settings → Experimental** to create the summary on your Mac. Later requests include the summary. [Local AI for chat](IDE-FEATURES.md#local-ai-for-chat-experimental) also covers prompt completion, file suggestions and predicted project searches.

Studio prefers numeric metadata from the selected service. It also uses published model cards, sizes in model IDs and an offline [Models.dev](https://models.dev/) reference under the [MIT license](main/shared/models-dev-LICENSE.txt). Availability, request limits and settings may vary by route or plan. A range from other providers is for comparison only. Undisclosed values read **Not reported**. Listing a setting means the model advertises it. Studio exposes a subset of settings in the composer.

## Claude account

Choose **Settings → Account → Sign in to Claude Code**. You don’t need it installed. If Studio can’t find [Claude Code](https://code.claude.com/docs/en/setup), it downloads Anthropic’s official, unmodified program (about 330 MB) into its data folder and checks it against a fixed digest. Studio then runs `claude auth login`, which opens your browser. Choose **Use API billing instead** to sign in with an Anthropic Console account. Select **Ask Claude Code** to send a prompt from the open project. Claude Code keeps the sign-in, and Studio never reads its tokens. Your terminal uses the same sign-in, so **Sign out** applies to both.

## Chat modes and models

Project chats and chats without a folder start with your chosen model and permissions. Regular chat and plan mode have no agent picker, named role instructions or tools for delegating work to other agents. Open **Agents** in the sidebar to use a template or resume a separate agent conversation.

- Use `/plan` for a read-only plan. Close **Plan only** or use `/plan` again to return to your previous permissions. `/explore` switches to read-only inspection and `/review` prepares a review prompt.
- Existing personal Markdown profiles remain in **Settings → Personalization**. Studio still recognizes project files in `.openkey/agents/` and compatible `.opencode/agents/` folders for explicitly requested work.
- An explicitly launched agent workflow can propose a separate research chat. In Default permissions, approve the assignment to let a read-only helper inspect the project and report back. Up to three helpers can work concurrently. Assignments and follow-ups can use additional requests on the selected model. Background helpers continue after the parent finishes. Select **Open research chat** to view its work. Stopping the parent also stops its running helper.
- Use `/model` to star models. F2 and Shift-F2 cycle favorites, or all models when there are no favorites. The effort slider in the model menu and Control-T change the requested reasoning effort. Default leaves it up to the model. Other choices require provider support. Use default effort for Anthropic Messages and Gemini.
- **Settings → Model providers** or `/provider` connects a Chat Completions, Responses, Anthropic Messages or Gemini Generate Content API. Include the version in the base URL. Studio appends the API-specific route. Use HTTPS for remote hosts or a loopback URL such as `http://127.0.0.1:1234/v1`. Use **Find models** to request a list from the endpoint or enter the exact ID. Gemini uses the ID without `models/`. API keys are optional for local services. Direct APIs receive your messages, history, attachments and tool results. OpenKey account credentials are never sent there. Only Chat Completions currently streams on direct connections.
- Choose **Steer** beside a draft or a queued text message to redirect the current reply. Studio applies the instruction on the next model step and discards any outstanding proposal that arrives after you steer. An action already running may still finish.

## Project workflows

- Use `/terminal` or Control-backtick to toggle the shell. Open another with `/new-terminal`. Tabs stay live when hidden. Each project has its own terminals. Commands run as your macOS user. Use `/shell` to enter one command in the composer. In Default permissions you can review it before running locally. With full access it runs as soon as you send it. It requires editing permissions and makes no model request. The command text remains in the transcript and can enter future conversation context.
- `/branch` lists local branches and can create or switch branches after confirmation in a clean project. Stop running chats and close project terminals first. `/worktree` starts a detached working tree at the current commit.
- Press Command-P for quick open. Enter a filename or `path:line`. In the inspector, select a range and add a comment to your draft. Open **Changes** for side-by-side diffs, change navigation, review marks and the expanded view. Review marks last until the panel closes or refreshes.
- The agent can search by glob, list common code declarations, inspect Git changes, propose multi-file patches and check formatting. Studio bundles parsers for JavaScript, TypeScript, CSS, SCSS, JSON, HTML and Markdown. It uses built-in style settings. Review the patch before applying. **Allow edits this reply** covers subsequent direct edits in this reply only. Commands and external tools still prompt individually.
- `/automations` creates one-time, hourly, daily or weekly project tasks. Tasks are read-only unless you choose **Edit files in a separate copy**. Those tasks edit without asking in a new Git worktree that starts from your last commit. They can’t run commands, and use up to 30 model requests per run. A later run reuses the worktree only when it has nothing left to review. Choose **Review changes** to see the diff, then **Apply to project** or **Discard**. Applying leaves the changes uncommitted. If your project changed in the same places, nothing is applied. Select a model and review the prompt and cost before scheduling. Studio checks due tasks every 30 seconds while open and idle. A late task runs once and skips missed intervals. Each run creates a chat. Read-only runs use up to six model requests. Studio pauses its schedule on error or interruption. Pause, resume or remove a schedule from the same dialog. Expand Instructions to edit it, run an extra check or open the last 20 runs. Stop a running check in its chat. Nothing is scheduled by default.
- **Fix automatically** appears beside a watched pull request in **Source control → Pull Requests**. When checks fail or a collaborator comments, Studio sends the logs and comments to your chosen model, which prepares a fix in a separate worktree without running commands. Choose **Review fix**, then **Push to pull request** or **Discard**. Nothing is pushed before that. Each pull request gets up to three fixes of up to 30 requests each. Pull requests from forks aren’t supported. Watches and fixes waiting for review are cleared when Studio quits, but the worktree stays.
- `/web` lets you select a connected MCP search tool or a direct Responses model with web search for the next prompt. Studio asks before sending a direct search query. Provider fees may apply. Check the returned sources. MCP resources and prompts are available alongside tools through selected connections.

## Work with conversations and code

- Press Shift-Command-P for commands or type `/help` for shortcuts. Command-F jumps to a message in the current chat. Switch open chat tabs with Control-Tab or Command-1 through Command-9 and Command-0. Shift-Command-T reopens a closed tab. `/background` leaves a reply running while you start a new chat. Use `/unread` to find a finished reply. Command-K searches saved titles and message text, including archived chats. Up and Down at the composer boundaries recall prompts. Use a message's copy or reuse controls, or fork an OpenKey chat after a specific turn.
- Return during a reply queues a follow-up by default. Change **Follow-up messages** to steer with Return. **Queue** always adds a message to the queue. Attachments and messages sent behind an existing queue wait their turn. You can edit or remove queued messages before they run. Stopping a reply or receiving an error pauses the queue. Queues live in memory and close with Studio. Each delivered prompt can consume quota.
- You can start typing again as soon as you send. If Studio cannot accept your prompt, it restores the prompt and puts any follow-up draft in **Saved drafts**. Use `/stash`, `/stashes` and `/pop` for up to five temporary drafts per chat. `/details` hides or shows completed tool calls.
- Use `/find` or Shift-Command-F to search text. The inspector opens results at the matching line and keeps file tabs. Click a line number, Shift-click another and choose **Add lines** to insert a range. `/diff` opens Git changes with unified and split views. Search is literal, case-insensitive and limited to 100 matches, 4,000 files and a bounded scan of project text.
- Paste, drop or attach up to four PNG, JPEG or WebP images totaling 6 MB. Choose a model that accepts images. Attachments are saved in the local transcript. `/export` saves message text, file names and edit references as Markdown. Use `/copy` for Markdown on the clipboard. `/export-json` and `/import` transfer message text without attachments, tool state, secrets from the credential store or undo instructions. Review your message content before sharing.

## OpenKey chat commands

- `/undo` returns the previous prompt to the composer and reverses the turn's recorded project file changes after confirmation. `/redo` reapplies them. Sending a different prompt clears redo. Use the undo button on a prompt to roll back that turn and later ones. Redo restores one turn at a time. File changes are checked against saved fingerprints before restoration. For shell commands Studio compares eligible project text files before and after execution. It skips linked, binary, ignored and common credential files, generated folders and files over 512 KB. Concurrent commands or projects over the 15,000-entry or 24 MB budget can prevent a snapshot. Review the affected paths carefully. Concurrent edits may be included. External effects and unlisted files are outside these checkpoints.
- `/btw` answers a side question outside the transcript. `/compact` saves a summary for future requests while retaining the last two turns and the full local transcript. Use `/title` to generate a new title. Each command uses one model request after confirmation unless you run `/compact` with local compaction enabled. `/trim` keeps the last two turns in context without a model request.
- Studio includes project `AGENTS.md` guidance, with `CLAUDE.md` as a fallback, and discovers nested instructions when the agent reads or lists files. Selected project references include text or directory entries up to a combined 32,000 characters. Check their contents before sending.
- Add Markdown prompts in `.openkey/commands/` or `.opencode/commands/`. Nested folders create slash-separated names. Choose the command, enter arguments and review the expanded prompt. Use `$ARGUMENTS` for the full argument string or `$1`, `$2` for quoted arguments. The last position includes remaining arguments. Studio displays the command description and inserts the expanded text without switching chat modes. Shell snippets remain text. Project skills can also come from `.opencode/skills/` or `.agents/skills/`.

## Appearance

Follow macOS or choose Light or Dark in the title bar. Dark opens with warm charcoal surfaces. **Settings → Appearance** offers custom backgrounds, a True black preset, interface and code fonts, accent colors and motion preferences. **Reset background** restores the default for that mode.

## Composer shortcuts and progress

Type `@` anywhere after a space to search for project files, folders, selected services and tools. Type `/` for commands and skills, or `$` for skills alone. Use the arrow keys, Return or Tab to select an option. Escape leaves the text intact. Select several tools or references to combine them in one message.

- `/plan` toggles inspection and planning for this chat. `/review` and `/init` insert editable requests.
- `/ide-context` includes the current inspector file with messages in this project. The chip shows which path will be sent.
- `/goal` and `/persistent` keep a local objective for follow-ups. Use `/pause`, `/resume` or `/clear` to manage it. A side chat copies completed turns and links back to the main chat.
- `/status` and `/usage` show reported token usage. `/reasoning` toggles public model summaries when the provider supplies them. Studio never requests private reasoning.
- **Thinking** appears when Studio sends a model request. The step number and elapsed time update while you wait. Expand a row to inspect a skill, file read, edit, app call or search.
- **Settings → Chat & voice → Progress updates** shows brief messages from the model alongside tool calls. On multi-step tasks Studio asks for milestones within the existing requests. Models can skip these messages. Studio also shows results from recognized test, build, lint and type-check commands. Test counts come from the runner output. A running count is provisional until the process exits.
- Foreground commands show a live preview of up to 16 KB of output. When a command finishes, expand its row to review the result and exit code. Failed commands stay expanded.

## Run an app and preview a website

Open **Build and run project** in the chat toolbar or type `/actions`. Select a command to review it and run it in a project terminal. Studio reads `.openkey/actions.json`, `t3.json` and package scripts. It uses the declared package manager or a recognized lockfile, with npm as the fallback. Swift packages and projects with a single Xcode project file also get a build command. Install the project's build tools and dependencies first.

- Static sites with an `index.html` in the project root, `dist`, `build`, `out` or `public` can open automatically. The pane serves web assets from that folder at a temporary `127.0.0.1` address. Other local processes can access this address. The temporary server stops when the last preview or browser tab using it closes.
- To launch a development server, choose **Browser → Start and preview** or select the script in **Build and run project**. Chat and file edits do not launch a preview command. Studio shows the terminal only after you approve the command. For standard scripts such as `vite` and `next dev`, Studio selects a free loopback port. For a custom server, print its local URL or set `previewUrl` on its action. Use **Terminal** to see the output. Close the server’s terminal tab to stop it.
- Follow a localhost link in a reply or select **Browser**, enter an address such as `localhost:5173` and choose **Open in side browser**. Select **Browser** again to hide or restore the page without reloading it. Use the arrow next to **Browser** or type `/preview` to change sites. On narrow windows, switch between **Chat** and **Browser**.
- **Desktop** fits the pane by default. Choose **1280 × 800** for a fixed desktop viewport, or switch to **Tablet** or **Phone** above the page. Drag the divider, use its arrow keys or double-click to reset.
- The browser tool shows its actual local tab beside the active chat. Device changes and page interactions work in both directions. Project changes refresh a controlled tab only on a reviewed reload or inspection. When a Full Access turn completes, Studio discards its temporary browser and opens the visible local route in a fresh, restricted preview without query parameters or fragments. Closing the preview hides it without interrupting a running task.
- **Open window** lets you compare several device sizes at once. Static files in a separate window run without an HTTP listener. Right-click the page to change device size or pause refresh. Press ⌘R to reload. Each preview has a separate temporary session restricted to the selected origin.
- Swift packages with an executable target also offer **Run** using `swift run`.
- By default, previews refresh after a chat changes project files, a Studio editor save, undo, redo or a successful project action. Text-only replies leave the page alone. Studio keeps the current route and browser session. Pause refresh to protect unsaved form input.
- Choose **Auto-build** beside a build command to rebuild after edits and refresh after success. **Only enable this for trusted projects.** After confirmation, the command can run updated code with your Mac permissions until you close the terminal tab. Hiding the terminal keeps it active. Changes to the action manifest stop automatic builds. If a build fails, check the output and use **Run again** or make another edit.

## Roblox Studio in GameDev

Open a place in Roblox Studio on this Mac, enable its MCP server, then choose **GameDev** or `/gamedev` in OpenKey Studio. Click **Connect** and select your place. Keep Roblox Studio open with the 3D scene visible in its window. You can keep OKS in front.

The **Studio** tab streams the selected Roblox window locally on macOS 14 or later and crops it to the 3D viewport. The frame counter shows the actual rate, up to 60 fps. GameDev captures no audio and does not record or share the stream with chat. Pause the preview, leave the Studio tab or disconnect to stop video. If you see **Snapshots**, choose **Enable live**, allow Screen Recording for OpenKey Studio and reopen it if macOS asks. Snapshots still work without this permission.

- **Navigate.** Drag to orbit, right-drag to look around, Shift-drag to pan and scroll to zoom. Focus the viewport and use WASD to fly, Q and E to move down and up, and Shift for speed. Double-click the scene to expand it or restore the panels. **Studio camera** returns to the starting view.
- **Build.** Click a part to inspect it. Choose **Place part** and click a surface to add an anchored part. With live video, **Transform** shows handles for unlocked parts. Pick **Move**, **Resize** or **Rotate** and drag an axis. The outline previews your change. Release to apply it or press Esc to cancel. Snapping uses one stud or 15° increments. Hold Option for finer adjustments.
- **Play.** Click **Play** to run a real Studio playtest. Use WASD, Space, mouse clicks, right-drag and scroll inside the viewport. Click the viewport to refocus after using chat. Esc releases the controls. **Stop** returns to Edit. The keyboard icon shows controls for the current mode.
- **Review.** Use **+** in Explorer to add children. Edit scripts in the OKS editor and check Output. **History** holds recent edits for this session. Restore checks that the value still matches your edit.

Chat uses the selected Studio window and OKS permission controls. Approved tool results can go to the selected model. Remove the Roblox chip to chat without that connection, or choose **Disconnect** to disable the connection in OKS. **Save place** saves in Roblox Studio. Review and publish from Roblox Studio when ready.

## Computer use and web browsing

Choose **+ → Computer use** or type `/computer`. In **Settings → Computer use**, allow **Accessibility** for mouse, keyboard and app controls. Allow **Screen Recording** for desktop screenshots on macOS 14 or later. Reopen Studio if macOS asks and check both indicators again. The isolated browser works without either permission. **Test browser** checks page inspection and clicks without sharing the page or using your account. You do not need to select either one before asking.

Try “Open TextEdit, create a blank document, type a short checklist, then select the first line.” Studio’s Swift helper can launch and focus apps by name or bundle ID, inspect windows, raise a window, press one or several controls in order and replace text. It checks the process and control path after approval, follows a control that moved only when a single match has the same identity in the same window, and returns the updated controls after each change. A blue pointer shows where Studio is working. It sits directly above the target window, so windows in front still cover it, and it never takes clicks or focus. The chat lists each step with the app’s icon. Studio can also move the pointer, click up to three times with the left, right or middle button, drag between displays, scroll in both directions, type Unicode text and use keyboard shortcuts. It checks the target app before typing and refuses fields identified as secure. Handle passwords and system prompts yourself.

Ask for a specific window when you want to keep other apps out of the screenshot. Studio checks the app process, window ID, title and bounds before capture. It can press an accessible button in a covered window without moving your mouse. It stops if the target is ambiguous or the app refuses. You can also ask it to find a menu command by name, insert text at a selection, open a control’s context menu or move a supported scroll bar to a percentage.

For a larger view, ask for a screenshot of one display or a specific region. Studio briefly hides its workspace windows during display capture and direct input. Coordinates use macOS points from the top left of the selected display. Keep the target visible and avoid moving windows during an action. An approved screenshot sends visible pixels, potentially including private information, to the selected model for its next request. Use a model that accepts images. Studio shows the latest preview in memory and omits screenshot pixels from saved tool output. The separate **+ → Screenshot** tool lets you crop or cover an image before attaching it yourself.

Choose **+ → Web browser** or `/browser` for browsing alone. Try “Open https://www.iana.org/domains/reserved, follow the link to example domains and summarize what you see.” Ask to open another page in a new tab to compare two sites. Each chat can keep up to eight temporary tabs, each with its own isolated session. Local tabs open in the preview pane and public sites open in separate windows. Studio can switch between them, follow links, fill forms, wait for controls, hover, drag, type in embedded frames, resize the viewport and navigate history. The latest page inspection assigns short references to controls. If a referenced element is replaced, Studio asks the model to inspect the page again. It has separate cookies from your personal browser. Popups, downloads and permission requests are blocked. Page text, selectors and console output go to the model. Automatic previews stay local unless a screenshot is requested.

Studio works in the background first, so you can keep using your Mac. When it wants to use an app, choose **Allow once**, **Allow for this reply** or **Always allow**. The last two cover opening, bringing forward, reading, window screenshots and controls in that app. Mouse, keyboard and full-screen actions always ask. So does every action in terminals, code editors, System Settings, automation apps and password managers. Remove an app under **Settings → Computer use → Always allowed apps**.

With **Default Permissions**, review each browser operation before choosing **Allow once**. Public HTTP and HTTPS sites can load resources and navigate across origins. Opening a loopback address such as `http://localhost:5173` uses a separate session limited to that origin. After a project edit the next local inspection asks to reload the page. **Read Only** and `/plan` block computer and browser actions. **Full Access** preapproves these actions, including screenshots, and uses a separate browser that closes at the end of the reply.

During an approved browser or Mac control turn, press **Control–Option–Escape** to stop all active control turns, even from another app. The shortcut is registered only while needed. If the shortcut is unavailable, use **Stop** in Studio. Stopping does not undo completed actions.

Studio runs the controls locally with Swift and Electron. No Codex, T3 Code, OpenCode or Agent Device installation, hosted browser or external control server is required. Your chosen model still processes tool results. Offline imports can still read older transcripts.

Choose **Settings → Projects → Import from another editor**, or type `/import-editor`, to add recent local projects and MCP connections from VS Code, Cursor, Windsurf, Antigravity or VSCodium. Studio only reads the other editor’s files. Imported connections start turned off. Connections with environment variables, headers or apparent secrets are listed for manual setup instead of copied.

## Bring your chats and plugins

Choose **Plugins → Transfer everything** to copy supported local chats, memory summaries, instructions, skills, plugin data, projects and connection definitions from this Mac. Studio keeps Codex and Claude Code memory summaries in read-only chats. The same button links available apps already authorized through your saved Studio ChatGPT sign-in. Bulk links reconnect on this Mac after Studio verifies the same account, workspace and tools. Disconnecting or disabling an app removes it from automatic reconnection. Signing out clears the selection. Studio checks for duplicates on repeated transfers. Imported servers stay off until approved. The transfer leaves your existing sign-ins and command permissions alone. Use **Settings → Transfer from other apps** to choose individual items.

For online history, download a [ChatGPT export](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data) or [Claude export](https://support.claude.com/en/articles/9450526-export-your-claude-data) first. Choose **Plugins → Import ChatGPT or Claude export** and select the ZIPs or conversation JSON files together. Studio imports visible text on the selected ChatGPT branch and visible Claude messages. Where present, supported memory, custom instruction and project files become read-only chat notes. They never change global instructions. Uploaded files, voice recordings, hidden reasoning, scripts and provider credentials stay out of the import.

Paired devices can see imported chats. Continuing a chat can share its contents with the model you choose. Studio filters common credential formats. Review sensitive history before importing or sharing it.

The one-click local transfer checks up to 5,000 JSONL sessions per folder, including archived Codex sessions, up to 32 MiB each. The custom picker shows up to 50 recent sessions per provider. The export picker accepts up to 32 files per batch. Classic ZIPs and their combined selected contents can each be up to 256 MiB, with up to 64 MiB per JSON file. For a larger ZIP, extract it and select the supported JSON files directly. Skipped counts include incomplete, unreadable and unsupported records.

## Plugins, skills and direct connections

Open **Plugins** to find apps, Studio tools, instructions and compatible contributions from public Claude Code and Codex listings. The bundled snapshot groups 2,925 entries from 18 sources into 2,533 catalog rows and preserves 2,875 listing IDs. Choose a name to expand the tile. If multiple listings are available, select the source before choosing **Inspect**. Verify the publisher and repository even when you recognize the connector icon.

- Studio preinstalls bundled plugins that need no sign-in for new and existing profiles. Type `@` to attach a plugin, `$` to select a skill or `/` to find a command. Check the listed requirements before using a repository-specific guide. GitHub and Figma workflows remain optional. Removing or disabling a plugin sticks across restarts.
- Select a public app such as **Exa**, **Firecrawl**, **Context7** or **DeepWiki** with `@`. Studio checks the live tools on first use. These apps need no account and can have usage limits. Installing the defaults does not start local commands or send prompts.
- In **Plugins**, filter by **T3 Code** or **OpenCode** to browse the bundled guides. Studio does not install external binaries or run native OpenCode plugin packs.
- The catalog includes ten [T3 Code skills](https://github.com/pingdotgg/t3code/tree/9ccdd68cc2836a7bbd64e183d6257466356a606c) from `.agents/skills`, `apps/mobile-nitro/.agents/skills` and `skills`. [OpenCode](https://github.com/anomalyco/opencode/tree/5dda8c5bef5819f8b020ec2b0bb9a23e63e802b5) contributes seven repository skills, Rune UI, two built-in guides and seven commands adapted for Studio. See the T3 Code and OpenCode notices in `licenses/`.
- The 14 Figma entries are Studio adaptations of the [OpenCode Figma pack](https://github.com/anomalyco/opencode/tree/5dda8c5bef5819f8b020ec2b0bb9a23e63e802b5/packages/plugins/figma). Choose **Use with Figma** to attach the workflow and connection together. From the skill picker, also select `@Figma`. Capabilities depend on the tools your account exposes.
- Search **Plugins** or type `@` to find apps from the bundled Agents catalog. Choose **Connect** to sign in or supply the fields shown for that app. Review a local command before running it. Some connections require a separate desktop app or a provider subscription. Use `/web` for a compatible search tool.
- Choose **Sources → Refresh public indexes** to update the list, or add a GitHub `owner/repository` for a marketplace or standalone plugin. Public inspection, adding and refreshing use anonymous GitHub requests. Browsing and filtering the bundled index work offline.
- Choose **Scan this Mac** to find local catalogs and caches. Clear the search and choose **Review all local** to review all local matches. Read any skipped items, uncheck unwanted entries and choose **Import selected**. For a smaller group, choose **Select**, tick the plugins and choose **Review selected**.
- Review changes using the **Updates** filter and **Review update** when the index supplies a new commit. Refreshing a source leaves imported copies alone. See [plugin formats and limits](IDE-FEATURES.md#bring-your-plugins) for review limits and host-specific behavior.

Open **Plugins → Add plugin → Choose file or folder** to inspect another source, including a folder, Markdown file, ZIP, VSIX, theme or snippet. Review the supported items and any skipped files. Approve the selection to import it. Filter by **Installed** to find saved copies. **Remove from Studio** leaves your original files and separate connections intact.

- **Use in chat** adds instructions or a selected connection to the composer. **Add to draft** inserts a suggested prompt for you to edit. Neither action sends a message.
- **Tool sets** saves up to 20 named combinations of installed instructions and enabled connections. Select a set and choose **Add to chat**. Review any unavailable or renamed items. Select only instructions you trust.
- **Review connection** opens a separate setup for a supported MCP server. App references let you review a matching Studio app or choose an enabled connection yourself. Sign in separately. Imported extension programs, scripts and hooks stay inactive.
- In the file editor, press Control-Space for snippets. **Use editor colors** applies the supported foreground and background from an imported theme. **Reset editor colors** returns to Studio’s defaults.

- **Plugins** includes built-in instructions. **Add plugin → Import Markdown** copies a trusted file into Studio. Inspect the instructions and select **Use in chat** to include them. Plugins grant no tool permissions. Searching the public MCP Registry is optional and sends your search terms to the registry.
- **Settings → Personalization** opens the Studio skills and prompts folders. Store skills as `name.md` or `name/SKILL.md`. Projects can also supply `.openkey/skills/`. Use `$` to select a skill or `/` to insert a saved Markdown prompt.
- Type **Connect Supabase** or another app name, select it with `@`, or choose **Connect** in **Plugins**. When a provider supports browser sign-in, Studio opens the authorization page in your default browser and verifies the tools after you approve access. For Supabase, choose the organization to authorize. Studio adds the verified connection to your composer or continues the pending reply. An action interrupted during sign-in is never automatically repeated.
- **Saved** means the connection is on this Mac. Choose **Reconnect** to verify access again. Public apps need no sign-in. Plugins that require a key or local program show their setup form. ChatGPT apps use the ChatGPT directory and require separate approval for each tool call.
- Vercel uses the bundled [Vercel CLI](https://vercel.com/docs/cli/login) in a separate temporary profile. Expect Vercel CLI on the approval screen. Studio checks the account with [Vercel’s API](https://vercel.com/docs/cli/api), saves the session encrypted on this Mac, and exposes tools to list teams, projects and deployments. The CLI uses a private temporary folder during each request. Disconnect in **Plugins** to remove the saved session and revoke access at Vercel to end the grant.
- Choose **Connect** to sign in. Airtable, Atlassian, Figma, Linear, Notion and Supabase use provider OAuth. Asana, GitHub, Gmail, Google Calendar, Google Drive, HubSpot, Slack and Zoom open a separate Chrome profile for each app. Keep that window open to read and find text on its signed-in page. Google apps and GitHub also support searching from chat. Disconnect to remove the local app profile. Choose **MCP** for server tools or your own provider token, including for services that require a registered client. Some organizations restrict automated browser access. **Settings → Connections → MCP servers** also accepts custom Streamable HTTP and SSE endpoints and local executables with a JSON array of arguments. Use an HTTPS bearer token, its environment variable, or provider sign-in. Keep temporary URLs private and keep secrets out of command arguments. In Default permissions each tool call needs approval.
- Studio runs its own chat loop, stores history and handles stop and approval requests. Use `/fork` to copy a transcript and `/compact` to limit earlier context. A chat goal adds instructions to future messages. It never starts a background job.

## Local commands

In `/preferences`, enable **Local commands** and save the Node.js client. It connects to Studio over a Unix socket in a private folder while the app is running. Processes running as your Mac user can list projects and paths, model names, tool names, conversation titles and statistics. Studio asks before running or stopping a request or exporting messages. Prompts appear in your shell history if you use arguments. Keep secrets out of them.

```sh
node main/openkey-cli.cjs help
node main/openkey-cli.cjs ./
node main/openkey-cli.cjs projects
node main/openkey-cli.cjs models
node main/openkey-cli.cjs stats
node main/openkey-cli.cjs run PROJECT_ID MODEL_ID "Explain the test suite"
node main/openkey-cli.cjs run --build PROJECT_ID MODEL_ID "Add tests for the parser"
node main/openkey-cli.cjs continue CHAT_ID "Where should I add coverage?"
node main/openkey-cli.cjs export CHAT_ID json
```

Replace the script path with the saved client path outside this repository. With the app installed, the client opens Studio in the current directory when given no arguments. Use an absolute path or a path starting with ./ to choose a different folder. Runs start with Scout in read-only mode. Add `--build` after `run` or `continue` to request reviewed edits with Pico. Studio confirms each run. Disabling Local commands closes the socket. Stop any active reply from Studio.

### Project records and desktop views

Use the ID from `projects` to query a specific folder. Studio asks before sharing content or changing local records. An approved edit still needs the current version or revision where the desktop view requires it. Refresh the list if the record changed. These commands cannot run a task or workflow.

```sh
node main/openkey-cli.cjs project PROJECT_ID codebase "Where does checkout start?"
node main/openkey-cli.cjs project PROJECT_ID knowledge wiki
node main/openkey-cli.cjs project PROJECT_ID tasks create '{"title":"Check checkout totals"}'
node main/openkey-cli.cjs project PROJECT_ID workflows
node main/openkey-cli.cjs project PROJECT_ID review-notes
node main/openkey-cli.cjs project PROJECT_ID tests
node main/openkey-cli.cjs panel list
node main/openkey-cli.cjs panel project-defaults
node main/openkey-cli.cjs action list
node main/openkey-cli.cjs action settings-window
```

`panel` uses the current desktop project. Close any open dialog before opening a new one. Processes running as your Mac user can request that Studio open these views while Local commands are enabled. The standalone OpenKey CLI also accepts these examples with `openkey studio` in place of `node main/openkey-cli.cjs`. Run `openkey studio project --help` to see the available actions.

Use `action` for a change to the current desktop window. Studio asks before every action, including opening windows, switching chats, changing display settings, revoking a share and clearing logs. A request returns once dispatched. Check the result in Studio. Open Chat for composer dialogs such as `panel web` or `panel model`. Editor clients and the HTTP server cannot send these commands.

Paired machines use the same socket discovery as the saved client. If multiple profiles have Local commands enabled on a remote Mac, select one in its environment with `STUDIO_DATA_DIR` or disable Local commands in the other profiles.

## Profiles

The saved client looks for an enabled Local commands socket in the packaged, development and legacy Studio profiles. If several profiles are available, choose one explicitly. A running client stays on the profile it selected.

```sh
STUDIO_DATA_DIR="$HOME/Library/Application Support/OpenKey Studio (OpenCode)" node main/openkey-cli.cjs status
```

This build keeps its own profile in `~/Library/Application Support/OpenKey Studio (OpenCode)`. Development uses `OpenKey Studio Development`. Existing standalone Studio profiles stay separate. Sign in to bring over active purchases. Conversations stored by an older app stay in its original profile.

## Local data and permissions

Studio stores workspace metadata, chat transcripts, tool output, imported plugin data, project notes, tasks, review comments and server definitions in the app's macOS Application Support folder. These files are local and readable by your macOS user. Saved API keys and connection credentials are encrypted separately with Electron safeStorage. Removing a key from Studio leaves the purchased key active on OpenKey. Removing a project or hiding a chat preserves underlying files. The separate permanent delete action removes the saved chat transcript.

For OpenKey models, Studio sends prompts, relevant history, plugin context and tool results through the OpenKey gateway. Direct providers and ChatGPT receive that context through their own connections. File tools restrict paths to the project and skip common credential files. They cannot detect all secrets. Only open projects you may share with the selected model. Approved commands and MCP tools can act beyond the project folder. Review their arguments carefully. Stopping a turn cannot undo earlier actions.

## Source notes

[OpenCode](../../README.opencode.md) provides the engine. The desktop interface was adapted from OpenKey Studio revision `67e6805`. See the [upstream license](../../LICENSE) and [bundled notices](licenses). The companion, desktop controllers, editor, terminal, settings, app connections and local storage run in Studio.

The computer-use implementation adapts [T3 Code guest input](https://github.com/pingdotgg/t3code/blob/80e9d12fb79da1dd5dabd1a97feb81691b08996b/apps/desktop/src/preview/GuestInput.ts) and [window capture](https://github.com/pingdotgg/t3code/blob/80e9d12fb79da1dd5dabd1a97feb81691b08996b/apps/desktop/src/snapShot/MacSnapShot.ts), [OpenCode browser references](https://github.com/anomalyco/opencode/blob/5dc83574deeb49785a4afafb1b350a268b852b58/packages/desktop/plugins/browser/mcp.js) and [input delivery](https://github.com/anomalyco/opencode/blob/5dc83574deeb49785a4afafb1b350a268b852b58/packages/desktop/features/browser/src/rpc/exec/input/dispatch.rs), and [Agent Device background interaction](https://github.com/callstack/agent-device/blob/feb52af8de95bdde1cf9d988b0c0eab11d540139/packages/platform-macos/macos-helper/Sources/AgentDeviceMacOSHelper/BackgroundInteraction.swift). MIT notices ship in `build/licenses` as `T3-Code.txt`, `OpenCode.txt` and `Agent-Device.txt`.

## Development

Use macOS with Xcode Command Line Tools, Swift, Node.js 22.12 or newer, npm and Bun 1.4.4. From the repository root run the following once.

```sh
bun install --filter '@opencode/cli' --frozen-lockfile --ignore-scripts
cd apps/studio
npm ci
npm run build:engine
npm start
```

For local noncommercial development, run `node scripts/install-prompter.cjs ~/Downloads/preemptive-prompter-source-and-weights.zip` from `apps/studio` before the next build. The installer checks the source and weights, then puts the offline worker and notices in the ignored `.prompter` folder. Remove that folder and rebuild to uninstall. Packaging excludes these files by default. The supplied license requires prior written permission from EcoGPT for commercial use. Only set `STUDIO_PACKAGE_PROMPTER=1` for an authorized distribution.

The headless build skips Rune Web. Rebuild it after changes to the CLI or core. During interface development use `npm start` in this directory. Set `STUDIO_OPENCODE_BIN` to test a compatible local build. The packager always uses this checkout's compiled executable.

`npm start`, `npm run bundle` and `npm run package` build [OpenBot](https://github.com/openbot-hub/openbot) from the `openBotRevision` commit in `package.json`. Use `npm run build:openbot` to prepare it separately. The first build needs network access and several GB of free space for Git, a temporary Node 24 and Bun toolchain, locked dependencies and native runtimes. Later builds reuse the signed app in `~/Library/Caches/OpenKey Studio`. Changes to the revision, build script, `scripts/openbot.patch`, `src/agent-art.ts` or `main/shared/studio-agents.json` trigger a rebuild.

The packager copies the verified runtime and assets into `Contents/Resources/OpenBot`. Studio hosts OpenBot’s desktop renderer in an isolated Electron view and loads its main process code on first use. Studio owns the window, application menu and updates. The desktop patch adapts the host and interface for Agents, keeps local read state in Studio’s profile and registers a managed OpenKey provider in memory. Two shared avatar renderers use Studio’s artwork. The backend, preload and lockfiles stay at the pinned revision. Workspace data lives in the `OpenBot` subfolder of Studio’s profile. Run `npm run build:openbot -- --verify` for the upstream runtime package and launch checks with a temporary profile.

The `OpenBot` resource directory includes the revision and license notices. The [OpenBot license](https://github.com/openbot-hub/openbot/blob/main/LICENSE) is separate from OpenCode’s MIT license. Commercial distribution of this integration requires rights that cover embedding and redistribution.

From this directory, use `npm test` for the Node tests. The Electron checks use isolated profiles and simulated account and model responses.

```sh
npm run test:settings
npm run test:marketplace
npm run test:transport
npm run test:chat
npm run test:workspace
npm run test:activity
npm run test:session
npm run test:desktop
npm run test:chatgpt
npm run test:workbench
npm run test:development
npm run test:preview
```

For authorized production builds, run `npm run release:mac` on the signing Mac after installing dependencies. This requires a Developer ID Application identity and the `studio-notary` Keychain profile described below. Set `STUDIO_SIGN_IDENTITY` if several identities are installed. The command verifies EcoGPT’s pinned source and weights, includes its notices, builds the engine, tests the packaged app and checks the exported archive with Gatekeeper and stapler. It writes a versioned zip and SHA-256 checksum in `out/`. This path requires permission to distribute Preemptive Prompter.

Run `npm run bundle` to build and verify `out/OpenKey Studio.app` for this Mac. Run `npm run package` for a zip. Both use local ad hoc signing unless you set a signing identity.

macOS ties Accessibility, Screen Recording and Keychain approval to the signature. An ad hoc signature changes on every build, so each update asks again. Sign with a Developer ID certificate to keep those approvals, and notarize a build before sharing it.

```sh
# Once: save an app-specific password from account.apple.com in your keychain.
xcrun notarytool store-credentials studio-notary --apple-id you@example.com --team-id TEAMID

# Omit STUDIO_NOTARY_PROFILE for a build that stays on this Mac.
STUDIO_SIGN_IDENTITY="Developer ID Application: Company (TEAMID)" STUDIO_NOTARY_PROFILE=studio-notary npm run package
```

`node scripts/sign.cjs "OpenKey Studio.app"` applies the same settings to an existing app.

When the checkout lives in a cloud-synced folder, build directly into an unsynced folder. File providers can add Finder metadata after signing. The new desktop bundle uses `site.openkey.studio.desktop` so a previous version of Studio can stay installed.

```sh
STUDIO_PACKAGE_DIR="$HOME/Library/Developer/OpenKey Studio" npm run bundle
codesign --verify --deep --strict "$HOME/Library/Developer/OpenKey Studio/OpenKey Studio.app"
```

Shortcuts include ⌘N for a new chat, ⌘K for search, ⌘O to open a folder, ⌘B for the sidebar and ⌘, for settings.
