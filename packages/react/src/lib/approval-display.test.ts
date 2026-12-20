import { describe, expect, it } from "@effect/vitest";

import {
  argumentDescription,
  argumentLabel,
  enumValueLabel,
  humanizeIdentifier,
  parseApprovalMessage,
  parseToolAddressDisplay,
  prettyJson,
  propertySchemaFor,
  toolDisplayName,
} from "./approval-display";

describe("humanizeIdentifier", () => {
  it("turns dotted, snake_case and camelCase names into sentence-case labels", () => {
    expect(humanizeIdentifier("policies.list")).toBe("Policies list");
    expect(humanizeIdentifier("require_approval")).toBe("Require approval");
    expect(humanizeIdentifier("createPullRequest")).toBe("Create pull request");
    expect(humanizeIdentifier("user_id")).toBe("User ID");
  });

  it("keeps common acronyms readable", () => {
    expect(humanizeIdentifier("oauth")).toBe("OAuth");
    expect(humanizeIdentifier("mcp")).toBe("MCP");
    expect(humanizeIdentifier("read:tools")).toBe("Read tools");
  });

  it("does not treat inherited object properties as acronyms", () => {
    expect(humanizeIdentifier("constructor")).toBe("Constructor");
    expect(humanizeIdentifier("toString")).toBe("To string");
  });

  it("leaves an already human title alone", () => {
    expect(humanizeIdentifier("")).toBe("");
  });
});

describe("parseApprovalMessage", () => {
  it("recognizes a policy-gated approval message", () => {
    const parsed = parseApprovalMessage(
      'Approve executor.coreTools.policies.list? (matched policy: executor.coreTools.policies.list)\n\nArguments:\n{\n  "owner": "org"\n}',
    );
    expect(parsed.isApproval).toBe(true);
    expect(parsed.toolAddress).toBe("executor.coreTools.policies.list");
    expect(parsed.policyPattern).toBe("executor.coreTools.policies.list");
    expect(parsed.description).toBeNull();
  });

  it("recognizes an annotation-gated approval message without a policy", () => {
    const parsed = parseApprovalMessage(
      'Approve executor.coreTools.policies.create?\n\nArguments:\n{\n  "action": "block"\n}',
    );
    expect(parsed.isApproval).toBe(true);
    expect(parsed.toolAddress).toBe("executor.coreTools.policies.create");
    expect(parsed.policyPattern).toBeNull();
    expect(parsed.description).toBeNull();
  });

  it("keeps a custom approval description as the reason", () => {
    const parsed = parseApprovalMessage(
      'This action deletes the selected records.\n\nArguments:\n{\n  "id": 7\n}',
    );
    expect(parsed.isApproval).toBe(true);
    expect(parsed.toolAddress).toBeNull();
    expect(parsed.description).toBe("This action deletes the selected records.");
  });

  it("treats a tool-authored elicitation message as plain description", () => {
    const parsed = parseApprovalMessage("Which account should I use?");
    expect(parsed.isApproval).toBe(false);
    expect(parsed.toolAddress).toBeNull();
    expect(parsed.policyPattern).toBeNull();
    expect(parsed.description).toBe("Which account should I use?");
  });

  it("keeps a custom question that looks like the approval envelope", () => {
    const parsed = parseApprovalMessage(
      'Approve this deployment?\n\nArguments:\n{\n  "env": "prod"\n}',
      "tools.github.org.work.deploy",
    );
    expect(parsed.isApproval).toBe(true);
    expect(parsed.toolAddress).toBeNull();
    expect(parsed.policyPattern).toBeNull();
    expect(parsed.description).toBe("Approve this deployment?");
  });

  it("recognizes the envelope only when it names the expected tool address", () => {
    const message = 'Approve tools.github.org.work.deploy?\n\nArguments:\n{\n  "env": "prod"\n}';
    const matching = parseApprovalMessage(message, "tools.github.org.work.deploy");
    expect(matching.isApproval).toBe(true);
    expect(matching.toolAddress).toBe("tools.github.org.work.deploy");
    expect(matching.description).toBeNull();

    const other = parseApprovalMessage(message, "tools.github.org.work.other");
    expect(other.toolAddress).toBeNull();
    expect(other.description).toBe("Approve tools.github.org.work.deploy?");
  });

  it("keeps extra summary text after an envelope-looking first line", () => {
    const parsed = parseApprovalMessage(
      'Approve tools.github.org.work.deploy?\nThis will restart the production service.\n\nArguments:\n{\n  "env": "prod"\n}',
      "tools.github.org.work.deploy",
    );
    expect(parsed.isApproval).toBe(true);
    expect(parsed.toolAddress).toBeNull();
    expect(parsed.description).toBe(
      "Approve tools.github.org.work.deploy?\nThis will restart the production service.",
    );
  });
});

