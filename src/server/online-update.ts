import { randomUUID } from "node:crypto";
import { z } from "zod";

import { HttpError } from "../lib/auth";
import { prisma } from "../lib/db";
import { isNewerRelease, releaseTag, diagnosticsSchema, stageSchema, updateErrors, type UpdateError } from "../lib/online-update";

const settingKey = "platform.online-update";
const heartbeatTimeout = 90_000;
const claimTimeout = 45 * 60_000;
const jobSchema = z.object({
  id: z.uuid(),
  version: releaseTag,
  status: z.enum(["queued", "running", "success", "failed"]),
  changedAt: z.iso.datetime(),
  requestedAt: z.iso.datetime().optional(),
  notes: z.string().max(12000).optional(),
  stage: stageSchema.optional(),
  diagnostics: diagnosticsSchema.optional(),
  error: z.enum(Object.keys(updateErrors) as [UpdateError, ...UpdateError[]]).optional(),
});
const stateSchema = z.object({
  seenAt: z.iso.datetime().optional(),
  history: z.array(jobSchema).optional(),
  job: jobSchema.optional(),
});
export type UpdateJob = z.infer<typeof jobSchema>;
type UpdateState = z.infer<typeof stateSchema>;

export async function readUpdateState(): Promise<UpdateState> {
  const stored = await prisma.setting.findUnique({ where: { key: settingKey } });
  return stateSchema.parse(stored?.value ?? {});
}

export function isUpdaterConnected(state: UpdateState) {
  return !!state.seenAt && Date.now() - Date.parse(state.seenAt) < heartbeatTimeout;
}

const active = (job: UpdateState["job"]) => job?.status === "queued" || job?.status === "running";

async function changeState<T>(change: (state: UpdateState, now: string) => T): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('beesupport:online-update'))`;
    const stored = await tx.setting.findUnique({ where: { key: settingKey } });
    const state = stateSchema.parse(stored?.value ?? {});
    const output = change(state, new Date().toISOString());
    await tx.setting.upsert({
      where: { key: settingKey },
      create: { key: settingKey, value: state },
      update: { value: state },
    });
    return output;
  });
}

export async function requestUpdate(version: string, notes?: string) {
  await changeState((state, now) => {
    if (active(state.job))
      throw new HttpError(409, "已有更新任务，请等待完成。");
    if (!isUpdaterConnected(state))
      throw new HttpError(409, "服务器更新程序未连接。");
    if (state.job) state.history = [state.job, ...(state.history ?? [])].slice(0, 19);
    state.job = { id: randomUUID(), version, status: "queued", requestedAt: now, changedAt: now,
      ...(notes ? { notes: notes.slice(0, 12000) } : {}) };
  });
}

export async function claimUpdate() {
  return changeState((state, now) => {
    state.seenAt = now;
    const job = state.job;
    if (!job || (job.status !== "queued" && (
      job.status !== "running" || Date.parse(now) - Date.parse(job.changedAt) < claimTimeout
    ))) return null;
    delete job.stage;
    job.status = "running";
    job.changedAt = now;
    return { id: job.id, version: job.version };
  });
}

export async function reportUpdateStage(id: string, stage: z.infer<typeof stageSchema>) {
  await changeState((state, now) => {
    if (state.job?.id !== id || state.job.status !== "running") return;
    state.job.stage = stage;
    state.job.changedAt = state.seenAt = now;
  });
}

export async function finishUpdate(id: string, runningVersion: string, error?: UpdateError, diagnostics?: UpdateJob["diagnostics"]) {
  await changeState((state, now) => {
    const job = state.job;
    if (!job || job.id !== id || job.status !== "running") return;
    if (!error && job.version !== runningVersion)
      throw new Error("The installed version does not match the update request");
    state.seenAt = now;
    state.job = {
      ...job,
      status: error ? "failed" : "success",
      changedAt: now,
      ...(error ? { error } : {}),
      ...(diagnostics?.length ? { diagnostics } : {}),
    };
  });
}

export async function latestPublishedRelease(current: string, fresh = false) {
  try {
    const response = await fetch("https://api.github.com/repos/Creator2K/BeeSupport/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(4000),
      ...(fresh ? { cache: "no-store" as const } : { next: { revalidate: 60 } }),
    });
    if (!response.ok) {
      const limited = response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
      return { available: false as const, update: null, checkError: limited
        ? "GitHub 检查次数已达上限，请稍后重试。" : `GitHub 请求失败（HTTP ${response.status}）。` };
    }
    const release = z.object({
      tag_name: releaseTag,
      body: z.string().nullish(),
      draft: z.literal(false),
      prerelease: z.literal(false),
    }).parse(await response.json());
    const version = release.tag_name;
    return {
      available: true as const,
      update: isNewerRelease(version, current) ? {
        version,
        notes: release.body?.trim().slice(0, 12000) ?? "",
        url: `https://github.com/Creator2K/BeeSupport/releases/tag/${version}`,
      } : null,
    };
  } catch {
    return { available: false as const, update: null, checkError: "无法读取 GitHub 发布信息，请检查服务器网络后重试。" };
  }
}
