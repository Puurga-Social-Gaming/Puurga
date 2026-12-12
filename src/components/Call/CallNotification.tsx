import React, { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Phone, Video, X, PhoneCall } from 'lucide-react';
import { useUser } from '../../context/UserContext';
import Avatar from '../Avatar';
import ProfileLink from '../Profile/ProfileLink';
import api from '../../services/api';
import websocketService from '../../services/websocketService';

interface CallInvite {
  id: string;
  caller_id: string;
  callee_id: string;
  conversation_id: string;
  call_type: 'audio' | 'video';
  room_id: string;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'missed' | 'ended';
  created_at: string;
  caller?: {
    id: string;
    full_name: string;
    username?: string | null;
    avatar_url: string | null;
  } | null;
}

interface CallNotificationProps {
  onAccept: (invite: CallInvite) => void;
  onDecline: (invite: CallInvite) => void;
  currentCallRoomId: string | null;
}

const CallNotification: React.FC<CallNotificationProps> = ({
  onAccept,
  onDecline,
  currentCallRoomId,
}) => {
  const { user } = useUser();
  const [pendingInvite, setPendingInvite] = useState<CallInvite | null>(null);
  const [callerInfo, setCallerInfo] = useState<{
    full_name: string;
    username?: string | null;
    avatar_url: string | null;
  } | null>(null);

  const showInvite = useCallback((invite: CallInvite, caller?: CallInvite['caller']) => {
    if (!invite || invite.status !== 'pending') return;
    if (user?.id && String(invite.callee_id) !== String(user.id)) return;
    setPendingInvite(invite);
    if (caller) {
      setCallerInfo({
        full_name: caller.full_name,
        username: caller.username,
        avatar_url: caller.avatar_url,
      });
    } else if (invite.caller) {
      setCallerInfo({
        full_name: invite.caller.full_name,
        username: invite.caller.username,
        avatar_url: invite.caller.avatar_url,
      });
    }
  }, [user?.id]);

  // Live invites via websocket
  useEffect(() => {
    if (!user?.id) return;

    const onInvite = (payload: any) => {
      const invite = (payload?.invite || payload) as CallInvite;
      const action = payload?.action;
      if (action === 'incoming' || invite?.status === 'pending') {
        showInvite(invite, payload?.caller || invite?.caller);
        return;
      }
      if (pendingInvite?.id && invite?.id === pendingInvite.id && action) {
        setPendingInvite(null);
        setCallerInfo(null);
      }
    };

    const unsub = websocketService.on('call_invite_update', onInvite);
    return () => {
      unsub();
    };
  }, [user?.id, pendingInvite?.id, showInvite]);

  // Poll pending invites (covers missed WS / cold start)
  useEffect(() => {
    if (!user?.id || currentCallRoomId) return;

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await api.get('/calls/invite/pending');
        const list = Array.isArray(res.data) ? res.data : [];
        if (cancelled || list.length === 0) return;
        const next = list[0] as CallInvite;
        showInvite(next, next.caller);
      } catch {
        /* ignore */
      }
    };

    void poll();
    const timer = setInterval(poll, 8000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [user?.id, currentCallRoomId, showInvite]);

  // Auto-miss after 45s
  useEffect(() => {
    if (!pendingInvite || currentCallRoomId) return;
    const timeout = setTimeout(() => {
      const id = pendingInvite.id;
      setPendingInvite(null);
      setCallerInfo(null);
      api.post('/calls/end', { roomId: pendingInvite.room_id, status: 'missed' }).catch(() => {});
      void id;
    }, 45000);
    return () => clearTimeout(timeout);
  }, [pendingInvite, currentCallRoomId]);

  const handleAccept = () => {
    if (!pendingInvite) return;
    onAccept(pendingInvite);
    setPendingInvite(null);
    setCallerInfo(null);
  };

  const handleDecline = async () => {
    if (!pendingInvite) return;
    try {
      await api.post(`/calls/invite/${pendingInvite.id}/decline`);
    } catch {
      /* still dismiss UI */
    }
    onDecline(pendingInvite);
    setPendingInvite(null);
    setCallerInfo(null);
  };

  if (!pendingInvite || currentCallRoomId) return null;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: -100 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -100 }}
        className="fixed top-[max(1rem,env(safe-area-inset-top))] left-3 right-3 sm:left-auto sm:right-4 z-[9998] bg-card border border-border rounded-2xl shadow-2xl p-4 sm:max-w-sm"
      >
        <div className="flex items-center gap-4">
          <div className="relative">
            <ProfileLink username={callerInfo?.username} className="rounded-full block">
              <Avatar
                src={callerInfo?.avatar_url || ''}
                alt={callerInfo?.full_name || 'Caller'}
                size="lg"
                userId={pendingInvite.caller_id}
                showOnlineStatus
              />
            </ProfileLink>
            <div className="absolute -bottom-1 -right-1 w-6 h-6 bg-accent rounded-full flex items-center justify-center animate-pulse">
              {pendingInvite.call_type === 'video' ? (
                <Video size={12} className="text-black" />
              ) : (
                <PhoneCall size={12} className="text-black" />
              )}
            </div>
          </div>
          <div className="flex-1 min-w-0">
            <ProfileLink
              username={callerInfo?.username}
              className="font-semibold text-foreground hover:text-accent block truncate"
            >
              {callerInfo?.full_name || 'Someone'}
            </ProfileLink>
            <p className="text-sm text-muted">
              Incoming {pendingInvite.call_type} call
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 mt-4">
          <button
            type="button"
            onClick={() => void handleDecline()}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-3 sm:py-2.5 bg-red-500 hover:bg-red-600 text-white rounded-xl transition-colors touch-manipulation"
          >
            <X size={18} />
            <span>Decline</span>
          </button>
          <button
            type="button"
            onClick={handleAccept}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-3 sm:py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl transition-colors touch-manipulation"
          >
            <Phone size={18} />
            <span>Accept</span>
          </button>
        </div>
      </motion.div>
    </AnimatePresence>
  );
};

export default CallNotification;