describe("parseToolAddressDisplay", () => {
  it("extracts the tool name from a static tool address", () => {
    expect(parseToolAddressDisplay("executor.coreTools.policies.list")).toEqual({
      integration: "executor",
      connection: "coreTools",
      tool: "policies.list",
    });
  });

  it("extracts the tool name from a dynamic tool address", () => {
    expect(parseToolAddressDisplay("tools.github.org.work.issues.create")).toEqual({
      integration: "github",
      connection: "work",
      tool: "issues.create",
    });
  });

  it("falls back to the whole address when it is unrecognized", () => {
    expect(parseToolAddressDisplay("custom-tool")).toEqual({
      integration: null,
      connection: null,
      tool: "custom-tool",
    });
  });
});

describe("toolDisplayName", () => {
  it("uses the address tool segment rather than the schema's source-prefixed name", () => {
    expect(toolDisplayName("executor.coreTools.policies.list", "coreTools.policies.list")).toBe(
      "Policies list",
    );
  });

  it("falls back to the schema name when no address is available", () => {
    expect(toolDisplayName(null, "list_issues")).toBe("List issues");
  });

  it("uses a neutral label when nothing is available", () => {
    expect(toolDisplayName(null)).toBe("Tool");
  });
});

describe("argument schema helpers", () => {
  const inputSchema = {
    type: "object",
    properties: {
      owner: {
        type: "string",
        title: "Who owns this policy",
        description: "The workspace or the signed-in user.",
      },
      action: {
        oneOf: [
          { const: "approve", title: "Always run" },
          { const: "require_approval", title: "Require approval" },
        ],
      },
      pattern: { type: "string", enum: ["*", "executor.*"], enumNames: ["Everything", "Executor"] },
    },
  };

  it("prefers a schema title and description for a field", () => {
    const schema = propertySchemaFor(inputSchema, "owner");
    expect(argumentLabel("owner", schema)).toBe("Who owns this policy");
    expect(argumentDescription(schema)).toBe("The workspace or the signed-in user.");
  });

  it("humanizes a field name when the schema has no title", () => {
    expect(argumentLabel("some_field", null)).toBe("Some field");
  });

  it("resolves option labels from oneOf and enum schemas", () => {
    const action = propertySchemaFor(inputSchema, "action");
    const pattern = propertySchemaFor(inputSchema, "pattern");
    expect(enumValueLabel(action, "require_approval")).toBe("Require approval");
    expect(enumValueLabel(pattern, "executor.*")).toBe("Executor");
    expect(enumValueLabel(action, "unknown")).toBeNull();
  });

  it("resolves local $defs refs", () => {
    const schema = propertySchemaFor(
      {
        type: "object",
        $defs: {
          Account: { type: "string", title: "Account", description: "Account to use." },
        },
        properties: {
          account: { $ref: "#/$defs/Account" },
        },
      },
      "account",
    );
    expect(argumentLabel("account", schema)).toBe("Account");
    expect(argumentDescription(schema)).toBe("Account to use.");
  });

  it("resolves definitions returned separately from the schema", () => {
    const schema = propertySchemaFor(
      {
        type: "object",
        properties: {
          state: { $ref: "#/$defs/IssueState" },
        },
      },
      "state",
      { IssueState: { type: "string", enum: ["open", "closed"] } },
    );
    expect(enumValueLabel(schema, "open")).toBe("Open");
  });

  it("prefers inline definitions over separate ones", () => {
    const schema = propertySchemaFor(
      {
        type: "object",
        $defs: {
          IssueState: { type: "string", enum: ["open"], title: "Inline state" },
        },
        properties: {
          state: { $ref: "#/$defs/IssueState" },
        },
      },
      "state",
      { IssueState: { type: "string", enum: ["closed"], title: "Shared state" } },
    );
    expect(argumentLabel("state", schema)).toBe("Inline state");
  });
});

describe("prettyJson", () => {
  it("formats arguments with indentation", () => {
    expect(prettyJson({ owner: "org", action: "block" })).toBe(
      '{\n  "owner": "org",\n  "action": "block"\n}',
    );
  });
});
