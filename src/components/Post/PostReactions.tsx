import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { SmilePlus } from 'lucide-react';
import { toast } from 'react-hot-toast';
import api from '../../lib/axios';
import { useUser } from '../../context/UserContext';
import type { ReactionCount } from '../../types';

interface PostReactionsProps {
  postId: string;
  initialReactions: { [key: string]: ReactionCount };
  onReactionChange?: (reactions: { [key: string]: ReactionCount }) => void;
}

const QUICK_LIKE = 'heart';

/** Flexible picker — maps emoji ↔ API slug */
const REACTIONS = [
  { emoji: '❤️', name: 'heart', label: 'Love' },
  { emoji: '👍', name: 'thumbsup', label: 'Like' },
  { emoji: '🔥', name: 'fire', label: 'Fire' },
  { emoji: '😂', name: 'joy', label: 'Haha' },
  { emoji: '🎉', name: 'party', label: 'Celebrate' },
  { emoji: '😮', name: 'wow', label: 'Wow' },
  { emoji: '😢', name: 'sad', label: 'Sad' },
  { emoji: '😡', name: 'angry', label: 'Angry' },
  { emoji: '👏', name: 'clap', label: 'Clap' },
  { emoji: '💯', name: 'hundred', label: '100' },
  { emoji: '⭐', name: 'star', label: 'Star' },
  { emoji: '🌀', name: 'puurga', label: 'Puurga' },
];

const EMOJI_BY_NAME = Object.fromEntries(REACTIONS.map((r) => [r.name, r.emoji]));

function emojiFor(type: string): string {
  return EMOJI_BY_NAME[type] || '✨';
}

function findMine(
  reactions: { [key: string]: ReactionCount },
  userId?: string | null
): string | null {
  if (!userId) return null;
  for (const [type, data] of Object.entries(reactions || {})) {
    if (data?.users?.some((u) => u.id === userId)) return type;
  }
  return null;
}

/** Keep only one reaction entry for the current user across all types */
function withExclusiveMine(
  reactions: { [key: string]: ReactionCount },
  userId: string,
  nextType: string | null,
  me: { id: string; name: string; username: string; avatar: string }
): { [key: string]: ReactionCount } {
  const out: { [key: string]: ReactionCount } = {};

  for (const [type, data] of Object.entries(reactions || {})) {
    const users = (data.users || []).filter((u) => u.id !== userId);
    if (users.length > 0) {
      out[type] = { count: users.length, users };
    }
  }

  if (nextType) {
    const existing = out[nextType] || { count: 0, users: [] };
    out[nextType] = {
      count: existing.count + 1,
      users: [...existing.users, me],
    };
  }

  return out;
}

