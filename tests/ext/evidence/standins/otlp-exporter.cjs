#!/usr/bin/env node
"use strict";
// The stand-in of Claude Code's OpenTelemetry exporter for the otlp scenario (docs/extension.md
// sections 0 and 21.3, B27). The stand-in claude runs it as a Bash step, so it sees the environment
// the host gave the driven session; a real Claude Code with CLAUDE_CODE_ENABLE_TELEMETRY=1 sends
// the same kinds of records on its own.
//
//   node otlp-exporter.cjs <summary.json> <lemon binary>
//
// - The receiver and the token come from OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS
//   of its own environment (section 21.3, "Who sends"). When the session has none, it says so in
//   the summary and takes the path section 21.3 gives any other instrumented agent:
//   `lemon otlp-env --json`.
// - The session is the --session-id of the claude process it runs under (Claude Code puts its own
//   session ID in session.id).
// - It sends: a log batch (user_prompt, api_request, tool_decision, tool_result), the same
//   api_request again (counted once by request ID), a token.usage metric (ignored while logs
//   arrive), a span, one batch without the token (401) and one gzip body (415).
// The summary holds the HTTP statuses, the counts sent and which variables were present by name.
// It never writes the token anywhere.
const fs = require("node:fs");
const http = require("node:http");
const zlib = require("node:zlib");
const { execFileSync } = require("node:child_process");

const [summaryFile, lemonBin] = process.argv.slice(2);
const NAMES = [
  "CLAUDE_CODE_ENABLE_TELEMETRY",
  "OTEL_LOGS_EXPORTER",
  "OTEL_METRICS_EXPORTER",
  "OTEL_EXPORTER_OTLP_PROTOCOL",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_LOGS_EXPORT_INTERVAL",
];

/** The --session-id of the nearest ancestor that has one (Linux /proc). */
function sessionId() {
  let pid = process.ppid;
  for (let hop = 0; hop < 8 && pid > 1; hop += 1) {
    try {
      const argv = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      const at = argv.indexOf("--session-id");
      if (at >= 0 && argv[at + 1]) return argv[at + 1];
      const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
      pid = Number(/PPid:\s+(\d+)/.exec(status)?.[1] ?? 0);
    } catch {
      return null;
    }
  }
  return null;
}

function headersOf(text) {
  const headers = {};
  for (const pair of (text ?? "").split(",")) {
    const at = pair.indexOf("=");
    if (at > 0)
      headers[decodeURIComponent(pair.slice(0, at).trim())] = decodeURIComponent(
        pair.slice(at + 1).trim(),
      );
  }
  return headers;
}

function post(endpoint, path, body, headers) {
  const url = new URL(path, endpoint.endsWith("/") ? endpoint : endpoint + "/");
  const data = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": data.length, ...headers },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", (error) => resolve(`error ${error.code ?? error.message}`));
    req.end(data);
  });
}

const str = (key, value) => ({ key, value: { stringValue: String(value) } });
const int = (key, value) => ({ key, value: { intValue: String(value) } });
const dbl = (key, value) => ({ key, value: { doubleValue: value } });

