interface AnimatedCheckmarkProps {
  size?: number;
  className?: string;
  circleClassName?: string;
  strokeClassName?: string;
}

/**
 * Crisp 280ms stroke-dashoffset animated SVG checkmark for key clinical moments
 * (Cobro completed, Consentimiento signed, Loyalty reward unlocked).
 * Respects both OS prefers-reduced-motion and the in-app Reduced Motion toggle.
 */
export function AnimatedCheckmark({
  size = 24,
  className = '',
  circleClassName = 'text-emerald-600/20',
  strokeClassName = 'text-emerald-700',
}: AnimatedCheckmarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        fill="currentColor"
        className={circleClassName}
      />
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        className={`animate-check-circle ${strokeClassName}`}
      />
      <path
        d="M7.5 12.3L10.6 15.4L16.8 9.1"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`animate-check-path ${strokeClassName}`}
      />
    </svg>
  );
}
