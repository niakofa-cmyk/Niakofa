import { useId } from "react";

interface RiverPatternBandProps {
  className?: string;
}

/**
 * Geometric pattern band from the approved light/dark master boards:
 * interlocking navy/teal/cyan diamonds with clay and cream accents.
 * Used as the visible top frame on every screen and as a divider at
 * shell/Home/Moments/People edges. Decorative only.
 */
export function RiverPatternBand({ className }: RiverPatternBandProps) {
  const patternId = `river-band-${useId().replace(/:/g, "")}`;

  return (
    <div className={className} aria-hidden="true">
      <svg
        className="block h-full w-full"
        width="100%"
        height="100%"
        focusable="false"
        aria-hidden="true"
      >
        <defs>
          <pattern id={patternId} width="48" height="16" patternUnits="userSpaceOnUse">
            <rect width="48" height="16" fill="var(--river-navy)" />
            <path
              d="M-12 8 0 -4 12 8 0 20Z M12 8 24 -4 36 8 24 20Z M36 8 48 -4 60 8 48 20Z"
              fill="none"
              stroke="var(--river-teal)"
              strokeWidth="2"
            />
            <path
              d="M0 8 12 -4 24 8 12 20Z M24 8 36 -4 48 8 36 20Z"
              fill="none"
              stroke="var(--river-cyan)"
              strokeWidth="1.4"
              opacity=".85"
            />
            <path d="M12 2.5 17.5 8 12 13.5 6.5 8Z" fill="var(--river-clay)" />
            <path d="M36 2.5 41.5 8 36 13.5 30.5 8Z" fill="var(--river-teal)" />
            <path d="M0 4 4 8 0 12 -4 8Z M48 4 52 8 48 12 44 8Z" fill="var(--river-cyan)" />
            <path d="M24 4.5 27.5 8 24 11.5 20.5 8Z" fill="var(--river-cream)" />
            <circle cx="12" cy="8" r="1.3" fill="var(--river-cream)" />
            <circle cx="36" cy="8" r="1.3" fill="var(--river-clay)" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${patternId})`} />
      </svg>
    </div>
  );
}
