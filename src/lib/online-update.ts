import { z } from "zod";

export const releaseTag = z.string().regex(/^v(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/);

export function isNewerRelease(candidate: string, current: string) {
  const currentParts = current.slice(1).split(".").map(Number);
  for (const [index, part] of candidate.slice(1).split(".").entries()) {
    const difference = Number(part) - currentParts[index];
    if (difference !== 0) return difference > 0;
  }
  return false;
}

export const updateErrors = {
  superseded: "服务器已启用更新的版本，原任务已结束。",
  download: "镜像准备失败，应用尚未切换。",
  startup: "新版启动失败，已恢复上一版应用。",
  pin: "保存部署配置失败。",
  rollback: "应用启动失败，请在服务器检查更新程序日志。",
} as const;

export type UpdateError = keyof typeof updateErrors;

export const updateStages = {
  asset: "下载 GitHub Releases 镜像包", checksum: "校验发布包 SHA-256", load: "导入发布镜像包", current: "读取当前容器", manifest: "获取官方镜像摘要", nju: "从南京大学镜像下载",
  ghcr: "从 GitHub 容器仓库下载", tag: "设置本地镜像标签", inspect: "检查本地镜像",
  version: "校验镜像版本", startup: "启动并检查新版应用", pin: "保存部署配置",
  rollback: "恢复上一版应用",
} as const;

export const updateCauses = {
  timeout: "操作超时", dns: "域名解析失败", tls: "TLS 证书验证失败",
  gateway: "镜像服务或网关返回 5xx", http502: "HTTP 502 Bad Gateway", http503: "HTTP 503 Service Unavailable", http504: "HTTP 504 Gateway Timeout", checksum: "发布包摘要与官方校验值不一致", denied: "访问被拒绝", limited: "镜像服务限流",
  space: "磁盘空间不足", missing: "未找到镜像或适用的清单", network: "网络连接失败",
  invalid: "官方摘要无效或不适用于 Linux amd64", mismatch: "镜像版本标签与目标版本不符",
  migrations: "新旧版本的数据库迁移不同，自动回退已停止",
  unhealthy: "容器未通过健康检查", failed: "命令执行失败，详见服务器日志",
} as const;

export const stageSchema = z.enum(Object.keys(updateStages) as [keyof typeof updateStages, ...(keyof typeof updateStages)[]]);
const diagnosticSchema = z.object({
  stage: stageSchema,
  cause: z.enum(Object.keys(updateCauses) as [keyof typeof updateCauses, ...(keyof typeof updateCauses)[]]),
  code: z.number().int().min(0).max(255),
  excerpt: z.string().regex(/^[ -~]{1,320}$/).optional(),
});
export const diagnosticsSchema = z.array(diagnosticSchema).max(12);

export function decodeDiagnostics(value = "") {
  if (!value) return [];
  return diagnosticsSchema.parse(value.split(",").map((entry) => {
    const [stage, cause, code, encoded, ...extra] = entry.split(":");
    const excerpt = encoded ? atob(z.base64().max(428).parse(encoded)) : undefined;
    return { stage, cause, ...(excerpt ? { excerpt } : {}), code: !extra.length && /^\d{1,3}$/.test(code ?? "") ? Number(code) : -1 };
  }));
}
