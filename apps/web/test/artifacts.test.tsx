import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { agent, config, renderAt, tenant } from "./render.tsx";
import { api } from "./setup.ts";

const json = (body: unknown, init: ResponseInit = {}) => Response.json(body, init);
const task = "01a1e8b0-4068-7981-8fe2-396bf00583a5";
const artifact = "01a1e8b0-7a8d-7414-84bd-fb72ccd30e22";
const review = "# Review\n\n<script>alert(1)</script> is shown as text.\n";

function serve(record: { media_type: string; size: number }) {
  api.handle = (r) => {
    const path = new URL(r.url).pathname;
    const base = `/api/v1/tenants/${tenant}/tasks/${task}`;
    if (path === "/api/config") return json(config);
    if (path === `/api/v1/tenants/${tenant}/agents`) return json({ agents: [agent()] });
    if (path === `${base}/artifacts/${artifact}`) {
      return json({
        artifact_id: artifact,
        tenant_id: tenant,
        task_id: task,
        attempt_id: "01a1e8b0-4068-7981-8fe2-000000000001",
        operation_id: "01a1e8b0-4068-7981-8fe2-000000000002",
        producer_id: "01a1e8b0-4068-7981-8fe2-000000000003",
        kind: "agent_claim",
        digest: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
        writer_epoch: 1,
        ...record,
      });
    }
    if (path === `${base}/artifacts/${artifact}/content`) {
      return new Response(review, { headers: { "content-type": record.media_type } });
    }
    if (path === base) {
      return json(
        {
          task: {
            task_id: task,
            tenant_id: tenant,
            owner_id: agent().created_by,
            objective: "Review the repository",
            acceptance_criteria: [],
            state: "ready_for_review",
            version: 7,
            created_at: "2026-11-17T10:00:00Z",
            updated_at: "2026-11-17T10:00:01Z",
          },
          open_attention: [],
          revisions: [
            {
              revision: {
                revision_id: "01a1e8b0-7a8d-7414-84bd-fb72ccd30e21",
                tenant_id: tenant,
                task_id: task,
                attempt_id: "01a1e8b0-4068-7981-8fe2-000000000001",
                number: 1,
                artifact_ids: [artifact],
                verification_ids: [],
                created_at: "2026-11-17T10:05:00Z",
              },
              reviews: [],
            },
          ],
        },
        { headers: { etag: '"7"' } },
      );
    }
    return new Response(null, { status: 404 });
  };
}

describe("a result's artifacts", () => {
  afterEach(cleanup);

  it("shows the record and reads a text artifact as text", async () => {
    serve({ media_type: "text/markdown", size: 2048 });
    renderAt(`/tasks/${task}`, <App />);
    expect(await screen.findByText("agent claim")).toBeDefined();
    expect(screen.getByText(/text\/markdown · 2\.0 KiB/)).toBeDefined();
    const download = screen.getByRole("link", { name: "Download" });
    expect(download.getAttribute("href")).toBe(
      `/api/v1/tenants/${tenant}/tasks/${task}/artifacts/${artifact}/content`,
    );
    expect(download.hasAttribute("download")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Read" }));
    const text = await screen.findByText(/is shown as text/);
    expect(text.tagName).toBe("PRE");
    expect(text.textContent).toBe(review);
    expect(document.querySelector("script")).toBeNull();
  });

  it("offers a binary or large artifact only as a download", async () => {
    serve({ media_type: "application/zip", size: 5 * 1024 * 1024 });
    renderAt(`/tasks/${task}`, <App />);
    expect(await screen.findByText(/application\/zip · 5\.0 MiB/)).toBeDefined();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Read" })).toBeNull());
    expect(screen.getByRole("link", { name: "Download" })).toBeDefined();
  });
});
