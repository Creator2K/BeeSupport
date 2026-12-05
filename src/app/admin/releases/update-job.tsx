import { updateCauses, updateErrors, updateStages } from "@/lib/online-update";
import type { UpdateJob } from "@/server/online-update";

const statusText = { queued: "等待执行", running: "更新中", failed: "更新失败", success: "更新成功" };

export function UpdateJobDetails({ job, timezone }: { job: UpdateJob; timezone: string }) {
  const end = Date.parse(job.changedAt);
  const start = job.requestedAt ? Date.parse(job.requestedAt) : end - 45 * 60_000;
  const utc = (time: number) => new Date(time).toISOString().slice(0, 19).replace("T", " ") + " UTC";
  const command = `journalctl -u 'beesupport-update-*.service' --since '${utc(start - 5000)}' --until '${utc(end + 10000)}' --no-pager -o short-iso`;
  const time = new Intl.DateTimeFormat("zh-CN", { timeZone: timezone, dateStyle: "medium", timeStyle: "medium" });
  return (
    <article className={`space-y-2 rounded-lg border p-4 text-sm ${job.status === "failed" ? "border-destructive/30 bg-destructive/5" : "bg-muted/30"}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{job.version} · {statusText[job.status]}</h3>
        <time className="text-xs text-muted-foreground" dateTime={job.changedAt}>{time.format(end)}（{timezone}）</time>
      </div>
      {job.error && <p>{updateErrors[job.error]}</p>}
      {job.status === "running" && <p>{job.stage ? updateStages[job.stage] : "服务器已领取更新任务"}</p>}
      {job.status === "queued" && <p>等待服务器更新程序领取任务。</p>}
      {job.diagnostics?.length ? <ol className="list-decimal space-y-1 pl-5">
        {job.diagnostics.map(({ stage, cause, code, excerpt }, index) => (
          <li key={index}>{updateStages[stage]}：{updateCauses[cause]} <span className="text-muted-foreground">（退出码 {code}）</span>
            {excerpt && <code className="mt-1 block break-all text-xs text-muted-foreground">{excerpt}</code>}
          </li>
        ))}
      </ol> : job.status === "failed" && job.error !== "superseded" && (
        <p className="text-muted-foreground">这次任务没有上报分步错误，可从服务器日志查看 Docker 的原始报错。</p>
      )}
      {job.status === "failed" && <details>
        <summary className="cursor-pointer font-medium">查看这次更新的日志命令</summary>
        <pre className="mt-2 whitespace-pre-wrap break-all rounded-md bg-background p-3 text-xs"><code>{command}</code></pre>
      </details>}
    </article>
  );
}
