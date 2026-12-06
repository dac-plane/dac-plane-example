# dac-plane example pilot evidence

This run exercised the reference application from [PR #6](https://github.com/dac-plane/dac-plane-example/pull/6)
against the published [dac-plane v0.7.0](https://github.com/dac-plane/dac-plane/releases/tag/v0.7.0) release,
using Codex and E2B.

Use the [validation index](VALIDATION.md) to find each screenshot, the tested endpoints, and their results.

## Delegate a task

The task form collects the agent, objective, acceptance criteria, deadline, and initial budget. This screenshot
shows a draft entered in the browser. The live smoke script submitted the task shown in the following screenshots.

![Task form filled in with a sample README review before submission](01-task-form.png)

## Answer a Codex question

The question appears in **Attention** while the task waits for input. **Send answer** becomes available once the
reviewer selects an option or enters an answer. The smoke script submitted the testing option.

![Pending Codex question with the answer field empty](02-question-pending.png)

![Testing option selected and Send answer enabled](03-answer-selected.png)

## Follow the task and inspect its result

The **Events** panel shows the task start, wait for input, and resume after Codex consumes the answer.

![Task event stream showing question creation, delivery, consumption, and work resuming](04-task-history.png)

The smoke script accepted the review and the task moved to `succeeded`. In the browser, **Read** opened the text
preview and **Download** saved the original 499-byte file. Its SHA-256 matched the value recorded by dac-plane.

![Accepted revision with the review opened in the browser](05-accepted-review.png)

## Cancel a separate task

The live smoke script requested cancellation during provisioning. The task reached `cancelled` after the control
plane confirmed the runtime and environment were stopped.

![Cancelled task with a terminated attempt and cancellation events](06-cancelled-task.png)

## See a stalled provisioning attempt

In an earlier run, the E2B adapter reported an uncertain provisioning outcome. The task stayed in
`provisioning`, and the provider operation appeared as `uncertain` in the event stream.

![Earlier task still provisioning with an uncertain provider operation](07-stalled-provisioning.png)

## Test evidence

- [Downloaded review](downloaded-review.txt) contains the file saved by the browser.
- [Live smoke test](live-smoke.txt) records resumed events, a question answered, a verified artifact, an accepted
  revision, and a separate task cancelled. It passed after restarting the disposable E2B adapter following two
  stalled provisioning attempts.
- [Lifecycle events](lifecycle-events.tsv) show question creation, delivery, consumption, and result acceptance.
- [Automated test log](unit-tests.txt) records 60 passing tests. Local checkout paths were removed.
