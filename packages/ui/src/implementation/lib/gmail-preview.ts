export interface GmailAttachmentPreview {
  readonly name: string;
  readonly size?: number | undefined;
  readonly type?: string | undefined;
  readonly inline: boolean;
}
export interface GmailMessagePreview {
  readonly kind: "message";
  readonly action: GmailAction;
  readonly reply: boolean;
  readonly source: "raw" | "fields";
  readonly account?: string | undefined;
  readonly threadId?: string | undefined;
  readonly draftId?: string | undefined;
  readonly from?: string | undefined;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject?: string | undefined;
  readonly body?: string | undefined;
  readonly bodyFormat: "plain" | "html";
  readonly toInherited: boolean;
  readonly subjectInherited: boolean;
  readonly replyAll: boolean;
  readonly attachments: readonly GmailAttachmentPreview[];
  readonly warnings: readonly string[];
  readonly truncated: boolean;
}
export interface GmailUnrecognizedPreview {
  readonly kind: "unrecognized";
  readonly action: GmailAction;
  readonly warnings: readonly string[];
}
export type GmailPreview = GmailMessagePreview | GmailUnrecognizedPreview;
export type GmailAction = "send" | "draft" | "update-draft";
export interface GmailPreviewRequest {
  readonly tool: string;
  readonly app?: string | undefined;
  readonly appName?: string | undefined;
  readonly input: unknown;
}

const rawLimit = 36_000_000;
const bodyLimit = 20_000;
const headerBlockLimit = 16_384;
const headerValueLimit = 2_000;
const headerRepeatLimit = 32;
const partsLimit = 200;
const depthLimit = 10;

type Operation = "send" | "draft" | "update-draft" | "raw-send" | "raw-draft" | "raw-update";
type Params = Readonly<Record<string, string>>;
type Headers = ReadonlyArray<readonly [string, string]>;
interface Part {
  readonly type: string;
  readonly params: Params;
  readonly disposition: string;
  readonly dispositionParams: Params;
  readonly encoding: string;
  readonly body: string;
}
interface Collected {
  readonly plain: string[];
  readonly html: string[];
  readonly attachments: GmailAttachmentPreview[];
  readonly warnings: string[];
  count: number;
}

const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/gu, "");
const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const actionOf = (operation: Operation): GmailAction =>
  operation === "draft" || operation === "raw-draft"
    ? "draft"
    : operation === "update-draft" || operation === "raw-update"
      ? "update-draft"
      : "send";

const operation = (request: GmailPreviewRequest): Operation | undefined => {
  const key = compact(request.tool);
  const gmail =
    key.includes("gmail") ||
    [request.app, request.appName].some(
      (value) => value !== undefined && compact(value).includes("gmail"),
    );
  if (!gmail) return undefined;
  if (key.endsWith("usersmessagessend")) return "raw-send";
  if (key.endsWith("usersdraftscreate")) return "raw-draft";
  if (key.endsWith("usersdraftsupdate")) return "raw-update";
  if (key === "send" || key.endsWith("gmailsend")) return "send";
  if (key === "draft" || key.endsWith("gmaildraft")) return "draft";
  if (key === "updatedraft" || key.endsWith("gmailupdatedraft")) return "update-draft";
  return undefined;
};

const unrecognized = (
  operation: Operation,
  warnings: readonly string[],
): GmailUnrecognizedPreview => ({
  kind: "unrecognized",
  action: actionOf(operation),
  warnings,
});

