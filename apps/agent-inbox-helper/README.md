# Agent Inbox native approvals

Use Node.js 24 or later on a trusted computer. Install the Agent Inbox marketplace plugin for Codex or Claude Code and review its SessionStart and PermissionRequest hooks. You need the host's permission prompts enabled. A client that does not invoke a hook cannot be controlled by this helper.

## Pair your phone

1. Sign in at https://austingarrod.ca/utilities/agent-inbox/ on your phone. Install the app, enable notifications and add a passkey.
2. Extract all files from the ZIP into `.agent-inbox` in your home folder. On Windows, paste `%USERPROFILE%\.agent-inbox` into the extraction dialog. Keep this folder private. Use only a helper from AustinGarrod.ca or built from the project.
3. Double-click **Pair on Windows.cmd** to pair Codex and Claude Code together. On other platforms, open a terminal in the extracted folder and run `node agent-inbox.cjs pair both`. To pair just one, use `node agent-inbox.cjs pair codex` or `node agent-inbox.cjs pair claude`.
4. Scan the private QR code within five minutes using the signed-in browser. Check the agent names and verify with your passkey. Keep the QR code and link private.
5. Compare the number on your phone with your computer. Click **Numbers match** on the computer only if both screens agree. In a terminal, answer **y** and press Enter. Cancel if anything differs or the request was unexpected. Never send the number to an agent.
6. On your computer, open **Settings → Hooks** in the Codex app or `/hooks` in the Codex CLI or Claude Code. Review the Agent Inbox hooks. **SessionStart** provides instructions for task alerts. **PermissionRequest** forwards permission prompts. In Codex, trust only the hooks you want to use. Start a new session.
7. To test, request a harmless action that normally needs permission. Check the tool name, directory and complete arguments on your phone. Approve once or deny. Requests expire after four minutes and return to the host if undecided.

## Updating or changing a browser

Already paired? Replace only the downloaded program, launcher and guide. Leave the `.pair` files in place. The helper skips agents with existing local pairings. Each agent can be disconnected separately in Settings. To replace a pairing, revoke it there and remove only the corresponding local `codex.pair` or `claude.pair` file before pairing again.

If the pairing window cannot open, run the command with `--terminal` at the end. Widen the terminal and zoom out if part of the QR code is cut off. If you see five groups to type, download the new helper and start pairing again. Never use the helper for an untrusted host or on a shared computer.

## How native requests work

When Claude Code passes a question or plan through PermissionRequest, answer all questions or review the full plan. Expand **Exact tool arguments** for the raw input. The helper returns the original local input with the chosen answers, or the unchanged plan. Unsupported interactions, missing plans and oversized requests stay with the host. The helper never changes future permissions.

Each client uses one active approval browser per OS user. A shared scan creates a separate pairing for each client. Revoke old pairings in Settings before replacement or if a device is lost. Signing out everywhere also revokes all pairings. Deleting browser storage loses its local key. On Windows local keys use current-user DPAPI. Other systems use private files. A process running as your local user, a compromised browser, changes to site code or a malicious extension can defeat these protections. This does not attest that a program or displayed command is safe. Never approve on the basis of the notification alone.

Remove the pairing in the inbox and remove the local .pair file to stop native forwarding. Disable the plugin to turn off its hooks. If the host blocks a command, the helper cannot override that policy.
