import React, { useId } from 'react';

/** Handwriting fonts that ship with macOS and Windows, with a generic fallback. */
const HAND = "'Segoe Print', 'Bradley Hand', 'Marker Felt', 'Chalkboard SE', 'Comic Neue', cursive";

const INK = 'var(--aa-text-dim)';
const TEXT = 'var(--aa-text)';
const MUTE = 'var(--aa-text-mute)';
const PAPER = 'var(--aa-panel)';

/** Run strip outcomes, left to right: seven passes, a failure, a pass, a manual check. */
const RUN = ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'bad', 'ok', 'warn'] as const;

/**
 * Draw one step caption: a numbered line in marker plus a smaller note.
 *
 * @param props - Position, step number, title, and note.
 * @returns SVG text group.
 */
function Caption({ x, y, step, title, note }: { x: number; y: number; step: number; title: string; note: string }) {
  return (
    <g fontFamily={HAND} transform={`rotate(-1.2 ${x} ${y})`}>
      <text x={x} y={y} fontSize="19" fill={TEXT}>
        <tspan fill="var(--aa-accent)" fontWeight="700">{step}.</tspan> {title}
      </text>
      <text x={x + 2} y={y + 23} fontSize="14.5" fill={MUTE}>{note}</text>
    </g>
  );
}

/**
 * Hand-drawn sketch of the Api-Agent workflow for the sign-in screen: import
 * the API, generate and review cases, run suites, send the release mail.
 *
 * Shapes go through a turbulence filter so lines wobble like marker on paper;
 * text stays crisp. Colours come from the theme tokens, so the sketch follows
 * light and dark mode.
 *
 * @returns Decorative SVG with a text alternative.
 */
export default function WorkflowSketch({ className }: { className?: string }) {
  // Unique per instance so two sketches on one page never share filter or label ids.
  const uid = useId().replace(/:/g, '');
  const marker = `marker-${uid}`;
  return (
    <svg viewBox="0 0 640 500" role="img" aria-labelledby={`title-${uid} desc-${uid}`} className={className}>
      <title id={`title-${uid}`}>How Api-Agent works</title>
      <desc id={`desc-${uid}`}>
        Four steps: import the API, generate and review test cases, run suites and log failures as bugs, then send the
        release mail drafted from the results.
      </desc>
      <defs>
        <filter id={marker} x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7" />
          <feDisplacementMap in="SourceGraphic" scale="3.2" />
        </filter>
      </defs>

      <g filter={`url(#${marker})`} fill="none" stroke={INK} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        {/* 1. Request card */}
        <rect x="24" y="40" width="230" height="122" rx="7" fill={PAPER} />
        <path d="M44 106h150M56 126h112M56 146h78" stroke={MUTE} strokeWidth="3.4" />

        {/* 2. Checklist on a clipboard */}
        <rect x="380" y="30" width="236" height="168" rx="7" fill={PAPER} />
        <rect x="462" y="19" width="72" height="22" rx="5" fill="var(--aa-panel-alt)" />
        {[72, 114, 156].map((row) => (
          <g key={row}>
            <rect x="398" y={row - 15} width="19" height="19" rx="3" />
            <path d={`M401 ${row - 5}l6 7l11-15`} stroke="var(--aa-ok)" strokeWidth="3.2" />
          </g>
        ))}

        {/* 3. Run strip */}
        <rect x="380" y="308" width="236" height="92" rx="7" fill={PAPER} />
        {RUN.map((outcome, index) => {
          const x = 397 + index * 21;
          const tone = outcome === 'ok' ? 'var(--aa-ok)' : outcome === 'bad' ? 'var(--aa-bad)' : 'var(--aa-warn)';
          return <rect key={index} x={x} y="344" width="15" height="15" rx="2" stroke={tone} fill={`var(--aa-${outcome}-soft)`} />;
        })}
        <path d="M549 348l7 7M556 348l-7 7" stroke="var(--aa-bad)" strokeWidth="2.6" />

        {/* 4. Envelope */}
        <rect x="40" y="300" width="212" height="122" rx="6" fill={PAPER} />
        <path d="M40 304l106 68l106-68" />

        {/* Arrows between the steps */}
        <g stroke="var(--aa-accent)" strokeWidth="2.6">
          <path d="M264 98c38-30 74-30 106-6" />
          <path d="M357 80l14 13l-18 5" />
          <path d="M604 262c10 12-6 22 2 38" />
          <path d="M596 291l10 10l7-13" />
          <path d="M372 354c-40 30-74 28-108 2" />
          <path d="M277 346l-13 10l15 8" />
        </g>
      </g>

      {/* Crisp text on top of the sketch */}
      <g fontFamily="var(--aa-font-mono)" fontSize="15">
        <text x="44" y="80" fill="var(--aa-ok)" fontWeight="700">GET</text>
        <text x="86" y="80" fill={TEXT}>/orders/{'{id}'}</text>
      </g>
      <g fontFamily={HAND} fontSize="15" fill={TEXT}>
        <text x="428" y="72">returns 200 + body</text>
        <text x="428" y="114">bad id → 404</text>
        <text x="428" y="156">create → pay → refund</text>
        <text x="396" y="334" fontSize="16" fontWeight="700">run #18</text>
        <text x="396" y="384" fontSize="13.5" fill={MUTE}>11 passed · 1 failed · 1 manual</text>
        <text x="60" y="404" fontSize="14">QA sign-off · v2.4</text>
      </g>
      <g fontFamily={HAND} fontSize="13.5" fill="var(--aa-bad)" transform="rotate(-4 540 296)">
        <text x="512" y="296">bug #212</text>
      </g>
      <path d="M552 342c-6-12-6-22-8-34" fill="none" stroke="var(--aa-bad)" strokeWidth="1.8" strokeLinecap="round" filter={`url(#${marker})`} />

      <Caption x={24} y={194} step={1} title="import the API" note="OpenAPI, Postman, cURL, docs" />
      <Caption x={380} y={228} step={2} title="generate + review cases" note="single calls, flows, manual checks" />
      <Caption x={380} y={432} step={3} title="run the suites" note="failures become bug reports" />
      <Caption x={40} y={456} step={4} title="send the release mail" note="drafted from the results" />
    </svg>
  );
}
