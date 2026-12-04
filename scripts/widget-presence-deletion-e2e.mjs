import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { chromium } from "playwright";
import { useTestDatabase } from "./test-environment.mjs";
import { createTestResources } from "./realtime-test-helpers.mjs";

useTestDatabase();
const app = new URL(process.env.TEST_APP_URL).origin;
const resources = createTestResources();
const db = new PrismaClient();
resources.add(() => db.$disconnect());
const stamp = randomUUID();
try {
  const { id: tenantId } = await db.tenant.create({ data: { name: "Widget test", slug: stamp } });
  resources.add(() => db.tenant.delete({ where: { id: tenantId } }));
  const site = await db.site.create({ data: { tenantId, name: "Widget test", slug: stamp } });
  resources.add(() => db.site.delete({ where: { id: site.id } }));
  const email = `agent-${stamp}@example.test`;
  const password = randomUUID();
  const agent = await db.user.create({ data: {
    tenantId, email, name: "Widget agent", passwordHash: await bcrypt.hash(password, 4),
    sites: { create: { siteId: site.id } },
  } });
  resources.add(() => db.user.delete({ where: { id: agent.id } }));
  resources.add(() => db.auditLog.deleteMany({ where: { tenantId } }));

  const browser = await chromium.launch();
  resources.add(() => browser.close());
  const visitor = await browser.newContext({ locale: "zh-CN" });
  const staff = await browser.newContext({ locale: "zh-CN" });
  const host = await visitor.newPage();
  await host.route(`${app}/embed-test`, (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><script defer src="/widget.js?key=${site.publicKey}"></script>`,
  }));
  await host.goto(`${app}/embed-test`);
  await host.locator(".beesupport-launcher").click();
  const frame = host.frameLocator('iframe[title="在线客服"]');
  const status = (text) => frame.getByText(text, { exact: true }).waitFor({ timeout: 20_000 });
  await frame.locator("#visitor-email").waitFor();
  await status("客服不在线");

  async function post(path, data) {
    const response = await staff.request.post(app + path, { data });
    assert.equal(response.ok(), true, `${path}: ${response.status()}`);
    return response.json();
  }
  await post("/api/auth/login", { email, password });
  await post("/api/agent/status", { status: "ONLINE" });
  await status("客服在线");
  await post("/api/agent/status", { status: "OFFLINE" });
  await status("客服不在线");
  console.log("Anonymous open widget followed online and offline transitions");

  await frame.locator("#visitor-email").fill("visitor@example.test");
  await frame.locator('form button[type="submit"]').click();
  const input = frame.getByPlaceholder("输入消息…", { exact: true });
  await input.fill("Start this test conversation");
  const sent = host.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/widget/conversation" && response.request().method() === "POST");
  await input.press("Enter");
  assert.equal((await sent).ok(), true);
  await frame.getByText("Start this test conversation", { exact: true }).waitFor();
  const saved = await db.message.findFirstOrThrow({
    where: { conversation: { siteId: site.id }, sender: "VISITOR" },
  });
  const path = `/api/agent/conversations/${saved.conversationId}/messages`;
  const page = await staff.newPage();
  await page.goto(`${app}/agent?c=${saved.conversationId}`);
  await page.getByText(saved.body, { exact: true }).last().waitFor();
  await status("客服不在线");
  await post("/api/agent/status", { status: "ONLINE" });
  await status("客服在线");
  await post("/api/agent/status", { status: "AWAY" });
  await page.reload();
  await page.getByRole("button", { name: "离开", exact: true }).waitFor();
  await status("客服不在线");
  await post("/api/agent/status", { status: "ONLINE" });
  await status("客服在线");
  await input.fill("temporary visitor draft");
  const visitorTyping = page.getByText("对方正在输入…", { exact: true });
  await visitorTyping.waitFor();
  await visitorTyping.waitFor({ state: "hidden", timeout: 6500 });
  await input.fill("");
  const agentInput = page.getByPlaceholder("输入消息，Enter 发送，Shift+Enter 换行");
  await agentInput.fill("temporary agent draft");
  const agentTyping = frame.getByText("客服正在输入…", { exact: true });
  await agentTyping.waitFor();
  await agentInput.fill("");
  await agentTyping.waitFor({ state: "hidden", timeout: 1500 });
  const upload = await staff.request.post(app + "/api/agent/upload", { multipart: {
    siteId: site.id, conversationId: saved.conversationId,
    file: { name: "remove-me.txt", mimeType: "text/plain", buffer: Buffer.from("test") },
  } });
  assert.equal(upload.ok(), true);
  const { attachment } = await upload.json();
  const text = "Reply with removable attachment";
  const { messageId } = await post(path, { body: text, attachmentIds: [attachment.id] });
  await frame.getByText(text, { exact: true }).waitFor();
  const reply = page.getByText(text, { exact: true }).last();
  await reply.waitFor();
  const button = page.getByRole("button", { name: "删除", exact: true });
  page.once("dialog", (dialog) => dialog.dismiss());
  await button.click();
  assert.equal(await reply.isVisible(), true);
  page.once("dialog", (dialog) => dialog.accept());
  await button.click();
  await frame.getByText("消息已删除", { exact: true }).waitFor({ timeout: 8000 });
  await page.getByText("消息已删除", { exact: true }).waitFor();
  assert.equal(await frame.getByText(text, { exact: true }).count(), 0);
  assert.equal((await staff.request.get(app + attachment.url)).status(), 404);
  assert.equal((await staff.request.delete(app + path, { data: { messageId } })).status(), 200);
  assert.equal((await staff.request.delete(app + path, { data: { messageId: saved.id } })).status(), 403);
  const deleted = await db.message.findUniqueOrThrow({ where: { id: messageId } });
  assert.ok(deleted.deletedAt);
  assert.equal(deleted.body, "");
  assert.equal(await db.auditLog.count({ where: { targetId: messageId, action: "message.delete" } }), 1);
  const conversation = await db.conversation.findUniqueOrThrow({ where: { id: saved.conversationId } });
  assert.equal(conversation.lastMessagePreview, null);
  assert.equal(conversation.unreadForVisitor, 0);
  const note = await post(`/api/agent/conversations/${saved.conversationId}/actions`, {
    action: "note", body: "Internal note to remove",
  });
  assert.equal((await staff.request.delete(app + path, { data: { messageId: note.messageId } })).status(), 200);
  await host.reload();
  await host.locator(".beesupport-launcher").click();
  await frame.getByText("消息已删除", { exact: true }).waitFor();
  assert.equal(await frame.getByText("消息已删除", { exact: true }).count(), 1);
  await post(`/api/agent/conversations/${saved.conversationId}/actions`, { action: "close" });
  await host.reload();
  await host.locator(".beesupport-launcher").click();
  await frame.getByText(saved.body, { exact: true }).waitFor();
  await frame.getByRole("button", { name: "继续对话" }).click();
  const link = "https://example.test/help?q=1";
  await input.fill("参考：" + link + "。");
  await input.press("Enter");
  assert.equal(await frame.getByRole("link", { name: link }).getAttribute("href"), link);
  await page.getByRole("link", { name: link }).waitFor();
  await visitor.route(link, (route) => route.fulfill({ contentType: "text/plain", body: "Help page" }));
  const [opened] = await Promise.all([
    visitor.waitForEvent("page"), frame.getByRole("link", { name: link }).click(),
  ]);
  await opened.waitForURL(link);
  await opened.close();
  assert.equal(await db.conversation.count({ where: { siteId: site.id } }), 1);
  const { visitorId } = await db.conversation.findUniqueOrThrow({ where: { id: saved.conversationId } });
  await db.conversation.create({ data: {
    siteId: site.id, visitorId, status: "CLOSED", createdAt: new Date("2020-01-01"),
    messages: { create: [
      { sender: "VISITOR", body: "Earlier visit" },
      { sender: "AGENT", type: "NOTE", body: "Private historical note" },
    ] },
  } });
  await frame.getByRole("button", { name: "历史会话" }).click();
  await frame.getByRole("dialog").getByText("Earlier visit").waitFor();
  assert.equal(await frame.getByText("Private historical note").count(), 0);
  await frame.getByRole("dialog").press("Escape");
  const second = await visitor.request.post(app + "/api/widget/session", {
    data: { key: site.publicKey, localKey: randomUUID(), email: "visitor@example.test" },
  });
  assert.equal(second.ok(), true);
  const secondSession = await second.json();
  assert.equal(secondSession.conversation, null);
  const isolated = await visitor.request.get(app + "/api/widget/conversation?conversationId=" + saved.conversationId, {
    headers: { authorization: "Bearer " + secondSession.token },
  });
  assert.equal(isolated.ok(), true);
  assert.deepEqual(await isolated.json(), { conversation: null, messages: [] });
  const headers = { "user-agent": "Nikto" };
  const guarded = await visitor.request.get(app + "/api/widget/config?key=" + site.publicKey, { headers });
  assert.equal(guarded.status(), 403);
  assert.equal((await visitor.request.get(app + "/login", { headers })).status(), 200);
  await post("/api/agent/status", { status: "OFFLINE" });
  await page.reload();
  await page.getByRole("button", { name: "离线", exact: true }).waitFor();
  const loadedAgent = await db.user.findUniqueOrThrow({ where: { id: agent.id } });
  assert.equal(loadedAgent.status, "OFFLINE");
  await page.close();
  await status("客服不在线");
  console.log("Typing, status persistence, link navigation, returning visitor history, visitor isolation, access filters and message deletion passed");
} finally {
  await resources.close();
}
