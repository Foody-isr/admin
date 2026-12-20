'use client';

import { useRef, useEffect, FormEvent } from 'react';
import { useAi } from '@/lib/ai-context';
import { useI18n } from '@/lib/i18n';
import AiMessage from './AiMessage';
import ServiceResponse, { type PlanFollowUp } from './ServicePlan';
import AiWelcome from './AiWelcome';
import { SendIcon } from 'lucide-react';

export default function AiChat({
  input,
  onInputChange,
}: {
  input: string;
  onInputChange: (value: string) => void;
}) {
  const { restaurantId, changePlan, messages, isStreaming, sendMessage } = useAi();
  const { t, direction } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isRtl = direction === 'rtl';

  const followUp = useRef<PlanFollowUp>(null);
  const latest = messages.at(-1);
  const hasPlan = !!latest?.plan;
  // Start at the heading of a long plan. Follow the stream for normal text.
  useEffect(() => {
    if (scrollRef.current) {
      if (hasPlan) {
        if (!isStreaming)
          scrollRef.current.querySelector('[data-latest]')?.scrollIntoView({ block: 'start' });
      } else {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    }
  }, [latest?.id, latest?.content, hasPlan, isStreaming]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || isStreaming) return;
    const handled = hasPlan && followUp.current?.submit(text);
    if (handled === 'busy') return;
    onInputChange('');
    if (!handled) await sendMessage(text);
    inputRef.current?.focus();
  };

  return (
    <>
      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 ? (
          <AiWelcome />
        ) : (
          messages.map((msg, i) =>
            messages[i + 1]?.plan ? null : msg.plan ? (
              <div key={msg.id} data-latest={i === messages.length - 1 ? 'yes' : undefined}>
                <ServiceResponse
                  followUp={i === messages.length - 1 ? followUp : undefined}
                  restaurantId={restaurantId}
                  question={msg.question || ''}
                  plan={msg.plan}
                  onChange={(plan) => changePlan(msg.id, plan)}
                />
              </div>
            ) : (
              <AiMessage key={msg.id} message={msg} />
            ),
          )
        )}
        {isStreaming && (
          <div className="flex items-center gap-2 text-fg-secondary text-sm">
            <div className="flex gap-1">
              <span
                className="w-1.5 h-1.5 rounded-full bg-brand-500 animate-bounce"
                style={{ animationDelay: '0ms' }}
              />
              <span
                className="w-1.5 h-1.5 rounded-full bg-brand-500 animate-bounce"
                style={{ animationDelay: '150ms' }}
              />
              <span
                className="w-1.5 h-1.5 rounded-full bg-brand-500 animate-bounce"
                style={{ animationDelay: '300ms' }}
              />
            </div>
            {t('aiThinking')}
          </div>
        )}
      </div>

      {/* Input */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 p-3 border-t"
        style={{ borderColor: 'var(--divider)' }}
      >
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => onInputChange(e.target.value)}
            aria-label={t('aiPlaceholder')}
            placeholder={t('aiPlaceholder')}
            disabled={isStreaming}
            className="input flex-1 text-sm"
            dir={isRtl ? 'rtl' : 'ltr'}
          />
          <button
            type="submit"
            aria-label={t('send')}
            disabled={!input.trim() || isStreaming}
            className="h-10 w-10 flex items-center justify-center rounded-r-md bg-[var(--action)] text-[var(--action-fg)] disabled:opacity-40 hover:bg-[var(--action-hover)] transition-colors"
          >
            <SendIcon className={`w-4 h-4 ${isRtl ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </form>
    </>
  );
}
