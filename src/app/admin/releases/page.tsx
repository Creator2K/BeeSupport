import { PageHeader } from "@/components/admin/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { requirePlatformPage } from "@/lib/platform-page";
import { releaseNotes } from "@/lib/release-notes";
import { getAppRelease } from "@/server/release-deployment";
import { isUpdaterConnected, latestPublishedRelease, readUpdateState } from "@/server/online-update";
import { OnlineUpdatePanel } from "./online-update-panel";
import { UpdateJobDetails } from "./update-job";

export const metadata = { title: "版本更新记录" };
export const dynamic = "force-dynamic";

export default async function ReleasesPage() {
  await requirePlatformPage();
  const [release, history, state] = await Promise.all([
    getAppRelease(),
    prisma.releaseDeployment.findMany({ orderBy: { id: "desc" }, take: 51 }),
    readUpdateState(),
  ]);
  const published = await latestPublishedRelease(release.version);
  const latest = history[0];
  const installed = latest && release.image?.version === latest.version && release.image.commit === latest.commit;
  const timezone = env.REPORT_TIMEZONE;
  const time = new Intl.DateTimeFormat("zh-CN", { timeZone: timezone, dateStyle: "medium", timeStyle: "medium" });
  const jobs = state.job ? [state.job, ...(state.history ?? [])] : state.history ?? [];

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5">
      <PageHeader title="版本更新记录" />
      <OnlineUpdatePanel
        key={release.version}
        version={release.version}
        installedAt={installed ? time.format(latest.startedAt) : undefined}
        commit={release.image?.commit}
        published={published}
        connected={isUpdaterConnected(state)}
        image={!!release.image}
        job={state.job}
        timezone={timezone}
      />
      <Tabs defaultValue="notes">
        <TabsList aria-label="版本记录" variant="line">
          <TabsTrigger value="notes">版本说明</TabsTrigger>
          <TabsTrigger value="jobs">更新任务</TabsTrigger>
          <TabsTrigger value="deployments">部署历史</TabsTrigger>
        </TabsList>
        <TabsContent value="notes" className="divide-y rounded-xl border bg-card">
          {releaseNotes.map(({ version, title, changes }) => (
            <details key={version} open={version === release.version} className="px-4 py-3">
              <summary className="cursor-pointer text-sm font-medium">
                <span className="mr-2 font-mono">{version}</span>{title}
              </summary>
              <ul className="mt-3 list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted-foreground">
                {changes.map((change) => <li key={change}>{change}</li>)}
              </ul>
            </details>
          ))}
        </TabsContent>
        <TabsContent value="jobs" className="space-y-3">
          {jobs.length ? jobs.map((job) => <div key={job.id} className="space-y-2">
            <UpdateJobDetails job={job} timezone={timezone} />
            <details className="px-4 text-sm"><summary className="cursor-pointer">查看 {job.version} 更新内容</summary>
              {job.notes ? <p className="mt-2 whitespace-pre-wrap break-words">{job.notes}</p> : releaseNotes.some((note) => note.version === job.version) ?
                <ul className="mt-2 list-disc pl-5">{releaseNotes.find((note) => note.version === job.version)?.changes.map((change) => <li key={change}>{change}</li>)}</ul> :
                <a href={`https://github.com/Creator2K/BeeSupport/releases/tag/${job.version}`} className="underline">查看该版本的 GitHub 发布说明</a>}
            </details>
          </div>) : <p className="rounded-xl border p-5 text-sm text-muted-foreground">暂无在线更新任务。</p>}
        </TabsContent>
        <TabsContent value="deployments" className="divide-y rounded-xl border bg-card">
          {history.length ? history.slice(0, 50).map((entry, index) => (
            <details key={entry.id} className="px-4 py-3">
              <summary className="cursor-pointer text-sm">
                <strong className="mr-3 font-mono">{entry.version}</strong>
                <span className="text-muted-foreground">启用于 {time.format(entry.startedAt)}</span>
              </summary>
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt>上一个版本</dt><dd>{history[index + 1]?.version ?? "—"}</dd>
                <dt>Git 提交</dt><dd className="break-all font-mono">{entry.commit}</dd>
                <dt>镜像构建时间</dt><dd>{time.format(entry.builtAt)}（{timezone}）</dd>
              </dl>
            </details>
          )) : <p className="p-5 text-sm text-muted-foreground">暂无部署记录。发布镜像首次启动后会记录启用时间。</p>}
        </TabsContent>
      </Tabs>
    </div>
  );
}
