import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Option, Schema } from "effect";
import * as Exit from "effect/Exit";
import * as AsyncResult from "effect/unstable/reactivity/AsyncResult";
import { Check, ExternalLink, Loader2, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { offeredPersistence } from "@executor-js/sdk";
import { ToolAddress } from "@executor-js/sdk/shared";

import { pausedExecutionAtom, resumeExecution, toolSchemaAtom } from "../api/atoms";
import { trackEvent } from "../api/analytics";
import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { type ElicitationAction, useElicitationApproval } from "../components/elicitation-approval";
import { Label } from "../components/label";
import { NativeSelect, NativeSelectOption } from "../components/native-select";
import { Skeleton } from "../components/skeleton";
import {
  argumentDescription,
  argumentLabel,
  enumValueLabel,
  humanizeIdentifier,
  isRecord,
  parseApprovalMessage,
  parseToolAddressDisplay,
  prettyJson,
  propertySchemaFor,
  toolDisplayName,
  type JsonSchemaObject,
} from "../lib/approval-display";

type PausedExecutionInfo = { readonly text: string; readonly structured: unknown };
type ResumeExecutionResult =
  | {
      readonly status: "completed";
      readonly text: string;
      readonly structured: unknown;
      readonly isError: boolean;
    }
  | {
      readonly status: "paused";
      readonly text: string;
      readonly structured: unknown;
    };

type ResumeStatus =
  | { readonly state: "idle" }
  | { readonly state: "submitting"; readonly action: ElicitationAction }
  | { readonly state: "done"; readonly action: ElicitationAction; readonly text: string }
  | { readonly state: "failed"; readonly message: string };

type RequestVariant = "approval" | "form" | "url";

const actionLabel: Record<RequestVariant, Record<ElicitationAction, string>> = {
  approval: { accept: "Approve", decline: "Decline", cancel: "Cancel" },
  form: { accept: "Submit", decline: "Decline", cancel: "Cancel" },
  url: { accept: "Done", decline: "Decline", cancel: "Cancel" },
};

const headerCopy: Record<
  RequestVariant,
  { readonly eyebrow: string; readonly title: string; readonly description: string }
> = {
  approval: {
    eyebrow: "Approval required",
    title: "Approve this action?",
    description:
      "An assistant wants to run a tool on your behalf. Review what it will do before approving.",
  },
  form: {
    eyebrow: "Details needed",
    title: "Provide the requested details",
    description: "A tool needs a few details from you before it can continue.",
  },
  url: {
    eyebrow: "Action required",
    title: "Complete this step in your browser",
    description: "A tool needs you to open a link and finish a step before it can continue.",
  },
};

const returnPromptFor = (variant: RequestVariant, action: ElicitationAction): string => {
  if (action === "accept") {
    if (variant === "form") return "I've submitted the details";
    if (variant === "url") return "I've completed it";
    return "I've approved it";
  }
  return action === "decline" ? "I've denied it" : "I've canceled it";
};

const doneTitle = (variant: RequestVariant, action: ElicitationAction): string => {
  if (variant === "form" && action === "accept") return "Response sent";
  if (variant === "url" && action === "accept") return "Done";
  return `${actionLabel[variant][action]} sent`;
};

const doneDetail = (action: ElicitationAction): string => {
  if (action === "accept") return "Return to your agent and let it continue.";
  if (action === "decline") return "Your agent will be told this action was declined.";
  return "Your agent will be told this action was canceled.";
};

type PausedInteractionView = {
  readonly kind: string | null;
  readonly message: string;
  readonly title: string;
  readonly args: unknown;
  readonly url: string | null;
  readonly requestedSchema: unknown;
  readonly address: string | null;
  /** Scopes the upstream offers to remember an approval for; empty when
   *  accepting is one-time and there is nothing to choose. */
  readonly offeredPersistence: readonly string[];
};

/** Labels for the persistence scopes Codex plugins use. An unfamiliar scope
 *  is shown as the upstream spelled it rather than hidden. */
const persistenceLabel: Record<string, string> = {
  session: "For this session",
  always: "Always",
};

const decodeJsonPreview = Schema.decodeUnknownOption(Schema.UnknownFromJsonString);
const PausedInteractionInfo = Schema.Struct({
  kind: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Unknown),
  url: Schema.optional(Schema.String),
  requestedSchema: Schema.optional(Schema.Unknown),
  address: Schema.optional(Schema.String),
  toolId: Schema.optional(Schema.String),
  meta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const PausedStructured = Schema.Struct({
  executionId: Schema.optional(Schema.String),
  interaction: Schema.optional(PausedInteractionInfo),
});
const decodePausedStructured = Schema.decodeUnknownOption(PausedStructured);

const failureMessage = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) return "Resume failed.";
  return "The paused execution could not be resumed. It may have already completed or expired.";
};

