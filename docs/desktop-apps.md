# LEMON with the agents' desktop apps

Claude Code also runs in the **Code** tab of the Claude desktop app, and Codex in the ChatGPT desktop app. Both start their agent on this computer and read the same settings files as in a terminal, so nothing has to be connected a second time. Calling LEMON, following the work and answering in its window are the same.

Two things have to be so before:

- LEMON is installed and connected with the agent ([installing LEMON](install.md)): its settings say `connected` beside Claude Code or Codex.
- The conversation works in a folder of this computer. A conversation in the browser, in the cloud, over SSH or in WSL runs its agent elsewhere, and that agent cannot open a program here.

## Claude desktop app, the Code tab

For Windows, macOS and Linux (beta). A row under the box for the message holds the environment, the folder, the permission mode and the model.

| Step | What you do                                                                                                 | What has to appear                                                                                                     |
| ---- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1    | Click **Code** at the top of the sidebar and begin a new session                                            | The box for the message                                                                                                |
| 2    | In the row under the box, choose the top entry of the group **Local**, then **Open folder…** and the folder | The name of the folder in the row                                                                                      |
| 3    | Set the permission mode to **Manual**                                                                       | `Manual` in the row. In `Auto` and `Accept edits` the app itself allows much, and LEMON shows only what is still asked |
| 4    | Type `/lemon` and choose the skill, write `app` and the task behind it, and send                            | LEMON's window opens or comes to the front, with this folder and this conversation                                     |
| 5    | Wait for the plan                                                                                           | The steps in LEMON's map. The first one is marked as in progress when Claude begins it                                 |
| 6    | Wait for the first request, a command or an edit                                                            | The request in the app and in LEMON at the same time                                                                   |
| 7    | Press `Allow once` in LEMON                                                                                 | The card in the app goes away, and Claude goes on                                                                      |
| 8    | At the next request press `Deny` in LEMON and write a reason                                                | Claude reads the reason and does it in another way                                                                     |
| 9    | Answer the next request in the app                                                                          | The card in LEMON goes away within a second                                                                            |
| 10   | Close LEMON's window and let Claude ask once more                                                           | The app asks as if LEMON were not there                                                                                |
| 11   | Send `/lemon app` again                                                                                     | The window is back, with the plan and what was done meanwhile                                                          |

A session that was open before LEMON was connected knows the skill only after a new start of the session. The switch **Worktree** gives a session a copy of the project in `.claude/worktrees/`; LEMON then shows the work under the same project.

## ChatGPT desktop app, Codex

For Windows, macOS and Linux.

| Step | What you do                                                                                                                                           | What has to appear                                                                                              |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1    | Choose **Codex** in the sidebar                                                                                                                       | The list of projects                                                                                            |
| 2    | Add a local project with the folder, or choose one, and begin a new chat in it. Beneath the box leave it on **Local** and choose **Ask for approval** | The name of the project, and `Ask for approval` beneath the box                                                 |
| 3    | Only the first time: choose **Review hooks** at the box, or **Settings > Hooks**, and trust LEMON's                                                   | Four hooks whose command names `lemonade-host hook codex`, all trusted. Until then a call opens nothing         |
| 4    | Type `@`, choose `lemon`, write `app` and the task behind it, and send                                                                                | LEMON's window opens or comes to the front, with this folder and this conversation                              |
| 5    | Wait for the plan                                                                                                                                     | The steps in LEMON's map                                                                                        |
| 6    | Wait for a request. Codex asks for what its sandbox does not let through, `git commit` for example                                                    | The request in LEMON. The app shows nothing yet: Codex asks LEMON first                                         |
| 7    | Press `Allow once` in LEMON                                                                                                                           | Codex goes on, and the app never asks                                                                           |
| 8    | At the next request press `Deny` and write a reason                                                                                                   | Codex reads the reason and does it in another way                                                               |
| 9    | At the next one press `Answer in Codex`                                                                                                               | The app asks now, and the card in LEMON says `Waiting in Codex`. After the answer in the app the card goes away |
| 10   | Close LEMON's window and let Codex ask once more                                                                                                      | The app asks at once                                                                                            |
| 11   | Type `@`, choose `lemon`, write `app` behind it, and send                                                                                             | The window is back, with the plan and what was done meanwhile                                                   |

The app writes the skill that was chosen with `@` as `$lemon` into the message, the same word as in a terminal.

With **Approve for me** another model answers most requests instead of you. LEMON then has nothing to ask and shows what was done.

On Windows an agent that is set to run in WSL uses the settings of WSL. LEMON is connected with the native one.

## What was checked, and what a person has to press

Neither app lets another program press its buttons for a test, and the windows of the person at this computer are not touched. So the programs that the two apps start were run instead, over the same pipes and with the same arguments as the apps use, with real models, on Linux on 2026-12-27. Those of macOS and Windows were not tried.

|                                            | Claude Code 2.1.353, of the Claude app 19.56994 | Codex 0.171.0-alpha.13, of the ChatGPT app 26.1117                                 |
| ------------------------------------------ | ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| the skill is offered                       | yes, `lemon` is in the list the app gets        | yes, chosen as the app chooses it                                                  |
| the hooks                                  | run                                             | not before they are trusted, as step 3 says                                        |
| a call reaches the window                  | yes                                             | yes, 1.3 s after it was sent                                                       |
| the plan and its percentage                | drawn, to 100%                                  | drawn, to 100%                                                                     |
| a request is allowed in LEMON              | the app takes its own card back at once         | the app is never asked                                                             |
| a request is denied in LEMON with a reason | the agent does as the reason says               | the agent does as the reason says                                                  |
| a request is answered in the app           | the card in LEMON closes 0.2 s after it         | after it was handed over, the app asks, and the card closes 0.2 s after the answer |
| a question, a plan to approve              | answered in LEMON                               | answered in LEMON                                                                  |
| the program ends, the conversation goes on | shown as ended, then there again                | shown as ended, then there again                                                   |

What only a person can see is the apps' own side: that `/` and `@` offer the skill, that the card in the app goes away, and that the window comes to the front over the app. The tables above are for that.
