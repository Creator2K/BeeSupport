import assert from "node:assert/strict";
import test from "node:test";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import { HttpError, loadModule } from "./load-module.mjs";

const protocol = loadModule("src/lib/online-update.ts", { zod: { z } });
function service(initial = {}) {
  let value = initial;
  const tx = {
    $executeRaw: async () => {},
    setting: {
      findUnique: async () => ({ value: structuredClone(value) }),
      upsert: async ({ update }) => { value = structuredClone(update.value); },
    },
  };
  return loadModule("src/server/online-update.ts", {
    zod: { z }, "../lib/auth": { HttpError }, "../lib/online-update": protocol,
    "../lib/db": { prisma: { ...tx, $transaction: (work) => work(tx) } },
  });
}

test("old results survive retries and both failed registry attempts are retained", async () => {
  const api = service({ seenAt: new Date().toISOString() });
  await api.requestUpdate("v0.1.5", "更新内容");
  const job = await api.claimUpdate();
  await api.reportUpdateStage(job.id, "nju");
  assert.equal((await api.readUpdateState()).job.stage, "nju");
  await api.finishUpdate(job.id, "v0.1.4", "download", protocol.decodeDiagnostics("nju:http502:1,ghcr:timeout:124"));
  await api.requestUpdate("v0.1.6");
  const retry = await api.claimUpdate();
  await api.reportUpdateStage(job.id, "version");
  await api.finishUpdate(job.id, "v0.1.4", "startup");
  const state = await api.readUpdateState();
  assert.equal(state.job.id, retry.id);
  assert.equal(state.job.stage, undefined);
  assert.equal(state.history[0].status, "failed");
  assert.equal(state.history[0].notes, "更新内容");
  assert.deepEqual(state.history[0].diagnostics.map((x) => x.cause), ["http502", "timeout"]);
  await api.finishUpdate(retry.id, "v0.1.6");
  assert.equal((await api.readUpdateState()).job.status, "success");
});

test("old jobs without diagnostic metadata still render, and unknown codes are rejected", () => {
  const { UpdateJobDetails } = loadModule("src/app/admin/releases/update-job.tsx", {
    "react/jsx-runtime": jsx, "@/lib/online-update": protocol,
  });
  const job = { version: "v0.1.5", status: "failed", error: "download", changedAt: "2026-12-05T12:00:00Z" };
  const render = (extra) => renderToStaticMarkup(jsx.jsx(UpdateJobDetails, { job: { ...job, ...extra }, timezone: "Asia/Shanghai" }));
  assert.match(render({}), /没有上报分步错误/);
  const html = render({ diagnostics: protocol.decodeDiagnostics("nju:http502:1,ghcr:failed:1") });
  assert.match(html, /502 Bad Gateway/);
  assert.match(html, /GitHub 容器仓库/);
  assert.match(html, /journalctl/);
  assert.throws(() => protocol.decodeDiagnostics("nju:unexpected:1"));
  assert.throws(() => protocol.decodeDiagnostics("nju:http502:999"));
});

test("manual release checks fetch uncached notes and distinguish rate limiting", async (t) => {
  const api = service();
  const mock = t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(options.cache, "no-store");
    return Response.json({ tag_name: "v0.1.6", draft: false, prerelease: false, body: "本次发布内容" });
  });
  assert.equal((await api.latestPublishedRelease("v0.1.5", true)).update.notes, "本次发布内容");
  assert.equal((await api.latestPublishedRelease("v0.1.6", true)).update, null);
  mock.mock.mockImplementation(async () => new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } }));
  assert.match((await api.latestPublishedRelease("v0.1.5", true)).checkError, /次数已达上限/);
});
