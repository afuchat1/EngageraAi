import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useLocation } from "wouter";
import {
  Menu, Plus, Trash2, Image as ImageIcon, MessageSquare, Search,
  UserCircle, ArrowUp, Loader2, Sparkles, Zap,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAlert } from "@/hooks/useAlert";
import { formatCredits, useCredits } from "@/lib/credits";
import { logoSrc } from "@/lib/assets";
import {
  useListConversations,
  useGetConversationMessages,
  getGetConversationMessagesQueryKey,
  useDeleteConversation
} from "@workspace/api-client-react";
import { streamEdgeChat, ChatMessage, TimeInfo } from "@/hooks/useEdgeChatCompletion";
import { useAuth } from "@/hooks/useAuth";
import { MessageContent, Source } from "@/components/MessageContent";
import { WebCrawlIndicator } from "@/components/WebCrawlIndicator";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { detectModel } from "@/lib/autoModel";
import PublicLayout from "@/components/layout/PublicLayout";
import { useSEO } from "@/hooks/useSEO";

interface DisplayMessage {
  role: "user" | "assistant";
  content: string;
  sources?: Source[];
  crawledUrls?: string[];
  timeInfo?: TimeInfo;
  streaming?: boolean; // true while the SSE stream is open
  imageGenerating?: boolean; // true while an image-generation reply is in flight
  searchStatus?: string; // live search progress message shown while tools are running
}

// Starting points, not modes — the platform decides what each request needs.
const SUGGESTIONS = [
  { label: "Explain something clearly", prompt: "Explain how vaccines train the immune system, in simple terms." },
  { label: "Write or rewrite", prompt: "Write a polite follow-up email after a meeting that ran long." },
  { label: "Debug my code", prompt: "Why does my React effect run twice, and how do I fix it?" },
  { label: "Make an image", prompt: "Create a minimal logo for a small coffee roastery." },
];

