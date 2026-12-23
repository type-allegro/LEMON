import type {
  BridgeCall,
  CallOptions,
  ClientErrorData,
  ClientErrorKind,
  ClientMethods,
  HelloExtras,
  HostStatusExtras,
} from "./remote";
import type { RunMethods } from "./runtime";
/** The persisted domain is independent of React Flow's view state. */
export type NodeKind = "source" | "resolver" | "gallery" | "check" | "feature";
export type Kind = "decision" | "guard" | "assumption";
export type Origin = "direct" | "instruction" | "agent" | "confirmed";
export type Assertion = "groups" | "originals" | "collisions" | "preview" | "value";
export type Role = "implementation" | "regression" | "verification" | "coordinator" | "review";
export type Provider = "local" | "codex" | "claude";
export type PortType = "items" | "groups" | "issues" | "value";
export interface Position {
  id: string;
  x: number;
  y: number;
}
export interface Feature extends Position {
  title: string;
  detail: string;
  kind: NodeKind;
  folded: boolean;
}
export interface Edge {
  id: string;
  from: string;
  out: string;
  to: string;
  inlet: string;
}
export interface Entry {
  id: string;
  node: string;
  field: string;
  value: string;
  kind: Kind;
  origin: Origin;
  reason: string;
  supersedes: string | null;
}
export interface Item {
  id: string;
  source: string;
  bucket: string;
  key: string;
  variant: string;
}
export interface TestCase {
  id: string;
  node: string;
  title: string;
  inputs: string[];
  assertion: Assertion;
  field: string;
  expected: string;
}
export interface Labels {
  bucket: string;
  key: string;
  variant: string;
  originals: string;
  groups: string;
}
export interface Blueprint {
  schema: 1;
  id: string;
  name: string;
  goal: string;
  revision: number;
  labels: Labels;
  nodes: Feature[];
  edges: Edge[];
  items: Item[];
  records: Entry[];
  cases: TestCase[];
}
export type Edit =
  | { op: "project"; name: string; goal: string }
  | { op: "addNode"; node: Feature }
  | { op: "rename"; id: string; title: string; detail: string }
  | { op: "removeNode"; id: string }
  | { op: "move"; positions: Position[] }
  | { op: "fold"; ids: string[]; folded: boolean }
  | { op: "connect"; edge: Edge }
  | { op: "disconnect"; id: string }
  | { op: "setValue"; node: string; field: string; value: string; kind: Kind; reason: string }
  | { op: "putCase"; case: TestCase }
  | { op: "removeCase"; id: string }
  | { op: "putItem"; item: Item }
  | { op: "removeItem"; id: string };
export interface Proposal {
  node: string;
  field: string;
  value: string;
  reason: string;
}
export interface Group {
  inputs: string[];
  preview: string;
  collision: boolean;
}
export interface CheckResult {
  id: string;
  node: string;
  title: string;
  inputs: string[];
  expected: string;
  observed: string;
  passed: boolean;
}
export interface Evaluation {
  originals: number;
  groups: Group[];
  collisions: number;
  checks: CheckResult[];
  passed: number;
  code: string;
  testCode: string;
}
export interface Impact {
  proposal: Proposal;
  before: Evaluation;
  after: Evaluation;
  affected: string[];
  preserved: string[];
}
export interface Observation {
  id: string;
  node: string;
  author: string;
  message: string;
  fingerprint: string;
  caseId: string | null;
  expected: string | null;
  observed: string | null;
}
export interface Packet {
  role: Role;
  provider: Provider;
  focus: string;
  fingerprint: string;
  body: string;
  included: string[];
  excluded: Record<string, string>;
  bytes: number;
  sha256: string;
}
export interface Change {
  id: string;
  summary: string;
  via: string;
  at: number;
  revision: number;
  touched: string[];
  before: string;
  after: string;
}
export const freshId = (prefix: string) => prefix + "-" + crypto.randomUUID().replaceAll("-", "");
export function active(records: Entry[]): Entry[] {
  const obsolete = new Set(records.map((r) => r.supersedes).filter(Boolean));
  return records.filter((r) => !obsolete.has(r.id));
}
export function current(b: Blueprint, node: string, field: string) {
  return b.records.findLast((r) => r.node === node && r.field === field);
}
export function resolverFor(b: Blueprint, selection: string) {
  const linked = b.edges.flatMap((e) =>
    e.from === selection ? [e.to] : e.to === selection ? [e.from] : [],
  );
  const resolvers = b.nodes.filter((n) => n.kind === "resolver");
  return (
    resolvers.find((n) => n.id === selection) ??
    resolvers.find((n) => linked.includes(n.id)) ??
    resolvers[0]
  );
}
export interface CanvasController {
  fit(): void;
  zoomBy(factor: number): void;
  reveal(id: string): void;
  center(): { x: number; y: number };
}
export interface CanvasProps {
  blueprint: Blueprint;
  evaluation: Evaluation;
  selected: string[];
  compact: boolean;
  onSelect: (ids: string[]) => void;
  onEdit: (edit: Edit) => void;
  onIssue: (message: string) => void;
  onZoom: (zoom: number) => void;
  onInspect: (id: string) => void;
  onAdd: (position: { x: number; y: number }) => void;
}