async function main() {
  const present = NAMES.filter((name) => process.env[name] !== undefined);
  let endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  let headers = headersOf(process.env.OTEL_EXPORTER_OTLP_HEADERS);
  let via = "the session's environment";
  if (!endpoint || !headers.Authorization) {
    via = "lemon otlp-env";
    const vars = JSON.parse(
      execFileSync(lemonBin, ["otlp-env", "--json"], { encoding: "utf8" }),
    ).variables;
    endpoint = vars.OTEL_EXPORTER_OTLP_ENDPOINT;
    headers = headersOf(vars.OTEL_EXPORTER_OTLP_HEADERS);
  }
  const session = sessionId();
  const now = BigInt(Date.now()) * 1_000_000n;
  const nano = (ms) => String(now + BigInt(ms) * 1_000_000n);
  const resource = {
    attributes: [
      str("service.name", "claude-code"),
      str("service.version", "stand-in"),
      str("session.id", session),
    ],
  };
  const request = {
    model: "claude-haiku-5-5",
    input: 1200,
    output: 300,
    cacheRead: 5000,
    cacheWrite: 100,
    cost: 0.0042,
    id: "req_evidence_otlp_1",
  };
  const record = (ms, name, attributes) => ({
    timeUnixNano: nano(ms),
    body: { stringValue: name },
    attributes: [
      str("event.name", name.replace(/^claude_code\./, "")),
      str("session.id", session),
      ...attributes,
    ],
  });
  const apiRequest = record(20, "claude_code.api_request", [
    str("model", request.model),
    int("input_tokens", request.input),
    int("output_tokens", request.output),
    int("cache_read_tokens", request.cacheRead),
    int("cache_creation_tokens", request.cacheWrite),
    dbl("cost_usd", request.cost),
    str("request_id", request.id),
    int("duration_ms", 1840),
  ]);
  const logs = {
    resourceLogs: [
      {
        resource,
        scopeLogs: [
          {
            scope: { name: "com.anthropic.claude_code.events" },
            logRecords: [
              record(0, "claude_code.user_prompt", [
                int("prompt_length", 61),
                str("prompt", "<REDACTED>"),
              ]),
              apiRequest,
              record(40, "claude_code.tool_decision", [
                str("tool_name", "Bash"),
                str("decision", "accept"),
                str("source", "config"),
                str("tool_use_id", "toolu_evidence_otlp_1"),
              ]),
              record(60, "claude_code.tool_result", [
                str("tool_name", "Bash"),
                str("success", "true"),
                int("duration_ms", 35),
                str("tool_use_id", "toolu_evidence_otlp_1"),
              ]),
            ],
          },
        ],
      },
    ],
  };
  const again = {
    resourceLogs: [
      {
        resource,
        scopeLogs: [
          { scope: { name: "com.anthropic.claude_code.events" }, logRecords: [apiRequest] },
        ],
      },
    ],
  };
  const metrics = {
    resourceMetrics: [
      {
        resource,
        scopeMetrics: [
          {
            scope: { name: "com.anthropic.claude_code" },
            metrics: [
              {
                name: "claude_code.token.usage",
                unit: "tokens",
                sum: {
                  aggregationTemporality: 2,
                  isMonotonic: true,
                  dataPoints: [
                    {
                      asInt: "999",
                      timeUnixNano: nano(80),
                      attributes: [
                        str("type", "input"),
                        str("model", request.model),
                        str("session.id", session),
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  };
  const traces = {
    resourceSpans: [
      {
        resource,
        scopeSpans: [
          {
            scope: { name: "com.anthropic.claude_code" },
            spans: [
              {
                traceId: "5b8efff798038103d269b633813fc60c",
                spanId: "eee19b7ec3c1b174",
                name: "claude_code.tool.Bash",
                kind: 1,
                startTimeUnixNano: nano(40),
                endTimeUnixNano: nano(75),
                attributes: [str("session.id", session), str("tool_name", "Bash")],
                status: { code: 1 },
              },
            ],
          },
        ],
      },
    ],
  };
  const statuses = {
    logs: await post(endpoint, "v1/logs", logs, headers),
    logsAgain: await post(endpoint, "v1/logs", again, headers),
    metrics: await post(endpoint, "v1/metrics", metrics, headers),
    traces: await post(endpoint, "v1/traces", traces, headers),
    withoutToken: await post(endpoint, "v1/logs", again, {}),
    gzip: await post(endpoint, "v1/logs", zlib.gzipSync(Buffer.from(JSON.stringify(again))), {
      ...headers,
      "Content-Encoding": "gzip",
    }),
  };
  const summary = {
    present,
    via,
    session,
    port: Number(new URL(endpoint).port),
    request,
    metricInput: 999,
    statuses,
  };
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2));
  process.stdout.write(
    `telemetry sent through ${via}: ${Object.entries(statuses)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}\n`,
  );
}

main().catch((error) => {
  fs.writeFileSync(
    summaryFile,
    JSON.stringify({ error: String(error && error.message ? error.message : error) }),
  );
  process.stdout.write(`the exporter failed: ${error && error.message ? error.message : error}\n`);
  process.exitCode = 1;
});
