import { prisma } from "../../lib/db";
import {
  visitorConversation,
  type VisitorConversation,
} from "../../lib/realtime/public";
import type { VisitorSession } from "../../lib/visitor-auth";
import { filterOnlineVisitors } from "../presence";
import {
  conversationInclude,
  serializeConversation,
} from "../serialize";
import { listConversationMessages } from "./messages";

/** 默认优先恢复进行中的会话，其次恢复最近一次会话。 */
export async function getVisitorConversationState(
  visitor: VisitorSession,
  conversationId?: string,
  before?: string,
): Promise<{
  conversation: VisitorConversation | null;
  messages: Awaited<ReturnType<typeof listConversationMessages>>;
}> {
  const scope = { siteId: visitor.siteId, visitorId: visitor.visitorId };
  const conversation = conversationId
    ? await prisma.conversation.findUnique({
        where: { id: conversationId, ...scope },
        include: conversationInclude,
      })
    : (await prisma.conversation.findFirst({
        where: {
          ...scope,
          status: { in: ["PENDING", "OPEN"] },
        },
        include: conversationInclude,
        orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
      })) ?? await prisma.conversation.findFirst({
        where: scope,
        include: conversationInclude,
        orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
      });

  if (
    !conversation ||
    conversation.visitorId !== visitor.visitorId ||
    conversation.siteId !== visitor.siteId
  ) {
    return { conversation: null, messages: [] };
  }

  const [messages, online] = await Promise.all([
    listConversationMessages({
      conversationId: conversation.id,
      forVisitor: true,
      before,
    }),
    filterOnlineVisitors([conversation.visitorId]),
  ]);

  return {
    conversation: visitorConversation(
      serializeConversation(conversation, {
        visitorOnline: online.has(conversation.visitorId),
      }),
    ),
    messages,
  };
}

export async function previousVisitorConversation(visitor: VisitorSession, currentId: string, beforeId: string | null) {
  const scope = { siteId: visitor.siteId, visitorId: visitor.visitorId };
  const anchor = beforeId ? await prisma.conversation.findFirst({
    where: { ...scope, id: beforeId }, select: { id: true, createdAt: true },
  }) : null;
  if (beforeId && !anchor) return null;
  const previous = await prisma.conversation.findFirst({
    where: {
      ...scope, id: { not: currentId },
      OR: anchor ? [
        { createdAt: { lt: anchor.createdAt } },
        { createdAt: anchor.createdAt, id: { lt: anchor.id } },
      ] : undefined,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  return previous ? getVisitorConversationState(visitor, previous.id) : null;
}