/** Host protocol 1. See docs/protocol.md. */
export type ErrorKind =
  "invalid" | "not_found" | "stale" | "conflict" | "unsupported" | "damaged" | "internal";
export type Template = "blank" | "frame-lab" | "inventory";
export interface HostInfo {
  protocol: number;
  host: string;
  remote: boolean;
  os: string;
  version: string;
}
export interface ProjectSummary {
  id: string;
  name: string;
  revision: number;
  problem: string | null;
}
export interface ProjectState {
  blueprint: Blueprint;
  evaluation: Evaluation;
  fingerprint: string;
}
export type Written = ProjectState & { change: Change };
interface Write {
  project: string;
  base: number;
  change: string;
  focus?: string;
}
/** Method name to [params, result]. Run methods are defined in runtime.ts (docs/runtime.md). */
export interface HostMethods extends RunMethods, ClientMethods {
  hello: [Record<string, never>, HostInfo & HelloExtras];
  "host.status": [Record<string, never>, { activeRuns: number } & HostStatusExtras];
  "project.list": [Record<string, never>, { projects: ProjectSummary[] }];
  "project.create": [{ template: Template; name: string; goal: string }, ProjectState];
  "project.open": [{ project: string; focus?: string }, ProjectState];
  "project.edit": [Write & { edit: Edit; instruction: boolean }, Written];
  "project.propose": [{ project: string; focus: string }, { proposal: Proposal }];
  "project.impact": [{ project: string; proposal: Proposal }, Impact];
  "project.confirm": [Write & { proposal: Proposal }, Written];
  "project.revert": [Write & { target: string }, Written];
  "project.history": [{ project: string; limit: number; before?: string }, { changes: Change[] }];
  "project.change": [
    { project: string; id: string },
    { change: Change; before: Blueprint; after: Blueprint },
  ];
  "project.export": [{ project: string }, { json: string }];
  "context.preview": [
    {
      project: string;
      focus: string;
      role: Role;
      provider: Provider;
      proposal?: Proposal;
      excluded: string[];
      budget: number;
    },
    Packet,
  ];
}
export type Method = keyof HostMethods;
export interface HostClient {
  /** `options.host` picks a paired host (default: this computer's). See docs/remote.md. */
  call<M extends Method>(
    method: M,
    params: HostMethods[M][0],
    options?: CallOptions,
  ): Promise<HostMethods[M][1]>;
}
/** Rejections from HostClient.call are Errors carrying the error kind and, from the client, data. */
export type HostError = Error & { kind: ClientErrorKind; data?: ClientErrorData };
/**
 * The only object the preload script exposes to the renderer, as window.lemon.
 * `call` resolves with a BridgeReply for every answered or refused request.
 */
export interface Bridge {
  call: BridgeCall;
  /** osSandbox is false only when the OS refused the Chromium sandbox and the launcher said so. */
  info: { platform: string; version: string; osSandbox: boolean };
  windowAction(action: "minimize" | "maximize" | "close"): void;
}
