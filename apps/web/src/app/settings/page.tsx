'use client';

import { getTenantId } from '@/lib/tenant';
import { getToken } from '@/lib/auth';
import { unlockAudio, playUrl } from '@/lib/voice-playback';
import { createAudioPlayer, primeRealtimeAudio } from '@/lib/gemini-realtime';

import { useEffect, useState, useRef } from 'react';
import { Save, Plus, X, Clock, Bell, CreditCard, MapPin, Truck, Brain, Package, Info, Shield, Upload, Smile, Briefcase, Store, Heart, Gem, Building2, BadgeCheck, Headset, CircleDot, Bot, Mic, User, Sparkles, ShieldCheck, Landmark, Phone, Mail, Settings, ShoppingBag, MessageSquare, AlertTriangle, TrendingUp } from 'lucide-react';
import { Toggle } from '@/components/ui/toggle';

const DAYS = [
  { key: 'monday', label: 'Pazartesi' },
  { key: 'tuesday', label: 'Salı' },
  { key: 'wednesday', label: 'Çarşamba' },
  { key: 'thursday', label: 'Perşembe' },
  { key: 'friday', label: 'Cuma' },
  { key: 'saturday', label: 'Cumartesi' },
  { key: 'sunday', label: 'Pazar' },
];

const defaultDay = { open: true, start: '08:00', end: '18:30' };

function parseDays(raw: unknown): Record<string, { open: boolean; start: string; end: string }> {
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, unknown>;
    const result: Record<string, { open: boolean; start: string; end: string }> = {};
    DAYS.forEach((d) => {
      const val = obj[d.key] as Record<string, unknown> | undefined;
      result[d.key] = {
        open: val?.open !== false,
        start: String(val?.start || defaultDay.start),
        end: String(val?.end || defaultDay.end),
      };
    });
    return result;
  }
  const r: Record<string, { open: boolean; start: string; end: string }> = {};
  DAYS.forEach((d) => { r[d.key] = { ...defaultDay }; });
  return r;
}

function parseStrList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  return [];
}

// ---- AI Seçenek Kartları ----

const TONE_OPTIONS = [
  { value: 'samimi', label: 'Samimi', desc: 'Günlük, sıcak', icon: Smile },
  { value: 'resmi', label: 'Resmi', desc: 'Profesyonel', icon: Briefcase },
  { value: 'yoresel', label: 'Yöresel', desc: 'Esnaf ağzı', icon: MapPin },
];

const BRAND_VOICE_OPTIONS = [
  { value: 'geleneksel', label: 'Geleneksel', desc: 'Usta-çırak', icon: Store },
  { value: 'samimi', label: 'Samimi', desc: 'Sıcak kanlı', icon: Heart },
  { value: 'premium', label: 'Premium', desc: 'Butik/lüks', icon: Gem },
  { value: 'kurumsal', label: 'Kurumsal', desc: 'Resmi', icon: Building2 },
  { value: 'yoresel', label: 'Yöresel', desc: 'Yerel ağız', icon: MapPin },
];

const GREETING_OPTIONS = [
  { value: 'firma_ad', label: 'Firma Adı ile', desc: 'Firma ismiyle karşılar', icon: BadgeCheck },
  { value: 'musteri_hizmetleri', label: 'Müşteri Hizmetleri', desc: 'Kurumsal karşılama', icon: Headset },
  { value: 'sade', label: 'Sade', desc: 'Kısa ve net', icon: CircleDot },
  { value: 'ai_asistani', label: 'AI Asistanı', desc: 'Yapay zeka vurgusu', icon: Bot },
];

const VOICE_GENDER_OPTIONS = [
  { value: 'female', label: 'Kadın', desc: 'Yumuşak, sıcak', icon: User },
  { value: 'male', label: 'Erkek', desc: 'Güvenilir, tok', icon: Mic },
  { value: 'custom', label: 'Özel', desc: 'Manuel ses ID', icon: Sparkles },
];

// Sipariş AI — Konuşma Tarzı kategorileri + Gemini Live sesleri
const ORDER_AI_CATEGORIES = [
  { value: 'samimi', label: 'Samimi', desc: 'Günlük, sıcak', icon: Smile },
  { value: 'resmi', label: 'Resmi', desc: 'Profesyonel', icon: Briefcase },
];

const ORDER_AI_VOICES: Record<string, { value: string; label: string; desc: string; icon: React.ElementType }[]> = {
  samimi: [
    { value: 'Aoede', label: 'Aoede', desc: 'Kadın · sıcak', icon: Heart },
    { value: 'Zephyr', label: 'Zephyr', desc: 'Kadın · neşeli', icon: Smile },
    { value: 'Leda', label: 'Leda', desc: 'Kadın · genç', icon: Sparkles },
    { value: 'Achird', label: 'Achird', desc: 'Erkek · sıcak', icon: Mic },
    { value: '', label: 'Varsayılan', desc: 'Gemini varsayılan ses', icon: Bot },
  ],
  resmi: [
    { value: 'Kore', label: 'Kore', desc: 'Kadın · net', icon: User },
    { value: 'Charon', label: 'Charon', desc: 'Erkek · net', icon: Mic },
    { value: 'Orus', label: 'Orus', desc: 'Erkek · net', icon: Mic },
    { value: 'Iapetus', label: 'Iapetus', desc: 'Erkek · net', icon: Mic },
  ],
};

// AI Çalışanım (esnaf asistanı) ses seçenekleri (Gemini Live)
const AI_EMP_VOICES = [
  { value: '', label: 'Varsayılan', desc: 'Gemini varsayılan ses' },
  { value: 'Aoede', label: 'Aoede', desc: 'Kadın · sıcak' },
  { value: 'Zephyr', label: 'Zephyr', desc: 'Kadın · neşeli' },
  { value: 'Leda', label: 'Leda', desc: 'Kadın · genç' },
  { value: 'Kore', label: 'Kore', desc: 'Kadın · net' },
  { value: 'Achird', label: 'Achird', desc: 'Erkek · sıcak' },
  { value: 'Charon', label: 'Charon', desc: 'Erkek · net' },
  { value: 'Orus', label: 'Orus', desc: 'Erkek · net' },
];