const toBytes = (value: string): Uint8Array => {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i);
  return bytes;
};
const fromBytes = (bytes: Uint8Array): string => {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192)
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return chunks.join("");
};
interface Decoded {
  readonly bytes: Uint8Array | undefined;
  readonly ignored: number;
}
interface Printed {
  readonly bytes: Uint8Array;
  readonly ignored: number;
}
const characters = (count: number) => `${count} character${count === 1 ? "" : "s"}`;
const decodeBase64 = (value: string): Decoded => {
  const clean = value.replace(/\s+/gu, "");
  const kept = clean.replace(/[^A-Za-z0-9+/_=-]/gu, "");
  let ignored = clean.length - kept.length;
  let core =
    kept.includes("-") || kept.includes("_") ? kept.replace(/-/gu, "+").replace(/_/gu, "/") : kept;
  const padding = core.length - core.replace(/=/gu, "").length;
  ignored += padding - (core.match(/=*$/u)?.[0].length ?? 0);
  core = core.replace(/=/gu, "");
  if (core.length % 4 === 1) {
    core = core.slice(0, -1);
    ignored++;
  }
  try {
    return {
      bytes: toBytes(atob(core + "=".repeat((4 - (core.length % 4)) % 4))),
      ignored,
    };
  } catch {
    return { bytes: undefined, ignored };
  }
};
const decodeQuotedPrintable = (value: string): Printed => {
  const bytes: number[] = [];
  let ignored = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== "=") {
      bytes.push(value.charCodeAt(i));
      continue;
    }
    if (value[i + 1] === "\n") {
      i++;
      continue;
    }
    const hex = value.slice(i + 1, i + 3);
    if (/^[0-9a-f]{2}$/iu.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
      continue;
    }
    ignored++;
    bytes.push(61);
  }
  return { bytes: Uint8Array.from(bytes), ignored };
};
const charsetOf = (charset: string): string | undefined => {
  const name = charset.trim().toLowerCase();
  if (name === "" || name === "us-ascii" || name === "ascii") return "utf-8";
  try {
    new TextDecoder(name);
    return name;
  } catch {
    return undefined;
  }
};
const decodeCharset = (bytes: Uint8Array, charset: string): string | undefined => {
  const name = charsetOf(charset);
  return name === undefined ? undefined : new TextDecoder(name).decode(bytes);
};

const decodeWord = (word: string, warnings: string[]): string => {
  const match = /^=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=$/u.exec(word);
  if (match === null) return word;
  const charset = match[1] ?? "";
  const encoded = match[3] ?? "";
  let bytes: Uint8Array | undefined;
  if (/^q$/iu.test(match[2] ?? "")) {
    const decoded: number[] = [];
    for (let i = 0; i < encoded.length; i++) {
      const char = encoded[i] ?? "";
      if (char === "_") decoded.push(32);
      else if (char === "=") {
        const hex = encoded.slice(i + 1, i + 3);
        if (/^[0-9a-f]{2}$/iu.test(hex)) {
          decoded.push(Number.parseInt(hex, 16));
          i += 2;
        } else decoded.push(61);
      } else decoded.push(encoded.charCodeAt(i));
    }
    bytes = Uint8Array.from(decoded);
  } else bytes = decodeBase64(encoded).bytes;
  const decoded = bytes === undefined ? undefined : decodeCharset(bytes, charset);
  if (decoded !== undefined) return decoded;
  warnings.push(
    `An encoded header uses the unsupported charset ${charset}; it is shown as written.`,
  );
  return word;
};
const decodeHeader = (value: string, warnings: string[]): string => {
  if (!value.includes("=?")) return value;
  return value.replace(
    /(?:=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)(?:[ \t]+=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)*/gu,
    (run) =>
      run
        .split(/[ \t]+/u)
        .map((word) => decodeWord(word, warnings))
        .join(""),
  );
};
const stripControls = (value: string) =>
  value.replace(/\p{Cc}/gu, (char) =>
    char === "\n" || char === "\t" || char === "\r" ? char : "",
  );