const requestedSchemaFromPausedInfo = (paused: PausedExecutionInfo | null): unknown =>
  paused ? interactionFromPausedInfo(paused)?.requestedSchema : undefined;

const parseArgumentsFromMessage = (message: string): unknown => {
  const marker = "\n\nArguments:\n";
  const index = message.indexOf(marker);
  if (index === -1) return undefined;
  const raw = message.slice(index + marker.length).trim();
  return Option.getOrUndefined(decodeJsonPreview(raw));
};

const messageTitle = (message: string): string => {
  const marker = "\n\nArguments:\n";
  const first = (message.includes(marker) ? message.slice(0, message.indexOf(marker)) : message)
    .trim()
    .split("\n")
    .find((line) => line.trim().length > 0);
  return first?.trim() || "Paused tool call";
};

const interactionFromPausedInfo = (paused: PausedExecutionInfo): PausedInteractionView | null => {
  const structured = Option.getOrNull(decodePausedStructured(paused.structured));
  const interaction = structured?.interaction;
  if (!interaction) return null;
  const message = interaction.message ?? paused.text;
  const args = interaction.args ?? parseArgumentsFromMessage(message);
  const expectedAddress = interaction.address ?? interaction.toolId ?? null;
  const parsed = parseApprovalMessage(message, expectedAddress);
  const address =
    [expectedAddress, parsed.toolAddress].find(
      (candidate): candidate is string => typeof candidate === "string" && candidate.length > 0,
    ) ?? null;
  return {
    kind: interaction.kind ?? null,
    message,
    title: messageTitle(message),
    args,
    url: interaction.url ?? null,
    requestedSchema: interaction.requestedSchema,
    address,
    offeredPersistence: offeredPersistence(interaction.meta),
  };
};

const executionIdFromStructured = (structured: unknown): string | null =>
  Option.getOrNull(decodePausedStructured(structured))?.executionId ?? null;

export function ResumeApprovalPage(props: { executionId: string }) {
  const paused = useAtomValue(pausedExecutionAtom(props.executionId));
  const doResume = useAtomSet(resumeExecution, { mode: "promiseExit" });

  const resume = useCallback(
    (
      executionId: string,
      action: ElicitationAction,
      content?: Record<string, unknown>,
      persist?: string,
    ) =>
      doResume({
        params: { executionId },
        payload:
          action === "accept"
            ? { action, content: content ?? {}, ...(persist === undefined ? {} : { persist }) }
            : { action },
      }),
    [doResume],
  );

  return <ResumeApprovalPageView executionId={props.executionId} paused={paused} resume={resume} />;
}

