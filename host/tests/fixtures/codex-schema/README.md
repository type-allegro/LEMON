Excerpt of the JSON Schema of the Codex app-server protocol, generated on 2026-12-20 by `codex app-server generate-json-schema --out <dir>` of codex-cli 0.177.4, offline, with `CODEX_HOME` on a temporary folder (no login, no model call). `--experimental` gives the same files for these types.

Only the response types LEMON sends are kept, unchanged apart from formatting (docs/extension.md sections 7.3, 8.3 and 10.3):

- CommandExecutionRequestApprovalResponse.json: the answer to `item/commandExecution/requestApproval`.
- FileChangeRequestApprovalResponse.json: the answer to `item/fileChange/requestApproval`.
- PermissionsRequestApprovalResponse.json: the answer to `item/permissions/requestApproval` (no `decision` field: the permissions granted and their scope).
- ExecCommandApprovalResponse.json and ApplyPatchApprovalResponse.json: the answers to the legacy `execCommandApproval` and `applyPatchApproval` (a `ReviewDecision`; a denial is `{ denied: { rejection } }`).
- ToolRequestUserInputResponse.json: the answer to `item/tool/requestUserInput`.
- McpServerElicitationRequestResponse.json: the answer to `mcpServer/elicitation/request`.

host/tests/question/codex_schema.rs checks every answer LEMON sends against them.
