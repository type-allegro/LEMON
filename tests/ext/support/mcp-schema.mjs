// What a strict MCP client asks of a server, as Cursor does: the structured content of a result has
// to fit the output schema the server listed for its tool (docs/extension.md section 10.2). Cursor
// refuses the whole result otherwise (`MCP error -32602: Structured content does not match the
// tool's output schema`).
import assert from "node:assert/strict";

/** A small JSON Schema 2020-12 validator for the keywords the nine tools use (section 10.2). */
export function validate(schema, value, path = "$") {
  const errors = [];
  const fail = (text) => errors.push(`${path}: ${text}`);
  if (schema.anyOf) {
    if (!schema.anyOf.some((option) => validate(option, value, path).length === 0)) {
      fail("matches none of anyOf");
    }
    return errors;
  }
  const kinds = [].concat(schema.type ?? []);
  const kindOf = (v) =>
    v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v;
  const actual = kindOf(value);
  if (
    kinds.length &&
    !kinds.includes(actual) &&
    !(actual === "integer" && kinds.includes("number"))
  ) {
    fail(`is ${actual}, not ${kinds.join("|")}`);
    return errors;
  }
  if (schema.enum && !schema.enum.includes(value))
    fail(`${JSON.stringify(value)} is not in the enum`);
  if (typeof value === "string") {
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) fail("too short");
    if (schema.maxLength !== undefined && length > schema.maxLength) fail("too long");
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) fail("below the minimum");
    if (schema.maximum !== undefined && value > schema.maximum) fail("above the maximum");
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail("too few items");
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail("too many items");
    if (schema.items)
      value.forEach((item, i) => errors.push(...validate(schema.items, item, `${path}[${i}]`)));
  }
  if (actual === "object") {
    for (const key of schema.required ?? []) if (!(key in value)) fail(`"${key}" is required`);
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties?.[key])
        errors.push(...validate(schema.properties[key], item, `${path}.${key}`));
      else if (schema.additionalProperties === false) fail(`"${key}" is not allowed`);
    }
  }
  return errors;
}

/**
 * Checks each result of a server: `fits(tool, result)`. `request(method, params)` sends one JSON-RPC
 * request and resolves with its answer; the schemas are asked for once.
 */
export function strictClient(request) {
  let listed = null;
  return async (name, result) => {
    listed ??= request("tools/list").then(
      (answer) => new Map(answer.result.tools.map((tool) => [tool.name, tool.outputSchema])),
    );
    const schema = (await listed).get(name);
    if (!schema || result.isError) return;
    assert.ok(result.structuredContent, `${name} answered without its structured content`);
    assert.deepEqual(
      validate(schema, result.structuredContent),
      [],
      `the structured content of ${name} does not fit its output schema`,
    );
  };
}
