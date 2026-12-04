import { MessageBubble } from "@/components/agent/message-bubble";
import { useT } from "@/components/locale-provider";
import type { SerializedMessage } from "@/lib/realtime/types";

export function WidgetMessageBubbles({ messages, token }: {
  messages: SerializedMessage[]; token: string | null;
}) {
  const t = useT();
  return messages.map((message) => (
    <MessageBubble
      key={message.id}
      message={message}
      visitorToken={token}
      mine={message.sender === "VISITOR"}
      receiptAt={message.readByAgentAt}
      labels={{
        deleted: t("workbench.deletedMessage"),
        read: t("workbench.readStatus"),
        delivered: t("workbench.delivered"),
        system: t("workbench.systemMessage"),
        note: t("workbench.internalNote"),
        ai: t("widget.aiLabel"),
        tools: t("workbench.aiTools"),
        knowledge: t("workbench.aiKnowledge"),
      }}
    />
  ));
}
