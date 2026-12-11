import { useId } from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

/**
 * EasyTodo "Cascade Prism" Brand Mark
 * Three 45-degree parallel planes converging into a luminous Emerald (#10B276) folded checkmark.
 * Uses per-instance SVG gradient IDs and CSS tokens so Light/Dark modes adapt seamlessly.
 */
export function BrandMark({ size = 18, className }: IconProps) {
  const uid = useId().replace(/:/g, '');
  const g1 = `${uid}-p1`;
  const g2 = `${uid}-p2`;
  const g3l = `${uid}-p3l`;
  const g3r = `${uid}-p3r`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={g1} x1="16" y1="14" x2="94" y2="66" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--mark-p1-start)' }} />
          <stop offset="100%" style={{ stopColor: 'var(--mark-p1-end)' }} />
        </linearGradient>
        <linearGradient id={g2} x1="14" y1="30" x2="104" y2="88" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--mark-p2-start)' }} />
          <stop offset="100%" style={{ stopColor: 'var(--mark-p2-end)' }} />
        </linearGradient>
        <linearGradient id={g3l} x1="14" y1="64" x2="58" y2="106" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--mark-p3l-start)' }} />
          <stop offset="100%" style={{ stopColor: 'var(--mark-p3l-end)' }} />
        </linearGradient>
        <linearGradient id={g3r} x1="40" y1="112" x2="114" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" style={{ stopColor: 'var(--mark-p3r-start)' }} />
          <stop offset="48%" style={{ stopColor: 'var(--mark-p3r-mid)' }} />
          <stop offset="100%" style={{ stopColor: 'var(--mark-p3r-end)' }} />
        </linearGradient>
      </defs>
      <path
        d="M27 33L44 50L80 14C83 11 87.8 11 90.8 14L93.4 16.6C96.4 19.6 96.4 24.4 93.4 27.4L50 70.8C46.7 74.1 41.3 74.1 38 70.8L15 47.8C12 44.8 12 40 15 37L17.6 34.4C20.2 31.8 24.4 31.8 27 33Z"
        fill={`url(#${g1})`}
      />
      <path
        d="M26 51.5L45.5 71L90 26.5C93 23.5 97.8 23.5 100.8 26.5L103.4 29.1C106.4 32.1 106.4 36.9 103.4 39.9L51.5 91.8C48.2 95.1 42.8 95.1 39.5 91.8L14 66.3C11 63.3 11 58.5 14 55.5L16.6 52.9C19.2 50.3 23.4 50.3 26 51.5Z"
        fill={`url(#${g2})`}
      />
      <path
        d="M13.5 75.5L21.8 67.2C25.1 63.9 30.5 63.9 33.8 67.2L60.2 93.6L47.6 106.2C44.3 109.5 38.9 109.5 35.6 106.2L13.5 84.1C11.1 81.7 11.1 77.9 13.5 75.5Z"
        fill={`url(#${g3l})`}
      />
      <path
        d="M40.5 95L98.5 37C101.8 33.7 107.2 33.7 110.5 37L114.8 41.3C118.1 44.6 118.1 50 114.8 53.3L56.2 111.9C51.9 116.2 44.9 116.2 40.6 111.9L40 111.3C36 107.3 36 99.5 40.5 95Z"
        fill={`url(#${g3r})`}
      />
    </svg>
  );
}

const baseProps = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
  'aria-hidden': true as const,
});

export function IconPlus({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M8 3.25V12.75M3.25 8H12.75" />
    </svg>
  );
}

export function IconBell({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12.2 10.6H3.8C4.45 9.8 4.8 8.9 4.8 7.5V6.6C4.8 4.8 6.23 3.4 8 3.4C9.77 3.4 11.2 4.8 11.2 6.6V7.5C11.2 8.9 11.55 9.8 12.2 10.6Z" />
      <path d="M6.65 12.6C6.95 13.15 7.43 13.5 8 13.5C8.57 13.5 9.05 13.15 9.35 12.6" />
    </svg>
  );
}

export function IconBellOff({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M11.2 7.5V6.6C11.2 4.8 9.77 3.4 8 3.4C7.28 3.4 6.62 3.64 6.09 4.04" />
      <path d="M4.8 6.8V7.5C4.8 8.9 4.45 9.8 3.8 10.6H10.6" />
      <path d="M6.65 12.6C6.95 13.15 7.43 13.5 8 13.5C8.57 13.5 9.05 13.15 9.35 12.6" />
      <path d="M2.6 2.6L13.4 13.4" />
    </svg>
  );
}

export function IconSettings({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="8" cy="8" r="2.1" />
      <path d="M8 2.2V3.3M8 12.7V13.8M2.2 8H3.3M12.7 8H13.8M3.9 3.9L4.7 4.7M11.3 11.3L12.1 12.1M12.1 3.9L11.3 4.7M4.7 11.3L3.9 12.1" />
    </svg>
  );
}

export function IconClose({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M4 4L12 12M12 4L4 12" />
    </svg>
  );
}

