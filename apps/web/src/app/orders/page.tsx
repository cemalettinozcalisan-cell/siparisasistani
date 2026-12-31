'use client';

import { getTenantId } from '@/lib/tenant';

import { useEffect, useState, useCallback, useRef, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { PhoneCall, Instagram, Globe, MessageSquare, Search, X, Edit3, Trash2, Truck, Eye, AlertTriangle, Volume2, VolumeX, RefreshCw, Printer, Filter, MapPin, ShoppingBag, Clock, Banknote, CreditCard, Wallet, CheckCircle2, Ban, Package, Sparkles, BellRing, Pencil, Phone, ArrowDownUp } from 'lucide-react';
import { WhatsAppIcon } from '@/components/channel-icons';
import { ChatHistoryDrawer } from '@/components/chat-history-drawer';
import { Pagination } from '@/components/pagination';

const PAGE_SIZE = 10;

function authHeaders(): Record<string, string> {
  try {
    const token = localStorage.getItem('auth_token');
    return token ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } : { 'Content-Type': 'application/json' };
  } catch { return { 'Content-Type': 'application/json' }; }
}

// Status labels: API returns English status keys (PAYMENT_CONFIRMED, SHIPPED, etc.)
// STATUS_BADGE maps them to Turkish display labels automatically
const CHANNELS = [
  { key: 'PHONE', label: 'Telefon', icon: PhoneCall, cls: 'bg-gradient-to-r from-blue-500 to-blue-600 text-white shadow-md' },
  { key: 'WHATSAPP', label: 'WhatsApp', icon: WhatsAppIcon, cls: 'bg-gradient-to-r from-emerald-400 to-emerald-600 text-white shadow-md' },
  { key: 'INSTAGRAM', label: 'Instagram', icon: Instagram, cls: 'bg-gradient-to-r from-pink-500 via-purple-500 to-purple-600 text-white shadow-md' },
  { key: 'SMS', label: 'SMS', icon: MessageSquare, cls: 'bg-gradient-to-r from-orange-400 to-orange-600 text-white shadow-md' },
  { key: 'WEBSITE', label: 'Web', icon: Globe, cls: 'bg-gradient-to-r from-cyan-500 to-teal-500 text-white shadow-md' },
];

const STATUS_BADGE: Record<string, { label: string; gradient: string }> = {
  NEW: { label: 'Yeni', gradient: 'from-violet-500 to-purple-600' },
  PAYMENT_WAITING: { label: 'Ödeme Bekliyor', gradient: 'from-orange-500 to-amber-500' },
  PAYMENT_CONFIRMED: { label: 'Ödeme Onaylandı', gradient: 'from-teal-500 to-emerald-500' },
  APPROVED: { label: 'Onaylandı', gradient: 'from-teal-500 to-emerald-500' },
  PREPARING: { label: 'Hazırlanıyor', gradient: 'from-sky-400 to-blue-400' },
  PACKAGING: { label: 'Paketleniyor', gradient: 'from-sky-400 to-blue-400' },
  PACKAGED: { label: 'Paketlendi', gradient: 'from-sky-500 to-blue-500' },
  PROCESSING: { label: 'İşleniyor', gradient: 'from-amber-500 to-yellow-500' },
  SHIPPED: { label: 'Kargoya Verildi', gradient: 'from-blue-500 to-cyan-600' },
  DELIVERED: { label: 'Teslim Edildi', gradient: 'from-emerald-500 to-green-600' },
  COMPLETED: { label: 'Tamamlandı', gradient: 'from-emerald-500 to-green-600' },
  CANCELLED: { label: 'İptal', gradient: 'from-red-500 to-rose-600' },
};

const ACTIVE_STATUSES = ['NEW', 'PAYMENT_WAITING'];
const HISTORY_STATUSES = ['PAYMENT_CONFIRMED', 'PACKAGING', 'PACKAGED', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'CANCELLED', 'APPROVED', 'PROCESSING', 'PREPARING'];

function normalizeOrderStatus(status: unknown): string {
  return String(status || '').trim().toUpperCase();
}

function formatLocationName(value: unknown): string {
  return String(value || '')
    .trim()
    .toLocaleLowerCase('tr-TR')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toLocaleUpperCase('tr-TR') + word.slice(1))
    .join(' ');
}

function formatLocationPair(district: unknown, city: unknown): string {
  return [formatLocationName(district), formatLocationName(city)].filter(Boolean).join(' / ');
}

function cleanDisplayText(value: unknown): string {
  const text = String(value ?? '').trim();
  return ['null', 'undefined', 'none', 'nil', '-'].includes(text.toLocaleLowerCase('tr-TR')) ? '' : text;
}

const CARGO_STATUS_BADGE: Record<string, { label: string; gradient: string }> = {
  pending: { label: 'Kargoya Verildi', gradient: 'from-amber-500 to-amber-600' },
  in_transit: { label: 'Kargoda', gradient: 'from-cyan-500 to-cyan-600' },
  out_for_delivery: { label: 'Dağıtımda', gradient: 'from-blue-500 to-blue-600' },
  delivered: { label: 'Teslim Edildi', gradient: 'from-emerald-500 to-green-600' },
  failed: { label: 'Takip Hatası', gradient: 'from-red-500 to-rose-600' },
  unknown: { label: 'Bilinmiyor', gradient: 'from-slate-400 to-slate-500' },
};

const PAYMENT_META: Record<string, { label: string; icon: any; gradient: string }> = {
  iban: { label: 'IBAN', icon: Banknote, gradient: 'from-emerald-500 to-green-600' },
  havale: { label: 'Havale', icon: Banknote, gradient: 'from-emerald-500 to-green-600' },
  eft: { label: 'EFT', icon: Banknote, gradient: 'from-emerald-500 to-green-600' },
  cod: { label: 'Kapıda Nakit', icon: Wallet, gradient: 'from-orange-400 to-orange-600' },
  cash_on_delivery: { label: 'Kapıda Nakit', icon: Wallet, gradient: 'from-orange-400 to-orange-600' },
  kapida: { label: 'Kapıda Nakit', icon: Wallet, gradient: 'from-orange-400 to-orange-600' },
  nakit: { label: 'Kapıda Nakit', icon: Wallet, gradient: 'from-orange-400 to-orange-600' },
  kapida_kart: { label: 'Kapıda Kart', icon: CreditCard, gradient: 'from-violet-500 to-purple-600' },
  card: { label: 'Kapıda Kart', icon: CreditCard, gradient: 'from-violet-500 to-purple-600' },
  kredi: { label: 'Kapıda Kart', icon: CreditCard, gradient: 'from-violet-500 to-purple-600' },
  website: { label: 'Web', icon: Globe, gradient: 'from-pink-500 to-rose-600' },
  paytr: { label: 'PayTR', icon: CreditCard, gradient: 'from-blue-500 to-cyan-600' },
  iyzico: { label: 'iyzico', icon: CreditCard, gradient: 'from-blue-500 to-cyan-600' },
  payment_link: { label: 'Web', icon: Globe, gradient: 'from-pink-500 to-rose-600' },
  link: { label: 'Web', icon: Globe, gradient: 'from-pink-500 to-rose-600' },
};

