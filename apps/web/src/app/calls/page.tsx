'use client';

import { useEffect, useState, useCallback, useRef, Suspense } from 'react';
import { Phone, PhoneCall, Clock, Search, ChevronDown, ChevronUp, Play, Pause, User, Bot, AlertTriangle, Heart, ShoppingBag, MapPin, CreditCard, X, Instagram, MessageSquare, Sparkles, Mic, CheckCheck } from 'lucide-react';
import { WhatsAppIcon } from '@/components/channel-icons';
import { useSearchParams } from 'next/navigation';
import { getTenantId } from '@/lib/tenant';
import { Pagination } from '@/components/pagination';

const PAGE_SIZE = 10;

function authHeaders(): Record<string, string> {
  try {
    const token = localStorage.getItem('auth_token');
    return token ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } : { 'Content-Type': 'application/json' };
  } catch { return { 'Content-Type': 'application/json' }; }
}

interface Conversation {
  id: string; type: string; channel: string; phone: string;
  username?: string; sessionLabel?: string; status: string; duration?: number;
  recordingUrl?: string; aiModel?: string; hasOrder: boolean;
  orderNumber?: string; orderTotal?: number;
  orderInfo?: { description?: string; metadata?: Record<string, unknown>; orderNumber?: string; total?: number };
  summary?: string | Record<string, unknown>;
  createdAt: string; endedAt?: string;
}

interface CallDetail {
  session: Record<string, unknown>;
  recording?: { recording_url?: string } | null;
  transcript?: { user_message: string; raw_response: string; confidence: number; created_at: string; parsed_json?: Record<string, unknown> | null; reasoning_summary?: string | null }[];
  whatsappMessages?: { id: string; direction: string; body: string; mediaUrl?: string; createdAt: string }[];
}

function parseSummary(raw: unknown) {
  if (!raw) return null;
  try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
}

function assistantText(raw?: string): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const parsed = JSON.parse(text);
    return String(parsed?.reply || '').trim();
  } catch {
    return text;
  }
}

function productText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  const p = value as Record<string, unknown>;
  const name = String(p.product_name || p.name || '').trim();
  const qty = Number(p.quantity || 0);
  const unit = String(p.unit || '').trim();
  return [qty > 0 ? qty : '', unit, name].filter(Boolean).join(' ').trim();
}

function reasoningText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  const p = value as Record<string, unknown>;
  return String(p.reasoning_summary || p.reasoningSummary || p.shortSummary || p.summary || p.reasoning || '').trim();
}

const CHANNEL_CONFIG = [
  { key: 'voice', type: 'call', label: 'Telefon', icon: PhoneCall, gradient: 'from-blue-500 to-blue-600', borderLeft: 'border-l-blue-500', shadow: 'shadow-blue-500/20', badgeBg: 'bg-blue-500' },
  { key: 'whatsapp', type: 'whatsapp', label: 'WhatsApp', icon: WhatsAppIcon, gradient: 'from-emerald-400 to-emerald-600', borderLeft: 'border-l-emerald-500', shadow: 'shadow-emerald-500/20', badgeBg: 'bg-emerald-500' },
  { key: 'sms', type: 'sms', label: 'SMS', icon: MessageSquare, gradient: 'from-orange-400 to-orange-600', borderLeft: 'border-l-orange-500', shadow: 'shadow-orange-400/20', badgeBg: 'bg-orange-500' },
  { key: 'instagram', type: 'instagram', label: 'Instagram', icon: Instagram, gradient: 'from-pink-500 to-purple-600', borderLeft: 'border-l-pink-500', shadow: 'shadow-pink-500/20', badgeBg: 'bg-pink-500' },
];

const SENTIMENT_CONFIG: Record<string, { icon: typeof Heart; label: string; bg: string; text: string }> = {
  HAPPY: { icon: Heart, label: 'Memnun', bg: 'bg-emerald-500', text: 'text-white' },
  NEUTRAL: { icon: Heart, label: 'Normal', bg: 'bg-slate-400', text: 'text-white' },
  UNHAPPY: { icon: AlertTriangle, label: 'Memnuniyetsiz', bg: 'bg-amber-500', text: 'text-white' },
  ANGRY: { icon: AlertTriangle, label: 'Riskli', bg: 'bg-rose-500', text: 'text-white' },
};

