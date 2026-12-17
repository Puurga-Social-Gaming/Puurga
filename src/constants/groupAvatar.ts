/** Default group profile image when none is set (Puurga brand mark). */
export const DEFAULT_GROUP_AVATAR = '/icon-192.png';

export function resolveGroupAvatar(avatarUrl?: string | null): string {
  const raw = typeof avatarUrl === 'string' ? avatarUrl.trim() : '';
  return raw || DEFAULT_GROUP_AVATAR;
}
