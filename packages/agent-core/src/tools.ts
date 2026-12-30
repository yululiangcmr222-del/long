import { tryTranslate } from './translation.ts';
import { errorMessage } from '@long/ai';
import type { JsonObject, Message, ToolCall, ToolMessage, ToolSpec } from '@long/ai';

/** Runtime information handed to a tool implementation. */
export interface ToolContext {
  /** Id of the tool call being executed. */
  readonly toolCallId: string;
  /** Host translator, evaluated in the current execution context. */
  readonly translate?: (key: string, options?: Record<string, unknown>) => string;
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
  /** Host-owned declaration: safe to execute while verifying an unknown outcome. */
  readOnly?: boolean;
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

export class ToolInputError extends Error {
  readonly key: string;
  readonly options: Record<string, string | number>;
  constructor(message: string, key: string, options: Record<string, string | number> = {}) {
    super(message);
    this.key = key;
    this.options = options;
  }
}

export interface ToolResult {
  call: ToolCall;
  content: string;
  modelContent?: string;
  diagnostic?: NonNullable<ToolMessage['diagnostic']>;
  failure?: NonNullable<ToolMessage['failure']>;
  outputPreview?: NonNullable<ToolMessage['outputPreview']>;
  displayContent?: string;
  outcomeUnknown?: boolean;
  isError: boolean;
  durationMs: number;
}

export interface ValidationIssue {
  /** JSON pointer-like path, e.g. `query.limit`. */
  path: string;
  message: string;
  errorKey?: string;
  errorOptions?: Record<string, unknown>;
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
    issues.push({ path: location, message: `must be one of ${JSON.stringify(schema['enum'])}`, errorKey: 'feedback.validationEnum', errorOptions: { path: location, values: JSON.stringify(schema['enum']) } });
    return;
  }

  if ('const' in schema && !jsonEqual(schema['const'], value)) {
    issues.push({ path: location, message: `must equal ${JSON.stringify(schema['const'])}`, errorKey: 'feedback.validationConst', errorOptions: { path: location, value: JSON.stringify(schema['const']) } });
    return;
  }

  const type = schema['type'];
  if (typeof type === 'string' || Array.isArray(type)) {
    const allowed = Array.isArray(type) ? type.filter((entry): entry is string => typeof entry === 'string') : [type];
    if (allowed.length > 0 && !allowed.some((candidate) => matchesType(candidate, value))) {
      issues.push({ path: location, message: `must be ${allowed.join(' or ')}, received ${describeType(value)}`, errorKey: 'feedback.validationType', errorOptions: { path: location, allowed: allowed.join(' / '), received: describeType(value) } });
      return;
    }
  }

  if (typeof value === 'number') {
    const minimum = schema['minimum'];
    if (typeof minimum === 'number' && value < minimum) {
      issues.push({ path: location, message: `must be >= ${minimum}`, errorKey: 'feedback.validationMinimum', errorOptions: { path: location, limit: minimum } });
    }
    const maximum = schema['maximum'];
    if (typeof maximum === 'number' && value > maximum) {
      issues.push({ path: location, message: `must be <= ${maximum}`, errorKey: 'feedback.validationMaximum', errorOptions: { path: location, limit: maximum } });
    }
  }

  if (typeof value === 'string') {
    const minLength = schema['minLength'];
    if (typeof minLength === 'number' && value.length < minLength) {
      issues.push({ path: location, message: `must be at least ${minLength} characters`, errorKey: 'feedback.validationMinLength', errorOptions: { path: location, limit: minLength } });
    }
    const maxLength = schema['maxLength'];
    if (typeof maxLength === 'number' && value.length > maxLength) {
      issues.push({ path: location, message: `must be at most ${maxLength} characters`, errorKey: 'feedback.validationMaxLength', errorOptions: { path: location, limit: maxLength } });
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
        issues.push({ path: joinPath(path, name), message: 'is required', errorKey: 'feedback.validationRequired', errorOptions: { path: joinPath(path, name) } });
      }
    }

