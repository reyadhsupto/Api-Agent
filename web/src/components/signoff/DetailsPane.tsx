'use client';

import React, { useRef, useState } from 'react';

import Icon from '@/components/ui/Icon';
import { Button, Input, Select, Textarea, cx } from '@/components/ui/primitives';
import { SECTIONS_BY_KIND, type Approver, type ReleaseDetails, type ReleaseDocKind, type TextField } from '@/lib/releaseDocs';

import ApproverTable from './ApproverTable';
import { SECTIONS } from './sections';

/** A saved test run offered as a prefill source. */
export type PrefillRun = { id: string; name?: string; status?: string };
/** A saved Test Plan offered as a prefill source. */
export type PrefillPlan = { id: string; name?: string };

/**
 * Count the filled fields of one details section.
 *
 * @param id - Section ID.
 * @param details - Current release details.
 * @returns Filled count and total, or the approver count for sign-off.
 */
function sectionProgress(id: string, details: ReleaseDetails): { filled: number; total: number | null } {
  if (id === 'signoff') return { filled: details.approvers.filter((row) => row.name.trim()).length, total: null };
  const fields = SECTIONS.find((section) => section.id === id)?.fields || [];
  return { filled: fields.filter((field) => String(details[field.key] || '').trim()).length, total: fields.length };
}

/**
 * The release details pane: a fill-from-project bar, a section index, and
 * the sections the open document reads, each scrolling under a sticky header.
 *
 * @param props - Document kind, details, prefill sources, and handlers.
 * @returns Details pane element.
 */
