import React, { Suspense, useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus,
  X,
  Image,
  Send,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Smile,
  Trash2,
  Eye,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import imageCompression from 'browser-image-compression';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import api from '../../api/api';
import { useUser } from '../../context/UserContext';
import { toast } from 'react-hot-toast';
import Avatar from '../Avatar';
import { DEFAULT_IMAGES } from '../../constants/defaultImages';
import type { EmojiClickData, Theme } from 'emoji-picker-react';

import { retryableLazy } from '../../utils/retryableLazy';
const EmojiPicker = retryableLazy(() => import('emoji-picker-react'));

interface StatusUser {
  id: string;
  name: string;
  username?: string;
  avatar?: string;
  isFriend?: boolean;
}

interface Status {
  id: string | number;
  text?: string;
  imageUrl?: string;
  type: 'text' | 'media';
  gradientIndex?: number;
  createdAt: string;
  expiresAt: string;
  User: StatusUser;
  isViewed?: boolean;
  isOwn?: boolean;
}

interface StatusGroup {
  userId: string;
  user: StatusUser;
  items: Status[];
  isOwn: boolean;
  hasUnseen: boolean;
}

function mapApiStatus(data: Record<string, unknown>): Status {
  const userObj = (data.User as Record<string, unknown>) || {};
  return {
    id: data.id as string | number,
    text: (data.text || data.content) as string | undefined,
    imageUrl: (data.imageUrl || data.mediaUrl || data.media_url) as string | undefined,
    type: (data.type as 'text' | 'media') || 'text',
    gradientIndex: data.gradientIndex as number | undefined,
    createdAt: data.createdAt as string,
    expiresAt: data.expiresAt as string,
    isViewed: Boolean(data.isViewed),
    isOwn: Boolean(data.isOwn),
    User: {
      id: (userObj.id as string) || '',
      name: (userObj.name as string) || (userObj.full_name as string) || '',
      username: (userObj.username as string) || '',
      avatar: (userObj.avatar as string) || (userObj.avatar_url as string) || '',
      isFriend: userObj.isFriend as boolean | undefined,
    },
  };
}

const STATUS_GRADIENTS = [
  'from-orange-500 via-pink-500 to-blue-600',
  'from-blue-500 via-cyan-400 to-teal-500',
  'from-green-500 via-emerald-400 to-teal-600',
  'from-blue-600 via-blue-500 to-blue-600',
  'from-rose-500 via-red-500 to-orange-500',
  'from-amber-500 via-yellow-500 to-orange-400',
  'from-blue-500 via-blue-500 to-cyan-400',
  'from-fuchsia-500 via-pink-500 to-rose-500',
];

const STATUS_DURATION = 5;

function firstName(name: string): string {
  const part = (name || '').trim().split(/\s+/)[0];
  return part || 'User';
}

function buildGroups(list: Status[]): StatusGroup[] {
  const map = new Map<string, StatusGroup>();
  for (const s of list) {
    const uid = s.User.id || String(s.id);
    const existing = map.get(uid);
    if (existing) {
      existing.items.push(s);
      if (!s.isViewed && !s.isOwn) existing.hasUnseen = true;
    } else {
      map.set(uid, {
        userId: uid,
        user: s.User,
        items: [s],
        isOwn: Boolean(s.isOwn),
        hasUnseen: !s.isViewed && !s.isOwn,
      });
    }
  }

  for (const g of map.values()) {
    g.items.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    g.hasUnseen = g.items.some((i) => !i.isViewed && !i.isOwn);
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.isOwn !== b.isOwn) return a.isOwn ? -1 : 1;
    if (a.hasUnseen !== b.hasUnseen) return a.hasUnseen ? -1 : 1;
    const aLatest = Math.max(...a.items.map((i) => new Date(i.createdAt).getTime()));
    const bLatest = Math.max(...b.items.map((i) => new Date(i.createdAt).getTime()));
    return bLatest - aLatest;
  });
}

interface StatusBarProps {
  onViewerStateChange?: (isOpen: boolean) => void;
}