const STATUS_LABELS: Record<string, string> = {
  COMPLETED: 'Tamamlandı', FAILED: 'Başarısız', TIMEOUT: 'Zaman Aşımı',
  HUMAN_TRANSFER: 'Yetkiliye Aktarıldı', AI_SPEAKING: 'AI Konuşuyor',
  RINGING: 'Çalıyor', ANSWERED: 'Cevaplandı',
  NO_CONFIRM: 'Onay Bekliyor', NO_CONFIRMED: 'Onay Bekliyor', NO_CONFIRMATION: 'Onay Bekliyor',
  ABANDONED: 'Terk Edildi', ACTIVE: 'Aktif',
};

function statusLabel(status: unknown): string {
  const raw = String(status || '').trim();
  if (!raw) return 'Bilinmiyor';
  return STATUS_LABELS[raw] || STATUS_LABELS[raw.toUpperCase()] || STATUS_LABELS[raw.toLowerCase()] || 'Bilinmiyor';
}

function statusBadgeClass(status: unknown): string {
  const key = String(status || '').trim().toLowerCase();
  if (key === 'completed') return 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300';
  if (key === 'failed' || key === 'timeout') return 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300';
  if (key === 'no_confirm' || key === 'no_confirmed' || key === 'no_confirmation' || key === 'abandoned') {
    return 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300';
  }
  if (key === 'active' || key === 'human_transfer' || key === 'ai_speaking' || key === 'ringing' || key === 'answered') {
    return 'bg-sky-100 dark:bg-sky-900/30 text-sky-700 dark:text-sky-300';
  }
  return 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400';
}

function formatDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatDate(d: string) {
  return new Date(d).toLocaleDateString('tr-TR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function formatTime(d: string) {
  return new Date(d).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

// ---- Özel Ses Oynatıcı ----
function CustomAudioPlayer({ src }: { src: string }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTime = () => setCurrentTime(audio.currentTime);
    const onLoad = () => setDuration(audio.duration);
    const onEnd = () => setPlaying(false);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('loadedmetadata', onLoad);
    audio.addEventListener('ended', onEnd);
    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('loadedmetadata', onLoad);
      audio.removeEventListener('ended', onEnd);
    };
  }, []);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) { audio.pause(); setPlaying(false); }
    else { audio.play(); setPlaying(true); }
  };

  const setSpeedValue = (s: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = s;
    setSpeed(s);
  };

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = (e.clientX - rect.left) / rect.width;
    audio.currentTime = pct * duration;
    setCurrentTime(pct * duration);
  };

  const pct = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div className="bg-white dark:bg-slate-800 border border-slate-200/60 dark:border-slate-700/60 rounded-xl p-4 space-y-3">
      <audio ref={audioRef} src={src} preload="none" />
      <div className="flex items-center gap-3">
        {/* Play/Pause */}
        <button onClick={togglePlay} className="bg-blue-500 text-white shadow-md hover:bg-blue-600 p-3 rounded-full transition-all hover:scale-105">
          {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="ml-0.5" />}
        </button>

        {/* Waveform bars */}
        <div className="flex-1 flex items-center gap-1" onClick={seek}>
          {Array.from({ length: 24 }).map((_, i) => (
            <div key={i} className="flex-1 rounded-full bg-blue-200 dark:bg-blue-800 transition-all cursor-pointer" style={{ height: `${8 + Math.sin(i * 0.7) * 6 + Math.random() * 12}px`, opacity: i / 24 <= currentTime / (duration || 1) ? 1 : 0.4 }} />
          ))}
        </div>

        {/* Duration */}
        <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums min-w-[80px] text-right">
          {formatDuration(Math.floor(currentTime))} / {formatDuration(Math.floor(duration))}
        </span>

        {/* Speed */}
        <div className="flex gap-0.5">
          {[1, 1.5, 2].map((s) => (
            <button key={s} onClick={() => setSpeedValue(s)}
              className={`px-2 py-1 rounded-lg text-xs font-bold transition-all ${speed === s ? 'bg-blue-500 text-white shadow-sm' : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-200'}`}>
              {s}x
            </button>
          ))}
        </div>
      </div>

      {/* Progress bar */}
      <div className="h-1.5 bg-slate-100 dark:bg-slate-700 rounded-full cursor-pointer overflow-hidden" onClick={seek}>
        <div className="h-full bg-gradient-to-r from-blue-500 to-blue-600 rounded-full transition-all duration-100" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// ---- Kanala Özel Konuşma Metni ----