function paymentBadge(method: string | undefined) {
  const key = String(method || '').toLowerCase().replace(/\s+/g, '_').replace(/[çÇ]/g, 'c').replace(/[ğĞ]/g, 'g').replace(/[ıİ]/g, 'i').replace(/[öÖ]/g, 'o').replace(/[şŞ]/g, 's').replace(/[üÜ]/g, 'u');
  const pm = PAYMENT_META[key] || PAYMENT_META.iban;
  const PmIcon = pm.icon;
  return { label: pm.label, icon: PmIcon, gradient: pm.gradient };
}

const PAYMENT_STATUS_BADGE: Record<string, { label: string; gradient: string }> = {
  waiting: { label: 'Ödeme Bekliyor', gradient: 'from-orange-500 to-amber-500' },
  awaiting_dekont: { label: 'Dekont Bekleniyor', gradient: 'from-orange-500 to-amber-500' },
  dekont_alindi: { label: 'Dekont Alındı', gradient: 'from-emerald-500 to-emerald-600' },
  paid: { label: 'Ödendi', gradient: 'from-emerald-500 to-emerald-600' },
};

const COD_METHODS = ['cod', 'cash_on_delivery', 'CASH_ON_DELIVERY', 'Kapıda Nakit', 'Kapıda Kredi Kartı', 'Kapıda Ödeme', 'CASH', 'CARD'];

function isCodMethod(method: unknown): boolean {
  const value = String(method || '').trim().toLowerCase();
  if (!value) return false;
  return COD_METHODS.some((m) => m.toLowerCase() === value) || value.includes('kapida') || value === 'cod' || value === 'cash_on_delivery';
}

function paymentSummary(order: { payment_method?: string; payment?: string; payment_status?: string }): string {
  const method = String(order.payment_method || order.payment || '').trim().toLowerCase();
  if (!method) return 'Belirtilmedi';
  if (isCodMethod(method)) {
    const label = /kart|card/.test(method) ? 'Kapıda kredi kartı' : 'Kapıda nakit';
    return `${label} — teslimatta tahsil edilecek`;
  }
  if (['iban', 'havale', 'eft'].includes(method)) {
    const st = String(order.payment_status || '').trim().toLowerCase();
    const statusText = st === 'paid' ? 'ödendi' : st === 'dekont_alindi' ? 'dekont alındı' : st === 'awaiting_dekont' ? 'dekont bekliyor' : 'ödeme bekliyor';
    return `Havale/EFT — ${statusText}`;
  }
  return paymentBadge(method).label;
}

type ShipDialogState = {
  order: Order;
  items?: OrderItem[];
  stage: 'confirm' | 'loading' | 'success' | 'error';
  trackingNumber?: string;
  message?: string;
  alreadyShipped?: boolean;
  customerNotified?: boolean;
  notificationError?: string;
};

const EDIT_FIELDS: { key: string; label: string }[] = [
  { key: 'customer_name', label: 'Müşteri Ad Soyad' },
  { key: 'customer_phone', label: 'Telefon' },
  { key: 'customer_city', label: 'Şehir' },
  { key: 'customer_address', label: 'Adres' },
  { key: 'customer_company', label: 'Firma' },
  { key: 'customer_identity', label: 'TCKN / VKN' },
  { key: 'customer_tax_office', label: 'Vergi Dairesi' },
  { key: 'customer_note', label: 'Sipariş Notu' },
];

type OrderItem = { product_name: string; quantity: number; unit: string; unit_price: number };

interface Order {
  id: string; order_number: string; total_price: number; status: string; channel: string; source: string;
  notes: string; customer_note: string; created_at: string; customer_name: string; customer_phone: string;
  customer_city: string; customer_district?: string; customer_address: string; customer_birthday: string; customer_identity: string;
  customer_company: string; customer_tax_office?: string; tax_office?: string; payment?: string; items?: OrderItem[];
  cargo_company?: string; cargo_status?: string;
  tracking_number?: string;
  payment_method?: string; payment_status?: string;
}

function calculateOrderTotals(items: OrderItem[], orderTotal: number) {
  const subtotal = items.reduce(
    (sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.unit_price) || 0),
    0,
  );
  const total = Number(orderTotal) > 0 ? Number(orderTotal) : subtotal;
  const shipping = Math.max(0, total - subtotal);
  return { subtotal, shipping, total };
}

