---
"executor": patch
---

Browser approval pages now read like plain language instead of raw protocol
payloads. The paused-action page names the tool being run, explains why a
policy stopped it, shows its arguments as labeled values, and keeps the raw
tool address, policy pattern, and JSON behind a Technical details disclosure.
The MCP OAuth consent and CLI device-login screens explain what allowing access
will do, mark the self-reported client name as unverified, and tuck the client
ID and requested scopes into the same disclosure.
