import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";

const origin = new URL(process.argv[2] ?? "http://127.0.0.1:3000").origin;
const deadline = Date.now() + 8 * 60_000;
const done = new Set(["succeeded", "cancelled", "failed", "rejected"]);
const digest = (data) => `sha256:${createHash("sha256").update(data).digest("hex")}`;
const terminal = createInterface({ input: stdin, output: stdout });
const fixture = "# Repo review fixture\n\nRun npm start to launch. Tests are not documented.\n";

async function http(path, options = {}) {
  return fetch(new URL(path, origin), {
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
    ...options,
  });
}

async function json(path, { body, etag } = {}) {
  const response = await http(
    path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            "idempotency-key": randomUUID(),
            ...(etag ? { "if-match": etag } : {}),
          },
          body: JSON.stringify(body),
        },
  );
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(`${path} returned ${response.status}: ${problem.title ?? "Unknown problem"}`);
  }
  return { value: await response.json(), etag: response.headers.get("etag") };
}

async function nextEvent(path, cursor) {
  const controller = new AbortController();
  const response = await http(path, {
    headers: { accept: "text/event-stream", ...(cursor ? { "last-event-id": cursor } : {}) },
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
  });
  assert.equal(response.status, 200);
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const lines = frame.split("\n");
        assert.ok(!lines.includes("event: reset"), "event cursor unexpectedly reset");
        if (lines.includes("event: lifecycle")) {
          const id = lines.find((line) => line.startsWith("id: "))?.slice(4);
          const data = JSON.parse(lines.find((line) => line.startsWith("data: ")).slice(6));
          assert.ok(id);
          return { id, data };
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
    throw new Error("Event stream closed before delivering a lifecycle event");
  } finally {
    controller.abort();
  }
}

async function respond(base, request) {
  const path = `${base}/attention/${request.attention_id}`;
  const etag = `"${request.version}"`;
  let body;
  if (request.kind === "question") {
    const view = await json(`${path}/question`);
    assert.equal(view.etag, etag);
    const entries = [];
    for (const prompt of view.value.question.prompts) {
      console.log(prompt.text, prompt.options?.map(({ label }) => label).join(" | ") ?? "");
      const answer = await terminal.question("Answer: ");
      assert.ok(answer.trim());
      entries.push([prompt.id, [answer]]);
    }
    entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    const canonical = `{${entries.map(([id, answer]) => `${JSON.stringify(id)}:${JSON.stringify(answer)}`).join(",")}}`;
    body = {
      kind: "answer",
      answer: Object.fromEntries(entries),
      answer_digest: digest(canonical),
    };
  } else {
    assert.equal(request.kind, "action_approval");
    const view = await json(`${path}/action-proposal`);
    assert.equal(view.etag, etag);
    assert.equal(view.value.action_digest, request.action_digest);
    assert.equal(view.value.attention_version, request.version);
    console.log("Proposed action:", JSON.stringify(view.value.proposal));
    const approve = await terminal.question('Type "approve" to allow this action once: ');
    body = { kind: approve === "approve" ? "approve_once" : "deny" };
  }
  await json(`${path}/decisions`, { body, etag });
  console.log(`Recorded ${body.kind} at attention version ${request.version}`);
}

async function waitFor(path, until, base) {
  const seen = new Set();
  while (Date.now() < deadline) {
    const result = await json(path);
    const { task, open_attention: attention, attempt } = result.value;
    if (task.state === until) return { ...result, decisions: seen.size };
    if (done.has(task.state)) {
      throw new Error(
        `Task reached ${task.state} (attempt: ${attempt?.state ?? "none"}), expected ${until}`,
      );
    }
    for (const request of attention) {
      if (request.state !== "pending" || seen.has(request.attention_id)) continue;
      if (base) await respond(base, request);
      seen.add(request.attention_id);
    }
    await delay(1_000);
  }
  throw new Error(`Timed out waiting for task state ${until}`);
}