function fmtDateTime(date: string): string {
  try {
    return new Date(date).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

function TimerBadge({ date }: { date: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const update = () => setElapsed(Math.floor((Date.now() - new Date(date).getTime()) / 1000));
    update();
    const interval = setInterval(update, 30000);
    return () => clearInterval(interval);
  }, [date]);
  // 24 saatten eski siparişlerde göreli süre anlamsız ("1587 sa") → gizle (tarih-saat ayrıca gösterilir).
  if (elapsed >= 86400) return null;
  if (elapsed < 60) return <span>{elapsed}s</span>;
  if (elapsed < 3600) return <span>{Math.floor(elapsed / 60)}dk</span>;
  return <span>{Math.floor(elapsed / 3600)}sa</span>;
}

export default function OrdersPage() {
  return (
    <Suspense fallback={<div className="p-4 text-gray-400">Yükleniyor...</div>}>
      <OrdersPageContent />
    </Suspense>
  );
}

function OrdersPageContent() {
  const searchParams = useSearchParams();
  const initialTab = searchParams.get('tab') || 'active';
  const [activeTab, setActiveTab] = useState<'active' | 'history'>(initialTab === 'history' ? 'history' : 'active');
  const [orders, setOrders] = useState<Order[]>([]);
  const [totalOrders, setTotalOrders] = useState(0);
  const [page, setPage] = useState(1);
  const [showFilter, setShowFilter] = useState(false);
  const [filterChannel, setFilterChannel] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [selected, setSelected] = useState<Order | null>(null);
  const [items, setItems] = useState<OrderItem[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [notification, setNotification] = useState<{ id: string; name: string } | null>(null);
  const [showEdit, setShowEdit] = useState(false);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [editItems, setEditItems] = useState<OrderItem[]>([]);
  const [showCargo, setShowCargo] = useState(false);
  const [cargoForm, setCargoForm] = useState({ company: '', tracking: '' });
  const [defaultCargo, setDefaultCargo] = useState<{ company: string; label: string } | null>(null);
  const [shipDialog, setShipDialog] = useState<ShipDialogState | null>(null);
  const [cargoCfg, setCargoCfg] = useState<{ price: number; freeEnabled: boolean; freeWeight: number }>({ price: 0, freeEnabled: false, freeWeight: 0 });
  const [showChat, setShowChat] = useState(false);
  const [products, setProducts] = useState<Array<{ productName: string; unit: string; price: number }>>([]);
  const [productSearch, setProductSearch] = useState<Record<number, { open: boolean; query: string }>>({});
  const audioCtx = useRef<AudioContext | null>(null);
  const latestOrderIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const tid = getTenantId();

  useEffect(() => {
    fetch(`/api/products/${tid}`).then(r => r.json()).then(d => {
      if (Array.isArray(d)) setProducts(d.map((p: any) => ({
        productName: p.product_name || p.name || '', unit: p.unit || 'KG', price: Number(p.price || 0),
      })));
    }).catch(() => {});
    fetch(`/api/cargo/integrations/${tid}`).then(r => r.json()).then((d) => {
      if (Array.isArray(d)) {
        const def = d.find((c: any) => c.is_default) || d.find((c: any) => c.enabled && c.configured);
        if (def) setDefaultCargo({ company: String(def.company), label: String(def.label) });
      }
    }).catch(() => {});
    fetch(`/api/settings/${tid}`).then(r => r.json()).then((s) => {
      setCargoCfg({
        price: Number(s?.cargo_default_price || 0),
        freeEnabled: !!s?.cargo_free_enabled,
        freeWeight: Number(s?.cargo_free_weight || 0),
      });
    }).catch(() => {});
  }, []);

  const beep = useCallback(() => {
    if (!soundEnabled) return;
    try {
      if (!audioCtx.current) audioCtx.current = new AudioContext();
      const osc = audioCtx.current.createOscillator();
      const gain = audioCtx.current.createGain();
      osc.connect(gain); gain.connect(audioCtx.current.destination);
      osc.frequency.value = 880; gain.gain.value = 0.1;
      osc.start(); osc.stop(audioCtx.current.currentTime + 0.15);
    } catch (e) { console.error(e); }
  }, [soundEnabled]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [activeTab, filterChannel, filterStatus, debouncedSearch, sortOrder]);

  const loadOrders = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const params = new URLSearchParams();
      params.set('paged', '1');
      params.set('page', String(page));
      params.set('limit', String(PAGE_SIZE));
      params.set('tab', activeTab);
      if (filterStatus !== 'all') params.set('status_filter', filterStatus);
      if (filterChannel !== 'all') params.set('source', filterChannel);
      if (debouncedSearch) params.set('q', debouncedSearch);
      params.set('sort', sortOrder);
      params.set('items', 'false');
      const res = await fetch(`/api/orders-list/${tid}?${params.toString()}`, { headers: authHeaders() });
      const data = await res.json();
      if (seq !== loadSeqRef.current) return;
      if (data && Array.isArray(data.items)) {
        const newOrders = data.items as Order[];
        const latestId = data.latestOrderId ? String(data.latestOrderId) : null;
        if (latestId) {
          const previousLatest = latestOrderIdRef.current;
          if (previousLatest && latestId !== previousLatest) {
            const latestName = String(data.latestOrderName || newOrders.find((o) => o.id === latestId)?.customer_name || 'Yeni Müşteri');
            setNotification({ id: latestId, name: latestName });
            beep();
            setTimeout(() => setNotification(null), 4000);
          }
          latestOrderIdRef.current = latestId;
        }
        const total = Number(data.total) || 0;
        const totalPages = Number(data.totalPages) || 0;
        if (totalPages > 0 && page > totalPages) {
          setPage(totalPages);
          return;
        }
        setOrders(newOrders);
        setTotalOrders(total);
      }
    } catch (e) { console.error(e); }
  }, [tid, page, activeTab, filterStatus, filterChannel, debouncedSearch, sortOrder, beep]);

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void loadOrders();
    };
    refreshIfVisible();
    const interval = setInterval(refreshIfVisible, 60000);
    const onRefresh = () => { void loadOrders(); };
    window.addEventListener('data-refresh', onRefresh);
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      clearInterval(interval);
      window.removeEventListener('data-refresh', onRefresh);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [loadOrders]);

  // Sync tab from sidebar clicks (URL changes but component doesn't re-mount)
  useEffect(() => { const tab = searchParams.get('tab') || 'active'; setActiveTab(tab === 'history' ? 'history' : 'active'); }, [searchParams]);

  useEffect(() => {
    if (!shipDialog || shipDialog.stage !== 'confirm') return;
    if (shipDialog.items && shipDialog.items.length > 0) return;
    const orderId = shipDialog.order.id;
    let alive = true;
    fetch(`/api/order-items/${orderId}`, { headers: authHeaders() })
      .then((r) => r.json())
      .then((data) => {
        if (!alive || !Array.isArray(data) || data.length === 0) return;
        setShipDialog((prev) => (prev && prev.order.id === orderId ? { ...prev, items: data as OrderItem[] } : prev));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [shipDialog]);

  const loadOrderItems = async (order: Order) => {
    // Check if items already exist on the order
    if (order.items && order.items.length > 0) {
      setItems(order.items);
      return;
    }
    // Fetch items from API (sipariş yeni oluştuysa kalemler birkaç sn gecikebilir → retry)
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const res = await fetch(`/api/order-items/${order.id}`, { headers: authHeaders() });
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) { setItems(data); return; }
        await new Promise((r) => setTimeout(r, 1200));
      }
      setItems([]);
    } catch { setItems([]); }
  };

  const selectOrder = (order: Order) => {
    setSelected(order);
    setItems([]);
    loadOrderItems(order);
  };

  const confirmShip = async () => {
    if (!shipDialog || shipDialog.stage === 'loading' || shipDialog.stage === 'success') return;
    const order = shipDialog.order;
    setShipDialog((prev) => (prev ? { ...prev, stage: 'loading', message: undefined } : prev));
    try {
      const isCod = isCodMethod(order.payment_method || order.payment);
      if (!isCod && normalizeOrderStatus(order.status) === 'PAYMENT_WAITING') {
        await fetch(`/api/orders/${order.id}/status`, { method: 'PATCH', headers: authHeaders(), body: JSON.stringify({ status: 'PAYMENT_CONFIRMED' }) });
      }
      const res = await fetch(`/api/cargo/shipments/${tid}/${order.id}`, { method: 'POST', headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setShipDialog((prev) => (prev ? { ...prev, stage: 'error', message: data?.message || 'Kargo gönderimi başarısız.' } : prev));
        return;
      }
      setShipDialog((prev) => (prev ? {
        ...prev,
        stage: 'success',
        trackingNumber: String(data.trackingNumber || ''),
        message: data.alreadyShipped ? 'Sipariş zaten kargoda' : 'Kargoya verildi',
        alreadyShipped: !!data.alreadyShipped,
        customerNotified: data.customerNotified !== false,
        notificationError: data.notificationError ? String(data.notificationError) : undefined,
      } : prev));
      setSelected(null);
      setShowCargo(false);
      await loadOrders();
    } catch {
      setShipDialog((prev) => (prev ? { ...prev, stage: 'error', message: 'Kargo gönderimi başarısız.' } : prev));
    }
  };

  const handleRevise = async () => {
    if (!selected || !cargoForm.company || !cargoForm.tracking) return;
    await fetch(`/api/orders/${selected.id}/cargo`, { method: 'PATCH', headers: authHeaders(), body: JSON.stringify({ cargo_company: cargoForm.company, tracking_number: cargoForm.tracking }) });
    loadOrders();
    setSelected(null);
    setShowCargo(false);
    setCargoForm({ company: '', tracking: '' });
  };

  const handleEdit = async () => {
    if (!selected) return;
    const payload = {
      ...editForm,
      payment_method: editForm.payment_method || selected.payment_method || 'cash_on_delivery',
      items: editItems.filter((it) => it.product_name.trim() && Number(it.quantity) > 0),
    };
    const res = await fetch(`/api/orders-list/${tid}/${selected.id}`, { method: 'PATCH', headers: authHeaders(), body: JSON.stringify(payload) });
    if (!res.ok) {
      alert('Sipariş güncellenemedi. Lütfen bilgileri kontrol edin.');
      return;
    }
    loadOrders();
    setSelected(null);
    setShowEdit(false);
  };

  const handleDelete = async () => {
    if (!selected || !confirm('Bu siparişi silmek istediğinize emin misiniz?')) return;
    await fetch(`/api/orders-list/${tid}/${selected.id}`, { method: 'DELETE', headers: authHeaders() });
    loadOrders();
    setSelected(null);
  };

  const handleCancel = async () => {
    if (!selected) return;
    if (!confirm('Bu sipariş iptal edilecektir. Onaylıyor musunuz?')) return;
    await fetch(`/api/orders/${selected.id}/cancel`, { method: 'PATCH', headers: authHeaders() });
    loadOrders();
    setSelected(null);
  };

      const handlePrint = () => {
    if (!selected) return;
    window.open(`/api/print/render/${tid}/${selected.id}`, '_blank');
  };

  const printOrderReceipt = (orderId: string) => {
    window.open(`/api/print/render/${tid}/${orderId}`, '_blank');
  };

  const closeSlide = () => { setSelected(null); setShowEdit(false); setShowCargo(false); setItems([]); };

  const openEdit = () => {
    setEditForm({
      customer_name: selected?.customer_name || '', customer_phone: selected?.customer_phone || '',
      customer_city: selected?.customer_city || '', customer_address: selected?.customer_address || '',
      customer_company: selected?.customer_company || '',
      customer_identity: selected?.customer_identity || '',
      customer_tax_office: selected?.customer_tax_office || selected?.tax_office || '',
      customer_note: selected?.customer_note || '',
      payment_method: selected?.payment_method === 'cod' ? 'cash_on_delivery' : (selected?.payment_method || 'cash_on_delivery'),
    });
    setEditItems(items.length > 0 ? [...items] : [{ product_name: '', quantity: 1, unit: 'KG', unit_price: 0 }]);
    setShowEdit(true);
  };

  const displayOrders = orders;

  return (
    <div className="p-4 space-y-3 h-[calc(100vh-2rem)] flex flex-col">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-blue-600 to-indigo-600 text-white flex items-center justify-center shadow-sm shadow-indigo-500/20">
            {activeTab === 'active' ? <ShoppingBag size={16} strokeWidth={2.5} /> : <Clock size={16} strokeWidth={2.5} />}
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            {activeTab === 'active' ? 'Aktif Siparişler' : 'Geçmiş Siparişler'}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-400">{totalOrders} sipariş</span>
          <button onClick={() => setSoundEnabled(!soundEnabled)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700">
            {soundEnabled ? <Volume2 size={16} className="text-gray-400" /> : <VolumeX size={16} className="text-gray-300" />}
          </button>
          <button onClick={loadOrders} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700">
            <RefreshCw size={16} className="text-gray-400" />
          </button>
        </div>
      </div>

      {/* Channel badges + Filter + Search */}
      <div className="flex items-center gap-2 flex-wrap bg-white dark:bg-slate-800 rounded-full p-1 shadow-sm">
        {CHANNELS.map((c) => {
          const Icon = c.icon;
          const isActive = filterChannel === c.key;
          return (
            <button key={c.key} onClick={() => setFilterChannel(isActive ? 'all' : c.key)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all ${c.cls} ${isActive ? 'ring-2 ring-offset-2 ring-offset-white dark:ring-offset-slate-800 ring-white/50 scale-105' : ''}`}>
              <Icon size={15} /> {c.label}
            </button>
          );
        })}
        <div className="relative">
            <button onClick={() => setShowFilter(!showFilter)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold transition-all shadow-sm ${
                filterStatus !== 'all' || filterChannel !== 'all' ? 'bg-gradient-to-r from-indigo-500 to-indigo-600 text-white' : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 text-slate-500'
              }`}>
            <Filter size={12} /> Filtrele
          </button>
          {showFilter && (
            <div className="absolute top-full mt-1 left-0 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl p-3 z-20 min-w-[200px]" onMouseLeave={() => setShowFilter(false)}>
              <div className="text-xs font-bold text-slate-500 mb-1.5">Durum</div>
              <div className="space-y-1">
                {(activeTab === 'active'
                  ? [{ key: 'all', label: 'Tümü' }, { key: 'payment', label: 'Ödeme Bekliyor' }]
                  : [{ key: 'all', label: 'Tümü' }, { key: 'approved', label: 'Onaylananlar' }, { key: 'cancelled', label: 'İptal Edilenler' }]
                ).map((s) => (
                  <button key={s.key} onClick={() => { setFilterStatus(s.key); setShowFilter(false); }}
                    className={`block w-full text-left px-2 py-1 rounded text-xs font-bold ${filterStatus === s.key ? 'bg-indigo-50 text-indigo-600' : 'text-slate-600 hover:bg-slate-50'}`}>{s.label}</button>
                ))}
              </div>
            </div>
          )}
        </div>
        <button onClick={() => setSortOrder(sortOrder === 'desc' ? 'asc' : 'desc')} title="Sıralama"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 text-slate-500 shadow-sm hover:bg-slate-50 dark:hover:bg-slate-700">
          <ArrowDownUp size={12} /> Sırala: {sortOrder === 'desc' ? 'Yeni→Eski' : 'Eski→Yeni'}
        </button>
        <div className="relative w-[170px] sm:w-[230px]">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="No veya isim ara..."
            className="w-full pl-8 pr-3 py-1.5 border border-slate-200 dark:border-slate-600 rounded-full text-xs bg-white dark:bg-slate-800 text-gray-900 dark:text-white focus:border-indigo-400 outline-none" />
        </div>
      </div>

      {notification && (
        <div className="p-2 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg text-sm text-emerald-700 dark:text-emerald-300 animate-pulse">
          <BellRing size={13} className="inline mr-1 text-emerald-500" /> Yeni sipariş: {notification.name}
        </div>
      )}

      {/* Order Cards */}
      <div ref={listRef} className="flex-1 overflow-y-auto space-y-2 min-h-0">
        {displayOrders.map((o) => {
          const statusKey = normalizeOrderStatus(o.status);
          const badge = STATUS_BADGE[statusKey] || { label: o.status || 'Bilinmiyor', gradient: 'from-slate-400 to-slate-500' };
          const isWholesale = String(o.source || '').toUpperCase() === 'WHOLESALE';
          // Kanal: önce source (WHATSAPP vb.), bulunamazsa channel (whatsapp) — toptan siparişlerde kanal ayrı görünsün
          const chCfg = CHANNELS.find((c) => c.key === o.source) || CHANNELS.find((c) => c.key.toLowerCase() === String(o.channel || '').toLowerCase());
          const ChIcon = chCfg?.icon || Globe;
          return (
            <div key={o.id} onClick={() => selectOrder(o)}
              className={`bg-white dark:bg-slate-800 rounded-xl border px-4 py-3 cursor-pointer hover:shadow-md transition-all ${
                selected?.id === o.id ? 'ring-2 ring-indigo-400 border-indigo-300 dark:border-indigo-600' : 'border-slate-200 dark:border-slate-700 hover:border-slate-300'
              } ${statusKey === 'NEW' ? 'border-l-4 border-l-emerald-400' : ''}`}>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-bold text-xs text-gray-900 dark:text-white shrink-0">Sipariş No:#{o.order_number}</span>
                  {isWholesale && (
                    <span className="inline-flex items-center gap-1 text-xs font-black tracking-wide text-white px-1.5 py-0.5 rounded-full bg-gradient-to-r from-amber-500 via-yellow-500 to-orange-500 shadow-sm ring-1 ring-inset ring-yellow-300/50">
                      <Package size={11} /> TOPTAN
                    </span>
                  )}
                  {chCfg && (<span className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-bold ${chCfg.cls}`}><ChIcon size={12} /> {chCfg.label}</span>)}
                  <span className="text-xs text-gray-700 dark:text-slate-200 truncate">{o.customer_name || '—'}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {(() => {
                    const pb = paymentBadge(o.payment_method || o.payment);
                    const PbIcon = pb.icon;
                    return (
                      <span className={`inline-flex items-center gap-1 text-[10px] font-bold text-white px-1.5 py-0.5 rounded-full bg-gradient-to-r ${pb.gradient}`}>
                        <PbIcon size={9} /> {pb.label}
                      </span>
                    );
                  })()}
                  {o.payment_status && PAYMENT_STATUS_BADGE[o.payment_status] && (
                    <span className={`inline-flex items-center gap-1 text-[10px] font-bold text-white px-1.5 py-0.5 rounded-full bg-gradient-to-r ${PAYMENT_STATUS_BADGE[o.payment_status].gradient} shadow-sm shadow-amber-500/25`}>{PAYMENT_STATUS_BADGE[o.payment_status].label}</span>
                  )}
                  <span className={`inline-flex items-center gap-1 text-[10px] font-bold text-white px-1.5 py-0.5 rounded-full bg-gradient-to-r ${badge.gradient} shadow-sm shadow-blue-500/25`}>{badge.label}</span>
                  <span className="font-bold text-sm text-gray-900 dark:text-white">{Number(o.total_price).toLocaleString('tr-TR')} TL</span>
                </div>
              </div>
              <div className="flex items-center gap-3 mt-1 text-xs text-gray-400">
                <span className="font-mono text-gray-500 dark:text-slate-400">{fmtDateTime(o.created_at)}</span>
                <TimerBadge date={o.created_at} />
                {o.cargo_status && CARGO_STATUS_BADGE[o.cargo_status] && (
                  <span className={`inline-flex items-center gap-1 text-[10px] font-bold text-white px-1.5 py-0.5 rounded-full bg-gradient-to-r ${CARGO_STATUS_BADGE[o.cargo_status].gradient} shadow-sm shadow-cyan-500/25`}>{CARGO_STATUS_BADGE[o.cargo_status].label}</span>
                )}
                {formatLocationPair(o.customer_district, o.customer_city) && <span className="flex items-center gap-0.5"><MapPin size={11} /> {formatLocationPair(o.customer_district, o.customer_city)}</span>}
                {o.customer_note && <span className="text-amber-500 truncate"><MapPin size={11} /> {o.customer_note.substring(0, 30)}</span>}
              </div>
            </div>
          );
        })}
        {displayOrders.length === 0 && (
          <div className="text-center py-12 text-gray-400 text-sm">
            {activeTab === 'active' ? 'Aktif sipariş yok' : 'Geçmiş sipariş bulunamadı'}
          </div>
        )}
      </div>

      <Pagination
        page={page}
        pageSize={PAGE_SIZE}
        total={totalOrders}
        onPageChange={(nextPage) => {
          setPage(nextPage);
          listRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        }}
      />

      {/* Slide-over */}
      {selected && (
        <div className="fixed inset-0 z-50" onClick={closeSlide}>
          <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" />
          <div className="absolute right-0 top-0 bottom-0 w-full max-w-md bg-white dark:bg-slate-800 shadow-2xl overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="sticky top-0 bg-white dark:bg-slate-800 border-b border-slate-100 dark:border-slate-700 px-4 py-3 flex items-center justify-between z-10">
              <span className="font-semibold text-gray-900 dark:text-white">Sipariş No:#{selected.order_number}</span>
              <button onClick={closeSlide} className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded"><X size={18} /></button>
            </div>

            <div className="p-4 space-y-4">
              {!showEdit ? (
                <>
                  <div className="space-y-2 text-xs">
                    <div className="font-bold text-gray-900 dark:text-white text-lg">{selected.customer_name || '—'}</div>
                    {selected.customer_phone && <div className="text-gray-500"><Phone size={14} className="inline mr-1" />{selected.customer_phone}</div>}
                {selected.customer_address && <div className="text-gray-500"><MapPin size={14} className="inline mr-1" />{selected.customer_address}</div>}
                {formatLocationPair(selected.customer_district, selected.customer_city) && <div className="text-gray-500"><MapPin size={14} className="inline mr-1 text-blue-400" />{formatLocationPair(selected.customer_district, selected.customer_city)}</div>}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 dark:bg-slate-900 rounded-lg p-3">
                    {cleanDisplayText(selected.customer_company) && <div><span className="text-gray-400">Firma:</span> <span className="text-gray-700 dark:text-slate-300">{cleanDisplayText(selected.customer_company)}</span></div>}
                    {cleanDisplayText(selected.customer_identity) && <div><span className="text-gray-400">{cleanDisplayText(selected.customer_company) ? 'VKN:' : 'TCKN:'}</span> <span className="text-gray-700 dark:text-slate-300">{cleanDisplayText(selected.customer_identity)}</span></div>}
                    {cleanDisplayText(selected.customer_tax_office || selected.tax_office) && <div><span className="text-gray-400">Vergi D.:</span> <span className="text-gray-700 dark:text-slate-300">{cleanDisplayText(selected.customer_tax_office || selected.tax_office)}</span></div>}
                  </div>
                  {(selected.customer_note || selected.notes) && (
                    <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg text-xs text-amber-700 dark:text-amber-300"><Pencil size={12} className="inline mr-1" />{selected.customer_note || selected.notes}</div>
                  )}

                  {(selected.cargo_company || selected.tracking_number) && (
                    <div className="p-3 bg-cyan-50 dark:bg-cyan-900/20 border border-cyan-200 dark:border-cyan-800 rounded-lg text-xs text-cyan-700 dark:text-cyan-300">
                      <p><Truck size={12} className="inline mr-1" />Kargo: <b>{selected.cargo_company}</b> · Takip No: <b>{selected.tracking_number}</b></p>
                    </div>
                  )}

                  <div className="border-t border-slate-100 dark:border-slate-700 pt-3">
                    <div className="text-xs font-bold text-slate-500 mb-1">Sipariş Kalemleri</div>
                    {items.length > 0 ? (
                      <div className="space-y-1 mb-2">
                        {items.map((item, i) => (
                          <div key={i} className="flex justify-between text-xs">
                            <span className="text-gray-700 dark:text-slate-300">{item.quantity}x {item.unit} {item.product_name}</span>
                            <span className="text-gray-500">{(item.quantity * item.unit_price).toLocaleString('tr-TR')} TL</span>
                          </div>
                        ))}
                        {(() => {
                          const totals = calculateOrderTotals(items, Number(selected.total_price));
                          return (
                            <>
                              <div className="flex justify-between text-xs">
                                <span className="text-gray-700 dark:text-slate-300">Ara Toplam</span>
                                <span className="text-gray-500">{totals.subtotal.toLocaleString('tr-TR')} TL</span>
                              </div>
                              <div className="flex justify-between text-xs">
                                <span className="text-gray-700 dark:text-slate-300">Kargo</span>
                                <span className={totals.shipping <= 0 ? 'text-emerald-600 font-semibold' : 'text-gray-500'}>{totals.shipping > 0 ? `${totals.shipping.toLocaleString('tr-TR')} TL` : 'Ücretsiz (0 TL)'}</span>
                              </div>
                              <div className="border-t pt-1 flex justify-between font-bold text-xs">
                                <span>Toplam</span>
                                <span className="text-gray-900 dark:text-white">{totals.total.toLocaleString('tr-TR')} TL</span>
                              </div>
                            </>
                          );
                        })()}
                      </div>
                    ) : (
                      <div className="text-xs text-gray-400">Ürün bilgisi yüklenemedi — sayfayı yenileyip tekrar deneyin</div>
                    )}
                  </div>

                  {/* Cargo Form (history - revise only) */}
                  {showCargo && activeTab === 'history' && (
                    <div className="space-y-2 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
                      <h3 className="text-xs font-bold text-amber-700 dark:text-amber-300">Kargo Bilgisini Düzelt</h3>
                      <input value={cargoForm.company} onChange={(e) => setCargoForm({ ...cargoForm, company: e.target.value })} placeholder="Kargo firması" className="w-full px-2 py-1.5 border border-slate-200 dark:border-slate-600 rounded text-xs bg-white dark:bg-slate-900" />
                      <input value={cargoForm.tracking} onChange={(e) => setCargoForm({ ...cargoForm, tracking: e.target.value })} placeholder="Takip numarası" className="w-full px-2 py-1.5 border border-slate-200 dark:border-slate-600 rounded text-xs bg-white dark:bg-slate-900" />
                      <button onClick={handleRevise} className="w-full px-3 py-2 bg-gradient-to-r from-amber-500 to-amber-600 text-white rounded-lg text-xs font-bold shadow-lg shadow-amber-500/20"><Truck size={13} className="inline mr-1" />Kargo Bilgisini Güncelle</button>
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-3">
                  <h3 className="text-xs font-bold text-gray-700 dark:text-slate-200">Siparişi Düzenle</h3>
                  {EDIT_FIELDS.map(({ key, label }) => (
                    <div key={key}>
                      <label className="text-xs font-bold text-slate-500 block mb-0.5">{label}</label>
                      <input value={editForm[key] || ''} onChange={(e) => setEditForm({ ...editForm, [key]: e.target.value })}
                        className="w-full px-2 py-1.5 border border-slate-200 dark:border-slate-600 rounded text-xs bg-white dark:bg-slate-900 text-gray-900 dark:text-white" />
                    </div>
                  ))}
                  <div>
                    <label className="text-xs font-bold text-slate-500 block mb-0.5">Ödeme Yöntemi</label>
                    <select
                      value={editForm.payment_method || 'cash_on_delivery'}
                      onChange={(e) => setEditForm({ ...editForm, payment_method: e.target.value })}
                      className="w-full px-2 py-1.5 border border-slate-200 dark:border-slate-600 rounded text-xs bg-white dark:bg-slate-900 text-gray-900 dark:text-white"
                    >
                      <option value="cash_on_delivery">Kapıda Nakit</option>
                      <option value="kapida_kart">Kapıda Kart</option>
                      <option value="iban">Havale / EFT</option>
                      <option value="website">Web / Online</option>
                    </select>
                  </div>
                  {/* Products */}
                  {editItems.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-xs font-bold text-slate-500">Sipariş Kalemleri</label>
                        <button
                          onClick={() => setEditItems([...editItems, { product_name: '', quantity: 1, unit: 'KG', unit_price: 0 }])}
                          className="text-xs text-indigo-500 hover:text-indigo-700 font-bold">
                          Ürün Ekle
                        </button>
                      </div>
                      <div className="bg-slate-50 dark:bg-slate-900 rounded p-2 space-y-1.5">
                        {editItems.map((item, i) => {
                          const subtotal = (item.quantity || 0) * (item.unit_price || 0);
                          return (
                            <div key={i} className="flex items-center gap-1 text-xs">
                              <select value={item.product_name}
                                onChange={(e) => {
                                  const sel = products.find(p => p.productName === e.target.value);
                                  const next = [...editItems];
                                  next[i] = { ...next[i], product_name: e.target.value, unit: sel?.unit || 'KG', unit_price: sel?.price || 0 };
                                  setEditItems(next);
                                }}
                                className="w-[45%] px-1.5 py-1 border border-slate-200 dark:border-slate-600 rounded text-[11px] bg-white dark:bg-slate-900 text-gray-900 dark:text-white truncate">
                                <option value="">-- Seç --</option>
                                {products.map(p => (<option key={p.productName} value={p.productName}>{p.productName}</option>))}
                              </select>
                              <input type="number" min="1" value={item.quantity}
                                onChange={(e) => { const next = [...editItems]; next[i] = { ...next[i], quantity: Number(e.target.value) || 1 }; setEditItems(next); }}
                                className="w-[50px] px-1 py-1 border border-slate-200 dark:border-slate-600 rounded text-center text-[11px] bg-white dark:bg-slate-900"
                              />
                              <select value={item.unit || 'KG'}
                                onChange={(e) => { const next = [...editItems]; next[i] = { ...next[i], unit: e.target.value }; setEditItems(next); }}
                                className="w-[60px] px-0.5 py-1 border border-slate-200 dark:border-slate-600 rounded text-center text-[10px] bg-white dark:bg-slate-900 text-gray-900 dark:text-white">
                                <option value="KG">KG</option>
                                <option value="GR">GR</option>
                                <option value="SAP">SAP</option>
                                <option value="ADET">ADET</option>
                                <option value="KOLI">KOLI</option>
                                <option value="TEPSI">TEPSI</option>
                                <option value="PALET">PALET</option>
                              </select>
                              <input type="number" min="0" value={item.unit_price} readOnly title="Fiyat katalogdan sabittir"
                                className="w-[75px] px-1 py-1 border border-slate-200 dark:border-slate-600 rounded text-center text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-500"
                              />
                              <span className="text-[10px] text-gray-400 shrink-0">
                                {subtotal.toLocaleString('tr-TR')} TL
                              </span>
                              {editItems.length > 1 && (
                                <button onClick={() => setEditItems(editItems.filter((_, idx) => idx !== i))} className="text-red-400 hover:text-red-600 shrink-0" title="Sil"><X size={13} /></button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-lg p-2 text-center mb-3">
                    <div className="text-xs font-bold text-indigo-500">Sipariş Genel Toplamı</div>
                    <div className="text-lg font-bold text-indigo-600 dark:text-indigo-300">
                      {editItems.reduce((sum, item) => sum + (item.quantity || 0) * (item.unit_price || 0), 0).toLocaleString('tr-TR')} TL
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={handleEdit} className="flex-1 px-3 py-2 bg-gradient-to-r from-indigo-500 to-indigo-600 text-white rounded-lg text-xs font-bold shadow-lg shadow-indigo-500/20">Kaydet</button>
                    <button onClick={() => setShowEdit(false)} className="px-3 py-2 border border-slate-200 rounded-lg text-xs font-bold text-slate-500">İptal</button>
                  </div>
                </div>
              )}
            </div>

            {/* Bottom Buttons */}
            {!showEdit && (
              <div className="sticky bottom-0 bg-white dark:bg-slate-800 border-t border-slate-100 dark:border-slate-700 px-3 py-2.5 grid grid-cols-4 gap-1.5">
                <button onClick={() => setShowChat(true)}
                  className="flex items-center justify-center gap-1 px-1.5 py-2 bg-gradient-to-r from-violet-500 to-purple-600 text-white rounded-lg text-[11px] font-bold shadow-sm shadow-violet-500/25 hover:shadow-md hover:brightness-110 transition-all">
                  <Eye size={12} /> Görüşme
                </button>
                <button onClick={openEdit}
                  className="flex items-center justify-center gap-1 px-1.5 py-2 bg-gradient-to-r from-teal-400 to-cyan-500 text-white rounded-lg text-[11px] font-bold shadow-sm shadow-teal-500/25 hover:shadow-md hover:brightness-110 transition-all">
                  <Pencil size={12} /> Düzenle
                </button>
                <button onClick={handlePrint}
                  className="flex items-center justify-center gap-1 px-1.5 py-2 bg-gradient-to-r from-slate-400 to-slate-500 text-white rounded-lg text-[11px] font-bold shadow-sm shadow-slate-500/25 hover:shadow-md hover:brightness-110 transition-all">
                  <Printer size={12} /> Yazdır
                </button>
                {activeTab === 'active' ? (
                  <button onClick={() => setShipDialog({ order: selected, items: [...items], stage: 'confirm' })}
                    className={`flex items-center justify-center gap-1 px-1.5 py-2 rounded-lg text-[11px] font-bold shadow-sm hover:shadow-md hover:brightness-110 transition-all ${shipDialog?.order.id === selected.id ? 'bg-amber-700 text-white shadow-amber-700/25' : 'bg-gradient-to-r from-amber-500 to-orange-600 text-white shadow-amber-500/25'}`}>
                    <Truck size={12} /> Kargoya Ver
                  </button>
                ) : (
                  <button onClick={() => setShowCargo(!showCargo)}
                    className={`flex items-center justify-center gap-1 px-1.5 py-2 rounded-lg text-[11px] font-bold shadow-sm hover:shadow-md hover:brightness-110 transition-all ${showCargo ? 'bg-amber-700 text-white shadow-amber-700/25' : 'bg-gradient-to-r from-amber-500 to-orange-600 text-white shadow-amber-500/25'}`}>
                    <Truck size={12} /> Revize
                  </button>
                )}
                <button onClick={handleCancel}
                  className="flex items-center justify-center gap-1 px-1.5 py-2 bg-gradient-to-r from-yellow-400 to-amber-400 text-white rounded-lg text-[11px] font-bold shadow-sm shadow-yellow-500/25 hover:shadow-md hover:brightness-110 transition-all">
                  <Ban size={12} /> İptal
                </button>
                <button onClick={handleDelete}
                  className="flex items-center justify-center gap-1 px-1.5 py-2 bg-gradient-to-r from-red-500 to-rose-600 text-white rounded-lg text-[11px] font-bold shadow-sm shadow-red-500/25 hover:shadow-md hover:brightness-110 transition-all">
                  <Trash2 size={12} /> Sil
                </button>
                <button onClick={() => window.open(`https://wa.me/${selected.customer_phone}`, '_blank')}
                  className="flex items-center justify-center gap-1 px-1.5 py-2 bg-gradient-to-r from-emerald-400 to-emerald-600 text-white rounded-lg text-[11px] font-bold shadow-sm shadow-emerald-500/25 hover:shadow-md hover:brightness-110 transition-all">
                  <WhatsAppIcon size={12} /> WhatsApp
                </button>
                <button onClick={() => window.open(`tel:${selected.customer_phone}`, '_blank')}
                  className="flex items-center justify-center gap-1 px-1.5 py-2 bg-gradient-to-r from-blue-500 to-blue-600 text-white rounded-lg text-[11px] font-bold shadow-sm shadow-blue-500/25 hover:shadow-md hover:brightness-110 transition-all">
                  <PhoneCall size={12} /> Ara
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Kargola onay / sonuç penceresi */}
      {shipDialog && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4"
          onClick={() => { if (shipDialog.stage !== 'loading') setShipDialog(null); }}
        >
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
          <div
            className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-slate-700">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300">
                  <Truck size={16} />
                </div>
                <span className="font-semibold text-slate-900 dark:text-white">Kargola</span>
              </div>
              {shipDialog.stage !== 'loading' && (
                <button onClick={() => setShipDialog(null)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-700">
                  <X size={18} />
                </button>
              )}
            </div>

            <div className="space-y-4 p-5">
              <div className="space-y-1.5 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-900/50">
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">Sipariş No</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">#{shipDialog.order.order_number}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">Müşteri</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">{shipDialog.order.customer_name || '—'}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">İl / İlçe</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {formatLocationPair(shipDialog.order.customer_district, shipDialog.order.customer_city) || '—'}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">Sipariş</span>
                  <span className="text-right font-semibold text-slate-800 dark:text-slate-200">
                    {shipDialog.items && shipDialog.items.length > 0
                      ? shipDialog.items.map((item) => `${Number(item.quantity || 0).toLocaleString('tr-TR')} ${String(item.unit || '').toUpperCase()} ${item.product_name}`.trim()).join(', ')
                      : 'Ürün bilgisi yükleniyor...'}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">Kargo Firması</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">{defaultCargo?.label || 'Tanımlı değil'}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-400">Ödeme</span>
                  <span className="text-right font-semibold text-slate-800 dark:text-slate-200">{paymentSummary(shipDialog.order)}</span>
                </div>
              </div>

              {shipDialog.stage === 'confirm' && (
                <>
                  {!defaultCargo && (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                      Kargo entegrasyonu tanımlı değil. Önce Entegrasyonlar → Kargo Entegrasyonları bölümünden bir firma seçip varsayılan yapın.
                    </p>
                  )}
                  {/iban|havale|eft/i.test(String(shipDialog.order.payment_method || shipDialog.order.payment || '')) &&
                    ['awaiting_dekont', 'waiting'].includes(String(shipDialog.order.payment_status || '').toLowerCase()) && (
                      <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                        Bu sipariş için henüz ödeme dekontu gönderilmedi; müşteriden dekont bekleniyor... Yine de bu işlemi yapmak istiyor musunuz?
                      </p>
                    )}
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">Bu siparişi kargolamak istiyor musunuz?</p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setShipDialog(null)}
                      className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700"
                    >
                      Hayır, Vazgeç
                    </button>
                    <button
                      onClick={confirmShip}
                      disabled={!defaultCargo}
                      className="flex-1 rounded-lg bg-gradient-to-r from-emerald-500 to-emerald-600 px-3 py-2 text-xs font-bold text-white shadow-md shadow-emerald-500/20 disabled:opacity-50"
                    >
                      Evet, Kargola
                    </button>
                  </div>
                </>
              )}

              {shipDialog.stage === 'loading' && (
                <div className="py-4 text-center">
                  <RefreshCw size={22} className="mx-auto mb-2 animate-spin text-emerald-500" />
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Kargoya veriliyor...</p>
                </div>
              )}

              {shipDialog.stage === 'success' && (
                <div className="space-y-3 text-center">
                  <CheckCircle2 size={30} className="mx-auto text-emerald-500" />
                  <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300">{shipDialog.message || 'Kargoya verildi'}</p>
                  {shipDialog.trackingNumber && (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 dark:border-emerald-800 dark:bg-emerald-900/20">
                      <div className="text-[11px] text-emerald-600 dark:text-emerald-400">Takip Numarası</div>
                      <div className="font-mono text-sm font-bold text-slate-900 dark:text-white">{shipDialog.trackingNumber}</div>
                    </div>
                  )}
                  {shipDialog.alreadyShipped && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">Bu sipariş daha önce kargoya verilmiş; yeni gönderi oluşturulmadı.</p>
                  )}
                  {shipDialog.customerNotified === false && (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-left text-xs text-amber-700 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                      Sipariş kargoya verildi ancak müşteri bildirimi gönderilemedi. Takip numarasını müşteriyle manuel paylaşabilirsiniz.
                    </p>
                  )}
                  <p className="text-xs text-slate-500 dark:text-slate-400">Sipariş geçmiş siparişlere taşındı; takip numarasını oradan da görebilirsiniz.</p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => printOrderReceipt(shipDialog.order.id)}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-slate-500 to-slate-600 px-3 py-2 text-xs font-bold text-white shadow-md shadow-slate-500/20 hover:brightness-110"
                    >
                      <Printer size={13} /> Fiş Yazdır
                    </button>
                    <button
                      onClick={() => setShipDialog(null)}
                      className="flex-1 rounded-lg bg-slate-800 px-3 py-2 text-xs font-bold text-white hover:bg-slate-700 dark:bg-slate-600 dark:hover:bg-slate-500"
                    >
                      Kapat
                    </button>
                  </div>
                </div>
              )}

              {shipDialog.stage === 'error' && (
                <div className="space-y-3 text-center">
                  <AlertTriangle size={28} className="mx-auto text-red-500" />
                  <p className="text-sm font-semibold text-red-600 dark:text-red-400">{shipDialog.message || 'Kargo gönderimi başarısız.'}</p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setShipDialog(null)}
                      className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700"
                    >
                      Kapat
                    </button>
                    <button
                      onClick={confirmShip}
                      className="flex-1 rounded-lg bg-gradient-to-r from-amber-500 to-orange-600 px-3 py-2 text-xs font-bold text-white shadow-md shadow-amber-500/20"
                    >
                      Tekrar Dene
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Chat Drawer */}
      {showChat && selected && (
        <ChatHistoryDrawer orderId={selected.id} orderNumber={selected.order_number} customerPhone={selected.customer_phone || ''} onClose={() => setShowChat(false)} />
      )}
    </div>
  );
}
