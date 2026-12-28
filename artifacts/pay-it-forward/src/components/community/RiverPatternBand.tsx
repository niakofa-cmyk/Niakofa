import { useId } from "react";

interface RiverPatternBandProps {
  className?: string;
}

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
          <pattern id={patternId} width="24" height="8" patternUnits="userSpaceOnUse">
            <rect width="24" height="8" fill="var(--river-cream)" />
            <path d="M0 4 4 0 8 4 4 8Z M16 4 20 0 24 4 20 8Z" fill="var(--river-clay)" />
            <path d="M8 4 12 0 16 4 12 8Z" fill="var(--river-navy)" opacity=".72" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${patternId})`} />
      </svg>
    </div>
  );
}
