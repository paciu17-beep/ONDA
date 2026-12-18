import { Disc3 } from 'lucide-react';
import React, { useState } from 'react';

interface ArtworkCoverProps {
  src: string | null;
  alt: string;
  sizeClass?: string;
  roundedClass?: string;
  iconSize?: number;
}

export const ArtworkCover: React.FC<ArtworkCoverProps> = ({
  src,
  alt,
  sizeClass = 'w-full aspect-square',
  roundedClass = 'rounded-2xl',
  iconSize = 40,
}) => {
  const [hasError, setHasError] = useState(false);

  if (!src || hasError) {
    return (
      <div
        className={`${sizeClass} ${roundedClass} relative flex items-center justify-center overflow-hidden bg-gradient-to-br from-stone-200 via-stone-100 to-stone-200 dark:from-zinc-800 dark:via-zinc-900 dark:to-zinc-800 border border-stone-200/80 dark:border-zinc-800 shrink-0`}
        aria-label={alt}
      >
        <div className="absolute inset-0 opacity-20 bg-[radial-gradient(circle_at_30%_30%,#E03E2D_0%,transparent_65%)]" />
        <Disc3
          size={iconSize}
          className="text-stone-400 dark:text-zinc-600"
          strokeWidth={1.5}
        />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setHasError(true)}
      className={`${sizeClass} ${roundedClass} object-cover border border-stone-200/80 dark:border-zinc-800 bg-stone-100 dark:bg-zinc-900 shrink-0`}
    />
  );
};
