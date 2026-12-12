import React, { useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from '../../lib/supabaseClient';

interface SupabaseVideoProps {
  src: string;
  className?: string;
  style?: React.CSSProperties;
  onError?: (e: React.SyntheticEvent<HTMLVideoElement>) => void;
  onLoad?: () => void;
  controls?: boolean;
  muted?: boolean;
  autoPlay?: boolean;
  loop?: boolean;
  playsInline?: boolean;
  onClick?: (e: React.MouseEvent<HTMLVideoElement>) => void;
}

/**
 * Mobile-safe video: muted autoplay + playsInline (iOS/Android).
 * No custom play overlay — native video + controls only.
 */
const SupabaseVideo: React.FC<SupabaseVideoProps> = ({
  src,
  className = '',
  style,
  onError,
  onLoad,
  controls = true,
  muted = true,
  autoPlay = true,
  loop = true,
  playsInline = true,
  onClick,
}) => {
  const [videoSrc, setVideoSrc] = useState<string>(src);
  const [failed, setFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const setVideoNode = useCallback(
    (node: HTMLVideoElement | null) => {
      videoRef.current = node;
      if (node && playsInline) {
        node.setAttribute('playsinline', 'true');
        node.setAttribute('webkit-playsinline', 'true');
        node.muted = muted;
      }
    },
    [playsInline, muted]
  );

  useEffect(() => {
    setFailed(false);
    setVideoSrc(src);

    const processVideo = async () => {
      if (supabase && src.includes('supabase.co/storage/v1/object/public/')) {
        try {
          const urlObj = new URL(src);
          const pathParts = urlObj.pathname.split('/object/public/');
          if (pathParts.length === 2) {
            const [bucket, ...filePathParts] = pathParts[1].split('/');
            const filePath = filePathParts.join('/');

            if (bucket !== 'Media') {
              const { data, error } = await supabase.storage
                .from(bucket)
                .createSignedUrl(filePath, 3600);

              if (data?.signedUrl && !error) {
                setVideoSrc(data.signedUrl);
              }
            }
          }
        } catch (error) {
          console.error('Error processing Supabase video:', error);
        }
      }
    };

    void processVideo();
  }, [src]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !autoPlay) return;

    el.muted = true;
    const tryPlay = () => {
      void el.play().catch(() => {});
    };

    if (el.readyState >= 2) tryPlay();
    else el.addEventListener('loadeddata', tryPlay, { once: true });

    return () => {
      el.removeEventListener('loadeddata', tryPlay);
    };
  }, [videoSrc, autoPlay]);

  if (failed) {
    return (
      <div
        className={`flex items-center justify-center bg-foreground/5 text-muted text-xs ${className}`}
        style={style}
      >
        Video unavailable
      </div>
    );
  }

  return (
    <video
      ref={setVideoNode}
      key={videoSrc}
      src={videoSrc}
      className={`bg-black ${className}`}
      style={{
        minHeight: 160,
        width: '100%',
        ...style,
      }}
      controls={controls}
      muted={muted}
      autoPlay={autoPlay}
      loop={loop}
      playsInline={playsInline}
      preload="auto"
      controlsList="nodownload"
      onClick={onClick}
      onLoadedData={() => {
        if (onLoad) onLoad();
      }}
      onCanPlay={() => {
        const el = videoRef.current;
        if (el && autoPlay) {
          el.muted = true;
          void el.play().catch(() => {});
        }
      }}
      onError={(e) => {
        console.error('Video failed to load:', videoSrc);
        setFailed(true);
        if (onError) onError(e);
      }}
    />
  );
};

export default SupabaseVideo;
