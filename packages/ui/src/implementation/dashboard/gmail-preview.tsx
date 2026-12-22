import type { ReactNode } from "react";
import { formatAttachmentSize, type GmailMessagePreview } from "../lib/gmail-preview.ts";

const actionTitle = (preview: GmailMessagePreview) =>
  preview.action === "draft"
    ? "Save draft"
    : preview.action === "update-draft"
      ? "Update draft"
      : preview.reply
        ? "Send reply"
        : "Send email";

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid gap-x-3 gap-y-0.5 sm:grid-cols-[5.5rem_1fr]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {children}
      </dd>
    </div>
  );
}

export function GmailPreview({ preview }: { readonly preview: GmailMessagePreview }) {
  return (
    <div className="space-y-4 rounded-lg bg-muted p-4 text-sm" data-gmail-preview={preview.source}>
      <p className="font-medium">{actionTitle(preview)}</p>
      <dl className="space-y-1.5">
        {preview.account !== undefined && <Row label="Account">{preview.account}</Row>}
        {preview.from !== undefined && <Row label="From">{preview.from}</Row>}
        <Row label="To">
          {preview.to.length > 0
            ? preview.to.join(", ")
            : preview.toInherited
              ? "the sender of the message being answered"
              : "(none)"}
        </Row>
        {preview.cc.length > 0 && <Row label="Cc">{preview.cc.join(", ")}</Row>}
        {preview.bcc.length > 0 && <Row label="Bcc">{preview.bcc.join(", ")}</Row>}
        <Row label="Subject">
          {preview.subject !== undefined && preview.subject !== ""
            ? preview.subject
            : preview.subjectInherited
              ? "Re: plus the subject of the message being answered"
              : "(none)"}
        </Row>
        {preview.threadId !== undefined && <Row label="Thread">{preview.threadId}</Row>}
        {preview.draftId !== undefined && <Row label="Draft">{preview.draftId}</Row>}
      </dl>
      {preview.replyAll && (
        <p className="text-muted-foreground">
          Reply All: the other recipients of the message being answered are copied too.
        </p>
      )}
      {(preview.toInherited || preview.subjectInherited) && (
        <p className="text-muted-foreground">
          Gmail fills these in from the message being answered when the message is sent.
        </p>
      )}
      {preview.body !== undefined && (
        <div className="rounded-md border bg-background p-3">
          {preview.bodyFormat === "html" && (
            <p className="mb-2 text-xs text-muted-foreground">HTML message shown as plain text.</p>
          )}
          <div className="max-h-96 overflow-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            {preview.body === "" ? "(empty)" : preview.body}
          </div>
        </div>
      )}
      {preview.attachments.length > 0 && (
        <div>
          <p className="mb-1 font-medium">Attachments ({preview.attachments.length})</p>
          <ul className="space-y-0.5">
            {preview.attachments.map((attachment, index) => (
              <li key={index} className="break-words [overflow-wrap:anywhere]">
                {attachment.name}
                {attachment.size !== undefined && ` (${formatAttachmentSize(attachment.size)})`}
                {attachment.inline && " (shown in the message)"}
                {attachment.type !== undefined && (
                  <span className="text-muted-foreground"> {attachment.type}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {preview.warnings.length > 0 && (
        <ul role="alert" className="list-disc space-y-0.5 pl-5 text-destructive">
          {preview.warnings.map((warning, index) => (
            <li key={index}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