export function IconMinimize({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M3.5 8H12.5" />
    </svg>
  );
}

export function IconPin({
  size = 13,
  filled = false,
  className,
}: IconProps & { filled?: boolean }) {
  return (
    <svg {...baseProps(size, className)}>
      <path
        d="M9.7 2.8L13.2 6.3L11.9 7.6L10.7 7.1L8.4 9.4L8.8 11.1L7.7 12.2L5.5 10L2.8 13.2L6 10.5L3.8 8.3L4.9 7.2L6.6 7.6L8.9 5.3L8.4 4.1L9.7 2.8Z"
        fill={filled ? 'currentColor' : 'none'}
      />
    </svg>
  );
}

export function IconTrash({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M3.2 4.6H12.8" />
      <path d="M6.2 4.6V3.3C6.2 2.9 6.5 2.6 6.9 2.6H9.1C9.5 2.6 9.8 2.9 9.8 3.3V4.6" />
      <path d="M4.4 4.6L5 12.4C5.05 12.95 5.5 13.4 6.05 13.4H9.95C10.5 13.4 10.95 12.95 11 12.4L11.6 4.6" />
    </svg>
  );
}

export function IconNote({ size = 12, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M3 4.5H13M3 8H11.5M3 11.5H8.5" />
    </svg>
  );
}

export function IconUndo({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M5.4 4.2L2.8 6.8L5.4 9.4" />
      <path d="M3.1 6.8H9.6C11.4 6.8 12.8 8.15 12.8 9.85C12.8 11.55 11.4 12.8 9.6 12.8H7.2" />
    </svg>
  );
}

export function IconCheck({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)} strokeWidth={1.8}>
      <path d="M3.2 8.4L6.4 11.6L12.8 4.8" />
    </svg>
  );
}

export function IconAiCheck({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M2.5 8.8L5.6 11.9L11.6 5.4" strokeWidth={1.8} />
      <path
        d="M12.4 2.1L12.9 3.6L14.4 4.1L12.9 4.6L12.4 6.1L11.9 4.6L10.4 4.1L11.9 3.6L12.4 2.1Z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

export function IconChevronRight({ size = 12, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M6 3.5L10.5 8L6 12.5" />
    </svg>
  );
}

export function IconChevronLeft({ size = 12, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M10 3.5L5.5 8L10 12.5" />
    </svg>
  );
}

export function IconSearch({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="7.2" cy="7.2" r="4.3" />
      <path d="M10.5 10.5L13.3 13.3" />
    </svg>
  );
}

export function IconRefresh({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M13 8A5 5 0 1 1 11.4 4.3" />
      <path d="M12.4 2.4V4.8H10" />
    </svg>
  );
}

export function IconPlug({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M6 2.5V5.2M10 2.5V5.2M4.4 5.2H11.6V7.6C11.6 9.5 10 11 8 11C6 11 4.4 9.5 4.4 7.6V5.2ZM8 11V13.6" />
    </svg>
  );
}

export function IconSliders({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M2.5 4.5H5.5M8.5 4.5H13.5M2.5 8H10M13 8H13.5M2.5 11.5H4.5M7.5 11.5H13.5" />
      <circle cx="7" cy="4.5" r="1.4" />
      <circle cx="11.5" cy="8" r="1.4" />
      <circle cx="6" cy="11.5" r="1.4" />
    </svg>
  );
}

export function IconDatabase({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <ellipse cx="8" cy="4.2" rx="4.8" ry="1.8" />
      <path d="M3.2 4.2V11.8C3.2 12.8 5.35 13.6 8 13.6C10.65 13.6 12.8 12.8 12.8 11.8V4.2" />
      <path d="M3.2 8C3.2 9 5.35 9.8 8 9.8C10.65 9.8 12.8 9 12.8 8" />
    </svg>
  );
}

export function IconCopy({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="5.4" y="5.4" width="7.8" height="7.8" rx="1.6" />
      <path d="M10.6 5.4V3.8C10.6 3.15 10.05 2.6 9.4 2.6H3.8C3.15 2.6 2.6 3.15 2.6 3.8V9.4C2.6 10.05 3.15 10.6 3.8 10.6H5.4" />
    </svg>
  );
}

export function IconDownload({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M8 2.8V10M5.2 7.4L8 10.2L10.8 7.4M3.2 12.8H12.8" />
    </svg>
  );
}

export function IconArrowUp({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M8 12.4V3.6M4.8 6.8L8 3.6L11.2 6.8" />
    </svg>
  );
}

export function IconLogOut({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M6.4 2.8H4C3.3 2.8 2.8 3.3 2.8 4V12C2.8 12.7 3.3 13.2 4 13.2H6.4" />
      <path d="M10.4 5.4L13.2 8L10.4 10.6M6.2 8H13" />
    </svg>
  );
}

export function IconReturn({ size = 12, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12.4 4.2V7.6C12.4 8.7 11.5 9.6 10.4 9.6H3.6" />
      <path d="M6.2 7L3.6 9.6L6.2 12.2" />
    </svg>
  );
}