const shown = (value: string, warnings: string[], what: string): string => {
  const cleaned = stripControls(value);
  if (cleaned.length <= headerValueLimit) return cleaned;
  warnings.push(
    `The ${what} is longer than ${headerValueLimit} characters and was shortened; what follows is not shown.`,
  );
  return cleaned.slice(0, headerValueLimit);
};
const splitAddresses = (value: string): readonly string[] => {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let angle = false;
  for (const char of value) {
    if (char === '"' && !angle) quoted = !quoted;
    else if (char === "<" && !quoted) angle = true;
    else if (char === ">" && !quoted) angle = false;
    if (char === "," && !quoted && !angle) {
      out.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  out.push(current);
  return out.map((item) => item.replace(/\s+/gu, " ").trim()).filter((item) => item !== "");
};

const parseParams = (value: string, from: number): Params => {
  const params: Record<string, string> = {};
  const pattern = /;\s*([^;=\s]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/gu;
  pattern.lastIndex = from;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    const quoted = match[2];
    params[(match[1] ?? "").toLowerCase()] =
      quoted !== undefined ? quoted.replace(/\\(.)/gu, "$1") : (match[3] ?? "").trim();
  }
  return params;
};
const parseContentType = (
  value: string | undefined,
): { readonly type: string; readonly params: Params } => {
  if (value === undefined) return { type: "text/plain", params: { charset: "us-ascii" } };
  const cut = value.indexOf(";");
  const type = (cut < 0 ? value : value.slice(0, cut)).trim().toLowerCase();
  return {
    type: type === "" ? "text/plain" : type,
    params: parseParams(value, cut < 0 ? value.length : cut),
  };
};
const parseHeaders = (block: string, warnings: string[] | undefined): Headers => {
  const headers: Array<[string, string]> = [];
  for (const line of block.split("\n")) {
    if (line === "") continue;
    const first = line[0];
    if ((first === " " || first === "\t") && headers.length > 0) {
      const last = headers[headers.length - 1];
      if (last !== undefined) last[1] += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) {
      warnings?.push("A header line has no colon and was skipped.");
      continue;
    }
    headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  return headers;
};
const header = (name: string, headers: Headers) =>
  headers.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
const headerValues = (name: string, headers: Headers): readonly string[] =>
  headers.filter(([key]) => key.toLowerCase() === name.toLowerCase()).map(([, value]) => value);
const filenameOf = (params: Params): string | undefined => {
  const extended = params["filename*"];
  if (extended !== undefined) {
    const match = /^([^']*)'[^']*'(.*)$/u.exec(extended);
    if (match !== null) {
      const bytes = toBytes(
        (match[2] ?? "").replace(/%([0-9a-f]{2})/giu, (_, hex: string) =>
          String.fromCharCode(Number.parseInt(hex, 16)),
        ),
      );
      const decoded = decodeCharset(bytes, match[1] === "" ? "utf-8" : (match[1] ?? "utf-8"));
      if (decoded !== undefined) return decoded;
      return "(unreadable name)";
    }
  }
  return params["filename"];
};
const bytesOfSize = (encoding: string, body: string): number => {
  if (encoding === "base64")
    return Math.floor((body.replace(/[^A-Za-z0-9+/]/gu, "").length * 3) / 4);
  if (encoding === "quoted-printable") return decodeQuotedPrintable(body).bytes.length;
  return body.length;
};
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const splitMultipart = (
  body: string,
  boundary: string,
): { readonly parts: readonly string[]; readonly closed: boolean } => {
  const pattern = new RegExp(`(?:^|\\n)--${escape(boundary)}(--)?[ \\t]*(?=\\n|$)`, "gu");
  const parts: string[] = [];
  let start = -1;
  let closed = false;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(body)) !== null && parts.length < partsLimit) {
    if (start >= 0) parts.push(body.slice(start, match.index));
    if (match[1] !== undefined) {
      closed = true;
      start = -1;
      break;
    }
    start = match.index + match[0].length;
    if (body[start] === "\n") start++;
  }
  if (start >= 0 && !closed) parts.push(body.slice(start));
  return { parts, closed };
};
const partOf = (headers: Headers, body: string): Part => {
  const { type, params } = parseContentType(header("content-type", headers));
  const dispositionValue = header("content-disposition", headers) ?? "";
  const dispositionCut = dispositionValue.indexOf(";");
  const disposition = (
    dispositionCut < 0 ? dispositionValue : dispositionValue.slice(0, dispositionCut)
  )
    .trim()
    .toLowerCase();
  return {
    type,
    params,
    disposition,
    dispositionParams: parseParams(
      dispositionValue,
      dispositionCut < 0 ? dispositionValue.length : dispositionCut,
    ),
    encoding: (header("content-transfer-encoding", headers) ?? "").trim().toLowerCase(),
    body,
  };
};
const parsePart = (source: string): Part => {
  const cut = source.indexOf("\n\n");
  return partOf(
    parseHeaders(cut < 0 ? source : source.slice(0, cut), undefined),
    cut < 0 ? "" : source.slice(cut + 2),
  );
};
const decodeText = (part: Part, warnings: string[]): string | undefined => {
  let bytes: Uint8Array;
  if (
    part.encoding === "" ||
    part.encoding === "7bit" ||
    part.encoding === "8bit" ||
    part.encoding === "binary"
  )
    bytes = toBytes(part.body);
  else if (part.encoding === "base64") {
    const decoded = decodeBase64(part.body);
    if (decoded.ignored > 0)
      warnings.push(
        `A text part contains text outside base64 (${characters(decoded.ignored)}), which was ignored.`,
      );
    if (decoded.bytes === undefined) {
      warnings.push("A text part could not be decoded from base64; it was not shown.");
      return undefined;
    }
    bytes = decoded.bytes;
  } else if (part.encoding === "quoted-printable") {
    const decoded = decodeQuotedPrintable(part.body);
    if (decoded.ignored > 0)
      warnings.push(
        `A text part has ${decoded.ignored} malformed quoted-printable sequence${decoded.ignored === 1 ? "" : "s"}; they are shown as written.`,
      );
    bytes = decoded.bytes;
  } else {
    warnings.push(
      `A text part uses the unsupported transfer encoding ${part.encoding}; it was not shown.`,
    );
    return undefined;
  }
  const charset = part.params["charset"] ?? "utf-8";
  const decoded = decodeCharset(bytes, charset);
  if (decoded === undefined)
    warnings.push(`A text part uses the unsupported charset ${charset}; it was not shown.`);
  return decoded;
};
const namedEntities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const htmlToText = (html: string): string =>
  html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "")
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(
      /<\/(?:p|div|li|tr|h[1-6]|blockquote|pre|table|ul|ol|section|article|header|footer)>/giu,
      "\n",
    )
    .replace(/<li\b[^>]*>/giu, "- ")
    .replace(/<[^>]{0,1000}>/gu, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/giu, (whole, entity: string) => {
      if (entity[0] !== "#") return namedEntities[entity.toLowerCase()] ?? whole;
      const code =
        entity[1]?.toLowerCase() === "x"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      return Number.isInteger(code) &&
        code >= 0 &&
        code <= 0x10ffff &&
        !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : whole;
    })
    .replace(/[ \t]+/gu, " ")
    .replace(/ *\n */gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
const walk = (part: Part, depth: number, out: Collected) => {
  if (out.count >= partsLimit) return;
  out.count++;
  const filename = filenameOf(part.dispositionParams);
  const attached =
    part.disposition === "attachment" ||
    filename !== undefined ||
    part.params["name"] !== undefined;
  if (part.type.startsWith("multipart/") && part.params["boundary"] !== undefined && !attached) {
    if (depth >= depthLimit) {
      out.warnings.push(
        `A message is nested more than ${depthLimit} levels deep; the deeper parts were not shown.`,
      );
      return;
    }
    const { parts, closed } = splitMultipart(part.body, part.params["boundary"]);
    if (!closed)
      out.warnings.push("The message ends before its closing boundary; it may be truncated.");
    if (parts.length >= partsLimit)
      out.warnings.push(`The message has more than ${partsLimit} parts; the rest were not shown.`);
    for (const source of parts) walk(parsePart(source), depth + 1, out);
    return;
  }
  if (!attached && part.type === "text/plain") {
    const decoded = decodeText(part, out.warnings);
    if (decoded !== undefined) out.plain.push(decoded);
    return;
  }
  if (!attached && part.type === "text/html") {
    const decoded = decodeText(part, out.warnings);
    if (decoded !== undefined) out.html.push(decoded);
    return;
  }
  out.attachments.push({
    name:
      filename ??
      part.params["name"] ??
      (part.type === "message/rfc822" ? "Attached message" : "(no name)"),
    size: bytesOfSize(part.encoding, part.body),
    type: part.type,
    inline: part.disposition === "inline",
  });
};
const limitBody = (
  body: string,
  warnings: string[],
): { readonly body: string; readonly truncated: boolean } => {
  const cleaned = stripControls(body.replace(/\r\n/gu, "\n").replace(/\r/gu, "\n"));
  if (cleaned.length <= bodyLimit) return { body: cleaned, truncated: false };
  warnings.push(`The body is longer than ${bodyLimit} characters; the rest was not shown.`);
  return { body: cleaned.slice(0, bodyLimit), truncated: true };
};

const rawPreview = (
  found: Operation,
  raw: string,
  options: { readonly threadId?: string | undefined; readonly account?: string | undefined },
  warnings: string[],
): GmailMessagePreview => {
  const base = {
    kind: "message" as const,
    action: actionOf(found),
    source: "raw" as const,
    account: options.account,
    threadId: options.threadId,
    toInherited: false,
    subjectInherited: false,
    replyAll: false,
  };
  const oversized = raw.length > rawLimit;
  const { bytes, ignored } = decodeBase64(
    oversized ? raw.slice(0, rawLimit - (rawLimit % 4)) : raw,
  );
  if (ignored > 0)
    warnings.push(
      `The encoded message contains text outside base64 (${characters(ignored)}), which was ignored.`,
    );
  if (bytes === undefined || (ignored > 0 && bytes.length === 0)) {
    warnings.push("The encoded message could not be decoded; nothing of it was shown.");
    return {
      ...base,
      reply: false,
      to: [],
      cc: [],
      bcc: [],
      attachments: [],
      body: undefined,
      bodyFormat: "plain",
      warnings,
      truncated: false,
    };
  }
  const message = fromBytes(bytes).replace(/\r\n/gu, "\n").replace(/\r/gu, "\n");
  const cut = message.indexOf("\n\n");
  const headerBlock = cut < 0 ? message : message.slice(0, cut);
  if (headerBlock.length > headerBlockLimit)
    warnings.push(
      `The headers are longer than ${headerBlockLimit} characters; what follows that point, including later recipients, is not shown.`,
    );
  const headerText =
    decodeCharset(toBytes(headerBlock.slice(0, headerBlockLimit)), "utf-8") ??
    headerBlock.slice(0, headerBlockLimit);
  const headers = parseHeaders(headerText, warnings);
  const addresses = (name: string) => {
    const values = headerValues(name, headers);
    if (values.length > headerRepeatLimit)
      warnings.push(
        `The ${name} header repeats ${values.length} times; only the first ${headerRepeatLimit} are shown.`,
      );
    return splitAddresses(
      decodeHeader(
        shown(values.slice(0, headerRepeatLimit).join(", "), warnings, `${name} header`),
        warnings,
      ),
    );
  };
  const line = (name: string, what: string) => {
    const value = header(name, headers);
    return value === undefined ? undefined : shown(decodeHeader(value, warnings), warnings, what);
  };
  const reply =
    options.threadId !== undefined ||
    headerValues("in-reply-to", headers).length > 0 ||
    headerValues("references", headers).length > 0;
  const fields = {
    ...base,
    reply,
    from: line("from", "From header"),
    to: addresses("to"),
    cc: addresses("cc"),
    bcc: addresses("bcc"),
    subject: line("subject", "Subject header"),
  };
  if (oversized) {
    warnings.push(
      `The encoded message is longer than ${rawLimit} characters; only its headers were decoded, so the body and attachments are not shown.`,
    );
    return {
      ...fields,
      attachments: [],
      body: undefined,
      bodyFormat: "plain",
      warnings,
      truncated: true,
    };
  }
  const collected: Collected = { plain: [], html: [], attachments: [], warnings, count: 0 };
  const body = cut < 0 ? "" : message.slice(cut + 2);
  walk(partOf(headers, body.endsWith("\n") ? body.slice(0, -1) : body), 0, collected);
  const plain = collected.plain.join("\n\n").trim();
  const html = collected.html.join("\n\n").trim();
  let bodyFormat: "plain" | "html" = "plain";
  let content = plain;
  if (plain === "" && html !== "") {
    bodyFormat = "html";
    content = htmlToText(html);
    warnings.push(
      "The message has only an HTML body; it is shown as plain text without formatting or links.",
    );
  }
  const limited = limitBody(content, warnings);
  return {
    ...fields,
    body: limited.body,
    bodyFormat,
    attachments: collected.attachments,
    warnings,
    truncated: limited.truncated,
  };
};

const list = (value: unknown): readonly string[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item !== "")
    : typeof value === "string"
      ? splitAddresses(value)
      : [];

export const gmailPreview = (request: GmailPreviewRequest): GmailPreview | undefined => {
  const found = operation(request);
  if (found === undefined) return undefined;
  const input = record(request.input);
  if (input === undefined)
    return unrecognized(found, ["The arguments are not an object; review them as written."]);
  const api = record(input["input"]);
  const body = record(api?.["body"]) ?? record(input["body"]);
  const message = record(body?.["message"]);
  const raw = text(body?.["raw"]) ?? text(message?.["raw"]);
  if (raw !== undefined)
    return rawPreview(
      found,
      raw,
      {
        threadId: text(body?.["threadId"]) ?? text(message?.["threadId"]),
        account: text(input["accountId"]),
      },
      [],
    );
  const composed = text(input["body"]);
  if (composed === undefined)
    return unrecognized(found, [
      "This Gmail request has no message to preview in a recognized form; review its arguments as written.",
    ]);
  const warnings: string[] = [];
  const to = list(input["to"]);
  const cc = list(input["cc"]);
  const bcc = list(input["bcc"]);
  const action = actionOf(found);
  const reply = text(input["replyToMessageId"]) !== undefined;
  const toInherited = reply && to.length === 0;
  const subjectInherited = reply && text(input["subject"]) === undefined;
  if (action === "send" && !reply && to.length === 0 && cc.length === 0 && bcc.length === 0)
    warnings.push("No recipient is given; Gmail will refuse to send this message.");
  const html = input["html"] === true;
  const limited = limitBody(html ? htmlToText(composed) : composed, warnings);
  if (html)
    warnings.push("The body is HTML; it is shown as plain text without formatting or links.");
  const attachments = Array.isArray(input["attachments"])
    ? input["attachments"].flatMap((item) => {
        const entry = record(item);
        if (entry === undefined) return [];
        const name = text(entry["name"]) ?? text(entry["filename"]);
        const size = entry["size"];
        return name === undefined
          ? []
          : [
              {
                name,
                size:
                  typeof size === "number" && Number.isFinite(size) && size >= 0 ? size : undefined,
                type: text(entry["mimeType"]) ?? text(entry["contentType"]),
                inline: false,
              },
            ];
      })
    : [];
  return {
    kind: "message",
    action,
    reply,
    source: "fields",
    toInherited,
    subjectInherited,
    replyAll: reply && input["replyAll"] === true,
    account: text(input["account"]),
    draftId: text(input["draftId"]),
    from: text(input["from"]),
    to,
    cc,
    bcc,
    subject: text(input["subject"]),
    body: limited.body,
    bodyFormat: html ? "html" : "plain",
    attachments,
    warnings,
    truncated: limited.truncated,
  };
};

export const formatAttachmentSize = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1048576
      ? `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`
      : `${(bytes / 1048576).toFixed(1)} MB`;

export type ApprovalRequestView =
  | {
      readonly kind: "arguments";
      readonly text: string;
      readonly warnings: readonly string[];
    }
  | {
      readonly kind: "gmail";
      readonly text: string;
      readonly preview: GmailMessagePreview;
      readonly original: () => string;
    };
export const approvalRequestView = (
  tool: string,
  input: unknown,
  preview: GmailPreview | undefined,
): ApprovalRequestView => {
  const argumentsText = () => `Approve ${tool}?\n\nArguments:\n${JSON.stringify(input, null, 2)}`;
  if (preview === undefined) return { kind: "arguments", text: argumentsText(), warnings: [] };
  if (preview.kind === "unrecognized")
    return { kind: "arguments", text: argumentsText(), warnings: preview.warnings };
  return {
    kind: "gmail",
    text: `Approve ${tool}?`,
    preview,
    original: () => JSON.stringify(input, null, 2),
  };
};
