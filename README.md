# Quackie

Your AI companion.

![A multiline suggestion after typing a.tab](assets/quackie-completion.png)

## Get started

Open a local project with **Quack extension API 14**. Find **Quackie** in **Settings → Extensions** and choose **Install**. For a checkout, use **Extensions: Load Folder** and select the repository root. Press **Ctrl+Shift+P** to run commands.

**Upgrading from an earlier version?** Quackie now uses the extension ID `quack.quackie`. Quack treats it as a new installation. Finish any active chats and copy your project ignore patterns before uninstalling the old `quack.ai` or standalone Codex extension. Keep the Codex CLI and its login. Review project permissions, restore your exclusions and set your DeepSeek key again before selecting the new inline hint provider.

## Chat with Quackie

Chat requires **Linux**, a Quack build with `quack-webview` and the [Codex CLI](https://developers.openai.com/codex/cli/). Install the CLI on your PATH or in `~/.local/bin`. Run `codex login` if needed. No DeepSeek key is required for chat.

1. Open the right sidebar and click **Quackie: Open Chat**, or run **Quackie: Open Chat in Tab** from the command palette. If prompted, download the WebView runtime.
2. Ask about the project, or select code in the editor and choose **+ → Selection** to attach a snapshot of unsaved text. Click the chip to remove it.
3. Press **Enter** to send, **Shift+Enter** for a newline, or the stop button to interrupt. Review command and patch requests before choosing **Allow once** or **Decline**.

Click the model beside Send to adjust reasoning effort. Click the model name in the popup to switch models. The slider follows the levels Codex offers for that model. The reset arrow restores its default effort. Your last selection carries over to new chats and restarts. If the combination is unavailable, Quackie uses your Codex settings.

Click the star to save the current model and effort together. Pick a favorite above the slider to switch both settings for your next message, even while Codex is replying. Click the filled star to remove that combination. Favorites and the last selection are shared across projects.

Consecutive commands share a collapsed row that updates as they run. Expand it to see each command and its status.

Quackie renders Markdown as Codex replies. Click a file link to open it in a Quack tab. Paths are relative to the project root. Absolute paths inside the project also work. Links such as `src/chat.ts#L42` and `src/chat.ts:42:3` jump to the specified location. External URLs remain text.

![Quackie chat with project and code review prompts](assets/quackie-start-panel.png)

### Use multiple folders in one chat

For example, open your API and website in the same Quack workspace.

1. Open a file in the API folder, then launch Quackie. Codex starts in that folder. With no workspace file active, Quack uses the first folder.
2. Check the Codex executable and choose **Allow for all local folders** to include the website. Choose **Allow for this folder** to keep the chat focused on the API. SSH folders, restricted folders and folders added later are excluded from the shared list.
3. Try “Compare the API response for orders with the fields the website displays.” You can do this in **Read-only** mode.

New and resumed chats use the folders approved for the running program. Switching editor tabs leaves its working directory unchanged. In **Ask for approval** and **Approve for me** modes, Codex can edit the additional approved folders. **Full access** extends beyond the workspace. See [Chat access](#chat-access) before changing modes.

To change a folder approval, finish or stop running turns first. In Quack, open **Settings → Preferences → Git & tools → Executables and search paths**, revoke Codex under **Project approvals** for the relevant folder and reopen Quackie.

### Bring editor context into chat

Right-click a selection, editor, file, tab or folder and choose **Ask Quackie** under Extensions. This docks chat with an attachment ready for your question. A folder attaches its path only. Nothing is sent until you send the message.

Click **+** in the composer or type **@** after a space to choose the current file, selection, open tabs, symbol, Problems, tracked Git changes, project file or text search hits. Symbols include source up to the next outline entry. Attach up to eight snapshots totaling 896 KiB after JSON encoding. Quackie reserves the remaining 128 KiB for your prompt, project instructions and message metadata. Click a chip to remove it. Attach again to pick up later edits.

Type **/** for prompt shortcuts. Use `/review`, `/explain`, `/fix`, `/test`, `/plan`, `/refactor`, `/commit` or `/compact`, followed by any details. These send instructions to Codex with the current attachments and chat permissions. For example, attach Problems and type `/fix`. The compact shortcut requests a handoff summary and keeps your history.

Use **Manage Slash Commands** for your own prompts and **Edit Chat Instructions** for text included with every message in this project. Save empty text to remove an entry. **Toggle Chat Sounds** enables completion, failure and approval cues while the chat view is connected. Sounds start off.

### Switch and resume chats

Click **New chat** (+) to start another conversation, even while a reply is running. There is only one unsent chat. Clicking + again returns to it with its draft and selection. Click the chat title at the top left to switch between chats or search this project’s titles. Running chats appear first. **!** means a chat needs approval and **●** marks an unread reply. Stop and approval buttons apply to the displayed chat. Concurrent chats work in the same project folder and can edit the same files.

New chats ask Codex to include a short title in the first reply. Quackie uses it in chat history and hides it from the conversation. This needs no extra model turn. If Codex skips the title, the first prompt stays as the title. Manual renames take precedence.

Click **×** in the header or chat list to close an open chat. Stop a running reply first. Quackie asks before discarding an unsent draft or attachment. Saved chats leave **Open** and remain in history. Select one to resume it with the current project permissions.

Use the pencil to rename a chat or the archive button to hide an idle chat. Open **Archived** to restore it. Archiving only changes the Quackie list. Codex keeps the conversation.

### Check activity in the status bar

The blue clock counts running chats, the yellow warning counts chats waiting for approval, and the green check counts chats with unread replies. A chat waiting for approval leaves the running count. Zero counts disappear. In a narrow window, Quack keeps approvals first, then unread replies, then running chats.

Click a counter to open a matching chat. Click again to cycle through matches. Opening a request leaves the decision to you. A reply is marked read when its chat is visible, including in the sidebar while you edit. Hidden tabs stay unread.

Counts return when you reopen the project, even with the panel closed. Checking for activity does not launch Codex. Quack saves thread and turn IDs locally for unread replies.

### Leave a chat running

You can close the Quackie panel or tab, reload extensions or quit Quack while replies are running. Reopen Quackie in the same project to reconnect to all running chats. If a chat finishes while you’re away, its reply is in history. If Codex needs your approval, it waits for you to return. Requests that Quackie cannot safely display are still declined.

Quack asks you to review the new background permission once per project. **The current turn keeps its access while you’re away**, including Full access if selected. Click **Stop** before closing to cancel a turn. After reconnecting, follow-up messages use the project’s saved permission setting. Revoking the project permission stops the worker.

Switching chats, **Move to Tab** and **Dock Right** preserve drafts and selections. Closing the view discards unsent drafts and selections. The local worker exits shortly after the last detached turn finishes. A machine reboot or a terminated Codex process ends live work. Saved conversations can still be resumed.

Codex saves sent messages, including attached code, in its local history. Quackie stores thread IDs, permission settings, titles (initially the first 100 characters of your prompt), activity times, running, unread and archive flags and the last selection in Quack’s project storage. The picker only lists chats started here. The view loads recent turns first. **Load earlier messages** adds older turns up to the display limit of 100 entries or 32,000 characters. History requires a Codex CLI with paginated threads (tested with 0.171.0).

### Chat access

Opening chat starts `codex app-server --listen stdio://` in your project under your account. The CLI can read files and contact your configured model provider. Sending a prompt can incur usage charges. The packaged page receives presentation data and sends chat actions to the extension.

Use the permissions button beside the paperclip between turns. The setting starts at **Read-only** and applies to all chats in the project, including new and reopened chats. Quackie remembers it across restarts, including **Full access**. Changes apply to the next message and leave running turns unchanged.

| Mode | What Codex can do |
| --- | --- |
| Read-only | Read project files and ask before making changes or using the internet. |
| Ask for approval | Edit project files directly and ask you for additional access. |
| Approve for me | Edit project files directly and have Codex review requests for additional access. |
| Full access | Run commands, change files anywhere your account can access and use the internet without asking. Quack asks you to confirm this choice. |

For requests sent to you, Quackie declines wider write grants and patches it cannot display in full.

The exclusions below apply to DeepSeek requests only. They do not restrict the Codex CLI or text you attach to chat.

## Editor actions with DeepSeek

Set a DeepSeek key as described below. These commands work independently of automatic completions and Codex. Quack asks for document editing, project read and Git read permissions. Requests can incur charges.

- Select a block in a named file and press **Ctrl+K** or choose **Edit Selection with DeepSeek**. Describe the change, review the native comparison and choose Apply to change the draft in one undo step. If the key is taken, rebind the command in Settings.
- Choose **Fix Diagnostic with DeepSeek** to pick a Problem in the current file. The nearest appears first. Review the proposed change before applying it.
- Select code and choose **Generate Tests with DeepSeek** to open a new unsaved test file. Check imports and save it where you want it.
- Run **Review Changes with DeepSeek** for the project, or right-click a file or tab to narrow the review. Choose staged, unstaged on disk, or unstaged including loaded drafts. Reviews cover tracked text changes. A truncated diff, skipped draft, unsupported path, excluded file or patch over 48,000 characters stops the request.

Open a finding to jump to source. Purple AI annotations appear when the reviewed line matches the loaded draft. Right-click a finding for its explanation, a proposed fix, a chat follow-up or dismissal. Rerun after editing. **Show Review Findings** returns to the list and **Clear Review** removes it. Results last until the extension stops.

Edits and tests send up to 16,000 characters of selected or diagnostic-region text, up to 3,000 surrounding characters on each side, the file extension and instructions or diagnostic. Review sends the chosen patch including paths. All use the DeepSeek chat endpoint and respect exclusions. Check your diff for secrets before sending.

## Inline completions and Next Edit

Completions work without the Codex CLI. Review suggestions before accepting them with **Tab**.

1. Run **Quackie: Edit ignore patterns** if you want to exclude files before enabling automatic completion. Review the project permission prompt. Requests send code to DeepSeek and may incur [usage charges](https://api-docs.deepseek.com/quick_start/pricing/).
2. Run **Quackie: Set DeepSeek API key**. Paste the key into Quack’s masked field. Quack checks it on the first request.
3. Choose **Settings → Project tools → Inline hint provider → Quackie**. Make sure **Inline hints** is on under **Settings → Editor**.

Enter the key once. Each additional project needs its own approval and provider selection. To pause requests in one project, switch to **Local words only**. To revoke access there, turn off **Allow in this project** in the extension settings.

### While typing

Quack waits 250 ms after an edit. If you type part of a suggested completion, Quackie can reuse the rest. Local words stay available while you wait for DeepSeek.

| Key | Action |
| --- | --- |
| Ctrl+Alt+Space | Request a fresh suggestion. Use this to see a service error if automatic hints stop. |
| `Ctrl+\` | Accept the next word and keep the rest of the suggestion visible. |
| Ctrl+Enter | Accept the current suggestion and request another at the new cursor position. |
| Tab | Apply the whole preview, then cycle forward through alternatives. |
| Shift+Tab | Cycle backward. |
| Escape | Hide the preview and cancel a pending request. |
| Ctrl+Z | Undo the entire completion cycle. |
| Ctrl+Space | After accepting part of a suggestion, request a fresh one from Quackie. Otherwise, show nearby words or request a suggestion if there’s no prefix. |

Quackie uses the draft’s tab or space setting to align suggested code. On older Quack builds it infers indentation from nearby lines. When a suggestion starts a new statement after a completed call or opens a block body, Quackie can supply a missing newline. Check the preview before accepting, especially in indentation-sensitive languages.

**Next Edit** can update code below the cursor. For example, rename `row` to `item` in a declaration and pause there. Quackie compares the draft with a recent snapshot and can suggest updating later uses of `row` together. Red shows the existing lines and green shows the proposed replacement. The draft stays untouched until you accept.

To try it without a previous snapshot, press **Ctrl+Alt+Space** at the end of a call or on a blank line above existing code. Next Edit considers up to eight following lines within a 1,600-character window. Depending on the context, you may get a replacement, an insertion or no suggestion.

![Next Edit updates two uses after a rename](assets/quackie-next-edit.png)

Screenshots use simulated responses. Actual suggestions vary. Quackie rejects incomplete responses and limits replacements to the editable region. Automatic requests pause for 30 seconds after a service error.

### Completion data and credentials

- **Context.** For inline completions, Quackie reads the active draft around the cursor, up to 300 lines above and 300 below. It keeps the nearest complete lines within 16,000 characters on each side, including the current line on that side. It sends no project paths, other tabs or previous snapshots.
- **Network.** Each suggestion uses at most one request to `api.deepseek.com`. [Fill in the middle](https://api-docs.deepseek.com/guides/fim_completion/) sends the code before and after a gap to `/beta/completions`. [Next Edit](https://api-docs.deepseek.com/api/create-chat-completion/) sends a small editable region and nearby context to `/chat/completions`. Both use `deepseek-flash`.
- **Exclusions.** Both manual and automatic requests skip [sensitive paths](src/privacy.ts) such as `.env`, `*.pem`, SSH keys and credential folders. Add project rules with **Quackie: Edit ignore patterns**. A name like `*.local.ts` matches anywhere. Use `private/**` for a directory at the root and `**/generated/**` for nested folders. Matches ignore case. Custom rules can only exclude more files.
- **Untitled drafts.** Both triggers work before you save a file. There is no path to check against ignore patterns. File rules cannot detect secrets inside ordinary documents. Only enable the extension in projects where you can share code with DeepSeek.
- **Retention.** Quackie keeps a small window of code and suggestions in memory for up to 45 seconds after the last request in a draft. Ignore patterns stay in project storage.
- **API key.** Quack attaches the key to approved requests. The extension never sees it. Current builds save the key in macOS Keychain, Windows Credential Manager or a Linux Secret Service keyring. On Linux, make sure your desktop keyring is running and unlocked. If saving fails, Quack warns you and keeps the key only until the extension host exits. Set the key again to replace it, or run **Quackie: Remove DeepSeek API key** to forget it across projects.

## Develop

Use `quack-ext` from the same API 14 build as Quack.

```sh
bun install --frozen-lockfile
quack-ext types .
bun run build
quack-ext check . --json
quack-ext test . --json
```

The build inlines the chat UI, duck icon and welcome illustration into `dist/index.html`. Commit that file with UI changes. The test editor simulates accounts, HTTP responses, WebViews and the CLI. The tests need no API key or network. Run **Extensions: Reload** in Quack after editing the TypeScript.
