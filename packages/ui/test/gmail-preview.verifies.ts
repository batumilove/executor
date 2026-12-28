import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-gmail-preview",
  kind: "invariant",
  tests: {
    "compose-fields-are-readable": {
      title:
        "a Gmail send or draft given plain fields shows its action, recipients, subject, body and listed attachments, names what a reply inherits and Reply All, treats null as absent, and says when a send that answers nothing has no recipient",
      invariant: "gmail-preview-compose-fields",
    },
    "raw-send-decodes-mime": {
      title:
        "a raw Gmail API send is shown with decoded Unicode headers, every To and Cc header, paragraphs of body text and the name, type and exact size of each attachment",
      invariant: "gmail-preview-raw-message",
    },
    "draft-paths-name-the-action": {
      title:
        "raw and field-based Gmail draft creations and updates are named as drafts, and other Gmail operations are left as they were",
      invariant: "gmail-preview-draft-paths",
    },
    "malformed-and-oversized-warn": {
      title:
        "malformed, truncated, unsupported, HTML-only and oversized messages say what was ignored or left out, an oversized message keeps its recipients and subject, and non-Gmail requests get no preview",
      invariant: "gmail-preview-warns",
    },
    "long-body-is-truncated": {
      title: "a body longer than the preview limit is cut at the limit and marked as truncated",
      invariant: "gmail-preview-bounds-body",
    },
    "arguments-are-unchanged-and-escaped": {
      title:
        "previewing leaves the arguments untouched, shows every other request's arguments exactly as before, keeps the original arguments beside a preview until they are opened, and passes markup in a message as plain text",
      invariant: "gmail-preview-leaves-arguments-unchanged",
    },
  },
} as const satisfies TestFile;
