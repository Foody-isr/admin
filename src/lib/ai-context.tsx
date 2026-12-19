'use client';

import { createContext, useContext, useState, useCallback, useRef, ReactNode } from 'react';
import { previewService, streamAiChat, type ServicePlan } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { useAuth } from '@/lib/auth-context';

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  plan?: ServicePlan;
  question?: string;
}

interface AiContextValue {
  restaurantId: number;
  changePlan: (id: string, plan: ServicePlan) => void;
  isOpen: boolean;
  messages: AiMessage[];
  isStreaming: boolean;
  toggleDrawer: () => void;
  openDrawer: () => void;
  closeDrawer: () => void;
  sendMessage: (text: string) => Promise<void>;
  clearChat: () => void;
}

const AiContext = createContext<AiContextValue | null>(null);

export function useAi() {
  const ctx = useContext(AiContext);
  if (!ctx) throw new Error('useAi must be used inside AiChatProvider');
  return ctx;
}

// Never restore another restaurant's chat or cache private service snapshots.

function loadMessages(key: string): AiMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveMessages(key: string, msgs: AiMessage[]) {
  try {
    sessionStorage.setItem(key, JSON.stringify(msgs.filter((msg, i) => !msg.plan && !msgs[i + 1]?.plan)));
  } catch {
    /* ignore quota errors */
  }
}

interface AiChatProviderProps {
  restaurantId: number;
  children: ReactNode;
}

export function AiChatProvider({ restaurantId, children }: AiChatProviderProps) {
  const [isOpen, setIsOpen] = useState(false);
  const key = 'foody_ai_messages.' + useAuth().user?.id + '.' + restaurantId;
  const { t } = useI18n();
  const [messages, setMessages] = useState<AiMessage[]>(() => loadMessages(key));
  const generation = useRef(0);
  const changePlan = useCallback((id: string, plan: ServicePlan) => {
    setMessages((rows) => rows.map((row) => (row.id === id ? { ...row, plan } : row)));
  }, []);
  const [isStreaming, setIsStreaming] = useState(false);

  const toggleDrawer = useCallback(() => setIsOpen((p) => !p), []);
  const openDrawer = useCallback(() => setIsOpen(true), []);
  const closeDrawer = useCallback(() => setIsOpen(false), []);

  const clearChat = useCallback(() => {
    setMessages([]);
    generation.current++;
    setIsStreaming(false);
    sessionStorage.removeItem(key);
  }, [key]);

  const sendMessage = useCallback(
    async (text: string) => {
      const serial = ++generation.current;
      const userMsg: AiMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: text,
        timestamp: Date.now(),
      };

      setMessages((prev) => {
        const next = [...prev, userMsg];
        saveMessages(key, next);
        return next;
      });

      setIsStreaming(true);
      const assistantId = `a-${Date.now()}`;
      // Add placeholder assistant message for streaming
      const placeholder: AiMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
      };
      setMessages((prev) => [...prev, placeholder]);

      try {
        const previous = messages.at(-1)?.plan;
        if (
          previous ||
          /service|mise en place|pr[eé]pa|achats?|commander|acheter|faire|shift|prep|order|shopping|buy|משמרת|הכנות|להכין|להזמין|לקנות/i.test(
            text,
          )
        ) {
          const preview = await previewService(restaurantId, text, previous);
          if (serial !== generation.current) return;
          if (preview.matched) {
            setMessages((rows) => {
              const result = rows.map((m) =>
                m.id === assistantId
                  ? preview.plan && preview.status === 'ok'
                    ? { ...m, plan: preview.plan, question: text }
                    : { ...m, content: t('plan_invalid') }
                  : m,
              );
              saveMessages(key, result);
              return result;
            });
            return;
          }
        }
        const history = messages
          .filter((m, i) => !m.plan && !messages[i + 1]?.plan)
          .map((m) => ({
            role: m.role,
            content: m.content,
          }));

        await streamAiChat(restaurantId, text, history, (delta: string) => {
          if (serial !== generation.current) return;
          setMessages((prev) => {
            const updated = prev.map((m) =>
              m.id === assistantId ? { ...m, content: m.content + delta } : m,
            );
            saveMessages(key, updated);
            return updated;
          });
        });
      } catch (err) {
        if (serial !== generation.current) return;
        setMessages((prev) => {
          const updated = prev.map((m) => (m.id === assistantId ? { ...m, content: t('plan_error') } : m));
          saveMessages(key, updated);
          return updated;
        });
      } finally {
        if (serial === generation.current) setIsStreaming(false);
      }
    },
    [restaurantId, messages, key, t],
  );

  return (
    <AiContext.Provider
      value={{
        restaurantId,
        changePlan,
        isOpen,
        messages,
        isStreaming,
        toggleDrawer,
        openDrawer,
        closeDrawer,
        sendMessage,
        clearChat,
      }}
    >
      {children}
    </AiContext.Provider>
  );
}
