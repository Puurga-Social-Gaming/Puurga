/**
 * X / Twitter–aligned media layout recommendations for display & upload.
 * Sources: common creator guides + X API docs (docs.x.com) — treat as targets, not hard API limits.
 */

/** Single landscape image in a post (16:9) */
export const POST_IMAGE_LANDSCAPE = { width: 1200, height: 675, ratio: 16 / 9 } as const;

/** Alternate landscape that compresses well on X */
export const POST_IMAGE_LANDSCAPE_ALT = { width: 1600, height: 900, ratio: 16 / 9 } as const;

/** Square image */
export const POST_IMAGE_SQUARE = { width: 1080, height: 1080, ratio: 1 } as const;

/** Standard post video */
export const POST_VIDEO_LANDSCAPE = { width: 1280, height: 720, ratio: 16 / 9 } as const;

/** Vertical / Reels-style video */
export const POST_VIDEO_PORTRAIT = { width: 1080, height: 1920, ratio: 9 / 16 } as const;

/** Profile photo */
export const PROFILE_AVATAR = { width: 400, height: 400, ratio: 1 } as const;

/** Profile banner / cover */
export const PROFILE_BANNER = { width: 1500, height: 500, ratio: 3 / 1 } as const;

/** Max file size for still images (bytes) — 5 MB */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** Client compress target for post images (long edge) */
export const POST_IMAGE_COMPRESS_EDGE = 1600;

/** Client compress for avatar (long edge) */
export const AVATAR_COMPRESS_EDGE = 400;

/** Client compress for cover (long edge ≈ banner width) */
export const COVER_COMPRESS_EDGE = 1500;

/** CSS / Tailwind helpers */
export const MEDIA_CSS = {
  postMaxWidth: '1200px',
  videoMaxWidth: '1280px',
  postRadius: 'rounded-2xl',
} as const;

export type MediaShape = 'landscape' | 'square' | 'portrait' | 'video-landscape' | 'video-portrait';

/** Classify natural dimensions for feed framing (X-like). */
export function classifyMediaShape(
  width: number,
  height: number,
  isVideo: boolean
): MediaShape {
  if (!width || !height) {
    return isVideo ? 'video-landscape' : 'landscape';
  }
  const ratio = width / height;
  if (isVideo) {
    return ratio < 0.85 ? 'video-portrait' : 'video-landscape';
  }
  if (ratio >= 1.2) return 'landscape';
  if (ratio <= 0.85) return 'portrait';
  return 'square';
}
