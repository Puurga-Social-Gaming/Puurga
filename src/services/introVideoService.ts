/**
 * Intro video — serves lightweight local assets from /public/videos.
 * Works fully offline (Postgres local mode) without Supabase.
 */

export const PHONE_FILE = 'intro-phone.mp4';
export const MOBILE_FILE = 'intro-mobile.mp4';
export const DESKTOP_FILE = 'intro-desktop.mp4';

const LOCAL_BASE = '/videos';
const warmedUrls = new Set<string>();

function localUrl(file: string): string {
  return `${LOCAL_BASE}/${file}`;
}

/** Start fetching video bytes into HTTP cache before VideoScreen mounts */
export function warmIntroVideoBuffer(url: string): void {
  if (typeof document === 'undefined' || warmedUrls.has(url)) return;
  warmedUrls.add(url);

  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', 'true');
  video.setAttribute('webkit-playsinline', 'true');
  video.src = url;
  video.style.cssText = 'position:fixed;width:0;height:0;opacity:0;pointer-events:none';
  document.body.appendChild(video);
  video.load();

  // First ~256 KB — enough to start playback quickly on mobile
  void fetch(url, {
    headers: { Range: 'bytes=0-262143' },
  }).catch(() => {});
}

/**
 * Pick the lightest suitable file for the device:
 * - phone (<640): 480p ~230KB
 * - tablet/mobile (<1024): 720p ~530KB
 * - desktop: 1280p ~1.1MB
 */
export function pickIntroVideoFile(): string {
  if (typeof window === 'undefined') return MOBILE_FILE;
  const w = window.innerWidth || 0;
  if (w < 640) return PHONE_FILE;
  if (w < 1024) return MOBILE_FILE;
  return DESKTOP_FILE;
}

export async function getIntroVideoUrl(
  fileName?: string
): Promise<string | null> {
  const file = fileName ?? pickIntroVideoFile();
  const url = localUrl(file);
  warmIntroVideoBuffer(url);
  return url;
}

/** Prefetch intro video as early as possible (first launch only) */
export function prefetchIntroVideoUrl(): void {
  if (typeof window === 'undefined') return;
  if (localStorage.getItem('hasSeenIntro')) return;

  const primary = pickIntroVideoFile();
  void getIntroVideoUrl(primary);

  // Warm a secondary size for orientation / resize without blocking
  const secondary =
    primary === DESKTOP_FILE
      ? MOBILE_FILE
      : primary === MOBILE_FILE
        ? PHONE_FILE
        : MOBILE_FILE;
  setTimeout(() => void getIntroVideoUrl(secondary), 120);
}
