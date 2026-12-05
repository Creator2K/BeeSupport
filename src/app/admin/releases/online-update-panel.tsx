"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDownToLine, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { callClientAction } from "@/lib/client-action";
import { checkPublishedUpdate, requestOnlineUpdate } from "@/server/actions/online-update";
import type { latestPublishedRelease, UpdateJob } from "@/server/online-update";
import { UpdateJobDetails } from "./update-job";

type Publication = Awaited<ReturnType<typeof latestPublishedRelease>>;
type Props = {
  version: string;
  installedAt?: string;
  commit?: string;
  connected: boolean;
  image: boolean;
  published: Publication;
  timezone: string;
  job?: UpdateJob;
};

export function OnlineUpdatePanel({ version, installedAt, commit, connected, image, published, job, timezone }: Props) {
  const router = useRouter();
  const [checked, setChecked] = useState<Publication>();
  const [checking, check] = useTransition();
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const working = job?.status === "queued" || job?.status === "running";
  const publication = checked ?? published;
  const update = publication.update;

  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(timer);
  }, [router, working]);

  async function start() {
    if (!update || submitting) return;
    setSubmitting(true);
    const result = await callClientAction(() => requestOnlineUpdate(update.version), "更新请求失败，请稍后重试。");
    setSubmitting(false);
    setMessage(result.ok ? "" : result.error);
    if (result.ok) router.refresh();
  }

  function refresh() {
    check(async () => {
      try {
        setChecked(await checkPublishedUpdate());
        setMessage("");
        router.refresh();
      } catch { setMessage("检查更新失败，请重新登录或稍后再试。"); }
    });
  }

  return (
    <section aria-label="在线更新" className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-4 p-5">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">在线更新</h2>
          <p className="text-sm" aria-label={`当前版本 ${version}`}>当前版本 <strong className="font-mono">{version}</strong>
            {update && <> <span aria-hidden="true">→</span> <a className="font-mono text-primary underline" href={update.url}>{update.version}</a></>}
          </p>
          <p className="text-xs text-muted-foreground">{image ? "发布镜像" : "本地构建"}{installedAt && ` · 启用于 ${installedAt}`}{commit && ` · ${commit.slice(0, 12)}`}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={refresh} disabled={checking}><RefreshCw />{checking ? "检查中…" : "检查更新"}</Button>
          {update && <Button onClick={start} disabled={!connected || !image || working || submitting}>
            <ArrowDownToLine />{working || submitting ? "更新中…" : job?.status === "failed" && job.version === update.version ? "重试更新" : "立即更新"}
          </Button>}
        </div>
      </div>
      <div className="space-y-3 border-t px-5 py-4 text-sm">
        <div role="status" className="space-y-2">
          {job && <UpdateJobDetails job={job} timezone={timezone} />}
          {message && <p>{message}</p>}
          {!publication.available && <p>{publication.checkError}</p>}
          {publication.available && !update && <p>当前已是最新发布版本。</p>}
        </div>
        {update && <div className="space-y-2">
          <h3 className="font-medium">{update.version} 更新内容</h3>
          {update.notes ? <div className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words leading-relaxed text-muted-foreground">{update.notes}</div> :
            <a className="underline" href={update.url}>在 GitHub 查看发布说明</a>}
        </div>}
        <p className="text-xs text-muted-foreground">
          {!image ? "在线更新需要正式发布镜像。" : working ? "任务执行期间每 5 秒刷新状态。" : connected ? "服务器更新程序已连接。" : <>服务器更新程序未连接。<a className="underline" href="https://github.com/Creator2K/BeeSupport#启用后台在线更新">查看接入说明</a></>}
        </p>
      </div>
    </section>
  );
}
