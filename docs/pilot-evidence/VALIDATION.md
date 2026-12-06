# Pilot validation

The reference application from [example PR #6](https://github.com/dac-plane/dac-plane-example/pull/6) ran against
dac-plane [v0.7.0](https://github.com/dac-plane/dac-plane/releases/tag/v0.7.0), with Codex and E2B. The
[browser walkthrough](README.md) shows the UI. The [live smoke transcript](live-smoke.txt) and
[lifecycle events](lifecycle-events.tsv) record what the run observed.

## Screenshot index

| Screenshot | Walkthrough section | What to look for |
| --- | --- | --- |
| [01 Task form](01-task-form.png) | [Delegate a task](README.md#delegate-a-task) | A browser draft with the agent, objective, criteria, deadline, and budget. The smoke script submitted the live task. |
| [02 Question pending](02-question-pending.png) | [Answer a Codex question](README.md#answer-a-codex-question) | Attention displays the live question with an empty answer and a disabled send button. |
| [03 Answer selected](03-answer-selected.png) | [Answer a Codex question](README.md#answer-a-codex-question) | Selecting Testing fills the answer and enables the send button. The smoke script submitted the answer. |
| [04 Task history](04-task-history.png) | [Follow the task and inspect its result](README.md#follow-the-task-and-inspect-its-result) | The attempt waits for input, receives the answer, and resumes. |
| [05 Accepted review](05-accepted-review.png) | [Follow the task and inspect its result](README.md#follow-the-task-and-inspect-its-result) | The accepted revision lists the text artifact. The browser opens its preview and downloads it. |
| [06 Cancelled task](06-cancelled-task.png) | [Cancel a separate task](README.md#cancel-a-separate-task) | A separate task reaches `cancelled` after the runtime and environment stop. |
| [07 Stalled provisioning](07-stalled-provisioning.png) | [See a stalled provisioning attempt](README.md#see-a-stalled-provisioning-attempt) | An earlier run stays in provisioning with an uncertain provider operation. |

## Live endpoints

The smoke script and browser used the example server. The endpoint links lead to the server handlers or the
[vendored Surface API contract](../../packages/surface-client/contract/openapi/surface-v1.json). The example
relays tenant routes under `/api`, so the contract defines those paths without that prefix.

### Example server

| Endpoint | Exercised by | Observed result |
| --- | --- | --- |
| [`GET /readyz`](../../apps/server/src/app.ts#L36) | Smoke script | Returned `200` before work began. |
| [`GET /api/config`](../../apps/server/src/app.ts#L51) | Smoke script and browser | Returned the tenant and configured runtime and environment provider IDs. |

### Tenant routes

The paths in this table are relative to `/api/v1/tenants/{tenant}` on the example server. Braces indicate
identifiers supplied by the caller.

| Method and path | Exercised by | Observed result |
| --- | --- | --- |
| [`GET /providers`](../../packages/surface-client/contract/openapi/surface-v1.json#L2311) | Smoke script | Listed the runtime and environment provider IDs from configuration. |
| [`GET /agents`](../../packages/surface-client/contract/openapi/surface-v1.json#L1077) | Browser and smoke script | The browser loaded the agent list for the form. The smoke script called the route with another tenant ID and got `404` from the example relay. |
| [`POST /agents`](../../packages/surface-client/contract/openapi/surface-v1.json#L1077) | Smoke script | Created the documentation reviewer with the configured providers. |
| [`POST /tasks`](../../packages/surface-client/contract/openapi/surface-v1.json#L14) | Smoke script | Submitted a review task and a separate task for cancellation. |
| [`GET /tasks?agent={agent}&limit=20`](../../packages/surface-client/contract/openapi/surface-v1.json#L14) | Manual API check | Found the successful and cancelled tasks for the smoke agent. |
| [`GET /tasks/{task}`](../../packages/surface-client/contract/openapi/surface-v1.json#L144) | Smoke script and browser | Read task and attempt states, the pending question, the review revision, and the final states. |
| [`GET /events`](../../packages/surface-client/contract/openapi/surface-v1.json#L817) | Browser | Opened the tenant event stream on the Attention page. |
| [`GET /tasks/{task}/events`](../../packages/surface-client/contract/openapi/surface-v1.json#L614) | Smoke script and browser | Opened the task event stream. Reconnecting with `Last-Event-ID` returned the same next event as the JSON query with `after` and `limit=1`. |
| [`GET /attention`](../../packages/surface-client/contract/openapi/surface-v1.json#L669) | Browser | Loaded the pending question into the Attention inbox. |
| [`GET /attention/{attention}/question`](../../packages/surface-client/contract/openapi/surface-v1.json#L2267) | Smoke script and browser | Loaded the prompt and options. The smoke script matched the response ETag to the pending question version. |
| [`POST /attention/{attention}/decisions`](../../packages/surface-client/contract/openapi/surface-v1.json#L744) | Smoke script | Submitted the selected answer and its digest with `If-Match`. The lifecycle records show the answer delivered and consumed. |
| [`GET /tasks/{task}/artifacts/{artifact}`](../../packages/surface-client/contract/openapi/surface-v1.json#L495) | Smoke script and browser | Read the artifact metadata, including its byte length and SHA-256. |
| [`GET /tasks/{task}/artifacts/{artifact}/content`](../../packages/surface-client/contract/openapi/surface-v1.json#L537) | Smoke script and browser | Returned the 499-byte text artifact. Both the smoke response and the browser download matched the recorded SHA-256. |
| [`POST /tasks/{task}/reviews`](../../packages/surface-client/contract/openapi/surface-v1.json#L338) | Smoke script | Accepted the result revision with `If-Match`. The task reached `succeeded`. |
| [`POST /tasks/{task}/cancel`](../../packages/surface-client/contract/openapi/surface-v1.json#L268) | Smoke script | Requested cancellation of the separate task. Its final state was `cancelled`. |

## Additional checks

- The [automated test log](unit-tests.txt) records 60 passing tests. The
  [decision tests](../../apps/web/test/decisions.test.tsx) cover command proposals at matching and stale request
  versions and the connector approval path. The live run exercised a Codex question.
- A separate outage check on the v0.7.0 pilot returned `503` from `/readyz` and a `502` problem document from the
  agents route while the control plane was stopped. Readiness recovered after restart. See the
  [verification notes in example PR #6](https://github.com/dac-plane/dac-plane-example/pull/6#verification).
- For the commands and pilot configuration, see the [setup guide](../setup.md) and
  [smoke script](../../scripts/pilot-smoke.mjs). The [downloaded review](downloaded-review.txt) is the file
  saved by the browser.
