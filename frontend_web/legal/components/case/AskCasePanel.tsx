import React, { useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { Badge, Button, Card } from '../ui/Primitives';
import { aiStatusRequest, askCaseRequest } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import { AiAnswer } from '../../types';

// Models answer in light Markdown. Render the bits they actually use (**bold**,
// *italic*, and "-"/"*" bullet lines) as React nodes — never as raw HTML — so
// literal asterisks don't show up in the answer.
const renderInline = (text: string): React.ReactNode[] =>
  text.split(/(\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*)/g).filter(Boolean).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });

const AnswerText = ({ text }: { text: string }) => {
  const lines = text.split('\n');
  const blocks: React.ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (!bullets.length) return;
    blocks.push(
      <ul key={`ul${blocks.length}`} className="list-disc pl-5 space-y-1">
        {bullets.map((b, i) => <li key={i}>{renderInline(b)}</li>)}
      </ul>
    );
    bullets = [];
  };
  lines.forEach((line, idx) => {
    const m = line.match(/^\s*[-*•]\s+(.*)$/);
    if (m) { bullets.push(m[1]); return; }
    flush();
    if (line.trim()) blocks.push(<p key={`p${idx}`}>{renderInline(line)}</p>);
  });
  flush();
  return <div className="text-sm text-ink-900 leading-relaxed space-y-2">{blocks}</div>;
};

/**
 * "Ask about this case" — answers come only from the case's filed documents and
 * every claim links back to its source. Hidden entirely when the local AI
 * service is off or unreachable, so the page never shows a broken widget.
 */
export const AskCasePanel = ({ caseId, onOpenDocument }: { caseId: string; onOpenDocument?: (documentId: string) => void }) => {
  const { data: status } = useAsync(() => aiStatusRequest().catch(() => ({ enabled: false, available: false })), []);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiAnswer | null>(null);

  if (!status?.enabled || !status.available) return null;

  const ask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (question.trim().length < 3 || busy) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await askCaseRequest(caseId, question.trim()));
    } catch (err) {
      setResult(null);
      setError(err instanceof Error ? err.message : 'Could not get an answer.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <div className="flex items-center gap-2 mb-3">
        <Sparkles size={16} className="text-saffron-600" />
        <h2 className="text-sm font-semibold text-navy-900">Ask about this case</h2>
        <Badge tone="neutral">AI-assisted · verify against sources</Badge>
      </div>
      <form onSubmit={ask} className="flex gap-2">
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={500}
          placeholder="e.g. What did the witness say about the weapon?"
          className="flex-1 px-3 py-2 text-sm border border-line-300 rounded-sm focus:outline-none focus:border-navy-500"
          aria-label="Question about this case"
        />
        <Button type="submit" variant="primary" disabled={busy || question.trim().length < 3}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : 'Ask'}
        </Button>
      </form>

      {busy && <p className="text-xs text-ink-500 mt-3">Reading the filed documents… small local models can take a few seconds.</p>}
      {error && <p className="text-sm text-status-urgent mt-3">{error}</p>}

      {result && !busy && (
        <div className="mt-4 space-y-3">
          <AnswerText text={result.answer} />
          {result.citations.length > 0 && (
            <div>
              <p className="text-xs font-medium text-ink-500 uppercase tracking-wide mb-1.5">Sources</p>
              <ul className="space-y-1.5">
                {result.citations.map((c) => (
                  <li key={c.ref} className="text-xs text-ink-700 border-l-2 border-line-300 pl-2">
                    <button
                      type="button"
                      onClick={() => onOpenDocument?.(c.documentId)}
                      className="font-medium text-navy-700 hover:underline text-left"
                    >
                      [{c.ref}] {c.title}
                    </button>
                    <span className="block text-ink-500 line-clamp-2">“{c.excerpt}”</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-[11px] text-ink-500">Generated by {result.model}. Not legal advice; confirm against the original documents.</p>
        </div>
      )}
    </Card>
  );
};