const StatusBar: React.FC<StatusBarProps> = ({ onViewerStateChange }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { user } = useUser();
  const [statuses, setStatuses] = useState<Status[]>([]);
  const [viewer, setViewer] = useState<{ userId: string; itemIndex: number } | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [newStatus, setNewStatus] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedGradient, setSelectedGradient] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [progress, setProgress] = useState(0);
  const progressRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);
  const pausedAtRef = useRef<number>(0);

  const groups = useMemo(() => buildGroups(statuses), [statuses]);
  const activeGroupIndex = viewer
    ? groups.findIndex((g) => g.userId === viewer.userId)
    : -1;
  const activeGroup = activeGroupIndex >= 0 ? groups[activeGroupIndex] : null;
  const selectedStatus =
    activeGroup && viewer ? activeGroup.items[viewer.itemIndex] ?? null : null;

  useEffect(() => {
    fetchStatuses();
  }, []);

  useEffect(() => {
    onViewerStateChange?.(viewer !== null);
  }, [viewer, onViewerStateChange]);

  const fetchStatuses = async () => {
    try {
      setLoading(true);
      const response = await api.get('/statuses');
      const rawData = Array.isArray(response.data) ? response.data : [];
      setStatuses(rawData.map((item: Record<string, unknown>) => mapApiStatus(item)));
    } catch (error) {
      console.error('Error fetching statuses:', error);
    } finally {
      setLoading(false);
    }
  };

  const markStatusViewed = useCallback(async (status: Status) => {
    if (status.isOwn || status.isViewed) return;
    setStatuses((prev) =>
      prev.map((s) => (s.id === status.id ? { ...s, isViewed: true } : s))
    );
    try {
      await api.post(`/statuses/${status.id}/view`);
    } catch (error) {
      console.error('Error recording status view:', error);
    }
  }, []);

  useEffect(() => {
    if (selectedStatus) void markStatusViewed(selectedStatus);
  }, [selectedStatus?.id, markStatusViewed]);

  const compressImage = async (file: File): Promise<File> => {
    if (file.type.startsWith('video/')) return file;
    try {
      const compressedFile = await imageCompression(file, {
        maxSizeMB: 1,
        maxWidthOrHeight: 1920,
        useWebWorker: true,
        fileType: file.type,
        initialQuality: 0.8,
      });
      return compressedFile.size > file.size ? file : compressedFile;
    } catch {
      return file;
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) setSelectedFile(await compressImage(file));
  };

  const onEmojiClick = (emojiData: EmojiClickData) => {
    setNewStatus((prev) => prev + emojiData.emoji);
    setShowEmojiPicker(false);
  };

  const handleCreateStatus = async () => {
    try {
      const formData = new FormData();
      if (selectedFile) formData.append('media', selectedFile);
      if (newStatus) formData.append('content', newStatus);
      formData.append('gradientIndex', String(selectedGradient));

      await api.post('/statuses', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      toast.success(t('status.shared'));
      setIsCreating(false);
      setNewStatus('');
      setSelectedFile(null);
      setSelectedGradient(0);
      fetchStatuses();
    } catch (error: any) {
      toast.error(`${t('status.createFailed')}: ${error.response?.data?.error || error.message}`);
    }
  };

  const handleDeleteStatus = async (statusId: string | number) => {
    try {
      await api.delete(`/statuses/${statusId}`);
      toast.success(t('status.deleted'));
      setViewer(null);
      fetchStatuses();
    } catch (error: any) {
      toast.error(`${t('status.deleteFailed')}: ${error.response?.data?.error || error.message}`);
    }
  };

  const getTimeAgo = (dateStr: string) => {
    const mins = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h`;
    return `${Math.floor(hrs / 24)}d`;
  };

  const hoursLeft = (expiresAt: string) =>
    Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 3600000));

  const closeViewer = useCallback(() => setViewer(null), []);

  const goToNextItem = useCallback(() => {
    setViewer((prev) => {
      if (!prev) return null;
      const idx = groups.findIndex((g) => g.userId === prev.userId);
      const g = idx >= 0 ? groups[idx] : null;
      if (!g) return null;
      if (prev.itemIndex < g.items.length - 1) {
        return { ...prev, itemIndex: prev.itemIndex + 1 };
      }
      if (idx < groups.length - 1) {
        const next = groups[idx + 1];
        const startIdx = next.hasUnseen
          ? Math.max(0, next.items.findIndex((i) => !i.isViewed))
          : 0;
        return {
          userId: next.userId,
          itemIndex: startIdx === -1 ? 0 : startIdx,
        };
      }
      return null;
    });
  }, [groups]);

  const goToPrevItem = useCallback(() => {
    setViewer((prev) => {
      if (!prev) return prev;
      const idx = groups.findIndex((g) => g.userId === prev.userId);
      if (prev.itemIndex > 0) return { ...prev, itemIndex: prev.itemIndex - 1 };
      if (idx > 0) {
        const prevGroup = groups[idx - 1];
        return {
          userId: prevGroup.userId,
          itemIndex: Math.max(0, prevGroup.items.length - 1),
        };
      }
      return prev;
    });
  }, [groups]);

  const startProgress = useCallback(() => {
    startTimeRef.current = Date.now();
    pausedAtRef.current = 0;

    const animate = () => {
      const elapsed = Date.now() - startTimeRef.current;
      const pct = Math.min((elapsed / (STATUS_DURATION * 1000)) * 100, 100);
      setProgress(pct);
      if (pct >= 100) {
        goToNextItem();
        return;
      }
      progressRef.current = requestAnimationFrame(animate);
    };
    progressRef.current = requestAnimationFrame(animate);
  }, [goToNextItem]);

  const stopProgress = useCallback(() => {
    if (progressRef.current) {
      cancelAnimationFrame(progressRef.current);
      progressRef.current = null;
    }
  }, []);

  const togglePause = useCallback(() => {
    if (isPaused) {
      const remainingTime = STATUS_DURATION * 1000 * (1 - pausedAtRef.current / 100);
      startTimeRef.current = Date.now() - (STATUS_DURATION * 1000 - remainingTime);
      setIsPaused(false);
      const animate = () => {
        const elapsed = Date.now() - startTimeRef.current;
        const pct = Math.min((elapsed / (STATUS_DURATION * 1000)) * 100, 100);
        setProgress(pct);
        if (pct >= 100) {
          goToNextItem();
          return;
        }
        progressRef.current = requestAnimationFrame(animate);
      };
      progressRef.current = requestAnimationFrame(animate);
    } else {
      pausedAtRef.current = progress;
      stopProgress();
      setIsPaused(true);
    }
  }, [isPaused, progress, stopProgress, goToNextItem]);

  useEffect(() => {
    if (viewer && selectedStatus) {
      setProgress(0);
      setIsPaused(false);
      setImageError(false);
      stopProgress();
      startProgress();
      document.body.style.overflow = 'hidden';
    } else {
      stopProgress();
      setProgress(0);
      document.body.style.overflow = '';
    }
    return () => {
      stopProgress();
      document.body.style.overflow = '';
    };
  }, [viewer?.userId, viewer?.itemIndex, selectedStatus?.id, startProgress, stopProgress]);

  useEffect(() => {
    if (!viewer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') goToPrevItem();
      else if (e.key === 'ArrowRight') goToNextItem();
      else if (e.key === 'Escape') closeViewer();
      else if (e.key === ' ') {
        e.preventDefault();
        togglePause();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewer, goToPrevItem, goToNextItem, closeViewer, togglePause]);

  const openGroup = (group: StatusGroup) => {
    const firstUnseen = group.items.findIndex((i) => !i.isViewed && !i.isOwn);
    setViewer({
      userId: group.userId,
      itemIndex: firstUnseen >= 0 ? firstUnseen : 0,
    });
  };

  const openProfileFromViewer = () => {
    const handle = selectedStatus?.User.username?.trim().replace(/^@/, '');
    if (!handle) return;
    closeViewer();
    navigate(`/profile/${handle}`);
  };

  const getGradientForStatus = (status: Status) =>
    STATUS_GRADIENTS[(status.gradientIndex ?? 0) % STATUS_GRADIENTS.length];

  const createModal = createPortal(
    <AnimatePresence>
      {isCreating && (
        <motion.div
          key="status-create"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[10000] bg-black/75 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setIsCreating(false)}
        >
          <motion.div
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 40 }}
            transition={{ type: 'spring', damping: 28, stiffness: 320 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md"
          >
            <div className="bg-card rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col max-h-[90dvh] overflow-hidden border border-border/50">
              <div className="mx-auto mt-2 sm:hidden w-10 h-1 rounded-full bg-border" />
              <div className="flex items-center justify-between px-4 py-3.5 shrink-0 border-b border-border/40">
                <button
                  type="button"
                  onClick={() => {
                    setIsCreating(false);
                    setNewStatus('');
                    setSelectedFile(null);
                  }}
                  className="text-muted-foreground hover:text-foreground p-1"
                >
                  <X size={22} />
                </button>
                <span className="text-foreground font-semibold text-sm">{t('status.create')}</span>
                <button
                  type="button"
                  onClick={handleCreateStatus}
                  disabled={!newStatus.trim() && !selectedFile}
                  className="px-4 py-1.5 bg-foreground text-background text-sm font-semibold rounded-full disabled:opacity-30"
                >
                  {t('status.share')}
                </button>
              </div>

              <div className="flex-1 flex flex-col min-h-[260px] overflow-hidden">
                {selectedFile ? (
                  <div className="relative flex-1 flex items-center justify-center bg-black min-h-[260px]">
                    {selectedFile.type.startsWith('video/') ? (
                      <video
                        src={URL.createObjectURL(selectedFile)}
                        className="max-w-full max-h-[45vh] object-contain"
                        autoPlay
                        playsInline
                        muted
                        loop
                      />
                    ) : (
                      <img
                        src={URL.createObjectURL(selectedFile)}
                        alt=""
                        className="max-w-full max-h-[45vh] object-contain"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedFile(null)}
                      className="absolute top-3 right-3 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center"
                    >
                      <X size={16} />
                    </button>
                    <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/85 to-transparent p-4 pt-10">
                      <input
                        type="text"
                        value={newStatus}
                        onChange={(e) => setNewStatus(e.target.value)}
                        placeholder={t('status.captionPlaceholder')}
                        maxLength={280}
                        className="w-full bg-white/12 text-white placeholder-white/45 rounded-full px-4 py-2.5 text-sm border border-white/15 focus:outline-none"
                      />
                    </div>
                  </div>
                ) : (
                  <div
                    className={`flex-1 flex flex-col items-center justify-center bg-gradient-to-br ${STATUS_GRADIENTS[selectedGradient]} p-6 relative min-h-[260px]`}
                  >
                    <textarea
                      value={newStatus}
                      onChange={(e) => setNewStatus(e.target.value)}
                      placeholder={t('status.typePlaceholder')}
                      maxLength={280}
                      className="w-full text-center text-white text-xl font-semibold bg-transparent border-none focus:outline-none resize-none placeholder-white/45"
                      style={{ minHeight: '110px' }}
                      autoFocus
                    />
                    <div className="absolute bottom-4 inset-x-0 flex justify-center gap-2 px-4">
                      {STATUS_GRADIENTS.map((_, i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => setSelectedGradient(i)}
                          className={`w-6 h-6 rounded-full bg-gradient-to-br ${STATUS_GRADIENTS[i]} ${
                            selectedGradient === i
                              ? 'ring-2 ring-white ring-offset-2 ring-offset-black/30 scale-110'
                              : 'opacity-55'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between px-4 py-3 border-t border-border/40 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <div className="flex items-center gap-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,video/*"
                    onChange={handleFileSelect}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center gap-2 text-muted-foreground hover:text-foreground text-sm"
                  >
                    <Image size={20} />
                    <span className="hidden sm:inline">{t('status.media')}</span>
                  </button>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <Smile size={20} />
                    </button>
                    {showEmojiPicker && (
                      <div className="absolute bottom-full left-0 mb-2 z-50">
                        <div className="fixed inset-0" onClick={() => setShowEmojiPicker(false)} />
                        <div className="relative">
                          <Suspense fallback={<div className="w-[280px] h-[320px] bg-card animate-pulse rounded-lg" />}>
                            <EmojiPicker
                              onEmojiClick={onEmojiClick}
                              emojiStyle={'native' as any}
                              emojiVersion="1.0"
                              theme={'dark' as Theme}
                              width={280}
                              height={320}
                            />
                          </Suspense>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
                <span className={`text-xs tabular-nums ${newStatus.length > 250 ? 'text-red-500' : 'text-muted-foreground'}`}>
                  {newStatus.length}/280
                </span>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );

  const viewerModal = createPortal(
    <AnimatePresence>
      {selectedStatus && activeGroup && viewer && (
        <motion.div
          key="status-viewer"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="fixed inset-0 z-[10000] h-[100dvh] w-screen bg-black flex items-center justify-center"
          role="dialog"
          aria-modal="true"
          aria-label={t('status.viewerLabel', { name: selectedStatus.User.name })}
        >
          <div className="relative w-full h-full sm:max-w-[420px] sm:h-[min(92dvh,820px)] sm:rounded-2xl overflow-hidden flex flex-col bg-black sm:ring-1 sm:ring-white/10 sm:shadow-2xl">
            <div className="absolute top-0 inset-x-0 z-30 flex gap-1 px-3 pt-[max(0.65rem,env(safe-area-inset-top))]">
              {activeGroup.items.map((_, i) => (
                <div key={i} className="flex-1 h-[3px] rounded-full bg-white/25 overflow-hidden">
                  <div
                    className="h-full bg-white rounded-full"
                    style={{
                      width:
                        i < viewer.itemIndex
                          ? '100%'
                          : i === viewer.itemIndex
                            ? `${progress}%`
                            : '0%',
                    }}
                  />
                </div>
              ))}
            </div>

            <div className="absolute top-4 inset-x-0 z-30 flex items-center justify-between gap-2 px-3 pt-[max(0.5rem,env(safe-area-inset-top))]">
              <button
                type="button"
                onClick={openProfileFromViewer}
                className="flex items-center gap-2.5 min-w-0 text-left group"
              >
                <div className="w-9 h-9 rounded-full overflow-hidden ring-2 ring-white/30 shrink-0">
                  <Avatar
                    src={selectedStatus.User.avatar || DEFAULT_IMAGES.avatar}
                    alt={selectedStatus.User.name}
                    size="sm"
                    className="w-full h-full"
                  />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-white text-sm font-semibold truncate drop-shadow group-hover:underline">
                      {selectedStatus.User.name}
                    </span>
                    <span className="text-white/55 text-xs shrink-0">{getTimeAgo(selectedStatus.createdAt)}</span>
                  </div>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="text-white/45 text-[11px]">
                      {t('status.expiresIn', { hours: hoursLeft(selectedStatus.expiresAt) })}
                    </span>
                    {selectedStatus.isViewed && !selectedStatus.isOwn ? (
                      <span className="inline-flex items-center gap-1 text-[10px] text-white/55">
                        <Eye size={11} strokeWidth={2.25} />
                        {t('status.seen')}
                      </span>
                    ) : !selectedStatus.isOwn ? (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-rose-500/90 text-[9px] font-bold uppercase tracking-wide text-white">
                        {t('status.new')}
                      </span>
                    ) : null}
                  </div>
                </div>
              </button>

              <div className="flex items-center shrink-0">
                {selectedStatus.User.id === user?.id && (
                  <button
                    type="button"
                    onClick={() => handleDeleteStatus(selectedStatus.id)}
                    className="w-9 h-9 flex items-center justify-center text-red-400"
                    aria-label="Delete"
                  >
                    <Trash2 size={18} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={togglePause}
                  className="w-9 h-9 flex items-center justify-center text-white/85"
                  aria-label={isPaused ? 'Play' : 'Pause'}
                >
                  {isPaused ? <Play size={18} /> : <Pause size={18} />}
                </button>
                <button
                  type="button"
                  onClick={closeViewer}
                  className="w-9 h-9 flex items-center justify-center text-white"
                  aria-label="Close"
                >
                  <X size={22} />
                </button>
              </div>
            </div>

            <div className="flex-1 relative min-h-0 overflow-hidden">
              <AnimatePresence mode="wait">
                <motion.div
                  key={selectedStatus.id}
                  initial={{ opacity: 0.6 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.15 }}
                  className="absolute inset-0 flex flex-col"
                >
                  {selectedStatus.imageUrl ? (
                    <div className="w-full h-full bg-black flex flex-col">
                      <div className="flex-1 min-h-0 flex items-center justify-center px-1">
                        {selectedStatus.imageUrl.match(/\.(mp4|webm|mov|ogg)$/i) ? (
                          <video
                            src={selectedStatus.imageUrl}
                            className="max-w-full max-h-full object-contain"
                            autoPlay
                            playsInline
                            loop
                          />
                        ) : imageError ? (
                          <div className="flex flex-col items-center text-white/50">
                            <Image size={48} className="mb-3 opacity-40" />
                            <p className="text-sm">{t('status.imageError')}</p>
                          </div>
                        ) : (
                          <img
                            src={selectedStatus.imageUrl}
                            alt=""
                            className="max-w-full max-h-full object-contain"
                            onError={() => setImageError(true)}
                          />
                        )}
                      </div>
                      {selectedStatus.text && (
                        <div className="px-5 pb-2 pt-8 bg-gradient-to-t from-black/90 to-transparent">
                          <p className="text-white text-center text-[15px] font-medium leading-relaxed">
                            {selectedStatus.text}
                          </p>
                        </div>
                      )}
                    </div>
                  ) : selectedStatus.text ? (
                    <div
                      className={`w-full h-full bg-gradient-to-br ${getGradientForStatus(selectedStatus)} flex items-center justify-center p-10`}
                    >
                      <p className="text-white text-2xl sm:text-[1.75rem] font-semibold text-center leading-relaxed max-w-sm">
                        {selectedStatus.text}
                      </p>
                    </div>
                  ) : (
                    <div className="w-full h-full bg-zinc-950 flex flex-col items-center justify-center gap-4">
                      <div className="w-24 h-24 rounded-full overflow-hidden ring-4 ring-white/15">
                        <Avatar
                          src={selectedStatus.User.avatar || DEFAULT_IMAGES.avatar}
                          alt={selectedStatus.User.name}
                          size="xl"
                          className="w-full h-full"
                        />
                      </div>
                      <p className="text-white/50 text-sm">{t('status.noContent')}</p>
                    </div>
                  )}
                </motion.div>
              </AnimatePresence>

              <div className="absolute inset-0 z-10 flex">
                <button type="button" onClick={goToPrevItem} className="w-1/3 h-full" aria-label="Previous" />
                <button type="button" onClick={togglePause} className="w-1/3 h-full" aria-label="Pause" />
                <button type="button" onClick={goToNextItem} className="w-1/3 h-full" aria-label="Next" />
              </div>

              {(activeGroupIndex > 0 || (viewer?.itemIndex ?? 0) > 0) && (
                <button
                  type="button"
                  onClick={goToPrevItem}
                  className="hidden sm:flex absolute left-2 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 items-center justify-center text-white/90"
                >
                  <ChevronLeft size={22} />
                </button>
              )}
              {(activeGroupIndex < groups.length - 1 ||
                (viewer && viewer.itemIndex < activeGroup.items.length - 1)) && (
                <button
                  type="button"
                  onClick={goToNextItem}
                  className="hidden sm:flex absolute right-2 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/50 items-center justify-center text-white/90"
                >
                  <ChevronRight size={22} />
                </button>
              )}
            </div>

            <div className="shrink-0 z-20 px-3 pb-[max(0.85rem,env(safe-area-inset-bottom))] pt-5 bg-gradient-to-t from-black via-black/80 to-transparent">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder={t('status.replyPlaceholder')}
                  className="flex-1 bg-white/10 text-white placeholder-white/45 rounded-full px-4 py-2.5 text-sm border border-white/15 focus:outline-none focus:border-white/35"
                  onFocus={() => setIsPaused(true)}
                />
                <button
                  type="button"
                  className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-white/80 border border-white/15"
                >
                  <Send size={16} />
                </button>
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );

  return (
    <div className="mb-1 w-full">
      <div className="flex gap-3 overflow-x-auto pb-1 scrollbar-hide px-0.5">
        {/* Add */}
        <button
          type="button"
          onClick={() => setIsCreating(true)}
          className="flex flex-col items-center shrink-0 w-[64px] group"
          aria-label={t('status.add')}
        >
          <div className="relative">
            <div className="w-[58px] h-[58px] rounded-full p-[2px] bg-border/80 group-hover:bg-foreground/25 transition-colors">
              <div className="w-full h-full rounded-full overflow-hidden bg-card ring-[3px] ring-background">
                <Avatar
                  src={user?.avatar || DEFAULT_IMAGES.avatar}
                  alt={user?.name || 'Me'}
                  size="md"
                  className="w-full h-full"
                />
              </div>
            </div>
            <span className="absolute -bottom-0.5 -right-0.5 w-[22px] h-[22px] rounded-full bg-foreground text-background border-2 border-background flex items-center justify-center">
              <Plus size={14} strokeWidth={2.75} />
            </span>
          </div>
          <span className="text-[10px] font-medium text-muted-foreground mt-1.5">{t('status.add')}</span>
        </button>

        {loading && groups.length === 0 &&
          Array.from({ length: 4 }).map((_, i) => (
            <div key={`skel-${i}`} className="flex flex-col items-center w-[64px] shrink-0">
              <div className="w-[58px] h-[58px] rounded-full bg-card border border-border animate-pulse" />
              <div className="w-10 h-2 bg-card rounded mt-2 animate-pulse" />
            </div>
          ))}

        {groups.map((group) => {
          const seen = !group.hasUnseen && !group.isOwn;
          return (
            <button
              key={group.userId}
              type="button"
              onClick={() => openGroup(group)}
              className={`flex flex-col items-center shrink-0 w-[64px] transition-opacity ${
                seen ? 'opacity-60' : 'opacity-100'
              }`}
              aria-label={group.user.name}
            >
              <div
                className={`relative w-[58px] h-[58px] rounded-full p-[2.5px] ${
                  group.isOwn
                    ? 'bg-gradient-to-tr from-zinc-400 via-zinc-200 to-zinc-500'
                    : group.hasUnseen
                      ? 'bg-gradient-to-tr from-amber-400 via-rose-500 to-blue-600'
                      : 'bg-border'
                }`}
              >
                <div className="w-full h-full rounded-full overflow-hidden bg-card ring-[3px] ring-background">
                  <Avatar
                    src={group.user.avatar || DEFAULT_IMAGES.avatar}
                    alt={group.user.name}
                    size="md"
                    className="w-full h-full"
                  />
                </div>
              </div>

              <span
                className={`text-[10px] mt-1.5 truncate w-full text-center leading-tight ${
                  seen ? 'text-muted-foreground font-normal' : 'text-foreground font-semibold'
                }`}
              >
                {group.isOwn ? t('status.you') : firstName(group.user.name)}
              </span>

              {group.hasUnseen && !group.isOwn ? (
                <span className="mt-0.5 inline-flex items-center px-1.5 py-[1px] rounded-full bg-rose-500/15 text-rose-500 text-[9px] font-bold uppercase tracking-wide">
                  {t('status.new')}
                </span>
              ) : seen ? (
                <span className="mt-0.5 inline-flex items-center gap-0.5 text-muted-foreground/80 text-[9px] font-medium">
                  <Eye size={10} strokeWidth={2.25} />
                  {t('status.seen')}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {createModal}
      {viewerModal}
    </div>
  );
};

export default StatusBar;
