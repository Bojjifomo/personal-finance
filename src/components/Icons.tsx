import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

const base = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
});

export const IconHome: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...base(size, className)}>
    <path d="M3 10.5 12 3l9 7.5" />
    <path d="M5.5 9.5V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.5" />
  </svg>
);

export const IconList: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...base(size, className)}>
    <path d="M8 6h12" />
    <path d="M8 12h12" />
    <path d="M8 18h12" />
    <circle cx="4" cy="6" r="1" fill="currentColor" stroke="none" />
    <circle cx="4" cy="12" r="1" fill="currentColor" stroke="none" />
    <circle cx="4" cy="18" r="1" fill="currentColor" stroke="none" />
  </svg>
);

export const IconChart: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...base(size, className)}>
    <path d="M3 3v18h18" />
    <path d="M7 15l4-4 3 3 6-7" />
  </svg>
);

export const IconSpark: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...base(size, className)}>
    <path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z" />
  </svg>
);

export const IconPlus: React.FC<IconProps> = ({ size = 22, className }) => (
  <svg {...base(size, className)} strokeWidth={2.4}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconSliders: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...base(size, className)}>
    <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3" />
    <path d="M2 14h4M10 8h4M18 16h4" />
  </svg>
);

export const IconChevronLeft: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...base(size, className)}>
    <path d="M15 18l-6-6 6-6" />
  </svg>
);

export const IconChevronRight: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...base(size, className)}>
    <path d="M9 18l6-6-6-6" />
  </svg>
);

export const IconClose: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...base(size, className)}>
    <path d="M18 6L6 18M6 6l12 12" />
  </svg>
);

export const IconTrash: React.FC<IconProps> = ({ size = 17, className }) => (
  <svg {...base(size, className)}>
    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
  </svg>
);

export const IconSearch: React.FC<IconProps> = ({ size = 17, className }) => (
  <svg {...base(size, className)}>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
  </svg>
);

export const IconFlame: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <path d="M12 3c.5 3.5-2.5 5-2.5 8a3.5 3.5 0 0 0 7 0c0-2-1-3.5-2-5 2.5 1.2 4.5 3.8 4.5 7A7 7 0 1 1 5 13c0-3.2 2.5-6.2 7-10z" />
  </svg>
);

export const IconShield: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...base(size, className)}>
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
  </svg>
);

export const IconCheck: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...base(size, className)} strokeWidth={2.3}>
    <path d="M20 6L9 17l-5-5" />
  </svg>
);

export const IconDownload: React.FC<IconProps> = ({ size = 17, className }) => (
  <svg {...base(size, className)}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
  </svg>
);

export const IconUpload: React.FC<IconProps> = ({ size = 17, className }) => (
  <svg {...base(size, className)}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" />
  </svg>
);

export const IconLock: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...base(size, className)}>
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

export const IconSmartphone: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...base(size, className)}>
    <rect x="6" y="2" width="12" height="20" rx="2.5" />
    <path d="M11 18h2" />
  </svg>
);

export const IconCamera: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...base(size, className)}>
    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
    <circle cx="12" cy="13" r="4" />
  </svg>
);

export const IconWand: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...base(size, className)}>
    <path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8L19 13M17.8 6.2L19 5M3 21l9-9M12.2 6.2L11 5" />
  </svg>
);

export function CategoryIcon({ name, size = 17 }: { name: string; size?: number }) {
  switch (name) {
    case 'utensils':
      return (
        <svg {...base(size)}>
          <path d="M4 3v7a3 3 0 0 0 6 0V3M7 3v18M17 3v18M17 3a4 4 0 0 1 4 4v4h-4" />
        </svg>
      );
    case 'car':
      return (
        <svg {...base(size)}>
          <path d="M5 17H3v-5l2-5h14l2 5v5h-2M5 17a2 2 0 1 0 4 0M15 17a2 2 0 1 0 4 0M9 17h6" />
        </svg>
      );
    case 'home':
      return <IconHome size={size} />;
    case 'box':
      return (
        <svg {...base(size)}>
          <path d="M21 8l-9-5-9 5v8l9 5 9-5V8zM3 8l9 5 9-5M12 13v8" />
        </svg>
      );
    case 'phone':
      return <IconSmartphone size={size} />;
    case 'landmark':
      return (
        <svg {...base(size)}>
          <path d="M3 21h18M4 10h16M5 10v8M10 10v8M14 10v8M19 10v8M12 3l9 5H3l9-5z" />
        </svg>
      );
    case 'coffee':
      return (
        <svg {...base(size)}>
          <path d="M17 8h1a4 4 0 1 1 0 8h-1M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8zM6 2v3M10 2v3M14 2v3" />
        </svg>
      );
    case 'bag':
      return (
        <svg {...base(size)}>
          <path d="M6 8h12l1 13H5L6 8zM9 8V6a3 3 0 0 1 6 0v2" />
        </svg>
      );
    case 'sparkles':
      return <IconSpark size={size} />;
    case 'repeat':
      return (
        <svg {...base(size)}>
          <path d="M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3" />
        </svg>
      );
    default:
      return (
        <svg {...base(size)}>
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
          <circle cx="7" cy="7" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

export const IconStatement: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...base(size, className)} aria-hidden="true">
    <path d="M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21Z" />
    <path d="M9 8h6M9 12h6" />
  </svg>
);
