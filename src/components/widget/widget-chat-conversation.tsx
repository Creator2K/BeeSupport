"use client";

import { useTypingSender } from "@/lib/realtime/use-typing";
import { WidgetComposer } from "@/components/widget/widget-composer";
import { WidgetMessageList } from "@/components/widget/widget-message-list";
import type { WidgetChatController } from "./use-widget-chat";

export function WidgetChatConversation({
  chat,
}: {
  chat: WidgetChatController;
}) {
  const {
    mode,
    config,
    conversation,
    messages,
    token,
    agentTyping,
    hasOlder,
    loadingOlder,
    showOfflineNotice,
    ratingValue,
    ratingComment,
    ratingSubmitted,
    scrollRef,
    onScroll,
    loadOlder,
    setRatingValue,
    setRatingComment,
    submitRating,
    composerRef,
    draft,
    setDraft,
    sending,
    uploading,
    newMessagesBelow,
    imageGate,
    socket,
    sendMessage,
    handlePaste,
    uploadFile,
    recoverImage,
    scrollToLatest,
  } = chat;
  const typing = useTypingSender(socket, conversation?.id ?? null);

  return (
    <>
      {mode === "chat" ? (
        <>
          <WidgetMessageList
            config={config}
            conversation={conversation}
            messages={messages}
            token={token}
            agentTyping={agentTyping}
            hasOlder={hasOlder}
            loadingOlder={loadingOlder}
            showOfflineNotice={showOfflineNotice}
            ratingValue={ratingValue}
            ratingComment={ratingComment}
            ratingSubmitted={ratingSubmitted}
            scrollRef={scrollRef}
            onScroll={onScroll}
            onLoadOlder={() => void loadOlder()}
            onRatingValueChange={setRatingValue}
            onRatingCommentChange={setRatingComment}
            onSubmitRating={() => void submitRating()}
            onContinue={() => composerRef.current?.focus()}
          />

          <WidgetComposer
            config={config}
            composerRef={composerRef}
            draft={draft}
            sending={sending}
            uploading={uploading}
            newMessagesBelow={newMessagesBelow}
            imageGate={imageGate}
            onDraftChange={setDraft}
            onTyping={typing}
            onSend={() => {
              typing(false);
              void sendMessage();
            }}
            onPaste={(event) => void handlePaste(event)}
            onUpload={(file) => void uploadFile(file)}
            onRecoverImage={(cancel) => void recoverImage(cancel)}
            onScrollToLatest={scrollToLatest}
          />
        </>
      ) : null}
    </>
  );
}