function OptionGroup({ label, options, selectedKey, onSelect, color }: {
  label: string;
  options: { value: string; label: string; desc: string; icon: React.ElementType }[];
  selectedKey: string;
  onSelect: (value: string) => void;
  color: 'violet' | 'blue' | 'emerald' | 'rose';
}) {
  const c = {
    violet:  { bg: 'bg-violet-50 dark:bg-violet-500/10', text: 'text-violet-600 dark:text-violet-300', border: 'border-violet-600', ring: 'ring-violet-600/30', cardBg: 'bg-violet-50/60 dark:bg-violet-950/30', title: 'text-violet-950 dark:text-violet-100', hover: 'hover:border-violet-300', gradient: 'from-violet-500 to-purple-600' },
    blue:    { bg: 'bg-blue-50 dark:bg-blue-500/10', text: 'text-blue-600 dark:text-blue-300', border: 'border-blue-600', ring: 'ring-blue-600/30', cardBg: 'bg-blue-50/60 dark:bg-blue-950/30', title: 'text-blue-950 dark:text-blue-100', hover: 'hover:border-blue-300', gradient: 'from-blue-500 to-cyan-500' },
    emerald: { bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-600 dark:text-emerald-300', border: 'border-emerald-600', ring: 'ring-emerald-600/30', cardBg: 'bg-emerald-50/60 dark:bg-emerald-950/30', title: 'text-emerald-950 dark:text-emerald-100', hover: 'hover:border-emerald-300', gradient: 'from-emerald-500 to-green-500' },
    rose:    { bg: 'bg-rose-50 dark:bg-rose-500/10', text: 'text-rose-600 dark:text-rose-300', border: 'border-rose-600', ring: 'ring-rose-600/30', cardBg: 'bg-rose-50/60 dark:bg-rose-950/30', title: 'text-rose-950 dark:text-rose-100', hover: 'hover:border-rose-300', gradient: 'from-rose-500 to-pink-500' },
  }[color];
  return (
    <div>
      <label className="text-sm font-medium text-gray-700 dark:text-slate-300 mb-2.5 block">{label}</label>
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
        {options.map((o) => {
          const isActive = selectedKey === o.value;
          const Icon = o.icon;
          return (
            <button
              key={o.value}
              onClick={() => onSelect(o.value)}
              className={`flex items-center gap-3 p-3.5 rounded-xl border transition-all text-left ${isActive ? `${c.border} ring-1 ${c.ring} ${c.cardBg} shadow-sm` : `border-slate-200 dark:border-slate-700 ${c.hover} dark:hover:border-slate-600 hover:bg-slate-50/50 dark:hover:bg-slate-800/50`}`}
            >
              <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-all ${isActive ? `bg-gradient-to-br ${c.gradient} text-white shadow-sm` : `${c.bg} ${c.text}`}`}>
                <Icon size={16} />
              </div>
              <div className="min-w-0">
                <p className={`text-sm font-semibold truncate ${isActive ? c.title : 'text-slate-800 dark:text-slate-200'}`}>{o.label}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{o.desc}</p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState('all');
  const [pwOld, setPwOld] = useState('');
  const [pwNew, setPwNew] = useState('');
  const [pwNew2, setPwNew2] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState(false);
  const [pwSaving, setPwSaving] = useState(false);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoSuccess, setLogoSuccess] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [days, setDays] = useState<Record<string, { open: boolean; start: string; end: string }>>({});
  const [excludedRegions, setExcludedRegions] = useState<string[]>([]);
  const [regionInput, setRegionInput] = useState('');
  const [shippingCountries, setShippingCountries] = useState<string[]>([]);
  const [countryInput, setCountryInput] = useState('');
  const [deliveryRules, setDeliveryRules] = useState<string[]>([]);
  const [ruleInput, setRuleInput] = useState('');
  const [certSaved, setCertSaved] = useState(false);
  const [certificateOther, setCertificateOther] = useState('');
  const [aiEmp, setAiEmp] = useState<Record<string, any> | null>(null);
  const [aiEmpSaved, setAiEmpSaved] = useState(false);
  const [aiEmpTest, setAiEmpTest] = useState<'idle' | 'loading' | 'playing' | 'error'>('idle');
  const [aiEmpNotifyTest, setAiEmpNotifyTest] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [orderAiCategory, setOrderAiCategory] = useState('samimi');
  const [orderAiTest, setOrderAiTest] = useState<'idle' | 'loading' | 'playing' | 'error'>('idle');
  const tid = getTenantId();

  // Kayıtlı sese göre Konuşma Tarzı kategorisini belirle
  useEffect(() => {
    const v = String((settings?.order_ai_voice as string) || '');
    if (['Kore', 'Charon', 'Orus', 'Iapetus'].includes(v)) setOrderAiCategory('resmi');
  }, [settings?.order_ai_voice]);

  useEffect(() => {
    fetch(`/api/settings/${tid}`)
      .then((r) => r.json())
      .then((d) => {
        setSettings(d);
        setDays(parseDays(d.business_hours_data));
        setExcludedRegions(parseStrList(d.excluded_regions));
        setShippingCountries(parseStrList(d.shipping_countries));
        setDeliveryRules(parseStrList(d.delivery_rules));
        setLoading(false);
      })
      .catch(() => setLoading(false));

    fetch(`/api/settings/${tid}/logo`)
      .then(r => r.json())
      .then(d => { if (d.logoUrl) setLogoPreview(d.logoUrl); })
      .catch(() => {});

    fetch(`/api/ai-employee/${tid}`)
      .then(r => r.json())
      .then(d => { if (d) setAiEmp(d); })
      .catch(() => {});
  }, []);

  const update = (key: string, value: unknown) => {
    if (!settings) return;
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const toggleCert = (name: string) => {
    if (!settings) return;
    const cur = Array.isArray(settings.certificates) ? (settings.certificates as string[]) : [];
    const next = cur.includes(name) ? cur.filter((c) => c !== name) : [...cur, name];
    update('certificates', next);
  };

  const saveCertificates = async () => {
    const certs = Array.isArray(settings?.certificates) ? (settings.certificates as string[]) : [];
    try {
      await fetch(`/api/settings/${tid}/certificates`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ certificates: certs }),
      });
      setCertSaved(true); setTimeout(() => setCertSaved(false), 2000);
    } catch { /* sessiz */ }
  };

  const updateAiEmp = (key: string, value: unknown) => {
    setAiEmp((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const saveAiEmp = async () => {
    if (!aiEmp) return;
    try {
      await fetch(`/api/ai-employee/${tid}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(aiEmp),
      });
      setAiEmpSaved(true); setTimeout(() => setAiEmpSaved(false), 2000);
    } catch { /* sessiz */ }
  };

  // P64: Sunucu-taraflı ses önizleme — seçilen Gemini sesini çalar (mikrofon gerekmez)
  const previewVoice = async (voice: string | undefined, setState: (s: 'idle' | 'loading' | 'playing' | 'error') => void) => {
    if (!tid) { setState('error'); return; }
    unlockAudio();
    primeRealtimeAudio();
    setState('loading');
    try {
      const r = await fetch(`/api/order-ai/${tid}/voice-preview`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice: voice || '' }),
      });
      const j = await r.json().catch(() => null);
      if (!j?.ok || !j?.audioBase64) { setState('error'); return; }
      const player = createAudioPlayer();
      player.push(String(j.audioBase64));
      setState('playing');
      setTimeout(() => { try { player.close(); } catch {} setState('idle'); }, 6000);
    } catch { setState('error'); }
  };

  const testAiEmp = async () => {
    if (aiEmpTest === 'loading') return;
    unlockAudio();
    setAiEmpTest('loading');
    try {
      const r = await fetch(`/api/ai-employee/${tid}/voice/test`, { method: 'POST' });
      const j = await r.json().catch(() => null);
      if (!j?.audioUrl) { setAiEmpTest('error'); return; }
      const played = await playUrl(String(j.audioUrl));
      if (!played) { setAiEmpTest('error'); return; }
      setAiEmpTest('playing');
      setTimeout(() => setAiEmpTest('idle'), 6000);
    } catch {
      setAiEmpTest('error');
    }
  };

  const testAiEmpNotification = async () => {
    if (aiEmpNotifyTest === 'loading') return;
    unlockAudio();
    setAiEmpNotifyTest('loading');
    try {
      const r = await fetch(`/api/ai-employee/${tid}/voice/test-notification`, { method: 'POST' });
      const j = await r.json().catch(() => null);
      if (!j?.ok) { setAiEmpNotifyTest('error'); return; }
      const pending = await fetch(`/api/ai-employee/${tid}/voice/pending`).then((x) => x.json());
      const items = Array.isArray(pending?.items) ? pending.items : [];
      const text = items.map((it: { voice_text?: string }) => String(it.voice_text || '').trim()).filter(Boolean).join(' ... ') || pending?.summary || '';
      if (!text) { setAiEmpNotifyTest('error'); return; }
      const sp = await fetch(`/api/ai-employee/${tid}/voice/speak`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      }).then((x) => x.json());
      if (!sp?.audioUrl) { setAiEmpNotifyTest('error'); return; }
      const played = await playUrl(String(sp.audioUrl));
      if (!played) { setAiEmpNotifyTest('error'); return; }
      for (const it of items) {
        await fetch(`/api/ai-employee/${tid}/voice/ack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: it.id }),
        }).catch(() => {});
      }
      setAiEmpNotifyTest('ok');
      setTimeout(() => setAiEmpNotifyTest('idle'), 4000);
    } catch {
      setAiEmpNotifyTest('error');
    }
  };

  const testOrderAi = () => {
    if (orderAiTest === 'loading') return;
    void previewVoice(String(settings?.order_ai_voice || ''), setOrderAiTest);
  };

  const changePassword = async () => {
    setPwError(''); setPwSuccess(false);
    if (!pwOld || !pwNew || !pwNew2) { setPwError('Tüm alanları doldurun'); return; }
    if (pwNew !== pwNew2) { setPwError('Yeni şifreler eşleşmiyor'); return; }
    if (pwNew.length < 6) { setPwError('Yeni şifre en az 6 karakter olmalı'); return; }
    setPwSaving(true);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${getToken()}` },
        body: JSON.stringify({ oldPassword: pwOld, newPassword: pwNew }),
      });
      if (!res.ok) { const d = await res.json().catch(() => ({})); setPwError((d as Record<string, string>).message || 'Hata oluştu'); } else { setPwSuccess(true); setPwOld(''); setPwNew(''); setPwNew2(''); setTimeout(() => setPwSuccess(false), 3000); }
    } catch { setPwError('Bağlantı hatası'); }
    setPwSaving(false);
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { alert('Dosya 2MBdan kucuk olmali'); return; }
    const reader = new FileReader();
    reader.onload = (ev) => setLogoPreview(ev.target?.result as string);
    reader.readAsDataURL(file);
    setLogoUploading(true);
    const fd = new FormData();
    fd.append('logo', file);
    try {
      await fetch(`/api/settings/${tid}/logo`, { method: 'POST', body: fd });
      setLogoSuccess(true);
      setTimeout(() => setLogoSuccess(false), 3000);
    } catch (e) { console.error(e); }
    setLogoUploading(false);
  };

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    const body = {
      ...settings,
      business_hours_data: days,
      excluded_regions: excludedRegions,
      shipping_countries: shippingCountries,
      delivery_rules: deliveryRules,
    };
    try {
      await fetch(`/api/settings/${tid}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e) { console.error(e); }
    setSaving(false);
  };

  const saveAndKeep = async (key: string, value: unknown) => {
    update(key, value);
    if (!settings) return;
    setSaving(true);
    const body = {
      ...settings,
      [key]: value,
      business_hours_data: days,
      excluded_regions: excludedRegions,
      shipping_countries: shippingCountries,
      delivery_rules: deliveryRules,
    };
    try {
      await fetch(`/api/settings/${tid}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (e) { console.error(e); }
    setSaving(false);
  };

  const addItem = async (list: string[], setter: (v: string[]) => void, input: string, setInput: (v: string) => void, key: string) => {
    const trimmed = input.trim();
    if (!trimmed || list.includes(trimmed)) return;
    const next = [...list, trimmed];
    setter(next);
    setInput('');
    update(key, next);
  };

  const removeItem = async (list: string[], setter: (v: string[]) => void, index: number, key: string) => {
    const next = list.filter((_, i) => i !== index);
    setter(next);
    update(key, next);
  };

  if (loading) return <div className="p-6 text-center text-gray-400">Yükleniyor...</div>;
  if (!settings) return <div className="p-6 text-center text-gray-400">Ayarlar yüklenemedi</div>;

  const SectionHeader = ({ icon: Icon, title, gradient = 'from-indigo-500 to-violet-600' }: { icon: typeof Brain; title: string; gradient?: string }) => (
    <div className="flex items-center gap-3 mb-4">
      <div className={`w-9 h-9 rounded-xl bg-gradient-to-br ${gradient} flex items-center justify-center shrink-0 shadow-sm`}>
        <Icon size={17} className="text-white" />
      </div>
      <h2 className="font-bold text-sm text-slate-900 dark:text-white">{title}</h2>
    </div>
  );

  const CrudList = ({ items, inputValue, onInputChange, onAdd, onRemove, placeholder, addLabel }: {
    items: string[];
    inputValue: string;
    onInputChange: (v: string) => void;
    onAdd: () => void;
    onRemove: (i: number) => void;
    placeholder: string;
    addLabel: string;
  }) => (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          value={inputValue}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') onAdd(); }}
          placeholder={placeholder}
          className="flex-1 px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none"
        />
        <button onClick={onAdd} className="px-3 py-1.5 bg-indigo-50 dark:bg-indigo-900/20 text-indigo-600 dark:text-indigo-400 rounded-lg text-xs font-medium hover:bg-indigo-100 dark:hover:bg-indigo-900/40 flex items-center gap-1">
          <Plus className="w-3.5 h-3.5" /> {addLabel}
        </button>
      </div>
      {items.length > 0 && (
        <div className="space-y-1">
          {items.map((item, i) => (
            <div key={i} className="flex items-center justify-between px-3 py-1.5 bg-slate-50 dark:bg-slate-800 rounded-lg text-sm text-gray-700 dark:text-slate-300 group">
              <span>{item}</span>
              <button onClick={() => onRemove(i)} className="text-gray-300 dark:text-slate-600 hover:text-red-500 transition-colors">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="p-4 md:p-6 space-y-6 w-full">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-blue-600 to-indigo-600 text-white flex items-center justify-center shadow-sm shadow-indigo-500/20">
              <Settings size={16} strokeWidth={2.5} />
            </div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">İşletme Ayarları</h1>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">İşletme tercihlerinizi yönetin</p>
        </div>
        <button
          onClick={save}
          disabled={saving}
          className="inline-flex items-center gap-2 px-3 py-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white rounded-xl text-xs font-semibold transition-all shadow-md disabled:opacity-50"
        >
          <Save className="w-4 h-4" /> {saving ? 'Kaydediliyor...' : 'Tümünü Kaydet'}
        </button>
      </div>

      {saved && (
        <div className="p-3 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-xl text-sm text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <span className="w-5 h-5 rounded-full bg-emerald-200 dark:bg-emerald-800 flex items-center justify-center text-xs">✓</span>
          Tüm ayarlar başarıyla kaydedildi
        </div>
      )}

      <div className="flex gap-1.5 flex-wrap">
        {[
          { key: 'all', label: 'Tümü', icon: Package },
          { key: 'ai', label: 'AI & Davranış', icon: Brain },
          { key: 'hours', label: 'Çalışma Saatleri', icon: Clock },
          { key: 'payment', label: 'Ödeme & Kargo', icon: Truck },
          { key: 'invoice', label: 'Fatura & Vergi', icon: Clock },
          { key: 'identity', label: 'İşletme Kimliği', icon: Shield },
          { key: 'aiEmployee', label: 'AI Çalışanım', icon: Bot },
        ].map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.key;
          return (
            <button key={t.key} onClick={() => setActiveTab(t.key)}
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold transition-all ${active ? 'text-white shadow-sm bg-gradient-to-r from-indigo-600 to-violet-600' : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'}`}>
              <Icon size={14} /> {t.label}
            </button>
          );
        })}
      </div>

      {/* 0. AI Çalışanım */}
      {activeTab === "all" || activeTab === "aiEmployee" ? (
      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 p-5 space-y-4 shadow-sm">
        <div className="flex items-center justify-between">
          <SectionHeader icon={Bot} gradient="from-indigo-500 to-violet-600" title="AI Çalışanım" />
          <button onClick={saveAiEmp} className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-all ${aiEmpSaved ? 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/40' : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'}`}>
            {aiEmpSaved ? 'Kaydedildi!' : 'Kaydet'}
          </button>
        </div>
        <p className="text-[11px] text-slate-400 -mt-2">Esnaf tarafındaki sesli dijital çalışanınız. Sipariş/müşteri/talep/rapor/abonelik işlerinde size yardımcı olur.</p>

        {/* Adı */}
        <div>
          <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">AI Çalışanın Adı</label>
          <div className="flex flex-wrap gap-1.5">
            {['Bilge','Alparslan','Kağan','Göktuğ','Metehan','Alp','Batu','Börü','Tunga','Aybar','Umay','Aybike','Asena','Aydilge','Kayra','Gökçe','Ayperi','Ece'].map((n) => (
              <button key={n} onClick={() => updateAiEmp('name', n)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${aiEmp?.name === n ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 border-indigo-300 dark:border-indigo-600/50' : 'bg-slate-50 dark:bg-slate-700/40 text-slate-500 dark:text-slate-300 border-slate-200 dark:border-slate-600 hover:border-indigo-300'}`}>
                {n}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Cinsiyet */}
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Ses (Cinsiyet)</label>
            <select value={String(aiEmp?.gender || 'female')} onChange={(e) => updateAiEmp('gender', e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
              <option value="female">Kadın</option>
              <option value="male">Erkek</option>
            </select>
          </div>
          {/* Ses (Gemini Live) */}
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Ses (Gemini)</label>
            <select value={String(aiEmp?.voice || '')} onChange={(e) => updateAiEmp('voice', e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
              {AI_EMP_VOICES.map((v) => (<option key={v.value} value={v.value}>{v.label} — {v.desc}</option>))}
            </select>
            <p className="mt-1 text-[10px] text-slate-400">Gemini Live kapalı. AI çalışan sesi şu an FishAudio Bilge 8.</p>
          </div>
          {/* Ton */}
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Konuşma Tarzı</label>
            <select value={String(aiEmp?.tone || 'samimi')} onChange={(e) => updateAiEmp('tone', e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
              <option value="samimi">Samimi</option>
              <option value="profesyonel">Profesyonel</option>
              <option value="kisa_net">Kısa ve Net</option>
            </select>
          </div>
          {/* Hitap */}
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Size Hitap Şekli</label>
            <select value={String(aiEmp?.salutation || 'patron')} onChange={(e) => updateAiEmp('salutation', e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white">
              <option value="patron">Patron</option>
              <option value="usta">Usta</option>
              <option value="bey">Bey</option>
              <option value="hanim">Hanım</option>
              <option value="abi">Abi</option>
              <option value="kardesim">Kardeşim</option>
              <option value="ozel">Özel</option>
            </select>
          </div>
          {/* Özel hitap */}
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Özel Hitap {String(aiEmp?.salutation) === 'ozel' ? '' : '(opsiyonel)'}</label>
            <input value={String(aiEmp?.custom_salutation || '')} onChange={(e) => updateAiEmp('custom_salutation', e.target.value)} placeholder="örn. İsmail Bey"
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white" />
          </div>
          {/* Wake word */}
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Wake Word</label>
            <input value={String(aiEmp?.wake_word || 'bilge')} onChange={(e) => updateAiEmp('wake_word', e.target.value)} placeholder="bilge"
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white" />
          </div>
        </div>

        {/* Aktif */}
        <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-700/30 rounded-xl border border-slate-100 dark:border-slate-700">
          <div>
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">AI Çalışanım {aiEmp?.enabled ? '🟢 Aktif' : '⚪ Pasif'}</p>
            <p className="text-[11px] text-slate-400">Kapalıyken sesli bildirimler ve sesli komutlar devre dışı kalır.</p>
          </div>
          <Toggle enabled={!!aiEmp?.enabled} onChange={(v) => updateAiEmp('enabled', v)} />
        </div>

        {/* Uyandırma modları */}
        <div className="space-y-2">
          <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block">Uyandırma</label>
          <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-700/30 rounded-xl border border-slate-100 dark:border-slate-700">
            <div className="flex items-start gap-2.5">
              <span className={`w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shrink-0 shadow-sm`}><Sparkles size={16} className="text-white" /></span>
              <div>
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">2 Alkış + İsimle Uyandır</p>
                <p className="text-[11px] text-slate-400">👏👏 + "{String(aiEmp?.name || 'Bilge')}" deyince uyanır. Açıkken mikrofon sürekli açıktır (algılama cihazda, buluta gitmez).</p>
              </div>
            </div>
            <Toggle enabled={!!aiEmp?.wake_enabled} onChange={(v) => updateAiEmp('wake_enabled', v)} />
          </div>
          <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-700/30 rounded-xl border border-slate-100 dark:border-slate-700">
            <div className="flex items-start gap-2.5">
              <span className={`w-9 h-9 rounded-xl bg-gradient-to-br from-sky-500 to-blue-600 flex items-center justify-center shrink-0 shadow-sm`}><Mic size={16} className="text-white" /></span>
              <div>
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Bas-ve-Konuş (Opsiyonel)</p>
                <p className="text-[11px] text-slate-400">Butona basıp konuşursunuz. Gürültülü ortamda alkış yerine tercih edilir.</p>
              </div>
            </div>
            <Toggle enabled={!!aiEmp?.push_to_talk_enabled} onChange={(v) => updateAiEmp('push_to_talk_enabled', v)} />
          </div>
        </div>

        {/* Bildirim tercihleri */}
        <div>
          <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Sesli Bildirimler</label>
          <div className="space-y-1.5">
            {([
              ['order_voice', 'Sipariş', 'Yeni sipariş geldiğinde', ShoppingBag, 'from-blue-500 to-cyan-600'],
              ['request_voice', 'Talep', 'Müşteri talep/istek iletirse', MessageSquare, 'from-violet-500 to-purple-600'],
              ['complaint_voice', 'Şikâyet', 'Şikâyet kaydı oluşursa', AlertTriangle, 'from-rose-500 to-red-600'],
              ['subscription_voice', 'Abonelik', 'Sipariş hakkı eşiğe düşünce', TrendingUp, 'from-amber-500 to-orange-600'],
              ['stock_voice', 'Stok', 'Stok uyarısı', Package, 'from-teal-500 to-emerald-600'],
            ] as [string, string, string, any, string][]).map(([key, label, desc, Icon, grad]) => {
              const prefs = aiEmp?.notification_preferences || {};
              const on = prefs[key] !== false;
              return (
                <div key={key} onClick={() => updateAiEmp('notification_preferences', { ...prefs, [key]: !on })}
                  className={`flex items-center justify-between p-2.5 rounded-xl border transition-all cursor-pointer ${on ? 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 shadow-sm' : 'bg-slate-50 dark:bg-slate-700/20 border-slate-200 dark:border-slate-700 opacity-70'}`}>
                  <div className="flex items-center gap-2.5">
                    <span className={`w-8 h-8 rounded-lg bg-gradient-to-br ${grad} flex items-center justify-center shrink-0 shadow-sm`}><Icon size={15} className="text-white" /></span>
                    <div>
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{label}</p>
                      <p className="text-[11px] text-slate-400">{desc}</p>
                    </div>
                  </div>
                  <Toggle enabled={on} onChange={() => updateAiEmp('notification_preferences', { ...prefs, [key]: !on })} />
                </div>
              );
            })}
          </div>
        </div>

        {/* Bütçe + sessiz saatler */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Günlük Konuşma Bütçesi (dk)</label>
            <input type="number" min={0} value={Number(aiEmp?.daily_realtime_budget_min ?? 20)} onChange={(e) => updateAiEmp('daily_realtime_budget_min', Number(e.target.value))}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white" />
          </div>
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Sessiz Saat Başlangıcı</label>
            <input value={String(aiEmp?.quiet_hours_start || '')} onChange={(e) => updateAiEmp('quiet_hours_start', e.target.value || null)} placeholder="20:00"
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white" />
          </div>
          <div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200 block mb-1.5">Sessiz Saat Bitişi</label>
            <input value={String(aiEmp?.quiet_hours_end || '')} onChange={(e) => updateAiEmp('quiet_hours_end', e.target.value || null)} placeholder="08:00"
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white" />
          </div>
        </div>

        {/* Sesli test */}
        <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-700/30 rounded-xl border border-slate-100 dark:border-slate-700">
          <div>
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">AI Çalışanımı Test Et</p>
            <p className="text-[11px] text-slate-400">{aiEmpTest === 'error' ? 'Ses oluşturulamadı — sayfada bir yere tıklayıp tekrar deneyin.' : 'Seçtiğiniz ses ile kısa bir örnek seslendirilir (AI Çalışanım kapalı olsa da çalışır).'}</p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={testAiEmp} disabled={aiEmpTest === 'loading'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-800 dark:bg-slate-600 dark:hover:bg-slate-500 text-white text-[11px] font-semibold transition-all disabled:opacity-50">
              <Mic size={13} /> {aiEmpTest === 'loading' ? 'Seslendiriliyor...' : aiEmpTest === 'playing' ? 'Çalıyor...' : 'Test Et'}
            </button>
            <button onClick={testAiEmpNotification} disabled={aiEmpNotifyTest === 'loading'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold transition-all disabled:opacity-50">
              <Bell size={13} /> {aiEmpNotifyTest === 'loading' ? 'Gönderiliyor...' : aiEmpNotifyTest === 'ok' ? 'Bildirim Gönderildi' : aiEmpNotifyTest === 'error' ? 'Tekrar Dene' : 'Sesli Bildirim Testi'}
            </button>
          </div>
        </div>
      </div>
      ) : null}

      {/* 1. Sipariş AI Ayarları */}
      {activeTab === "all" || activeTab === "ai" ? (<>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 p-5 space-y-4 shadow-sm">
        <SectionHeader icon={Brain} gradient="from-violet-500 to-purple-600" title="Sipariş AI Ayarları" />
        <p className="text-[11px] text-slate-400">Sipariş alan AI'nın konuşma tarzı ve sesi. (Esnaf asistanı "AI Çalışanım" ayarları yukarıdadır.)</p>
        <OptionGroup label="Konuşma Tarzı" color="violet" options={ORDER_AI_CATEGORIES} selectedKey={orderAiCategory} onSelect={setOrderAiCategory} />
        <OptionGroup label="Ses" color="blue" options={ORDER_AI_VOICES[orderAiCategory] || ORDER_AI_VOICES.samimi} selectedKey={String(settings.order_ai_voice ?? '')} onSelect={(v) => saveAndKeep('order_ai_voice', v)} />
        <div className="border border-slate-200 dark:border-slate-700 rounded-xl p-4 space-y-3 bg-slate-50/50 dark:bg-slate-700/20">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">Karşılama & KVKK</p>
          <div>
            <label className="text-xs font-medium text-gray-500 dark:text-slate-400 block mb-1">AI Asistan Adı</label>
            <input value={String(settings.ai_assistant_name ?? 'Bilge')}
              onChange={(e) => update('ai_assistant_name', e.target.value)}
              onBlur={(e) => saveAndKeep('ai_assistant_name', e.target.value)}
              placeholder="Örn: Bilge"
              className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white" />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-500 dark:text-slate-400 block mb-1">Ürün / Meslek Adı</label>
            <input value={String(settings.greeting_product ?? '')}
              onChange={(e) => update('greeting_product', e.target.value)}
              onBlur={(e) => saveAndKeep('greeting_product', e.target.value)}
              placeholder="Örn: sucuk / lokum"
              className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white" />
            <p className="text-[10px] text-slate-400 mt-1">Karşılamada &quot;{'{firma}'} {'{urun}'}larına hoş geldiniz&quot; için kullanılır.</p>
          </div>
          <div>
            <label className="text-xs font-medium text-gray-500 dark:text-slate-400 block mb-1">KVKK Aydınlatma Linki <span className="text-slate-400 font-normal">(opsiyonel)</span></label>
            <input value={String(settings.kvkk_url ?? '')}
              onChange={(e) => update('kvkk_url', e.target.value)}
              onBlur={(e) => saveAndKeep('kvkk_url', e.target.value)}
              placeholder="https://firma.com/kvkk"
              className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white" />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-500 dark:text-slate-400 block mb-1">Aydınlatma Metni <span className="text-slate-400 font-normal">(IVR'de "2"ye basınca dinlenir)</span></label>
            <textarea value={String(settings.kvkk_disclosure_text ?? '')}
              onChange={(e) => update('kvkk_disclosure_text', e.target.value)}
              onBlur={(e) => saveAndKeep('kvkk_disclosure_text', e.target.value)}
              rows={4}
              placeholder="Kişisel verilerinizin işlenmesine ilişkin aydınlatma metni..."
              className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white resize-y" />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-500 dark:text-slate-400 block mb-1">Karşılama Metni <span className="text-slate-400 font-normal">(değişkenler: firma, asistan, kvkk_link)</span></label>
            <textarea value={String(settings.greeting_template ?? '')}
              onChange={(e) => update('greeting_template', e.target.value)}
              onBlur={(e) => saveAndKeep('greeting_template', e.target.value)}
              rows={4}
              placeholder="Gastronomi şehri Afyonkarahisar'dan sevgiler saygılar, firma; ben yapay zeka asistanı asistan. KVKK kapsamında görüşmelerimiz kaydedilmektedir; aydınlatma metnine kvkk_link adresinden ulaşabilirsiniz. Size nasıl yardımcı olabilirim?"
              className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white resize-y" />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-500 dark:text-slate-400 block mb-1">AI Saklama Talimatı</label>
            <textarea value={String(settings.storage_instructions ?? '')}
              onChange={(e) => update('storage_instructions', e.target.value)}
              onBlur={(e) => saveAndKeep('storage_instructions', e.target.value)}
              rows={4}
              placeholder="Ürünler taşıma sırasında vakumlu olabilir. Evinize ulaştığında vakumdan çıkarıp ihtiyacınız olan kısmı buzdolabında, kalan kısmı derin dondurucuda saklayın."
              className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white resize-y" />
            <p className="text-[10px] text-slate-400 mt-1">Ürün bazlı saklama notu yoksa bu talimat kullanılır. AI yalnızca müşteri sorduğunda söyler; sipariş sonrası mesaja otomatik eklemez.</p>
          </div>
        </div>
        <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-700/30 rounded-xl border border-slate-100 dark:border-slate-700">
          <div>
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Sipariş AI Test Et</p>
            <p className="text-[11px] text-slate-400">{orderAiTest === 'error' ? 'Ses oluşturulamadı — sayfada bir yere tıklayıp tekrar deneyin.' : 'Seçtiğiniz sesle kısa bir canlı örnek oynatılır.'}</p>
          </div>
          <button onClick={testOrderAi} disabled={orderAiTest === 'loading'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-800 dark:bg-slate-600 dark:hover:bg-slate-500 text-white text-[11px] font-semibold transition-all disabled:opacity-50">
            <Mic size={13} /> {orderAiTest === 'loading' ? 'Bağlanıyor...' : orderAiTest === 'playing' ? 'Çalıyor...' : 'Test Et'}
          </button>
        </div>
      </div>
      </>):null}


      {/* 2. Çalışma Saatleri */}
      {activeTab === "all" || activeTab === "hours" ? (<>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 p-5 space-y-4 shadow-sm">
        <SectionHeader icon={Clock} gradient="from-sky-500 to-blue-600" title="Çalışma Saatleri" />

        <Row label="Çalışma Saati Kontrolü" desc="Kapalıyken AI 7/24 sipariş alır, çalışma saatleri sadece bilgi amaçlıdır">
          <Toggle enabled={!!settings.business_hours_enabled} onChange={(v) => saveAndKeep('business_hours_enabled', v)} />
        </Row>

        {!!settings.business_hours_enabled && (
          <>
            <div className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
              <div className="grid grid-cols-[1fr_60px_70px_80px] gap-2 px-4 py-2 bg-slate-50 dark:bg-slate-900 text-[11px] font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wide">
                <span>Gün</span>
                <span className="text-center">Açık</span>
                <span>Açılış</span>
                <span>Kapanış</span>
              </div>
              {DAYS.map((day) => {
                const d = days[day.key] || { ...defaultDay };
                return (
                  <div key={day.key} className="grid grid-cols-[1fr_60px_70px_80px] gap-2 px-4 py-2.5 border-t border-slate-100 dark:border-slate-700/50 items-center hover:bg-slate-50/50 dark:hover:bg-slate-700/20 transition-colors">
                    <span className="text-sm font-medium text-gray-700 dark:text-slate-300">{day.label}</span>
                    <div className="flex justify-center">
                      <Toggle
                        enabled={d.open}
                        onChange={(v) => {
                          const next = { ...days, [day.key]: { ...d, open: v } };
                          setDays(next);
                          update('business_hours_data', next);
                        }}
                      />
                    </div>
                    <input
                      type="time"
                      value={d.start}
                      onChange={(e) => {
                        const next = { ...days, [day.key]: { ...d, start: e.target.value } };
                        setDays(next);
                        update('business_hours_data', next);
                      }}
                      disabled={!d.open}
                      className="px-2 py-1 border border-gray-200 dark:border-slate-600 rounded text-xs bg-white dark:bg-slate-900 text-gray-900 dark:text-white disabled:opacity-40"
                    />
                    <input
                      type="time"
                      value={d.end}
                      onChange={(e) => {
                        const next = { ...days, [day.key]: { ...d, end: e.target.value } };
                        setDays(next);
                        update('business_hours_data', next);
                      }}
                      disabled={!d.open}
                      className="px-2 py-1 border border-gray-200 dark:border-slate-600 rounded text-xs bg-white dark:bg-slate-900 text-gray-900 dark:text-white disabled:opacity-40"
                    />
                  </div>
                );
              })}
            </div>

            <div>
              <label className="text-xs font-medium text-gray-500 dark:text-slate-400 block mb-1.5">Mesai Dışı AI Davranışı</label>
              <select
                value={String(settings.after_hours_behavior || 'hold_order')}
                onChange={(e) => saveAndKeep('after_hours_behavior', e.target.value)}
                className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white"
              >
                <option value="hold_order">Siparişi al, mesai başlangıcında işleneceğini belirt</option>
                <option value="reject_order">Şu an kapalı olduğumuzu belirt ve sipariş alma</option>
              </select>
            </div>
          </>
        )}
      </div>
      </>):null}

      {/* 3. Bildirim Ayarları */}
      {activeTab === "all" || activeTab === "ai" ? (<>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 p-5 space-y-4 shadow-sm">
        <SectionHeader icon={Bell} gradient="from-amber-400 to-orange-500" title="Bildirimler" />

        <Row label="WhatsApp Grubu" desc="Yeni siparişleri WhatsApp grubuna bildir">
          <Toggle enabled={!!settings.whatsapp_group_enabled} onChange={(v) => saveAndKeep('whatsapp_group_enabled', v)} />
        </Row>
        {!!settings.whatsapp_group_enabled && (
          <div className="pl-2 border-l-2 border-indigo-200 dark:border-indigo-800">
            <div className="flex items-center gap-2">
              <input
                value={String(settings.whatsapp_group_id || '')}
                onChange={(e) => saveAndKeep('whatsapp_group_id', e.target.value)}
                placeholder="WhatsApp Grup ID / Davet Linki"
                className="flex-1 px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none"
              />
              <button onClick={() => saveAndKeep('whatsapp_group_id', '')} disabled={!String(settings.whatsapp_group_id || '')} className={`p-1.5 rounded-lg transition-colors ${String(settings.whatsapp_group_id || '') ? 'text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20' : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'}`} title="Temizle">
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        <Row label="Yazıcı Sesli Uyarı (Bip)" desc="Fiş yazdırıldığında sesli bip sesi">
          <Toggle enabled={settings.printer_beep_enabled !== false} onChange={(v) => saveAndKeep('printer_beep_enabled', v)} />
        </Row>

        <Row label="Sesli / Pop-up Web Bildirimi" desc="Panel açıkken yeni sipariş geldiğinde tarayıcı bildirimi">
          <Toggle enabled={settings.web_notifications_enabled !== false} onChange={(v) => saveAndKeep('web_notifications_enabled', v)} />
        </Row>

        <Row label="Görüşme Özeti SMS" desc="Telefon görüşmesi bittiğinde özeti esnafa SMS olarak gönder">
          <Toggle enabled={settings.call_summary_sms_enabled !== false} onChange={(v) => saveAndKeep('call_summary_sms_enabled', v)} />
        </Row>

        <div className="space-y-1">
          <label className="text-xs text-gray-500 dark:text-slate-400">Ödeme Hatırlatma Süresi (dk)</label>
          <div className="flex items-center gap-2">
            <input
              type="number" min="5" max="120"
              value={Number(settings.payment_reminder_minutes) || 20}
              onChange={(e) => saveAndKeep('payment_reminder_minutes', Number(e.target.value))}
              className="px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-24"
            />
            <span className="text-xs text-gray-400">Ödeme yapılmazsa {Number(settings.payment_reminder_minutes) || 20} dk sonra müşteriye WhatsApp + SMS hatırlatması gönderilir</span>
          </div>
        </div>
      </div>
      </>):null}

      {/* 4. Ödeme Yöntemleri */}
      {activeTab === "all" || activeTab === "payment" ? (<>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 p-5 space-y-4 shadow-sm">
        <SectionHeader icon={CreditCard} gradient="from-emerald-500 to-green-600" title="Ödeme Yöntemleri" />

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1">
            <span className="text-sm text-gray-700 dark:text-slate-300">Kapıda Nakit Ödeme</span>
            <Toggle enabled={settings.cash_on_delivery_enabled !== false} onChange={(v) => saveAndKeep('cash_on_delivery_enabled', v)} />
          </div>
          <div className="space-y-1">
            <span className="text-sm text-gray-700 dark:text-slate-300">Kapıda Kredi Kartı</span>
            <Toggle enabled={!!settings.card_on_delivery_enabled} onChange={(v) => saveAndKeep('card_on_delivery_enabled', v)} />
          </div>
        </div>

        <Row label="IBAN Havale / EFT">
          <Toggle enabled={!!settings.iban_enabled} onChange={(v) => saveAndKeep('iban_enabled', v)} />
        </Row>
        {!!settings.iban_enabled && (
          <div className="pl-2 border-l-2 border-indigo-200 dark:border-indigo-800 space-y-2">
            <input
              value={String(settings.bank_name || '')}
              onChange={(e) => update('bank_name', e.target.value)}
              placeholder="Banka Adı (örn: Ziraat Bankası)"
              className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none"
            />
            <input
              value={String(settings.recipient_name || '')}
              onChange={(e) => update('recipient_name', e.target.value)}
              placeholder="Alıcı Ad Soyad / Ünvan (örn: XYZ Gıda A.Ş.)"
              className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none"
            />
            <input
              value={String(settings.iban_number || '')}
              onChange={(e) => update('iban_number', e.target.value)}
              placeholder="IBAN Numarası (TR...)"
              className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none"
            />
          </div>
        )}

        <Row label="Minimum Sipariş Limiti (TL)" desc="Bu tutarın altındaki siparişlerde AI müşteriyi nazikçe uyarır">
          <input
            type="number"
            value={String(settings.min_order_amount || 0)}
            onChange={(e) => update('min_order_amount', Number(e.target.value))}
            placeholder="0"
            className="w-28 px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none"
          />
        </Row>
      </div>
      </>):null}

      {/* 5. Teslimat Bölgeleri */}
      {activeTab === "all" || activeTab === "hours" ? (<>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 p-5 space-y-4 shadow-sm">
        <SectionHeader icon={MapPin} gradient="from-teal-500 to-cyan-600" title="Teslimat Bölgeleri & Ülke Yönetimi" />

        <div>
          <label className="text-sm font-medium text-gray-700 dark:text-slate-300 block mb-2">Gönderim Yapılmayan Bölgeler</label>
          <CrudList
            items={excludedRegions}
            inputValue={regionInput}
            onInputChange={setRegionInput}
            onAdd={() => addItem(excludedRegions, setExcludedRegions, regionInput, setRegionInput, 'excluded_regions')}
            onRemove={(i) => removeItem(excludedRegions, setExcludedRegions, i, 'excluded_regions')}
            placeholder="İl / İlçe (örn: Adalar / İstanbul)"
            addLabel="Ekle"
          />
        </div>

        <div className="border-t border-slate-100 dark:border-slate-700 pt-4">
          <Row label="Yurtdışı Gönderim Yapılıyor mu?">
            <Toggle enabled={!!settings.international_shipping_enabled} onChange={(v) => saveAndKeep('international_shipping_enabled', v)} />
          </Row>
          {!!settings.international_shipping_enabled && (
            <div className="mt-3 pl-2 border-l-2 border-indigo-200 dark:border-indigo-800">
              <label className="text-sm font-medium text-gray-700 dark:text-slate-300 block mb-2">Gönderim Yapılan Ülkeler</label>
              <CrudList
                items={shippingCountries}
                inputValue={countryInput}
                onInputChange={setCountryInput}
                onAdd={() => addItem(shippingCountries, setShippingCountries, countryInput, setCountryInput, 'shipping_countries')}
                onRemove={(i) => removeItem(shippingCountries, setShippingCountries, i, 'shipping_countries')}
                placeholder="Ülke adı (örn: Almanya)"
                addLabel="Ekle"
              />
            </div>
          )}
        </div>
      </div>
      </>):null}

      {/* 6. Sipariş & Kargo Süreçleri */}
      {activeTab === "all" || activeTab === "hours" ? (<>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 p-5 space-y-4 shadow-sm">
        <SectionHeader icon={Truck} gradient="from-indigo-500 to-blue-600" title="Sipariş & Kargo Süreçleri" />

        <div>
          <label className="text-sm font-medium text-gray-700 dark:text-slate-300 block mb-1.5">Şehir İçi Teslimat Süresi</label>
          <input
            value={String(settings.city_delivery_time || '')}
            onChange={(e) => update('city_delivery_time', e.target.value)}
            placeholder="Şehir içi kurye ile 2-3 saat içinde teslim edilir"
            className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none"
          />
        </div>

        <div>
          <label className="text-sm font-medium text-gray-700 dark:text-slate-300 block mb-1.5">Şehir Dışı Kargo Hazırlık Süresi</label>
          <input
            value={String(settings.intercity_cargo_time || '')}
            onChange={(e) => update('intercity_cargo_time', e.target.value)}
            placeholder="Siparişler 1-2 iş günü içinde kargoya verilir"
            className="w-full px-3 py-2 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none"
          />
        </div>

        <div>
          <label className="text-sm font-medium text-gray-700 dark:text-slate-300 block mb-2">Özel Kargo / Teslimat Kuralları</label>
          <div className="space-y-2">
            <div className="flex gap-2">
              <input
                value={ruleInput}
                onChange={(e) => setRuleInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const trimmed = ruleInput.trim();
                    if (trimmed && !deliveryRules.includes(trimmed)) {
                      const next = [...deliveryRules, trimmed];
                      setDeliveryRules(next); setRuleInput('');
                      saveAndKeep('delivery_rules', next);
                    }
                  }
                }}
                placeholder="Hafta sonu verilen şehir dışı siparişler Pazartesi kargoya verilir"
                className="flex-1 px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none"
              />
              <button
                onClick={() => {
                  const trimmed = ruleInput.trim();
                  if (trimmed && !deliveryRules.includes(trimmed)) {
                    const next = [...deliveryRules, trimmed];
                    setDeliveryRules(next); setRuleInput('');
                    saveAndKeep('delivery_rules', next);
                  }
                }}
                className="px-3 py-1.5 bg-indigo-50 dark:bg-indigo-900/20 text-indigo-600 dark:text-indigo-400 rounded-lg text-xs font-medium hover:bg-indigo-100 dark:hover:bg-indigo-900/40 flex items-center gap-1">
                <Plus className="w-3.5 h-3.5" /> Ekle
              </button>
            </div>
            {deliveryRules.length > 0 && (
        <div className="space-y-1">
                {deliveryRules.map((item, i) => (
                  <div key={i} className="flex items-center justify-between px-3 py-1.5 bg-slate-50 dark:bg-slate-800 rounded-lg text-sm text-gray-700 dark:text-slate-300 group">
                    <span>{item}</span>
                    <button
                      onClick={() => {
                        const next = deliveryRules.filter((_, idx) => idx !== i);
                        setDeliveryRules(next);
                        saveAndKeep('delivery_rules', next);
                      }}
                      className="text-gray-300 dark:text-slate-600 hover:text-red-500 transition-colors">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      </>):null}

      {/* 7. Kargo Ayarları */}
      {activeTab === "all" || activeTab === "payment" ? (<>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm p-5">
        <SectionHeader icon={Package} gradient="from-amber-500 to-orange-600" title="Kargo Ayarları" />

        <div className="space-y-4">
          {/* Ücretsiz Kargo */}
          <div className="space-y-3 p-3 bg-slate-50 dark:bg-slate-900 rounded-lg">
            <Row label="Ücretsiz Kargo" desc="Belirli şartlar üzeri siparişlerde kargo ücreti alınmaz">
              <Toggle enabled={!!settings?.cargo_free_enabled} onChange={(v) => saveAndKeep('cargo_free_enabled', v)} />
            </Row>
            {!!settings?.cargo_free_enabled && (
              <div className="space-y-2">
                <div>
                  <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Eşik Türü</label>
                  <select
                    value={String(settings?.cargo_free_type || 'amount')}
                    onChange={(e) => saveAndKeep('cargo_free_type', e.target.value)}
                    className="px-2 py-1.5 border border-gray-200 dark:border-slate-600 rounded text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white">
                    <option value="amount">Tutar (TL)</option>
                    <option value="weight">Ağırlık (KG)</option>
                    <option value="quantity">Adet / Koli / Palet</option>
                  </select>
                </div>

                {String(settings?.cargo_free_type || 'amount') === 'amount' && (
                  <div>
                    <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Ücretsiz kargo eşik tutarı (TL)</label>
                    <input
                      type="number"
                      value={Number(settings?.cargo_free_threshold) || 0}
                      onChange={(e) => saveAndKeep('cargo_free_threshold', Number(e.target.value))}
                      className="px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-40"
                      placeholder="örn: 500"
                    />
                    <span className="text-xs text-gray-400 ml-2">{Number(settings?.cargo_free_threshold) || 500} TL ve üzeri ücretsiz</span>
                  </div>
                )}

                {String(settings?.cargo_free_type || 'amount') === 'weight' && (
                  <div>
                    <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Ücretsiz kargo ağırlık eşiği (KG)</label>
                    <input
                      type="number"
                      value={Number(settings?.cargo_free_weight) || 0}
                      onChange={(e) => saveAndKeep('cargo_free_weight', Number(e.target.value))}
                      className="px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-40"
                      placeholder="örn: 10"
                    />
                    <span className="text-xs text-gray-400 ml-2">{Number(settings?.cargo_free_weight) || 10} KG ve üzeri ücretsiz</span>
                  </div>
                )}

                {String(settings?.cargo_free_type || 'amount') === 'quantity' && (
                  <div>
                    <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Ücretsiz kargo adet eşiği (Koli/Palet/Adet)</label>
                    <input
                      type="number"
                      value={Number(settings?.cargo_free_quantity) || 0}
                      onChange={(e) => saveAndKeep('cargo_free_quantity', Number(e.target.value))}
                      className="px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-40"
                      placeholder="örn: 5"
                    />
                    <span className="text-xs text-gray-400 ml-2">{Number(settings?.cargo_free_quantity) || 5} adet/koli/palet ve üzeri ücretsiz</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Kapıda Ödeme */}
          <div className="space-y-3 p-3 bg-slate-50 dark:bg-slate-900 rounded-lg">
            <Row label="Kapıda Ödeme" desc="Kargo ile kapıda nakit veya kart tahsilatı">
              <Toggle enabled={!!settings?.cargo_cod_enabled} onChange={(v) => saveAndKeep('cargo_cod_enabled', v)} />
            </Row>
            {!!settings?.cargo_cod_enabled && (
              <div>
                <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Kapıda ödeme ek ücreti (TL)</label>
                <input
                  type="number"
                  value={Number(settings?.cargo_cod_fee) || 0}
                  onChange={(e) => saveAndKeep('cargo_cod_fee', Number(e.target.value))}
                  className="px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-40"
                  placeholder="örn: 10"
                />
                <span className="text-xs text-gray-400 ml-2">Kapıda ödemede müşteriden +{Number(settings?.cargo_cod_fee) || 10} TL alınır</span>
              </div>
            )}
          </div>

          {/* Varsayılan Kargo Ücreti */}
          <div className="p-3 bg-slate-50 dark:bg-slate-900 rounded-lg">
            <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Varsayılan kargo ücreti (TL)</label>
            <input
              type="number"
              value={Number(settings?.cargo_default_price) || 0}
              onChange={(e) => saveAndKeep('cargo_default_price', Number(e.target.value))}
              className="px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-40"
              placeholder="örn: 60"
            />
            <span className="text-xs text-gray-400 ml-2">Hiçbir kargo firması seçili değilse bu ücret kullanılır</span>
          </div>

          {/* Kargo Firmaları */}
          <div className="p-3 bg-slate-50 dark:bg-slate-900 rounded-lg space-y-3">
            <div className="flex items-start gap-2 mb-2 p-2 bg-indigo-50 dark:bg-indigo-900/20 rounded-lg border border-indigo-100 dark:border-indigo-900/30">
              <Info size={14} className="text-indigo-500 shrink-0 mt-0.5" />
              <p className="text-[11px] text-indigo-600 dark:text-indigo-400 font-semibold">Aktif ettiğiniz kargo firmaları ve ücretler AI tarafından müşteriye iletilir. Sipariş detayında manuel takip kodu girmenizi sağlar.</p>
            </div>
            <label className="text-sm font-medium text-gray-700 dark:text-slate-200">Kargo Firmaları</label>
            {[
              { key: 'yurtici', label: 'Yurtiçi Kargo' },
              { key: 'mng', label: 'MNG Kargo' },
              { key: 'aras', label: 'Aras Kargo' },
              { key: 'surat', label: 'Sürat Kargo' },
              { key: 'ptt', label: 'PTT Kargo' },
              { key: 'trendyol', label: 'Trendyol Express' },
              { key: 'dhl', label: 'DHL Express' },
            ].map((firm) => (
              <div key={firm.key} className={`flex items-center gap-3 ${settings?.[`${firm.key}_enabled`] ? '' : 'opacity-50'}`}>
                <span className="text-sm text-gray-600 dark:text-slate-300 w-32">{firm.label}</span>
                <Toggle enabled={!!settings?.[`${firm.key}_enabled`]} onChange={(v) => saveAndKeep(`${firm.key}_enabled`, v)} />
                {!!settings?.[`${firm.key}_enabled`] && (<>
                  <input type="number" value={Number(settings?.[`${firm.key}_price`]) || 0}
                    onChange={(e) => saveAndKeep(`${firm.key}_price`, Number(e.target.value))}
                    className="px-2 py-1 border border-gray-200 dark:border-slate-600 rounded text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-24" placeholder="Ücret" />
                  <span className="text-xs text-gray-400">TL</span>
                </>)}
              </div>
            ))}
          </div>
        </div>
      </div>
      </>):null}

      {/* 8. Fatura & Vergi Ayarları */}
      {activeTab === "all" || activeTab === "invoice" ? (<>

      <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm p-5">
        <SectionHeader icon={CreditCard} gradient="from-rose-500 to-pink-600" title="Fatura & Vergi Ayarları" />

        {/* Status Card */}
        <div className="mb-4 p-3 bg-slate-50 dark:bg-slate-900 rounded-lg grid grid-cols-3 gap-3 text-center text-xs">
          <div>
            <div className={`w-3 h-3 rounded-full mx-auto mb-1 ${settings?.invoice_enabled ? 'bg-emerald-500' : 'bg-slate-300'}`} />
            <div className="text-gray-500">e-Belge</div>
            <div className={`font-semibold ${settings?.invoice_enabled ? 'text-emerald-600' : 'text-slate-400'}`}>{settings?.invoice_enabled ? 'Aktif' : 'Pasif'}</div>
          </div>
          <div>
            <div className="w-3 h-3 rounded-full mx-auto mb-1 bg-slate-300" />
            <div className="text-gray-500">Entegratör</div>
            <div className="font-semibold text-slate-400">Bağlı Değil</div>
          </div>
          <div>
            <div className="w-3 h-3 rounded-full mx-auto mb-1 bg-slate-300" />
            <div className="text-gray-500">Ortam</div>
            <div className="font-semibold text-slate-400">—</div>
          </div>
        </div>

        {/* Main Toggle */}
        <div className="space-y-4">
          <div className="p-3 bg-slate-50 dark:bg-slate-900 rounded-lg">
            <Row label="e-Fatura / e-Arşiv Entegrasyonu" desc="Aktif edildiğinde vergi kuralları ve fatura bilgisi toplama özellikleri açılır">
              <Toggle enabled={!!settings?.invoice_enabled} onChange={(v) => saveAndKeep('invoice_enabled', v)} />
            </Row>
          </div>

          {!!settings?.invoice_enabled && (
            <div className="space-y-4">
              {/* Vergi Kuralları */}
              <div className="p-3 bg-slate-50 dark:bg-slate-900 rounded-lg space-y-3">
                <label className="text-sm font-medium text-gray-700 dark:text-slate-200">Vergi Kuralları</label>

                <div>
                  <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Zorunlu Fatura Limiti (TL)</label>
                  <input
                    type="number"
                    value={Number(settings?.invoice_limit) || 12000}
                    onChange={(e) => saveAndKeep('invoice_limit', Number(e.target.value))}
                    className="px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-44"
                  />
                  <span className="text-xs text-gray-400 ml-2">{Number(settings?.invoice_limit || 12000).toLocaleString('tr-TR')} TL üzeri siparişlerde fatura zorunlu</span>
                </div>

                <Row label="Limit Aşımında Otomatik e-Arşiv Taslağı" desc="Limit aşıldığında siparişe otomatik fatura bayrağı eklenir">
                  <Toggle enabled={!!settings?.invoice_limit_auto} onChange={(v) => saveAndKeep('invoice_limit_auto', v)} />
                </Row>

                <Row label="Uzaktan/Kargo Satışlarda Otomatik e-Arşiv" desc="Kargo ile gönderilen tüm siparişlere fatura zorunluluğu">
                  <Toggle enabled={!!settings?.invoice_remote_auto} onChange={(v) => saveAndKeep('invoice_remote_auto', v)} />
                </Row>

                <div>
                  <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Varsayılan KDV Oranı (%)</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min="0" max="100" step="0.5"
                      value={Number(settings?.invoice_default_vat) || 20}
                      onChange={(e) => saveAndKeep('invoice_default_vat', Number(e.target.value))}
                      className="px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-28"
                    />
                    <div className="flex gap-1">
                      {[1, 8, 10, 18, 20].map((rate) => (
                        <button
                          key={rate}
                          onClick={() => saveAndKeep('invoice_default_vat', rate)}
                          className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                            Number(settings?.invoice_default_vat || 20) === rate
                              ? 'bg-indigo-100 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400'
                              : 'bg-white dark:bg-slate-800 text-gray-500 dark:text-slate-400 border border-gray-200 dark:border-slate-600 hover:bg-slate-50'
                          }`}>
                          %{rate}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Fatura Alt Bilgisi / Not</label>
                  <textarea
                    value={String(settings?.invoice_footer_note || '')}
                    onChange={(e) => saveAndKeep('invoice_footer_note', e.target.value)}
                    placeholder='İnternet satışı teslimat belgesidir. Afyon Vergi Dairesi VKN 1234567890'
                    className="w-full px-3 py-1.5 border border-gray-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white focus:border-indigo-400 outline-none resize-none"
                    rows={2}
                  />
                </div>
              </div>

              {/* Kimlik Bilgisi Politikası */}
              <div className="p-3 bg-slate-50 dark:bg-slate-900 rounded-lg space-y-3">
                <label className="text-sm font-medium text-gray-700 dark:text-slate-200">Kimlik Bilgisi Politikası</label>

                <div>
                  <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">Bireysel Müşteri TCKN Politikası</label>
                  <select
                    value={String(settings?.invoice_tc_policy || 'optional')}
                    onChange={(e) => saveAndKeep('invoice_tc_policy', e.target.value)}
                    className="px-2 py-1.5 border border-gray-200 dark:border-slate-600 rounded text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-full">
                    <option value="optional">Opsiyonel — Müşteri verirse kaydet, vermezse Nihai Tüketici olarak işle</option>
                    <option value="required">Zorunlu — AI sipariş alırken TCKN istemek zorundadır</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs text-gray-500 dark:text-slate-400 block mb-1">AI Fatura Davranışı</label>
                  <select
                    value={String(settings?.invoice_ai_behavior || 'end')}
                    onChange={(e) => saveAndKeep('invoice_ai_behavior', e.target.value)}
                    className="px-2 py-1.5 border border-gray-200 dark:border-slate-600 rounded text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-white w-full">
                    <option value="never">Hiç sorma — Fatura sürecine AI karışmaz</option>
                    <option value="on_request">Sadece müşteri kurumsal/fatura talep ederse sor</option>
                    <option value="end">Sipariş sonunda sor — Veda aşamasında fatura bilgisi topla</option>
                    <option value="required_only">Sadece gerekiyorsa sor — Limit aşıldıysa veya uzaktan satışsa sor</option>
                    <option value="always">Her siparişte sor — Sipariş başında fatura bilgisi topla</option>
                  </select>
                </div>

                <Row label="Kurumsal Müşteri Zorunlu Alanları" desc="Şirket siparişlerinde Vergi No, Vergi Dairesi ve Unvan zorunlu olarak toplanır">
                  <Toggle enabled={!!settings?.invoice_company_required} onChange={(v) => saveAndKeep('invoice_company_required', v)} />
                </Row>
              </div>
            </div>
          )}
        </div>
      </div>
      </>):null}

      {/* TAB: İşletme Kimliği */}
      {activeTab === 'identity' && (
        <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm p-5 space-y-5">
          <SectionHeader icon={Shield} gradient="from-indigo-500 to-violet-600" title="İşletme Kimliği" />

          {/* Alert Banner */}
          <div className="flex items-start gap-2.5 bg-blue-50/80 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-xl p-3.5">
            <ShieldCheck size={16} className="shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
            <p className="text-xs text-blue-800 dark:text-blue-200 leading-relaxed">Bu bilgiler kurulum sırasında kaydedilmiştir. Değişiklik yapmak için destek ekibiyle iletişime geçin.</p>
          </div>

          {/* Profile Header Card */}
          <div className="flex items-center gap-4 p-4 bg-gradient-to-r from-slate-50 to-indigo-50/50 dark:from-slate-800 dark:to-indigo-950/30 rounded-xl border border-slate-100 dark:border-slate-700">
            <div className="w-20 h-20 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-600 flex items-center justify-center bg-white dark:bg-slate-900 overflow-hidden shrink-0">
              {logoPreview ? (
                <img src={logoPreview} alt="Logo" className="w-full h-full object-contain" />
              ) : (
                <div className="text-center text-slate-400"><Building2 size={24} className="mx-auto mb-0.5" /><span className="text-[9px]">Logo</span></div>
              )}
            </div>
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white truncate">{String(settings?.company_name || 'İşletme')}</h3>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-800/40 text-xs font-medium rounded-full">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> Aktif İşletme
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">Kurulum Rehberinden Aktarıldı</p>
              <div className="flex items-center gap-2">
                <input ref={logoInputRef} type="file" accept="image/png,image/jpeg" onChange={handleLogoUpload} className="hidden" />
                <button onClick={() => logoInputRef.current?.click()} disabled={logoUploading} className="inline-flex items-center gap-1.5 px-3 py-1 bg-white dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-lg text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-600 transition-colors disabled:opacity-50">
                  <Upload size={12} /> {logoUploading ? 'Yükleniyor...' : 'Logo Yükle'}
                </button>
                {logoSuccess && <p className="text-[10px] text-emerald-500">Yüklendi</p>}
              </div>
            </div>
          </div>

          {/* Info Grid — Icon Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              { label: 'Firma Adı', value: String(settings?.company_name || '-'), icon: Building2, gradient: 'from-blue-500 to-cyan-500' },
              { label: 'Yetkili Ad Soyad', value: String(settings?.owner_name || '-'), icon: User, gradient: 'from-indigo-500 to-blue-500' },
              { label: 'Sektör', value: String(settings?.sector === 'sucuk' ? 'Sucuk & Et' : settings?.sector === 'lokum' ? 'Lokum & Şekerleme' : settings?.sector === 'bukme' ? 'Bükme & Fırın' : settings?.sector === 'yumurta' ? 'Yumurta' : settings?.sector ? 'Genel Ticaret' : '-'), icon: Briefcase, gradient: 'from-amber-500 to-orange-500' },
              { label: 'Şehir', value: String(settings?.city || '-'), icon: MapPin, gradient: 'from-rose-500 to-pink-500' },
              { label: `Vergi Dairesi / ${String(settings?.identity_number || '').replace(/\D/g, '').length === 10 ? 'VKN' : String(settings?.identity_number || '').replace(/\D/g, '').length === 11 ? 'TCKN' : 'No'}`, value: `${String(settings?.tax_office || '-')} / ${String(settings?.identity_number || '-')}`, icon: Landmark, gradient: 'from-violet-500 to-purple-500' },
              { label: 'Telefon', value: String(settings?.phone || '-'), icon: Phone, gradient: 'from-emerald-500 to-green-500' },
              { label: 'E-posta', value: String(settings?.email || '-'), icon: Mail, gradient: 'from-cyan-500 to-teal-500' },
            ].map((f) => {
              const Ic = f.icon;
              return (
                <div key={f.label} className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-700/50">
                  <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${f.gradient} flex items-center justify-center shrink-0 shadow-sm`}>
                    <Ic size={18} className="text-white" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-0.5">{f.label}</p>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-200 truncate">{f.value}</p>
                  </div>
                </div>
              );
            })}
            {/* Adres — full width */}
            <div className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-700/50 col-span-2">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center shrink-0 shadow-sm">
                <MapPin size={18} className="text-white" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-0.5">Adres</p>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-200">{String(settings?.address || '-')}</p>
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <span className="text-[10px] text-slate-400">Kurulum tarihi: {settings?.created_at ? new Date(settings.created_at as string).toLocaleDateString('tr-TR', { day: '2-digit', month: 'long', year: 'numeric' }) : '—'}</span>
          </div>

          {/* Sertifikalar */}
          <div className="border-t border-slate-100 dark:border-slate-700 pt-5">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div>
                <p className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2">
                  <BadgeCheck size={15} className="text-emerald-500" /> Sertifikalar
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">Doldurulursa AI, ürünlerinizin sertifikalı olduğunu söyler. Boş bırakılırsa hiçbir sertifika iddiasında bulunmaz.</p>
              </div>
              <button onClick={saveCertificates} className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-all shrink-0 ${certSaved ? 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/40' : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'}`}>
                {certSaved ? 'Kaydedildi!' : 'Kaydet'}
              </button>
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              {(['Helal Gıda', 'Kosher', 'BRCGS', 'ISO 22000', 'HACCP'] as string[]).map((name) => {
                const on = Array.isArray(settings?.certificates) && (settings.certificates as string[]).includes(name);
                return (
                  <button key={name} onClick={() => toggleCert(name)}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${on ? 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700/50' : 'bg-slate-50 dark:bg-slate-700/40 text-slate-500 dark:text-slate-300 border-slate-200 dark:border-slate-600 hover:border-emerald-300'}`}>
                    {on ? '✓ ' : '+ '}{name}
                  </button>
                );
              })}
              <input
                value={certificateOther}
                onChange={(e) => setCertificateOther(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { const v = certificateOther.trim(); if (v) { toggleCert(v); setCertificateOther(''); } } }}
                placeholder="Diğer sertifika ekle +"
                className="px-3 py-1.5 border border-slate-300 dark:border-slate-600 rounded-full text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500/30 w-44 placeholder:text-slate-400" />
            </div>
          </div>

          {/* Security Section */}
          <div className="border-t border-slate-100 dark:border-slate-700 pt-5">
            <div className="flex items-center gap-2 mb-4">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-red-500 to-rose-500 flex items-center justify-center shrink-0 shadow-sm">
                <Shield size={18} className="text-white" />
              </div>
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">Güvenlik & Şifre Değiştirme</h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-[11px] text-slate-500 dark:text-slate-400 mb-1 block">Mevcut Şifre</label>
                <input type="password" value={pwOld} onChange={e => setPwOld(e.target.value)} placeholder="••••••••" className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500/30 outline-none" />
              </div>
              <div>
                <label className="text-[11px] text-slate-500 dark:text-slate-400 mb-1 block">Yeni Şifre</label>
                <input type="password" value={pwNew} onChange={e => setPwNew(e.target.value)} placeholder="••••••••" className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500/30 outline-none" />
              </div>
              <div>
                <label className="text-[11px] text-slate-500 dark:text-slate-400 mb-1 block">Yeni Şifre Tekrar</label>
                <input type="password" value={pwNew2} onChange={e => setPwNew2(e.target.value)} placeholder="••••••••" className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500/30 outline-none" />
              </div>
            </div>
            {pwError && <p className="text-xs text-red-500 mt-2">{pwError}</p>}
            {pwSuccess && <p className="text-xs text-emerald-500 mt-2">Şifre başarıyla değiştirildi</p>}
            <div className="flex justify-end mt-3">
              <button onClick={changePassword} disabled={pwSaving} className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold transition-colors shadow-sm disabled:opacity-50">
                <Shield size={13} /> {pwSaving ? 'Değiştiriliyor...' : 'Şifreyi Güncelle'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom save */}
      <div className="flex justify-end">
        <button
          onClick={save}
          disabled={saving}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all shadow-md disabled:opacity-50 text-white ${
            saved ? 'bg-gradient-to-r from-emerald-500 to-green-600' : 'bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700'
          }`}
        >
          {saving ? (
            <>Kaydediliyor...</>
          ) : saved ? (
            <>✓ Kaydedildi</>
          ) : (
            <><Save className="w-4 h-4" /> Tümünü Kaydet</>
          )}
        </button>
      </div>
    </div>
  );
}

function Row({ label, desc, children }: { label: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between">
      <div>
        <p className="text-sm font-medium text-gray-700 dark:text-slate-300">{label}</p>
        {desc && <p className="text-xs text-gray-400 dark:text-slate-500 mt-0.5">{desc}</p>}
      </div>
      {children}
    </div>
  );
}
