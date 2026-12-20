// Human-readable formatting for approval surfaces. The paused-execution
// payload is technical (tool addresses, JSON arguments, policy patterns), so
// this module turns those pieces into plain-language labels and summaries while
// the page keeps the raw JSON available behind a disclosure.

const ARGUMENTS_MARKER = "\n\nArguments:\n";
const APPROVAL_MESSAGE = /^Approve (.+?)\?(?: \(matched policy: (.+)\))?$/;
const TOOL_ADDRESS = /^(?:tools|executor)\.\S+$/;

const ACRONYMS: Record<string, string> = {
  api: "API",
  css: "CSS",
  html: "HTML",
  http: "HTTP",
  https: "HTTPS",
  id: "ID",
  json: "JSON",
  mcp: "MCP",
  oauth: "OAuth",
  sql: "SQL",
  uri: "URI",
  url: "URL",
};

export type JsonSchemaObject = Record<string, unknown>;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Turn an identifier (`policies.list`, `require_approval`, `createPullRequest`)
 * into a short sentence-case label. Schema titles are preferred over this when
 * a tool provides them.
 */
export const humanizeIdentifier = (value: string): string => {
  const words = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[._\-/:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (words.length === 0) return value;
  return words
    .split(" ")
    .map((word, index) => {
      const key = word.toLowerCase();
      const acronym = Object.hasOwn(ACRONYMS, key) ? ACRONYMS[key] : undefined;
      if (acronym) return acronym;
      return index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word.toLowerCase();
    })
    .join(" ");
};

export type ParsedApprovalMessage = {
  /** True when the message is the approval gate emitted by `enforceApproval`. */
  readonly isApproval: boolean;
  /** Tool address parsed out of the default "Approve <address>?" message. */
  readonly toolAddress: string | null;
  /** Policy pattern when the approval was triggered by a user policy. */
  readonly policyPattern: string | null;
  /** Human-facing message without the boilerplate or the JSON argument block. */
  readonly description: string | null;
};

export const parseApprovalMessage = (
  message: string,
  expectedToolAddress?: string | null,
): ParsedApprovalMessage => {
  const markerIndex = message.indexOf(ARGUMENTS_MARKER);
  const summary = (markerIndex === -1 ? message : message.slice(0, markerIndex)).trim();
  const match = APPROVAL_MESSAGE.exec(summary);
  if (match) {
    const toolAddress = match[1]?.trim() ?? "";
    const policyPattern = match[2]?.trim() ?? "";
    const matchesEnvelope =
      markerIndex !== -1 &&
      toolAddress.length > 0 &&
      (expectedToolAddress ? toolAddress === expectedToolAddress : TOOL_ADDRESS.test(toolAddress));
    if (matchesEnvelope) {
      return {
        isApproval: true,
        toolAddress,
        policyPattern: policyPattern.length > 0 ? policyPattern : null,
        description: null,
      };
    }
  }
  return {
    isApproval: markerIndex !== -1,
    toolAddress: null,
    policyPattern: null,
    description: summary.length > 0 ? summary : null,
  };
};

export type ToolAddressDisplay = {
  readonly integration: string | null;
  readonly connection: string | null;
  readonly tool: string;
};

/**
 * Split a tool address into its display parts. Static tools look like
 * `executor.<source>.<tool>`; dynamic tools look like
 * `tools.<integration>.<owner>.<connection>.<tool>`.
 */
export const parseToolAddressDisplay = (address: string): ToolAddressDisplay => {
  const segments = address.split(".");
  if (segments[0] === "tools" && segments.length >= 5) {
    return {
      integration: segments[1] ?? null,
      connection: segments[3] ?? null,
      tool: segments.slice(4).join("."),
    };
  }
  if (segments[0] === "executor" && segments.length >= 3) {
    return {
      integration: "executor",
      connection: segments[1] ?? null,
      tool: segments.slice(2).join("."),
    };
  }
  return { integration: null, connection: null, tool: address };
};

/** Human-facing tool name, e.g. "Policies list" for `coreTools.policies.list`. */
export const toolDisplayName = (address: string | null, schemaName?: string): string => {
  const tool = address
    ? parseToolAddressDisplay(address).tool
    : schemaName?.trim() || address || "";
  return tool.trim().length > 0 ? humanizeIdentifier(tool) : "Tool";
};

const resolveSchemaRef = (schema: JsonSchemaObject, root: JsonSchemaObject): JsonSchemaObject => {
  const ref = typeof schema.$ref === "string" ? schema.$ref : null;
  if (!ref) return schema;
  const match = /^#\/(\$defs|definitions)\/(.+)$/.exec(ref);
  if (!match) return schema;
  const defs = root[match[1] ?? ""];
  if (!isRecord(defs)) return schema;
  const resolved = defs[match[2] ?? ""];
  return isRecord(resolved) ? resolved : schema;
};

/** Look up the input-schema property describing one top-level argument. */
export const propertySchemaFor = (
  inputSchema: unknown,
  key: string,
  schemaDefinitions?: unknown,
): JsonSchemaObject | null => {
  if (!isRecord(inputSchema)) return null;
  const properties = inputSchema.properties;
  if (!isRecord(properties)) return null;
  const property = properties[key];
  if (!isRecord(property)) return null;
  if (!isRecord(schemaDefinitions)) return resolveSchemaRef(property, inputSchema);
  const inlineDefs = isRecord(inputSchema.$defs) ? inputSchema.$defs : {};
  const root = {
    ...inputSchema,
    $defs: { ...schemaDefinitions, ...inlineDefs },
  };
  return resolveSchemaRef(property, root);
};

type SchemaOption = {
  readonly value: string;
  readonly label: string;
};

const optionsFromArray = (value: unknown): readonly SchemaOption[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): SchemaOption[] => {
    if (!isRecord(item) || typeof item.const !== "string") return [];
    const title =
      typeof item.title === "string" && item.title.trim().length > 0 ? item.title.trim() : null;
    return [{ value: item.const, label: title ?? humanizeIdentifier(item.const) }];
  });
};

const schemaOptions = (schema: JsonSchemaObject | null): readonly SchemaOption[] => {
  if (!schema) return [];
  const fromUnion = [...optionsFromArray(schema.oneOf), ...optionsFromArray(schema.anyOf)];
  if (fromUnion.length > 0) return fromUnion;
  const values = schema.enum;
  if (!Array.isArray(values)) return [];
  const labels = Array.isArray(schema.enumNames) ? schema.enumNames : [];
  return values.flatMap((value, index): SchemaOption[] => {
    if (typeof value !== "string") return [];
    const rawLabel = labels[index];
    const label =
      typeof rawLabel === "string" && rawLabel.trim().length > 0
        ? rawLabel.trim()
        : humanizeIdentifier(value);
    return [{ value, label }];
  });
};

/** Friendly label for a value when the schema lists it as an option. */
export const enumValueLabel = (schema: JsonSchemaObject | null, value: string): string | null => {
  const option = schemaOptions(schema).find((candidate) => candidate.value === value);
  return option?.label ?? null;
};

export const argumentLabel = (key: string, schema: JsonSchemaObject | null): string => {
  const title = schema?.title;
  if (typeof title === "string" && title.trim().length > 0) return title.trim();
  return humanizeIdentifier(key);
};

export const argumentDescription = (schema: JsonSchemaObject | null): string | null => {
  const description = schema?.description;
  return typeof description === "string" && description.trim().length > 0
    ? description.trim()
    : null;
};

export const prettyJson = (value: unknown): string =>
  JSON.stringify(value, null, 2) ?? String(value);
