import type { Schemas } from "@dac-plane-example/surface-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { APIError, type Event, streamPath, surface, unwrap, useConfig, versioned } from "../api.ts";
import {
  formatTime,
  ProblemNotice,
  Section,
  StateBadge,
  StreamIndicator,
  shortID,
  useCommandKey,
} from "../components.tsx";
import { useEventStream } from "../events.ts";

type AttentionRequest = Schemas["attention-request.schema"];
type DecisionKind = Schemas["decision-request.schema"]["kind"];

const kindLabel: Record<AttentionRequest["kind"], string> = {
  question: "Question",
  action_approval: "Approval",
  authentication_handoff: "Sign-in needed",
  blocked_work: "Blocked",
};

type Answer = Schemas["answer.schema"];
type Decision = Schemas["decision-request.schema"];

export async function answerDigest(answer: Answer): Promise<string> {
  // RFC 8785 sorts property names by UTF-16 code unit. Serialize entries
  // individually so integer-like prompt IDs also keep that order.
  const entries = Object.keys(answer)
    .sort()
    .map((id) => `${JSON.stringify(id)}:${JSON.stringify(answer[id])}`);
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`{${entries.join(",")}}`),
  );
  const hex = [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex}`;
}

export function changesAttention(event: Event): boolean {
  return event.record_kind === "attention_request";
}

const missing = (error: unknown) => error instanceof APIError && error.status === 404;

function AttentionCard({ tenant, request }: { tenant: string; request: AttentionRequest }) {
  const queryClient = useQueryClient();
  const command = useCommandKey();
  const [answers, setAnswers] = useState(new Map<string, string>());
  const path = { tenant, attention: request.attention_id };
  const etag = `"${request.version}"`;
  const pending = request.state === "pending";
  const approval = request.kind === "action_approval";
  const question = useQuery({
    queryKey: ["question", tenant, request.attention_id, request.version],
    enabled: pending && request.kind === "question",
    retry: false,
    queryFn: async () =>
      versioned(
        await surface.GET("/v1/tenants/{tenant}/attention/{attention}/question", {
          params: { path },
        }),
      ),
  });
  const proposal = useQuery({
    queryKey: ["action-proposal", tenant, request.attention_id, request.version],
    enabled: pending && approval,
    retry: false,
    queryFn: async () => {
      const action = await surface.GET(
        "/v1/tenants/{tenant}/attention/{attention}/action-proposal",
        {
          params: { path },
        },
      );
      if (action.response.status !== 404) {
        return { kind: "action" as const, ...versioned(action) };
      }
      const connector = await surface.GET(
        "/v1/tenants/{tenant}/attention/{attention}/connector-call",
        {
          params: { path },
        },
      );
      return { kind: "connector" as const, ...versioned(connector) };
    },
  });
  const prompts = question.data?.value.question.prompts ?? [];
  const promptReady =
    question.data?.etag === etag && question.data.value.attention_version === request.version;
  const shown = proposal.data;
  const approvalReady =
    shown?.etag === etag &&
    shown.value.attention_version === request.version &&
    (shown.kind === "connector" || shown.value.action_digest === request.action_digest);

  const decide = useMutation({
    mutationFn: async (kind: DecisionKind) => {
      let body: Decision = { kind };
      if (kind === "answer") {
        const answer = Object.fromEntries(prompts.map(({ id }) => [id, [answers.get(id) ?? ""]]));
        body = { kind, answer, answer_digest: await answerDigest(answer) };
      }
      return unwrap(
        await surface.POST("/v1/tenants/{tenant}/attention/{attention}/decisions", {
          params: {
            path,
            header: { "Idempotency-Key": command.keyFor(body), "If-Match": etag },
          },
          body,
        }),
      );
    },
    onSuccess: () => {
      command.done();
      return queryClient.invalidateQueries({ queryKey: ["attention"] });
    },
  });

  return (
    <li className="row">
      <div className="row-main">
        <div>
          <strong>{kindLabel[request.kind]}</strong> <StateBadge state={request.state} /> ·{" "}
          <Link to={`/tasks/${request.task_id}`}>task {shortID(request.task_id)}</Link>
        </div>
        <p className="muted">
          Asked {formatTime(request.created_at)} · expires {formatTime(request.expires_at)}
        </p>
        {approvalReady && shown.kind === "action" ? (
          <div className="proposal">
            <p>
              <code>{shown.value.proposal.action}</code>
            </p>
            <pre className="mono">{shown.value.proposal.command ?? shown.value.proposal.path}</pre>
            {shown.value.proposal.cwd ? (
              <p>
                Working directory: <code>{shown.value.proposal.cwd}</code>
              </p>
            ) : null}
            {shown.value.scope ? (
              <p>
                Scope:{" "}
                <code>
                  {shown.value.scope.class}
                  {shown.value.scope.target ? `: ${shown.value.scope.target}` : ""}
                </code>
              </p>
            ) : null}
            <p className="muted mono">{shown.value.action_digest}</p>
          </div>
        ) : null}
        {approvalReady && shown.kind === "connector" ? (
          <div className="proposal">
            <p>
              Connector call <code>{shown.value.tool}</code> on connection{" "}
              <span className="mono">{shortID(shown.value.connection_id)}</span>
            </p>
            <pre className="mono">{JSON.stringify(shown.value.input, null, 2)}</pre>
            <p className="muted mono">{shown.value.input_digest}</p>
          </div>
        ) : null}
        {missing(proposal.error) ? (
          <p className="muted">Proposal details are unavailable.</p>
        ) : (
          <ProblemNotice error={proposal.error} />
        )}
        {missing(question.error) ? (
          <p className="muted">Question text is unavailable.</p>
        ) : (
          <ProblemNotice error={question.error} />
        )}
        {(question.data && !promptReady) || (shown && !approvalReady) ? (
          <p className="problem">The request changed. Refresh before deciding.</p>
        ) : null}
      </div>
      {pending && approval ? (
        <div className="actions">
          <button
            type="button"
            disabled={!approvalReady || decide.isPending}
            onClick={() => decide.mutate("approve_once")}
          >
            Approve once
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!approvalReady || decide.isPending}
            onClick={() => {
              if (window.confirm("Approve this action standing, for later requests too?")) {
                decide.mutate("approve_standing");
              }
            }}
          >
            Always approve
          </button>
        </div>
      ) : null}
      {pending && promptReady ? (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            decide.mutate("answer");
          }}
        >
          {prompts.map((prompt) => {
            const setAnswer = (value: string) =>
              setAnswers((current) => new Map(current).set(prompt.id, value));
            const field = `${request.attention_id}-${prompt.id}`;
            return (
              <div key={prompt.id}>
                {prompt.header ? <strong>{prompt.header}</strong> : null}
                <label htmlFor={field}>
                  {prompt.text}
                  {prompt.options?.length && !prompt.other ? (
                    <select
                      id={field}
                      required
                      value={answers.get(prompt.id) ?? ""}
                      onChange={(event) => setAnswer(event.target.value)}
                    >
                      <option value="">Choose an answer</option>
                      {prompt.options.map(({ label, description }) => (
                        <option key={label} value={label}>
                          {description ? `${label}: ${description}` : label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <textarea
                      id={field}
                      required
                      maxLength={2048}
                      rows={2}
                      value={answers.get(prompt.id) ?? ""}
                      onChange={(event) => setAnswer(event.target.value)}
                    />
                  )}
                </label>
                {prompt.other && prompt.options?.length ? (
                  <div className="actions">
                    {prompt.options.map(({ label, description }) => (
                      <button
                        key={label}
                        type="button"
                        className="secondary"
                        title={description}
                        onClick={() => setAnswer(label)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
          <button
            type="submit"
            disabled={decide.isPending || !prompts.every(({ id }) => answers.get(id)?.trim())}
          >
            Send answer
          </button>
        </form>
      ) : null}
      {pending ? (
        <button
          type="button"
          className="danger"
          disabled={decide.isPending}
          onClick={() => decide.mutate("deny")}
        >
          Deny
        </button>
      ) : null}
      {decide.data ? (
        <p className="muted">
          Decided: {decide.data.kind.replaceAll("_", " ")} ({decide.data.state})
        </p>
      ) : null}
      <ProblemNotice error={decide.error} />
    </li>
  );
}

export function AttentionPage() {
  const config = useConfig();
  const tenant = config.data?.tenant;
  const queryClient = useQueryClient();
  const attention = useQuery({
    queryKey: ["attention", tenant],
    enabled: tenant !== undefined,
    queryFn: async () =>
      unwrap(
        await surface.GET("/v1/tenants/{tenant}/attention", {
          params: { path: { tenant: tenant ?? "" } },
        }),
      ).attention,
  });
  const stream = useEventStream(tenant ? streamPath(tenant) : undefined, {
    onEvent: (event) => {
      if (changesAttention(event)) {
        void queryClient.invalidateQueries({ queryKey: ["attention"] });
      }
    },
    onReset: () => void queryClient.invalidateQueries({ queryKey: ["attention"] }),
  });

  if (config.error) return <ProblemNotice error={config.error} />;
  if (!tenant) return <p className="muted">Loading…</p>;
  return (
    <Section title="Waiting on you" actions={<StreamIndicator state={stream} />}>
      <ProblemNotice error={attention.error} />
      {attention.isSuccess && attention.data.length === 0 ? (
        <p className="muted">Nothing is waiting on you.</p>
      ) : null}
      <ul className="list">
        {(attention.data ?? []).map((request) => (
          <AttentionCard
            key={`${request.attention_id}:${request.version}`}
            tenant={tenant}
            request={request}
          />
        ))}
      </ul>
    </Section>
  );
}
