# Agent Inbox native approvals

Use Node.js 24 or later on a trusted computer. Install the Agent Inbox marketplace plugin for Codex or Claude Code and review its SessionStart and PermissionRequest hooks. You need the host's permission prompts enabled. A client that does not invoke a hook cannot be controlled by this helper.

1. Extract agent-inbox.cjs to the .agent-inbox folder in your home directory. On Windows the expected path is %USERPROFILE%\.agent-inbox\agent-inbox.cjs. Keep this folder private. Only run a helper downloaded from AustinGarrod.ca or built from the project.
2. Sign in at https://austingarrod.ca/utilities/agent-inbox/ on your phone. Install it, enable notifications and add a passkey.
3. In the extracted helper folder run `node agent-inbox.cjs pair codex` or `node agent-inbox.cjs pair claude`. Scan the QR code with the intended browser or open the displayed link in it. Never share this link. Confirm pairing with your passkey and enter the browser's five groups on the computer. Reject any unexpected pairing.
4. Restart the agent and request a harmless command that would normally require permission. Inspect the tool name, directory and complete arguments on your phone. Approve once or deny. Requests expire after four minutes and return to the host if undecided. Never use the helper for an untrusted host or on a shared computer.

When Claude Code passes a question or plan through PermissionRequest, answer all questions or review the full plan. Expand **Exact tool arguments** for the raw input. The helper returns the original local input with the chosen answers, or the unchanged plan. Unsupported interactions, missing plans and oversized requests stay with the host. The helper never changes future permissions.

Each client uses one active approval browser per OS user. Pair the two clients separately. Revoke old pairings in Settings before replacement or if a device is lost. Signing out everywhere also revokes all pairings. Deleting browser storage loses its local key. On Windows local keys use current-user DPAPI. Other systems use private files. A process running as your local user, a compromised browser, changes to site code or a malicious extension can defeat these protections. This does not attest that a program or displayed command is safe. Never approve on the basis of the notification alone.

Remove the pairing in the inbox and remove the local .pair file to stop native forwarding. Disable the plugin to turn off its hooks. If the host blocks a command, the helper cannot override that policy.