async function verifyArtifact(taskPath, revision) {
  for (const artifact of revision.artifact_ids) {
    const path = `${taskPath}/artifacts/${artifact}`;
    const metadata = (await json(path)).value;
    const response = await http(`${path}/content`);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.byteLength, metadata.size);
    assert.equal(digest(bytes), metadata.digest);
    if (bytes.toString().includes("EXAMPLE-PILOT-REVIEW")) {
      console.log(`Downloaded review artifact (${bytes.length} bytes, SHA-256 matched)`);
      return;
    }
  }
  throw new Error("No result artifact contained the review marker");
}

async function run() {
  assert.equal((await http("/readyz")).status, 200, "Start the pilot with just up");
  const { tenant, defaults } = (await json("/api/config")).value;
  const base = `/api/v1/tenants/${tenant}`;
  const providers = (await json(`${base}/providers`)).value.providers;
  assert.ok(providers.some((provider) => provider.provider_id === defaults.runtime_provider_id));
  assert.ok(
    providers.some((provider) => provider.provider_id === defaults.environment_provider_id),
  );
  const refused = await http(`${base.replace(tenant, randomUUID())}/agents`);
  assert.equal(refused.status, 404, "example relay must refuse another tenant");
  const agent = (
    await json(`${base}/agents`, {
      body: {
        name: `Pilot smoke ${randomUUID().slice(0, 8)}`,
        role: "Documentation reviewer",
        provider_id: defaults.runtime_provider_id,
        environment_provider_id: defaults.environment_provider_id,
      },
    })
  ).value;
  const submit = (objective) =>
    json(`${base}/tasks`, {
      body: {
        agent_id: agent.agent_id,
        objective,
        acceptance_criteria: [
          "Write review.txt containing EXAMPLE-PILOT-REVIEW and a documentation finding.",
        ],
        demand: "person",
        deadline: new Date(Date.now() + 30 * 60_000).toISOString(),
        unit: "tokens",
        ceiling: 30_000,
        amount: 15_000,
      },
    });
  const review =
    await submit(`Review this seeded repository README for onboarding gaps:\n\n${fixture}
Before writing the review, use the native request_user_input tool to ask whether to focus on installation or testing. If that tool is unavailable, request one-time approval for a simple shell command to write the review. Do not fetch other data.
Write EXAMPLE-PILOT-REVIEW and your finding to /workspace/review.txt.`);
  const task = review.value.task.task_id;
  const taskPath = `${base}/tasks/${task}`;
  console.log(`Submitted review task ${task}`);
  const eventPath = `${taskPath}/events`;
  const first = await nextEvent(eventPath);
  const resumed = await nextEvent(eventPath, first.id);
  const next = await json(`${eventPath}?after=${encodeURIComponent(first.id)}&limit=1`);
  assert.equal(resumed.id, next.value.events[0].cursor);
  assert.equal(resumed.data.task_id, task);
  console.log("Reconnected with Last-Event-ID and received the next lifecycle event");

  const ready = await waitFor(taskPath, "ready_for_review", base);
  if (ready.decisions === 0) {
    console.log("This provider run raised no attention request.");
  }
  const { revision } = ready.value.revisions.at(-1);
  await verifyArtifact(taskPath, revision);
  await json(`${taskPath}/reviews`, {
    etag: ready.etag,
    body: { revision_id: revision.revision_id, disposition: "accept" },
  });
  await waitFor(taskPath, "succeeded");
  console.log("Accepted the result revision; the task succeeded");

  const cancellation = await submit("Wait for further instruction before starting the review.");
  const cancelPath = `${base}/tasks/${cancellation.value.task.task_id}`;
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await json(cancelPath);
    const cancelled = await http(`${cancelPath}/cancel`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
        "if-match": current.etag,
      },
      body: "{}",
    });
    if (cancelled.ok) break;
    assert.equal(cancelled.status, 412, "cancel failed unexpectedly");
    assert.ok(attempt < 5, "task version kept changing during cancellation");
  }
  await waitFor(cancelPath, "cancelled");
  console.log("Cancelled a separate task");
}

try {
  await run();
} finally {
  terminal.close();
}