function TranscriptView({ transcript, channel, whatsappMessages }: { transcript?: { user_message: string; raw_response: string; confidence: number; created_at: string }[]; channel: string; whatsappMessages?: { id: string; direction: string; body: string; mediaUrl?: string; createdAt: string }[] }) {

  /* WhatsApp */
  if (channel === 'WHATSAPP') {
    const messages = whatsappMessages && whatsappMessages.length > 0
      ? whatsappMessages.map(m => ({ role: m.direction === 'outgoing' ? 'ai' : 'customer', content: m.body, time: m.createdAt }))
      : (transcript || []).map(t => ({ role: t.raw_response ? 'ai' : 'customer', content: assistantText(t.raw_response) || t.user_message, time: t.created_at }));

    return (
      <div className="rounded-xl p-4 space-y-2 max-h-96 overflow-y-auto" style={{ backgroundColor: '#efeae2' }}>
        {messages.length === 0 ? <p className="text-xs text-slate-400 text-center py-4">Konuşma metni bulunamadı</p> : messages.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'ai' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[80%] rounded-lg p-3 shadow-sm ${m.role === 'ai' ? 'bg-[#d9fdd3]' : 'bg-white'}`}>
              <p className="text-xs leading-relaxed text-slate-800">{m.content}</p>
              <div className="flex items-center gap-1 mt-1.5 justify-end">
                <span className="text-[9px] text-slate-400">{formatTime(m.time)}</span>
                <CheckCheck size={11} className="text-blue-400" />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  /* Instagram */
  if (channel === 'INSTAGRAM') {
    const messages = (transcript || []).map(t => ({ role: t.raw_response ? 'ai' : 'customer', content: assistantText(t.raw_response) || t.user_message, time: t.created_at }));
    return (
      <div className="bg-white dark:bg-slate-850 rounded-xl p-4 space-y-3 max-h-96 overflow-y-auto">
        {messages.length === 0 ? <p className="text-xs text-slate-400 text-center py-4">Konuşma metni bulunamadı</p> : messages.map((m, i) => (
          <div key={i} className={`flex items-end gap-2 ${m.role === 'ai' ? 'justify-end' : 'justify-start'}`}>
            {m.role === 'customer' && (
              <div className="w-6 h-6 rounded-full bg-gradient-to-br from-slate-300 to-slate-400 flex items-center justify-center shrink-0">
                <User size={12} className="text-white" />
              </div>
            )}
            <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 ${m.role === 'ai' ? 'bg-gradient-to-r from-pink-500 to-purple-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200'}`}>
              <p className="text-xs leading-relaxed">{m.content}</p>
            </div>
            {m.role === 'ai' && (
              <div className="w-6 h-6 rounded-full bg-gradient-to-br from-pink-500 to-purple-600 flex items-center justify-center shrink-0">
                <Bot size={12} className="text-white" />
              </div>
            )}
          </div>
        ))}
      </div>
    );
  }

  /* SMS */
  if (channel === 'SMS') {
    const messages = (transcript || []).map(t => ({ role: t.raw_response ? 'ai' : 'customer', content: assistantText(t.raw_response) || t.user_message, time: t.created_at }));
    return (
      <div className="bg-slate-50 dark:bg-slate-900 rounded-xl p-4 space-y-3 max-h-96 overflow-y-auto">
        {messages.length === 0 ? <p className="text-xs text-slate-400 text-center py-4">Konuşma metni bulunamadı</p> : messages.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'ai' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[80%] rounded-xl px-3.5 py-2.5 ${m.role === 'ai' ? 'bg-sky-500 text-white' : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 shadow-sm border border-slate-200/60 dark:border-slate-700/60'}`}>
              <p className="text-xs leading-relaxed">{m.content}</p>
              <p className="text-[9px] mt-1 opacity-60">{formatTime(m.time)}</p>
            </div>
          </div>
        ))}
      </div>
    );
  }

  /* VOICE / Telefon — timestamp dialogları */
  const messages = (transcript || []).map((t, i) => ({
    role: t.raw_response ? 'assistant' : 'customer',
    content: assistantText(t.raw_response) || t.user_message,
    time: t.created_at,
    index: i,
  }));

  const timeInSeconds = (d: string) => new Date(d).getTime() / 1000;
  const startSec = messages.length > 0 ? timeInSeconds(messages[0].time) - 5 : 0;

  return (
    <div className="space-y-1.5 max-h-96 overflow-y-auto">
      {messages.length === 0 ? <p className="text-xs text-slate-400 text-center py-4">Konuşma metni bulunamadı</p> : messages.map((m) => {
        const sec = Math.max(0, Math.floor(timeInSeconds(m.time) - startSec));
        const ts = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
        return (
          <div key={m.index} className={`flex items-start gap-2 ${m.role === 'assistant' ? '' : 'pl-4'}`}>
            <span className="text-[10px] font-mono text-slate-400 shrink-0 w-12 text-right">{ts}</span>
            <span className={`text-[10px] font-semibold shrink-0 w-16 ${m.role === 'assistant' ? 'text-indigo-500' : 'text-amber-600'}`}>
              {m.role === 'assistant' ? 'AI Asistan' : 'Müşteri'}
            </span>
            <span className="text-xs text-slate-700 dark:text-slate-300">— {m.content}</span>
          </div>
        );
      })}
    </div>
  );
}