export function ResumeApprovalPageView(props: {
  executionId: string;
  paused: AsyncResult.AsyncResult<PausedExecutionInfo, unknown>;
  resume: (
    executionId: string,
    action: ElicitationAction,
    content?: Record<string, unknown>,
    persist?: string,
  ) => Promise<Exit.Exit<ResumeExecutionResult, unknown>>;
  unavailableMessage?: string;
}) {
  const { executionId, paused, resume, unavailableMessage } = props;
  const [status, setStatus] = useState<ResumeStatus>({ state: "idle" });
  const [currentExecutionId, setCurrentExecutionId] = useState(executionId);
  const [nextPaused, setNextPaused] = useState<PausedExecutionInfo | null>(null);
  // "" is the one-time approval; anything else is a scope the upstream
  // offered. Reset with the execution, since the next pause may offer none.
  const [persist, setPersist] = useState("");
  const displayedPaused = nextPaused ?? (AsyncResult.isSuccess(paused) ? paused.value : null);
  const approval = useElicitationApproval(requestedSchemaFromPausedInfo(displayedPaused));
  const interaction = displayedPaused ? interactionFromPausedInfo(displayedPaused) : null;
  const variant: RequestVariant = !interaction
    ? "approval"
    : interaction.kind === "url" || interaction.url
      ? "url"
      : approval.hasFields
        ? "form"
        : "approval";
  const labels = actionLabel[variant];
  const header = headerCopy[variant];

  useEffect(() => {
    setCurrentExecutionId(executionId);
    setNextPaused(null);
    setPersist("");
    setStatus({ state: "idle" });
  }, [executionId]);

  const shortExecutionId = useMemo(
    () =>
      currentExecutionId.length > 24
        ? `${currentExecutionId.slice(0, 12)}...${currentExecutionId.slice(-6)}`
        : currentExecutionId,
    [currentExecutionId],
  );

  const submit = useCallback(
    async (action: ElicitationAction) => {
      const content = action === "accept" ? approval.content() : undefined;
      if (content === null) return;

      setStatus({ state: "submitting", action });
      const exit = await resume(
        currentExecutionId,
        action,
        content,
        action === "accept" && persist !== "" ? persist : undefined,
      );

      if (Exit.isFailure(exit)) {
        trackEvent("resume_approval_submitted", {
          action,
          ...(interaction?.kind != null ? { interaction_kind: interaction.kind } : {}),
          chained_to_next: false,
          success: false,
        });
        setStatus({ state: "failed", message: failureMessage(exit) });
        return;
      }

      if (exit.value.status === "paused") {
        const nextExecutionId = executionIdFromStructured(exit.value.structured);
        if (!nextExecutionId) {
          trackEvent("resume_approval_submitted", {
            action,
            ...(interaction?.kind != null ? { interaction_kind: interaction.kind } : {}),
            chained_to_next: false,
            success: false,
          });
          setStatus({
            state: "failed",
            message: "The next paused execution did not include an id.",
          });
          return;
        }

        trackEvent("resume_approval_submitted", {
          action,
          ...(interaction?.kind != null ? { interaction_kind: interaction.kind } : {}),
          chained_to_next: true,
          success: true,
        });
        setCurrentExecutionId(nextExecutionId);
        setNextPaused({ text: exit.value.text, structured: exit.value.structured });
        setPersist("");
        setStatus({ state: "idle" });
        return;
      }

      trackEvent("resume_approval_submitted", {
        action,
        ...(interaction?.kind != null ? { interaction_kind: interaction.kind } : {}),
        chained_to_next: false,
        success: true,
      });
      setStatus({
        state: "done",
        action,
        text: exit.value.text || "The paused execution has been resumed.",
      });
    },
    [approval, currentExecutionId, interaction, persist, resume],
  );

  const busy = status.state === "submitting";
  const done = status.state === "done";
  const canSubmit = Boolean(displayedPaused) && !busy && !done;
  const unavailable = !nextPaused && AsyncResult.isFailure(paused);

  return (
    <main className="flex min-h-full items-center justify-center bg-background px-4 py-8">
      <section className="flex max-h-[calc(100vh-4rem)] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-xl">
        <div className="flex shrink-0 items-start gap-4 border-b border-border px-5 py-4">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <ShieldCheck className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {unavailable ? "Resume execution" : header.eyebrow}
            </p>
            <h1 className="mt-1 text-xl font-semibold text-foreground">
              {unavailable ? "Resume execution" : header.title}
            </h1>
            {!unavailable && (
              <p className="mt-2 text-sm leading-6 text-muted-foreground">{header.description}</p>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {nextPaused ? (
            <PendingRequestDetails
              interaction={interaction}
              approvalFields={approval.fields}
              variant={variant}
              persist={persist}
              onPersistChange={setPersist}
            />
          ) : (
            AsyncResult.match(paused, {
              onInitial: () => (
                <div className="space-y-2">
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-4 w-3/5" />
                  <Skeleton className="h-16 w-full" />
                </div>
              ),
              onFailure: () => (
                <div className="text-sm leading-6 text-muted-foreground">
                  {unavailableMessage ??
                    "This paused execution is no longer available. It may have already been resumed, or the local daemon may have restarted."}
                </div>
              ),
              onSuccess: () => (
                <PendingRequestDetails
                  interaction={interaction}
                  approvalFields={approval.fields}
                  variant={variant}
                  persist={persist}
                  onPersistChange={setPersist}
                />
              ),
            })
          )}
        </div>

        {status.state === "failed" && (
          <div className="mx-5 mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {status.message}
          </div>
        )}

        {done && (
          <div className="mx-5 mb-4 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2">
            <p className="text-sm font-medium text-emerald-700 dark:text-emerald-300">
              {doneTitle(variant, status.action)}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">{doneDetail(status.action)}</p>
          </div>
        )}

        <div className="flex shrink-0 flex-col gap-3 border-t border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 rounded-md bg-muted/50 px-2.5 py-1.5">
            <span className="text-xs font-medium text-muted-foreground">Request ID </span>
            <code className="break-all font-mono text-xs text-foreground">{shortExecutionId}</code>
          </div>
          {unavailable ? (
            <Button type="button" asChild>
              <a href="/">Go home</a>
            </Button>
          ) : done ? (
            <CopyButton
              value={returnPromptFor(variant, status.action)}
              label="Copy prompt"
              className="h-9 px-4"
              onCopy={() => trackEvent("resume_return_prompt_copied", { action: status.action })}
            />
          ) : (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                disabled={!canSubmit}
                onClick={() => void submit("cancel")}
              >
                {busy && status.action === "cancel" ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <X className="size-4" aria-hidden="true" />
                )}
                {labels.cancel}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!canSubmit}
                onClick={() => void submit("decline")}
              >
                {busy && status.action === "decline" ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <X className="size-4" aria-hidden="true" />
                )}
                {labels.decline}
              </Button>
              <Button type="button" disabled={!canSubmit} onClick={() => void submit("accept")}>
                {busy && status.action === "accept" ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="size-4" aria-hidden="true" />
                )}
                {labels.accept}
              </Button>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

function PendingRequestDetails({
  interaction,
  approvalFields,
  variant,
  persist,
  onPersistChange,
}: {
  interaction: PausedInteractionView | null;
  approvalFields: ReactNode;
  variant: RequestVariant;
  persist: string;
  onPersistChange: (persist: string) => void;
}) {
  if (!interaction) {
    return <div className="text-sm text-muted-foreground">No pending request details found.</div>;
  }

  const parsed = parseApprovalMessage(interaction.message, interaction.address);
  // Approval-gate messages ("Approve <tool>?...") are already summarized by the
  // header, banner, and tool section; only tool-authored text belongs here.
  const message = parsed.description ?? "";

  return (
    <div className="space-y-5">
      {variant !== "approval" && message.length > 0 && (
        <p className="whitespace-pre-line break-words text-sm leading-6 text-foreground">
          {message}
        </p>
      )}

      {variant === "approval" && (
        <div className="space-y-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm leading-6 text-amber-900 dark:text-amber-100">
          {parsed.description ? (
            <p className="whitespace-pre-line break-words">{parsed.description}</p>
          ) : parsed.policyPattern ? (
            <p>A policy requires your approval for this action.</p>
          ) : (
            <p>This action needs your approval before it can run.</p>
          )}
        </div>
      )}

      {interaction.address ? (
        <ApprovalToolDetails
          address={interaction.address}
          args={interaction.args}
          showEmptyArguments={variant === "approval"}
          toolLabel={variant === "approval" ? "What will run" : "Tool"}
        />
      ) : (
        <>
          {variant === "approval" && (
            <div className="break-words text-base font-semibold text-foreground">
              {interaction.title}
            </div>
          )}
          <ArgumentsSection
            args={interaction.args}
            inputSchema={null}
            showEmpty={variant === "approval"}
          />
        </>
      )}

      {interaction.url && (
        <div className="space-y-1.5">
          <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Link
          </div>
          <Button type="button" variant="outline" size="sm" asChild>
            <a href={interaction.url} target="_blank" rel="noreferrer">
              <ExternalLink className="size-4" aria-hidden="true" />
              Open link
            </a>
          </Button>
        </div>
      )}

      {approvalFields && (
        <section className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Your response
          </div>
          <div className="rounded-md border border-border bg-muted/30 p-3">{approvalFields}</div>
        </section>
      )}

      {interaction.offeredPersistence.length > 0 && (
        <div className="space-y-1.5">
          <Label htmlFor="resume-approval-persist">Remember this approval</Label>
          <NativeSelect
            id="resume-approval-persist"
            value={persist}
            onChange={(event) => onPersistChange(event.target.value)}
          >
            <NativeSelectOption value="">Just this once</NativeSelectOption>
            {interaction.offeredPersistence.map((scope) => (
              <NativeSelectOption key={scope} value={scope}>
                {persistenceLabel[scope] ?? scope}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      )}

      <TechnicalDetails
        address={interaction.address}
        args={interaction.args}
        message={interaction.message}
        policyPattern={parsed.policyPattern}
      />
    </div>
  );
}

function ApprovalToolDetails({
  address,
  args,
  showEmptyArguments,
  toolLabel,
}: {
  address: string;
  args: unknown;
  showEmptyArguments: boolean;
  toolLabel: string;
}) {
  const schemaResult = useAtomValue(toolSchemaAtom(ToolAddress.make(address)));
  const schema = AsyncResult.isSuccess(schemaResult) ? schemaResult.value : null;

  return (
    <>
      <ToolSummary
        address={address}
        label={toolLabel}
        name={schema?.name}
        description={schema?.description}
      />
      <ArgumentsSection
        args={args}
        inputSchema={schema?.inputSchema}
        schemaDefinitions={schema?.schemaDefinitions}
        showEmpty={showEmptyArguments}
      />
    </>
  );
}

function ToolSummary({
  address,
  label,
  name,
  description,
}: {
  address: string;
  label: string;
  name?: string;
  description?: string;
}) {
  const displayName = toolDisplayName(address, name);
  const cleanDescription = description?.trim() ?? "";
  const parts = parseToolAddressDisplay(address);
  const context =
    parts.integration && parts.integration !== "executor"
      ? [parts.integration, parts.connection]
          .filter((part): part is string => Boolean(part))
          .map((part) => humanizeIdentifier(part))
          .join(" · ")
      : null;

  return (
    <section className="space-y-1.5">
      <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="break-words text-base font-semibold text-foreground">{displayName}</div>
      {cleanDescription.length > 0 && (
        <p className="whitespace-pre-line break-words text-sm leading-6 text-muted-foreground">
          {cleanDescription}
        </p>
      )}
      {context && <div className="text-xs text-muted-foreground">{context}</div>}
    </section>
  );
}

function ArgumentsSection({
  args,
  inputSchema,
  schemaDefinitions,
  showEmpty,
}: {
  args: unknown;
  inputSchema: unknown;
  schemaDefinitions?: unknown;
  showEmpty: boolean;
}) {
  const entries = isRecord(args) ? Object.entries(args) : null;
  const isEmpty =
    args === undefined ||
    (entries !== null && entries.length === 0) ||
    (Array.isArray(args) && args.length === 0);
  if (isEmpty && !showEmpty) return null;

  return (
    <section className="space-y-2">
      <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Arguments
      </div>
      {isEmpty ? (
        <p className="text-sm text-muted-foreground">No arguments</p>
      ) : (
        <div className="rounded-md border border-border bg-background p-3">
          {entries ? (
            <dl className="space-y-3">
              {entries.map(([key, value]) => (
                <ArgumentRow
                  key={key}
                  name={key}
                  value={value}
                  propertySchema={propertySchemaFor(inputSchema, key, schemaDefinitions)}
                />
              ))}
            </dl>
          ) : (
            <ArgumentValue value={args} schema={null} />
          )}
        </div>
      )}
    </section>
  );
}

function TechnicalDetails({
  address,
  args,
  message,
  policyPattern,
}: {
  address: string | null;
  args: unknown;
  message: string;
  policyPattern: string | null;
}) {
  const hasArgs =
    args !== undefined &&
    !(isRecord(args) && Object.keys(args).length === 0) &&
    !(Array.isArray(args) && args.length === 0);

  return (
    <details className="rounded-md border border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer font-medium hover:text-foreground">
        Technical details
      </summary>
      <dl className="mt-2 space-y-2">
        {address && (
          <div>
            <dt className="font-medium text-foreground">Tool address</dt>
            <dd className="break-all font-mono">{address}</dd>
          </div>
        )}
        {policyPattern && (
          <div>
            <dt className="font-medium text-foreground">Matched policy</dt>
            <dd className="break-all font-mono">{policyPattern}</dd>
          </div>
        )}
        {hasArgs && (
          <div>
            <dt className="font-medium text-foreground">Raw arguments</dt>
            <dd>
              <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background p-3 font-mono text-xs leading-5 text-foreground">
                {prettyJson(args)}
              </pre>
            </dd>
          </div>
        )}
        <div>
          <dt className="font-medium text-foreground">Raw request message</dt>
          <dd>
            <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background p-3 font-mono text-xs leading-5 text-foreground">
              {message}
            </pre>
          </dd>
        </div>
      </dl>
    </details>
  );
}

function ArgumentRow({
  name,
  value,
  propertySchema,
}: {
  name: string;
  value: unknown;
  propertySchema: JsonSchemaObject | null;
}) {
  const label = argumentLabel(name, propertySchema);
  const description = argumentDescription(propertySchema);

  return (
    <div className="space-y-1">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      {description && <p className="text-xs leading-5 text-muted-foreground">{description}</p>}
      <dd className="break-words text-sm text-foreground">
        <ArgumentValue value={value} schema={propertySchema} />
      </dd>
    </div>
  );
}

function ArgumentValue({
  value,
  schema,
  depth = 0,
}: {
  value: unknown;
  schema: JsonSchemaObject | null;
  depth?: number;
}) {
  if (value === null || value === undefined) {
    return <span className="italic text-muted-foreground">None</span>;
  }

  if (typeof value === "boolean") {
    return <span>{value ? "Yes" : "No"}</span>;
  }

  if (typeof value === "number" || typeof value === "bigint") {
    return <span className="font-mono">{String(value)}</span>;
  }

  if (typeof value === "string") {
    const label = enumValueLabel(schema, value) ?? value;
    if (label.length > 80 || label.includes("\n")) {
      return (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 p-3 font-mono text-xs leading-5 text-foreground">
          {label}
        </pre>
      );
    }
    return <span className="break-words">{label}</span>;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="italic text-muted-foreground">None</span>;
    }
    return (
      <ul className="list-disc space-y-1 pl-4">
        {value.map((item, index) => (
          <li key={index} className="break-words">
            <ArgumentValue value={item} schema={null} depth={depth + 1} />
          </li>
        ))}
      </ul>
    );
  }

  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      return <span className="italic text-muted-foreground">None</span>;
    }
    if (depth >= 2) {
      return (
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 p-3 font-mono text-xs leading-5 text-foreground">
          {prettyJson(value)}
        </pre>
      );
    }
    return (
      <dl className="space-y-2 border-l border-border pl-3">
        {entries.map(([key, nested]) => (
          <div key={key} className="space-y-1">
            <dt className="text-xs font-medium text-muted-foreground">{humanizeIdentifier(key)}</dt>
            <dd className="break-words text-sm text-foreground">
              <ArgumentValue value={nested} schema={null} depth={depth + 1} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }

  return <span className="break-words">{String(value)}</span>;
}
