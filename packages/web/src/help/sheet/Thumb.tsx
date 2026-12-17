/**
 * Screen thumbnails: a small drawing of each of Halley's main areas, with the part that matters
 * picked out, for goal guesses and the picture grid ("Something else"). Pointing is easier than
 * describing.
 */
import type { HelpArea } from '@halley/shared';

const INK = '#2F5D4A';
const LINE = '#B9CFC2';
const PAPER = '#FFFFFF';
const HI = '#F2B544';

/** One mini screen: a top bar, then the area's own layout with its key part highlighted. */
export function Thumb({ area }: { area: HelpArea }) {
  return (
    <svg data-testid={`help-thumb-${area}`} viewBox="0 0 96 64" width="96" height="64" role="img" aria-hidden className="shrink-0 rounded-lg border" style={{ borderColor: LINE, background: PAPER }}>
      <rect x="0" y="0" width="96" height="9" fill={LINE} />
      {area === 'drafts' && (
        <>
          <rect x="8" y="14" width="56" height="8" rx="2" fill="none" stroke={INK} />
          <rect x="66" y="14" width="22" height="8" rx="2" fill={HI} />
          {[28, 40, 52].map((y) => (
            <rect key={y} x="8" y={y} width="80" height="8" rx="2" fill={LINE} />
          ))}
        </>
      )}
      {area === 'editor' && (
        <>
          <rect x="4" y="13" width="34" height="47" rx="2" fill={LINE} />
          <rect x="8" y="18" width="24" height="5" rx="1" fill={HI} />
          <rect x="42" y="13" width="50" height="47" rx="2" fill="none" stroke={INK} />
        </>
      )}
      {area === 'preview' && (
        <>
          <rect x="4" y="13" width="22" height="47" rx="2" fill={LINE} />
          <rect x="30" y="13" width="62" height="47" rx="2" fill="none" stroke={INK} />
          <rect x="36" y="22" width="40" height="5" rx="1" fill={HI} />
          <rect x="36" y="32" width="50" height="3" rx="1" fill={LINE} />
          <rect x="36" y="38" width="44" height="3" rx="1" fill={LINE} />
        </>
      )}
      {area === 'pages' && (
        <>
          <rect x="30" y="13" width="62" height="47" rx="2" fill="none" stroke={INK} />
          <rect x="34" y="16" width="36" height="7" rx="2" fill={LINE} />
          <rect x="34" y="25" width="36" height="7" rx="2" fill={HI} />
          <rect x="4" y="13" width="22" height="47" rx="2" fill={LINE} />
        </>
      )}
      {area === 'publishing' && (
        <>
          <rect x="72" y="1.5" width="20" height="6" rx="2" fill={HI} />
          <rect x="18" y="16" width="60" height="40" rx="3" fill="none" stroke={INK} />
          <rect x="24" y="24" width="48" height="3" rx="1" fill={LINE} />
          <rect x="24" y="30" width="40" height="3" rx="1" fill={LINE} />
          <rect x="48" y="45" width="24" height="7" rx="2" fill={INK} />
        </>
      )}
      {area === 'assistant' && (
        <>
          <rect x="4" y="13" width="34" height="47" rx="2" fill="none" stroke={INK} />
          <rect x="8" y="17" width="20" height="5" rx="2" fill={LINE} />
          <rect x="14" y="26" width="20" height="5" rx="2" fill={LINE} />
          <rect x="7" y="50" width="28" height="7" rx="2" fill={HI} />
          <rect x="42" y="13" width="50" height="47" rx="2" fill={LINE} />
        </>
      )}
    </svg>
  );
}