function autoGrow(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 208)}px`;
}

interface ComposerProps {
  input: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  isLoading: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  placeholder: string;
}

function Composer({ input, onChange, onSend, onKeyDown, isLoading, textareaRef, placeholder }: ComposerProps) {
  return (
    <div className="relative rounded-[26px] border border-white/[0.18] bg-[#0a0a0a] focus-within:border-white/40 transition-colors shadow-[0_18px_60px_-20px_rgba(0,0,0,0.95)]">
      <textarea
        ref={textareaRef}
        value={input}
        onChange={(e) => { onChange(e.target.value); autoGrow(e.currentTarget); }}
        onKeyDown={onKeyDown}
        onInput={(e) => autoGrow(e.currentTarget)}
        rows={1}
        aria-label="Message Engagera"
        placeholder={placeholder}
        className="w-full bg-transparent outline-none resize-none px-5 pt-4 pb-1 text-[15px] font-medium leading-relaxed text-white placeholder:text-white/45 max-h-52 min-h-[46px] scrollbar-thin"
      />
      <div className="flex items-center justify-between gap-3 pl-5 pr-2.5 pb-2.5">
        <p className="text-[11.5px] font-medium text-white/55 truncate">
          Engagera picks the right capability for your request
        </p>
        <button
          onClick={onSend}
          disabled={!input.trim() || isLoading}
          aria-label="Send message"
          className="shrink-0 h-9 px-4 rounded-full bg-white text-black text-[13px] font-bold inline-flex items-center gap-1.5 hover:bg-white/90 disabled:opacity-25 disabled:cursor-not-allowed transition-all"
        >
          {isLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUp className="w-3.5 h-3.5" />}
          <span className="hidden sm:inline">{isLoading ? "Working" : "Send"}</span>
        </button>
      </div>
    </div>
  );
}

export default function Landing() {
  useSEO({
    title: "Engagera — AI Chat, Research & Developer API | AfuAI",
    description:
      "Chat with Engagera, the AI assistant built and trained by AfuAI at AfuChat Technologies Limited: live web research, document writing, code and image generation, plus a developer REST API.",
    path: "/",
  });
  const { user, displayName } = useAuth();
  const alert = useAlert();
  const queryClient = useQueryClient();
  const { data: credits } = useCredits(Boolean(user));
  const [location, setLocation] = useLocation();
  const [conversationId, setConversationId] = useState<number | undefined>();
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [input, setInput] = useState("");
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const AUTH_DRAFT_KEY = "engagera_auth_prompt_draft";

  useEffect(() => {
    if (!user) return;
    const draft = sessionStorage.getItem(AUTH_DRAFT_KEY);
    if (!draft) return;
    setInput(draft);
    sessionStorage.removeItem(AUTH_DRAFT_KEY);
    requestAnimationFrame(() => {
      autoGrow(chatInputRef.current);
      chatInputRef.current?.focus();
    });
  }, [user]);

  // Real tokens arrive over the wire in genuine SSE frames (verified against
  // the edge function), but fast providers (e.g. Groq) can deliver an entire
  // reply within ~20-30ms — far faster than a render frame — which makes a
  // truly-streamed response look like it appeared all at once. This queue
  // decouples "data received" from "text shown": every arriving chunk is
  // appended to a buffer, and a rAF loop drains it onto the screen a few
  // characters per frame, so the reveal is visibly gradual regardless of how
  // bursty the underlying network delivery is. It never fabricates content or
  // delays past what has actually arrived — it only paces the reveal of real,
  // already-received data.
  const pendingCharsRef = useRef("");
  const streamClosedRef = useRef(true);
  const revealRafRef = useRef<number | null>(null);

  const stopRevealLoop = () => {
    if (revealRafRef.current != null) {
      cancelAnimationFrame(revealRafRef.current);
      revealRafRef.current = null;
    }
  };

  const startRevealLoop = (index: number) => {
    if (revealRafRef.current != null) return;
    const step = () => {
      const pending = pendingCharsRef.current;
      if (pending.length > 0) {
        // Reveal at a steady typewriter-ish pace (twelve characters per
        // frame — 4x the old rate) regardless of how the network delivered
        // them. Fast providers (e.g. Groq) can flush an entire reply within
        // ~20ms — without this cap the whole backlog would drain in a couple
        // of frames and look like it "just appeared". Long replies scale up
        // so they never trail the done event.
        const take = Math.min(pending.length, Math.max(12, Math.ceil(pending.length / 20)));
        const chunk = pending.slice(0, take);
        pendingCharsRef.current = pending.slice(take);
        setMessages((prev) => {
          if (!prev[index]) return prev;
          const next = [...prev];
          next[index] = { ...next[index], content: next[index].content + chunk };
          return next;
        });
      }
      if (pendingCharsRef.current.length > 0 || !streamClosedRef.current) {
        revealRafRef.current = requestAnimationFrame(step);
      } else {
        revealRafRef.current = null;
      }
    };
    revealRafRef.current = requestAnimationFrame(step);
  };

  useEffect(() => stopRevealLoop, []);

  const { data: conversations = [], refetch: refetchConversations } = useListConversations();
  const chatConversations = conversations.filter((conversation) =>
    conversation.model !== "engagera-reason" &&
    conversation.model !== "engagera-2.1"
  );
  const filteredChatConversations = useMemo(() => {
    const query = historyQuery.trim().toLowerCase();
    if (!query) return chatConversations;
    return chatConversations.filter((conversation) =>
      (conversation.title || "New Conversation").toLowerCase().includes(query)
    );
  }, [chatConversations, historyQuery]);
  const { data: historyMessages } = useGetConversationMessages(conversationId!, {
    query: { enabled: !!conversationId, queryKey: getGetConversationMessagesQueryKey(conversationId!) }
  });
  const deleteConversation = useDeleteConversation();

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  useEffect(() => {
    if (historyMessages && historyMessages.length > 0) {
      setMessages(historyMessages.map(m => ({
        role: m.role as "user" | "assistant",
        content: m.content,
        sources: m.sources?.length ? (m.sources as Source[]) : undefined,
        timeInfo: m.timeInfo as TimeInfo | undefined,
      })));
    } else if (!conversationId) {
      setMessages([]);
    }
  }, [historyMessages, conversationId]);

  const handleSend = useCallback(async () => {
    if (!input.trim() || isLoading) return;
    if (!user) {
      sessionStorage.setItem(AUTH_DRAFT_KEY, input);
      setLocation("/sign-in?returnTo=/");
      return;
    }

    const msgModel = detectModel(input.trim());
    // detectModel already routes unambiguous image requests to
    // "engagera-image" — reuse that instead of a second heuristic. Image
    // replies never stream token-by-token (the backend waits for the whole
    // image before responding), so the placeholder shows a distinct
    // "creating your image" frame instead of the generic thinking dots.
    const isImageReq = msgModel === "engagera-image";
    const userMsg: DisplayMessage = { role: "user", content: input.trim() };
    const newMessages = [...messages, userMsg];
    setMessages(newMessages);
    setInput("");
    if (chatInputRef.current) {
      chatInputRef.current.style.height = "auto";
      chatInputRef.current.focus();
    }

    const apiMessages: ChatMessage[] = newMessages.map(m => ({ role: m.role, content: m.content }));
    setIsLoading(true);

    // We know exactly where the assistant placeholder will land: right after
    // the user message we just pushed. Compute this BEFORE streaming so that
    // all onToken callbacks see a valid index immediately — avoiding the race
    // where multiple rapid tokens each see assistantIndex === -1 and each
    // append a new empty bubble.
    const assistantIndex = newMessages.length;
    let streamedAny = false;
    pendingCharsRef.current = "";
    streamClosedRef.current = false;

    // Insert the empty placeholder now so the index is valid from the first token.
    setMessages([
      ...newMessages,
      { role: "assistant", content: "", streaming: !isImageReq, imageGenerating: isImageReq },
    ]);
    if (!isImageReq) startRevealLoop(assistantIndex);

    try {
      await streamEdgeChat(
        {
          messages: apiMessages,
          model: msgModel,
          conversationId,
          stream: true,
          useAfuBot: true,
        },
        {
          onToken: (chunk) => {
            streamedAny = true;
            // Image replies arrive as one already-finished chunk (a full
            // data: URI, often 100KB+) rather than a token stream — apply
            // it straight to state instead of the char-by-char reveal
            // queue, which would be slow and pointless for a value that
            // was never actually streamed.
            if (isImageReq) {
              setMessages((prev) => {
                if (!prev[assistantIndex]) return prev;
                const next = [...prev];
                next[assistantIndex] = {
                  ...next[assistantIndex],
                  content: next[assistantIndex].content + chunk,
                  imageGenerating: false,
                };
                return next;
              });
              return;
            }
            pendingCharsRef.current += chunk;
          },
          onReplace: (content) => {
            // The provider stalled mid-answer and the finished reply arrived
            // in full; drop the buffered partial text and show it whole.
            pendingCharsRef.current = "";
            setMessages((prev) => {
              if (!prev[assistantIndex]) return prev;
              const next = [...prev];
              next[assistantIndex] = { ...next[assistantIndex], content };
              return next;
            });
          },
          onSearchStatus: (message) => {
            if (assistantIndex === -1) return;
            setMessages((prev) => {
              const next = [...prev];
              next[assistantIndex] = { ...next[assistantIndex], searchStatus: message };
              return next;
            });
          },
          onMeta: (searchInfo) => {
            if (assistantIndex === -1) return;
            setMessages((prev) => {
              const next = [...prev];
              next[assistantIndex] = {
                ...next[assistantIndex],
                sources: searchInfo.sources as Source[],
                crawledUrls: searchInfo.crawledUrls,
                searchStatus: undefined,
              };
              return next;
            });
          },
          onDone: (doneEvt) => {
            // The API reports the pages the finished answer actually used; an
            // empty list means it used none, so the earlier cards are cleared.
            const rawSources = Array.isArray(doneEvt.crawledSources)
              ? doneEvt.crawledSources
              : doneEvt.searchInfo?.sources;
            setMessages((prev) => {
              const next = [...prev];
              if (!next[assistantIndex]) return prev;
              next[assistantIndex] = {
                ...next[assistantIndex],
                streaming: false,
                sources: Array.isArray(rawSources) ? (rawSources as Source[]) : next[assistantIndex].sources,
                crawledUrls: doneEvt.crawledUrls ?? next[assistantIndex].crawledUrls,
                timeInfo: doneEvt.timeInfo ?? next[assistantIndex].timeInfo,
              };
              return next;
            });

            if (!conversationId && doneEvt.conversationId) {
              setConversationId(doneEvt.conversationId);
              if (user) refetchConversations();
            }
          },
        },
      );

      streamClosedRef.current = true;

      if (!streamedAny) {
        // Stream produced no tokens at all (e.g. upstream failure) — drop the
        // empty assistant placeholder rather than showing a blank bubble.
        setMessages((prev) => prev.slice(0, assistantIndex));
      } else {
        // Let the reveal loop finish draining any buffered characters before
        // we consider the turn fully settled (isLoading only gates input).
        await new Promise<void>((resolve) => {
          const waitForDrain = () => {
            if (pendingCharsRef.current.length === 0) resolve();
            else requestAnimationFrame(waitForDrain);
          };
          waitForDrain();
        });
      }
    } catch (err: any) {
      streamClosedRef.current = true;
      const status = err?.status ?? err?.response?.status;
      if (status === 402) {
        alert(err?.message ?? "Not enough credits for this request.", "error");
        queryClient.invalidateQueries({ queryKey: ["credits"] });
        setMessages(newMessages.slice(0, -1));
      } else if (status === 429 && err?.data?.code === "ai_limit_reached") {
        // The AfuChat plan's daily allowance is spent. Nothing runs until it
        // resets at 00:00 UTC or the account moves to a higher plan.
        alert(err?.message ?? "Your AfuChat AI limit is reached.", "error");
        queryClient.invalidateQueries({ queryKey: ["credits"] });
        setMessages(newMessages.slice(0, -1));
      } else if (status === 503 && err?.data?.code === "ai_quota_unavailable") {
        alert(err?.message ?? "Your AfuChat AI limit could not be checked.", "error");
        setMessages(newMessages.slice(0, -1));
      } else if (status === 429 || status === 403) {
        setMessages((prev) => prev.slice(0, assistantIndex - 1)); // remove user msg + placeholder
      } else if (!streamedAny) {
        setMessages(newMessages.slice(0, -1)); // remove user msg + empty placeholder
      } else {
        // Partial reply — keep it but clear the streaming flag so the cursor disappears
        setMessages((prev) => {
          const next = [...prev];
          if (next[assistantIndex]) next[assistantIndex] = { ...next[assistantIndex], streaming: false };
          return next;
        });
      }
    } finally {
      setIsLoading(false);
      // Every answer spends credits, so the balance shown is refreshed once
      // the turn settles.
      queryClient.invalidateQueries({ queryKey: ["credits"] });
    }
  }, [input, isLoading, messages, conversationId, user, refetchConversations, setLocation, alert, queryClient]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleNewChat = () => {
    setConversationId(undefined);
    setMessages([]);
    setInput("");
    setHistoryQuery("");
    if (isMobileSidebarOpen) setIsMobileSidebarOpen(false);
    requestAnimationFrame(() => {
      if (chatInputRef.current) chatInputRef.current.style.height = "auto";
      chatInputRef.current?.focus();
    });
  };

  const loadConversation = (id: number) => {
    setConversationId(id);
    if (isMobileSidebarOpen) setIsMobileSidebarOpen(false);
  };

  const handleDeleteConversation = (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    deleteConversation.mutate({ id }, {
      onSuccess: () => {
        refetchConversations();
        if (conversationId === id) handleNewChat();
      }
    });
  };

  const useSuggestion = (prompt: string) => {
    setInput(prompt);
    requestAnimationFrame(() => {
      autoGrow(chatInputRef.current);
      chatInputRef.current?.focus();
    });
  };

  const SidebarContent = () => (
    <div className="flex flex-col h-full bg-[#060606] w-full">
      <div className="p-3">
        <button
          onClick={handleNewChat}
          className="w-full flex items-center gap-2 px-4 py-2.5 bg-white text-black text-[13.5px] font-bold rounded-xl hover:bg-white/90 transition-colors"
        >
          <Plus className="w-4 h-4" />
          New chat
        </button>
      </div>
      <div className="px-3 pb-2">
        <div className="flex items-center gap-2 px-3 h-10 rounded-xl border border-white/[0.16] bg-white/[0.06] focus-within:border-white/40 transition-colors">
          <Search className="w-4 h-4 shrink-0 text-white/60" />
          <input
            value={historyQuery}
            onChange={(event) => setHistoryQuery(event.target.value)}
            placeholder="Search chats"
            aria-label="Search chats"
            className="w-full bg-transparent outline-none text-[13px] font-medium text-white placeholder:text-white/50"
          />
        </div>
      </div>
      <p className="px-5 pt-3 pb-1.5 text-[11px] font-bold uppercase tracking-[0.18em] text-white/60">
        History
      </p>
      <div className="flex-1 overflow-y-auto scrollbar-thin px-2 pb-2 space-y-0.5">
        {filteredChatConversations.length === 0 ? (
          <div className="p-4 text-center text-white/55 text-[12.5px] font-medium">
            {historyQuery ? "No matching chats." : "Nothing here yet."}
          </div>
        ) : (
          filteredChatConversations.map((conv) => (
            <div
              key={conv.id}
              onClick={() => loadConversation(conv.id)}
              className={`group flex items-center justify-between gap-2 pl-3 pr-2 py-2.5 cursor-pointer text-sm transition-colors rounded-xl ${
                conversationId === conv.id
                  ? "bg-white/[0.14] text-white"
                  : "text-white/80 hover:bg-white/[0.08] hover:text-white"
              }`}
            >
              <div className="flex items-center gap-2.5 overflow-hidden">
                <MessageSquare className="w-4 h-4 shrink-0 text-white/55" />
                <span className="truncate text-[13.5px] font-semibold">{conv.title || "New Conversation"}</span>
              </div>
              <button
                onClick={(e) => handleDeleteConversation(conv.id, e)}
                aria-label={`Delete ${conv.title || "conversation"}`}
                className="text-white/45 hover:text-white shrink-0 p-1 rounded-md opacity-60 group-hover:opacity-100 focus:opacity-100 transition-all"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))
        )}
      </div>
      <div className="shrink-0 border-t border-white/[0.06] p-2 space-y-1">
        <button
          onClick={() => {
            setIsMobileSidebarOpen(false);
            setLocation("/usage");
          }}
          aria-label="View credits"
          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/[0.06] text-white/80 hover:text-white hover:bg-white/[0.1] transition-colors"
        >
          <span className="flex items-center gap-2 text-[12.5px] font-semibold">
            <Zap className="w-4 h-4 shrink-0" />
            Credits
          </span>
          <span className="text-[13px] font-bold text-white">{formatCredits(credits?.balance.available)}</span>
        </button>
        <button
          onClick={() => {
            setIsMobileSidebarOpen(false);
            setLocation("/settings");
          }}
          aria-label="Open profile and settings"
          className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-left transition-colors ${
            location === "/settings"
              ? "bg-white text-black"
              : "text-white/80 hover:text-white hover:bg-white/[0.08]"
          }`}
        >
          <UserCircle className="w-[18px] h-[18px] shrink-0" />
          <span className="truncate text-[13.5px] font-semibold">{displayName ?? user?.email ?? "Profile"}</span>
        </button>
      </div>
    </div>
  );

  const hasMessages = messages.length > 0 || isLoading;

  return (
    <PublicLayout>
      <div className="flex h-full w-full overflow-hidden">

        {/* Desktop sidebar — signed-in users only */}
        {user && (
          <div className="hidden md:block w-[248px] shrink-0 h-full border-r border-white/[0.06]">
            <SidebarContent />
          </div>
        )}

        {/* Chat column */}
        <div className="flex-1 flex flex-col h-full min-w-0 bg-black overflow-hidden">

          {/* Mobile bar */}
          {user && (
            <div className="md:hidden shrink-0 flex items-center justify-between gap-2 px-3 py-1.5">
              <Sheet open={isMobileSidebarOpen} onOpenChange={setIsMobileSidebarOpen}>
                <SheetTrigger asChild>
                  <button
                    aria-label="Open history"
                    className="flex items-center gap-1.5 px-3.5 h-9 rounded-full border border-white/[0.18] bg-white/[0.06] text-[12.5px] font-semibold text-white/85 hover:text-white hover:bg-white/[0.12] transition-colors"
                  >
                    <Menu className="w-4 h-4" />
                    History
                  </button>
                </SheetTrigger>
                <SheetContent side="left" className="p-0 bg-[#060606] border-0 w-[280px] rounded-none sm:max-w-none">
                  <SidebarContent />
                </SheetContent>
              </Sheet>
              <button
                onClick={() => setLocation("/usage")}
                aria-label="View credits"
                className="flex items-center gap-1.5 px-3 h-9 rounded-full border border-white/[0.18] bg-white/[0.06] text-[12.5px] font-semibold text-white/85 hover:text-white hover:bg-white/[0.12] transition-colors"
              >
                <Zap className="w-3.5 h-3.5" />
                {formatCredits(credits?.balance.available)}
              </button>
              <button
                onClick={handleNewChat}
                aria-label="New chat"
                className="flex items-center gap-1.5 px-3.5 h-9 rounded-full border border-white/[0.18] bg-white/[0.06] text-[12.5px] font-semibold text-white/85 hover:text-white hover:bg-white/[0.12] transition-colors"
              >
                <Plus className="w-4 h-4" />
                New
              </button>
            </div>
          )}

          {/* Conversation / empty state */}
          <div className="flex-1 overflow-y-auto scrollbar-thin">
            {!hasMessages ? (
              <div className="min-h-full flex flex-col justify-center px-4 py-10">
                <div className="w-full max-w-2xl mx-auto">
                  <div className="flex items-center gap-3 mb-7">
                    <div className="relative">
                      <div className="absolute inset-0 blur-xl bg-white/10 rounded-full" />
                      <img src={logoSrc} alt="" className="relative w-10 h-10 rounded-xl" />
                    </div>
                    <div>
                      <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
                        {user ? `Hi ${displayName ?? "there"}` : "How can I help you today?"}
                      </h1>
                      <p className="text-[13.5px] font-medium text-white/65 mt-0.5">
                        Ask anything — answers, research, code, images. No modes to pick.
                      </p>
                    </div>
                  </div>

                  <Composer
                    input={input}
                    onChange={setInput}
                    onSend={handleSend}
                    onKeyDown={handleKeyDown}
                    isLoading={isLoading}
                    textareaRef={chatInputRef}
                    placeholder="Ask anything…"
                  />

                  <div className="grid grid-cols-2 gap-2 mt-4">
                    {SUGGESTIONS.map((s) => (
                      <button
                        key={s.label}
                        onClick={() => useSuggestion(s.prompt)}
                        className="group flex items-start gap-2 px-3.5 py-3 rounded-2xl border border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.05] hover:border-white/[0.14] text-left transition-colors"
                      >
                        <Sparkles className="w-4 h-4 shrink-0 mt-0.5 text-white/50 group-hover:text-white/80 transition-colors" />
                        <span className="text-[12.5px] font-medium text-white/80 group-hover:text-white leading-snug transition-colors">
                          {s.label}
                        </span>
                      </button>
                    ))}
                  </div>

                  {!user && (
                    <p className="text-[12px] font-medium text-white/60 mt-5">
                      Sign in to send messages and keep your conversations.
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className="max-w-3xl mx-auto px-4 md:px-8 py-6 space-y-7">
                {messages.map((msg, idx) => (
                  <div key={idx} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                    {msg.role === "assistant" && (
                      <img src={logoSrc} alt="" className="w-6 h-6 rounded-md shrink-0 mt-1 mr-3 opacity-70" />
                    )}
                    <div
                      className={`min-w-0 break-words ${
                        msg.role === "user"
                          ? "max-w-[85%] text-right text-white text-[0.9rem] font-medium leading-relaxed"
                          : "flex-1 text-white"
                      }`}
                    >
                      {msg.role === "assistant" ? (
                        msg.imageGenerating && !msg.content ? (
                          /* Image requests never stream tokens — show a distinct
                             "creating your image" frame so it's clear the model
                             is actively drawing something, not just thinking. */
                          <div className="flex items-center gap-3 py-2">
                            <div className="w-[72px] h-[54px] rounded-xl border border-dashed border-white/25 flex items-center justify-center image-gen-pulse">
                              <ImageIcon className="w-5 h-5 text-white/70" />
                            </div>
                            <span className="thinking-shimmer text-[13px] font-medium tracking-wide">
                              Creating your image…
                            </span>
                          </div>
                        ) : msg.streaming && !msg.content ? (
                          /* Waiting for first token — show search status if a tool is running,
                             orb only if the model is reasoning internally (no label per spec) */
                          <div className="flex items-center gap-2.5 py-2">
                            <span className="relative flex items-center justify-center w-3.5 h-3.5 shrink-0">
                              <span className="thinking-orb-ring absolute inset-0 rounded-full border border-white/40" />
                              <span className="thinking-orb-core absolute inset-[3px] rounded-full bg-white" />
                            </span>
                            {msg.searchStatus && (
                              <span className="thinking-shimmer text-[13px] font-medium tracking-wide">
                                {msg.searchStatus}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="relative">
                            {msg.crawledUrls?.length ? <WebCrawlIndicator urls={msg.crawledUrls} /> : null}
                            <MessageContent content={msg.content} sources={msg.sources} timeInfo={msg.timeInfo} />
                            {msg.streaming && (
                              <span className="inline-block w-[2px] h-[1em] bg-white/60 rounded-full ml-0.5 align-text-bottom animate-pulse" />
                            )}
                          </div>
                        )
                      ) : (
                        msg.content
                      )}
                    </div>
                  </div>
                ))}

                {/* Loading indicator only while waiting for the first token — once
                    streaming text starts arriving, the growing message itself is the indicator. */}
                {isLoading && messages[messages.length - 1]?.role !== "assistant" && (
                  <div className="flex justify-start">
                    <img src={logoSrc} alt="" className="w-6 h-6 rounded-md shrink-0 mt-1 mr-3 opacity-70" />
                    <div className="flex items-center gap-2.5 py-2">
                      <span className="relative flex items-center justify-center w-3.5 h-3.5 shrink-0">
                        <span className="thinking-orb-ring absolute inset-0 rounded-full border border-white/40" />
                        <span className="thinking-orb-core absolute inset-[3px] rounded-full bg-white" />
                      </span>
                    </div>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>
            )}
          </div>

          {/* Docked composer once a conversation is running */}
          {hasMessages && (
            <div className="shrink-0 px-3 md:px-6 pb-3 pt-1 bg-gradient-to-t from-black via-black to-transparent">
              <div className="max-w-3xl mx-auto">
                <Composer
                  input={input}
                  onChange={setInput}
                  onSend={handleSend}
                  onKeyDown={handleKeyDown}
                  isLoading={isLoading}
                  textareaRef={chatInputRef}
                  placeholder="Message Engagera…"
                />
                <p className="text-center mt-2 text-[11px] font-medium text-white/45">
                  Engagera can make mistakes. Verify important information.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </PublicLayout>
  );
}