    const additional = schema['additionalProperties'];
    for (const [name, entry] of Object.entries(value)) {
      const propertySchema = properties[name];
      if (isJsonObject(propertySchema)) {
        validateNode(propertySchema, entry, joinPath(path, name), issues);
      } else if (additional === false) {
        issues.push({ path: joinPath(path, name), message: 'is not an allowed property', errorKey: 'feedback.validationAdditional', errorOptions: { path: joinPath(path, name) } });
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
      content: this.truncate(content, context.translate),
      isError,
      durationMs: Date.now() - startedAt,
    });

    const failure = (content: string, key: string, options: Record<string, unknown> = {}): ToolResult => finish(tryTranslate(context.translate, key, options) ?? content, true);
    if (context.signal?.aborted) return failure('Not executed: the run was aborted.', 'feedback.notExecuted');

    // JSON parser errors can contain HTTP credentials, even without an argument preview.
    if (call.name === 'http_request' && (call.argumentDiagnostic?.errorKey === 'feedback.argumentJson' ||
        (!call.argumentDiagnostic && call.argumentError !== undefined))) {
      return failure('The http_request arguments are not valid JSON. The request was not sent.', 'feedback.httpInvalidJson');
    }
    if (call.argumentDiagnostic) return failure(call.argumentError ?? '', call.argumentDiagnostic.errorKey, call.argumentDiagnostic.errorOptions);
    const tool = this.tools.get(call.name);
    if (tool === undefined) {
      const available = this.names();
      return failure(
        `Unknown tool "${call.name}". Available tools: ${available.length > 0 ? available.join(', ') : '(none)'}.`,
        'feedback.unknownTool', { tool: call.name, available: available.join(', ') },
      );
    }

    if (call.argumentError !== undefined) return failure(`Invalid arguments: ${call.argumentError}`, 'feedback.argumentParse', { reason: call.argumentError });

    const issues = validateToolArguments(tool.parameters, call.arguments);
    if (issues.length > 0) {
      // Schema issue paths can contain request-supplied keys, including header names.
      if (call.name === 'http_request') {
        return failure('The http_request arguments do not match the tool schema. The request was not sent.', 'feedback.httpInvalidArguments');
      }
      return failure(`Invalid arguments for tool "${call.name}": ${formatIssues(issues)}.`, 'feedback.invalidArguments', { tool: call.name, issues: issues.slice(0, 20).map(issue => (issue.errorKey && tryTranslate(context.translate, issue.errorKey, issue.errorOptions)) || `${issue.path} ${issue.message}`).join('; ') + (issues.length > 20 ? '; …' : '') });
    }

    let value: unknown;
    try {
      value = await tool.execute(call.arguments, context);
    } catch (error) {
      const reason = (error instanceof ToolInputError && tryTranslate(context.translate, error.key, error.options)) || errorMessage(error);
      return finish(tryTranslate(context.translate, 'feedback.toolFailed', { tool: call.name, reason }) ?? `Tool "${call.name}" failed: ${reason}`, true);
    }
    let content: string;
    let serializationFailed = false;
    try { content = renderToolResult(value); }
    catch {
      serializationFailed = true;
      content = 'Tool execution completed, but its result could not be serialized. Do not repeat the operation solely because its output is unavailable.';
    }
    const result = finish(content, false);
    if (serializationFailed && context.translate) result.content = this.truncate(tryTranslate(context.translate, 'feedback.serializationFailed') ?? content, context.translate);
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

  private truncate(content: string, translate?: ToolContext['translate']): string {
    if (content.length <= this.maxResultChars) return content;
    const head = Math.ceil(this.maxResultChars / 2);
    const tail = this.maxResultChars - head;
    const marker = tryTranslate(translate, 'feedback.outputOmitted', { count: content.length - this.maxResultChars }) ?? `[truncated: ${content.length - this.maxResultChars} characters omitted]`;
    return `${content.slice(0, head)}\n${marker}\n${content.slice(content.length - tail)}`;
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
