import { useState, useRef, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Volume2, VolumeX, Play } from 'lucide-react';
import { useOnboardingAudioStore } from '../../store/onboardingAudioStore';
import {
  getIntroVideoUrl,
  pickIntroVideoFile,
} from '../../services/introVideoService';
import { useMediaQuery } from '../../hooks/useMediaQuery';

const EXIT_FADE_MS = 220;

const VideoScreen = () => {
  const navigate = useNavigate();
  const videoRef = useRef<HTMLVideoElement>(null);
  const proceedLocked = useRef(false);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [isExiting, setIsExiting] = useState(false);
  const [started, setStarted] = useState(false);
  const [hasSound, setHasSound] = useState(true);
  const [ready, setReady] = useState(false);

  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const isNarrowPhone = useMediaQuery('(max-width: 639px)');

  const proceedToNext = useCallback(() => {
    if (proceedLocked.current) return;
    proceedLocked.current = true;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    setIsExiting(true);
    useOnboardingAudioStore.getState().startAudio();

    setTimeout(() => {
      navigate('/onboarding/language');
    }, EXIT_FADE_MS);
  }, [navigate]);

  useEffect(() => {
    let cancelled = false;
    const file = pickIntroVideoFile();

    getIntroVideoUrl(file).then((url) => {
      if (cancelled) return;
      if (url) {
        setVideoUrl(url);
      } else {
        proceedToNext();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [proceedToNext]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoUrl) return;

    const onCanPlay = () => setReady(true);
    const onEnded = () => proceedToNext();
    const onError = () => {
      console.error('Intro video failed to load or play');
      proceedToNext();
    };

    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('ended', onEnded);
    video.addEventListener('error', onError);

    video.playsInline = true;
    video.setAttribute('playsinline', 'true');
    video.setAttribute('webkit-playsinline', 'true');
    video.preload = 'auto';
    // Keep audio armed; play() starts only after user tap (browser policy)
    video.muted = false;
    video.defaultMuted = false;
    video.volume = 1;
    video.load();

    if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
      setReady(true);
    }

    const failSafe = window.setTimeout(() => {
      if (!started) proceedToNext();
    }, 20000);

    return () => {
      window.clearTimeout(failSafe);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('error', onError);
    };
  }, [videoUrl, proceedToNext, started]);

  const requestFs = useCallback(() => {
    if (!isDesktop) return;
    const video = videoRef.current as any;
    if (!video || document.fullscreenElement) return;
    const req =
      video.requestFullscreen ||
      video.webkitRequestFullscreen ||
      video.webkitEnterFullscreen;
    if (typeof req === 'function') {
      try {
        req.call(video);
      } catch {
        /* ignore */
      }
    }
  }, [isDesktop]);

  const startWithSound = useCallback(async () => {
    const video = videoRef.current;
    if (!video || started) return;

    video.muted = false;
    video.defaultMuted = false;
    video.volume = 1;
    setHasSound(true);
    setStarted(true);

    try {
      await video.play();
      requestFs();
    } catch {
      // Extremely rare after a user gesture — retry unmuted once
      video.muted = false;
      video.volume = 1;
      try {
        await video.play();
        requestFs();
      } catch {
        proceedToNext();
      }
    }
  }, [started, requestFs, proceedToNext]);

  const toggleMute = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const video = videoRef.current;
    if (!video || !started) return;
    const next = !video.muted;
    video.muted = next;
    if (!next) video.volume = 1;
    setHasSound(!next);
  }, [started]);

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black"
      style={{
        opacity: isExiting ? 0 : 1,
        transition: `opacity ${EXIT_FADE_MS}ms ease-in-out`,
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      {videoUrl && (
        <video
          ref={videoRef}
          src={videoUrl}
          playsInline
          preload="auto"
          disablePictureInPicture
          controls={false}
          className={`w-full h-full ${
            isNarrowPhone ? 'object-contain' : 'object-cover'
          } ${started ? 'opacity-100' : 'opacity-0'}`}
          style={{
            maxHeight: '100dvh',
            maxWidth: '100vw',
            transition: 'opacity 280ms ease',
          }}
        />
      )}

      {!started && (
        <button
          type="button"
          onClick={() => void startWithSound()}
          disabled={!videoUrl}
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-6 bg-black text-white cursor-pointer select-none"
          aria-label="Enter Puurga with sound"
        >
          <div className="flex flex-col items-center gap-3 px-6">
            <p className="text-3xl sm:text-4xl font-bold tracking-[0.2em]">PUURGA</p>
            <p className="text-sm text-white/55">Play. Purge. Earn. Connect.</p>
          </div>

          <div
            className={`flex items-center gap-3 rounded-full border border-white/25 bg-white text-black px-7 py-3.5 text-sm font-semibold shadow-lg transition-transform ${
              ready ? 'hover:scale-[1.03] active:scale-[0.98]' : 'opacity-70'
            }`}
          >
            <Play size={18} fill="currentColor" />
            <span>{ready ? 'Enter' : 'Loading…'}</span>
            <Volume2 size={16} className="opacity-80" />
          </div>

          <p className="text-[11px] text-white/40">Sound on</p>
        </button>
      )}

      {started && (
        <button
          type="button"
          onClick={toggleMute}
          className="absolute bottom-[10%] right-4 z-20 inline-flex items-center gap-2 rounded-full bg-black/55 border border-white/20 px-3 py-2 text-xs font-medium text-white backdrop-blur-sm hover:bg-black/70 transition-colors"
          aria-label={hasSound ? 'Mute' : 'Unmute'}
        >
          {hasSound ? <Volume2 size={14} /> : <VolumeX size={14} />}
          <span className="hidden sm:inline">{hasSound ? 'Sound on' : 'Muted'}</span>
        </button>
      )}
    </div>
  );
};

export default VideoScreen;