export default function DetailsPane({
  kind,
  details,
  onField,
  onApprovers,
  runs,
  plans,
  runId,
  planId,
  onRunId,
  onPlanId,
  onPrefill,
  prefilling,
  disabled,
}: {
  kind: ReleaseDocKind;
  details: ReleaseDetails;
  onField: (key: TextField, value: string) => void;
  onApprovers: (next: Approver[]) => void;
  runs: PrefillRun[];
  plans: PrefillPlan[];
  runId: string;
  planId: string;
  onRunId: (id: string) => void;
  onPlanId: (id: string) => void;
  onPrefill: () => void;
  prefilling: boolean;
  disabled: boolean;
}) {
  const used = SECTIONS_BY_KIND[kind];
  const [openKind, setOpenKind] = useState(kind);
  const [open, setOpen] = useState<Set<string>>(() => new Set(used));
  const scrollRef = useRef<HTMLDivElement>(null);

  // A different document reads different sections: open those, close the rest.
  if (openKind !== kind) {
    setOpenKind(kind);
    setOpen(new Set(used));
  }

  /** Open or close one section. */
  const toggle = (id: string) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  /** Open a section and scroll it to the top of the pane. */
  const jump = (id: string) => {
    setOpen((current) => new Set(current).add(id));
    requestAnimationFrame(() => {
      const pane = scrollRef.current;
      const target = pane?.querySelector<HTMLElement>(`[data-section="${id}"]`);
      if (!pane || !target) return;
      const sticky = pane.querySelector<HTMLElement>('[data-details-header]')?.offsetHeight ?? 0;
      const top = target.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - sticky;
      pane.scrollTo({ top, behavior: 'smooth' });
      target.querySelector<HTMLElement>('input, textarea, select')?.focus({ preventScroll: true });
    });
  };

  return (
    <div ref={scrollRef} className="aa-scroll h-full min-h-0 overflow-y-auto">
      <div data-details-header="" className="sticky top-0 z-10 border-b border-line bg-panel px-3 pb-2 pt-2.5">
        <div className="flex items-center gap-1.5">
          <span className="shrink-0 text-caption font-semibold text-text-dim">Fill from</span>
          <Select className="!h-8 min-w-0 flex-1 text-caption" value={runId} onChange={(event) => onRunId(event.target.value)} aria-label="Test run to fill from">
            <option value="">{runs.length ? 'Test run' : 'No test runs yet'}</option>
            {runs.map((run) => <option key={run.id} value={run.id}>{run.name || 'Test run'}{run.status ? ` · ${run.status}` : ''}</option>)}
          </Select>
          <Select className="!h-8 min-w-0 flex-1 text-caption" value={planId} onChange={(event) => onPlanId(event.target.value)} aria-label="Test Plan to fill from">
            <option value="">{plans.length ? 'Test Plan (optional)' : 'No Test Plans yet'}</option>
            {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name || 'Test Plan'}</option>)}
          </Select>
          <Button
            small
            loading={prefilling}
            disabled={disabled || (!runId && !planId)}
            title="Fill empty fields with counts, pass rate, coverage, scope, and open defects. Typed text is never replaced."
            onClick={onPrefill}
          >
            Fill
          </Button>
        </div>
        <nav aria-label="Release detail sections" className="mt-2 flex flex-wrap gap-1">
          {SECTIONS.map((section) => {
            const progress = sectionProgress(section.id, details);
            const complete = progress.total !== null ? progress.filled === progress.total : progress.filled > 0;
            const isUsed = used.includes(section.id);
            return (
              <button
                key={section.id}
                type="button"
                onClick={() => jump(section.id)}
                title={isUsed ? undefined : 'Not used by this document'}
                className={cx(
                  'inline-flex h-6 items-center gap-1 rounded-pill border px-2 text-micro font-semibold transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                  isUsed ? 'border-line bg-panel-alt text-text hover:border-line-accent' : 'border-dashed border-line text-text-mute hover:text-text-dim',
                )}
              >
                {complete ? <Icon name="check" size={10} className="text-ok" /> : null}
                {section.title}
                <span className="font-mono font-normal text-text-mute">
                  {progress.total === null ? progress.filled : `${progress.filled}/${progress.total}`}
                </span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="divide-y divide-line-soft">
        {SECTIONS.map((section) => {
          const isUsed = used.includes(section.id);
          const isOpen = open.has(section.id);
          const progress = sectionProgress(section.id, details);
          const panelId = `signoff-section-${section.id}`;
          return (
            <section key={section.id} data-section={section.id} className="px-3">
              <h2>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => toggle(section.id)}
                  className="flex w-full items-center gap-2 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40"
                >
                  <Icon name="chevronRight" size={13} className={cx('shrink-0 text-text-mute transition-transform', isOpen && 'rotate-90')} />
                  <span className={cx('text-body-sm font-semibold', isUsed ? 'text-text' : 'text-text-dim')}>{section.title}</span>
                  <span className="text-micro text-text-mute">
                    {section.id === 'signoff'
                      ? `${progress.filled} ${progress.filled === 1 ? 'approver' : 'approvers'}`
                      : `${progress.filled}/${progress.total}`}
                    {isUsed ? '' : ' · not used by this document'}
                  </span>
                </button>
              </h2>
              {isOpen ? (
                <div id={panelId} className="pb-3">
                  {section.id === 'signoff' ? (
                    <ApproverTable approvers={details.approvers} due={details.signoff_due} onDue={(value) => onField('signoff_due', value)} onChange={onApprovers} />
                  ) : (
                    <div className="grid gap-x-2.5 gap-y-2 sm:grid-cols-2">
                      {section.fields.map((field) => (
                        <label key={field.key} className={cx('block text-caption font-semibold text-text-dim', (field.multiline || field.wide) && 'sm:col-span-2')}>
                          {field.label}
                          {field.multiline ? (
                            <Textarea
                              className="mt-1 max-h-80 min-h-[4rem] text-body-sm [field-sizing:content]"
                              value={details[field.key]}
                              onChange={(event) => onField(field.key, event.target.value)}
                              placeholder={field.placeholder}
                            />
                          ) : (
                            <Input
                              className="mt-1 !h-8 text-body-sm"
                              type={field.type || 'text'}
                              value={details[field.key]}
                              onChange={(event) => onField(field.key, event.target.value)}
                              placeholder={field.placeholder}
                            />
                          )}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
