# Quack AI

Complete code at the cursor with DeepSeek Flash. When you rename a variable or change a call, Quack AI can also suggest a related edit nearby. Review the preview and press **Tab** to apply it.

![A multiline suggestion after typing a.tab](assets/quack-ai-completion.png)

## Set up

1. Open a local project in a Quack build with **extension API 8**. For a checkout, press **Ctrl+Shift+P**, choose **Extensions: Load Folder** and select the folder containing this README.
2. Run **Quack AI: Edit ignore patterns** if you want to exclude files before enabling automatic completion. Review the project permission prompt. Requests send code to DeepSeek and may incur [usage charges](https://api-docs.deepseek.com/quick_start/pricing/).
3. Run **Quack AI: Set DeepSeek API key**. Paste the key into Quack’s masked field. Quack checks it on the first request.
4. Choose **Settings → Project tools → Inline hint provider → Quack AI**. Make sure **Inline hints** is on under **Settings → Editor**.

Enter the key once. Each additional project needs its own approval and provider selection. To pause requests in one project, switch to **Local words only**. To revoke access there, turn off **Allow in this project** in the extension settings.

## While typing

Quack waits 250 ms after an edit. If you type part of a suggested completion, Quack AI can reuse the rest. Local words stay available while you wait for DeepSeek.

| Key | Action |
| --- | --- |
| Ctrl+Alt+Space | Request a fresh suggestion. Use this to see a service error if automatic hints stop. |
| Ctrl+Enter | Accept the current suggestion and request another at the new cursor position. |
| Tab | Apply the whole preview, then cycle forward through alternatives. |
| Shift+Tab | Cycle backward. |
| Escape | Hide the preview and cancel a pending request. |
| Ctrl+Z | Undo the entire completion cycle. |
| Ctrl+Space | Show local words. With no word prefix, request a suggestion from Quack AI. |

Quack AI uses the draft’s tab or space setting to align suggested code. On older Quack builds it infers indentation from nearby lines. When a suggestion starts a new statement after a completed call or opens a block body, Quack AI can supply a missing newline. Check the preview before accepting, especially in indentation-sensitive languages.

**Next Edit** can update code below the cursor. For example, rename `row` to `item` in a declaration and pause there. Quack AI compares the draft with a recent snapshot and can suggest updating later uses of `row` together. Red shows the existing lines and green shows the proposed replacement. The draft stays untouched until you accept.

To try it without a previous snapshot, press **Ctrl+Alt+Space** at the end of a call or on a blank line above existing code. Next Edit considers up to eight following lines within a 1,600-character window. Depending on the context, you may get a replacement, an insertion or no suggestion.

![Next Edit updates two uses after a rename](assets/quack-ai-next-edit.png)

These screenshots show Quack with simulated DeepSeek responses. Actual suggestions vary. Quack AI rejects incomplete responses and limits replacements to the editable region. Automatic requests pause for 30 seconds after a service error.

## Code and credentials

- **Context.** Quack grants access to open documents. Quack AI reads the active draft around the cursor, up to 300 lines above and 300 below. It keeps the nearest complete lines within 16,000 characters on each side, including the current line on that side. It sends no project paths, other tabs or previous snapshots.
- **Network.** Each suggestion uses at most one request to `api.deepseek.com`. [Fill in the middle](https://api-docs.deepseek.com/guides/fim_completion/) sends the code before and after a gap to `/beta/completions`. [Next Edit](https://api-docs.deepseek.com/api/create-chat-completion/) sends a small editable region and nearby context to `/chat/completions`. Both use `deepseek-flash`.
- **Exclusions.** Both manual and automatic requests skip [sensitive paths](src/privacy.ts) such as `.env`, `*.pem`, SSH keys and credential folders. Add project rules with **Quack AI: Edit ignore patterns**. A name like `*.local.ts` matches anywhere. Use `private/**` for a directory at the root and `**/generated/**` for nested folders. Matches ignore case. Custom rules can only exclude more files.
- **Untitled drafts.** Both triggers work before you save a file. There is no path to check against ignore patterns. File rules cannot detect secrets inside ordinary documents. Only enable the extension in projects where you can share code with DeepSeek.
- **Retention.** Quack AI keeps a small window of code and suggestions in memory for up to 45 seconds after the last request in a draft. Ignore patterns stay in project storage.
- **API key.** Quack attaches the key to approved requests. The extension never sees it. Current builds save the key in macOS Keychain, Windows Credential Manager or a Linux Secret Service keyring. On Linux, make sure your desktop keyring is running and unlocked. If saving fails, Quack warns you and keeps the key only until the extension host exits. Set the key again to replace it, or run **Quack AI: Remove DeepSeek API key** to forget it across projects.

## Develop

Use `quack-ext` from the same API 8 build as Quack.

```sh
bun install --frozen-lockfile
quack-ext types .
quack-ext check . --json
quack-ext test . --json
```

The test editor simulates accounts and HTTP responses. The tests need no API key or network. Run **Extensions: Reload** in Quack after editing the TypeScript.
