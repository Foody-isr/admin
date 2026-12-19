'use client';

import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { type AiMessage as AiMessageType } from '@/lib/ai-context';
import './reply.css';

/** Render model text as elements, never as executable HTML or remote images. */
export function AiMarkdown({ text }: { text: string }) {
  return (
    <div className="foody-answer" dir="auto">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          table: ({ children }) => (
            <div className="foody-answer-table">
              <table>{children}</table>
            </div>
          ),
          img: ({ alt }) => <>{alt}</>,
          a: ({ children, href }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              <>{children}</>
            ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

/** One turn in the assistant drawer. */
export default function AiMessage({ message }: { message: AiMessageType }) {
  return message.role === 'user' ? (
    <div className="foody-question" dir="auto">
      {message.content}
    </div>
  ) : (
    <AiMarkdown text={message.content} />
  );
}
