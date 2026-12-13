// One consistent line-icon set (24 px grid, 1.7 px rounded strokes), drawn for OpenComs.
import type { SVGProps } from 'react';

const paths: Record<string, React.ReactNode> = {
  computer: (
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="2.2" />
      <path d="M1.8 19.5h20.4" />
      <path d="M9.5 16.5l-.6 3M14.5 16.5l.6 3" />
    </>
  ),
  folder: <path d="M3 7.2c0-1.2.9-2.2 2.2-2.2h3.9c.6 0 1.1.3 1.5.7l1.2 1.4c.4.4.9.7 1.5.7h5.5c1.2 0 2.2 1 2.2 2.2v7.8c0 1.2-1 2.2-2.2 2.2H5.2C4 20 3 19 3 17.8V7.2z" />,
  folderOpen: (
    <>
      <path d="M3 17.5V7.2C3 6 4 5 5.2 5h3.9c.6 0 1.1.3 1.5.7l1.2 1.4c.4.4.9.7 1.5.7h4.6c1.2 0 2.2 1 2.2 2.2v.8" />
      <path d="M3.2 18.2l2.3-6.6c.3-.9 1.1-1.4 2-1.4h12.4c1.4 0 2.4 1.4 1.9 2.7l-2 5.4c-.3.9-1.1 1.4-2 1.4H5.2c-1.4 0-2.4-1.3-2-2.6" />
    </>
  ),
  arrowRight: <path d="M5 12h14M13 6l6 6-6 6" />,
  arrowLeft: <path d="M19 12H5M11 6l-6 6 6 6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  sparkle: (
    <>
      <path d="M12 3.5l1.6 4.6c.3.9 1 1.6 1.9 1.9l4.6 1.6-4.6 1.6c-.9.3-1.6 1-1.9 1.9L12 19.7l-1.6-4.6c-.3-.9-1-1.6-1.9-1.9l-4.6-1.6 4.6-1.6c.9-.3 1.6-1 1.9-1.9L12 3.5z" />
      <path d="M19 2.8v2.6M20.3 4.1h-2.6" />
    </>
  ),
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.3" />
      <path d="M15.5 15.5l4.7 4.7" />
    </>
  ),
  question: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.4a2.5 2.5 0 014.9.7c0 1.7-2.5 2.2-2.5 3.9" />
      <path d="M12 17.2h.01" />
    </>
  ),
  warning: (
    <>
      <path d="M10.3 4.2L2.9 17.4c-.8 1.3.2 3 1.7 3h14.8c1.5 0 2.5-1.7 1.7-3L13.7 4.2c-.8-1.3-2.6-1.3-3.4 0z" />
      <path d="M12 9.5v4M12 17h.01" />
    </>
  ),
  lock: (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
      <path d="M8 10.5V7.8a4 4 0 018 0v2.7" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l7.5 3v5.6c0 4.6-3.2 8.2-7.5 9.4-4.3-1.2-7.5-4.8-7.5-9.4V6L12 3z" />
      <path d="M8.8 12.2l2.2 2.2 4.3-4.4" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14.5L4 9.5l5-5" />
      <path d="M4.5 9.5h10a5.5 5.5 0 010 11H11" />
    </>
  ),
  finder: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="M12 3.5c-1.6 3.4-2 6.4-1.5 9.5H13c-.4 2.6-.3 5 .3 7.5" />
      <path d="M8 8.5v1.5M16 8.5v1.5" />
      <path d="M7.5 15.2c2.8 1.8 6.2 1.8 9 0" />
    </>
  ),
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2.5" />,
  dots: (
    <>
      <circle cx="6" cy="12" r="1.3" />
      <circle cx="12" cy="12" r="1.3" />
      <circle cx="18" cy="12" r="1.3" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5" />
      <path d="M5 19.5h14" />
    </>
  ),
  home: <path d="M4 10.5L12 4l8 6.5V19a1.5 1.5 0 01-1.5 1.5H15v-5.5H9v5.5H5.5A1.5 1.5 0 014 19v-8.5z" />,
  desktop: (
    <>
      <rect x="3" y="4" width="18" height="12.5" rx="2" />
      <path d="M8.5 20h7M12 16.5V20" />
    </>
  ),
  cloud: <path d="M7 18.5h10.5a4 4 0 00.7-7.9 5.5 5.5 0 00-10.6-1.5A4.8 4.8 0 007 18.5z" />,
  photo: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <circle cx="9" cy="10" r="1.7" />
      <path d="M20.5 15.5l-4.5-4.5-8 8" />
    </>
  ),
  chevron: <path d="M9.5 6l6 6-6 6" />,
  chevronDown: <path d="M6 9.5l6 6 6-6" />,
  plus: <path d="M12 5.5v13M5.5 12h13" />,
  rename: (
    <>
      <path d="M4 20h4.5L19 9.5a2.1 2.1 0 00-3-3L5.5 17 4 20z" />
      <path d="M14.5 8l2.5 2.5" />
    </>
  ),
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {paths[name]}
    </svg>
  );
}
