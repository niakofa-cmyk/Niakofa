type NiakofaRiverMarkProps = {
  className?: string;
};

export function NiakofaRiverMark({ className }: NiakofaRiverMarkProps) {
  return (
    <svg
      viewBox="0 0 48 48"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M4 30c5-4 9-4 14 0s9 4 14 0 8-3 12-1M5 36c5-3 9-3 14 0s9 3 14 0 7-2 11 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M13 23c4-9 12-13 21-9-3 0-5 2-6 4 4 0 7 2 9 5-5-2-10-1-14 3-3-2-6-3-10-3Z"
        fill="currentColor"
      />
      <path
        d="M30 14c2-3 1-6-1-7-2 0-3 2-3 4 1 1 2 2 4 3Z"
        fill="currentColor"
      />
    </svg>
  );
}
