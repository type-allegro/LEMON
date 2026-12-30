---
name: lemon
description: Opens the LEMON window for this conversation. Only the person types it, as /lemon app or $lemon app.
argument-hint: app
disable-model-invocation: true
---

The person typed a LEMON command. The word after it says what it is for.

- `app` opens the LEMON window. LEMON opens it by itself, before you read this, and says how that went in a text of its own in this conversation, such as "The LEMON window is open and shows this conversation". There is nothing left to open or to check: go on with what the person wrote after `app`. When nothing follows, say in one line that the window is open.
- Only when this conversation holds no text from LEMON beside this file is the app not installed or not connected here. In Codex its hooks may also wait for the person, who trusts them with `/hooks`. Say that in one line, then do what the person wrote.
- An agent that lets other agents work on this project connects none of them: their conversations join LEMON by themselves. It tells each of them the step of the plan it works on, and each reports to that step.
- `vscode` belongs to the LEMON extension for VS Code, which is not connected here. Say that in one line, then do what the person wrote.
- With no word, or another one, say that `/lemon app` opens the window.
