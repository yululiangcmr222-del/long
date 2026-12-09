import { errorMessage } from '@long/ai';
import type { JsonObject, Message, ToolCall, ToolSpec } from '@long/ai';

/** Runtime information handed to a tool implementation. */
export interface ToolContext {
  /** Id of the tool call being executed. */
  readonly toolCallId: string;
  /** Aborted when the run is aborted or the per-tool timeout fires. */
  readonly signal: AbortSignal;
  /** Conversation history as of this tool batch (read-only snapshot). */
  readonly messages: readonly Message[];
}

/**
 * A tool the model may call.
 *
 * `parameters` is a JSON Schema object; the supported subset is documented on
 * `validateToolArguments`. `execute` may be sync or async; a thrown error is
 * turned into an error tool result instead of failing the run.
 */
export interface ToolDefinition<A extends JsonObject = JsonObject> {
  name: string;
  description: string;
  /** Host-side guidance included only when this tool is exposed; not part of its API schema. */
  promptGuidelines?: readonly string[];
  parameters: JsonObject;
  execute(args: A, context: ToolContext): unknown | Promise<unknown>;
  /** Optional compact model view; structured content remains available to the UI. */
  renderForModel?(value: unknown, maxChars: number): string;
  /** True when execution ended without proof that side effects stopped. */
  outcomeUnknown?(value: unknown): boolean;
  /**
   * True when a returned value represents a failed execution.
   *
   * Tools that report failure in their return value (instead of throwing) can
   * implement this so the loop sees `isError: true` while keeping the full
   * structured result. Throwing still works as before and needs no hook.
   */
  isError?(value: unknown): boolean;
}

/** Declare a tool with inferred argument types. */
export function defineTool<A extends JsonObject = JsonObject>(definition: ToolDefinition<A>): ToolDefinition<A> {
  return definition;
}

export interface ToolResult {
  call: ToolCall;
  content: string;
  modelContent?: string;
  outcomeUnknown?: boolean;
  isError: boolean;
  durationMs: number;
}

export interface ValidationIssue {
  /** JSON pointer-like path, e.g. `query.limit`. */
  path: string;
  message: string;
}

const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Validate arguments against the supported JSON Schema subset.
 *
 * Supported keywords: `type` (string or array of strings), `properties`,
 * `required`, `additionalProperties` (false or a schema), `items`, `enum`,
 * `const`, `minimum`, `maximum`, `minLength`, `maxLength`. Unknown keywords are
 * ignored, so schemas can carry annotations the harness does not enforce.
 */
export function validateToolArguments(schema: JsonObject, value: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  validateNode(schema, value, '', issues);
  return issues;
}

function validateNode(schema: JsonObject, value: unknown, path: string, issues: ValidationIssue[]): void {
  const location = path === '' ? '(root)' : path;

  if (Array.isArray(schema['enum']) && !schema['enum'].some((candidate) => jsonEqual(candidate, value))) {
    issues.push({ path: location, message: `must be one of ${JSON.stringify(schema['enum'])}` });
    return;
  }

  if ('const' in schema && !jsonEqual(schema['const'], value)) {
    issues.push({ path: location, message: `must equal ${JSON.stringify(schema['const'])}` });
    return;
  }

  const type = schema['type'];
  if (typeof type === 'string' || Array.isArray(type)) {
    const allowed = Array.isArray(type) ? type.filter((entry): entry is string => typeof entry === 'string') : [type];
    if (allowed.length > 0 && !allowed.some((candidate) => matchesType(candidate, value))) {
      issues.push({ path: location, message: `must be ${allowed.join(' or ')}, received ${describeType(value)}` });
      return;
    }
  }

  if (typeof value === 'number') {
    const minimum = schema['minimum'];
    if (typeof minimum === 'number' && value < minimum) {
      issues.push({ path: location, message: `must be >= ${minimum}` });
    }
    const maximum = schema['maximum'];
    if (typeof maximum === 'number' && value > maximum) {
      issues.push({ path: location, message: `must be <= ${maximum}` });
    }
  }

  if (typeof value === 'string') {
    const minLength = schema['minLength'];
    if (typeof minLength === 'number' && value.length < minLength) {
      issues.push({ path: location, message: `must be at least ${minLength} characters` });
    }
    const maxLength = schema['maxLength'];
    if (typeof maxLength === 'number' && value.length > maxLength) {
      issues.push({ path: location, message: `must be at most ${maxLength} characters` });
    }
  }

  if (Array.isArray(value)) {
    const items = schema['items'];
    if (isJsonObject(items)) {
      value.forEach((entry, index) => {
        validateNode(items, entry, `${path}[${index}]`, issues);
      });
    }
    return;
  }

  if (isJsonObject(value)) {
    const properties = isJsonObject(schema['properties']) ? schema['properties'] : {};
    const required = Array.isArray(schema['required'])
      ? schema['required'].filter((entry): entry is string => typeof entry === 'string')
      : [];

    for (const name of required) {
      if (!(name in value)) {
        issues.push({ path: joinPath(path, name), message: 'is required' });
      }
    }

    const additional = schema['additionalProperties'];
    for (const [name, entry] of Object.entries(value)) {
      const propertySchema = properties[name];
      if (isJsonObject(propertySchema)) {
        validateNode(propertySchema, entry, joinPath(path, name), issues);
      } else if (additional === false) {
        issues.push({ path: joinPath(path, name), message: 'is not an allowed property' });
      } else if (isJsonObject(additional)) {
        validateNode(additional, entry, joinPath(path, name), issues);
      }
    }
  }
}

