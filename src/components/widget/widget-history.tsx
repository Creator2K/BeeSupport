"use client";

import { useEffect, useState } from "react";
import { useT } from "@/components/locale-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import type { VisitorConversation } from "@/lib/realtime/public";
import type { SerializedMessage } from "@/lib/realtime/types";
import { WidgetMessageBubbles } from "./widget-message-bubbles";

type HistoryPage = { conversation: VisitorConversation; messages: SerializedMessage[] };

function HistoryReader({ activeId, token }: { activeId: string; token: string }) {
  const t = useT();
  const [query, setQuery] = useState(new URLSearchParams({ historyOf: activeId }));
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [moreMessages, setMoreMessages] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError(false);
      try {
        const res = await fetch(`/api/widget/conversation?${query}`, {
          headers: { authorization: `Bearer ${token}` }, cache: "no-store", signal: controller.signal,
        });
        if (!res.ok) throw new Error();
        const data = await res.json() as HistoryPage | null;
        if (controller.signal.aborted) return;
        if (!data?.conversation) { setExhausted(true); return; }
        setPage((prev) => query.has("before") && prev
          ? { ...data, messages: [...data.messages, ...prev.messages] } : data);
        setMoreMessages(data.messages.length === 200);
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [query, token]);
  return <>
    <div className="max-h-[60dvh] space-y-3 overflow-y-auto" aria-busy={loading}>
      {page && <>
        <p className="text-muted-foreground text-xs">{new Date(page.conversation.createdAt).toLocaleString()}</p>
        <WidgetMessageBubbles messages={page.messages} token={token} />
      </>}
    </div>
    {error && <p role="alert">{t("common.operationFailed")}</p>}
    {exhausted ? <p className="text-muted-foreground text-sm">{t("widget.noHistory")}</p> :
      <Button size="sm" variant="outline" disabled={loading} onClick={() => {
        if (error || !page) setQuery(new URLSearchParams(query));
        else if (moreMessages) setQuery(new URLSearchParams({ conversationId: page.conversation.id, before: page.messages[0].id }));
        else setQuery(new URLSearchParams({ historyOf: activeId, beforeThread: page.conversation.id }));
      }}>{t(loading ? "common.loading" : error ? "common.retry" : "widget.earlierHistory")}</Button>}
  </>;
}

export function WidgetHistory(props: { activeId: string; token: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button size="sm" variant="ghost">{t("widget.history")}</Button></DialogTrigger>
    <DialogContent aria-describedby={undefined}>
      <DialogTitle>{t("widget.history")}</DialogTitle>
      {open && <HistoryReader {...props} />}
    </DialogContent>
  </Dialog>;
}
