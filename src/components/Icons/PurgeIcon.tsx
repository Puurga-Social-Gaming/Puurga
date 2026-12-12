import React, { useEffect, useState } from 'react';
import { useTheme } from '../../context/ThemeContext';
import purgeDark from '../../puurge_img/purge-dark.png';
import purgeLight from '../../puurge_img/purge-light.png';

interface PurgeIconProps {
  size?: number;
  className?: string;
}

/**
 * Theme-aware Purge mark (transparent PNGs from folder-1 logos).
 * Dark UI → orange scythe; Light UI → charcoal scythe.
 */
const PurgeIcon: React.FC<PurgeIconProps> = ({ size = 14, className = '' }) => {
  const { theme } = useTheme();
  const preferred = theme === 'dark' ? purgeDark : purgeLight;
  const [src, setSrc] = useState(preferred);

  useEffect(() => {
    setSrc(theme === 'dark' ? purgeDark : purgeLight);
  }, [theme]);

  return (
    <img
      src={src}
      alt="Purge"
      width={size}
      height={size}
      className={`object-contain shrink-0 ${className}`}
      style={{ width: size, height: size, minWidth: size, minHeight: size }}
      draggable={false}
      onError={() => {
        // Fallback to the other theme asset if one fails to load
        setSrc((cur) => (cur === purgeDark ? purgeLight : purgeDark));
      }}
    />
  );
};

export default PurgeIcon;