function joinPath(path: string, name: string): string {
  return path === '' ? name : `${path}.${name}`;
}

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case 'object':
      return isJsonObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      // Unknown/absent type: treat as "any" rather than failing the call.
      return true;
  }
}

function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((entry, index) => jsonEqual(entry, b[index]));
  }
  if (typeof a === 'object') {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const leftKeys = Object.keys(left);
    if (leftKeys.length !== Object.keys(right).length) return false;
    return leftKeys.every((key) => key in right && jsonEqual(left[key], right[key]));
  }
  return false;
}

export interface ToolRegistryOptions {
  /** Truncate tool output beyond this many characters (default 100_000). */
  maxResultChars?: number;
}

/**
 * Name -> tool lookup plus the execution boundary: unknown tools, invalid
 * arguments and thrown errors all become error results with a readable message,
 * so a faulty tool can never break the agent loop.
 */
export class ToolRegistry {
  // "any" here is deliberate: concrete tools declare narrower argument types
  // than JsonObject, and the registry only forwards validated objects to them.
  private readonly tools = new Map<string, ToolDefinition<any>>();
  private readonly maxResultChars: number;

  constructor(tools: readonly ToolDefinition<any>[] = [], options: ToolRegistryOptions = {}) {
    this.maxResultChars = options.maxResultChars ?? 100_000;
    for (const tool of tools) this.register(tool);
  }

  register(tool: ToolDefinition<any>): void {
    if (!TOOL_NAME_PATTERN.test(tool.name)) {
      throw new Error(
        `Invalid tool name "${tool.name}": use 1-64 characters matching ${TOOL_NAME_PATTERN.source}.`,
      );
    }
    if (this.tools.has(tool.name)) throw new Error(`Duplicate tool name "${tool.name}".`);
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolDefinition<any> | undefined {
    return this.tools.get(name);
  }

  get size(): number {
    return this.tools.size;
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  /** Tool descriptions in the shape providers expect. */
  specs(): ToolSpec[] {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }

  async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const startedAt = Date.now();
    const finish = (content: string, isError: boolean): ToolResult => ({
      call,
      content: this.truncate(content),
      isError,
      durationMs: Date.now() - startedAt,
    });

    if (context.signal?.aborted) return finish('Not executed: the run was aborted.', true);

    const tool = this.tools.get(call.name);
    if (tool === undefined) {
      const available = this.names();
      return finish(
        `Unknown tool "${call.name}". Available tools: ${available.length > 0 ? available.join(', ') : '(none)'}.`,
        true,
      );
    }

    if (call.argumentError !== undefined) return finish(`Invalid arguments: ${call.argumentError}`, true);

    const issues = validateToolArguments(tool.parameters, call.arguments);
    if (issues.length > 0) {
      return finish(`Invalid arguments for tool "${call.name}": ${formatIssues(issues)}.`, true);
    }

    let value: unknown;
    try {
      value = await tool.execute(call.arguments, context);
    } catch (error) {
      return finish(`Tool "${call.name}" failed: ${errorMessage(error)}`, true);
    }
    let content: string;
    try { content = renderToolResult(value); }
    catch { content = 'Tool execution completed, but its result could not be serialized. Do not repeat the operation solely because its output is unavailable.'; }
    const result = finish(content, false);
    try { if (tool.outcomeUnknown?.(value)) result.outcomeUnknown = true; }
    catch { result.outcomeUnknown = true; }
    if (result.outcomeUnknown) result.isError = true;
    // A tool may signal failure through its returned value instead of throwing.
    // Honour that without discarding the structured result.
    try { if (tool.isError?.(value)) result.isError = true; }
    catch { result.isError = true; }
    if (tool.renderForModel) {
      try { result.modelContent = this.truncate(tool.renderForModel(value, this.maxResultChars)); }
      catch { /* Preserve the execution result when optional model formatting fails. */ }
    }
    return result;
  }

  private truncate(content: string): string {
    if (content.length <= this.maxResultChars) return content;
    const head = Math.ceil(this.maxResultChars / 2);
    const tail = this.maxResultChars - head;
    return `${content.slice(0, head)}\n[truncated: ${content.length - this.maxResultChars} characters omitted]\n${content.slice(content.length - tail)}`;
  }
}

export function formatIssues(issues: readonly ValidationIssue[]): string {
  return issues.map((issue) => `${issue.path} ${issue.message}`).join('; ');
}

/** Render any tool return value as the text that goes back to the model. */
export function renderToolResult(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Type guard used by callers that accept "tools or a registry". */
export function isToolRegistry(value: unknown): value is ToolRegistry {
  return value instanceof ToolRegistry;
}