const PostReactions: React.FC<PostReactionsProps> = ({
  postId,
  initialReactions,
  onReactionChange,
}) => {
  const { user } = useUser();
  const [showPicker, setShowPicker] = useState(false);
  const [reactions, setReactions] = useState<{ [key: string]: ReactionCount }>(
    initialReactions || {}
  );
  const [isLoading, setIsLoading] = useState(false);
  const [userReaction, setUserReaction] = useState<string | null>(
    findMine(initialReactions || {}, user?.id)
  );
  const longPressTimer = useRef<number | null>(null);
  const longPressFired = useRef(false);

  const reactionsSyncKey = `${postId}:${JSON.stringify(initialReactions || {})}`;
  useEffect(() => {
    const next = initialReactions || {};
    setReactions(next);
    setUserReaction(findMine(next, user?.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reactionsSyncKey, user?.id]);

  useEffect(() => {
    return () => {
      if (longPressTimer.current) window.clearTimeout(longPressTimer.current);
    };
  }, []);

  const me = {
    id: user?.id || '',
    name: user?.name || '',
    username: user?.username || '',
    avatar: user?.avatar || '',
  };

  const handleReaction = async (type: string) => {
    if (isLoading || !user?.id) return;

    setIsLoading(true);
    const prevReactions = reactions;
    const prevMine = userReaction;
    const nextMine = prevMine === type ? null : type;
    const optimistic = withExclusiveMine(reactions, user.id, nextMine, me);

    setReactions(optimistic);
    setUserReaction(nextMine);
    onReactionChange?.(optimistic);
    setShowPicker(false);

    try {
      const response = await api.post(`/posts/${postId}/react`, { type });
      const server = (response.data || {}) as { [key: string]: ReactionCount };
      const mine = findMine(server, user.id);
      const cleaned = withExclusiveMine(server, user.id, mine, me);
      setReactions(cleaned);
      setUserReaction(mine);
      onReactionChange?.(cleaned);
    } catch (err: any) {
      setReactions(prevReactions);
      setUserReaction(prevMine);
      onReactionChange?.(prevReactions);
      toast.error(err?.response?.data?.error || 'Failed to add reaction');
    } finally {
      setIsLoading(false);
    }
  };

  /** One-tap like: heart on / heart off. Long-press opens full picker. */
  const handleMainClick = () => {
    if (longPressFired.current) {
      longPressFired.current = false;
      return;
    }
    if (!user?.id || isLoading) return;
    if (userReaction) {
      void handleReaction(userReaction);
    } else {
      void handleReaction(QUICK_LIKE);
    }
  };

  const clearLongPress = () => {
    if (longPressTimer.current) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const startLongPress = () => {
    clearLongPress();
    longPressFired.current = false;
    longPressTimer.current = window.setTimeout(() => {
      longPressFired.current = true;
      setShowPicker(true);
    }, 420);
  };

  const total = Object.values(reactions).reduce((sum, r) => sum + (r?.count || 0), 0);
  const mineEmoji = emojiFor(userReaction || '');
  const mineCount = userReaction && reactions[userReaction] ? reactions[userReaction].count : 0;

  const summary = Object.entries(reactions)
    .filter(([, data]) => (data?.count || 0) > 0)
    .sort((a, b) => (b[1].count || 0) - (a[1].count || 0));

  return (
    <div className="relative">
      <div className="flex flex-wrap items-center gap-1">
        <motion.button
          type="button"
          whileTap={{ scale: 0.95 }}
          onClick={handleMainClick}
          onPointerDown={startLongPress}
          onPointerUp={clearLongPress}
          onPointerLeave={clearLongPress}
          onPointerCancel={clearLongPress}
          onContextMenu={(e) => {
            e.preventDefault();
            setShowPicker(true);
          }}
          aria-label={userReaction ? 'Unlike' : 'Like'}
          aria-pressed={Boolean(userReaction)}
          disabled={isLoading || !user?.id}
          className={`h-9 px-3 flex items-center gap-1.5 rounded-full transition-colors ${
            userReaction
              ? 'text-foreground bg-accent/10'
              : 'text-muted hover:text-foreground hover:bg-card-hover'
          }`}
        >
          {userReaction ? (
            <>
              <span className="text-[18px] leading-none">{mineEmoji}</span>
              {mineCount > 0 && (
                <span className="text-[12.5px] font-medium tabular-nums">{mineCount}</span>
              )}
            </>
          ) : (
            <>
              <span className="text-[17px] leading-none opacity-90">🤍</span>
              {total > 0 && (
                <span className="text-[12.5px] font-medium tabular-nums">{total}</span>
              )}
            </>
          )}
        </motion.button>

        {/* Flexible summary chips — any reaction type present */}
        {summary.length > 0 && (
          <div className="flex flex-wrap items-center gap-0.5 max-w-full">
            {summary.slice(0, 6).map(([type, data]) => (
              <button
                key={type}
                type="button"
                disabled={isLoading || !user?.id}
                onClick={() => void handleReaction(type)}
                title={type}
                className={`h-8 px-2 inline-flex items-center gap-1 rounded-full border text-[11px] tabular-nums transition-colors ${
                  userReaction === type
                    ? 'border-accent/40 bg-accent/15 text-foreground'
                    : 'border-border/70 bg-card/60 text-muted hover:text-foreground hover:bg-card-hover'
                }`}
              >
                <span className="text-sm leading-none">{emojiFor(type)}</span>
                <span>{data.count}</span>
              </button>
            ))}
          </div>
        )}

        <motion.button
          type="button"
          whileTap={{ scale: 0.95 }}
          onClick={() => setShowPicker((v) => !v)}
          aria-label="More reactions"
          aria-expanded={showPicker}
          className="h-9 w-9 flex items-center justify-center rounded-full text-muted hover:text-foreground hover:bg-card-hover transition-colors"
        >
          <SmilePlus size={18} />
        </motion.button>
      </div>

      <AnimatePresence>
        {showPicker && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setShowPicker(false)} />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 8 }}
              className="absolute bottom-full left-0 mb-2 z-modal flex flex-wrap items-center gap-0.5 max-w-[min(92vw,320px)] rounded-2xl border border-border bg-card p-1.5 shadow-lg"
            >
              {REACTIONS.map((reaction) => {
                const isActive = userReaction === reaction.name;
                return (
                  <motion.button
                    key={reaction.name}
                    type="button"
                    whileHover={{ scale: 1.15 }}
                    whileTap={{ scale: 0.9 }}
                    disabled={isLoading}
                    title={reaction.label}
                    aria-label={reaction.label}
                    aria-pressed={isActive}
                    onClick={() => handleReaction(reaction.name)}
                    className={`relative flex h-9 w-9 items-center justify-center rounded-full transition-colors ${
                      isActive
                        ? 'bg-accent/25 ring-2 ring-accent/50'
                        : 'hover:bg-card-hover'
                    }`}
                  >
                    <span className={`text-[18px] leading-none ${isActive ? '' : 'opacity-90'}`}>
                      {reaction.emoji}
                    </span>
                  </motion.button>
                );
              })}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
};

export default PostReactions;
