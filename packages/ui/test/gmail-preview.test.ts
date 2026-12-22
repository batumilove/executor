import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  approvalRequestView,
  formatAttachmentSize,
  gmailPreview,
  type GmailMessagePreview,
} from "../src/implementation/lib/gmail-preview.ts";
import declarations from "./gmail-preview.verifies.ts";

const b64 = (value: string) => Buffer.from(value, "utf8").toString("base64");
const b64url = (value: string) => Buffer.from(value, "utf8").toString("base64url");
const lines = (value: string) => b64(value).replace(/(.{76})/gu, "$1\r\n");
const encoded = (value: string) => `=?UTF-8?B?${b64(value)}?=`;
const message = (headers: readonly string[], body: string) =>
  b64url(`${headers.join("\r\n")}\r\n\r\n${body}`);

const subject = "გამარჯობა, Ana! Ünïcödé subject ✅";
const bodyText =
  "Hello Ana,\n\nThe parcel status report is attached.\n\nSecond paragraph in Georgian: აუთსორსინგი and emoji 📦.\n\nRegards,\nStan";
const rawUnicode = message(
  [
    "From: Stan <stan@example.com>",
    'To: "Ana, Doe" <ana@example.com>, nino@example.com',
    "Cc: cc@example.com",
    `Subject: ${encoded(subject)}`,
    "In-Reply-To: <original@example.com>",
    "References: <original@example.com>",
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ],
  lines(bodyText),
);
const boundary = "----=_Part_synthetic_0001";
const pdf = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n%%EOF\n";
const rawWithPdf = message(
  [
    "From: stan@example.com",
    "To: ana@example.com",
    `Subject: ${encoded("Invoice ქართული")}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ],
  [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Hello,=C2=A0Ana=E2=80=99s parcel=C3=A9.=0A=0AThanks.",
    `--${boundary}`,
    'Content-Type: application/pdf; name="invoice.pdf"',
    `Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent("invoice ქართული.pdf")}`,
    "Content-Transfer-Encoding: base64",
    "",
    lines(pdf),
    `--${boundary}`,
    'Content-Type: image/png; name="logo.png"',
    "Content-Disposition: inline; filename=logo.png",
    "Content-Transfer-Encoding: base64",
    "Content-ID: <logo@example.com>",
    "",
    b64url("png").replace(/(.{76})/gu, "$1\r\n"),
    `--${boundary}--`,
    "",
  ].join("\r\n"),
);
const rawHtmlOnly = message(
  [
    "To: ana@example.com",
    "Subject: Plain",
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ],
  b64(
    '<html><body><script>alert(1)</script><style>p{color:red}</style><p>Hello <b>Ana</b></p><p>Second &amp; last &#x1F4E6;</p><a href="https://example.com">link</a></body></html>',
  ),
);
const rawMalformed = b64url(
  [
    "To: ana@example.com",
    "Subject: =?x-unknown-charset?B?QUJD?=",
    "Broken header without a colon",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: x-uuencode",
    "",
    "begin 644 note.txt",
    `--${boundary}`,
    'Content-Type: text/plain; charset="x-unknown-charset"',
    "Content-Transfer-Encoding: base64",
    "",
    "QUJD",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    "SGVs!=bG8",
  ].join("\r\n"),
);
const google = "@executor.sh/google";
const rawSend = (raw: string, extra: Readonly<Record<string, unknown>> = {}) => ({
  accountId: "account-1",
  input: { path: { userId: "me" }, body: { threadId: "thread-1", raw, ...extra } },
});

const freeze = <A>(value: A): A => {
  if (typeof value === "object" && value !== null) {
    Object.freeze(value);
    for (const item of Object.values(value as Record<string, unknown>)) freeze(item);
  }
  return value;
};
const preview = (tool: string, input: unknown, app = google, appName = "Google") =>
  gmailPreview({ tool, app, appName, input });
const readable = (value: ReturnType<typeof gmailPreview>) => {
  expect(value?.kind).toBe("message");
  return value as GmailMessagePreview;
};

tests(declarations, {
  "compose-fields-are-readable": property(
    {},
    () =>
      Effect.sync(() => {
        const input = freeze({
          to: ["ana@example.com", "Nino <nino@example.com>"],
          cc: ["cc@example.com"],
          bcc: [],
          subject: "Weekly summary",
          body: "Hi Ana,\n\nAll good.\n",
          replyToMessageId: "msg-7",
          replyAll: true,
          from: "stan@example.com",
          account: "stan@example.com",
        });
        const sent = readable(preview("gmail.send", input));
        expect(sent).toMatchObject({
          kind: "message",
          action: "send",
          reply: true,
          source: "fields",
          toInherited: false,
          subjectInherited: false,
          replyAll: true,
          account: "stan@example.com",
          from: "stan@example.com",
          to: ["ana@example.com", "Nino <nino@example.com>"],
          cc: ["cc@example.com"],
          bcc: [],
          subject: "Weekly summary",
          body: "Hi Ana,\n\nAll good.\n",
          bodyFormat: "plain",
          attachments: [],
          warnings: [],
          truncated: false,
        });
        const standalone = readable(
          preview(
            "send",
            { to: "ana@example.com", body: "Short note" },
            "@executor.sh/gmail",
            "Gmail",
          ),
        );
        expect(standalone).toMatchObject({
          action: "send",
          reply: false,
          to: ["ana@example.com"],
          subject: undefined,
          body: "Short note",
        });
        const html = readable(
          preview("gmail.send", {
            to: ["ana@example.com"],
            body: "<p>Hi <b>you</b></p>",
            html: true,
          }),
        );
        expect(html.bodyFormat).toBe("html");
        expect(html.body).toBe("Hi you");
        expect(html.warnings).toHaveLength(1);
        const implicit = readable(
          preview("gmail.send", { replyToMessageId: "msg-7", body: "Thanks" }),
        );
        expect(implicit).toMatchObject({
          action: "send",
          reply: true,
          to: [],
          cc: [],
          bcc: [],
          toInherited: true,
          subjectInherited: true,
          replyAll: false,
          warnings: [],
        });
        expect(implicit.subject).toBeUndefined();
        expect(
          readable(
            preview("gmail.send", { replyToMessageId: "msg-7", replyAll: true, body: "Thanks" }),
          ).replyAll,
        ).toBe(true);
        const nulls = readable(
          preview("gmail.send", {
            to: null,
            cc: null,
            subject: null,
            replyToMessageId: null,
            replyAll: null,
            body: "Not a reply",
          }),
        );
        expect(nulls).toMatchObject({
          reply: false,
          to: [],
          toInherited: false,
          subjectInherited: false,
          replyAll: false,
        });
        expect(nulls.warnings).toEqual([
          "No recipient is given; Gmail will refuse to send this message.",
        ]);
        const none = readable(preview("gmail.send", { body: "No recipients" }));
        expect(none.warnings).toEqual([
          "No recipient is given; Gmail will refuse to send this message.",
        ]);
        expect(none.subject).toBeUndefined();
        const files = readable(
          preview("gmail.send", {
            to: ["ana@example.com"],
            body: "See attached",
            attachments: [
              { name: "a.txt", size: 1536 },
              { filename: "b.txt", size: -1, mimeType: "text/plain" },
              "junk",
            ],
          }),
        );
        expect(files.attachments).toEqual([
          { name: "a.txt", size: 1536, type: undefined, inline: false },
          { name: "b.txt", size: undefined, type: "text/plain", inline: false },
        ]);
        expect(formatAttachmentSize(512)).toBe("512 B");
        expect(formatAttachmentSize(1536)).toBe("1.5 KB");
        expect(formatAttachmentSize(2500000)).toBe("2.4 MB");
      }),
    { runs: 1 },
  ),
  "raw-send-decodes-mime": property(
    {},
    () =>
      Effect.sync(() => {
        const input = freeze(rawSend(rawUnicode));
        const before = JSON.stringify(input);
        const sent = readable(preview("api.users.gmailUsersMessagesSend", input));
        expect(sent).toMatchObject({
          kind: "message",
          action: "send",
          reply: true,
          source: "raw",
          account: "account-1",
          threadId: "thread-1",
          from: "Stan <stan@example.com>",
          to: ['"Ana, Doe" <ana@example.com>', "nino@example.com"],
          cc: ["cc@example.com"],
          bcc: [],
          subject,
          body: bodyText,
          bodyFormat: "plain",
          attachments: [],
          warnings: [],
          truncated: false,
        });
        expect(JSON.stringify(input)).toBe(before);
        const withPdf = readable(
          preview("api.gmail.usersMessagesSend", freeze(rawSend(rawWithPdf))),
        );
        expect(withPdf.subject).toBe("Invoice ქართული");
        expect(withPdf.body).toBe("Hello,\u00a0Ana\u2019s parcelé.\n\nThanks.");
        expect(withPdf.attachments).toEqual([
          {
            name: "invoice ქართული.pdf",
            size: Buffer.byteLength(pdf),
            type: "application/pdf",
            inline: false,
          },
          { name: "logo.png", size: 3, type: "image/png", inline: true },
        ]);
        expect(withPdf.warnings).toEqual([]);
        const repeated = readable(
          preview(
            "api.gmail.usersMessagesSend",
            freeze(
              rawSend(
                message(
                  [
                    "To: first@example.com",
                    "To: second@example.com",
                    "Cc: third@example.com",
                    "Cc: fourth@example.com",
                    "Subject: Many",
                  ],
                  lines("Body"),
                ),
              ),
            ),
          ),
        );
        expect(repeated.to).toEqual(["first@example.com", "second@example.com"]);
        expect(repeated.cc).toEqual(["third@example.com", "fourth@example.com"]);
        const single = readable(
          preview(
            "usersMessagesSend",
            freeze({
              accountId: "a",
              input: { path: { userId: "me" }, body: { raw: rawUnicode } },
            }),
            "@executor.sh/gmail",
            "Gmail",
          ),
        );
        expect(single.to).toEqual(['"Ana, Doe" <ana@example.com>', "nino@example.com"]);
        expect(single.reply).toBe(true);
      }),
    { runs: 1 },
  ),
  "draft-paths-name-the-action": property(
    {},
    () =>
      Effect.sync(() => {
        const created = readable(
          preview(
            "api.gmail.usersDraftsCreate",
            freeze({
              accountId: "a",
              input: { path: { userId: "me" }, body: { message: { raw: rawUnicode } } },
            }),
          ),
        );
        expect(created).toMatchObject({
          action: "draft",
          reply: true,
          source: "raw",
          subject,
          body: bodyText,
        });
        const updated = readable(
          preview(
            "api.users.gmailUsersDraftsUpdate",
            freeze({
              accountId: "a",
              input: {
                path: { userId: "me", draftId: "d-1" },
                body: { id: "d-1", message: { raw: rawUnicode } },
              },
            }),
          ),
        );
        expect(updated.action).toBe("update-draft");
        const composed = readable(
          preview(
            "gmail.updateDraft",
            freeze({ draftId: "d-1", to: ["ana@example.com"], body: "Changed", subject: "New" }),
          ),
        );
        expect(composed).toMatchObject({
          action: "update-draft",
          draftId: "d-1",
          body: "Changed",
          reply: false,
        });
        expect(readable(preview("gmail.draft", freeze({ body: "Saved only" }))).action).toBe(
          "draft",
        );
        expect(
          readable(preview("draft", freeze({ body: "Saved only" }), "@executor.sh/gmail", "Gmail"))
            .action,
        ).toBe("draft");
        expect(preview("gmail.sendDraft", { draftId: "d-1", account: "a" })).toBeUndefined();
        expect(
          preview("api.gmail.usersDraftsSend", {
            accountId: "a",
            input: { path: { userId: "me" }, body: { id: "d-1" } },
          }),
        ).toBeUndefined();
      }),
    { runs: 1 },
  ),
  "malformed-and-oversized-warn": property(
    {},
    () =>
      Effect.sync(() => {
        const broken = readable(
          preview("api.gmail.usersMessagesSend", freeze(rawSend(rawMalformed))),
        );
        expect(broken).toMatchObject({
          action: "send",
          to: ["ana@example.com"],
          subject: "=?x-unknown-charset?B?QUJD?=",
        });
        expect(broken.body).toBe("Hello");
        expect(broken.warnings).toEqual(
          expect.arrayContaining([
            "A text part contains text outside base64 (2 characters), which was ignored.",
            "The message ends before its closing boundary; it may be truncated.",
            "A header line has no colon and was skipped.",
            "A text part uses the unsupported transfer encoding x-uuencode; it was not shown.",
            "A text part uses the unsupported charset x-unknown-charset; it was not shown.",
            "An encoded header uses the unsupported charset x-unknown-charset; it is shown as written.",
          ]),
        );
        const html = readable(preview("api.gmail.usersMessagesSend", freeze(rawSend(rawHtmlOnly))));
        expect(html.bodyFormat).toBe("html");
        expect(html.body).toBe("Hello Ana\nSecond & last 📦\nlink");
        expect(html.body).not.toContain("alert(1)");
        expect(html.body).not.toContain("color:red");
        expect(html.warnings).toEqual([
          "The message has only an HTML body; it is shown as plain text without formatting or links.",
        ]);
        const big = rawSend(
          message(
            ["To: ana@example.com", "Cc: cc@example.com", "Subject: Big"],
            "A".repeat(27_000_000),
          ),
        );
        expect(big.input.body.raw.length).toBeGreaterThan(36_000_000);
        const oversized = readable(preview("api.gmail.usersMessagesSend", freeze(big)));
        expect(oversized).toMatchObject({
          action: "send",
          to: ["ana@example.com"],
          cc: ["cc@example.com"],
          subject: "Big",
          truncated: true,
          attachments: [],
        });
        expect(oversized.body).toBeUndefined();
        expect(oversized.warnings).toEqual([
          "The encoded message is longer than 36000000 characters; only its headers were decoded, so the body and attachments are not shown.",
        ]);
        const undecodable = readable(
          preview("api.gmail.usersMessagesSend", freeze(rawSend("!!!!"))),
        );
        expect(undecodable.body).toBeUndefined();
        expect(undecodable.warnings).toEqual([
          "The encoded message contains text outside base64 (4 characters), which was ignored.",
          "The encoded message could not be decoded; nothing of it was shown.",
        ]);
        expect(preview("api.gmail.usersMessagesSend", "not an object")).toMatchObject({
          kind: "unrecognized",
          action: "send",
        });
        expect(preview("gmail.send", { something: "else" })).toMatchObject({
          kind: "unrecognized",
          action: "send",
          warnings: [expect.stringContaining("no message to preview")],
        });
        expect(preview("drive.files.create", rawSend(rawUnicode))).toBeUndefined();
        expect(
          preview("calendar.events.insert", { to: ["x@y.z"], body: "Looks like mail" }),
        ).toBeUndefined();
        expect(
          preview("send", { to: ["x@y.z"], body: "Another app" }, "@executor.sh/notes", "Notes"),
        ).toBeUndefined();
      }),
    { runs: 1 },
  ),
  "long-body-is-truncated": property(
    {},
    () =>
      Effect.sync(() => {
        const long = "0123456789".repeat(2_500);
        const composed = readable(
          preview("gmail.send", freeze({ to: ["ana@example.com"], body: long })),
        );
        expect(composed.body).toHaveLength(20_000);
        expect(composed.truncated).toBe(true);
        expect(composed.warnings).toEqual([
          "The body is longer than 20000 characters; the rest was not shown.",
        ]);
        const raw = readable(
          preview(
            "api.gmail.usersMessagesSend",
            freeze(
              rawSend(
                message(
                  [
                    "To: ana@example.com",
                    "Subject: Long",
                    'Content-Type: text/plain; charset="UTF-8"',
                  ],
                  long,
                ),
              ),
            ),
          ),
        );
        expect(raw.body).toHaveLength(20_000);
        expect(raw.truncated).toBe(true);
        expect(raw.body).toBe(composed.body);
      }),
    { runs: 1 },
  ),
  "arguments-are-unchanged-and-escaped": property(
    {},
    () =>
      Effect.sync(() => {
        const input = freeze(rawSend(rawWithPdf));
        const before = JSON.stringify(input);
        const shownText = JSON.stringify(input, null, 2);
        const result = preview("api.gmail.usersMessagesSend", input);
        expect(JSON.stringify(input)).toBe(before);
        const shown = readable(result);
        const view = approvalRequestView("api.gmail.usersMessagesSend", input, shown);
        expect(view.kind).toBe("gmail");
        expect(view.kind === "gmail" && view.text).toBe("Approve api.gmail.usersMessagesSend?");
        expect(view.kind === "gmail" && view.preview).toBe(shown);
        expect(view.kind === "gmail" && view.original()).toBe(shownText);
        expect(JSON.stringify(input)).toBe(before);
        const plain = {
          tool: "drive.files.create",
          name: "a'b\"c",
          nested: { list: [1, true, null] },
        };
        const unchanged = approvalRequestView(plain.tool, plain, preview(plain.tool, plain));
        expect(unchanged).toEqual({
          kind: "arguments",
          text: `Approve drive.files.create?\n\nArguments:\n${JSON.stringify(plain, null, 2)}`,
          warnings: [],
        });
        expect(unchanged.text).toContain('"name": "a\'b\\"c"');
        expect(unchanged.text).toContain('"list": [\n      1,\n      true,\n      null\n    ]');
        const unrecognized = approvalRequestView(
          "gmail.send",
          { something: "else" },
          preview("gmail.send", { something: "else" }),
        );
        expect(unrecognized.kind).toBe("arguments");
        expect(unrecognized.warnings).toEqual([expect.stringContaining("no message to preview")]);
        expect(unrecognized.text).toBe(
          'Approve gmail.send?\n\nArguments:\n{\n  "something": "else"\n}',
        );
        const markup = readable(
          preview(
            "gmail.send",
            freeze({ to: ["ana@example.com"], body: "<b>bold</b> & <script>alert(1)</script>" }),
          ),
        );
        expect(markup.body).toBe("<b>bold</b> & <script>alert(1)</script>");
        expect(markup.bodyFormat).toBe("plain");
        const hostile = readable(
          preview(
            "api.gmail.usersMessagesSend",
            freeze(
              rawSend(
                message(
                  ["To: ana@example.com", "Subject: <img src=x onerror=alert(1)>"],
                  "<img src=x onerror=alert(1)>&\"'",
                ),
              ),
            ),
          ),
        );
        expect(hostile.subject).toBe("<img src=x onerror=alert(1)>");
        expect(hostile.body).toBe("<img src=x onerror=alert(1)>&\"'");
      }),
    { runs: 1 },
  ),
});
