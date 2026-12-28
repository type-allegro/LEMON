---
name: lemon
description: Opens the LEMON window for this conversation. Only the person types it, as /lemon app.
argument-hint: app
disable-model-invocation: true
---

The person typed a LEMON command. The word after it says what it is for.

- `app` opens the LEMON desktop app and shows this conversation in it. Go on with what the person wrote after `app`, and report the work as the text below says. When nothing follows, say in one line that the window is open.
- `vscode` belongs to the LEMON extension for VS Code, which is not connected here. Say that in one line, then do what the person wrote.
- With no word, or another one, say that `/lemon app` opens the window.

When the tools of the MCP server `lemonade` are not there, the app is not installed or not connected here. Say that in one line, then do what the person wrote.

{guide}
