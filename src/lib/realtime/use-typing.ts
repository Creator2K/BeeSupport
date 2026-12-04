"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";

export function useTypingSender(socket: Socket | null, conversationId: string | null) {
  const lastSent = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stop = useCallback(() => {
    clearTimeout(timer.current);
    if (lastSent.current && socket?.connected && conversationId)
      socket.volatile.emit("typing", { conversationId, isTyping: false });
    lastSent.current = 0;
  }, [socket, conversationId]);
  useEffect(() => stop, [stop]);

  return (hasText: boolean) => {
    if (!hasText || !socket?.connected || !conversationId) return stop();
    const now = Date.now();
    if (now - lastSent.current >= 1500) {
      socket.volatile.emit("typing", { conversationId, isTyping: true });
      lastSent.current = now;
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(stop, 2500);
  };
}

export function useRemoteTyping(socket: Socket | null, conversationId: string | null, from: "AGENT" | "VISITOR") {
  const [typingId, setTypingId] = useState<string | null>(null);
  useEffect(() => {
    if (!socket || !conversationId) return;
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => { clearTimeout(timer); setTypingId(null); };
    const typing = (event: { conversationId: string; from: string; isTyping: boolean }) => {
      if (event.conversationId !== conversationId || event.from !== from) return;
      if (!event.isTyping) return stop();
      clearTimeout(timer);
      setTypingId(conversationId);
      timer = setTimeout(stop, 4500);
    };
    const sent = (event: { conversationId: string; message: { sender: string } }) => {
      if (event.conversationId === conversationId && event.message.sender === from) stop();
    };
    socket.on("typing", typing);
    socket.on("disconnect", stop);
    socket.on("message:new", sent);
    return () => {
      stop();
      socket.off("typing", typing);
      socket.off("disconnect", stop);
      socket.off("message:new", sent);
    };
  }, [socket, conversationId, from]);
  return typingId === conversationId ? typingId : null;
}
