import React, { useState } from 'react';
import { Check, Loader2, ScanText, Sparkles } from 'lucide-react';
import { Badge, Button } from '../ui/Primitives';
import { confirmEntitiesRequest } from '../../services/api';
import { AiEntities, AiEntityLists, CaseFile } from '../../types';

const LABELS: Record<keyof AiEntityLists, string> = {
  persons: 'People',
  dates: 'Dates',
  sections: 'Legal sections',
  firNumbers: 'FIR numbers',
  evidenceRefs: 'Evidence references',
  locations: 'Places',
};

/**
 * AI-suggested details for one document. They are suggestions until a Registrar
 * confirms them (which records who did); everyone else sees them read-only,
 * clearly labelled. Registrars can remove a wrong suggestion before confirming.
 */
export const AiSuggestions = ({
  file,
  canConfirm,
  onConfirmed,
}: {
  file: CaseFile;
  canConfirm: boolean;
  onConfirmed: (fileId: string, entities: AiEntities) => void;
}) => {
  const [removed, setRemoved] = useState<Record<string, true>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ai = file.aiEntities;
  const inProgress = file.aiStatus === 'PENDING' || file.aiStatus === 'PROCESSING';

  if (!ai) {
    if (!inProgress && !file.ocrUsed) return null;
    return (
      <div className="flex flex-wrap items-center gap-2">
        {inProgress && <Badge tone="pending"><Loader2 size={12} className="animate-spin" /> AI is reading this document…</Badge>}
        {file.ocrUsed && <Badge tone="navy"><ScanText size={12} /> Text read from scan</Badge>}
      </div>
    );
  }

  const confirmed = ai.status === 'CONFIRMED';
  const keys = (Object.keys(LABELS) as (keyof AiEntityLists)[]).filter((k) => ai.entities[k]?.length);
  const keyOf = (k: string, v: string) => `${k}:${v}`;

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const kept = { ...ai.entities } as AiEntityLists;
      for (const k of keys) kept[k] = ai.entities[k].filter((v) => !removed[keyOf(k, v)]);
      onConfirmed(file.fileId, await confirmEntitiesRequest(file.fileId, kept));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-sm border border-line-200 bg-paper-50 p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles size={14} className="text-saffron-600" />
        <p className="text-xs font-medium text-ink-500 uppercase tracking-wide">Details found in this document</p>
        <Badge tone={confirmed ? 'resolved' : 'pending'}>{confirmed ? 'Confirmed by Registrar' : 'AI suggestion — unverified'}</Badge>
        {file.ocrUsed && <Badge tone="navy"><ScanText size={12} /> Read from scan</Badge>}
      </div>

      {keys.length === 0 ? (
        <p className="text-xs text-ink-500">No names, dates or sections were detected.</p>
      ) : (
        keys.map((k) => (
          <div key={k}>
            <p className="text-xs text-ink-500 mb-1">{LABELS[k]}</p>
            <div className="flex flex-wrap gap-1.5">
              {ai.entities[k].map((v) => {
                const gone = removed[keyOf(k, v)];
                return (
                  <button
                    key={v}
                    type="button"
                    disabled={confirmed || !canConfirm}
                    onClick={() => setRemoved((r) => {
                      const next = { ...r };
                      if (next[keyOf(k, v)]) delete next[keyOf(k, v)]; else next[keyOf(k, v)] = true;
                      return next;
                    })}
                    title={canConfirm && !confirmed ? 'Click to exclude a wrong suggestion' : undefined}
                    className={`px-2 py-0.5 rounded-full text-xs border ${gone ? 'line-through text-ink-500 border-line-200 bg-white' : 'text-navy-800 border-navy-100 bg-navy-50'} disabled:cursor-default`}
                  >
                    {v}
                  </button>
                );
              })}
            </div>
          </div>
        ))
      )}

      {error && <p className="text-xs text-status-urgent">{error}</p>}
      {canConfirm && !confirmed && (
        <Button variant="secondary" size="sm" onClick={confirm} disabled={busy}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Confirm details
        </Button>
      )}
    </div>
  );
};
