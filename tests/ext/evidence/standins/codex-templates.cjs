"use strict";
// The Codex app-server messages of codex-cli 0.177.4, copied from host/src/standin/templates.rs
// (the host's stand-in agent of docs/extension.md section 7.9) for the terminal Codex stand-in of
// tests/ext/evidence.mjs. "{{key}}" (quoted) is replaced by a JSON value, {{key}} inside a string
// by the string's escaped text.
const T = {
  X_INIT:
    '{"id":"{{id}}","result":{"userAgent":"{{agent}}","codexHome":"{{codex_home}}","platformFamily":"unix","platformOs":"linux"}}',
  X_THREAD:
    '{"id":"{{id}}","result":{"thread":{"id":"{{thread}}","environments":[{"environmentId":"local","cwd":"{{cwd}}","runtimeWorkspaceRoots":["{{cwd}}"]}],"extra":null,"sessionId":"{{thread}}","forkedFromId":null,"attachedToThreadId":null,"parentThreadId":null,"preview":"","ephemeral":false,"section":null,"sectionEnteredAt":null,"projectId":null,"historyMode":"paginated","modelProvider":"openai","model":"{{model}}","reasoningEffort":"persistent","createdAt":"{{s}}","updatedAt":"{{s}}","recencyAt":"{{s}}","status":{"type":"idle"},"path":"{{path}}","cwd":"{{cwd}}","cliVersion":"0.177.4","originator":"lemon-probe","source":"vscode","canAcceptDirectInput":true,"threadSource":null,"agentNickname":null,"agentRole":null,"gitInfo":null,"name":null,"daybreakEnabled":null,"daybreakProgramPropagationEnrolled":false,"turns":[]},"model":"{{model}}","modelProvider":"openai","serviceTier":"default","disabledPluginIds":[],"cwd":"{{cwd}}","runtimeWorkspaceRoots":["{{cwd}}"],"instructionSources":[],"approvalPolicy":"untrusted","approvalsReviewer":"user","sandbox":{"type":"workspaceWrite","writableRoots":[],"networkAccess":false,"excludeTmpdirEnvVar":false,"excludeSlashTmp":false},"activePermissionProfile":null,"reasoningEffort":"persistent","multiAgentMode":"explicitRequestOnly"}}',
  X_THREAD_STARTED:
    '{"method":"thread/started","params":{"thread":{"id":"{{thread}}","environments":[{"environmentId":"local","cwd":"{{cwd}}","runtimeWorkspaceRoots":["{{cwd}}"]}],"extra":null,"sessionId":"{{thread}}","forkedFromId":null,"attachedToThreadId":null,"parentThreadId":null,"preview":"","ephemeral":false,"section":null,"sectionEnteredAt":null,"projectId":null,"historyMode":"paginated","modelProvider":"openai","model":"{{model}}","reasoningEffort":"persistent","createdAt":"{{s}}","updatedAt":"{{s}}","recencyAt":"{{s}}","status":{"type":"idle"},"path":"{{path}}","cwd":"{{cwd}}","cliVersion":"0.177.4","originator":"lemon-probe","source":"vscode","canAcceptDirectInput":true,"threadSource":null,"agentNickname":null,"agentRole":null,"gitInfo":null,"name":null,"daybreakEnabled":null,"daybreakProgramPropagationEnrolled":false,"turns":[]}},"emittedAtMs":"{{ms}}"}',
  X_TURN:
    '{"id":"{{id}}","result":{"turn":{"id":"{{turn}}","clientTurnId":null,"rootTurnId":"{{turn}}","items":[],"itemsView":"notLoaded","status":"inProgress","error":null,"startedAt":null,"completedAt":null,"durationMs":null}}}',
  X_ACTIVE:
    '{"method":"thread/status/changed","params":{"threadId":"{{thread}}","status":{"type":"active","activeFlags":[]}},"emittedAtMs":"{{ms}}"}',
  X_WAITING:
    '{"method":"thread/status/changed","params":{"threadId":"{{thread}}","status":{"type":"active","activeFlags":["waitingOnApproval"]}},"emittedAtMs":"{{ms}}"}',
  X_TURN_STARTED:
    '{"method":"turn/started","params":{"threadId":"{{thread}}","turn":{"id":"{{turn}}","clientTurnId":null,"rootTurnId":"{{turn}}","items":[],"itemsView":"notLoaded","status":"inProgress","error":null,"startedAt":"{{s}}","completedAt":null,"durationMs":null}},"emittedAtMs":"{{ms}}"}',
  X_USER_STARTED:
    '{"method":"item/started","params":{"item":{"type":"userMessage","id":"{{item}}","clientId":null,"content":[{"type":"text","text":"{{text}}","text_elements":[]}],"startedAtMs":"{{ms}}","completedAtMs":null},"threadId":"{{thread}}","turnId":"{{turn}}","startedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}',
  X_USER_COMPLETED:
    '{"method":"item/completed","params":{"item":{"type":"userMessage","id":"{{item}}","clientId":null,"content":[{"type":"text","text":"{{text}}","text_elements":[]}],"startedAtMs":"{{ms}}","completedAtMs":"{{ms}}"},"threadId":"{{thread}}","turnId":"{{turn}}","contentTokenCount":null,"completedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}',
  X_STEER: '{"id":"{{id}}","result":{"turnId":"{{turn}}"}}',
  X_AGENT:
    '{"method":"item/completed","params":{"item":{"type":"agentMessage","moderation":null,"id":"{{item}}","text":"{{text}}","phase":"{{phase}}","memoryCitation":null,"delivery":null,"questions":null,"startedAtMs":"{{ms}}","completedAtMs":"{{ms}}"},"threadId":"{{thread}}","turnId":"{{turn}}","contentTokenCount":"{{tokens}}","completedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}',
  X_CMD_STARTED:
    '{"method":"item/started","params":{"item":{"type":"commandExecution","id":"{{item}}","pluginId":null,"scriptPath":null,"command":"{{command}}","cwd":"{{cwd}}","processId":null,"source":"agent","status":"inProgress","commandActions":"{{actions}}","aggregatedOutput":null,"exitCode":null,"durationMs":null,"startedAtMs":"{{ms}}","completedAtMs":null},"threadId":"{{thread}}","turnId":"{{turn}}","startedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}',
  X_CMD_APPROVAL:
    '{"method":"item/commandExecution/requestApproval","id":"{{id}}","params":{"kind":"command","threadId":"{{thread}}","turnId":"{{turn}}","itemId":"{{item}}","startedAtMs":"{{ms}}","environmentId":"local","command":"{{command}}","cwd":"{{cwd}}","commandActions":"{{actions}}","proposedExecpolicyAmendment":"{{amendment}}","availableDecisions":"{{decisions}}"}}',
  X_RESOLVED:
    '{"method":"serverRequest/resolved","params":{"threadId":"{{thread}}","requestId":"{{id}}"},"emittedAtMs":"{{ms}}"}',
  X_CMD_COMPLETED:
    '{"method":"item/completed","params":{"item":{"type":"commandExecution","id":"{{item}}","pluginId":null,"scriptPath":null,"command":"{{command}}","cwd":"{{cwd}}","processId":"{{pid}}","source":"unifiedExecStartup","status":"{{status}}","commandActions":"{{actions}}","aggregatedOutput":"{{output}}","exitCode":"{{exit}}","durationMs":"{{duration}}","startedAtMs":"{{ms}}","completedAtMs":"{{ms}}"},"threadId":"{{thread}}","turnId":"{{turn}}","contentTokenCount":null,"completedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}',
  X_CMD_DECLINED:
    '{"method":"item/completed","params":{"item":{"type":"commandExecution","id":"{{item}}","pluginId":null,"scriptPath":null,"command":"{{command}}","cwd":"{{cwd}}","processId":null,"source":"agent","status":"declined","commandActions":"{{actions}}","aggregatedOutput":null,"exitCode":null,"durationMs":null,"startedAtMs":"{{ms}}","completedAtMs":"{{ms}}"},"threadId":"{{thread}}","turnId":"{{turn}}","contentTokenCount":null,"completedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}',
  X_TURN_COMPLETED:
    '{"method":"turn/completed","params":{"threadId":"{{thread}}","turn":{"id":"{{turn}}","clientTurnId":null,"rootTurnId":"{{turn}}","items":"{{items}}","itemsView":"{{view}}","status":"{{status}}","error":null,"startedAt":"{{s}}","completedAt":"{{s}}","durationMs":"{{duration}}"}},"emittedAtMs":"{{ms}}"}',
  X_INTERRUPT: '{"id":"{{id}}","result":{}}',
  X_USAGE:
    '{"method":"thread/tokenUsage/updated","params":{"threadId":"{{thread}}","turnId":"{{turn}}","tokenUsage":{"total":{"totalTokens":14523,"inputTokens":14522,"cachedInputTokens":0,"cacheWriteInputTokens":0,"outputTokens":1,"reasoningOutputTokens":0},"last":{"totalTokens":14523,"inputTokens":14522,"cachedInputTokens":0,"cacheWriteInputTokens":0,"outputTokens":1,"reasoningOutputTokens":0},"modelContextWindow":258400}},"emittedAtMs":"{{ms}}"}',
  X_FILE_STARTED:
    '{"method":"item/started","params":{"item":{"type":"fileChange","id":"{{item}}","changes":"{{changes}}","status":"inProgress","startedAtMs":"{{ms}}","completedAtMs":null},"threadId":"{{thread}}","turnId":"{{turn}}","startedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}',
  X_FILE_APPROVAL:
    '{"method":"item/fileChange/requestApproval","id":"{{id}}","params":{"threadId":"{{thread}}","turnId":"{{turn}}","itemId":"{{item}}","startedAtMs":"{{ms}}","reason":null,"grantRoot":null}}',
  X_FILE_COMPLETED:
    '{"method":"item/completed","params":{"item":{"type":"fileChange","id":"{{item}}","changes":"{{changes}}","status":"{{status}}","startedAtMs":"{{ms}}","completedAtMs":"{{ms}}"},"threadId":"{{thread}}","turnId":"{{turn}}","contentTokenCount":null,"completedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}',
};

function fill(template, values) {
  let out = template;
  for (const [key, value] of Object.entries(values)) {
    out = out.split(`"{{${key}}}"`).join(JSON.stringify(value));
    out = out.split(`{{${key}}}`).join(JSON.stringify(String(value)).slice(1, -1));
  }
  return JSON.parse(out);
}

module.exports = { T, fill };