export default function CallsPage() {
  return (
    <Suspense fallback={null}>
      <CallsContent />
    </Suspense>
  );
}

function CallsContent() {
  const searchParams = useSearchParams();
  const initialSearch = searchParams.get('search') ?? '';
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [search, setSearch] = useState(initialSearch);
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearch.trim());
  const [filter, setFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedChannel, setExpandedChannel] = useState<string>('');
  const [detail, setDetail] = useState<CallDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [tid, setTid] = useState('');
  const [activeTab, setActiveTab] = useState<'list' | 'transcript'>('list');
  const [reloadTick, setReloadTick] = useState(0);
  const sessionParam = searchParams.get('session');
  const focusSessionRef = useRef<string | null>(null);

  useEffect(() => { setTid(getTenantId()); }, []);

  const fetchDetail = useCallback(async (sessionId: string) => {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/conversations/detail/${tid}/${sessionId}`, { headers: authHeaders() });
      setDetail(await res.json());
    } catch { setDetail(null); }
    setDetailLoading(false);
  }, [tid]);

  const load = useCallback(async () => {
    if (!tid) return;
    try {
      const focusId = focusSessionRef.current;
      const params = new URLSearchParams();
      params.set('paged', '1');
      params.set('page', focusId ? '1' : String(page));
      params.set('limit', String(PAGE_SIZE));
      if (focusId) {
        params.set('session_id', focusId);
      } else {
        if (filter !== 'all') params.set('channel', filter);
        if (debouncedSearch) params.set('q', debouncedSearch);
      }
      const res = await fetch(`/api/conversations/${tid}?${params.toString()}`, { headers: authHeaders() });
      const data = await res.json();
      if (data && Array.isArray(data.items)) {
        const items = data.items as Conversation[];
        const totalCount = Number(data.total) || 0;
        const totalPages = Number(data.totalPages) || 0;
        const actualPage = Number(data.page) || 1;

        if (!focusId && totalPages > 0 && page > totalPages) {
          setPage(totalPages);
          return;
        }

        if (focusId) {
          focusSessionRef.current = null;
          const target = items.find((item) => item.id === focusId) || null;
          if (target) {
            setConversations(items);
            setTotal(totalCount);
            if (actualPage !== page) setPage(actualPage);
            setExpandedId(target.id);
            setExpandedChannel(target.channel);
            setActiveTab('list');
            void fetchDetail(target.id);
            setTimeout(() => {
              document.getElementById(`conv-${target.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 300);
          } else {
            setReloadTick((value) => value + 1);
          }
          setLoading(false);
          return;
        }

        setConversations(items);
        setTotal(totalCount);
      } else if (Array.isArray(data)) {
        setConversations(data as Conversation[]);
        setTotal(data.length);
      }
      setLoading(false);
    } catch (e) {
      console.error(e);
      setLoading(false);
    }
  }, [tid, page, filter, debouncedSearch, reloadTick, fetchDetail]);

  useEffect(() => {
    void load();
    const onRefresh = () => { void load(); };
    window.addEventListener('data-refresh', onRefresh);
    const iv = setInterval(() => { void load(); }, 30000);
    return () => { window.removeEventListener('data-refresh', onRefresh); clearInterval(iv); };
  }, [load]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [filter, debouncedSearch]);

  useEffect(() => {
    if (!sessionParam || !tid) return;
    focusSessionRef.current = sessionParam;
    setFilter('all');
    setSearch('');
    setDebouncedSearch('');
    setPage(1);
    setReloadTick((value) => value + 1);
  }, [sessionParam, tid]);

  const toggleExpand = async (conv: Conversation) => {
    if (expandedId === conv.id) {
      setExpandedId(null); setExpandedChannel(''); setDetail(null);
      return;
    }
    setExpandedId(conv.id);
    setExpandedChannel(conv.channel);
    setActiveTab('list');
    await fetchDetail(conv.id);
  };

  const filtered = conversations;

  return (
    <div className="p-4 md:p-6 space-y-5">
      <div>
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-blue-600 to-indigo-600 text-white flex items-center justify-center shadow-sm shadow-indigo-500/20">
            <Phone size={16} strokeWidth={2.5} />
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Görüşmeler</h1>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Tüm telefon görüşmeleri ve mesajlaşma kanalları — Kayıtlar 6 ay süreyle saklanır</p>
      </div>

      <div className="flex items-center gap-2 flex-wrap bg-white dark:bg-slate-800 rounded-full p-1 shadow-sm">
        <button onClick={() => setFilter('all')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all ${filter === 'all' ? 'bg-gradient-to-r from-indigo-500 to-violet-600 text-white shadow-md scale-105' : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-200'}`}>
          Tümü
        </button>
        {CHANNEL_CONFIG.map((c) => {
          const Icon = c.icon;
          const isActive = filter === c.key;
          return (
            <button key={c.key} onClick={() => setFilter(isActive ? 'all' : c.key)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all bg-gradient-to-r ${c.gradient} text-white shadow-sm ${isActive ? 'ring-2 ring-offset-2 ring-offset-white dark:ring-offset-slate-800 ring-white/50 scale-105' : ''}`}>
              <Icon size={14} /> {c.label}
            </button>
          );
        })}
        <div className="relative flex-1 min-w-[140px] ml-auto">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Numara, isim, sipariş no veya içerik ara..."
            className="w-full pl-8 pr-3 py-1.5 border border-slate-200 dark:border-slate-600 rounded-full text-xs bg-white dark:bg-slate-800 text-gray-900 dark:text-white focus:border-indigo-400 outline-none" />
        </div>
      </div>

      <div className="space-y-2">
        {loading && filtered.length === 0 ? (
          <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-12 text-center text-sm text-slate-400">
            Yükleniyor...
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-12 text-center">
            <Phone size={28} className="mx-auto text-slate-300 mb-3" />
            {search ? (
              <>
                <p className="text-sm font-medium text-slate-500">Bu siparişe bağlı görüşme bulunmuyor</p>
                <p className="text-xs text-slate-400 mt-1">Test verisinde yalnızca bir kısım sipariş görüşme kaydına bağlıdır.</p>
              </>
            ) : (
              <p className="text-sm font-medium text-slate-500">Henüz görüşme bulunmuyor</p>
            )}
          </div>
        ) : filtered.map(conv => {
          const summary = parseSummary(conv.summary);
          const sentimentCfg = SENTIMENT_CONFIG[summary?.sentiment] || SENTIMENT_CONFIG.NEUTRAL;
          const SentIcon = sentimentCfg.icon;
          const channelCfg = CHANNEL_CONFIG.find(c => c.type === conv.type) || CHANNEL_CONFIG[0];
          const ChIcon = channelCfg.icon;
          const isExpanded = expandedId === conv.id;

          return (
            <div key={conv.id} id={`conv-${conv.id}`} className={`bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm hover:shadow-md transition-all duration-200 overflow-hidden border-l-4 ${channelCfg.borderLeft}`}>
              <button onClick={() => toggleExpand(conv)}
                className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-700/30 transition-colors">
                <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${channelCfg.gradient} flex items-center justify-center shrink-0 ${channelCfg.shadow}`}>
                  <ChIcon size={18} className="text-white" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">{summary?.customer_name || (conv as any).username || conv.phone}</span>
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${channelCfg.badgeBg} text-white shadow-sm`}>
                      <ChIcon size={9} /> {channelCfg.label}
                    </span>
                    {summary?.sentiment && (
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${sentimentCfg.bg} ${sentimentCfg.text} shadow-sm`}>
                        <SentIcon size={9} /> {sentimentCfg.label}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    <span>{conv.phone}</span>
                    {conv.type === 'call' && conv.duration && <span className="flex items-center gap-1"><Clock size={10} /> {formatDuration(conv.duration)}</span>}
                    <span>{formatDate(conv.createdAt)}</span>
                  </div>
                  {summary?.shortSummary && <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 line-clamp-1">{summary.shortSummary}</p>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${statusBadgeClass(conv.status)}`}>
                    {statusLabel(conv.status)}
                  </span>
                  {isExpanded ? <ChevronUp size={16} className="text-slate-400" /> : <ChevronDown size={16} className="text-slate-400" />}
                </div>
              </button>

              {isExpanded && (
                <div className="border-t border-slate-100 dark:border-slate-700">
                  {detailLoading ? (
                    <div className="p-6 text-center text-sm text-slate-400">Yükleniyor...</div>
                  ) : (
                    <div>
                      <div className="flex gap-0 px-4 pt-3">
                        {[
                          { key: 'list' as const, label: 'Özet & Analiz' },
                          { key: 'transcript' as const, label: 'Konuşma Metni' },
                        ].map(t => (
                          <button key={t.key} onClick={(e) => { e.stopPropagation(); setActiveTab(t.key); }}
                            className={`px-4 py-2 text-xs font-semibold border-b-2 transition-colors ${activeTab === t.key ? 'border-indigo-500 text-indigo-600 dark:text-indigo-400' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
                            {t.label}
                          </button>
                        ))}
                      </div>

                      <div className="p-4 space-y-3">
                        {activeTab === 'list' ? (
                          <>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                              {(() => {
                                const items = Array.isArray((summary as any)?.items) ? ((summary as any).items as Array<Record<string, unknown>>) : [];
                                const list = items.length
                                  ? items.map((it) => `${it.quantity} ${it.unit || ''} ${it.product_name}${Number(it.unit_price) === 0 ? ' (ücretsiz / kampanya)' : ''}`.trim())
                                  : (Array.isArray((summary as any)?.products) ? ((summary as any).products as unknown[]).map(productText).filter(Boolean) : []);
                                if (!list.length) return null;
                                return (
                                  <div className="bg-white dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700/60 rounded-xl p-3 hover:shadow-sm transition-shadow">
                                    <div className="w-8 h-8 rounded-lg bg-blue-500 flex items-center justify-center shadow-sm shadow-blue-500/20 mb-2"><ShoppingBag size={14} className="text-white" /></div>
                                    <p className="text-[10px] text-slate-400">Ürünler</p>
                                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">{list.join(', ')}</p>
                                  </div>
                                );
                              })()}
                              {summary?.payment_method && summary.payment_method !== 'BELIRSIZ' && (
                                <div className="bg-white dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700/60 rounded-xl p-3 hover:shadow-sm transition-shadow">
                                  <div className="w-8 h-8 rounded-lg bg-purple-500 flex items-center justify-center shadow-sm shadow-purple-500/20 mb-2"><CreditCard size={14} className="text-white" /></div>
                                  <p className="text-[10px] text-slate-400">Ödeme</p>
                                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">{summary.payment_method}</p>
                                </div>
                              )}
                              {(() => {
                                const addr = String((summary as any)?.address || '').trim();
                                const loc = [String((summary as any)?.district || ''), String((summary as any)?.city || '')].filter(Boolean).join(' / ');
                                const full = [addr, loc].filter(Boolean).join(', ');
                                if (!full) return null;
                                return (
                                  <div className="bg-white dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700/60 rounded-xl p-3 hover:shadow-sm transition-shadow">
                                    <div className="w-8 h-8 rounded-lg bg-rose-500 flex items-center justify-center shadow-sm shadow-rose-500/20 mb-2"><MapPin size={14} className="text-white" /></div>
                                    <p className="text-[10px] text-slate-400">Adres</p>
                                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">{full}</p>
                                  </div>
                                );
                              })()}
                              {summary?.sentiment_score && (
                                <div className="bg-white dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700/60 rounded-xl p-3 hover:shadow-sm transition-shadow">
                                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center shadow-sm mb-2 ${sentimentCfg.bg}`}>
                                    <SentIcon size={14} className="text-white" />
                                  </div>
                                  <p className="text-[10px] text-slate-400">Memnuniyet</p>
                                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">{summary.sentiment_score}% — {sentimentCfg.label}</p>
                                </div>
                              )}
                              {summary?.needs_human && (
                                <div className="col-span-2 bg-red-50 dark:bg-red-900/10 border border-red-200/60 dark:border-red-800/40 rounded-xl p-3 flex items-center gap-2">
                                  <AlertTriangle size={14} className="text-red-500 shrink-0" />
                                  <p className="text-xs text-red-600 dark:text-red-400 font-medium">İnsan müdahalesi gerekli</p>
                                </div>
                              )}
                            </div>

                            {summary?.shortSummary && (
                              <div className="bg-gradient-to-r from-indigo-50/80 via-purple-50/50 to-blue-50/80 dark:from-indigo-950/30 dark:via-purple-950/20 dark:to-blue-950/30 border border-indigo-100/80 dark:border-indigo-800/40 rounded-xl p-3.5">
                                <p className="text-xs text-indigo-900 dark:text-indigo-200 font-bold flex items-center gap-1.5 mb-1"><Sparkles size={12} /> AI Özeti</p>
                                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">{summary.shortSummary}</p>
                              </div>
                            )}

                            {/* AI Karar Mantığı */}
                            {(() => {
                              const reasoning =
                                summary?.reasoning_summary ||
                                (summary?.reasoning) ||
                                (detail?.transcript || []).map((t) => (t as any).parsed_json || (t as any).reasoning_summary).find(Boolean) ||
                                (summary?.ai_errors && summary.ai_errors.length > 0 ? `Görüşme sırasında ${summary.ai_errors.length} hata tespit edildi; sipariş tamamlanamadığı için müşteri insan desteğine yönlendirildi.` : null) ||
                                (summary?.needs_human ? 'Müşterinin talebi AI kuralları içinde tamamlanamadığı için insan müdahalesi gerekiyordu.' : null);
                              const readableReasoning = reasoningText(reasoning);
                              if (!readableReasoning) return null;
                              return (
                                <div className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-3.5">
                                  <p className="text-xs text-slate-700 dark:text-slate-200 font-bold flex items-center gap-1.5 mb-1">
                                    <Bot size={12} className="text-violet-500" /> AI Karar Mantığı
                                  </p>
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">{readableReasoning}</p>
                                </div>
                              );
                            })()}

                            {summary?.ai_errors && summary.ai_errors.length > 0 && (
                              <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200/60 dark:border-amber-800/40 rounded-xl p-3">
                                <p className="text-xs text-amber-800 dark:text-amber-200 font-medium flex items-center gap-1"><AlertTriangle size={12} /> AI Hataları</p>
                                <ul className="mt-1 space-y-0.5">
                                  {summary.ai_errors.map((e: string, i: number) => (
                                    <li key={i} className="text-[11px] text-amber-700 dark:text-amber-300">• {e}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {detail?.recording?.recording_url && <CustomAudioPlayer src={detail.recording.recording_url} />}
                          </>
                        ) : (
                          <TranscriptView transcript={detail?.transcript} channel={expandedChannel} whatsappMessages={detail?.whatsappMessages} />
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
    </div>
  );
}
