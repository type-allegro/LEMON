BEGIN TRANSACTION;
CREATE TABLE approval_rules(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, agent TEXT NOT NULL, tool_name TEXT NOT NULL,
  match TEXT NOT NULL, session INTEGER, risk TEXT NOT NULL DEFAULT '[]',
  created INTEGER NOT NULL, removed INTEGER, seq INTEGER NOT NULL);
INSERT INTO "approval_rules" VALUES('r-d5f6f9d3ba4f4ab9','6652b1cd5cee2ecc','claude-code','Bash','{"commandPrefix":["npm","test"]}',NULL,'[]',1798152318836,NULL,5);
CREATE TABLE approvals(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session INTEGER NOT NULL, episode INTEGER,
  tool TEXT NOT NULL, kind TEXT NOT NULL, tool_name TEXT NOT NULL, call TEXT, link TEXT,
  title TEXT NOT NULL, detail TEXT NOT NULL, risk TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL, decision TEXT, reason TEXT, rule TEXT, requested INTEGER NOT NULL,
  decided INTEGER, decided_by TEXT, seq INTEGER NOT NULL);
CREATE TABLE baselines(
  version INTEGER PRIMARY KEY, episode INTEGER, at INTEGER NOT NULL);
INSERT INTO "baselines" VALUES(1,2,1798152318815);
CREATE TABLE blobs(hash TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID;
INSERT INTO "blobs" VALUES('5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03',X'68656C6C6F0A');
INSERT INTO "blobs" VALUES('c07ffe993ca796a8fdb4f125d1a25174a15bb906f4c9b533c4adaecb800c31cb',X'616C706861206F6E650A626574612074776F0A67616D6D612074687265650A');
CREATE TABLE calls(
  session INTEGER NOT NULL, call TEXT NOT NULL, event INTEGER NOT NULL,
  PRIMARY KEY(session, call)) WITHOUT ROWID;
INSERT INTO "calls" VALUES(2,'t1
src/a.txt',16);
INSERT INTO "calls" VALUES(2,'t2',18);
CREATE TABLE coderun_agents(
  run TEXT NOT NULL, id TEXT NOT NULL, letter TEXT NOT NULL, tool TEXT NOT NULL, model TEXT,
  extra TEXT, worktree TEXT NOT NULL, branch TEXT NOT NULL, state TEXT NOT NULL,
  attempts INTEGER NOT NULL, session INTEGER, result TEXT, verify TEXT,
  PRIMARY KEY(run, id)) WITHOUT ROWID;
CREATE TABLE coderun_approvals(
  run TEXT NOT NULL, command TEXT NOT NULL, state TEXT NOT NULL, files TEXT NOT NULL,
  result TEXT, at INTEGER NOT NULL, PRIMARY KEY(run, command)) WITHOUT ROWID;
CREATE TABLE coderun_attempts(
  run TEXT NOT NULL, agent TEXT NOT NULL, number INTEGER NOT NULL, state TEXT NOT NULL,
  session INTEGER, pid INTEGER, started INTEGER, ended INTEGER, exit TEXT, reason TEXT,
  PRIMARY KEY(run, agent, number)) WITHOUT ROWID;
CREATE TABLE coderun_commands(
  command TEXT PRIMARY KEY, run TEXT, method TEXT NOT NULL, digest TEXT NOT NULL,
  result TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE coderun_events(
  run TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL,
  data TEXT NOT NULL, PRIMARY KEY(run, seq)) WITHOUT ROWID;
CREATE TABLE coderuns(
  id TEXT PRIMARY KEY, number INTEGER NOT NULL, workspace TEXT NOT NULL, title TEXT NOT NULL,
  task TEXT NOT NULL, task_sha256 TEXT NOT NULL, base TEXT NOT NULL, verify TEXT,
  state TEXT NOT NULL, stage TEXT NOT NULL, block TEXT, hold INTEGER NOT NULL,
  interrupted INTEGER NOT NULL, merge TEXT NOT NULL, verification TEXT, disposition TEXT,
  applied TEXT, successor TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  last_event INTEGER NOT NULL, seq INTEGER NOT NULL);
CREATE TABLE command_ends(event INTEGER PRIMARY KEY, at INTEGER);
CREATE TABLE command_starts(
  session INTEGER NOT NULL, call TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(session, call)) WITHOUT ROWID;
CREATE TABLE commands(
  change TEXT PRIMARY KEY, method TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL,
  at INTEGER NOT NULL) WITHOUT ROWID;
INSERT INTO "commands" VALUES('c-2','approval.saveRule','e25a768899f739334db27940548aa0853a5b1294c0b47e63abc6a516827e91a5','{"agent":"claude-code","created":1798152318836,"id":"r-d5f6f9d3ba4f4ab9","match":{"commandPrefix":["npm","test"]},"risk":[],"seq":5,"session":null,"toolName":"Bash","workspace":"6652b1cd5cee2ecc"}',1798152318836);
CREATE TABLE commits(
  workspace TEXT NOT NULL, sha TEXT NOT NULL, event INTEGER NOT NULL,
  PRIMARY KEY(workspace, sha)) WITHOUT ROWID;
CREATE TABLE connect_files(
  workspace TEXT NOT NULL, tree TEXT NOT NULL, path TEXT NOT NULL, existed INTEGER NOT NULL,
  before_sha256 TEXT NOT NULL, after_sha256 TEXT NOT NULL,
  PRIMARY KEY(workspace, tree, path)) WITHOUT ROWID;
CREATE TABLE controls(
  id INTEGER PRIMARY KEY AUTOINCREMENT, session INTEGER NOT NULL, action TEXT NOT NULL,
  text TEXT, state TEXT NOT NULL, at INTEGER NOT NULL, delivered INTEGER, seq INTEGER NOT NULL);
CREATE TABLE decision_changes(
  change TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL) WITHOUT ROWID;
INSERT INTO "decision_changes" VALUES('c-1','ff9202a6b646afa57a9a0bb343d9cd62aa3fca74ff7c125b9be30a68497ca5b5','{"id":1,"number":1,"workspace":"6652b1cd5cee2ecc","key":"greeting","value":"hello","status":"decided","actor":"person","episode":1,"session":1,"event":3,"rationale":null,"paths":[],"supersedes":null,"replacedBy":null,"created":1798152318832,"confirmed":null,"seq":4}');
CREATE TABLE decisions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER NOT NULL, workspace TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, status TEXT NOT NULL, actor TEXT NOT NULL,
  episode INTEGER, event INTEGER, rationale TEXT, paths TEXT NOT NULL,
  supersedes INTEGER, replaced_by INTEGER, created INTEGER NOT NULL, confirmed INTEGER,
  seq INTEGER NOT NULL, session INTEGER);
INSERT INTO "decisions" VALUES(1,1,'6652b1cd5cee2ecc','greeting','hello','decided','person',NULL,3,NULL,'[]',NULL,NULL,1798152318832,NULL,4,1);
CREATE TABLE episodes(
  id INTEGER PRIMARY KEY AUTOINCREMENT, number INTEGER NOT NULL, workspace TEXT NOT NULL,
  session INTEGER NOT NULL, actor TEXT NOT NULL, title TEXT NOT NULL, instruction INTEGER,
  via TEXT, state TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER,
  edits INTEGER NOT NULL, commands INTEGER NOT NULL, failures INTEGER NOT NULL,
  checks TEXT NOT NULL, last_edit INTEGER NOT NULL, seq INTEGER NOT NULL);
INSERT INTO "episodes" VALUES(1,1,'6652b1cd5cee2ecc',1,'person','Your decisions',NULL,NULL,'done',1798152318832,1798152318832,0,0,0,'[]',0,2);
INSERT INTO "episodes" VALUES(2,2,'6652b1cd5cee2ecc',2,'claude-code','Fix the greeting',9,'agent-ui','done',1798152318810,1798152318830,1,1,0,'[{"command":"npm test","exitCode":0,"failed":false,"at":1798152318826,"event":18}]',16,22);
CREATE TABLE events(
  id INTEGER PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, workspace TEXT NOT NULL,
  session INTEGER NOT NULL, episode INTEGER, at INTEGER NOT NULL, actor TEXT NOT NULL,
  kind TEXT NOT NULL, summary TEXT NOT NULL, summary_code TEXT, files TEXT NOT NULL,
  detail TEXT NOT NULL, call TEXT, confidence TEXT, step INTEGER);
INSERT INTO "events" VALUES(3,3,'6652b1cd5cee2ecc',1,1,1798152318832,'person','decision','Decided: greeting',NULL,'[]','{"action":"created","decision":1,"kind":"decision"}',NULL,NULL,NULL);
INSERT INTO "events" VALUES(7,7,'6652b1cd5cee2ecc',2,NULL,1798152318803,'claude-code','session','Session started',NULL,'[]','{"kind":"session","phase":"start","reason":"startup"}',NULL,NULL,NULL);
INSERT INTO "events" VALUES(9,9,'6652b1cd5cee2ecc',2,2,1798152318810,'claude-code','prompt','Prompt: Fix the greeting',NULL,'[]','{"kind":"prompt","text":"Fix the greeting","via":"agent-ui"}',NULL,NULL,NULL);
INSERT INTO "events" VALUES(16,16,'6652b1cd5cee2ecc',2,2,1798152318821,'claude-code','edit','Edited src/a.txt (+1 -3)',NULL,'["src/a.txt"]','{"added":1,"kind":"edit","path":"src/a.txt","removed":3,"version":2}','t1','{"level":"exact","percent":null,"reason":{"args":{},"code":"confidence.exact.hook","text":"LEMON saved a copy of the file right after the agent''s call, and this is the change it holds."}}',NULL);
INSERT INTO "events" VALUES(18,18,'6652b1cd5cee2ecc',2,2,1798152318826,'claude-code','command','Ran npm test (passed)','{"code":"summary.command.ran","args":{"command":"npm test","count":1},"text":"Ran npm test (passed)"}','[]','{"check":true,"command":"npm test","declined":false,"durationMs":null,"exitCode":0,"failed":false,"kind":"command","output":"ok"}','t2',NULL,NULL);
INSERT INTO "events" VALUES(21,21,'6652b1cd5cee2ecc',2,2,1798152318830,'claude-code','session','Agent stopped',NULL,'[]','{"kind":"session","phase":"stop","reason":null}',NULL,NULL,1);
CREATE TABLE flow_changes(
  workspace TEXT PRIMARY KEY, revision INTEGER NOT NULL, seq INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE imports(
  session INTEGER PRIMARY KEY, path TEXT NOT NULL, last INTEGER NOT NULL,
  state TEXT, updated INTEGER, ended INTEGER, episode INTEGER);
CREATE TABLE line_events(
  workspace TEXT NOT NULL, path TEXT NOT NULL, text TEXT NOT NULL, event INTEGER NOT NULL);
INSERT INTO "line_events" VALUES('6652b1cd5cee2ecc','src/a.txt','hello',16);
CREATE TABLE mcp_ancestry(
           pid INTEGER NOT NULL, start INTEGER NOT NULL, session INTEGER NOT NULL,
           at INTEGER NOT NULL);
INSERT INTO "mcp_ancestry" VALUES(1225318,1798152318570,2,1798152318830);
INSERT INTO "mcp_ancestry" VALUES(1225314,1798152318560,2,1798152318830);
INSERT INTO "mcp_ancestry" VALUES(766317,1798142809040,2,1798152318830);
INSERT INTO "mcp_ancestry" VALUES(766224,1798142808800,2,1798152318830);
INSERT INTO "mcp_ancestry" VALUES(2523648,1798018896860,2,1798152318830);
INSERT INTO "mcp_ancestry" VALUES(2523585,1798018896570,2,1798152318830);
INSERT INTO "mcp_ancestry" VALUES(2523237,1798018894540,2,1798152318830);
INSERT INTO "mcp_ancestry" VALUES(1783194,1797275347910,2,1798152318830);
CREATE TABLE meta(key TEXT PRIMARY KEY, value INTEGER NOT NULL) WITHOUT ROWID;
INSERT INTO "meta" VALUES('hook_heard:claude-code',1798152318830);
INSERT INTO "meta" VALUES('risk_mark',22);
INSERT INTO "meta" VALUES('schema',2);
INSERT INTO "meta" VALUES('seq',22);
INSERT INTO "meta" VALUES('steps_mark',22);
INSERT INTO "meta" VALUES('steps_token',2393769342763425741);
CREATE TABLE prompt_reports(
  event INTEGER NOT NULL, channel TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(event, channel)) WITHOUT ROWID;
CREATE TABLE provenance(version INTEGER PRIMARY KEY, runs TEXT NOT NULL);
INSERT INTO "provenance" VALUES(1,'[[3,null,false]]');
INSERT INTO "provenance" VALUES(2,'[[1,16,true]]');
CREATE TABLE questions(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session INTEGER NOT NULL, episode INTEGER,
  question TEXT NOT NULL, options TEXT NOT NULL DEFAULT '[]', default_value TEXT, why TEXT,
  key TEXT, state TEXT NOT NULL, answer TEXT, option INTEGER, decision INTEGER,
  asked INTEGER NOT NULL, answered INTEGER, seq INTEGER NOT NULL);
CREATE TABLE request_calls(
           id TEXT PRIMARY KEY, session INTEGER NOT NULL, call TEXT, pid INTEGER, start INTEGER,
           open INTEGER NOT NULL DEFAULT 0, over INTEGER, stopped INTEGER NOT NULL DEFAULT 0,
           codex INTEGER NOT NULL DEFAULT 0, guessed INTEGER NOT NULL DEFAULT 0, why TEXT) WITHOUT ROWID;
CREATE TABLE reverts(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, change TEXT NOT NULL UNIQUE,
  target TEXT NOT NULL, digest TEXT NOT NULL, files TEXT NOT NULL, session INTEGER,
  episode INTEGER, result TEXT NOT NULL, at INTEGER NOT NULL, seq INTEGER NOT NULL);
CREATE TABLE risks(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session INTEGER, kind TEXT NOT NULL,
  severity TEXT NOT NULL, text TEXT NOT NULL, event INTEGER, approval TEXT, path TEXT,
  command TEXT, at INTEGER NOT NULL, seq INTEGER NOT NULL);
CREATE TABLE sent_texts(
  session INTEGER NOT NULL, text TEXT NOT NULL, event INTEGER NOT NULL, closed INTEGER,
  PRIMARY KEY(session, text, event)) WITHOUT ROWID;
CREATE TABLE session_channels(
  session INTEGER NOT NULL, channel TEXT NOT NULL, first_seq INTEGER NOT NULL,
  PRIMARY KEY(session, channel)) WITHOUT ROWID;
INSERT INTO "session_channels" VALUES(2,'hook',6);
CREATE TABLE sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, actor TEXT NOT NULL,
  tool TEXT NOT NULL, agent_session TEXT, number INTEGER NOT NULL,
  title TEXT NOT NULL, title_set INTEGER NOT NULL, model TEXT, tree TEXT NOT NULL, branch TEXT,
  state TEXT NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL, ended INTEGER,
  prompts INTEGER NOT NULL, edits INTEGER NOT NULL, commands INTEGER NOT NULL,
  failures INTEGER NOT NULL, checks TEXT NOT NULL, last_edit INTEGER NOT NULL,
  origin TEXT NOT NULL, control TEXT, process TEXT, run TEXT, usage TEXT,
  plan TEXT NOT NULL DEFAULT '[]', now TEXT, risk INTEGER NOT NULL DEFAULT 0,
  hooks_missing INTEGER NOT NULL DEFAULT 0, day INTEGER NOT NULL, seq INTEGER NOT NULL,
  link TEXT, subagent INTEGER NOT NULL DEFAULT 0);
INSERT INTO "sessions" VALUES(1,'6652b1cd5cee2ecc','person','person',NULL,1,'Your decisions',0,NULL,'',NULL,'idle',1798152318832,1798152318832,NULL,0,0,0,0,'[]',0,'person',NULL,NULL,NULL,NULL,'[]',NULL,0,0,20811,2,NULL,0);
INSERT INTO "sessions" VALUES(2,'6652b1cd5cee2ecc','claude-code','claude-code','s-old',2,'Fix the greeting',1,NULL,'','main','idle',1798152318803,1798152318830,NULL,1,1,1,0,'[{"command":"npm test","exitCode":0,"failed":false,"at":1798152318826,"event":18}]',16,'hook','observed',NULL,NULL,NULL,'[]',NULL,0,0,20811,22,NULL,0);
CREATE TABLE spool_files(name TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
INSERT INTO "spool_files" VALUES('0001798152318803-1225349-5460.json',1798152318803);
INSERT INTO "spool_files" VALUES('0001798152318810-1225352-da3c.json',1798152318810);
INSERT INTO "spool_files" VALUES('0001798152318815-1225354-1a07.json',1798152318815);
INSERT INTO "spool_files" VALUES('0001798152318821-1225358-49e5.json',1798152318821);
INSERT INTO "spool_files" VALUES('0001798152318826-1225360-3e69.json',1798152318826);
INSERT INTO "spool_files" VALUES('0001798152318830-1225362-13ce.json',1798152318830);
CREATE TABLE steps(
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, session INTEGER NOT NULL,
  episode INTEGER, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  text_code TEXT, provenance TEXT NOT NULL, source TEXT NOT NULL, kind_by TEXT NOT NULL,
  status TEXT, items TEXT NOT NULL DEFAULT '[]', events TEXT NOT NULL DEFAULT '[]',
  supersedes INTEGER, seq INTEGER NOT NULL);
INSERT INTO "steps" VALUES(1,'6652b1cd5cee2ecc',2,2,1798152318826,'verify','npm test passed','{"code":"steps.fact.passed","args":{"check":"npm test"},"text":"npm test passed"}','fact','event','lemon',NULL,'[]','[18]',NULL,20);
CREATE TABLE transcripts(
  path TEXT PRIMARY KEY, session INTEGER, tool TEXT NOT NULL, offset INTEGER NOT NULL,
  head TEXT, lines INTEGER NOT NULL, updated INTEGER NOT NULL,
  skipped INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE TABLE trees(
  workspace TEXT NOT NULL, path TEXT NOT NULL, gitdir TEXT, branch TEXT,
  PRIMARY KEY(workspace, path)) WITHOUT ROWID;
INSERT INTO "trees" VALUES('6652b1cd5cee2ecc','','/work/greeting/.git','main');
CREATE TABLE usage_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, session INTEGER NOT NULL,
  episode INTEGER, event INTEGER, at INTEGER NOT NULL, model TEXT, source TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0,
  reasoning INTEGER NOT NULL DEFAULT 0, cost_usd REAL, seq INTEGER NOT NULL,
  cache_write_5m INTEGER NOT NULL DEFAULT 0, cache_write_1h INTEGER NOT NULL DEFAULT 0);
CREATE TABLE usage_marks(
  session INTEGER NOT NULL, mark TEXT NOT NULL, value INTEGER NOT NULL,
  PRIMARY KEY(session, mark)) WITHOUT ROWID;
CREATE TABLE versions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, tree TEXT NOT NULL,
  path TEXT NOT NULL, seq INTEGER NOT NULL, event INTEGER, hash TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'baseline', missing INTEGER);
INSERT INTO "versions" VALUES(1,'6652b1cd5cee2ecc','','src/a.txt',15,NULL,'c07ffe993ca796a8fdb4f125d1a25174a15bb906f4c9b533c4adaecb800c31cb','baseline',0);
INSERT INTO "versions" VALUES(2,'6652b1cd5cee2ecc','','src/a.txt',16,16,'5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03','event',0);
CREATE TABLE workspaces(
  id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, name TEXT NOT NULL, seq INTEGER NOT NULL,
  next_episode INTEGER NOT NULL DEFAULT 1, next_decision INTEGER NOT NULL DEFAULT 1,
  next_run INTEGER NOT NULL DEFAULT 1);
INSERT INTO "workspaces" VALUES('6652b1cd5cee2ecc','/work/greeting','repo',1,3,2,1);
CREATE INDEX sessions_seq ON sessions(workspace, seq);
CREATE INDEX sessions_updated ON sessions(workspace, updated);
CREATE INDEX sessions_key ON sessions(actor, agent_session, workspace);
CREATE INDEX episodes_seq ON episodes(workspace, seq);
CREATE INDEX episodes_session ON episodes(session, started);
CREATE INDEX episodes_number ON episodes(workspace, number);
CREATE INDEX episodes_order ON episodes(session);
CREATE INDEX episodes_running ON episodes(session) WHERE state='running';
CREATE INDEX events_seq ON events(workspace, seq);
CREATE INDEX events_session ON events(session, seq);
CREATE INDEX events_time ON events(session, at);
CREATE INDEX events_episode ON events(episode, seq);
CREATE INDEX events_placed ON events(episode, at);
CREATE INDEX events_kind ON events(workspace, kind, at);
CREATE INDEX events_prompt ON events(session) WHERE kind='prompt';
CREATE INDEX events_prompts ON events(session, at) WHERE kind='prompt';
CREATE INDEX events_model ON events(session) WHERE kind='model';
CREATE INDEX calls_event ON calls(session, event);
CREATE INDEX versions_path ON versions(workspace, tree, path, id);
CREATE INDEX line_events_text ON line_events(workspace, path, text, event);
CREATE INDEX decisions_seq ON decisions(workspace, seq);
CREATE INDEX steps_seq ON steps(workspace, seq);
CREATE INDEX steps_session ON steps(session, id);
CREATE INDEX steps_episode ON steps(episode, session);
CREATE INDEX steps_placed ON steps(episode, at);
CREATE INDEX steps_text ON steps(session, text, episode);
CREATE INDEX approvals_seq ON approvals(workspace, seq);
CREATE INDEX approvals_state ON approvals(state, requested);
CREATE INDEX approvals_call ON approvals(session, call);
CREATE INDEX approval_rules_workspace ON approval_rules(workspace, seq);
CREATE INDEX questions_seq ON questions(workspace, seq);
CREATE INDEX transcripts_session ON transcripts(session);
CREATE INDEX usage_events_session ON usage_events(session, at);
CREATE INDEX usage_events_metric ON usage_events(session) WHERE source='otlp-metric';
CREATE INDEX usage_events_call
  ON usage_events(session, cache_read, input, cache_write, source);
CREATE INDEX risks_session ON risks(session, at);
CREATE INDEX controls_session ON controls(session, id);
CREATE INDEX coderuns_seq ON coderuns(workspace, seq);
CREATE INDEX versions_missing ON versions(seq) WHERE missing=1;
CREATE INDEX questions_pending ON questions(session) WHERE state='pending';
CREATE INDEX mcp_ancestry_process ON mcp_ancestry(pid, start, at);
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('sessions',2);
INSERT INTO "sqlite_sequence" VALUES('episodes',2);
INSERT INTO "sqlite_sequence" VALUES('decisions',1);
INSERT INTO "sqlite_sequence" VALUES('versions',2);
INSERT INTO "sqlite_sequence" VALUES('steps',1);
COMMIT;
