import { Injectable, Logger } from '@nestjs/common';
import { AiOrderInput } from '@siparis/types';
import { AiProviderFactory } from '../providers/ai-provider.factory';
import { PromptEngineService, PromptContext } from '../prompt-engine/prompt-engine.service';
import { AiParserService } from '../conversation/parser/ai-parser';
import { OrderValidatorService } from '../conversation/validator/validator';
import { AiAuditService } from '../audit/ai-audit.service';
import { OrderEngineService } from '../../order-engine/order-engine.service';
import { OrderPricingService, OrderPricingQuote } from '../../order-engine/order-pricing.service';
import { ComplaintProcessorService } from '../../complaint-processor/complaint-processor.service';
import { CargoTrackingService } from '../../cargo-tracking/cargo-tracking.service';
import { SupabaseService } from '../../common/supabase.client';
import { ProductLookupService } from '../../common/product-lookup.service';
import { canonicalizeProductQuery, normalizeProductName, normalizeProductUnit } from '../../common/product-name';
import {
  formatKgSucukPriceList,
  formatSapGramOptions,
  formatSapSucukPriceList,
  isSapProductRow,
  kgSucukRows,
  kgSucukVariantNames,
  productGram,
  sapSucukRows,
} from '../../common/sucuk-price-list';
import { ChannelHealthService } from '../../channel-health/channel-health.service';
import { parseBirthday, parseBirthdayIntent } from '../order-normalize';
import { resolveTextPayment, textPaymentPrompt, TextPaymentSettings } from './whatsapp-order';
import { generateSessionLabel, isResetCommand, isTestResetNoMemory } from '../../common/chat-session';
import { foldTr, isDekontSent } from '../../common/text-normalize';
import { normalizeWebsiteUrl } from '../../common/website';
import { cleanOptionalText } from '../../common/optional-text';
import { customerSalutation, inferCustomerGender } from '../../common/customer-salutation';
import { addressMissingPrompt, addressUnknownNote, expandAddressAbbreviations, formatAddressWithLocation, isBusinessAddressText, missingAddressParts, softMissingAddressParts, unknownAddressPartsFromContext, type AddressMissingPart } from '../../common/address';

export interface BrainInput {
  tenantId: string;
  channel: 'phone' | 'whatsapp' | 'sms' | 'instagram';
  channelSource?: string;
  phone: string;
  /** Instagram/kanal kimliği (örn. IGSID). Oturum anahtarı olarak kullanılır; gerçek telefon değildir. */
  channelUserId?: string;
  messages: { role: string; content: string }[];
  sessionId?: string;
  language?: string;
  /** Instagram polling/webhook: mesajda görsel/ek var (metin olmasa bile). */
  incomingAttachment?: boolean;
}

export interface BrainOutput {
  reply: string;
  confidence: number;
  orderCreated: boolean;
  orderId?: string;
  orderNumber?: string;
  sessionId: string;
  sessionLabel?: string;
  needsHuman: boolean;
  maintenanceMode: boolean;
  afterHours: boolean;
  duplicateWarning?: string;
  providerUsed?: string;
  intent?: string;
  orderAction?: string;
  complaintType?: string;
  complaintSeverity?: string;
  escalationLevel?: number;
  escalationReason?: string;
  recommendedAction?: string;
  sendWhatsapp?: boolean;
  whatsappMessage?: string;
  complaintCreated?: boolean;
  resetHistory?: boolean;
  sessionClosed?: boolean;
}

interface BrainSessionState {
  skipMemory?: boolean;
  birthdaySaved?: boolean;
  businessConfirmed?: boolean;
  companyName?: string;
  identityNumber?: string;
  taxOffice?: string;
  customerName?: string;
  phone?: string;
  address?: string;
  addressUnknownParts?: AddressMissingPart[];
  doorNumberAsked?: boolean;
  city?: string;
  district?: string;
  payment?: string;
  paymentRaw?: string;
  paymentGroup?: 'on_delivery' | 'iban';
  pendingUpdate?: boolean;
  products?: { product_name: string; quantity: number; unit?: string }[];
  orderTargetId?: string | null;
  freeShippingUpsellSuggested?: boolean;
  upsellPending?: {
    productName: string;
    currentQty: number;
    targetQty: number;
    unit: string;
    threshold: number;
    thresholdType: 'weight' | 'quantity';
  };
  unitClarificationPending?: {
    kind: 'kangal_vs_kg' | 'sap_gram';
    quantity: number;
    kangalHint?: boolean;
    productName?: string;
  };
  postDekontInfoPending?: boolean;
  postDekontInfoOrderId?: string;
  birthdayAskViaWhatsApp?: boolean;
  birthdayAskViaWhatsAppOrderId?: string | null;
  productInfoFallbackAsked?: boolean;
  productImageRequestAsked?: boolean;
  productImageTicketCreated?: boolean;
  websiteRequestAsked?: boolean;
  websiteTicketCreated?: boolean;
  sapMissingAsked?: boolean;
  sapMissingTicketCreated?: boolean;
  wholesaleLeadCreated?: boolean;
  wholesaleInfoPending?: boolean;
  savedAddress?: string;
  savedCity?: string;
  addressConfirmationPending?: boolean;
  savedAddressRejected?: boolean;
  phoneRefusalPending?: boolean;
  manualOrderRequested?: boolean;
  birthdayDeclined?: boolean;
  qrPaymentRequested?: boolean;
}

const QR_PAYMENT_NOTE = 'Müşteri QR ile ödeme talebinde bulundu.';
const QR_PAYMENT_REPLY = 'Efendim bu konuda maalesef bir bilgim yok. Kargo firmaları bazen QR ile ödeme alabiliyor. Talebinizi not olarak ekledim.';

const NAME_TOKEN_REGEX = /^[A-Za-zÇĞİÖŞÜçğıöşü]+(?:['’\-][A-Za-zÇĞİÖŞÜçğıöşü]+)?$/;
const SALUTATION_WORDS = new Set(['bey', 'hanim', 'hanım', 'efendim']);
const NAME_STOP_WORDS = new Set([
  'apartman', 'apartmani', 'apartmanı', 'mahalle', 'mahallesi', 'sokak', 'sokagi', 'sokağı',
  'cadde', 'caddesi', 'bulvar', 'bulvari', 'bulvarı', 'site', 'sitesi', 'blok', 'kat', 'daire',
  'kapi', 'kapı', 'no', 'ilce', 'ilçe', 'il', 'sehir', 'şehir', 'adres', 'adresi', 'kargo',
  'kargoya', 'kargola', 'siparis', 'sipariş', 'siparisi', 'siparişi', 'siparisin', 'siparişin',
  'istiyorum', 'istiyoruz', 'istemiyorum', 'almak', 'alacagim', 'alacağım', 'ver', 'verin',
  'gonder', 'gönder', 'gonderin', 'gönderin', 'lutfen', 'lütfen', 'kg', 'kilo', 'kilogram',
  'gram', 'gr', 'adet', 'tane', 'paket', 'sap', 'sucuk', 'pastirma', 'pastırma', 'kavurma',
  'kangal', 'dana', 'acili', 'acılı', 'acisiz', 'acısız', 'pilic', 'piliç', 'peynir', 'kaymak',
  'normal', 'cocuk', 'cocuklar', 'kasap', 'parmak', 'tatli', 'tatlı', 'acı', 'aci',
  'fiyat', 'tutar', 'toplam', 'kac', 'kaç', 'para', 'ne', 'kadar', 'nedir', 'nasil', 'nasıl',
  'nerede', 'hangi', 'merhaba', 'selam', 'tesekkur', 'teşekkür', 'tesekkurler', 'teşekkürler',
  'tamam', 'tamamdir', 'tamamdır', 'evet', 'hayir', 'hayır', 'yok', 'var', 'mi', 'mu', 'musun',
  'misin', 'miyim', 'icin', 'için', 'bir', 'bu', 'su', 'şu', 've', 'ile', 'ama', 'cok', 'çok',
  'daha', 'en', 'de', 'da', 'ki', 'bey', 'hanim', 'hanım', 'efendim', 'degil', 'değil',
  'secenek', 'seçenek', 'secenekler', 'seçenekler', 'neler', 'cesit', 'çeşit', 'cesitler', 'çeşitler',
  'liste', 'listesi', 'bilgi', 'bilgiler', 'fiyatlar', 'soru', 'sorular', 'katalog', 'marka',
]);

function foldNameKey(value: string): string {
  return foldTr(value).replace(/[^a-z]/g, '');
}

function isNameToken(token: string): boolean {
  const clean = String(token || '').trim();
  if (!clean || clean.length < 2) return false;
  if (!NAME_TOKEN_REGEX.test(clean)) return false;
  return !NAME_STOP_WORDS.has(foldNameKey(clean));
}

function titleCaseTr(value: string): string {
  return String(value || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const lower = token.toLocaleLowerCase('tr-TR');
      return lower.charAt(0).toLocaleUpperCase('tr-TR') + lower.slice(1);
    })
    .join(' ');
}

function validNameTokens(value: string): string[] {
  return String(value || '').trim().split(/\s+/).filter(Boolean).filter((t) => isNameToken(t));
}

function extractFullNameCandidate(message: string): string | null {
  const cleaned = String(message || '')
    .trim()
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’.,!;:]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned || /[\d?]/.test(cleaned) || /https?:\/\/|www\.|@/i.test(cleaned)) return null;
  const tokens = cleaned.split(/\s+/);
  if (tokens.length < 2 || tokens.length > 4) return null;
  if (!tokens.every(isNameToken)) return null;
  return titleCaseTr(tokens.join(' '));
}

function extractSingleNameCandidate(message: string): string | null {
  const cleaned = String(message || '')
    .trim()
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’.,!;:]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned || /\s/.test(cleaned) || /[\d?]/.test(cleaned) || /https?:\/\/|www\.|@/i.test(cleaned)) return null;
  if (!isNameToken(cleaned)) return null;
  return titleCaseTr(cleaned);
}

function parseSaleTypes(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).toUpperCase());
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((v) => String(v).toUpperCase()) : [];
    } catch {
      return raw.split('/').map((v) => v.trim().toUpperCase()).filter(Boolean);
    }
  }
  return [];
}

export interface CallSummary {
  success: boolean;
  productCount: number;
  products: string[];
  paymentMethod: string;
  address: string;
  customerName: string;
  durationSeconds: number;
  sentiment: 'HAPPY' | 'NEUTRAL' | 'UNHAPPY' | 'ANGRY';
  sentimentScore: number;
  aiErrors: string[];
  needsHuman: boolean;
  shortSummary: string;
}

@Injectable()
export class AiBrainService {
  private readonly logger = new Logger(AiBrainService.name);

  constructor(
    private readonly aiFactory: AiProviderFactory,
    private readonly promptEngine: PromptEngineService,
    private readonly parser: AiParserService,
    private readonly validator: OrderValidatorService,
    private readonly audit: AiAuditService,
    private readonly orderEngine: OrderEngineService,
    private readonly pricing: OrderPricingService,
    private readonly cargoTracking: CargoTrackingService,
    private readonly supabase: SupabaseService,
    private readonly complaintProcessor: ComplaintProcessorService,
    private readonly channelHealth: ChannelHealthService,
    private readonly productLookup: ProductLookupService,
  ) {}

  async process(input: BrainInput): Promise<BrainOutput> {
    const start = Date.now();
    let sessionId = input.sessionId;
    const sessionPhone = input.channelUserId || input.phone;
    const lastMessage = input.messages[input.messages.length - 1]?.content || '';

    const settings = await this.getSettings(input.tenantId);

    // Step 1: Maintenance Check
    if (settings?.maintenanceMode) {
      return {
        reply: settings.maintenanceMessage || 'Şu an sipariş hizmetimiz geçici olarak kullanılamamaktadır.',
        confidence: 0, orderCreated: false,
        sessionId: sessionId || 'maintenance',
        needsHuman: false, maintenanceMode: true, afterHours: false,
      };
    }

    // Step 2: Business Hours Check
    if (settings?.businessHoursEnabled && !this.isWithinBusinessHours(settings)) {
      return {
        reply: settings.afterHoursMessage || 'Siparişinizi not alıyorum. Mesai saatleri içinde onaylanacaktır.',
        confidence: 50, orderCreated: false,
        sessionId: sessionId || 'after-hours',
        needsHuman: false, maintenanceMode: false, afterHours: true,
      };
    }

    // Step 3: Duplicate Detection
    const duplicateWarning = await this.checkDuplicate(input);
    if (duplicateWarning) {
      this.logger.warn(`Duplicate detected: ${duplicateWarning}`);
    }

    // Step 4: Session Management
    if (!sessionId) {
      sessionId = await this.createSession(input.tenantId, input.channel, sessionPhone, input.channelSource);
    }

    // "Yeni sipariş / sıfırla / baştan" komutu: yeni ve temiz bir oturum aç,
    // böylece her siparişin audit/transkripti ayrı olur (panel karışmaz).
    if (isResetCommand(lastMessage)) {
      const skipMemory = isTestResetNoMemory();
      const greetingName = skipMemory ? undefined : await this.getCustomerName(input.tenantId, input.phone);
      const newSessionId = await this.createSession(
        input.tenantId,
        input.channel,
        sessionPhone,
        input.channelSource,
      );
      if (skipMemory) {
        await this.supabase.db
          .from('conversation_sessions')
          .update({ session_data: { skipMemory: true } })
          .eq('id', newSessionId);
      }
      const { data: resetSessionRow } = await this.supabase.db
        .from('conversation_sessions')
        .select('status, order_id')
        .eq('id', sessionId)
        .maybeSingle();
      const preserveCompletedOrderSession = String(resetSessionRow?.status || '') === 'completed'
        || !!resetSessionRow?.order_id;
      if (!preserveCompletedOrderSession) {
        await this.endSession(sessionId, 'reset');
      }
      // Aynı telefon/kanaldaki DİĞER aktif oturumları da kapat (eski hatırlatma kaynağı kalmasın).
      await this.supabase.db
        .from('conversation_sessions')
        .update({
          status: 'failed',
          end_reason: 'reset',
          ended_at: new Date().toISOString(),
        })
        .eq('tenant_id', input.tenantId)
        .eq('phone', sessionPhone)
        .eq('channel', input.channel)
        .eq('status', 'active')
        .neq('id', newSessionId);
      this.logger.log(`Session reset by command: ${sessionId} -> ${newSessionId} (skipMemory=${skipMemory})`);
      return {
        reply: greetingName
          ? `Merhaba ${greetingName}, yeni siparişinizi alabilirim. Ne almak istersiniz?`
          : 'Merhaba, yeni siparişinizi alabilirim. Ne almak istersiniz?',
        confidence: 100,
        orderCreated: false,
        sessionId: newSessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        resetHistory: true,
      };
    }

    // Oturumda sipariş varsa idempotency uygulanır; ancak order_action="new" ise yeni sipariş açılabilir.
    const sessionState = await this.getSessionState(sessionId);
    if (!sessionState.skipMemory) {
      const savedProfile = await this.getSavedCustomerProfile(input.tenantId, input.phone);
      if (savedProfile) {
        if (!sessionState.customerName && savedProfile.name) sessionState.customerName = savedProfile.name;
        if (!sessionState.savedAddressRejected) {
          if (!sessionState.savedAddress && savedProfile.address) sessionState.savedAddress = savedProfile.address;
          if (!sessionState.savedCity && savedProfile.city) sessionState.savedCity = savedProfile.city;
        }
      }
    }
    const hadCompleteNameAtStart = this.isCompleteCustomerName(sessionState.customerName);
    const sessionOrderId = await this.getSessionOrderId(sessionId);
    const isWhatsApp = input.channel === 'whatsapp';
    // WhatsApp testinde yeni oturum ilk siparişa kadar taze sayılır; telefon davranışı korunur.
    const freshSession = sessionState.skipMemory === true && (!isWhatsApp || !sessionOrderId);
    const recentOrder = await this.orderEngine.findRecentOrderByPhone(input.tenantId, input.phone);
    const existingOrderId = freshSession && !isWhatsApp ? undefined : sessionOrderId;
    // Test/no-memory oturumunda `freshSession` true kalsa bile bu oturumda oluşmuş
    // siparişi idempotency için kullan. Aksi halde aynı sipariş ikinci kez açılabilir.
    const sessionHasOrder = !!(sessionOrderId || sessionState.orderTargetId);
    const orderContextId = existingOrderId || sessionOrderId || sessionState.orderTargetId || undefined;
    const explicitOrderUpdate = /(sipari[şs](?:i|imi|ime|im)?[^.!?\n]{0,40}(?:ekle|ilave|g[üu]ncelle|guncelle|d[üu]zenle|duzenle|de[ğg]i[şs]tir|degistir)|(?:mevcut|önceki|onceki)\s+sipari[şs]|(?:ürün|urun|kalem|miktar)[^.!?\n]{0,30}(?:ekle|ilave|art[ıi]r|azalt)|[^.!?\n]{0,20}\b(?:ekle|ekleyelim|ilave\s+et)\b|g[üu]ncelle\b|guncelle\b)/i;
    const updateRequest = !!recentOrder &&
      (sessionHasOrder || /(mevcut\s+sipari[şs]|sipari[şs]ime|siparisime|sipari[şs]imi|siparisimi|önceki\s+sipari[şs]|onceki\s+siparis)/i.test(lastMessage)) &&
      explicitOrderUpdate.test(lastMessage);
    const newOrderRequest = /(yeni\s+sipariş|yeni\s+siparis|ayrı\s+sipariş|ayri\s+siparis|başka\s+sipariş|baska\s+siparis)/i.test(lastMessage);
    // Taze WhatsApp oturumunda her turda taslagi sifirlama. Aksi halde
    // "Havale" secildikten sonraki onay mesajinda payment/address kaybolur.
    const hasDraft = !!(
      sessionState.products?.length ||
      sessionState.payment ||
      sessionState.paymentRaw ||
      sessionState.paymentGroup ||
      sessionState.address ||
      sessionState.city ||
      sessionState.district
    );
    if (newOrderRequest || (isWhatsApp && freshSession && !updateRequest && !hasDraft)) {
      sessionState.orderTargetId = null;
      sessionState.pendingUpdate = false;
      sessionState.products = [];
      sessionState.payment = undefined;
      sessionState.paymentRaw = undefined;
      sessionState.paymentGroup = undefined;
      sessionState.address = undefined;
      sessionState.addressUnknownParts = [];
      sessionState.doorNumberAsked = false;
      sessionState.city = undefined;
      sessionState.district = undefined;
      sessionState.freeShippingUpsellSuggested = false;
      sessionState.wholesaleLeadCreated = false;
      sessionState.wholesaleInfoPending = false;
      sessionState.productImageRequestAsked = false;
      sessionState.productImageTicketCreated = undefined;
      sessionState.websiteRequestAsked = false;
      sessionState.websiteTicketCreated = undefined;
      sessionState.sapMissingAsked = false;
      sessionState.sapMissingTicketCreated = undefined;
      sessionState.addressConfirmationPending = false;
      sessionState.savedAddress = undefined;
      sessionState.savedCity = undefined;
      sessionState.savedAddressRejected = false;
      await this.patchSessionState(sessionId, {
        orderTargetId: null,
        pendingUpdate: false,
        products: [],
        payment: '',
        paymentRaw: '',
        paymentGroup: undefined,
        address: '',
        addressUnknownParts: [],
        doorNumberAsked: false,
        city: '',
        district: '',
        freeShippingUpsellSuggested: false,
        wholesaleLeadCreated: false,
        wholesaleInfoPending: false,
        productImageRequestAsked: false,
        productImageTicketCreated: undefined,
        websiteRequestAsked: false,
        websiteTicketCreated: undefined,
        sapMissingAsked: false,
        sapMissingTicketCreated: undefined,
        addressConfirmationPending: false,
        savedAddress: undefined,
        savedCity: undefined,
        savedAddressRejected: false,
      });
    } else if (updateRequest) {
      sessionState.orderTargetId = existingOrderId || recentOrder?.id || sessionState.orderTargetId || null;
      sessionState.pendingUpdate = true;
      await this.patchSessionState(sessionId, { orderTargetId: sessionState.orderTargetId || null, pendingUpdate: true });
    }
    const contextOrder = isWhatsApp && freshSession && !updateRequest
      ? undefined
      : orderContextId
        ? await this.getOrderContext(orderContextId)
        : recentOrder;
    let orderStatus = String(contextOrder?.status || '');
    let cargoStatus = String(contextOrder?.cargo_status || '');

    // Kargo gerçekten çıkmış mı? Takip varsa ve mesaj sipariş/kargo ile ilgiliyse canlı sorgula.
    if (
      contextOrder?.id &&
      contextOrder?.tracking_number &&
      contextOrder?.cargo_company &&
      this.shouldCheckCargo(lastMessage)
    ) {
      try {
        const cargoResult = await this.cargoTracking.checkOrderStatus(
          input.tenantId,
          String(contextOrder.cargo_company),
          String(contextOrder.tracking_number),
          String(contextOrder.id),
        );
        if (cargoResult?.status) cargoStatus = String(cargoResult.status);
      } catch (e) {
        this.logger.warn(`Cargo pre-check failed: ${(e as Error).message}`);
      }
    }

    const lastOrder = contextOrder
      ? {
          orderNumber: contextOrder.order_number ? String(contextOrder.order_number) : undefined,
          status: orderStatus || undefined,
          cargoStatus: cargoStatus || undefined,
          cargoCompany: contextOrder.cargo_company ? String(contextOrder.cargo_company) : undefined,
          trackingNumber: contextOrder.tracking_number
            ? String(contextOrder.tracking_number)
            : undefined,
          totalPrice: Number(contextOrder.total_price || 0) || undefined,
          paymentMethod: contextOrder.payment_method
            ? String(contextOrder.payment_method)
            : undefined,
          paymentStatus: contextOrder.payment_status
            ? String(contextOrder.payment_status)
            : undefined,
          createdAt: contextOrder.created_at ? String(contextOrder.created_at) : undefined,
          updatable: this.isOrderUpdatable({ status: orderStatus, cargoStatus }),
        }
      : undefined;
    const existingOrderNumber = lastOrder?.orderNumber;

    // Yan soru/komut handler'ları LLM'den önce dönebilir; bekleyen isim sorusu
    // ile aynı mesajda gelen ad-soyadı kaybolmadan kaydet.
    await this.maybeCaptureNameFromMixedMessage(input, lastMessage, sessionId, sessionState);

    const unitClarificationReply = await this.maybeHandleUnitClarification(
      input,
      lastMessage,
      sessionId,
      sessionState,
      duplicateWarning,
    );
    if (unitClarificationReply) return unitClarificationReply;

    // Step 4.5: Dekont alındı tespiti — müşteri "ödedim / dekont attım" beyan ederse,
    // bekleyen IBAN siparişi varsa otomatik esnaf bildirimi tetiklenir (AI çağrısı yapılmaz).
    const dekontReply = await this.maybeHandleDekont(input, lastMessage, sessionId);
    if (dekontReply) return dekontReply;

    // Dekont görseli sonrası ilk kısa cevapta sipariş no + doğum günü sorusunu bir kez ilet.
    const postDekontReply = await this.maybeHandlePostDekontInfo(
      input,
      lastMessage,
      sessionId,
      sessionState,
      duplicateWarning,
    );
    if (postDekontReply) return postDekontReply;

    const instagramPhoneReply = await this.maybeHandleInstagramPhoneRefusal(
      input,
      lastMessage,
      sessionId,
      sessionState,
      settings,
      duplicateWarning,
    );
    if (instagramPhoneReply) return instagramPhoneReply;

    // Kargo ücretsiz teklifine "tamam/evet/olur" gibi kısa onayları deterministik uygula.
    const upsellReply = await this.maybeHandlePendingUpsell(
      input,
      lastMessage,
      sessionId,
      sessionState,
      duplicateWarning,
    );
    if (upsellReply) return upsellReply;

    // Görsel/ek geldi ama bekleyen dekont değilse sessiz kalma; kibar bir karşılama dön.
    if (input.incomingAttachment && !isDekontSent(lastMessage)) {
      return {
        reply: 'Görselinizi aldım efendim. Şu an görsel içeriğini inceleyemiyorum; siparişinizle ilgili nasıl yardımcı olabilirim?',
        confidence: 100,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        intent: 'PRODUCT_INFO',
      };
    }

    const smsOriginBirthdayReply = await this.maybeHandleSmsOriginBirthday(
      input,
      lastMessage,
      sessionId,
      sessionState,
      orderContextId,
      duplicateWarning,
    );
    if (smsOriginBirthdayReply) return smsOriginBirthdayReply;

    const cancelReply = await this.maybeHandleCancellation(
      input,
      lastMessage,
      sessionId,
      orderContextId,
    );
    if (cancelReply) return cancelReply;

    await this.maybeConfirmSavedAddress(input, lastMessage, sessionId, sessionState);

    const postOrderAckReply = await this.maybeHandlePostOrderShortAck(
      input,
      lastMessage,
      sessionId,
      orderContextId,
      duplicateWarning,
    );
    if (postOrderAckReply) return postOrderAckReply;

    const closingReply = await this.maybeHandleTextClosing(input, lastMessage, sessionId, duplicateWarning);
    if (closingReply) return closingReply;

    const paymentMethodDiscountReply = await this.maybeHandlePaymentMethodDiscountQuestion(
      input,
      lastMessage,
      sessionId,
      duplicateWarning,
    );
    if (paymentMethodDiscountReply) return paymentMethodDiscountReply;

    const pendingIbanReply = await this.maybeHandlePendingIbanAck(input, lastMessage, sessionId, duplicateWarning);
    if (pendingIbanReply) return pendingIbanReply;

    const qrPaymentReply = await this.maybeHandleQrPaymentRequest(
      input,
      lastMessage,
      sessionId,
      sessionState,
      orderContextId,
      duplicateWarning,
    );
    if (qrPaymentReply) return qrPaymentReply;

    const infoOrLinkReply = await this.maybeHandleInfoOrLinkRequest(
      input,
      lastMessage,
      sessionId,
      sessionState,
      settings,
      duplicateWarning,
    );
    if (infoOrLinkReply) return infoOrLinkReply;

    const missingSapReply = await this.maybeHandleMissingSapRequest(
      input,
      lastMessage,
      sessionId,
      sessionState,
      duplicateWarning,
    );
    if (missingSapReply) return missingSapReply;

    const wholesaleInfoReply = await this.maybeHandleWholesaleInfoRequest(
      input,
      lastMessage,
      sessionId,
      sessionState,
      duplicateWarning,
    );
    if (wholesaleInfoReply) return wholesaleInfoReply;

    const priceListReply = await this.maybeHandleProductPriceList(
      input,
      lastMessage,
      sessionId,
      duplicateWarning,
    );
    if (priceListReply) return priceListReply;

    const paymentInfoRequestReply = await this.maybeHandlePaymentInfoRequest(
      input,
      lastMessage,
      sessionId,
      orderContextId,
      duplicateWarning,
    );
    if (paymentInfoRequestReply) return paymentInfoRequestReply;

    const birthdayReply = await this.maybeHandleBirthdayFollowUp(input, lastMessage, sessionId, duplicateWarning);
    if (birthdayReply) return birthdayReply;

    const discountReply = await this.maybeHandleInstagramDiscountQuestion(input, lastMessage, sessionId);
    if (discountReply) return discountReply;

    const cargoReply = await this.maybeHandleCargoQuestion(
      input,
      lastMessage,
      sessionId,
      orderContextId,
      contextOrder,
      sessionState.products,
      settings,
      duplicateWarning,
    );
    if (cargoReply) return cargoReply;

    const paymentFeeReply = await this.maybeHandlePaymentFeeQuestion(input, lastMessage, sessionId, duplicateWarning);
    if (paymentFeeReply) return paymentFeeReply;

    // Step 5: Prompt
    const tenantName = await this.getTenantName(input.tenantId);
    const skipMemory = await this.getSkipMemory(sessionId);
    const paymentState = orderContextId
      ? await this.getOrderPaymentState(orderContextId)
      : { pendingDekont: false, dekontReceived: false };
    const { pendingDekont, dekontReceived } = paymentState;

    const promptCtx: PromptContext = {
      tenantId: input.tenantId,
      tenantName,
      customerPhone: skipMemory ? undefined : input.phone,
      channel: input.channel,
      currentState: this.detectState(input.messages),
      skipMemory,
      birthdaySaved: sessionState.birthdaySaved === true,
      pendingDekont,
      dekontReceived,
      lastOrder,
    };

    const systemPrompt = await this.promptEngine.buildSystemPrompt(promptCtx);
    const outputFormat = this.promptEngine.getOutputFormat();
    const draftStatePrompt = this.buildDraftStatePrompt(sessionState);
    const fullPrompt = [systemPrompt, draftStatePrompt, '', outputFormat].filter(Boolean).join('\n');

    // Step 6: AI Call (failover)
    const provider = this.aiFactory.getProvider(settings?.aiProvider || undefined);
    const effectiveProvider = settings?.aiProvider || 'deepseek';

    // JSON mode + duz metin asistan gecmisi DeepSeek'te bosluk dondurebiliyor.
    // Bu yuzden gecmisi audit'lerdeki YAPISAL parsed_json ile veriyoruz.
    const structuredHistory = await this.getStructuredHistory(sessionId);
    const aiMessages = structuredHistory.length > 0
      ? [
          { role: 'system' as const, content: fullPrompt },
          ...structuredHistory,
          { role: 'user' as const, content: lastMessage },
        ]
      : [
          { role: 'system' as const, content: fullPrompt },
          ...input.messages.map((m) => {
            const role = (m.role === 'customer' || m.role === 'user' ? 'user' : 'assistant') as
              | 'user'
              | 'assistant';
            const content = role === 'assistant' ? JSON.stringify({ reply: m.content }) : m.content;
            return { role, content };
          }),
        ];

    let response;
    let providerUsed = effectiveProvider;
    try {
      const result = await this.aiFactory.completeWithFailover({
        messages: aiMessages, temperature: 0.3,
        model: settings?.aiModel || undefined,
        jsonMode: true,
        maxTokens: 2048,
      });
      response = result.result;
      providerUsed = result.providerUsed;
    } catch (err) {
      this.logger.error(`AI failed: ${(err as Error).message}`);
      await this.audit.log({
        tenantId: input.tenantId, sessionId,
        model: providerUsed, provider: providerUsed,
        systemPrompt: fullPrompt, userMessage: lastMessage,
        success: false, errorMessage: (err as Error).message,
      });
      // Kanal sağlığı: AI cevap üretemedi (en kritik arıza)
      await this.channelHealth.record(input.tenantId, 'ai', false, { error: (err as Error).message, errorCode: 'AI_FAILED' });
      await this.endSession(sessionId, 'error');
      return {
        reply: 'Şu anda teknik bir sorun yaşıyorum. Lütfen kısa süre sonra tekrar arayın.',
        confidence: 0, orderCreated: false, sessionId,
        needsHuman: true, maintenanceMode: false, afterHours: false,
        duplicateWarning, providerUsed,
      };
    }

    const latency = Date.now() - start;

    // Kanal sağlığı: AI başarılı cevap üretti (sessizlik tespiti için son başarı zamanı)
    await this.channelHealth.record(input.tenantId, 'ai', true);

    // Step 7: Parse
    const parsed = this.parser.parseAiResponse(response.content);
    parsed.channel = input.channel;
    const orderAction = String(parsed.orderAction || '').toLowerCase();
    const infoRequest = this.isInfoRequest(parsed, lastMessage);
    // Model, sipariş sonrası "kolay gelsin" gibi mesajlarda da new dönebiliyor.
    // Mevcut sipariş varken yeni sipariş ancak kullanıcı açıkça isterse açılır.
    const wantsNew =
      orderAction === 'new' &&
      (newOrderRequest ||
        (isWhatsApp
          ? freshSession
          : (!existingOrderId && !sessionState.orderTargetId && !recentOrder)));
    const wantsUpdate = orderAction === 'update';

    // IBAN dekontu beklenirken doğum günü/numara söylenmesin (model prompt kuralını atlarsa).
    // Yeni sipariş niyetinde eski siparişin dekont durumu yeni cevabı etkilemesin.
    if (!wantsNew && pendingDekont && parsed.reply) {
      parsed.reply = this.stripPendingDekontReply(parsed.reply);
    }
    // Dekont zaten alındıysa "dekontu iletin" tekrarını temizle.
    if (!wantsNew && dekontReceived && parsed.reply) {
      parsed.reply = this.stripDekontReceivedReply(parsed.reply);
    }

    const hasName = !!(parsed.customer?.name);
    const hasAddress = !!parsed.address;
    const hasProducts = !!(parsed.products && parsed.products.length > 0);
    const hasPhone = !!parsed.customer?.phone;
    const hasPayment = !!parsed.payment;

    let computedConfidence = 0;
    if (hasProducts) computedConfidence += 30;
    if (parsed.products && parsed.products.every((p: { quantity?: number }) => p.quantity && p.quantity > 0)) computedConfidence += 20;
    if (hasName) computedConfidence += 15;
    if (hasAddress) computedConfidence += 15;
    if (hasPhone) computedConfidence += 10;
    if (hasPayment) computedConfidence += 10;
    if (parsed.confirmed) computedConfidence += 10;

    const finalConfidence = Math.min(computedConfidence, 100);
    parsed.confidence = finalConfidence;

    // Step 8: Validate (Order Engine'den once!)
    // Odeme telefon kanaliyla ayni sekilde normalize edilir (KAPIDA_KART, CASH_ON_DELIVERY, IBAN...).
    const paymentWordsInMessage = /(kap.?da|nakit|kart|kredi|havale|iban|eft|link|online|web|paytr|iyzico)/i.test(lastMessage);
    const parsedPaymentRaw = String(parsed.payment || '').trim();
    const sessionPayment = String(sessionState.payment || '').trim();
    const sessionPaymentReady = !!sessionPayment && !/^unknown$/i.test(sessionPayment);
    // "Onaylıyorum/Tamam" turunda AI odeme alanini tekrar tahmin edip
    // kapida_kart gibi kesin secimi cash_on_delivery'ye cevirebiliyor.
    // Yeni bir odeme terimi yoksa oturumdaki kesin secim esas alinir.
    const paymentSourceRaw = String(
      (!paymentWordsInMessage && sessionPaymentReady ? sessionPayment : '') ||
      sessionState.paymentRaw ||
      (parsedPaymentRaw && !/^unknown$/i.test(parsedPaymentRaw) ? parsedPaymentRaw : '') ||
      sessionPayment ||
      '',
    ).trim();
    const paymentResolution = resolveTextPayment({
      raw: paymentSourceRaw,
      lastMessage,
      group: sessionState.paymentGroup,
      settings: (settings || {}) as TextPaymentSettings,
    });
    const normalizedPayment = paymentResolution.method;
    const paymentRawForState = paymentWordsInMessage && paymentResolution.status !== 'ready' ? lastMessage.trim() : undefined;
    const paymentGroupForState = paymentResolution.group;
    // AI bazen optional alanlari `null` dondurur; validator `undefined` bekler. Temizle.
    const rawCustomer = (parsed.customer || {}) as Record<string, unknown>;
    const address = expandAddressAbbreviations(
      String(parsed.address || rawCustomer.address || sessionState.address || '').trim(),
    );
    const city = String((parsed.customer as { city?: string } | undefined)?.city || rawCustomer.city || sessionState.city || '').trim();
    const district = String((parsed.customer as { district?: string } | undefined)?.district || rawCustomer.district || sessionState.district || '').trim();
    const companyName = cleanOptionalText(rawCustomer.company_name)
      || cleanOptionalText(rawCustomer.companyName)
      || cleanOptionalText(sessionState.companyName);
    const identityNumber = cleanOptionalText(
      rawCustomer.identity_number || rawCustomer.identityNumber || sessionState.identityNumber || '',
    ).replace(/[^\d]/g, '');
    const taxOffice = cleanOptionalText(rawCustomer.tax_office)
      || cleanOptionalText(rawCustomer.taxOffice)
      || cleanOptionalText(sessionState.taxOffice);
    const sessionProducts = (sessionState.products || []).filter(
      (p) => p && typeof p === 'object' && Boolean((p as { product_name?: unknown }).product_name),
    );
    const parsedProducts = parsed.products || [];
    const allowParsedProducts = parsedProducts.length > 0
      && (sessionProducts.length === 0 || this.messageMayChangeProducts(lastMessage));
    const effectiveProducts = (allowParsedProducts ? parsedProducts : sessionProducts)
      .map((p) => ({
        product_name: String(p.product_name || ''),
        quantity: Number(p.quantity) || 0,
        unit: p.unit,
      }));
    const nameRepair = input.channel === 'phone'
      ? null
      : this.repairCustomerName(rawCustomer.name, sessionState.customerName, lastMessage);
    const effectiveName = String(
      nameRepair
        ? (nameRepair.name || '')
        : (rawCustomer.name || sessionState.customerName || ''),
    ).trim();
    if (nameRepair?.repaired && effectiveName) {
      this.logger.log(
        `Customer name repaired (${nameRepair.reason}): raw="${String(rawCustomer.name || '')}" session="${String(sessionState.customerName || '')}" -> "${effectiveName}"`,
      );
      (parsed as unknown as Record<string, unknown>).nameRepair = {
        raw: String(rawCustomer.name || ''),
        session: String(sessionState.customerName || ''),
        repaired: effectiveName,
        reason: nameRepair.reason,
      };
    }
    const effectivePhone = String(rawCustomer.phone || input.phone || sessionState.phone || '').trim();
    const effectiveCustomer = {
      ...(parsed.customer || {}),
      name: effectiveName || undefined,
      phone: effectivePhone || undefined,
      address: address || undefined,
      city: city || undefined,
      district: district || undefined,
      company_name: companyName || undefined,
      identity_number: identityNumber || undefined,
      tax_office: taxOffice || undefined,
    };
    parsed.products = effectiveProducts;
    parsed.payment = normalizedPayment || (paymentResolution.status === 'none' ? parsed.payment : '');
    parsed.address = address || parsed.address;
    parsed.customer = effectiveCustomer as typeof parsed.customer;

    const wholesaleLeadReply = await this.maybeHandleWholesaleLead(
      input,
      parsed.products || [],
      sessionId,
      duplicateWarning,
    );
    if (wholesaleLeadReply) return wholesaleLeadReply;

    const businessConfirmed =
      sessionState.businessConfirmed === true ||
      !!companyName ||
      isBusinessAddressText(lastMessage) ||
      isBusinessAddressText(String(parsed.notes || ''));
    const validatorCustomer = {
      name: effectiveName,
      phone: effectivePhone,
      address: address || undefined,
      city: city || undefined,
      district: district || undefined,
      company_name: companyName || undefined,
      identity_number: identityNumber || undefined,
      tax_office: taxOffice || undefined,
    };

    // Metin kanallarinda "evet/tamam" tek basina final onay degildir; once son
    // asistan mesaji acikca siparis onayi istemis olmalidir. Telefon akisinda
    // mesaj gecmisi olmadigi icin eski davranis korunur.
    const lastAssistantText = [...input.messages]
      .reverse()
      .find((m) => m.role === 'assistant')?.content || '';
    const awaitingFinalConfirmation = input.channel === 'phone' ||
      /(sipari[s\u015f]inizi onayl[i\u0131]yor musunuz|sipari[s\u015f]i onayl[i\u0131]yor musunuz|sipari[s\u015f]inizi olu[s\u015f]tural[i\u0131]m m[i\u0131]|sipari[s\u015f]i olu[s\u015f]tural[i\u0131]m m[i\u0131]|onayl[i\u0131]yor musunuz)/i.test(lastAssistantText);
    const negativeConfirmation = /(onaylam|istemiyorum|vazge)/i.test(lastMessage);
    const affirmation = !negativeConfirmation && awaitingFinalConfirmation &&
      /(onay|kabul|evet|tamam|olur|olu[s\u015f]tur|olustur)/i.test(lastMessage);
    const explicitCreate = affirmation;
    const userWantsFinal = affirmation || explicitCreate;
    const aiWantsFinal = /(siparişiniz oluşturuldu|siparişinizi oluşturuyorum|onayınızla siparişinizi oluşturuyorum|son bir kez|onaylıyor musunuz|onaylıyorsanız siparişinizi oluşturuyorum)/i.test(
      parsed.reply || '',
    );
    // Sipariş sonrası "2 kg -> 3 kg" gibi değişiklikte AI bazen
    // order_action=update döndürmüyor. Fiyat/özet sonrası "tamam" cevabı
    // mevcut siparişi güncelleme onayı sayılır; orderDiffers gerçek farkı doğrular.
    const postOrderUpdateCandidate =
      !!orderContextId &&
      !wantsNew &&
      !negativeConfirmation &&
      /(onay|kabul|evet|tamam|olur|peki)/i.test(lastMessage) &&
      /(toplam|sipari\u015f \u00f6zeti|siparis ozeti|kg|kilo|adet)/i.test(lastAssistantText);
    if (userWantsFinal || postOrderUpdateCandidate) parsed.confirmed = true;
    else parsed.confirmed = false;
    const finalIntent = parsed.confirmed || aiWantsFinal || userWantsFinal;

    const unknownAddressNote = addressUnknownNote(lastMessage, lastAssistantText);
    if (unknownAddressNote) {
      parsed.notes = [String(parsed.notes || '').trim(), unknownAddressNote].filter(Boolean).join(' ');
    }
    const knownUnknownParts = (input.channel === 'instagram' || input.channel === 'whatsapp')
      ? Array.from(
          new Set([...(sessionState.addressUnknownParts || []), ...unknownAddressPartsFromContext(lastMessage, lastAssistantText)]),
        )
      : [];

    const previousProductFingerprint = this.productsFingerprint(sessionState.products || []);
    const previousCustomerName = String(sessionState.customerName || '').trim();
    const nameChanged = !!effectiveName && effectiveName !== previousCustomerName;
    const nameJustCompleted = !!effectiveName && this.isCompleteCustomerName(effectiveName) && !hadCompleteNameAtStart;
    const invalidNameCleared = !effectiveName && !!String(sessionState.customerName || '').trim();
    if (businessConfirmed || address || city || district || effectiveProducts.length || normalizedPayment || paymentRawForState || paymentGroupForState || nameChanged || invalidNameCleared || companyName || identityNumber || taxOffice || (input.channel === 'instagram' && effectivePhone)) {
      await this.patchSessionState(sessionId, {
        ...(businessConfirmed ? { businessConfirmed: true } : {}),
        ...(companyName ? { companyName } : {}),
        ...(identityNumber ? { identityNumber } : {}),
        ...(taxOffice ? { taxOffice } : {}),
        ...(effectiveName ? { customerName: effectiveName } : invalidNameCleared ? { customerName: '' } : {}),
        ...(input.channel === 'instagram' && effectivePhone ? { phone: effectivePhone, phoneRefusalPending: false, manualOrderRequested: false } : {}),
        ...(knownUnknownParts.length ? { addressUnknownParts: knownUnknownParts } : {}),
        ...(address ? { address } : {}),
        ...(city ? { city } : {}),
        ...(district ? { district } : {}),
        ...(normalizedPayment ? { payment: normalizedPayment, paymentRaw: '' } : {}),
        ...(paymentRawForState ? { paymentRaw: paymentRawForState } : {}),
        ...(paymentGroupForState ? { paymentGroup: paymentGroupForState } : {}),
        ...(effectiveProducts.length ? { products: effectiveProducts } : {}),
        ...(sessionState.savedAddress ? { savedAddress: sessionState.savedAddress } : {}),
        ...(sessionState.savedCity ? { savedCity: sessionState.savedCity } : {}),
      });
      if (effectiveName) sessionState.customerName = effectiveName;
    }

    const preliminaryProductsChanged = !!(parsed.products?.length)
      && this.productsFingerprint(parsed.products || []) !== previousProductFingerprint;
    const preliminaryQuantityMissing = this.hasMissingProductQuantity(parsed.products || []);
    const preliminaryFreeShippingOffer = preliminaryQuantityMissing ? null : await this.maybeBuildPreNameFreeShippingOffer({
      input,
      sessionId,
      sessionState,
      products: parsed.products || [],
      confirmed: !!parsed.confirmed,
      settings,
      orderContextId,
      productsChanged: preliminaryProductsChanged,
      productBlocked: false,
      infoRequest,
      closingMessage: false,
    });
    if (preliminaryFreeShippingOffer) {
      parsed.confirmed = false;
      parsed.reply = preliminaryFreeShippingOffer;
    } else if (!preliminaryQuantityMissing) {
      const savedAddressReply = await this.maybePromptSavedAddress(
        input,
        parsed.products || [],
        address,
        effectiveName,
        sessionState,
        sessionId,
        duplicateWarning,
        nameJustCompleted,
      );
      if (savedAddressReply) return savedAddressReply;
    }

    const missingAddress = missingAddressParts(address, city, district, {
      lastMessage,
      allowUnknown: true,
      businessHint: String(parsed.notes || ''),
      businessConfirmed,
      knownUnknownParts,
      optionalBuildingDetails: input.channel === 'whatsapp',
      softDoorNumber: input.channel === 'whatsapp' || input.channel === 'instagram',
    });
    const addressComplete = !!address && missingAddress.length === 0;
    const orderFlow = !!(parsed.products?.length || wantsNew || wantsUpdate || updateRequest);
    const quantityMissing = orderFlow && this.hasMissingProductQuantity(parsed.products || []);
    const foldedLastMessage = foldTr(lastMessage);
    const questionInMessage = /\?|(ne\s*zaman|nasil|nas\u0131l|ne\s*kadar|nerede|hangi|miyim|misin|m\u0131s\u0131n|musun|m\u00fcs\u00fcn)|\b(mi|mu|m\u00fc)\b/i.test(foldedLastMessage);
    const birthdayInMessage = /(do[g\u011f]um|birthday)/i.test(foldedLastMessage);
    const farewell = !questionInMessage && !birthdayInMessage &&
      /^\s*(te[s\u015f]ekk[u\u00fc]r|tesekkur|kolay\s+gelsin|iyi\s+g[u\u00fc]nler|iyi\s+gunler|g[o\u00f6]r[u\u00fc][s\u015f][u\u00fc]r[u\u00fc]z|gorusuruz|ho[s\u015f][c\u00e7]a\s+kal|hosca\s+kal|kendinize\s+iyi\s+bak)\b/i.test(foldedLastMessage);
    const explicitGoodbye = /^\s*(iyi\s+g[u\u00fc]nler|iyi\s+gunler|g[o\u00f6]r[u\u00fc][s\u015f][u\u00fc]r[u\u00fc]z|gorusuruz|ho[s\u015f][c\u00e7]a\s+kal|hosca\s+kal|kendinize\s+iyi\s+bak)\b/i.test(foldedLastMessage);
    const softClosing = /(^|\s)(yok|istemiyorum|gerek\s*yok|vazge[c\u00e7])\b/i.test(foldedLastMessage);
    const draftForClose = !sessionState.orderTargetId && !existingOrderId && !sessionState.pendingUpdate && !!(
      sessionState.products?.length ||
      sessionState.payment ||
      sessionState.address ||
      sessionState.city ||
      sessionState.district
    );
    let closingMessage = farewell && !affirmation;
    if (closingMessage && !explicitGoodbye && draftForClose) {
      closingMessage = false;
      parsed.confirmed = false;
      parsed.reply = 'Peki, sipari\u015finizi tamamlayal\u0131m m\u0131?';
    } else if (closingMessage) {
      parsed.confirmed = false;
      parsed.reply = 'Rica ederim, kolay gelsin.';
    }
    // Yalnizca musteri mesajindaki kapanis niyetine bak. AI'nin nezaket
    // cumlesindeki "tesekkur" ifadesi bu guard'i tetiklememeli.
    if (!explicitGoodbye && draftForClose && softClosing) {
      parsed.confirmed = false;
      parsed.reply = 'Peki, sipari\u015finizi tamamlayal\u0131m m\u0131?';
    }
    parsed.reply = this.stripBirthdayQuestion(parsed.reply, lastMessage);
    parsed.reply = this.stripRepeatedOrderCreated(parsed.reply, existingOrderNumber, lastMessage);
    if (!parsed.reply) {
      parsed.reply = closingMessage
        ? 'Rica ederim, size iyi g\u00fcnler dilerim.'
        : 'Anlayamad\u0131m efendim, nas\u0131l yard\u0131mc\u0131 olabilirim?';
    }
    const completeName = this.isCompleteCustomerName(effectiveName);
    const nameMissing = orderFlow && !completeName && !closingMessage && !infoRequest && !quantityMissing;
    if (nameMissing) {
      parsed.confirmed = false;
      const lastAskedName = /(ad[ıi]n[ıi]z[ıi].*soyad[ıi]n[ıi]z[ıi]|ad[ıi]n[ıi]z[ıi]\s+ve\s+soyad[ıi]n[ıi]z[ıi])/i.test(lastAssistantText);
      parsed.reply = lastAskedName
        ? 'Soyadınızı da alabilir miyim?'
        : 'Siparişi tamamlayabilmem için adınızı ve soyadınızı öğrenebilir miyim?';
    }
    const addressBlocked = orderFlow && completeName && !nameMissing && !addressComplete && !closingMessage && !infoRequest && !quantityMissing;
    if (addressBlocked) {
      parsed.confirmed = false;
      const gap = address ? addressMissingPrompt(missingAddress) : '';
      const addressPrompt = input.channel === 'whatsapp'
        ? 'Teslimat i\u00e7in mahalle, sokak/cadde, il\u00e7e ve il bilgilerini yazabilir misiniz? Apartman/i\u015fyeri, kap\u0131 no, kat/daire varsa ekleyebilirsiniz.'
        : 'Teslimat adresinizi alabilir miyim? Mahalle, sokak, apartman/i\u015fyeri, kap\u0131 no, il\u00e7e ve il bilgilerini birlikte yazabilirsiniz.';
      parsed.reply = address
        ? `${nameJustCompleted ? `${this.memnunOldumLine(effectiveName)} ` : ''}\u00dcr\u00fcnleriniz not al\u0131nd\u0131. Sipari\u015fi olu\u015fturmadan \u00f6nce adresi tamamlayal\u0131m. ${gap}`
        : `${nameJustCompleted ? `${this.memnunOldumLine(effectiveName)} ` : ''}${addressPrompt}`;
    }

    const instagramPhoneMissing =
      input.channel === 'instagram' &&
      orderFlow &&
      !closingMessage &&
      !nameMissing &&
      !infoRequest &&
      !addressBlocked &&
      !quantityMissing &&
      completeName &&
      !effectivePhone;
    if (instagramPhoneMissing) {
      parsed.confirmed = false;
      parsed.reply = `${nameJustCompleted ? `${this.memnunOldumLine(effectiveName)} ` : ''}Teslimat i\u00e7in telefon numaran\u0131z\u0131 alabilir miyim?`;
    }

    // Ürün adı ve birim doğrulaması: katalogda net eşleşmeyen veya satış tipi
    // olmayan birimle sipariş oluşmasını engelle; eşleşen adı kanonikleştir.
    let productBlocked = false;
    if (orderFlow && parsed.products?.length && !infoRequest && !closingMessage) {
      let blockReply = '';
      for (const p of parsed.products) {
        const rawName = String(p.product_name || '').trim();
        let unit = normalizeProductUnit(p.unit);
        const resolved = rawName ? await this.productLookup.findByName(input.tenantId, rawName) : null;
        if (!resolved) {
          productBlocked = true;
          const canonicalQuery = canonicalizeProductQuery(rawName);
          if (canonicalQuery === 'sucuk') {
            const activeRows = await this.productLookup.listActive(input.tenantId);
            const names = kgSucukVariantNames(activeRows);
            blockReply = names.length
              ? `Hangi sucuk çeşidini istersiniz? ${names.join(', ')} seçeneklerimiz var.`
              : 'Hangi sucuk çeşidini istersiniz?';
          } else {
            blockReply = rawName
              ? `"${rawName}" ürününü katalogda net olarak bulamadım. Hangi ürünü istediğinizi tekrar yazabilir misiniz?`
              : 'Hangi ürünü istediğinizi tekrar yazabilir misiniz?';
          }
          break;
        }
        const canonical = String(resolved.product_name || rawName).trim();
        const saleTypes = parseSaleTypes(resolved.sale_types);
        if (saleTypes.includes('PAKET') && ['ADET', 'TANE', 'SAP', 'KANGAL', 'BAG'].includes(unit)) {
          unit = 'PAKET';
        }
        if (saleTypes.length && !saleTypes.includes(unit)) {
          productBlocked = true;
          blockReply = `"${canonical}" için ${unit} satış tipi tanımlı değil. Kullanılabilir birim(ler): ${saleTypes.join(', ')}. Hangi birimden istersiniz?`;
          break;
        }
        p.product_name = canonical;
        p.unit = unit;
      }
      if (productBlocked) {
        parsed.confirmed = false;
        parsed.reply = blockReply;
      }
    }
    const productsChanged = !productBlocked
      && this.productsFingerprint(parsed.products || []) !== previousProductFingerprint;
    if (productBlocked && preliminaryFreeShippingOffer) {
      await this.patchSessionState(sessionId, { upsellPending: undefined, freeShippingUpsellSuggested: false });
      sessionState.upsellPending = undefined;
      sessionState.freeShippingUpsellSuggested = false;
    }

    // Kargo/toplamı yalnızca özet/onay/sipariş sonucu veya açık fiyat sorusunda göster.
    // Ürün ekleme ve adres sorularında her cevaba kargo/toplam ekleme.
    try {
      const asksPrice = /(fiyat|tutar|toplam|ne kadar|ka\u00e7 para|kac para)/i.test(lastMessage) &&
        !/(indirim|s[u\u00fc]rpriz|hediye)/i.test(lastMessage);
      const originalReply = String(parsed.reply || '');
      const isSummaryReply =
        /(sipari\u015f \u00f6zeti|sipari\u015finizi onayl\u0131yor musunuz|sipari\u015fi onayl\u0131yor musunuz|ben do\u011fru anlad\u0131ysam sipari\u015finizi olu\u015ftur|sipari\u015finizi olu\u015fturuyorum|onayl\u0131yor musunuz)/i.test(originalReply);
      const showPricing = !orderContextId && !missingAddress.length && !nameMissing && (parsed.confirmed || asksPrice || isSummaryReply);
      if (!showPricing) {
        parsed.reply = this.stripPricingSummary(parsed.reply);
        if (
          parsed.products?.length &&
          !quantityMissing &&
          !productBlocked &&
          !infoRequest
        ) {
          const repaired = await this.repairWholesalePricingReply(
            input.tenantId,
            originalReply,
            parsed.products,
          );
          if (repaired) parsed.reply = repaired;
        }
      } else {
        const quote = await this.pricing.quote(
          input.tenantId,
          (parsed.products || []).map((p) => ({
            product_name: String(p.product_name || ''),
            quantity: Number(p.quantity) || 0,
            unit: p.unit,
          })),
        );
        if (quote.items.length && quote.subtotal > 0) {
          parsed.reply = this.applyPricingSummary(
            parsed.reply,
            quote,
            input.channel === 'whatsapp' || input.channel === 'instagram',
          );
        }
      }
    } catch (e) {
      this.logger.warn(`Pricing summary failed: ${(e as Error).message}`);
    }

    if (preliminaryFreeShippingOffer && !productBlocked && !closingMessage && !infoRequest) {
      parsed.confirmed = false;
      parsed.reply = preliminaryFreeShippingOffer;
    }

    // Metin kanallarında ürün/miktar seçildikten hemen sonra, isim/adres
    // sormadan önce kampanya/ücretsiz kargo teklifini deterministik sun.
    const freeShippingOfferReply = quantityMissing ? null : await this.maybeBuildPreNameFreeShippingOffer({
      input,
      sessionId,
      sessionState,
      products: parsed.products || [],
      confirmed: !!parsed.confirmed,
      settings,
      orderContextId,
      productsChanged,
      productBlocked,
      infoRequest,
      closingMessage,
    });
    if (freeShippingOfferReply) {
      parsed.confirmed = false;
      parsed.reply = freeShippingOfferReply;
    }

    let softDoorPrompted = false;
    if (
      (input.channel === 'whatsapp' || input.channel === 'instagram') &&
      !orderContextId && !sessionState.orderTargetId &&
      orderFlow && completeName && !nameMissing && !addressBlocked && addressComplete &&
      !closingMessage && !infoRequest && !quantityMissing && !productBlocked &&
      !preliminaryFreeShippingOffer && !freeShippingOfferReply &&
      !sessionState.doorNumberAsked &&
      softMissingAddressParts(address, { lastMessage, knownUnknownParts }).includes('kapı no')
    ) {
      parsed.confirmed = false;
      parsed.reply = 'Teslimat adresinizde kapı no eksik görünüyor; biliyor musunuz? Bilmiyorsanız sorun değil, kuryeye not düşerim.';
      softDoorPrompted = true;
      await this.patchSessionState(sessionId, { doorNumberAsked: true });
      sessionState.doorNumberAsked = true;
    }

    const validation = this.validator.validate({
      customer: validatorCustomer,
      products: parsed.products,
      payment: normalizedPayment || 'cash_on_delivery',
      confirmed: parsed.confirmed,
      confidence: parsed.confidence,
      channel: input.channel,
    });

    // Dogum gunu her turda (varsa) musteriye yazilir (telefon kanalindaki set_birthday ile ayni).
    if (parsed.customer?.birthday) {
      await this.persistBirthday(
        input.tenantId,
        parsed.customer?.phone || input.phone || sessionState.phone || '',
        parsed.customer.birthday,
        sessionId,
      );
    }

    // Step 9: Audit
    await this.audit.log({
      tenantId: input.tenantId, sessionId,
      model: effectiveProvider, provider: providerUsed,
      systemPrompt: fullPrompt, userMessage: lastMessage,
      rawResponse: response.content,
      parsedJson: parsed as unknown as Record<string, unknown>,
      confidence: parsed.confidence || 0,
      latencyMs: latency,
      tokenPrompt: response.usage?.promptTokens,
      tokenCompletion: response.usage?.completionTokens,
      success: true,
    });

    await this.maybeRecordProductInfoRequest(
      input,
      lastMessage,
      sessionId,
      parsed.reply || response.content,
      sessionState,
    );

    // Step 10: Session Update
    await this.updateSession(sessionId, input.messages, parsed.reply || response.content, effectiveProvider, parsed.confidence);

    // M1 çok dil: algılanan dili oturuma kaydet (sesli kanal dahil sonraki adımlar kullanır)
    if (parsed.language && parsed.language !== 'tr') {
      try {
        await this.supabase.db.from('conversation_sessions')
          .update({ language: parsed.language })
          .eq('id', sessionId);
      } catch (e) {
        this.logger.warn(`Session language update failed: ${(e as Error).message}`);
      }
    }

    const sessionClosed =
      (explicitGoodbye || !draftForClose) &&
      (
        parsed.conversationStage === 'GOODBYE' ||
        /(iyi günler|görüşmek üzere|hoşça kal|kendinize iyi bak)/i.test(parsed.reply || '')
      );

    const routingFields = {
      intent: parsed.intent,
      orderAction: parsed.orderAction,
      complaintType: parsed.complaintType,
      complaintSeverity: parsed.complaintSeverity,
      escalationLevel: parsed.escalationLevel,
      escalationReason: parsed.escalationReason,
      recommendedAction: parsed.recommendedAction,
      sendWhatsapp: this.detectWhatsappRequest(parsed.reply || ''),
      whatsappMessage: parsed.reply || '',
      sessionClosed,
    };

    // Faz 3: Birleşik Şikayet Hattı — şikayet intent'ini tüm kanallarda tek noktadan kaydet
    // (telefon/SMS/Instagram/WhatsApp fark etmez; oturum başına tek kayıt)
    let complaintCreated = false;
    if (parsed.intent === 'COMPLAINT' && !parsed.confirmed) {
      try {
        const complaintResult = await this.complaintProcessor.process({
          tenantId: input.tenantId,
          customer: { name: parsed.customer?.name, phone: input.phone },
          complaintType: parsed.complaintType,
          complaintSeverity: parsed.complaintSeverity,
          complaintConfidence: parsed.complaintConfidence || 0,
          description: `[${input.channel}] Müşteri: "${lastMessage}"`,
          channel: input.channel,
          sessionId,
        });
        complaintCreated = complaintResult.created;
        if (complaintCreated) {
          this.logger.log(`Unified complaint ticket ${complaintResult.ticketNumber} from ${input.channel} session ${sessionId}`);
        }
      } catch (err) {
        this.logger.error(`Unified complaint routing failed: ${(err as Error).message}`);
      }
    }

    if (softDoorPrompted) {
      return {
        reply: parsed.reply || 'Teslimat adresinizde kapı no eksik görünüyor; biliyor musunuz? Bilmiyorsanız sorun değil, kuryeye not düşerim.',
        confidence: parsed.confidence || 0,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        providerUsed,
        ...routingFields,
        complaintCreated,
      };
    }

    // Step 11: Order Engine (only if validated + confirmed)
    // TOPTAN: AI, ürünlerde tanımlı wholesale_price'ı kullanarak müşteri onayıyla
    // normal sipariş gibi kurar (source=WHOLESALE). Esnafa ayrıca sormaz.
    const stickyTargetId = !wantsNew
      ? (sessionState.orderTargetId || orderContextId || undefined)
      : undefined;
    const targetOrderId = orderContextId || stickyTargetId || (updateRequest ? recentOrder?.id : undefined);
    const targetOrderNumber =
      targetOrderId === orderContextId
        ? existingOrderNumber
        : targetOrderId === stickyTargetId && recentOrder?.id === stickyTargetId
          ? recentOrder?.order_number
            ? String(recentOrder.order_number)
            : undefined
          : recentOrder?.order_number
            ? String(recentOrder.order_number)
            : undefined;

    const birthdayContext = /(do[g\u011f]um|birthday|kutlu olsun)/i.test(lastAssistantText) ||
      /(\d{1,2}[./\s]\d{1,2}[./\s]\d{4}|\d{1,2}\s+[a-z\u00e7\u011f\u0131\u00f6\u015f\u00fc]+\s+\d{4}).*(do[g\u011f]ru|teyit)/i.test(
        foldTr(lastAssistantText),
      );
    const postOrderAck = !!targetOrderId && !wantsNew && !(isWhatsApp && freshSession) && !updateRequest &&
      !sessionState.pendingUpdate && !infoRequest && !birthdayContext && (affirmation || closingMessage);
    if (postOrderAck) {
      return {
        reply: targetOrderNumber
          ? `Sipari\u015finiz #${targetOrderNumber} numaras\u0131yla olu\u015fturulmu\u015f g\u00f6r\u00fcn\u00fcyor.`
          : 'Sipari\u015finiz olu\u015fturulmu\u015f g\u00f6r\u00fcn\u00fcyor.',
        confidence: parsed.confidence || 0,
        orderCreated: false,
        orderId: targetOrderId,
        orderNumber: targetOrderNumber,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        providerUsed,
        ...routingFields,
        complaintCreated,
      };
    }
    if (targetOrderId && !wantsNew) {
      // Sipariş sonrası not (ör. "kargocu beni arasın", "bugün kargolansın") kalıcı kaydedilsin.
      if (parsed.notes) {
        await this.supabase.db
          .from('orders')
          .update({ customer_note: parsed.notes })
          .eq('id', targetOrderId);
      } else if (
        /aciliyet|bugün kargo|bugun kargo|kargocu|zile basma|aransın|aransin|not\s*(al|düş|dus|ekle)/i.test(lastMessage)
      ) {
        // AI notu JSON'a koymadıysa ama müşteri açıkça not/aciliyet verdiyse kaydet.
        await this.supabase.db
          .from('orders')
          .update({ customer_note: lastMessage })
          .eq('id', targetOrderId);
      }
      if (sessionState.qrPaymentRequested) {
        await this.appendOrderCustomerNote(targetOrderId, QR_PAYMENT_NOTE);
      }

      // Sipariş sonrası değişiklik: onaylı ve geçerliyse mevcut siparişle farkı kontrol et.
      if (parsed.confirmed && normalizedPayment && validation.valid && !addressBlocked && !infoRequest && !productBlocked) {
        try {
          const orderInput = this.parser.toOrderInput(parsed, input.channel);
          orderInput.customer.phone = orderInput.customer.phone || effectivePhone || input.phone;
          const doorNoteNeeded = (input.channel === 'whatsapp' || input.channel === 'instagram') && (
            knownUnknownParts.includes('kapı no') ||
            softMissingAddressParts(address, { lastMessage, knownUnknownParts }).includes('kapı no')
          );
          if (doorNoteNeeded) {
            const doorNote = 'Kapı no bilinmiyor; kurye arayacak.';
            const existingNote = String(orderInput.notes || '').trim();
            if (!existingNote.toLocaleLowerCase('tr-TR').includes(doorNote.toLocaleLowerCase('tr-TR'))) {
              orderInput.notes = [existingNote, doorNote].filter(Boolean).join(' ');
            }
          }
          const updatable = this.isOrderUpdatable({ status: orderStatus, cargoStatus });
          if (!updatable) {
            return {
              reply:
                'Kargonuz yola çıkmış/teslim edilmiş görünüyor; bu siparişe ekleme yapamıyorum. İsterseniz ayrı bir sipariş oluşturayım.',
              confidence: parsed.confidence || 0,
              orderCreated: false,
              orderId: targetOrderId,
              orderNumber: targetOrderNumber,
              sessionId,
              needsHuman: false,
              maintenanceMode: false,
              afterHours: false,
              duplicateWarning,
              providerUsed,
              ...routingFields,
              complaintCreated,
            };
          }
          if (await this.orderDiffers(targetOrderId, orderInput)) {
            const updated = await this.orderEngine.updateOrder(targetOrderId, orderInput, input.tenantId);
            await this.updateSessionOrder(
              sessionId,
              targetOrderId,
              updated.order_number || targetOrderNumber || '',
            );
            const updatedNumber = String(updated.order_number || targetOrderNumber || '').trim();
            const correctionNotice = /(yanlis|duzelt|aslinda|demistim|olacakti|diyecegim|karistirdin|kusura)/i.test(foldTr(lastMessage))
              ? 'Kusura bakmayın efendim, yanlış yazmışım; düzelttim. '
              : '';
            const updatedReply = [
              `${correctionNotice}Siparişiniz güncellendi.${updatedNumber ? ` Sipariş numaranız: #${updatedNumber}.` : ''}`,
              updated.total_price > 0 ? `Yeni toplam: ${Number(updated.total_price).toLocaleString('tr-TR')} TL.` : '',
            ].filter(Boolean).join(' ');
            return {
              reply: updatedReply,
              confidence: parsed.confidence || 0,
              orderCreated: false,
              orderId: targetOrderId,
              orderNumber: updated.order_number,
              sessionId,
              needsHuman: false,
              maintenanceMode: false,
              afterHours: false,
              duplicateWarning,
              providerUsed,
              ...routingFields,
              complaintCreated,
            };
          }
        } catch (e) {
          const message = (e as Error).message;
          this.logger.error(`Order update failed: ${message}`);
          if (message.includes('ORDER_NOT_UPDATABLE')) {
            return {
              reply:
                'Kargonuz yola çıkmış/teslim edilmiş görünüyor; bu siparişe ekleme yapamıyorum. İsterseniz ayrı bir sipariş oluşturayım.',
              confidence: parsed.confidence || 0,
              orderCreated: false,
              orderId: targetOrderId,
              orderNumber: targetOrderNumber,
              sessionId,
              needsHuman: false,
              maintenanceMode: false,
              afterHours: false,
              duplicateWarning,
              providerUsed,
              ...routingFields,
              complaintCreated,
            };
          }
        }
      }

      // Numara yalnızca özet mesajında söylenir; burada tekrar eklenmez.
      if (targetOrderId !== existingOrderId) {
        await this.updateSessionOrder(sessionId, targetOrderId, targetOrderNumber || '');
      }
      return {
        reply: parsed.reply || response.content,
        confidence: parsed.confidence || 0,
        orderCreated: false,
        orderId: targetOrderId,
        orderNumber: targetOrderNumber,
        sessionId,
        needsHuman: (parsed.confidence || 0) < 50,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        providerUsed,
        ...routingFields,
        complaintCreated,
      };
    }

    // Yeni sipariş niyeti: eski sipariş bağını kaldır ki yarım kalırsa hatırlatma çalışsın.
    // (Sipariş oluşursa updateSessionOrder zaten yeni siparişi bağlar.)
    if (wantsNew) {
      await this.clearSessionOrderForNewIntent(sessionId);
    }

    const paymentBlocked =
      !addressBlocked &&
      !closingMessage &&
      !infoRequest &&
      !quantityMissing &&
      orderFlow &&
      addressComplete &&
      (paymentResolution.status === 'disabled_link' ||
        paymentResolution.status === 'needs_on_delivery_method' ||
        paymentResolution.status === 'ambiguous_card' ||
        paymentResolution.status === 'unavailable' ||
        (finalIntent && !normalizedPayment));
    if (paymentBlocked) {
      parsed.confirmed = false;
      parsed.reply = textPaymentPrompt(
        paymentResolution.status === 'none'
          ? { status: 'needs_group' }
          : paymentResolution,
      );
    }

    const confirmationReadyBase =
      completeName &&
      addressComplete &&
      !paymentBlocked &&
      !closingMessage &&
      !quantityMissing &&
      orderFlow &&
      !!normalizedPayment &&
      (!orderContextId || wantsNew) &&
      !parsed.confirmed &&
      !productBlocked;
    const correctionCue = /(olacakti|olacaktı|yanlis|yanlış|duzelt|düzelt|aslinda|aslında|demistim|demiştim)/i.test(lastMessage);
    if (confirmationReadyBase && parsed.reply && (infoRequest || correctionCue)) {
      let reply = String(parsed.reply).trim();
      if (correctionCue && !/(kusura bakmayın|kusura bakmayin|özür|ozur)/i.test(reply)) {
        reply = `Kusura bakmayın efendim, yanlış yazmışım; düzelttim.\n${reply}`;
      }
      if (!/(siparişinizi onaylıyor musunuz|siparişi oluşturalım mı|onaylıyor musunuz)/i.test(reply)) {
        reply += '\n\nSiparişinizi onaylıyor musunuz?';
      }
      return {
        reply,
        confidence: parsed.confidence || 0,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        providerUsed,
        ...routingFields,
        complaintCreated,
      };
    }

    const readyButUnconfirmed =
      !addressBlocked &&
      !nameMissing &&
      !quantityMissing &&
      completeName &&
      !paymentBlocked &&
      !closingMessage &&
      !infoRequest &&
      orderFlow &&
      addressComplete &&
      !!normalizedPayment &&
      (!orderContextId || wantsNew) &&
      !parsed.confirmed;
    if (readyButUnconfirmed) {
      const summaryLines: string[] = ['Sipari\u015f \u00f6zeti:'];
      for (const p of parsed.products || []) {
        const unit = String(p.unit || 'KG').toLowerCase();
        summaryLines.push(`- ${Number(p.quantity) || 0} ${unit} ${String(p.product_name || '').trim()}`.trim());
      }
      if (effectiveName) summaryLines.push(`- Al\u0131c\u0131: ${effectiveName}`);
      const fullAddress = formatAddressWithLocation(address, district, city);
      if (fullAddress) summaryLines.push(`- Teslimat: ${fullAddress}`);
      const paymentLabel = normalizedPayment === 'iban'
        ? 'Havale/EFT'
        : normalizedPayment === 'cash_on_delivery'
          ? 'Kap\u0131da nakit'
          : normalizedPayment === 'kapida_kart'
            ? 'Kap\u0131da kredi kart\u0131'
            : 'Kap\u0131da \u00f6deme';
      summaryLines.push(`- \u00d6deme: ${paymentLabel}`);
      try {
        const summaryQuote = await this.pricing.quote(
          input.tenantId,
          (parsed.products || []).map((p) => ({
            product_name: String(p.product_name || ''),
            quantity: Number(p.quantity) || 0,
            unit: p.unit,
          })),
        );
        if (summaryQuote.items.length) {
          const priced = summaryQuote.items.map((item) => {
            const unit = String(item.unit || 'KG').toUpperCase();
            const qty = Number(item.quantity || 0).toLocaleString('tr-TR');
            return `- ${qty} ${unit} ${item.product_name}: ${Number(item.total || 0).toLocaleString('tr-TR')} TL`;
          });
          summaryLines.splice(1, (parsed.products || []).length, ...priced);
          summaryLines.push(`- Kargo: ${summaryQuote.free_shipping ? '\u00dccretsiz' : `${summaryQuote.shipping.toLocaleString('tr-TR')} TL`}`);
          summaryLines.push(`Toplam: ${summaryQuote.total.toLocaleString('tr-TR')} TL`);
        }
      } catch {
      }
      summaryLines.push('', 'Sipari\u015finizi onayl\u0131yor musunuz?');
      return {
        reply: summaryLines.join('\n'),
        confidence: parsed.confidence || 0,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        providerUsed,
        ...routingFields,
        complaintCreated,
      };
    }
    if (infoRequest && !confirmationReadyBase && !closingMessage && orderFlow && parsed.reply && !sessionState.upsellPending && !productBlocked) {
      const existing = String(parsed.reply).trim();
      let suffix = '';
      if (!completeName) {
        suffix = 'Siparişi tamamlayabilmem için adınızı ve soyadınızı öğrenebilir miyim?';
      } else if (!addressComplete) {
        suffix = address
          ? `Adresinizi tamamlayalım: ${addressMissingPrompt(missingAddress)}`
          : 'Teslimat adresinizi alabilir miyim? Mahalle, sokak, apartman/işyeri, kapı no, ilçe ve il bilgilerini birlikte yazabilirsiniz.';
      } else if (!normalizedPayment) {
        suffix = 'Ödeme yönteminizi öğrenebilir miyim? Havale/EFT ile mi, kapıda ödeme ile mi?';
      }
      if (suffix && !/(adınızı|adınız|soyadınız|soyadınızı|adres|teslimat|ödeme yönteminizi|odeme yonteminizi)/i.test(existing)) {
        parsed.reply = `${existing}\n\n${suffix}`;
      }
    }

    const onlyConfirmationMissing =
      !validation.valid &&
      validation.errors.length > 0 &&
      validation.errors.every((err) => /confirmed|onaylanmad/i.test(err));
    if (onlyConfirmationMissing && !quantityMissing && !orderContextId && !nameMissing && completeName && !parsed.confirmed && !addressBlocked && !paymentBlocked && !readyButUnconfirmed && !infoRequest && addressComplete && !!normalizedPayment) {
      return {
        reply: 'Bilgileriniz tamam. Siparişinizi onaylıyor musunuz?',
        confidence: parsed.confidence || 0,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        providerUsed,
        ...routingFields,
        complaintCreated,
      };
    }

    const activeFreeShippingOffer =
      !productBlocked && !closingMessage && !infoRequest && !quantityMissing && !parsed.confirmed
        ? (freeShippingOfferReply || preliminaryFreeShippingOffer)
        : null;

    if (finalIntent && !validation.valid && !addressBlocked && !paymentBlocked && !infoRequest && !activeFreeShippingOffer) {
      const validationText = validation.errors.join(' | ');
      this.logger.warn(`Order validation failed: ${validationText}`);
      let reply = 'Sipari\u015finizi olu\u015fturmak i\u00e7in birka\u00e7 bilgiyi netle\u015ftirmem gerekiyor. Ad soyad, teslimat adresi ve telefon numaran\u0131z\u0131 teyit edebilir miyiz?';
      if (/district|il\u00e7e|ilce/i.test(validationText)) {
        reply = `${city || 'Se\u00e7ti\u011finiz il'} i\u00e7in il\u00e7e bilgisi ge\u00e7erli de\u011fil. Hangi il\u00e7ede oldu\u011funuzu tekrar s\u00f6yler misiniz?`;
      } else if (/city|il bilgisi/i.test(validationText)) {
        reply = '\u0130l bilgisi ge\u00e7erli de\u011fil. Hangi ilde oldu\u011funuzu tekrar s\u00f6yler misiniz?';
      } else if (/phone|telefon/i.test(validationText)) {
        reply = 'Telefon numaras\u0131n\u0131 tekrar alabilir miyim?';
      } else if (/customer\.name|ad soyad|soyad|M\u00fc\u015fteri ad\u0131 ve soyad\u0131/i.test(validationText)) {
        reply = 'Ad\u0131n\u0131z\u0131 ve soyad\u0131n\u0131z\u0131 alabilir miyim?';
      } else if (/address|adres/i.test(validationText)) {
        reply = 'Teslimat adresini tekrar s\u00f6yler misiniz? Mahalle, sokak, kap\u0131 no, il\u00e7e ve il birlikte olsun.';
      }
      return {
        reply,
        confidence: parsed.confidence || 0,
        orderCreated: false,
        sessionId,
        needsHuman: (parsed.confidence || 0) < 50,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        providerUsed,
        ...routingFields,
        complaintCreated,
      };
    }

    if (validation.valid && parsed.confirmed && (!orderContextId || wantsNew) && !addressBlocked && !paymentBlocked && !infoRequest && !productBlocked && !!normalizedPayment) {
      try {
        const orderInput = this.parser.toOrderInput(parsed, input.channel);
        orderInput.customer.phone = orderInput.customer.phone || effectivePhone || input.phone;
        if (sessionState.qrPaymentRequested) {
          const existingNote = String(orderInput.notes || '').trim();
          if (!existingNote.includes(QR_PAYMENT_NOTE)) {
            orderInput.notes = [existingNote, QR_PAYMENT_NOTE].filter(Boolean).join(' ');
          }
        }
        const doorNoteNeeded = (input.channel === 'whatsapp' || input.channel === 'instagram') && (
          knownUnknownParts.includes('kapı no') ||
          softMissingAddressParts(address, { lastMessage, knownUnknownParts }).includes('kapı no')
        );
        if (doorNoteNeeded) {
          const doorNote = 'Kapı no bilinmiyor; kurye arayacak.';
          const existingNote = String(orderInput.notes || '').trim();
          if (!existingNote.toLocaleLowerCase('tr-TR').includes(doorNote.toLocaleLowerCase('tr-TR'))) {
            orderInput.notes = [existingNote, doorNote].filter(Boolean).join(' ');
          }
        }
        const order = await this.orderEngine.process(orderInput, input.tenantId);

        await this.endSession(sessionId, 'completed');
        await this.updateSessionOrder(sessionId, order.order_id, order.order_number);

        const customerName = String(parsed.customer?.name || '').trim();
        let reply: string;
        if (normalizedPayment === 'iban') {
          // Havale: numara ve doğum günü dekont onayından SONRA söylenir.
          const iban = await this.getTenantIban(input.tenantId);
          reply = [
            `Siparişiniz alındı${customerName ? ', sayın ' + customerName : ''}.`,
            iban ? `Havale/IBAN: ${iban}.` : '',
            'Dekontu ilettiğinizde siparişinizi onaylayıp kargoya verelim.',
          ]
            .filter(Boolean)
            .join(' ');
        } else {
          reply = await this.buildOrderCreatedReply({
            tenantId: input.tenantId,
            phone: orderInput.customer.phone || input.phone,
            customerName,
            orderNumber: order.order_number,
            payment: String(normalizedPayment || ''),
            address,
            city,
            district,
            products: orderInput.products || [],
            total: order.total_price,
            forceBirthday: input.channel === 'whatsapp' && skipMemory && process.env.TEST_FORCE_BIRTHDAY_ON_NEW_SESSION === 'true',
          });
        }
        return {
          reply,
          confidence: parsed.confidence || 0,
          orderCreated: true,
          orderId: order.order_id,
          orderNumber: order.order_number,
          sessionId,
          needsHuman: (parsed.confidence || 0) < 50,
          maintenanceMode: false,
          afterHours: false,
          duplicateWarning,
          providerUsed,
          ...routingFields,
          complaintCreated,
        };
      } catch (err) {
        this.logger.error(`Order creation failed: ${(err as Error).message}`);
        return {
          reply: 'Siparişinizi oluştururken bir hata oluştu.',
          confidence: parsed.confidence || 0,
          orderCreated: false, sessionId,
          needsHuman: true, maintenanceMode: false, afterHours: false,
          duplicateWarning, providerUsed,
          ...routingFields,
        };
      }
    }

    const needsHuman = (parsed.confidence || 0) < 50 || this.detectHumanRequest(parsed.reply || '');

    return {
      reply: parsed.reply || response.content,
      confidence: parsed.confidence || 0,
      orderCreated: false, sessionId,
      needsHuman, maintenanceMode: false, afterHours: false,
      duplicateWarning, providerUsed,
      ...routingFields,
      complaintCreated,
    };
  }

  // --- HUMAN OVERRIDE (AI Learning Queue) ---
  async logHumanOverride(params: {
    tenantId: string; sessionId?: string; orderId?: string;
    transcript?: string; aiJson: Record<string, unknown>;
    humanEdit: Record<string, unknown>; confidence?: number; reason: string;
  }) {
    await this.supabase.db.from('ai_learning_queue').insert({
      tenant_id: params.tenantId,
      session_id: params.sessionId || null,
      order_id: params.orderId || null,
      transcript: params.transcript || null,
      ai_json: params.aiJson,
      human_edit: params.humanEdit,
      confidence: params.confidence ?? null,
      reason: params.reason,
      status: 'pending',
    });
  }

  private async checkDuplicate(input: BrainInput): Promise<string | undefined> {
    if (!input.phone || input.messages.length > 2) return undefined;

    const sixtySecAgo = new Date(Date.now() - 60000).toISOString();

    const { data } = await this.supabase.db
      .from('conversation_sessions')
      .select('session_label')
      .eq('tenant_id', input.tenantId)
      .eq('phone', input.phone)
      .gte('created_at', sixtySecAgo)
      .eq('status', 'active')
      // Kendi (şu an işlenen) oturumunu mükerrer sayma
      .neq('id', input.sessionId || '')
      .limit(1);

    if (data && data.length > 0) {
      return `Aynı numaradan aktif görüşme var: ${data[0].session_label}`;
    }
    return undefined;
  }

  private isWithinBusinessHours(settings: Record<string, unknown>): boolean {
    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    const startStr = (settings.businessHoursStart as string) || '08:00';
    const endStr = (settings.businessHoursEnd as string) || '18:30';

    const [startH, startM] = startStr.split(':').map(Number);
    const [endH, endM] = endStr.split(':').map(Number);

    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    return currentMinutes >= startMinutes && currentMinutes <= endMinutes;
  }

  private tenantNameCache: Map<string, string> = new Map();

  /** Metin kanalları (WhatsApp/Instagram/SMS/Messenger) için KVKK + karşılama metni. */
  async buildTextWelcome(tenantId: string): Promise<string> {
    const tenantName = await this.getTenantName(tenantId);
    const greeting = await this.promptEngine.buildGreeting(tenantId, tenantName);
    let link = '';
    try {
      const { data } = await this.supabase.db
        .from('tenant_settings')
        .select('kvkk_url')
        .eq('tenant_id', tenantId)
        .maybeSingle();
      link = String((data as Record<string, unknown> | null)?.kvkk_url || '').trim();
    } catch {
      /* yoksay */
    }
    const intro = 'Gastronomi Şehri Afyonkarahisar’dan sevgiler, saygılar.';
    const kvkk = `Kişisel Verileri Koruma Kanunu kapsamında, sizlere daha iyi hizmet verebilmek adına görüşmelerimiz kaydedilmektedir. Kanun kapsamındaki Aydınlatma metnine ${
      link ? `${link} linkinden` : 'web sitemizden'
    } ulaşabilir, bu konuda detaylı bilgi alabilirsiniz.`;
    return `${intro} ${kvkk}\n\n${greeting}`;
  }

  private async getTenantName(tenantId: string): Promise<string | undefined> {
    if (this.tenantNameCache.has(tenantId)) return this.tenantNameCache.get(tenantId);

    try {
      const { data } = await this.supabase.db
        .from('tenants')
        .select('company_name')
        .eq('id', tenantId)
        .maybeSingle();
      if (data?.company_name) {
        this.tenantNameCache.set(tenantId, data.company_name);
        return data.company_name;
      }
    } catch {}

    const defaultNames: Record<string, string> = {
      'a0000000-0000-0000-0000-000000000001': 'Ahmet İpek Sucukları',
      'demo-tenant-id': 'Demo İşletme',
    };
    const name = defaultNames[tenantId];
    if (name) this.tenantNameCache.set(tenantId, name);
    return name;
  }

  private async getSettings(tenantId: string) {
    const { data } = await this.supabase.db
      .from('tenant_settings')
      .select('*')
      .eq('tenant_id', tenantId)
      .single();
    return data;
  }

  private async createSession(
    tenantId: string, channel: string, phone: string, channelSource?: string,
  ): Promise<string> {
    const { data, error } = await this.supabase.db
      .from('conversation_sessions')
      .insert({
        tenant_id: tenantId, channel,
        channel_source: channelSource || channel,
        phone, status: 'active', language: 'tr',
        session_label: generateSessionLabel(),
      })
      .select('id, session_label')
      .single();
    if (error) throw new Error(`Session creation failed: ${error.message}`);
    return data.id;
  }

  private async updateSession(
    sessionId: string, messages: { role: string; content: string }[],
    lastResponse: string, aiModel: string, confidence?: number,
  ) {
    const update: Record<string, unknown> = {
      messages: JSON.stringify([...messages, { role: 'assistant', content: lastResponse }]),
      ai_model: aiModel, duration_seconds: 0,
    };
    if (confidence !== undefined) {
      const { data: current } = await this.supabase.db
        .from('conversation_sessions').select('session_data').eq('id', sessionId).maybeSingle();
      const existing = typeof current?.session_data === 'string'
        ? JSON.parse(current.session_data) : (current?.session_data || {});
      update.session_data = JSON.stringify({ ...existing, confidence });
    }
    await this.supabase.db.from('conversation_sessions').update(update).eq('id', sessionId);
  }

  private async updateSessionOrder(sessionId: string, orderId: string, orderNumber: string) {
    void orderNumber;
    await this.supabase.db
      .from('conversation_sessions')
      .update({ order_id: orderId })
      .eq('id', sessionId);
    await this.patchSessionState(sessionId, { orderTargetId: orderId, pendingUpdate: false });
    // Siparis olustu/guncellendi: bu oturumun eski takip hatirlatmalarini temizle.
    await this.supabase.db.from('follow_up_reminders').delete().eq('session_id', sessionId);
  }

  private async clearSessionOrderForNewIntent(sessionId: string) {
    await this.supabase.db
      .from('conversation_sessions')
      .update({ order_id: null })
      .eq('id', sessionId);
    await this.patchSessionState(sessionId, { orderTargetId: null });
    await this.supabase.db.from('follow_up_reminders').delete().eq('session_id', sessionId);
  }

  private async getOrderContext(orderId: string): Promise<{
    id: string;
    order_number?: string;
    status?: string;
    cargo_status?: string;
    cargo_company?: string;
    tracking_number?: string;
    total_price?: number;
    payment_method?: string;
    payment_status?: string;
    created_at?: string;
    customer_name?: string;
  } | null> {
    const { data } = await this.supabase.db
      .from('orders')
      .select(
        'id, order_number, status, cargo_status, cargo_company, tracking_number, total_price, payment_method, payment_status, created_at, customer_name',
      )
      .eq('id', orderId)
      .maybeSingle();
    return (data as any) || null;
  }

  private shouldCheckCargo(message: string): boolean {
    return /(ekle|ilave|kargo|siparis|gonder|yeni|ayri|mevcut|durum|nerede|teslim)/.test(
      foldTr(message),
    );
  }

  private isOrderUpdatable(order: { status?: string; cargoStatus?: string }): boolean {
    const status = String(order.status || '').toLowerCase();
    const cargo = String(order.cargoStatus || '').toLowerCase();
    if (['shipped', 'delivered', 'completed', 'cancelled'].includes(status)) return false;
    if (['in_transit', 'at_branch', 'out_for_delivery', 'delivered'].includes(cargo)) return false;
    return true;
  }

  private async getSessionOrderId(sessionId: string): Promise<string | undefined> {
    const { data } = await this.supabase.db
      .from('conversation_sessions')
      .select('order_id')
      .eq('id', sessionId)
      .maybeSingle();
    return (data?.order_id as string) || undefined;
  }

  private async getOrderNumber(orderId: string): Promise<string | undefined> {
    const { data } = await this.supabase.db
      .from('orders')
      .select('order_number')
      .eq('id', orderId)
      .maybeSingle();
    return (data?.order_number as string) || undefined;
  }

  private async getCustomerName(tenantId: string, phone: string): Promise<string | undefined> {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return undefined;
    const { data } = await this.supabase.db
      .from('customers')
      .select('name')
      .eq('tenant_id', tenantId)
      .eq('phone', digits)
      .maybeSingle();
    return (data?.name as string) || undefined;
  }

  private async getSavedCustomerProfile(
    tenantId: string,
    phone: string,
  ): Promise<{ name?: string; address?: string; city?: string } | null> {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return null;
    const { data } = await this.supabase.db
      .from('customers')
      .select('name, address, city')
      .eq('tenant_id', tenantId)
      .in('phone', this.phoneVariants(digits))
      .maybeSingle();
    if (!data) return null;
    const row = data as { name?: string; address?: string; city?: string };
    const address = String(row.address || '').trim();
    const city = String(row.city || '').trim();
    return address || city ? { name: row.name, address, city } : { name: row.name };
  }

  private async getSessionState(sessionId: string): Promise<BrainSessionState> {
    const { data } = await this.supabase.db
      .from('conversation_sessions')
      .select('session_data')
      .eq('id', sessionId)
      .maybeSingle();
    let raw = (data as { session_data?: unknown } | null)?.session_data;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = null;
      }
    }
    return (raw || {}) as BrainSessionState;
  }

  private async patchSessionState(sessionId: string, patch: BrainSessionState): Promise<void> {
    try {
      const current = await this.getSessionState(sessionId);
      await this.supabase.db
        .from('conversation_sessions')
        .update({ session_data: JSON.stringify({ ...current, ...patch }) })
        .eq('id', sessionId);
    } catch {
      /* yoksay */
    }
  }

  private async getSkipMemory(sessionId: string): Promise<boolean> {
    const { data } = await this.supabase.db
      .from('conversation_sessions')
      .select('session_data')
      .eq('id', sessionId)
      .maybeSingle();
    let sessionData = (data as { session_data?: unknown } | null)?.session_data;
    if (typeof sessionData === 'string') {
      try {
        sessionData = JSON.parse(sessionData);
      } catch {
        sessionData = null;
      }
    }
    return Boolean(sessionData && (sessionData as Record<string, unknown>).skipMemory);
  }

  private async getOrderPaymentState(
    orderId: string,
  ): Promise<{ pendingDekont: boolean; dekontReceived: boolean }> {
    const { data } = await this.supabase.db
      .from('orders')
      .select('payment_method, payment_status, status')
      .eq('id', orderId)
      .maybeSingle();
    const order = (data || {}) as Record<string, unknown>;
    const isIban = String(order.payment_method || '') === 'iban';
    const status = String(order.payment_status || '');
    const cancelled = String(order.status || '') === 'cancelled';
    return {
      pendingDekont: isIban && ['awaiting_dekont', 'waiting'].includes(status) && !cancelled,
      dekontReceived: isIban && ['dekont_alindi', 'paid'].includes(status),
    };
  }

  /**
   * AI'ya verilecek konusma gecmisi: audit'lerdeki yapisal parsed_json ile.
   * JSON mode'da duz metin asistan mesajlari bosluk urettigi icin assistant
   * mesajlari JSON string olarak gonderilir.
   */
  private async getStructuredHistory(
    sessionId: string,
  ): Promise<{ role: 'user' | 'assistant'; content: string }[]> {
    const { data } = await this.supabase.db
      .from('ai_audit_logs')
      .select('user_message, parsed_json, created_at')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(8);

    const rows = (data || []) as { user_message?: string; parsed_json?: unknown }[];
    const messages: { role: 'user' | 'assistant'; content: string }[] = [];

    for (const row of [...rows].reverse()) {
      const userMessage = String(row.user_message || '').trim();
      if (userMessage) messages.push({ role: 'user', content: userMessage });

      let parsed = row.parsed_json;
      if (typeof parsed === 'string') {
        try {
          parsed = JSON.parse(parsed);
        } catch {
          parsed = null;
        }
      }
      const reply = parsed && typeof parsed === 'object'
        ? String((parsed as Record<string, unknown>).reply || '').trim()
        : '';
      if (reply) messages.push({ role: 'assistant', content: JSON.stringify(parsed) });
    }
    return messages;
  }

  private async orderDiffers(existingOrderId: string, orderInput: AiOrderInput): Promise<boolean> {
    const [{ data: order }, { data: items }] = await Promise.all([
      this.supabase.db.from('orders').select('payment_method').eq('id', existingOrderId).maybeSingle(),
      this.supabase.db
        .from('order_items')
        .select('product_name, quantity, unit, total')
        .eq('order_id', existingOrderId),
    ]);

    type ItemRow = { product_name?: string; quantity?: number; unit?: string; total?: number };
    const normText = (value?: string) => String(value || '').trim().toLocaleLowerCase('tr-TR');
    const itemKey = (item: ItemRow) =>
      `${normText(item.product_name)}|${Number(item.quantity || 0)}|${normText(item.unit)}`;

    const currentItems = (items || []) as ItemRow[];
    // Hediye/0 TL satırlarını karşılaştırmadan çıkar (ör. kampanya kavurma).
    const giftNames = currentItems
      .filter((item) => Number(item.total || 0) === 0)
      .map((item) => normText(item.product_name))
      .filter(Boolean);
    const isGift = (name?: string) => {
      const n = normText(name);
      return giftNames.some((gift) => n === gift || n.includes(gift));
    };

    const currentKey = currentItems
      .filter((item) => Number(item.total || 0) > 0)
      .map(itemKey)
      .sort()
      .join(';');
    const nextKey = (orderInput.products || [])
      .filter((item) => !isGift((item as ItemRow).product_name))
      .map((item) => itemKey(item as ItemRow))
      .sort()
      .join(';');
    if (currentKey !== nextKey) return true;

    const normPayment = (value?: string) => {
      const v = String(value || '').toLowerCase();
      return v === 'cod' || v === 'kapida_nakit' ? 'cash_on_delivery' : v;
    };
    const currentPayment = normPayment((order as { payment_method?: string } | null)?.payment_method);
    if (currentPayment && currentPayment !== normPayment(orderInput.payment)) return true;

    return false;
  }

  private async persistBirthday(
    tenantId: string,
    phone: string,
    birthday?: string,
    sessionId?: string,
  ): Promise<boolean> {
    const iso = parseBirthday(birthday);
    const digits = String(phone || '').replace(/\D/g, '');
    if (!iso || !digits) return false;
    try {
      const { data, error } = await this.supabase.db
        .from('customers')
        .update({ birth_date: iso })
        .eq('tenant_id', tenantId)
        .in('phone', this.phoneVariants(digits))
        .select('id');
      const saved = !error && !!data?.length;
      if (saved && sessionId) await this.patchSessionState(sessionId, { birthdaySaved: true });
      return saved;
    } catch {
      return false;
    }
  }

  /** Sipariş numarasını, doğum günü sorusundan ÖNCE yanıta yerleştirir. */
  private attachOrderNumber(reply: string, orderNumber: string): string {
    const label = /(sipari[sş]\s*numaran[ıi]z?\s*[:：]?\s*)(#?[A-Za-z0-9-]+)/i;
    if (label.test(reply)) return reply.replace(label, `$1${orderNumber}`);
    const created = /(sipari[sş]iniz\s+olu[sş]turuldu[^\n.!?]*[.!?]?)/i;
    if (created.test(reply)) {
      return reply.replace(created, (matched) => `${matched} Sipariş numaranız: ${orderNumber}.`);
    }
    return `${reply.trim()} Sipariş numaranız: ${orderNumber}.`;
  }

  private async getTenantIban(tenantId: string): Promise<string | undefined> {
    const { data } = await this.supabase.db
      .from('tenants')
      .select('iban')
      .eq('id', tenantId)
      .maybeSingle();
    return (data?.iban as string) || undefined;
  }

  /** IBAN dekontu beklenirken yanıttan doğum günü/numara ifadelerini çıkarır. */
  private stripPendingDekontReply(reply: string): string {
    let out = String(reply || '')
      .replace(/sipari[şs]iniz\s+olu[şs]turuldu/gi, 'siparişiniz alındı')
      .replace(/[^.!?\n]*do[ğg]um\s*(g[üu]n[üu]|tarih)[^.!?\n]*[.!?]?/gi, '')
      .replace(/[^.!?\n]*sipari[şs]\s*numaran[ıi]z?[^.!?\n]*[.!?]?/gi, '');
    out = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return out || 'Dekontu ilettiğinizde siparişinizi onaylayıp kargoya vereceğiz.';
  }

  /** Dekont zaten alındıysa "dekontu iletin/onaylayın" cümlelerini temizler. */
  private stripDekontReceivedReply(reply: string): string {
    let out = String(reply || '')
      .replace(/[^.!?\n]*dekont[^.!?\n]*[.!?]?/gi, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!out) out = 'Teşekkürler, bilgilerinizi kaydettim.';
    return out;
  }

  private async shouldAskBirthday(tenantId: string, phone: string): Promise<boolean> {
    if (String(process.env.TEST_FORCE_BIRTHDAY_ON_NEW_SESSION ?? '').toLowerCase() === 'true') return true;
    return !(await this.hasKnownBirthday(tenantId, phone));
  }

  private async hasKnownBirthday(tenantId: string, phone: string): Promise<boolean> {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return false;
    const { data } = await this.supabase.db
      .from('customers')
      .select('id')
      .eq('tenant_id', tenantId)
      .in('phone', this.phoneVariants(digits))
      .not('birth_date', 'is', null)
      .limit(1);
    return !!(data && data.length > 0);
  }

  private repairCustomerName(
    rawName: unknown,
    sessionName: unknown,
    lastMessage: string,
  ): { name: string; repaired: boolean; reason?: string } {
    const rawClean = String(rawName ?? '').trim();
    const sessionClean = String(sessionName ?? '').trim();
    const rawComplete = this.isCompleteCustomerName(rawClean);
    const sessionComplete = this.isCompleteCustomerName(sessionClean);

    // Açık düzeltme ("soyadım Yılmaz", "adım Mehmet") tam ad veya mevcut adı tamamlar.
    const correction = this.extractNameCorrection(lastMessage, sessionComplete ? sessionClean : rawClean);
    if (correction) {
      return {
        name: correction,
        repaired: correction !== titleCaseTr(rawClean),
        reason: 'explicit-correction',
      };
    }

    // Model tam ad döndürdüyse ona güven; ancak başka bir tam adı ezme.
    if (rawComplete) {
      return { name: titleCaseTr(rawClean), repaired: titleCaseTr(rawClean) !== rawClean };
    }

    // Oturumda tam ad varsa ve model yalnızca ilk adı döndürdüyse tam adı koru.
    if (sessionComplete) {
      return { name: titleCaseTr(sessionClean), repaired: false };
    }

    const rawTokens = validNameTokens(rawClean);
    const sessionTokens = validNameTokens(sessionClean);
    const baseTokens = rawTokens.length ? rawTokens : sessionTokens;

    // "Arif unlutepe" gibi tam ad mesajı: model yalnızca "Arif" döndürdüyse onar.
    const fullCandidate = extractFullNameCandidate(lastMessage);
    if (fullCandidate) {
      const candidateTokens = validNameTokens(fullCandidate);
      if (candidateTokens.length >= 2) {
        const sameFirst = !baseTokens.length
          || candidateTokens[0].toLocaleLowerCase('tr-TR') === baseTokens[0].toLocaleLowerCase('tr-TR');
        if (sameFirst || rawTokens.length <= 1) {
          return {
            name: fullCandidate,
            repaired: titleCaseTr(rawClean) !== fullCandidate,
            reason: sameFirst ? 'full-name-candidate' : 'full-name-override-partial',
          };
        }
      }
    }

    // "Arif" sonra "Unlutepe" gibi tek kelimelik soyadı tamamlaması.
    const singleCandidate = extractSingleNameCandidate(lastMessage);
    if (singleCandidate && baseTokens.length === 1) {
      const first = baseTokens[0];
      if (foldNameKey(first) !== foldNameKey(singleCandidate)) {
        return {
          name: titleCaseTr(`${first} ${singleCandidate}`),
          repaired: true,
          reason: 'surname-completed',
        };
      }
    }

    if (!baseTokens.length) {
      return {
        name: '',
        repaired: !!rawClean || !!sessionClean,
        reason: 'invalid-name-cleared',
      };
    }
    const fallback = titleCaseTr(baseTokens.join(' '));
    return {
      name: fallback,
      repaired: fallback !== titleCaseTr(rawClean) && fallback !== titleCaseTr(sessionClean),
      reason: fallback !== titleCaseTr(rawClean) ? 'normalized' : undefined,
    };
  }

  private extractNameCorrection(message: string, existingName: unknown): string | null {
    const text = String(message || '').trim();
    if (!text) return null;
    const existingTokens = validNameTokens(String(existingName || ''));

    const combined = text.match(
      /(?:ad[ıi]m|ismim)\s+([A-Za-zÇĞİÖŞÜçğıöşü'’-]+)\s+(?:soyad[ıi]m|soyismim)\s+([A-Za-zÇĞİÖŞÜçğıöşü'’-]+)/i,
    );
    if (combined && isNameToken(combined[1]) && isNameToken(combined[2])) {
      return titleCaseTr(`${combined[1]} ${combined[2]}`);
    }

    const surname = text.match(
      /(?:soyad[ıi]m[ıi]?|soyismim)\s*[:=]?\s*([A-Za-zÇĞİÖŞÜçğıöşü'’-]+)/i,
    );
    if (surname && isNameToken(surname[1])) {
      const first = existingTokens[0];
      if (first) return titleCaseTr(`${first} ${surname[1]}`);
    }

    const firstMatch = text.match(
      /(?:ad[ıi]m|ismim)\s*[:=]?\s*([A-Za-zÇĞİÖŞÜçğıöşü'’-]+)(?:\s+([A-Za-zÇĞİÖŞÜçğıöşü'’-]+))?/i,
    );
    if (firstMatch && isNameToken(firstMatch[1])) {
      const second = firstMatch[2] && isNameToken(firstMatch[2]) ? firstMatch[2] : '';
      if (second) return titleCaseTr(`${firstMatch[1]} ${second}`);
      if (existingTokens.length >= 2) {
        return titleCaseTr(`${firstMatch[1]} ${existingTokens[existingTokens.length - 1]}`);
      }
      return titleCaseTr(firstMatch[1]);
    }

    return null;
  }

  private isCompleteCustomerName(name?: string): boolean {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) return false;
    return parts.every((part) => isNameToken(part));
  }

  private phoneVariants(phone: string): string[] {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return [];
    const set = new Set<string>([digits]);
    if (digits.startsWith('90') && digits.length > 10) {
      set.add('0' + digits.slice(2));
      set.add(digits.slice(2));
    } else if (digits.startsWith('0') && digits.length >= 11) {
      set.add('9' + digits);
      set.add(digits.slice(1));
    } else if (digits.length === 10) {
      set.add('90' + digits);
      set.add('0' + digits);
    }
    return Array.from(set);
  }

  private async endSession(sessionId: string, endReason: string) {
    await this.supabase.db
      .from('conversation_sessions')
      .update({
        status: endReason === 'completed' ? 'completed' : 'failed',
        end_reason: endReason,
        ended_at: new Date().toISOString(),
      })
      .eq('id', sessionId);

    // Görüşme özeti: her tamamlanan görüşmede üret (kanaldan bağımsız; zaten varsa atlar).
    if (endReason === 'completed') {
      this.generateCallSummary(sessionId).catch((err) => {
        this.logger.warn(`Call summary (endSession) failed: ${(err as Error).message}`);
      });
    }
  }

  private stripBirthdayQuestion(reply: string | undefined, lastMessage: string): string {
    const text = String(reply || '');
    if (/(dogum|do\u011fum|birthday)/i.test(lastMessage)) return text;
    const cleaned = text
      .replace(/[^.!?\n]*(?:do[gğ]um\s+g[üu]n[üu]|do[gğ]um\s+tarih)[^.!?\n]*[.!?]?/gi, '')
      .replace(/[ÖO]zel\s+g[üu]n[üu]n[üu]zde\s+size\s+s[üu]rpriz\s+indirim\s+yapmak\s+isteriz[.?!]?/gi, '')
      .replace(/[,.]?\s*bu\s+arada\s+efendim[.!?]?/gi, '')
      .replace(/[,.;!?]\s*$/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    // "Hakan Bey" / "Ahmet Bey" gibi sadece hitap kaldiysa gonderilmesin.
    const withoutFiller = cleaned.replace(/^(tabii|efendim|peki|tamam|buyrun)[,\s]+/i, '').trim();
    const nameOnly = /^[A-Za-z\u00c7\u011e\u0130\u00d6\u015e\u00dc\u00e7\u011f\u0131\u00f6\u015f\u00fc' -]+(?:\s+(?:Bey|Han\u0131m))\s*(?:[,\s]+efendim)?\s*[.!]?$/i.test(withoutFiller);
    if (nameOnly) return '';
    return cleaned;
  }

  /** Sipariş sonrası kısa/kargo mesajlarında "Siparişiniz oluşturuldu" tekrarını engeller. */
  private stripRepeatedOrderCreated(
    reply: string | undefined,
    orderNumber: string | undefined,
    lastMessage: string,
  ): string {
    const text = String(reply || '');
    if (!orderNumber) return text;
    if (/(yeni\s+siparis|ayri\s+siparis|baska\s+siparis)/i.test(foldTr(lastMessage))) return text;
    const cleaned = text
      .replace(/[^.!?\n]*sipari[s\u015f]iniz\s+olu[s\u015f]turuldu[^.!?\n]*[.!?]?/gi, '')
      .replace(new RegExp(`#?\\s*${orderNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'gi'), '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return cleaned || 'Peki efendim, başka bir isteğiniz var mı?';
  }

  private hasWholesaleClaim(reply: string | undefined): boolean {
    const folded = foldTr(String(reply || ''));
    if (!/(toptan|wholesale)/i.test(folded)) return false;
    return !/(toptan|wholesale)[^.!?\n]{0,120}(uygulanmaz|gecerli\s*degil|dahil\s*degil|olmaz|yoktur|kullanilmaz|altinda\s*gecerli\s*degil)/i.test(folded);
  }

  private hasBelowMinWholesale(quote: OrderPricingQuote): boolean {
    return quote.items.some((item) =>
      item.pricing === 'exact' &&
      !item.wholesale_applied &&
      Number(item.wholesale_min_qty || 0) > 0 &&
      Number(item.quantity || 0) < Number(item.wholesale_min_qty || 0),
    );
  }

  private buildWholesaleSafeReply(reply: string | undefined, quote: OrderPricingQuote): string {
    const money = (value: number) => Number(value || 0).toLocaleString('tr-TR');
    const summary = quote.items.map((item) => {
      const unit = String(item.unit || 'KG').toUpperCase();
      const unitPrice = Number(item.unit_price || 0);
      const unitText = unitPrice > 0 ? ` (${money(unitPrice)} TL/${unit.toLocaleLowerCase('tr-TR')})` : '';
      return `- ${Number(item.quantity || 0).toLocaleString('tr-TR')} ${unit} ${item.product_name}: ${money(Number(item.total || 0))} TL${unitText}`;
    });
    summary.push(
      quote.free_shipping
        ? 'Kargo: \u00dccretsiz'
        : quote.shipping > 0
          ? `Kargo: ${money(quote.shipping)} TL`
          : 'Kargo: 0 TL',
    );
    summary.push(`Toplam: ${money(quote.total)} TL`);

    const kept = String(reply || '')
      .split(/\r?\n|(?<=[.!?])\s+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => !/(toptan|wholesale)/i.test(line))
      .filter((line) => !/\b\d[\d.,]*\s*(?:tl|lira|kg|kilo|kilogram|gr|gram|paket|adet|tane|koli|sap|tepsi|palet)\b/i.test(line))
      .filter((line) => !/(toplam|tutar|kargo|fiyat|tl\s*\/|lira)/i.test(line));
    return [summary.join('\n'), kept.join('\n')].filter(Boolean).join('\n\n');
  }

  private async repairWholesalePricingReply(
    tenantId: string,
    reply: string | undefined,
    products: { product_name?: string; quantity?: number; unit?: string }[],
  ): Promise<string | null> {
    const original = String(reply || '');
    if (!products.length || !this.hasWholesaleClaim(original)) return null;
    try {
      const quote = await this.pricing.quote(
        tenantId,
        products.map((p) => ({
          product_name: String(p.product_name || ''),
          quantity: Number(p.quantity) || 0,
          unit: p.unit,
        })),
      );
      if (!quote.items.length || !this.hasBelowMinWholesale(quote)) return null;
      return this.buildWholesaleSafeReply(original, quote);
    } catch (e) {
      this.logger.warn(`Wholesale pricing guard failed: ${(e as Error).message}`);
      return null;
    }
  }

  private stripPricingSummary(reply: string | undefined): string {
    return String(reply || '')
      .replace(/G(?:u|\u00fc)ncel\s+sipari[s\u015f]\s+toplam[^.!?\n]*[.!?]?/gi, '')
      .replace(/Toplam\s*:\s*[\d.,]+\s*TL/gi, '')
      .replace(/Kargo\s*:\s*(?:[U\u00dc]cretsiz|[\d.,]+\s*TL)/gi, '')
      .split(/\r?\n/)
      .filter((line) => !/^\s*(?:[*\-]\s*)?(kargo|toplam)\s*[:]/i.test(line.trim()))
      .map((line) => line.trim())
      .filter((line) => !/^\s*[-*•]\s*$/.test(line) && !/^\s*[-*•]\s*\([^)]*\)\s*$/.test(line))
      .filter(Boolean)
      .join('\n')
      .trim();
  }

  private applyPricingSummary(
    reply: string | undefined,
    quote: OrderPricingQuote,
    preserveAnswer = false,
  ): string {
    const lines: string[] = [];
    for (const item of quote.items) {
      const unit = String(item.unit || 'KG').toUpperCase();
      const qty = Number(item.quantity || 0).toLocaleString('tr-TR');
      lines.push(`- ${qty} ${unit} ${item.product_name}: ${Number(item.total || 0).toLocaleString('tr-TR')} TL`);
    }
    lines.push(
      quote.free_shipping
        ? '- Kargo: Ucretsiz'
        : quote.shipping > 0
          ? `- Kargo: ${quote.shipping.toLocaleString('tr-TR')} TL`
          : '- Kargo: 0 TL',
    );
    lines.push('', `Toplam: ${quote.total.toLocaleString('tr-TR')} TL`);

    // Modelin kendi fiyat/kargo cumlesini at; sadece soru/yonlendirme satirlarini koru.
    const question = String(reply || '')
      .split(/\r?\n/)
      .filter((line) => /\?/.test(line) && !/(toplam|tutar|kargo|TL|lira)/i.test(line))
      .join('\n')
      .trim();

    if (!preserveAnswer) {
      return [lines.join('\n'), question].filter(Boolean).join('\n\n');
    }

    const answer = String(reply || '')
      .split(/\r?\n|(?<=[.!?])\s+/)
      .map((line) => line.trim())
      .filter((line) => line && !/^[-*•]/.test(line) && !/(toplam|tutar|kargo|fiyat|TL|lira)/i.test(line))
      .find((line) => /(evet|hay[ıi]r|tabii|mümkün|mumkun|ödeyebil|odeyebil|kullanabil|yapabil|kap[ıi]da|nakit|kredi kart|havale|iban)/i.test(line)) || '';
    const confirmation = String(reply || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => /(onayl[ıi]yor musunuz|onayl[ıi]yorsan[ıi]z|sipari[sş]inizi onay)/i.test(line)) || '';

    return [answer, lines.join('\n'), confirmation].filter(Boolean).join('\n\n');
  }

  private async buildOrderCreatedReply(params: {
    tenantId: string;
    phone: string;
    customerName: string;
    orderNumber: string;
    payment: string;
    address: string;
    city: string;
    district: string;
    products: { product_name: string; quantity: number; unit?: string }[];
    total: number;
    forceBirthday?: boolean;
  }): Promise<string> {
    const paymentLabel = params.payment === 'iban'
      ? 'Havale/EFT'
      : params.payment === 'cash_on_delivery'
        ? 'Kapıda nakit'
        : params.payment === 'kapida_kart'
          ? 'Kapıda kredi kartı'
          : 'Kapıda ödeme';
    const lines = [
      `Siparişiniz oluşturuldu${params.customerName ? ` ${params.customerName}` : ''}.`,
      `Sipariş numaranız: #${params.orderNumber}.`,
      `Ödeme: ${paymentLabel}`,
    ];
    let total = Number(params.total) || 0;
    try {
      const quote = await this.pricing.quote(params.tenantId, params.products || []);
      if (quote.items.length) {
        lines.push(quote.free_shipping
          ? 'Kargo: Ücretsiz'
          : quote.shipping > 0
            ? `Kargo: ${quote.shipping.toLocaleString('tr-TR')} TL`
            : 'Kargo: Ücretsiz');
        total = quote.total;
      }
    } catch {
    }
    lines.push(`Toplam: ${total.toLocaleString('tr-TR')} TL`);
    if (params.forceBirthday || (await this.shouldAskBirthday(params.tenantId, params.phone))) {
      const hitap = `${customerSalutation(params.customerName)} `;
      lines.push('', `${hitap}doğum gününüzü de öğrenebilir miyiz? O özel günde size sürpriz bir indirim tanımlamak isteriz.`);
    }
    return lines.join('\n');
  }

  private isInfoRequest(parsed: { intent?: string }, message: string): boolean {
    const intent = String(parsed.intent || '').toUpperCase();
    if (['PRODUCT_INFO', 'PRICE_INFO', 'COMPLAINT', 'CALLBACK', 'HUMAN_TRANSFER'].includes(intent)) {
      return true;
    }
    const text = String(message || '').toLocaleLowerCase('tr-TR');
    if (text.includes('?') && !/(onayl|tamam|evet|kabul|olur)/i.test(text)) return true;
    if (/(muyum|miyim|mısınız|misiniz|mümkün|yapabiliyor|alabilir)/i.test(text)) return true;
    if (/(indirim|iskonto|kampanya|promosyon|komisyon|ek\s*ücret|ek\s*ucret|masraf)/i.test(text)) return true;
    if (/(dana\s+eti|kuzu\s+eti|manda\s+eti|tavuk\s+eti|hindi\s+eti|keçi\s+eti|eti\s+mi|etinden|\bet\s+mi\b|hangi\s+et|içinde[^.!?\n]*et)/i.test(text)) return true;
    return /(içeri|icerik|içindekiler|nedir|neler|hangileri|fiyat|kaç para|kac para|ne kadar|adresiniz|dükkan|dukkan|mağaza|magaza|gelip|gelmek|hazırla|hazirla|şikayet|sikayet|talep|iade|var mı|yok mu|dana mı|tavuk mu|hindi mi|keçi mi|manda mı|acılı mı|acısız mı|kargo|takip|durum)/i.test(text);
  }

  private buildDraftStatePrompt(state: BrainSessionState): string {
    const products = this.normalizeUpsellProducts(state.products);
    const lines: string[] = [];
    if (products.length) {
      lines.push(`Ürünler: ${products.map((p) => `${p.quantity} ${String(p.unit || 'KG').toLowerCase()} ${p.product_name}`).join(', ')}`);
    }
    if (state.customerName) lines.push(`Müşteri adı: ${state.customerName}`);
    const addr = formatAddressWithLocation(state.address, state.district, state.city);
    if (addr) lines.push(`Adres: ${addr}`);
    if (state.payment) lines.push(`Ödeme: ${state.payment}`);
    if (!lines.length) return '';
    return [
      '[AKTİF SİPARİŞ TASLAĞI — GÜNCEL DURUM]',
      ...lines,
      'Bu taslak günceldir. Geçmiş mesajlardaki eski ürün/miktar bilgisini bu taslağın önüne geçirme; bilgi sorusu cevaplarında bu taslağı değiştirme.',
    ].join('\n');
  }

  private detectState(messages: { role: string; content: string }[]): string {
    const lastAssistantMsg = [...messages].reverse().find((m) => m.role === 'assistant')?.content || '';
    if (!lastAssistantMsg) return 'welcome';
    if (/onay|doğru mu|teyit/i.test(lastAssistantMsg)) return 'customer_confirmation';
    if (/adres|teslimat|şehir|ilçe|semt|sokak|cadde|mahalle|neresinde/i.test(lastAssistantMsg)) return 'address';
    if (/ödeme|kart|iban|havale/i.test(lastAssistantMsg)) return 'payment';
    if (/telefon|numara|ulaşabilir/i.test(lastAssistantMsg)) return 'asking_phone';
    return 'ordering';
  }

  /**
   * Metin kanallarinda vedalasmayi deterministik kapatir. Son asistan mesaji
   * zaten vedalasmaysa bos cevap doner; boylece "Hakan Bey" gibi yarim
   * hitap mesajlari tekrar gonderilmez.
   */
  private savedAddressText(address?: string, city?: string): string {
    const a = String(address || '').trim();
    const c = String(city || '').trim();
    if (!a) return c;
    if (!c || a.toLocaleLowerCase('tr-TR').includes(c.toLocaleLowerCase('tr-TR'))) return a;
    return `${a}, ${c}`;
  }

  private districtFromAddress(address?: string, city?: string): string {
    const parts = String(address || '').split(',').map((p) => p.trim()).filter(Boolean);
    const last = parts[parts.length - 1] || '';
    const c = String(city || '').trim().toLocaleLowerCase('tr-TR');
    if (last && last.toLocaleLowerCase('tr-TR') !== c && !last.toLocaleLowerCase('tr-TR').includes(c)) {
      return last;
    }
    return '';
  }

  /** Müşteri kayıtlı adresini onayladığında adresi taslağa aktarır. */
  private async maybeConfirmSavedAddress(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    state: BrainSessionState,
  ): Promise<void> {
    if (input.channel === 'phone' || !state.addressConfirmationPending || !state.savedAddress) return;
    const folded = foldTr(lastMessage);
    const negative = /(hayir|degil|yanlis|farkli|baska)/i.test(folded);
    if (negative) {
      await this.patchSessionState(sessionId, {
        addressConfirmationPending: false,
        savedAddressRejected: true,
      });
      state.addressConfirmationPending = false;
      state.savedAddressRejected = true;
      return;
    }
    if (!/(evet|tamam|dogru|onay|kabul|peki)/i.test(folded)) {
      await this.patchSessionState(sessionId, { addressConfirmationPending: false });
      state.addressConfirmationPending = false;
      return;
    }
    const address = state.savedAddress;
    const city = state.savedCity || state.city || '';
    const district = state.district || this.districtFromAddress(address, city);
    await this.patchSessionState(sessionId, {
      address,
      city,
      district,
      addressConfirmationPending: false,
    });
    state.address = address;
    state.city = city;
    state.district = district;
    state.addressConfirmationPending = false;
  }

  /** Kayıtlı adresi tam olarak okuyup onay ister. */
  private async maybePromptSavedAddress(
    input: BrainInput,
    products: { product_name?: string; quantity?: number; unit?: string }[],
    address: string,
    effectiveName: string,
    state: BrainSessionState,
    sessionId: string,
    duplicateWarning?: string,
    nameJustCompleted = false,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone' || !products.length || address || !state.savedAddress || state.savedAddressRejected) return null;
    if (state.addressConfirmationPending || !this.isCompleteCustomerName(effectiveName)) return null;
    await this.patchSessionState(sessionId, { addressConfirmationPending: true });
    state.addressConfirmationPending = true;
    return {
      reply: `${nameJustCompleted ? `${this.memnunOldumLine(effectiveName)} ` : ''}Kayıtlı adresiniz: ${this.savedAddressText(state.savedAddress, state.savedCity)}.\nBu adres doğru mu?`,
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'ORDER',
    };
  }

  /** Kalan ad-soyad sorusuna aynı mesajda yanıt verilip yan soru sorulursa adı kaydet. */
  private async maybeCaptureNameFromMixedMessage(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
  ): Promise<void> {
    if (input.channel === 'phone' || this.isCompleteCustomerName(sessionState.customerName)) return;
    const lastAssistant = [...input.messages]
      .reverse()
      .find((m) => m.role === 'assistant')?.content || '';
    const foldedAssistant = foldTr(lastAssistant);
    if (!/(ad[ıi]n[ıi]z[ıi].*soyad[ıi]n[ıi]z[ıi]|ad[ıi]n[ıi]z[ıi]\s+ve\s+soyad[ıi]n[ıi]z[ıi]|isminiz|ad[ıi]n[ıi]z[ıi]\s+nedir)/i.test(foldedAssistant)) return;

    const correction = this.extractNameCorrection(lastMessage, sessionState.customerName || '');
    const candidate = correction || this.extractLeadingNameFromMessage(lastMessage);
    if (!candidate || !this.isCompleteCustomerName(candidate)) return;
    await this.patchSessionState(sessionId, { customerName: candidate });
    sessionState.customerName = candidate;
  }

  /**
   * Müşteri mesajı gerçekten ürün/miktar değişikliği içeriyor mu?
   * İsim, adres, ödeme, doğum günü veya yan soru turlarında LLM'in geçmişten
   * tekrar ettiği ürün listesi oturumdaki güncel ürünleri ezmemeli.
   */
  private hasMissingProductQuantity(products: { quantity?: number }[]): boolean {
    return products.some((product) => !(Number(product.quantity) > 0));
  }

  private messageMayChangeProducts(message: string): boolean {
    const folded = foldTr(message);
    if (!folded) return false;
    const hasExplicitQuantity = /\d+(?:[.,]\d+)?\s*(kg|kilo|kilogram|gram|gr|adet|tane|paket|sap|bag|kangal|koli|tepsi|palet)\b/.test(folded);
    if (hasExplicitQuantity) return true;
    if (/(ekle|ekleyelim|ilave|azalt|cikar|cikaralim|artir|arttir|guncelle|degistir)/.test(folded)) {
      return true;
    }
    if (this.isInfoRequest({}, message)) return false;
    if (/\b(kg|kilo|kilogram|gram|gr|adet|tane|paket|sap|bag|kangal|koli|tepsi|palet)\b/.test(folded)) {
      return true;
    }
    return /\b(sucuk|pastirma|kavurma|peynir|kaymak|yumurta|pilic|dana|parmak|klasik|normal|acisiz|acili)\b/.test(folded);
  }

  private memnunOldumLine(name?: string): string {
    const clean = String(name || '').trim();
    if (!clean) return 'Memnun oldum efendim.';
    const first = clean.split(/\s+/)[0];
    const gender = inferCustomerGender(first);
    if (gender === 'male') return `Memnun oldum ${first} Bey.`;
    if (gender === 'female') return `Memnun oldum ${first} Han\u0131m.`;
    return 'Memnun oldum efendim.';
  }

  private extractLeadingNameFromMessage(message: string): string | null {
    const raw = String(message || '').trim().replace(/[?!.,;:]+$/g, '');
    if (!raw) return null;
    const tokens = raw.split(/\s+/).map((token) => token.replace(/^["'“”‘’]+|["'“”‘’.,!;:?]+$/g, ''));
    const leading: string[] = [];
    for (const token of tokens) {
      if (!token) break;
      const key = foldNameKey(token);
      if (['adim', 'ismim', 'benim', 'ben'].includes(key)) continue;
      if (!isNameToken(token)) break;
      leading.push(token);
      if (leading.length >= 4) break;
    }
    if (leading.length < 2) return null;
    return titleCaseTr(leading.join(' '));
  }

  private hasExplicitWeightUnit(folded: string): boolean {
    if (!/\d/.test(folded)) return false;
    return /(?:^|[\s\d])(?:kg|kilo|kilogram|gr|gram)[a-zçğıöşü]*/.test(folded);
  }

  private hasPieceUnit(folded: string): boolean {
    return /\b(adet|tane|sap|sapi|bag|bağ|kangal|demet)\b/.test(folded);
  }

  private extractFirstNumber(folded: string): number | null {
    const match = folded.match(/(\d+(?:[.,]\d+)?)/);
    if (!match) return null;
    const value = Number(match[1].replace(',', '.'));
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  private extractGramFromMessage(folded: string, rows: Record<string, unknown>[]): number | null {
    const explicit = folded.match(/(\d{2,4})\s*(?:gr|gram)[a-zçğıöşü]*/);
    if (explicit) {
      const value = Number(explicit[1]);
      if (Number.isFinite(value) && value > 0) return value;
    }
    if (/(tl|lira)\b/.test(folded) && !/(gr|gram)/.test(folded)) return null;
    const available = sapSucukRows(rows).map(productGram).filter((value) => value > 0);
    if (!available.length) return null;
    const matches = Array.from(folded.matchAll(/\d{2,4}/g))
      .map((m) => Number(m[0]))
      .filter((value) => available.includes(value));
    return matches.length ? matches[0] : null;
  }

  private buildSapGramQuestion(rows: Record<string, unknown>[], quantity: number): string {
    const options = formatSapGramOptions(rows);
    return `Tabii efendim, ${this.formatUpsellQty(quantity)} adet için hangi gramajı istersiniz?${options ? ` ${options} seçeneklerimiz var.` : ''}`;
  }

  private freeShippingThresholdLabel(settings: Record<string, unknown> | null | undefined): string {
    if (settings?.cargo_free_enabled !== true) return '';
    const type = String(settings.cargo_free_type || 'amount');
    if (type === 'weight' && Number(settings.cargo_free_weight) > 0) {
      return `${Number(settings.cargo_free_weight).toLocaleString('tr-TR')} kg`;
    }
    if (type === 'quantity' && Number(settings.cargo_free_quantity) > 0) {
      return `${Number(settings.cargo_free_quantity).toLocaleString('tr-TR')} adet`;
    }
    if (Number(settings.cargo_free_threshold) > 0) {
      return `${Number(settings.cargo_free_threshold).toLocaleString('tr-TR')} TL`;
    }
    return '';
  }

  private async buildSelectedProductReply(params: {
    input: BrainInput;
    sessionId: string;
    sessionState: BrainSessionState;
    products: { product_name: string; quantity: number; unit?: string }[];
    targetName: string;
    quantity: number;
    unitLabel: string;
    messageFolded: string;
    settings: Record<string, unknown> | null | undefined;
  }): Promise<string> {
    const { input, sessionId, sessionState, products, targetName, quantity, unitLabel, messageFolded, settings } = params;
    const offer = await this.maybeBuildPreNameFreeShippingOffer({
      input,
      sessionId,
      sessionState,
      products,
      confirmed: false,
      settings,
      productsChanged: true,
      productBlocked: false,
      infoRequest: false,
      closingMessage: false,
    });
    if (offer) return offer;

    let quote: OrderPricingQuote | null = null;
    try {
      const q = await this.pricing.quote(input.tenantId, products);
      if (q.items.length) quote = q;
    } catch { /* fiyat özeti alınamazsa devam et */ }

    let priceLine = '';
    if (quote && quote.total > 0) {
      const subtotal = Number(quote.subtotal || 0).toLocaleString('tr-TR');
      const total = Number(quote.total || 0).toLocaleString('tr-TR');
      const shipping = Number(quote.shipping || 0);
      const cargoText = quote.free_shipping
        ? 'Ücretsiz'
        : shipping > 0
          ? `${shipping.toLocaleString('tr-TR')} TL`
          : 'Ücretsiz';
      priceLine = ` Ürün bedeli: ${subtotal} TL. Kargo: ${cargoText}. Toplam: ${total} TL.`;
    }
    const thresholdLabel = this.freeShippingThresholdLabel(settings);
    const asksCargo = /(kargo|ucret|fiyat|ne\s*kadar|kac\s*para)/i.test(messageFolded);
    if (quote?.free_shipping && thresholdLabel) {
      priceLine += ` ${thresholdLabel} ve üzeri siparişlerde kargo ücretsiz.`;
    } else if (quote && !quote.free_shipping && asksCargo) {
      priceLine += ` ${await this.buildCargoFeeReply(input.tenantId, products, settings)}`;
    }
    const nextStep = this.upsellNextStep(sessionState);
    return `Tabii efendim, ${this.formatUpsellQty(quantity)} ${unitLabel} ${targetName} seçtiniz.${priceLine}${nextStep ? ' ' + nextStep : ''}`;
  }

  private async maybeHandleUnitClarification(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    if (input.incomingAttachment) return null;
    const folded = foldTr(lastMessage);
    const base = {
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'ORDER',
    };
    const pending = sessionState.unitClarificationPending;

    if (pending?.kind === 'kangal_vs_kg') {
      if (this.hasExplicitWeightUnit(folded)) {
        const isGramOnly = /(?:gr|gram)[a-zçğıöşü]*/.test(folded) && !/(kg|kilo|kilogram)/.test(folded);
        if (pending.kangalHint && !isGramOnly) {
          const rows = await this.productLookup.listActive(input.tenantId);
          const target = kgSucukRows(rows).find((row) => normalizeProductName(row['product_name']).includes('kangal'));
          if (target) {
            const quantity = this.extractFirstNumber(folded) || pending.quantity;
            const targetName = String(target['product_name'] || '').trim();
            const item = { product_name: targetName, quantity, unit: 'KG' };
            const existing = this.normalizeUpsellProducts(sessionState.products)
              .filter((p) => normalizeProductName(p.product_name) !== normalizeProductName(targetName));
            const updatedProducts = [...existing, item];
            await this.patchSessionState(sessionId, {
              products: updatedProducts,
              unitClarificationPending: undefined,
            });
            sessionState.products = updatedProducts;
            sessionState.unitClarificationPending = undefined;
            const settings = await this.getSettings(input.tenantId);
            const reply = await this.buildSelectedProductReply({
              input,
              sessionId,
              sessionState,
              products: updatedProducts,
              targetName,
              quantity,
              unitLabel: 'kg',
              messageFolded: folded,
              settings,
            });
            return { ...base, reply };
          }
        }
        await this.patchSessionState(sessionId, { unitClarificationPending: undefined });
        sessionState.unitClarificationPending = undefined;
        return null;
      }
      if (!this.hasPieceUnit(folded)) {
        if (/(kargo|fiyat|adres|odeme|dekont|havale|iban|iptal|siparis|sipariş|merhaba|tesekkur|teşekkür)/.test(folded)) {
          await this.patchSessionState(sessionId, { unitClarificationPending: undefined });
          sessionState.unitClarificationPending = undefined;
          return null;
        }
        const rows = await this.productLookup.listActive(input.tenantId);
        const quantity = pending.quantity || this.extractFirstNumber(folded) || 1;
        return {
          ...base,
          reply: `Efendim, ${this.formatUpsellQty(quantity)} kg mı yoksa ${this.formatUpsellQty(quantity)} adet (sap) mı istiyorsunuz?${formatSapGramOptions(rows) ? ` Adet olarak ${formatSapGramOptions(rows)} seçeneklerimiz var.` : ''}`,
        };
      }

      const rows = await this.productLookup.listActive(input.tenantId);
      const quantity = pending.quantity || this.extractFirstNumber(folded) || 1;
      if (!sapSucukRows(rows).length) {
        await this.patchSessionState(sessionId, { unitClarificationPending: undefined });
        sessionState.unitClarificationPending = undefined;
        return null;
      }
      const nextPending = { kind: 'sap_gram' as const, quantity };
      await this.patchSessionState(sessionId, { unitClarificationPending: nextPending });
      sessionState.unitClarificationPending = nextPending;
      return { ...base, reply: this.buildSapGramQuestion(rows, quantity) };
    }

    if (pending?.kind === 'sap_gram') {
      const rows = await this.productLookup.listActive(input.tenantId);
      const gram = this.extractGramFromMessage(folded, rows);
      if (gram != null) {
        const target = sapSucukRows(rows).find((row) => productGram(row) === gram) || null;
        if (!target) {
          return { ...base, reply: this.buildSapGramQuestion(rows, pending.quantity) };
        }
        const targetName = String(target['product_name'] || '').trim();
        const saleTypes = parseSaleTypes(target['sale_types']);
        const unit = saleTypes.includes('PAKET') ? 'PAKET' : saleTypes.includes('SAP') ? 'SAP' : normalizeProductUnit(target['unit']);
        const item = { product_name: targetName, quantity: pending.quantity, unit };
        const existing = this.normalizeUpsellProducts(sessionState.products)
          .filter((p) => normalizeProductName(p.product_name) !== normalizeProductName(targetName));
        const updatedProducts = [...existing, item];
        await this.patchSessionState(sessionId, {
          products: updatedProducts,
          unitClarificationPending: undefined,
        });
        sessionState.products = updatedProducts;
        sessionState.unitClarificationPending = undefined;

        const settings = await this.getSettings(input.tenantId);
        const reply = await this.buildSelectedProductReply({
          input,
          sessionId,
          sessionState,
          products: updatedProducts,
          targetName,
          quantity: pending.quantity,
          unitLabel: 'adet',
          messageFolded: folded,
          settings,
        });
        return { ...base, reply };
      }
      if (this.hasExplicitWeightUnit(folded)) {
        await this.patchSessionState(sessionId, { unitClarificationPending: undefined });
        sessionState.unitClarificationPending = undefined;
        return null;
      }
      if (this.hasPieceUnit(folded) || !/(kargo|fiyat|adres|odeme|dekont|havale|iban|iptal|siparis|sipariş|merhaba|tesekkur|teşekkür)/.test(folded)) {
        return { ...base, reply: this.buildSapGramQuestion(rows, pending.quantity) };
      }
      await this.patchSessionState(sessionId, { unitClarificationPending: undefined });
      sessionState.unitClarificationPending = undefined;
      return null;
    }

    if (input.incomingAttachment) return null;
    const quantity = this.extractFirstNumber(folded);
    if (!quantity) return null;
    if (this.hasExplicitWeightUnit(folded) || /\bpaket\b/.test(folded)) return null;
    const hasKangal = /\bkangal\b/.test(folded);
    const hasAdetTane = /\b(adet|tane)\b/.test(folded);
    const hasSap = /\bsap(?:i|lar|ler)?\b/.test(folded);
    const lastAssistant = [...input.messages].reverse().find((m) => m.role === 'assistant')?.content || '';
    const sucukContext = folded.includes('sucuk') || foldTr(lastAssistant).includes('sucuk')
      || (sessionState.products || []).some((p) => normalizeProductName(p.product_name).includes('sucuk'));
    if (!hasKangal && !hasSap && !(hasAdetTane && sucukContext)) return null;

    const rows = await this.productLookup.listActive(input.tenantId);
    if (!sapSucukRows(rows).length) return null;
    if (hasSap) {
      const nextPending = { kind: 'sap_gram' as const, quantity };
      await this.patchSessionState(sessionId, { unitClarificationPending: nextPending });
      sessionState.unitClarificationPending = nextPending;
      return { ...base, reply: this.buildSapGramQuestion(rows, quantity) };
    }
    const pendingNext = { kind: 'kangal_vs_kg' as const, quantity, kangalHint: hasKangal };
    await this.patchSessionState(sessionId, { unitClarificationPending: pendingNext });
    sessionState.unitClarificationPending = pendingNext;
    const options = formatSapGramOptions(rows);
    return {
      ...base,
      reply: `Efendim, ${this.formatUpsellQty(quantity)} kg mı yoksa ${this.formatUpsellQty(quantity)} adet (sap) mı istiyorsunuz?${options ? ` Adet olarak ${options} seçeneklerimiz var.` : ''}`,
    };
  }

  private async maybeHandleProductPriceList(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const folded = foldTr(lastMessage);
    if (!folded.includes('sucuk')) return null;
    if (/(toptan|wholesale)/.test(folded)) return null;
    const asksPrice = /(fiyat|ne\s*kadar|kac\s*para|kaç\s*para|kac\s*lira|kaç\s*lira|nedir|liste)/.test(folded);
    const asksVarieties = /(cesitleriniz|çeşitleriniz|hangileri|neler)/.test(folded);
    if (!asksPrice && !asksVarieties) return null;

    const rows = await this.productLookup.listActive(input.tenantId);
    if (!rows.length) return null;

    const normalizedMessage = normalizeProductName(lastMessage);
    const mentionsExactProduct = rows.some((row) => {
      const name = normalizeProductName(row['product_name']);
      return name.split(/\s+/).length >= 2 && (` ${normalizedMessage} `).includes(` ${name} `);
    });
    const hasSapWord = /\bsap\b/.test(folded);
    const hasPieceWord = /\b(adet|tane|kangal|bag|bağ)\b/.test(folded);
    const variantOnly = /\b(normal|kasap|klasik|acisiz|acili|parmak|dana|kuzu|ceviz|isot|bahar)\b/.test(folded);
    if (variantOnly && !hasSapWord && !hasPieceWord) return null;
    if (!hasSapWord && (this.hasExplicitWeightUnit(folded) || mentionsExactProduct)) return null;

    const reply = (hasSapWord || (hasPieceWord && !mentionsExactProduct))
      ? formatSapSucukPriceList(rows)
      : formatKgSucukPriceList(rows);
    if (!reply) return null;
    return {
      reply,
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRICE_INFO',
    };
  }

  /** Müşteri WhatsApp/SMS yönlendirmesinden sonra sipariş özeti + IBAN bilgisini sorarsa determinant cevap. */
  private async maybeHandlePaymentInfoRequest(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    orderContextId?: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone' || input.channel === 'sms') return null;
    const folded = foldTr(lastMessage);
    const asksInfo = /(siparis[^.!?\n]*(ozet|bilgi)|ozet[^.!?\n]*siparis|havale[^.!?\n]*(bilgi|gonder|alabilir|nasil|nerede)|hesap\s*bilgi|iban|nasil\s*ode|odeme\s*bilgi)/.test(folded);
    if (!asksInfo) return null;
    if (/(yaptim|odedim|gonderdim|attim|dekont)/.test(folded) && !/(ozet|bilgi|alabilir|nasil)/.test(folded)) return null;

    let orderId = orderContextId || (await this.getSessionOrderId(sessionId));
    if (!orderId) {
      const state = await this.getSessionState(sessionId);
      orderId = String(state.orderTargetId || '').trim();
    }
    if (!orderId && input.phone) {
      try {
        const pending = await this.orderEngine.findAwaitingDekontOrders(input.tenantId, input.phone);
        if (pending.length === 1) orderId = String(pending[0].id);
      } catch { /* yoksay */ }
    }
    if (!orderId) return null;

    const { data: orderRow } = await this.supabase.db
      .from('orders')
      .select('id, order_number, total_price, payment_method, customer_name, customer_address, customer_city, customer_district')
      .eq('id', orderId)
      .maybeSingle();
    const order = orderRow as Record<string, unknown> | null;
    if (!order) return null;
    if (String(order.payment_method || '').toLowerCase() !== 'iban') return null;
    const { data: itemRows } = await this.supabase.db
      .from('order_items')
      .select('product_name, quantity, unit')
      .eq('order_id', orderId);
    const items = ((itemRows || []) as Record<string, unknown>[]).map((it) => ({
      product_name: String(it.product_name || ''),
      quantity: Number(it.quantity || 0),
      unit: String(it.unit || 'KG'),
    }));
    const [{ data: tenant }, { data: settings }] = await Promise.all([
      this.supabase.db.from('tenants').select('company_name, iban').eq('id', input.tenantId).maybeSingle(),
      this.supabase.db.from('tenant_settings').select('bank_name, recipient_name, iban_number').eq('tenant_id', input.tenantId).maybeSingle(),
    ]);
    const tenantName = String((tenant as any)?.company_name || '').trim();
    const iban = String((settings as any)?.iban_number || (tenant as any)?.iban || '').trim();
    const bankName = String((settings as any)?.bank_name || '').trim();
    const accountHolder = String((settings as any)?.recipient_name || tenantName || '').trim();
    let cargoLine = '';
    try {
      const quote = await this.pricing.quote(input.tenantId, items);
      if (quote.items.length) {
        cargoLine = quote.free_shipping
          ? 'Kargo: Ücretsiz'
          : quote.shipping > 0 ? `Kargo: ${quote.shipping.toLocaleString('tr-TR')} TL` : 'Kargo: Ücretsiz';
      }
    } catch { /* yoksay */ }
    const itemsText = items.map((p) => `${p.quantity} ${p.unit.toLowerCase()} ${p.product_name}`).join(', ');
    const orderNumber = String(order.order_number || '').trim();
    const address = formatAddressWithLocation(
      String(order.customer_address || ''),
      String(order.customer_district || ''),
      String(order.customer_city || ''),
    );
    const reply = [
      `Sipariş No: #${orderNumber}`,
      `Alıcı: ${String(order.customer_name || '') || '-'}`,
      `Ürünler: ${itemsText || '-'}`,
      `Toplam: ${Number(order.total_price || 0).toLocaleString('tr-TR')} TL`,
      cargoLine,
      'Ödeme: Havale/EFT',
      bankName ? `Banka: ${bankName}` : '',
      accountHolder ? `Hesap Sahibi: ${accountHolder}` : '',
      iban ? `IBAN: ${iban}` : '',
      `Açıklama: #${orderNumber}`,
      address ? `Teslimat: ${address}` : '',
      'Dekontu bu sohbete yanıt olarak gönderin; ödeme onaylandığında siparişiniz hazırlanacak.',
    ].filter(Boolean).join('\n');
    return {
      reply,
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  /**
   * Toptan fiyat bilgi talebini karşılar: miktarı toplar ve panele talep açar.
   * Telefon akışı etkilenmez.
   */
  /**
   * Instagram'da telefon bilgisi yokken müşteri numara paylaşmak istemezse:
   * önce neden gerektiğini açıklar; kargo firması sorulursa panel ayarını cevaplar;
   * red devam ederse veya kargo firmasında kayıtlı numarası olduğunu söylerse
   * sipariş oluşturmadan esnafa manuel geri dönüş talebi açar.
   */
  private async maybeHandleInstagramPhoneRefusal(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
    settings: Record<string, unknown> | null | undefined,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel !== 'instagram') return null;
    if (String(sessionState.phone || input.phone || '').trim()) return null;
    if (sessionState.orderTargetId) return null;

    const rawDigits = String(lastMessage || '').replace(/\D/g, '');
    if (rawDigits.length >= 10) return null;

    const folded = foldTr(lastMessage);
    const asksCargoFirm = /(hangi\s*kargo|kargo[^.!?\n]*(firma|sirket|marka|anlasma)|(firma|sirket)[^.!?\n]*kargo)/i.test(folded);
    const carrierRegistered = /(kargo[^.!?\n]*(numara|numaram|kayit|kayitli|telefon)|(numara|numaram)[^.!?\n]*kargo|kargo[^.!?\n]*(beni|arar|aray|ulas)|beni\s*kargo)/i.test(folded);
    const refuses = /(telefon[^.!?\n]*(verme|vermek|paylas|istemiyorum|istemem|yok|olmayacak)|numara[^.!?\n]*(verme|vermek|paylas|istemiyorum|istemem|yok|olmayacak)|telefonum\s*yok|numaram\s*yok|telefon\s*paylasmak\s*istemiyorum|numara\s*paylasmak\s*istemiyorum)/i.test(folded);
    if (!asksCargoFirm && !carrierRegistered && !refuses && !sessionState.manualOrderRequested) return null;

    if (sessionState.manualOrderRequested) {
      return {
        reply: 'Talebiniz yetkili arkadaşlara iletildi efendim; sizinle iletişime geçecekler.',
        confidence: 100,
        orderCreated: false,
        sessionId,
        needsHuman: true,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        intent: 'CALLBACK',
      };
    }

    if (asksCargoFirm && !carrierRegistered) {
      const firms = this.configuredCargoFirmNames(settings);
      const firmText = firms.length
        ? `Kargo firmamız ${firms.join(', ')}.`
        : 'Kargo firması bilgimiz sistemde tanımlı değil; yetkili arkadaşlarımız bilgi verecek.';
      if (refuses) {
        await this.patchSessionState(sessionId, { phoneRefusalPending: true });
        sessionState.phoneRefusalPending = true;
      }
      return {
        reply: `${firmText} Teslimat için kargo firmamızın sizi arayabilmesi adına telefon numaranız gerekiyor.`,
        confidence: 100,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        intent: 'PRODUCT_INFO',
      };
    }

    if (carrierRegistered || (refuses && sessionState.phoneRefusalPending)) {
      await this.createInstagramManualOrderRequest(input, sessionId, sessionState, lastMessage);
      return {
        reply: 'Anladım efendim, durumu yetkili arkadaşlara iletiyorum.',
        confidence: 100,
        orderCreated: false,
        sessionId,
        needsHuman: true,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        intent: 'CALLBACK',
      };
    }

    await this.patchSessionState(sessionId, { phoneRefusalPending: true });
    sessionState.phoneRefusalPending = true;
    return {
      reply: 'Efendim, teslimat için kargo firmamızın sizi arayabilmesi adına telefon numaranız gerekiyor.',
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  private configuredCargoFirmNames(settings: Record<string, unknown> | null | undefined): string[] {
    const labels: Record<string, string> = {
      yurtici: 'Yurtiçi Kargo',
      mng: 'MNG Kargo',
      aras: 'Aras Kargo',
      surat: 'Sürat Kargo',
      ptt: 'PTT Kargo',
      trendyol: 'Trendyol Express',
      dhl: 'DHL',
    };
    const names: string[] = [];
    const defaultRaw = String(settings?.default_cargo_company || '').trim();
    if (defaultRaw) {
      const defaultLabel = labels[defaultRaw.toLowerCase()] || defaultRaw;
      names.push(defaultLabel);
    }
    for (const [key, label] of Object.entries(labels)) {
      if (settings?.[`${key}_enabled`] && !names.includes(label)) names.push(label);
    }
    return names;
  }

  private async createInstagramManualOrderRequest(
    input: BrainInput,
    sessionId: string,
    sessionState: BrainSessionState,
    lastMessage: string,
  ): Promise<void> {
    if (sessionState.manualOrderRequested) return;
    const products = this.normalizeUpsellProducts(sessionState.products)
      .map((p) => `${this.formatUpsellQty(Number(p.quantity) || 0)} ${this.upsellUnitLabel(String(p.unit || 'KG'))} ${p.product_name}`)
      .join(', ') || 'Henüz ürün bilgisi yok';
    const address = formatAddressWithLocation(sessionState.address, sessionState.district, sessionState.city) || 'Adres henüz alınmadı';
    const igUser = String(input.channelUserId || input.phone || sessionState.phone || '').trim() || 'Bilinmiyor';
    const description = [
      '[INSTAGRAM] Manuel sipariş geri dönüş talebi — müşteri telefon numarası paylaşmak istemiyor.',
      `Müşteri: ${sessionState.customerName || 'Bilinmiyor'}`,
      `Instagram: ${igUser}`,
      `Ürünler: ${products}`,
      `Adres: ${address}`,
      `Son mesaj: ${String(lastMessage || '').slice(0, 200)}`,
    ].join(' | ');
    try {
      await this.complaintProcessor.process({
        tenantId: input.tenantId,
        customer: { name: sessionState.customerName, phone: '' },
        complaintType: 'manual_order',
        complaintSeverity: 'HIGH',
        complaintConfidence: 100,
        description,
        channel: 'instagram',
        sessionId,
      });
    } catch (e) {
      this.logger.warn(`Instagram manuel sipariş talebi açılamadı: ${(e as Error).message}`);
    }
    await this.patchSessionState(sessionId, { manualOrderRequested: true, phoneRefusalPending: false });
    sessionState.manualOrderRequested = true;
    sessionState.phoneRefusalPending = false;
  }

  private async appendOrderCustomerNote(orderId: string, note: string): Promise<void> {
    try {
      const { data } = await this.supabase.db
        .from('orders')
        .select('customer_note')
        .eq('id', orderId)
        .maybeSingle();
      const current = String((data as Record<string, unknown> | null)?.customer_note || '').trim();
      if (current.includes(note)) return;
      await this.supabase.db
        .from('orders')
        .update({ customer_note: [current, note].filter(Boolean).join(' ') })
        .eq('id', orderId);
    } catch (e) {
      this.logger.warn(`Sipariş notu kaydedilemedi: ${(e as Error).message}`);
    }
  }

  private isQrPaymentQuestion(message: string): boolean {
    const folded = foldTr(message);
    const token = /(^|[^a-z0-9])(qr|kare\s*kod\w*)(?=$|[^a-z0-9])/gi;
    const paymentOrQuestion = /^(?:(?:kodu?|kodunu|kodunuz|kodunuzu|kodlu)\s+)?(?:(?:ile|den|dan|uzerinden|kullanarak|seklinde|uzerine)\s+)?(?:odeme\w*|ode\w*|pay\w*|taksit\w*|kart\w*|nakit\w*|kapida\w*|havale\w*|pos\w*|link\w*|yap\w*|kullan\w*|kabul\w*|gecerli\w*|mumkun\w*|var\s*mi|varmi|muyum|miyim|muyuz|miyiz|olur\s*mu|olurmu|istiyorum)/i;
    let match: RegExpExecArray | null;
    while ((match = token.exec(folded)) !== null) {
      const end = match.index + match[0].length;
      const tail = folded.slice(end).replace(/^[^a-z0-9]+/i, '');
      if (paymentOrQuestion.test(tail)) return true;
    }
    return false;
  }

  private async maybeHandleQrPaymentRequest(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
    existingOrderId?: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    if (!this.isQrPaymentQuestion(lastMessage)) return null;

    await this.patchSessionState(sessionId, { qrPaymentRequested: true });
    sessionState.qrPaymentRequested = true;
    if (existingOrderId) await this.appendOrderCustomerNote(existingOrderId, QR_PAYMENT_NOTE);
    return {
      reply: QR_PAYMENT_REPLY,
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  private async maybeHandleInfoOrLinkRequest(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
    settings: Record<string, unknown> | null | undefined,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const folded = foldTr(lastMessage);
    // Ödeme linki/QR istekleri mevcut ödeme akışına gider; bu handler karışmaz.
    const paymentContext = /\b(odeme|odemek|oder|pay|havale|iban|paytr|iyzico|kapida|qr)\b|kredi\s*karti/i.test(folded);
    if (paymentContext) return null;

    const imageRequest = /(^|\s)(gorsel|fotograf|resim|foto|katalog)[a-z]*\b/i.test(folded);
    const websiteQuestion = /(web\s*siteniz|web\s*sayfaniz|web\s*adresiniz|web\s*sitesi\b|siteniz\s*(var|nedir)|site\s*adresiniz|internet\s*siteniz)/i.test(folded);
    const otherLinkRequest = /\b(link|url|linki|linkini|linkler)\b|web\s*adresi|site\s*adresi|sayfa\s*baglant|baglanti|www\./i.test(folded);
    if (!imageRequest && !websiteQuestion && !otherLinkRequest) return null;

    const url = normalizeWebsiteUrl(settings?.website_url);
    const base = {
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
    const insistReply = 'Efendim, bu talebinizi yetkili arkadaşlara iletiyorum, yardımcı olacaklardır.';

    if (imageRequest) {
      if (url) {
        return { ...base, reply: `Efendim, ürün görsellerimize buradan bakabilirsiniz: ${url}` };
      }
      if (sessionState.productImageTicketCreated) {
        return { ...base, reply: insistReply };
      }
      if (sessionState.productImageRequestAsked) {
        await this.ensureInfoRequestTicket(
          input,
          sessionId,
          sessionState,
          'product_image_request',
          `Ürün görseli talebi (web sitesi adresi tanımlı değil): "${String(lastMessage || '').trim().slice(0, 300)}"`,
        );
        await this.patchSessionState(sessionId, { productImageTicketCreated: true });
        sessionState.productImageTicketCreated = true;
        return { ...base, reply: insistReply, needsHuman: true };
      }
      await this.patchSessionState(sessionId, { productImageRequestAsked: true });
      sessionState.productImageRequestAsked = true;
      return { ...base, reply: 'Efendim, maalesef şu an da ürün görseli bulunmuyor.' };
    }

    if (websiteQuestion) {
      if (url) {
        return { ...base, reply: `Efendim, web sitemiz: ${url}` };
      }
      if (sessionState.websiteTicketCreated) {
        return { ...base, reply: insistReply };
      }
      if (sessionState.websiteRequestAsked) {
        await this.ensureInfoRequestTicket(
          input,
          sessionId,
          sessionState,
          'website_request',
          `Web sitesi adresi talebi (panelde tanımlı değil): "${String(lastMessage || '').trim().slice(0, 300)}"`,
        );
        await this.patchSessionState(sessionId, { websiteTicketCreated: true });
        sessionState.websiteTicketCreated = true;
        return { ...base, reply: insistReply, needsHuman: true };
      }
      await this.patchSessionState(sessionId, { websiteRequestAsked: true });
      sessionState.websiteRequestAsked = true;
      return { ...base, reply: 'Efendim, sistemde kayıtlı web sitemiz görünmüyor.' };
    }

    return {
      ...base,
      reply: 'Efendim, bu konuda size yardımcı olamayacağım; siparişle ilgili yardımcı olabilirim.',
    };
  }

  private async maybeHandleMissingSapRequest(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const folded = foldTr(lastMessage);
    const mentionsSap = /(^|[^a-z])sap(?:i)?([^a-z]|$)/i.test(folded) || /sap\s*sucuk/i.test(folded);
    if (!mentionsSap) return null;

    let hasSapProduct = false;
    try {
      const { data, error } = await this.supabase.db
        .from('products')
        .select('product_name, category, sale_types, ai_rules')
        .eq('tenant_id', input.tenantId)
        .eq('active', true)
        .is('deleted_at', null);
      if (error) return null;
      hasSapProduct = ((data || []) as Array<Record<string, unknown>>).some((p) => isSapProductRow(p));
    } catch {
      return null;
    }
    // Panelde SAP ürünü varsa seçim/fiyat akışını prompt + katalog yönetir.
    if (hasSapProduct) return null;

    const base = {
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
    const insistReply = 'Efendim, sistemde sap olarak seçenek görünmüyor; talebinizi aldım, yetkili arkadaşlara iletiyorum, size en kısa zamanda dönüş yapacaklardır.';
    if (sessionState.sapMissingTicketCreated) {
      return { ...base, reply: insistReply };
    }
    if (sessionState.sapMissingAsked) {
      await this.ensureInfoRequestTicket(
        input,
        sessionId,
        sessionState,
        'sap_request',
        `SAP sucuk talebi (panelde SAP ürünü tanımlı değil): "${String(lastMessage || '').trim().slice(0, 300)}"`,
      );
      await this.patchSessionState(sessionId, { sapMissingTicketCreated: true });
      sessionState.sapMissingTicketCreated = true;
      return { ...base, reply: insistReply, needsHuman: true };
    }
    await this.patchSessionState(sessionId, { sapMissingAsked: true });
    sessionState.sapMissingAsked = true;
    return {
      ...base,
      reply: 'Efendim, sap sucukların ağırlığı değişebileceği için net tutar ancak tartımdan sonra belirlenir; bu nedenle kilogram olarak alırsanız net tutarı söyleyebilirim.',
    };
  }

  private async ensureInfoRequestTicket(
    input: BrainInput,
    sessionId: string,
    state: BrainSessionState,
    complaintType: string,
    description: string,
  ): Promise<void> {
    try {
      await this.complaintProcessor.process({
        tenantId: input.tenantId,
        customer: {
          name: state.customerName,
          phone: state.phone || input.phone,
        },
        complaintType,
        complaintSeverity: 'LOW',
        complaintConfidence: 100,
        description,
        channel: input.channel,
        sessionId,
      });
    } catch (e) {
      this.logger.warn(`Talep kaydedilemedi (${complaintType}): ${(e as Error).message}`);
    }
  }

  private async maybeHandleWholesaleInfoRequest(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const pending = sessionState.wholesaleInfoPending === true;
    const infoIntent = this.isWholesaleInfoIntent(lastMessage);
    if (!pending && !infoIntent) return null;

    const quantity = this.extractWholesaleQuantity(lastMessage);
    if (!quantity) {
      if (pending) {
        await this.patchSessionState(sessionId, { wholesaleInfoPending: false });
        sessionState.wholesaleInfoPending = false;
        return null;
      }
      await this.patchSessionState(sessionId, { wholesaleInfoPending: true });
      sessionState.wholesaleInfoPending = true;
      return {
        reply:
          'Efendim toptan fiyatlandırma konusunda doğrudan yetkim bulunmuyor, ancak talebinizi yetkili ekibimize hemen iletebilirim. İlgili arkadaşlarımız size en doğru teklifi sunacaklardır. Ne kadar alım yapmayı düşünüyorsunuz?',
        confidence: 100,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        intent: 'PRODUCT_INFO',
      };
    }

    const state = await this.getSessionState(sessionId);
    const productsText = (state.products || [])
      .filter((p) => p && p.product_name)
      .map((p) => `${p.quantity} ${p.unit || 'KG'} ${p.product_name}`)
      .join(', ');
    const description = [
      'Toptan fiyat bilgi talebi.',
      `Miktar: ${quantity.quantity} ${quantity.unit}.`,
      productsText ? `Oturumdaki ürün: ${productsText}.` : '',
      `Müşteri mesajı: "${String(lastMessage || '').trim().slice(0, 300)}"`,
    ]
      .filter(Boolean)
      .join(' ');

    await this.ensureWholesaleLead(input, sessionId, description, state);
    await this.patchSessionState(sessionId, { wholesaleInfoPending: false });
    sessionState.wholesaleInfoPending = false;

    return {
      reply:
        'Teşekkür ederim. Toptan fiyat talebinizi ilgili ekibimize ilettim; en doğru teklif için sizinle iletişime geçecekler.',
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: true,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  private isWholesaleInfoIntent(lastMessage: string): boolean {
    const raw = String(lastMessage || '');
    const folded = foldTr(raw);
    if (!/\btoptan\b/.test(folded)) return false;
    if (/(istemiyorum|vazgec|hayir|degil|gerek\s*yok|sonra)/i.test(folded)) return false;
    if (/(indirim|iskonto|kampanya|promosyon)/i.test(folded)) return false;
    const orderIntent = /(siparis\s*ver|siparis\s*olustur|alacagim|almak\s*istiyorum|ekle|onayliyorum|verelim|istiyorum)/i.test(folded);
    const infoCue = /(fiyat|fiyatlandirma|teklif|ne\s*kadar|kac\s*para|nasil|nedir|bilgi|ogrenebilir|alabilir\s*miyim|sorabilir\s*miyim|var\s*mi|\?)/i.test(folded);
    if (!infoCue) return false;
    if (orderIntent && !/(nedir|ne\s*kadar|kac\s*para|bilgi|ogrenebilir|alabilir\s*miyim|sorabilir\s*miyim|\?)/i.test(folded)) {
      return false;
    }
    return true;
  }

  private extractWholesaleQuantity(message: string): { quantity: number; unit: string } | null {
    const folded = foldTr(String(message || '')).replace(/(\d)[.,](\d)/g, '$1.$2');
    const withUnit = folded.match(/(\d+(?:\.\d+)?)\s*(kg|kilo|kilogram|adet|tane|sap|koli|tepsi|palet)\b/i);
    if (withUnit) {
      const quantity = Number(withUnit[1]);
      if (!Number.isFinite(quantity) || quantity <= 0) return null;
      const units: Record<string, string> = {
        kg: 'KG',
        kilo: 'KG',
        kilogram: 'KG',
        adet: 'ADET',
        tane: 'ADET',
        sap: 'SAP',
        koli: 'KOLI',
        tepsi: 'TEPSI',
        palet: 'PALET',
      };
      return { quantity, unit: units[withUnit[2].toLowerCase()] || 'KG' };
    }
    const plain = folded.trim().match(/^(\d+(?:\.\d+)?)$/);
    if (plain) {
      const quantity = Number(plain[1]);
      if (Number.isFinite(quantity) && quantity > 0) return { quantity, unit: 'KG' };
    }
    return null;
  }

  private async ensureWholesaleLead(
    input: BrainInput,
    sessionId: string,
    description: string,
    state: BrainSessionState,
  ): Promise<void> {
    if (state.wholesaleLeadCreated) return;
    try {
      await this.complaintProcessor.process({
        tenantId: input.tenantId,
        customer: {
          name: state.customerName,
          phone: state.phone || input.phone,
        },
        complaintType: 'wholesale_quote',
        complaintSeverity: 'LOW',
        complaintConfidence: 100,
        description,
        channel: input.channel,
        sessionId,
      });
    } catch (e) {
      this.logger.warn(`Toptan teklif talebi kaydedilemedi: ${(e as Error).message}`);
    }
    await this.patchSessionState(sessionId, { wholesaleLeadCreated: true });
    state.wholesaleLeadCreated = true;
  }

  /**
   * Toptan miktarı panelde tanımlı minimum miktara göre belirlenir.
   * Eşik karşılanıp toptan fiyat tanımlı değilse sipariş durdurulur ve panele talep açılır.
   */
  private async maybeHandleWholesaleLead(
    input: BrainInput,
    products: { product_name?: string; quantity?: number; unit?: string }[],
    sessionId: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone' || !products.length) return null;

    const { data: rows } = await this.supabase.db
      .from('products')
      .select('product_name, wholesale_price, wholesale_min_qty, active')
      .eq('tenant_id', input.tenantId)
      .eq('active', true);
    const list = (rows || []) as Array<Record<string, unknown>>;
    const norm = (value: unknown) => String(value || '').toLocaleLowerCase('tr-TR').trim();
    let missing = false;

    for (const p of products) {
      const product = list.find((row) =>
        norm(row.product_name) === norm(p.product_name) ||
        norm(row.product_name).includes(norm(p.product_name)) ||
        norm(p.product_name).includes(norm(row.product_name)),
      );
      if (!product) continue;
      const min = Number(product.wholesale_min_qty || 0);
      const wholesale = Number(product.wholesale_price || 0);
      const qty = Number(p.quantity) || 0;
      if (min > 0 && qty >= min && !(wholesale > 0)) missing = true;
    }

    if (!missing) return null;

    const state = await this.getSessionState(sessionId);
    await this.ensureWholesaleLead(
      input,
      sessionId,
      `Toptan fiyat talebi: ${products.map((p) => `${p.quantity} ${p.unit || 'KG'} ${p.product_name}`).join(', ')}. Ürün için toptan fiyat/minimum miktar tanımlı değil.`,
      state,
    );

    return {
      reply: 'Toptan talebiniz oluştu, arkadaşlara yönlendirdim, teşekkür ederiz.',
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: true,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  /**
   * Sipariş sonrası "tamam/peki" gibi kısa onaylarda AI'nın sipariş
   * oluşturma veya doğum günü sorusunu yeniden üretmesini engeller.
   */
  private async maybeHandlePostOrderShortAck(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    orderContextId?: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone' || !orderContextId) return null;
    const folded = foldTr(lastMessage).replace(/[.!?]+$/g, '').trim();
    const lastAssistant = [...input.messages]
      .reverse()
      .find((m) => m.role === 'assistant')?.content || '';
    const assistantFolded = foldTr(lastAssistant);
    const alreadyClosed = /(rica\s*ederim|iyi\s*gunler|gorusuruz|hosca\s*kal|kendinize\s*iyi\s*bak)/i.test(assistantFolded);
    const alreadyAskedFollowUp = /(baska\s*bir\s*isteginiz\s*var\s*mi|baska\s*bir\s*iste[g\u011f]iniz\s*var\s*m[\u0131i])/i.test(assistantFolded);
    const negativeClose = /^(yok|hayir|gerek\s*yok|istemiyorum|baska\s*yok|baska\s*istemiyorum|tamam\s*yok)$/.test(folded);
    if (negativeClose) {
      return {
        reply: alreadyClosed ? '' : 'Peki efendim, size iyi g\u00fcnler dilerim.',
        confidence: 100,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        intent: 'CALLBACK',
        sessionClosed: true,
      };
    }
    if (!/^(tamam|tamamdir|peki|oldu|anladim)$/.test(folded)) return null;

    if (alreadyAskedFollowUp) {
      return {
        reply: alreadyClosed ? '' : 'Rica ederim, size iyi g\u00fcnler dilerim.',
        confidence: 100,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        intent: 'CALLBACK',
        sessionClosed: true,
      };
    }
    const asksForField = /(ad[i]?n[i]?z|adres|telefon|odeme|nakit|kredi\s*kart|havale|onayl[i]?yor|dogum|tarih|dekont|iban|hesap\s*bilgi)/i.test(assistantFolded);
    if (asksForField) return null;

    return {
      reply: 'Peki efendim, ba\u015fka bir iste\u011finiz var m\u0131?',
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'CALLBACK',
    };
  }

  private async maybeHandleTextClosing(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const folded = foldTr(lastMessage);
    const hasQuestion = /\?|(ne\s*zaman|nasil|nas\u0131l|ne\s*kadar|nerede|hangi|miyim|misin|m\u0131s\u0131n|musun|m\u00fcs\u00fcn)|\b(mi|mu|m\u0131|m\u00fc)\b/i.test(folded);
    const hasBirthdayInfo = /(do[g\u011f]um|birthday)/i.test(folded);
    const hasActionRequest = /(kargo|gonder|teslimat|paket|aciliyet|bugun|isterim|istiyorum|yapin|verin|kargola|siparis)/i.test(folded);
    const farewell = /(^|\s)(tesekkur|tesekkurler|sagol|sagolun|iyi\s*gunler|gorusuruz|hosca\s*kal|kendinize\s*iyi\s*bak|kolay\s*gelsin)\b/i.test(folded);
    if (!farewell || hasQuestion || hasBirthdayInfo || hasActionRequest) return null;

    const lastAssistant = [...input.messages]
      .reverse()
      .find((m) => m.role === 'assistant')?.content || '';
    const alreadyClosed = /(rica\s*ederim|iyi\s*gunler|gorusuruz|hosca\s*kal|kendinize\s*iyi\s*bak)/i.test(foldTr(lastAssistant));
    return {
      reply: alreadyClosed ? '' : 'Rica ederim, size iyi g\u00fcnler dilerim.',
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'CALLBACK',
      sessionClosed: true,
    };
  }

  /**
   * Bekleyen IBAN siparisinde "birazdan gonderecegim / tamam" gibi mesajlara
   * fiyat ozeti yerine dekont hatirlatmasi verir. Telefon akisina dokunmaz.
   */
  private async maybeHandlePendingIbanAck(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const sessionOrderId = await this.getSessionOrderId(sessionId);
    if (!sessionOrderId) return null;
    const order = await this.getOrderContext(sessionOrderId);
    if (!order) return null;
    if (String(order.payment_method || '').toLowerCase() !== 'iban') return null;

    const paymentStatus = String(order.payment_status || '').toLowerCase();
    if (!['awaiting_dekont', 'dekont_alindi', 'waiting'].includes(paymentStatus)) return null;

    const folded = foldTr(lastMessage);
    const paymentCue = /(dekont|odeme|havale|eft|iban|para|ucret|tutar)/.test(folded);
    const otherCue = /(urun|kargo|siparis|paket|hediye)/.test(folded);
    if (otherCue && !paymentCue) return null;
    const compactAck = folded.replace(/[.!?,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
    const genericAck = /^(tamam|tamamdir|peki|olur)$/.test(compactAck);
    const lastAssistant = [...input.messages]
      .reverse()
      .find((m) => m.role === 'assistant')?.content || '';
    const lastAssistantFolded = foldTr(lastAssistant);
    if (paymentStatus === 'dekont_alindi' && genericAck) {
      const askedBirthday = /(dogum\s*gununuzu|dogum\s*tarihinizi|dogum\s*gununuzde)/i.test(lastAssistantFolded);
      if (askedBirthday) return null;
      if (/(dekontunuzu aldim|dekontunuz alindi|siparis numaraniz)/i.test(lastAssistantFolded)) {
        return {
          reply: 'Peki efendim, ba\u015fka bir iste\u011finiz var m\u0131?',
          confidence: 100,
          orderCreated: false,
          sessionId,
          needsHuman: false,
          maintenanceMode: false,
          afterHours: false,
          duplicateWarning,
          intent: 'CALLBACK',
        };
      }
      return null;
    }
    const birthdayContext = /(dogum|birthday|ozel\s+gununuzde)/i.test(lastAssistantFolded)
      && /(gun|tarih|indirim|surpriz)/i.test(lastAssistantFolded);
    const sideQuestion = /\?|(nasil|ne\s*zaman|nerede|hangi|ne\s*kadar|haber|bilgi|indirim|sor|ogren|yararlan)/i.test(folded);
    if (birthdayContext && sideQuestion && !paymentCue) return null;
    const pendingAck = /(birazdan|biraz\s*sonra|gonderince|gönderince|gonderecegim|göndereceğim|gondereyim|göndereyim|atacagim|atacağım|atarim|atarım|atayim|atayım|odeyince|ödeyince|yazarim|yazarım|bilgi\s*veririm|dekont|havale|eft|iban|gonderdim|gönderdim|tamam|tamamdir|tamamdır|olur|peki)/i.test(folded);
    if (!pendingAck) return null;

    const reply = paymentStatus === 'dekont_alindi'
      ? 'Dekontunuz alındı; onay bekliyor. Onaylandığında siparişiniz hazırlanıp kargoya verilecek.'
      : 'Dekontunuzu bekliyoruz. Hazır olduğunuzda gönderebilirsiniz; dekont onaylandığında siparişiniz hazırlanıp kargoya verilecek.';
    return {
      reply,
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  private productsFingerprint(
    products: { product_name?: string; quantity?: number; unit?: string }[],
  ): string {
    return this.normalizeUpsellProducts(products)
      .map((p) => `${normalizeProductName(p.product_name)}|${Number(p.quantity) || 0}|${normalizeProductUnit(p.unit)}`)
      .sort()
      .join(';');
  }

  private async maybeBuildPreNameFreeShippingOffer(params: {
    input: BrainInput;
    sessionId: string;
    sessionState: BrainSessionState;
    products: { product_name?: string; quantity?: number; unit?: string }[];
    confirmed: boolean;
    settings: Record<string, unknown> | null | undefined;
    orderContextId?: string;
    productsChanged: boolean;
    productBlocked: boolean;
    infoRequest: boolean;
    closingMessage: boolean;
  }): Promise<string | null> {
    const { input, sessionId, sessionState, settings } = params;
    if (input.channel !== 'whatsapp' && input.channel !== 'instagram') return null;
    if (!params.products.length || !params.productsChanged || params.confirmed) return null;
    if (params.productBlocked || params.infoRequest || params.closingMessage) return null;
    if (params.orderContextId || sessionState.orderTargetId || sessionState.upsellPending) return null;
    if (sessionState.freeShippingUpsellSuggested) return null;
    if (!settings || settings.cargo_free_enabled !== true) return null;

    const type = String(settings.cargo_free_type || 'amount');
    if (type !== 'weight' && type !== 'quantity') return null;
    const threshold = type === 'weight'
      ? Number(settings.cargo_free_weight || 0)
      : Number(settings.cargo_free_quantity || 0);
    if (!(threshold > 0)) return null;

    const products = this.normalizeUpsellProducts(params.products);
    if (!products.length) return null;

    const productWeights = new Map<string, number>();
    try {
      const activeRows = await this.productLookup.listActive(input.tenantId);
      for (const row of activeRows) {
        productWeights.set(normalizeProductName(row['product_name']), productGram(row));
      }
    } catch { /* ağırlık bilgisi yoksa yalnızca KG/GR teklifi yapılır */ }

    let quote: OrderPricingQuote;
    try {
      quote = await this.pricing.quote(
        input.tenantId,
        products.map((p) => ({
          product_name: String(p.product_name || ''),
          quantity: Number(p.quantity) || 0,
          unit: p.unit,
        })),
      );
    } catch {
      return null;
    }
    if (!quote.items.length || quote.free_shipping) return null;

    const current = type === 'weight' ? quote.total_weight_kg : quote.total_quantity;
    if (!(current > 0) || current >= threshold || threshold - current > 1) return null;

    const candidate = this.buildUpsellCandidate(products, current, threshold, type, productWeights);
    if (!candidate) return null;

    const thresholdText = `${threshold.toLocaleString('tr-TR')} ${type === 'weight' ? 'kg' : 'adet'}`;
    const summary = products
      .map((p) => `${this.formatUpsellQty(Number(p.quantity) || 0)} ${this.upsellUnitLabel(String(p.unit || 'KG'))} ${p.product_name}`)
      .join(', ');
    const subtotal = Number(quote.subtotal || quote.total || 0);
    const priceText = subtotal > 0 ? ` Ürün bedeli: ${subtotal.toLocaleString('tr-TR')} TL.` : '';
    const candidateUnit = normalizeProductUnit(candidate.unit);
    const isPieceUnit = ['PAKET', 'ADET', 'TANE', 'SAP', 'KOLI', 'TEPSI', 'PALET'].includes(candidateUnit);
    const extraQty = Math.max(1, Math.round((candidate.targetQty - candidate.currentQty) * 1000) / 1000);
    const offer = isPieceUnit
      ? `Tabii efendim, ${summary} not aldım.${priceText} İsterseniz ${this.formatUpsellQty(extraQty)} adet daha ekleyelim; ${this.formatUpsellQty(candidate.targetQty)} adet ${candidate.productName} ile ${thresholdText} ve üzeri siparişlerde kargo ücretsiz oluyor. ${this.formatUpsellQty(candidate.targetQty)} adet yapalım mı?`
      : `Tabii efendim, ${summary} not aldım.${priceText} İsterseniz ${candidate.productName} miktarını ${thresholdText} yapalım; ${thresholdText} ve üzeri siparişlerde kargo ücretsiz oluyor. ${thresholdText} yapalım mı?`;

    await this.patchSessionState(sessionId, {
      freeShippingUpsellSuggested: true,
      upsellPending: candidate,
    });
    sessionState.freeShippingUpsellSuggested = true;
    sessionState.upsellPending = candidate;
    return offer;
  }

  private buildUpsellCandidate(
    products: { product_name: string; quantity: number; unit?: string }[],
    current: number,
    threshold: number,
    type: string,
    productWeights?: Map<string, number>,
  ): NonNullable<BrainSessionState['upsellPending']> | null {
    const gap = Math.round((threshold - current) * 1000) / 1000;
    if (!(gap > 0)) return null;
    const pieceUnits = ['PAKET', 'ADET', 'TANE', 'SAP', 'KOLI', 'TEPSI', 'PALET'];
    const weightOf = (p: { product_name: string }) =>
      Number(productWeights?.get(normalizeProductName(p.product_name)) || 0);

    if (type === 'weight') {
      const eligible = products.filter((p) => {
        const unit = normalizeProductUnit(p.unit);
        return ['KG', 'GR'].includes(unit) || (pieceUnits.includes(unit) && weightOf(p) > 0);
      });
      if (eligible.length !== 1) return null;
      const target = eligible[0];
      const unit = normalizeProductUnit(target.unit);
      const currentQty = Number(target.quantity) || 0;
      let targetQty: number;
      if (unit === 'GR') {
        targetQty = Math.round((currentQty + gap * 1000) * 1000) / 1000;
      } else if (['KG'].includes(unit)) {
        targetQty = Math.round((currentQty + gap) * 1000) / 1000;
      } else {
        const avgKg = weightOf(target) / 1000;
        if (!(avgKg > 0)) return null;
        const extraPieces = Math.ceil(gap / avgKg - 1e-9);
        if (!(extraPieces > 0)) return null;
        targetQty = currentQty + extraPieces;
      }
      if (!(targetQty > currentQty)) return null;
      return {
        productName: target.product_name,
        currentQty,
        targetQty,
        unit,
        threshold,
        thresholdType: 'weight',
      };
    }

    if (type === 'quantity') {
      const eligible = products.filter((p) => ['ADET', 'TANE', 'PAKET', 'KOLI', 'TEPSI', 'PALET'].includes(normalizeProductUnit(p.unit)));
      if (eligible.length !== 1 || !Number.isInteger(gap)) return null;
      const target = eligible[0];
      const currentQty = Number(target.quantity) || 0;
      const targetQty = currentQty + gap;
      if (!(targetQty > currentQty)) return null;
      return {
        productName: target.product_name,
        currentQty,
        targetQty,
        unit: normalizeProductUnit(target.unit),
        threshold,
        thresholdType: 'quantity',
      };
    }

    return null;
  }

  private async maybeHandlePostDekontInfo(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone' || !sessionState.postDekontInfoPending) return null;
    if (input.incomingAttachment) return null;

    const compact = foldTr(lastMessage).replace(/[.!?,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
    const isQuestion = /\?|(ne\s+zaman|nasil|ne\s*kadar|nerede|hangi|miyim|misin|musun|muyum)|\b(mi|mu|mü)\b/i.test(lastMessage);
    const looksLikeBirthday = /\b(19|20)\d{2}\b/.test(lastMessage) || /(dogum|birthday)/i.test(compact);
    const wordCount = compact ? compact.split(/\s+/).length : 0;
    if (isQuestion || looksLikeBirthday || wordCount === 0 || wordCount > 4) return null;

    const orderId = sessionState.postDekontInfoOrderId || (await this.getSessionOrderId(sessionId));
    if (!orderId) return null;
    const { data: orderRow } = await this.supabase.db
      .from('orders')
      .select('id, order_number, payment_method, payment_status, customer_name')
      .eq('id', orderId)
      .maybeSingle();
    const order = orderRow as Record<string, unknown> | null;
    if (!order) return null;
    if (String(order.payment_method || '').toLowerCase() !== 'iban') return null;
    if (!['dekont_alindi', 'paid'].includes(String(order.payment_status || '').toLowerCase())) return null;

    await this.patchSessionState(sessionId, {
      postDekontInfoPending: undefined,
      postDekontInfoOrderId: undefined,
    });
    sessionState.postDekontInfoPending = false;
    sessionState.postDekontInfoOrderId = undefined;

    const orderNumber = String(order.order_number || '').trim();
    const birthdayPhone = (sessionState.phone || input.phone || '').trim();
    const askBirthday = birthdayPhone
      ? await this.shouldAskBirthday(input.tenantId, birthdayPhone).catch(() => true)
      : true;
    const parts = [orderNumber ? `Dekontunuz alındı, teşekkür ederiz. Sipariş numaranız: #${orderNumber}.` : 'Dekontunuz alındı, teşekkür ederiz.'];
    if (askBirthday) {
      parts.push('Efendim doğum gününüzü de öğrenebilir miyiz? O özel günde size sürpriz bir indirim tanımlamak isteriz.');
    }
    return {
      reply: parts.join(' '),
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'ORDER',
    };
  }

  private async maybeHandlePendingUpsell(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const pending = sessionState.upsellPending;
    if (!pending) return null;

    const lastAssistant = [...input.messages]
      .reverse()
      .find((m) => m.role === 'assistant')?.content || '';
    const assistantFolded = foldTr(lastAssistant);
    const stillOffering = /tamamla|kargo[^.!?\n]{0,45}(ucretsiz|bedava)|(ucretsiz|bedava)[^.!?\n]{0,45}kargo|yapalim|ekleyelim/.test(assistantFolded);
    const assistantAsksOtherStep = /(adiniz|soyadiniz|adres|telefon|odeme|dogum|onayl|dekont|hesap bilgi)/.test(assistantFolded);

    const foldedMessage = foldTr(lastMessage);
    const compact = foldedMessage.replace(/[.!?,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
    const qtyPattern = (value: number) => new RegExp(`(^|[^0-9])${String(value).replace('.', '[.,]')}([^0-9]|$)`);
    const mentionsTargetQty = qtyPattern(pending.targetQty).test(compact);
    const mentionsOnlyCurrentQty = qtyPattern(pending.currentQty).test(compact) && !mentionsTargetQty;
    const negative = /(hayir|yok|gerek yok|istemiyorum|vazgec|bosver|olmaz|degil|kalsin|kalsın)/.test(compact)
      || (mentionsOnlyCurrentQty && /(olsun|yeter|kalsin|kalsın|devam)/.test(compact));
    const wordCount = compact ? compact.split(/\s+/).length : 0;
    const sideQuestion = /\?|(ne\s*zaman|nasil|ne\s*kadar|nerede|hangi|kargo|fiyat|ucret|bedel|teslimat|sure|takip|miyim|misin|musun|muyum)|\b(mi|mu|m\u0131|m\u00fc)\b/i.test(foldedMessage);
    const affirmative = !negative && !sideQuestion && wordCount > 0 && wordCount <= 5 &&
      (/(evet|tamam|olur|kabul|peki|oldu|isterim|yapalim|ekleyelim|ekle|olsun|tamamla)/.test(compact)
        || (mentionsTargetQty && /(kg|kilo|adet|tane|sap|paket)/.test(compact)));

    if (!stillOffering && assistantAsksOtherStep) {
      await this.patchSessionState(sessionId, { upsellPending: undefined });
      sessionState.upsellPending = undefined;
      return null;
    }
    if (!negative && sideQuestion && /(kilo|kg|kac\s*(paket|adet)|yeter|yapar|yapmiyor|tamamla|ekle)/.test(foldedMessage)) {
      const unitLabel = this.upsellUnitLabel(pending.unit);
      const thresholdText = pending.thresholdType === 'quantity'
        ? `${this.formatUpsellQty(pending.threshold)} adet`
        : `${this.formatUpsellQty(pending.threshold)} kg`;
      return {
        reply: `Efendim, ${this.formatUpsellQty(pending.currentQty)} ${unitLabel} ${pending.productName} yaklaşık ${thresholdText} altında kalıyor; ${thresholdText} ve üzeri için ${this.formatUpsellQty(pending.targetQty)} ${unitLabel} gerekiyor. ${this.formatUpsellQty(pending.targetQty)} ${unitLabel} yapalım mı?`,
        confidence: 100,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        intent: 'ORDER',
      };
    }
    if (!negative && (sideQuestion || (!affirmative && !stillOffering))) {
      if (!sideQuestion) {
        await this.patchSessionState(sessionId, { upsellPending: undefined });
        sessionState.upsellPending = undefined;
      }
      return null;
    }
    if (!affirmative && !negative) {
      await this.patchSessionState(sessionId, { upsellPending: undefined });
      sessionState.upsellPending = undefined;
      return null;
    }

    const products = this.normalizeUpsellProducts(sessionState.products);
    if (!products.length) {
      await this.patchSessionState(sessionId, { upsellPending: undefined });
      sessionState.upsellPending = undefined;
      return null;
    }

    const targetIndex = products.findIndex(
      (p) => foldTr(p.product_name) === foldTr(pending.productName),
    );
    const nextStep = this.upsellNextStep(sessionState);

    if (negative) {
      await this.patchSessionState(sessionId, { upsellPending: undefined });
      sessionState.upsellPending = undefined;
      const unit = this.upsellUnitLabel(pending.unit);
      return {
        reply: `Peki efendim, ${this.formatUpsellQty(pending.currentQty)} ${unit} ${pending.productName} olarak devam ediyorum.${nextStep ? ' ' + nextStep : ''}`,
        confidence: 100,
        orderCreated: false,
        sessionId,
        needsHuman: false,
        maintenanceMode: false,
        afterHours: false,
        duplicateWarning,
        intent: 'ORDER',
      };
    }

    if (targetIndex < 0) {
      await this.patchSessionState(sessionId, { upsellPending: undefined });
      sessionState.upsellPending = undefined;
      return null;
    }

    products[targetIndex] = { ...products[targetIndex], quantity: pending.targetQty };
    const updatedProducts = products.map((p) => ({
      product_name: p.product_name,
      quantity: Number(p.quantity) || 0,
      unit: normalizeProductUnit(p.unit),
    }));
    await this.patchSessionState(sessionId, {
      products: updatedProducts,
      upsellPending: undefined,
    });
    sessionState.products = updatedProducts;
    sessionState.upsellPending = undefined;

    const unit = this.upsellUnitLabel(pending.unit);
    let quoteLine = '';
    try {
      const quote = await this.pricing.quote(input.tenantId, updatedProducts);
      if (quote.total > 0) {
        quoteLine = ` Yeni toplam: ${quote.total.toLocaleString('tr-TR')} TL.${quote.free_shipping ? ' Kargo ücretsiz.' : ''}`;
      }
    } catch {
      /* fiyat özeti alınamazsa yine de miktar güncellemesini bildir */
    }
    const completedText = ['kg', 'gr'].includes(unit)
      ? `${this.formatUpsellQty(pending.targetQty)} ${unit}'a tamamladım`
      : `${this.formatUpsellQty(pending.targetQty)} ${unit} yaptım`;
    return {
      reply: `Teşekkürler efendim, ${pending.productName} miktarını ${completedText}.${quoteLine}${nextStep ? ' ' + nextStep : ''}`,
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'ORDER',
    };
  }

  private upsellNextStep(sessionState: BrainSessionState): string {
    const name = String(sessionState.customerName || '').trim();
    if (!this.isCompleteCustomerName(name)) {
      return 'Siparişi tamamlayabilmem için adınızı ve soyadınızı öğrenebilir miyim?';
    }
    if (!String(sessionState.address || '').trim() || !String(sessionState.city || '').trim() || !String(sessionState.district || '').trim()) {
      return 'Teslimat için mahalle, sokak/cadde, ilçe ve il bilgilerini yazabilir misiniz?';
    }
    if (!String(sessionState.payment || '').trim()) {
      return 'Ödeme yönteminizi öğrenebilir miyim? Havale/EFT ile mi, kapıda ödeme ile mi?';
    }
    return '';
  }

  private upsellUnitLabel(unit: string): string {
    const key = normalizeProductUnit(unit);
    const labels: Record<string, string> = {
      KG: 'kg', GR: 'gr', PAKET: 'paket', ADET: 'adet', KOLI: 'koli', TEPSI: 'tepsi', SAP: 'sap', PALET: 'palet',
    };
    return labels[key] || key.toLocaleLowerCase('tr-TR');
  }

  private formatUpsellQty(value: number): string {
    const n = Number(value) || 0;
    return Number.isInteger(n) ? String(n) : n.toLocaleString('tr-TR');
  }

  private normalizeUpsellProducts(value: unknown): { product_name: string; quantity: number; unit?: string }[] {
    if (!Array.isArray(value)) return [];
    const products: { product_name: string; quantity: number; unit?: string }[] = [];
    for (const item of value) {
      if (item && typeof item === 'object') {
        const parsed = item as { product_name?: unknown; name?: unknown; quantity?: unknown; unit?: unknown };
        const productName = String(parsed.product_name ?? parsed.name ?? '').trim();
        const quantity = Number(String(parsed.quantity ?? '').replace(',', '.'));
        if (!productName || !Number.isFinite(quantity) || quantity <= 0) continue;
        products.push({
          product_name: productName,
          quantity,
          unit: parsed.unit ? String(parsed.unit) : undefined,
        });
        continue;
      }
      if (typeof item === 'string') {
        const match = item.trim().match(/^(.+?)\s*-\s*(\d+(?:[.,]\d+)?)\s*(kg|kilo|kilogram|gram|gr|adet|tane|paket|sap|kangal|bag|bağ|demet|koli|kasa|tepsi|palet)?\s*$/i);
        if (!match) continue;
        const quantity = Number(match[2].replace(',', '.'));
        if (!Number.isFinite(quantity) || quantity <= 0) continue;
        products.push({
          product_name: match[1].trim(),
          quantity,
          unit: match[3]?.toUpperCase(),
        });
      }
    }
    return products;
  }

  /**
   * Siparis sonrasi kargo/teslimat sorusunu dogum gunu veya fiyat ozeti
   * akisina dusmeden cevaplar. Telefon akisina dokunmaz.
   */
  private extractBirthdayIso(text: string): string | null {
    const direct = parseBirthday(text);
    if (direct) return direct;
    const match = text.match(
      /(\d{1,2}[./\s]\d{1,2}[./\s]\d{4}|\d{1,2}\s+[a-z\u00e7\u011f\u0131\u00f6\u015f\u00fc]+\s+\d{4})/i,
    );
    return match ? parseBirthday(match[0]) : null;
  }

  private async maybeRecordProductInfoRequest(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    reply: string,
    sessionState: BrainSessionState,
  ): Promise<void> {
    if (input.channel === 'phone') return;
    const text = foldTr(lastMessage);
    const asksProductInfo = /(icerik|saklama|saklan|dana mi|hindi|tavuk|keci|manda|ne eti|icinde|bagirsak|katki|katkili|dogal|sap|kasap|paket|uretim|yontem)/i.test(text);
    if (!asksProductInfo) return;
    const fallback = /(bilgim yok|bilgi veremiyorum|maalesef.*bilgi|yetkili.*iletiyorum|yetkili.*bilgi)/i.test(reply);
    if (!fallback) return;
    await this.complaintProcessor.process({
      tenantId: input.tenantId,
      customer: {
        name: sessionState.customerName,
        phone: sessionState.phone || input.phone,
      },
      complaintType: 'product_info',
      complaintSeverity: 'LOW',
      description: `Ürün bilgisi talebi: "${lastMessage}"`,
      channel: input.channel,
      sessionId,
    });
    await this.patchSessionState(sessionId, { productInfoFallbackAsked: true });
    sessionState.productInfoFallbackAsked = true;
  }

  private async persistTextPaymentForSideQuestion(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    settings: Record<string, unknown> | null | undefined,
  ): Promise<string | null> {
    if (input.channel === 'phone') return null;
    const folded = foldTr(lastMessage);
    const mentionsCod = /kap.?da/.test(folded);
    const mentionsIban = /(havale|iban|eft|transfer)/.test(folded);
    const negative = /(istemiyorum|istemem|olmas[ıi]n|olmaz|olmayacak|vazge[cç]|gerek\s*yok|yapmayaca[gğ][ıi]m|yapamam|kullanmayaca[gğ][ıi]m|\byok\b)/.test(folded);
    const availability = /(var\s*m[ıi]|m[uü]mk[uü]n|se[cç]enek|yapabilir|kabul)/.test(folded);
    const choice = /(olsun|istiyorum|istiyoruz|tercih|se[cç]iyorum|se[cç]elim|se[cç]tim|yapal[ıi]m|kals[ıi]n|olacak|yapaca[gğ][ıi]m|kabul\s+ed(iyorum|erim|elim))/.test(folded);
    if (negative || (mentionsCod && mentionsIban) || (availability && !choice)) return null;

    const state = await this.getSessionState(sessionId);
    const paymentResolution = resolveTextPayment({
      raw: state.paymentRaw || state.payment || '',
      lastMessage,
      group: state.paymentGroup,
      settings: (settings || {}) as TextPaymentSettings,
    });

    if (paymentResolution.status === 'ready' && paymentResolution.method) {
      await this.patchSessionState(sessionId, {
        payment: paymentResolution.method,
        paymentRaw: '',
        paymentGroup: paymentResolution.group,
      });
      return null;
    }

    if (paymentResolution.status === 'needs_on_delivery_method' && choice) {
      await this.patchSessionState(sessionId, {
        payment: '',
        paymentRaw: lastMessage.trim(),
        paymentGroup: 'on_delivery',
      });
      return 'Kapıda nakit mi, kredi kartı mı tercih edersiniz?';
    }

    return null;
  }

  private async maybeHandleCargoQuestion(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    existingOrderId: string | undefined,
    order: {
      status?: unknown;
      cargo_status?: unknown;
      cargo_company?: unknown;
      tracking_number?: unknown;
      payment_status?: unknown;
    } | null | undefined,
    products: { product_name: string; quantity: number; unit?: string }[] | undefined,
    settings: Record<string, unknown> | null | undefined,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const folded = foldTr(lastMessage);
    const durationWords = /(sure|zaman|gun|saat)/.test(folded);
    const feeQuestion = !durationWords &&
      /(kargo|gonderi|teslimat)[^.!?\n]*(ucret|fiyat|bedel|ne\s*kadar|kac\s*para|dahil|ucretsiz|bedava)/.test(folded);
    const todayCargoQuestion =
      /(bugun|bug\u00fcn)[^.!?\n]*(kargo|gonderi|gonder|teslim|kargoya|cikar|c\u0131kar|verilir)|(kargo|gonderi|gonder|teslim|kargoya)[^.!?\n]*(bugun|bug\u00fcn|cikar|c\u0131kar|verilir)/.test(folded);
    const timingQuestion = todayCargoQuestion ||
      /(kargolan|kargoya|kargom|kargomu|kargo.*ne\s*zaman|ne\s*zaman.*(kargo|teslim|gonder)|(kargo|teslim|gonder).*ne\s*zaman|gonderilir|kac\s*gunde|sure|(kargo|gonderi|teslim|gonder)[^.!?\n]*(bugun|bug\u00fcn|yarin|yar\u0131n|cikar|c\u0131kar|verilir)|(bugun|bug\u00fcn|yarin|yar\u0131n)[^.!?\n]*(kargo|gonderi|teslim|gonder)|takip|kargom\s*nerede)/.test(folded);
    if (!feeQuestion && !timingQuestion) return null;

    const paymentClarification = await this.persistTextPaymentForSideQuestion(
      input,
      lastMessage,
      sessionId,
      settings,
    );
    const parts: string[] = [];
    const lastAssistant = [...input.messages]
      .reverse()
      .find((m) => m.role === 'assistant')?.content || '';
    if (existingOrderId && /(do[g\u011f]um|birthday)/i.test(lastAssistant)) {
      const iso = this.extractBirthdayIso(lastMessage);
      if (iso) {
        const birthdayPhone = (await this.getSessionState(sessionId)).phone || input.phone;
        const saved = await this.persistBirthday(input.tenantId, birthdayPhone, iso, sessionId);
        parts.push(
          saved
            ? 'Payla\u015ft\u0131\u011f\u0131n\u0131z i\u00e7in te\u015fekk\u00fcrler, do\u011fum tarihinizi kaydettim.'
            : 'Do\u011fum tarihinizi not ald\u0131m; kay\u0131t s\u0131ras\u0131nda bir sorun olu\u015ftu, i\u015fletmemiz kontrol edecek.',
        );
      }
    }
    if (feeQuestion) {
      parts.push(await this.buildCargoFeeReply(input.tenantId, products || [], settings));
    }
    if (timingQuestion) {
      const urgencyRequest = /(memnun olurum|memnun oluruz|rica ederim|ricam|aciliyet|acil|elimizden geleni|not al|not dus|not düş|bugun kargolarsan|bugun kargolarsaniz|bugun kargolasan|bugun yetis|bugun yetiş)/.test(folded);
      const lastAssistantWasTodayCargo = /(bugun kargoya vermeyi hedefliyoruz|bugun kargoya|kargoya vermeyi hedefliyoruz)/.test(foldTr(lastAssistant));
      if (todayCargoQuestion && (urgencyRequest || lastAssistantWasTodayCargo)) {
        parts.push(
          existingOrderId
            ? 'Merak etmeyin efendim, bugün yetiştirmek için elimizden geleni yapacağız; arkadaşlarımız yoğun bir şekilde çalışıyor. Aciliyet durumunuzu da not olarak iletiyorum.'
            : 'Merak etmeyin efendim, bugün yetiştirmek için elimizden geleni yapacağız; arkadaşlarımız yoğun bir şekilde çalışıyor.',
        );
      } else {
        parts.push(
          todayCargoQuestion
            ? this.buildTodayCargoReply(settings, !!existingOrderId)
            : this.buildCargoTimingReply(existingOrderId ? order : undefined, settings),
        );
      }
    }
    if (paymentClarification) parts.push(paymentClarification);

    return {
      reply: parts.filter(Boolean).join(' '),
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  private async buildCargoFeeReply(
    tenantId: string,
    products: { product_name: string; quantity: number; unit?: string }[],
    settings: Record<string, unknown> | null | undefined,
  ): Promise<string> {
    let quote: OrderPricingQuote | null = null;
    if (products.length) {
      try {
        const q = await this.pricing.quote(tenantId, products);
        if (q.items.length) quote = q;
      } catch { /* yoksay */ }
    }

    const tl = (value: unknown) => Number(value || 0).toLocaleString('tr-TR');
    const freeRule = (() => {
      if (settings?.cargo_free_enabled !== true) return '';
      const type = String(settings.cargo_free_type || '');
      if (type === 'weight' && Number(settings.cargo_free_weight) > 0) {
        return `${tl(settings.cargo_free_weight)} kg ve üzeri siparişlerde kargo ücretsiz oluyor`;
      }
      if (type === 'quantity' && Number(settings.cargo_free_quantity) > 0) {
        return `${tl(settings.cargo_free_quantity)} adet ve üzeri siparişlerde kargo ücretsiz oluyor`;
      }
      if (Number(settings.cargo_free_threshold) > 0) {
        return `${tl(settings.cargo_free_threshold)} TL ve üzeri siparişlerde kargo ücretsiz oluyor`;
      }
      return '';
    })();
    const freeRuleSuffix = freeRule
      ? ` ${freeRule}, ücretsiz kargo avantajlarından yararlanmanız için dilerseniz siparişinizi güncelleyebiliriz.`
      : '';

    if (quote) {
      if (quote.free_shipping) return 'Kargonuz ücretsiz.';
      return `Efendim kargo ücreti ${tl(quote.shipping)} TL.${freeRuleSuffix}`;
    }
    const defaultPrice = Number(settings?.cargo_default_price || 0);
    if (defaultPrice > 0) {
      return `Efendim kargo ücreti ${tl(defaultPrice)} TL.${freeRuleSuffix}`;
    }
    return 'Kargo ücreti şu an sistemde tanımlı değil; sipariş sonrası bilgilendirilecek.';
  }

  private buildTodayCargoReply(
    settings: Record<string, unknown> | null | undefined,
    hasOrder = false,
  ): string {
    const city = String(settings?.city_delivery_time || '').trim();
    const intercity = String(settings?.intercity_cargo_time || '').trim();
    const parts = [
      hasOrder
        ? 'Sipari\u015finiz al\u0131nd\u0131; bug\u00fcn kargoya vermeyi hedefliyoruz.'
        : 'Sipari\u015finiz onayland\u0131\u011f\u0131nda bug\u00fcn kargoya vermeyi hedefliyoruz.',
    ];
    if (city || intercity) {
      if (city && intercity) {
        parts.push(`Teslimat s\u00fcremiz \u015fehir i\u00e7i ortalama ${city}, \u015fehir d\u0131\u015f\u0131 ise ${intercity}.`);
      } else if (city) {
        parts.push(`Teslimat s\u00fcremiz \u015fehir i\u00e7i ortalama ${city}.`);
      } else {
        parts.push(`Teslimat s\u00fcremiz \u015fehir d\u0131\u015f\u0131 ortalama ${intercity}.`);
      }
    }
    parts.push('Kargonuz yola \u00e7\u0131kt\u0131\u011f\u0131nda takip bilgilerini sizinle payla\u015faca\u011f\u0131z.');
    return parts.join(' ');
  }

  private buildCargoTimingReply(
    order: {
      status?: unknown;
      cargo_status?: unknown;
      tracking_number?: unknown;
      payment_status?: unknown;
    } | null | undefined,
    settings: Record<string, unknown> | null | undefined,
  ): string {
    if (!order) {
      const times = [settings?.city_delivery_time, settings?.intercity_cargo_time]
        .map((value) => String(value || '').trim())
        .filter(Boolean);
      return times.length
        ? `Teslimat süresi: ${times.join(' / ')}. Siparişiniz onaylandığında özenle hazırlanacak; kargoya teslim edildiğinde takip bilgisini paylaşacağız.`
        : 'Siparişinizi onayladıktan sonra özenle hazırlıyoruz. Bugün kargoya verilmesi için elimizden geleni yapıyoruz; kargoya teslim edildiğinde takip bilgisini sizinle paylaşacağız.';
    }

    const status = String(order.status || '').toLowerCase();
    const paymentStatus = String(order.payment_status || '').toLowerCase();
    const cargoStatus = String(order.cargo_status || '').toLowerCase();
    const tracking = String(order.tracking_number || '').trim();
    if (tracking || /(shipped|delivered|teslim|kargoda)/.test(cargoStatus)) {
      return tracking
        ? `Siparişiniz kargoya verilmiş görünüyor. Takip numarası: ${tracking}.`
        : 'Siparişiniz kargoya verilmiş görünüyor. Takip bilgisi için esnafımızla iletişime geçebilirsiniz.';
    }
    if (/(awaiting_dekont|dekont)/.test(paymentStatus) || /(awaiting_dekont|dekont)/.test(status)) {
      return 'Siparişiniz için dekont onayı bekliyoruz. Onaylandığında özenle hazırlayıp kargoya vereceğiz; kargoya teslim edildiğinde takip bilgisini paylaşacağız.';
    }
    return 'Siparişiniz özenle hazırlanıyor. Bugün kargoya verilmesi için elimizden geleni yapıyoruz; kargoya teslim edildiğinde takip bilgisini sizinle paylaşacağız.';
  }

  private async maybeHandlePaymentMethodDiscountQuestion(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel !== 'instagram' && input.channel !== 'whatsapp') return null;
    const text = foldTr(lastMessage);
    if (!/(havale|eft|iban)/i.test(text)) return null;
    if (!/(indirim|iskonto|kampanya|promosyon)/i.test(text)) return null;
    if (/(dogum|birthday|surpriz)/i.test(text)) return null;

    const lastAssistant = [...input.messages]
      .reverse()
      .find((m) => m.role === 'assistant')?.content || '';
    const lastAssistantFolded = foldTr(lastAssistant);
    const birthdayInfoFollowUp = /(dogum|birthday|ozel\s+gununuzde)/i.test(lastAssistantFolded)
      && /(nasil\s+haber|haberim|bilgi|nasil\s+ogren|nasil\s+yararlan|nasil\s+kullan)/i.test(text);
    if (birthdayInfoFollowUp) return null;

    return {
      reply: 'Efendim şu an Havale/EFT için ekstra bir indirimimiz bulunmuyor; siparişinizi Havale/EFT ile mi yoksa kapıda ödeme ile mi tamamlamak istersiniz?',
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  private async maybeHandleInstagramDiscountQuestion(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
  ): Promise<BrainOutput | null> {
    if (input.channel !== 'instagram') return null;
    const text = foldTr(lastMessage);
    if (!/(indirim|iskonto|kampanya|promosyon)/i.test(text)) return null;

    const state = await this.getSessionState(sessionId);
    const products = state.products || [];
    const parts = ['\u015eu an \u00fcr\u00fcnlerde tan\u0131ml\u0131 bir indirim/kampanya yok.'];
    if (products.length) {
      const quote = await this.pricing.quote(input.tenantId, products);
      if (quote.items.length && quote.subtotal > 0) {
        parts.push(
          ...quote.items.map(
            (item) =>
              `${item.quantity} ${item.unit} ${item.product_name}: ${item.total.toLocaleString('tr-TR')} TL`,
          ),
        );
        parts.push(`Toplam: ${quote.total.toLocaleString('tr-TR')} TL`);
      }
    }

    return {
      reply: parts.join(' '),
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
    };
  }

  private async buildReadyOrderSummaryFromState(
    input: BrainInput,
    sessionState: BrainSessionState,
    sessionOrderId?: string,
  ): Promise<string | null> {
    if (sessionOrderId || sessionState.orderTargetId) return null;

    const products = this.normalizeUpsellProducts(sessionState.products);
    if (!products.length) return null;
    if (!this.isCompleteCustomerName(sessionState.customerName)) return null;

    const address = String(sessionState.address || '').trim();
    const city = String(sessionState.city || '').trim();
    const district = String(sessionState.district || '').trim();
    if (!address || !city || !district) return null;
    if (input.channel === 'instagram' && !String(sessionState.phone || input.phone || '').trim()) {
      return null;
    }

    const missingAddress = missingAddressParts(address, city, district, {
      allowUnknown: true,
      businessHint: sessionState.companyName || '',
      businessConfirmed: sessionState.businessConfirmed === true,
      knownUnknownParts: sessionState.addressUnknownParts || [],
      optionalBuildingDetails: input.channel === 'whatsapp',
      softDoorNumber: input.channel === 'whatsapp' || input.channel === 'instagram',
    });
    if (missingAddress.length) return null;

    const payment = String(sessionState.payment || '').trim();
    if (!payment) return null;

    const summaryLines: string[] = ['Sipariş \u00f6zeti:'];
    try {
      const quote = await this.pricing.quote(input.tenantId, products);
      if (quote.items.length) {
        for (const item of quote.items) {
          const unit = String(item.unit || 'KG').toUpperCase();
          const qty = Number(item.quantity || 0).toLocaleString('tr-TR');
          summaryLines.push(
            `- ${qty} ${unit} ${item.product_name}: ${Number(item.total || 0).toLocaleString('tr-TR')} TL`,
          );
        }
        summaryLines.push(`- Kargo: ${quote.free_shipping ? '\u00dccretsiz' : `${quote.shipping.toLocaleString('tr-TR')} TL`}`);
        summaryLines.push(`Toplam: ${quote.total.toLocaleString('tr-TR')} TL`);
      } else {
        for (const product of products) {
          const unit = String(product.unit || 'KG').toUpperCase();
          summaryLines.push(`- ${product.quantity.toLocaleString('tr-TR')} ${unit} ${product.product_name}`);
        }
      }
    } catch {
      for (const product of products) {
        const unit = String(product.unit || 'KG').toUpperCase();
        summaryLines.push(`- ${product.quantity.toLocaleString('tr-TR')} ${unit} ${product.product_name}`);
      }
    }

    summaryLines.push(`- Teslimat: ${formatAddressWithLocation(address, district, city)}`);
    const paymentLabel = payment === 'iban'
      ? 'Havale/EFT'
      : payment === 'cash_on_delivery'
        ? 'Kap\u0131da nakit'
        : payment === 'kapida_kart'
          ? 'Kap\u0131da kredi kart\u0131'
          : 'Kap\u0131da \u00f6deme';
    summaryLines.push(`- \u00d6deme: ${paymentLabel}`);
    summaryLines.push('', 'Sipari\u015finizi onayl\u0131yor musunuz?');
    return summaryLines.join('\n');
  }

  /**
   * Kapida odeme ek ucreti sorusunu metin kanallarinda deterministik cevaplar.
   * Telefon akisina dokunmaz.
   */
  private async maybeHandlePaymentFeeQuestion(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const text = foldTr(lastMessage);
    if (!/(ek\s*ucret|ekstra\s*ucret|komisyon|hizmet\s*bedeli|kapida.*ucret|kapida.*komisyon)/i.test(text)) {
      return null;
    }
    const reply = [
      'Kap\u0131da \u00f6deme i\u00e7in ek \u00fccret alm\u0131yoruz.',
      'Kap\u0131da nakit veya kredi kart\u0131 ile \u00f6deyebilirsiniz.',
      'Kargo \u00fccreti, \u00fcr\u00fcn bedelinden ayr\u0131 olarak sipari\u015f \u00f6zetinde g\u00f6sterilir.',
    ].join(' ');
    const settings = await this.getSettings(input.tenantId);
    const paymentClarification = await this.persistTextPaymentForSideQuestion(
      input,
      lastMessage,
      sessionId,
      settings,
    );
    const sessionState = await this.getSessionState(sessionId);
    const sessionOrderId = await this.getSessionOrderId(sessionId);
    const summary = await this.buildReadyOrderSummaryFromState(input, sessionState, sessionOrderId);
    return {
      reply: [reply, paymentClarification, summary].filter(Boolean).join('\n\n'),
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  /**
   * Telefon IBAN + SMS secilen sipariste dogum gunu sorusunu WhatsApp linki
   * uzerinden bir kez sorar. WhatsApp kanalina ve yalnizca linkten gelen
   * mesaja/kisiye ozel kalir; dekont ve diger siparis akislarina dokunmaz.
   */
  private async maybeHandleSmsOriginBirthday(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    sessionState: BrainSessionState,
    orderContextId?: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel !== 'whatsapp' || !sessionState.birthdayAskViaWhatsApp) return null;

    const flaggedOrderId = sessionState.birthdayAskViaWhatsAppOrderId || sessionState.orderTargetId || orderContextId;
    if (!flaggedOrderId) return null;
    if (orderContextId && flaggedOrderId !== orderContextId) return null;

    const clearPending = async (): Promise<void> => {
      await this.patchSessionState(sessionId, {
        birthdayAskViaWhatsApp: false,
        birthdayAskViaWhatsAppOrderId: null,
      });
      sessionState.birthdayAskViaWhatsApp = false;
      sessionState.birthdayAskViaWhatsAppOrderId = null;
    };

    const { data: orderRow } = await this.supabase.db
      .from('orders')
      .select('order_number, payment_method, status')
      .eq('id', flaggedOrderId)
      .maybeSingle();
    const order = (orderRow || {}) as Record<string, unknown>;
    if (
      !orderRow ||
      String(order.payment_method || '').toLowerCase() !== 'iban' ||
      String(order.status || '').toLowerCase() === 'cancelled'
    ) {
      await clearPending();
      return null;
    }

    const folded = foldTr(lastMessage);
    const orderNumber = String(order.order_number || '').trim();
    const matchesOrderNumber = !!orderNumber && lastMessage.includes(orderNumber);
    const birthdayCue = /(dogum|surpriz|indirim|hediye|birthday)/i.test(folded);
    if (!matchesOrderNumber && !birthdayCue) return null;

    if (sessionState.birthdayDeclined) {
      await clearPending();
      return null;
    }

    const phone = String(sessionState.phone || input.phone || '').trim();
    if (phone && await this.hasKnownBirthday(input.tenantId, phone).catch(() => false)) {
      await clearPending();
      return null;
    }

    await clearPending();
    return {
      reply: 'Efendim doğum gününüzü de öğrenebilir miyiz? O özel günde size sürpriz bir indirim tanımlamak isteriz.',
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
  }

  /**
   * Musteri onceki yanitta dogum gunu sorusuna "bugun" gibi goreli tarih
   * veya tarih verdiginde kaydeder; indirim sorusunu tekrar sormadan cevaplar.
   * Telefon akisina dokunmaz (orada set_birthday araci kullanilir).
   */
  private async maybeHandleBirthdayFollowUp(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    duplicateWarning?: string,
  ): Promise<BrainOutput | null> {
    if (input.channel === 'phone') return null;
    const lastAssistant = [...input.messages]
      .reverse()
      .find((m) => m.role === 'assistant')?.content || '';
    const assistantFolded = foldTr(lastAssistant);
    const folded = foldTr(lastMessage);
    const sideQuestionOrRequest = /\?|(ne\s*zaman|nasil|ne\s*kadar|nerede|hangi|kargo|gonder|teslimat|bugun|yarin|siparis|iptal|takip|miyim|misin|musun|muyum)|\b(mi|mu|m\u0131|m\u00fc)\b/i.test(folded);
    const sessionState = await this.getSessionState(sessionId);
    const birthdayPhone = sessionState.phone || input.phone;

    const findBirthday = (text: string): string | null => {
      const match = text.match(
        /(\d{1,2}[./\s]\d{1,2}[./\s]\d{4}|\d{1,2}\s+[a-z\u00e7\u011f\u0131\u00f6\u015f\u00fc]+\s+\d{4})/i,
      );
      return match ? parseBirthday(match[0]) : null;
    };
    const findBirthdayIntent = (text: string) => {
      const intent = parseBirthdayIntent(text);
      if (intent) return intent;
      const iso = findBirthday(text);
      return iso ? { iso, relative: false } : null;
    };

    const birthdayThanks = /(kutlu olsun|kaydettim)/i.test(assistantFolded);
    const askedBirthday = !birthdayThanks &&
      /(do[g\u011f]um|birthday|ozel\s+gununuzde)/i.test(assistantFolded) &&
      /(g[u\u00fc]n|tarih|indirim|s[u\u00fc]rpriz)/i.test(lastAssistant);
    const dateConfirmation = !!findBirthday(lastAssistant) &&
      /(dogru|teyit)/i.test(assistantFolded) &&
      !/(sipari[s\u015f]|onayl[i\u0131]yor musunuz)/i.test(assistantFolded);
    const negative = /(hayir|degil|yanlis|onaylam|istemiyorum|istemem|vermiyorum|veremem|vermeyecegim|soylemedim|soylemeyecegim|soylemem|paylasmayacagim|paylasmiyorum|gerek\s*yok|vazgec|bosver)/i.test(folded);
    const affirmative = !negative && /(evet|tamam|dogru|onay|kabul|olur|peki)/i.test(folded);
    const discountAsked = /(indirim|s[u\u00fc]rpriz|hediye)/i.test(folded);

    const askBirthdayReply = 'Efendim do\u011fum g\u00fcn\u00fcn\u00fcz\u00fc de \u00f6\u011frenebilir miyiz? O \u00f6zel g\u00fcnde size s\u00fcrpriz bir indirim tan\u0131mlamak isteriz.';
    const discountAnswerReply = 'Evet efendim, do\u011fum g\u00fcn\u00fcn\u00fczde size \u00f6zel bir indirimimiz var. Do\u011fum tarihinizi g\u00fcn, ay ve y\u0131l olarak payla\u015f\u0131r m\u0131s\u0131n\u0131z?';
    const discountInfoReply = 'Efendim do\u011fum g\u00fcn\u00fcn\u00fcz yakla\u015ft\u0131\u011f\u0131nda size bilgi verece\u011fiz; o g\u00fcn geldi\u011finde sipari\u015f vermek isterseniz \u00f6zel bir indirim tan\u0131mlayaca\u011f\u0131z. Do\u011fum tarihinizi g\u00fcn, ay ve y\u0131l olarak payla\u015f\u0131rsan\u0131z hemen ekleyelim.';
    const discountReply: BrainOutput = {
      reply: askBirthdayReply,
      confidence: 100,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      duplicateWarning,
      intent: 'PRODUCT_INFO',
    };
    const savedReply = 'Payla\u015ft\u0131\u011f\u0131n\u0131z i\u00e7in te\u015fekk\u00fcrler, do\u011fum tarihinizi kaydettim.';
    const notSavedReply = 'Do\u011fum tarihinizi not ald\u0131m; kay\u0131t s\u0131ras\u0131nda bir sorun olu\u015ftu, i\u015fletmemiz kontrol edecek.';
    const congratulationOnlyReply = (name?: string) =>
      `${customerSalutation(name)} do\u011fum g\u00fcn\u00fcn\u00fcz\u00fc \u015fimdiden kutlar; sa\u011fl\u0131kl\u0131 mutlu y\u0131llar dileriz.`;
    const congratulationWithDateRequestReply = (name?: string) =>
      `${congratulationOnlyReply(name)}\nDo\u011fum tarihinizi g\u00fcn, ay ve y\u0131l olarak payla\u015f\u0131rsan\u0131z size \u00f6zel indirimimizden yararlanabilirsiniz.`;

    const directBirthdayDate = findBirthday(lastMessage);
    if (sessionState.birthdayDeclined && !directBirthdayDate) return null;
    if (negative && !directBirthdayDate && (askedBirthday || dateConfirmation || birthdayThanks)) {
      const cargoWanted = /(bugun)[^.!?\n]*(kargo|kargoya|gonder|teslim)|(kargo|kargoya|gonder|teslim)[^.!?\n]*(bugun)/i.test(folded);
      await this.patchSessionState(sessionId, { birthdayDeclined: true });
      sessionState.birthdayDeclined = true;
      return {
        ...discountReply,
        reply: cargoWanted
          ? 'Tabii ki efendim, karar\u0131n\u0131za sayg\u0131 duyuyorum. Sipari\u015finiz al\u0131nd\u0131; bug\u00fcn kargoya vermeyi hedefliyoruz. Kargonuz yola \u00e7\u0131kt\u0131\u011f\u0131nda takip bilgilerini sizinle payla\u015faca\u011f\u0131z.'
          : 'Tabii ki efendim, karar\u0131n\u0131za sayg\u0131 duyuyorum.',
      };
    }

    const birthdayContext = askedBirthday || dateConfirmation || birthdayThanks;
    const hasBirthdayIntent = !!findBirthdayIntent(lastMessage);
    const discountInfoAsked = birthdayContext && !hasBirthdayIntent &&
      /(nasil\s+haber|haberim\s+olacak|nasil\s+ogren|nasil\s+haber\s+al|nasil\s+yararlan|nasil\s+kullan|bilgi\s+ver|bilgilendir|haber\s+ver|indirim.*ne\s*zaman|ne\s*zaman.*indirim|indirim.*nasil|nasil.*indirim)/i.test(folded);
    if (discountInfoAsked) {
      return { ...discountReply, reply: discountInfoReply };
    }
    if (discountAsked && birthdayContext && !hasBirthdayIntent) {
      return { ...discountReply, reply: discountAnswerReply };
    }

    // "2 Aralık 1962, doğru mudur?" sorusuna "Evet" cevabı: tarihi asistan
    // mesajından al ve kaydet; sipariş numarasını tekrar yazma.
    if (dateConfirmation && affirmative) {
      const iso = findBirthday(lastAssistant);
      if (iso) {
        const saved = await this.persistBirthday(input.tenantId, birthdayPhone, iso, sessionId);
        return {
          ...discountReply,
          reply: saved ? savedReply : notSavedReply,
        };
      }
    }

    // Doğum günü teşekküründen sonraki "Tamam/teşekkürler" mesajına sipariş
    // numarası ekleme.
    if (birthdayThanks && affirmative && !sideQuestionOrRequest) {
      return {
        ...discountReply,
        reply: 'Rica ederim, size iyi g\u00fcnler dilerim.',
      };
    }

    if (birthdayThanks && /(tesekkur|iyi g[u\u00fc]nler|gorusuruz|hosca kal)/i.test(folded) && !sideQuestionOrRequest) {
      return {
        ...discountReply,
        reply: 'Rica ederim, size iyi g\u00fcnler dilerim.',
      };
    }

    if (!askedBirthday) return null;
    const birthdayIntent = findBirthdayIntent(lastMessage);
    if (birthdayIntent) {
      if (birthdayIntent.relative) {
        const name = birthdayPhone
          ? await this.getCustomerName(input.tenantId, birthdayPhone)
          : undefined;
        const knownBirthday = birthdayPhone
          ? await this.hasKnownBirthday(input.tenantId, birthdayPhone).catch(() => false)
          : false;
        return {
          ...discountReply,
          reply: knownBirthday
            ? congratulationOnlyReply(name)
            : congratulationWithDateRequestReply(name),
        };
      }
      const saved = await this.persistBirthday(input.tenantId, birthdayPhone, birthdayIntent.iso, sessionId);
      return {
        ...discountReply,
        reply: saved ? savedReply : notSavedReply,
      };
    }

    if (affirmative) {
      return {
        ...discountReply,
        reply: askBirthdayReply,
      };
    }
    return null;
  }

  private async maybeHandleCancellation(
    input: BrainInput,
    lastMessage: string,
    sessionId: string,
    existingOrderId?: string,
  ): Promise<BrainOutput | null> {
    if (!existingOrderId) return null;
    if (!/(iptal\s*(etmek|ediyorum|edelim|talep)|vazge[cç])/i.test(lastMessage)) return null;
    const handled = await this.orderEngine.requestCancellation(
      existingOrderId,
      lastMessage.slice(0, 200),
    );
    if (!handled) return null;
    const reply =
      'İptal talebinizi esnafımıza ilettim. Esnafımız kontrol edip sizinle iletişime geçecek.';
    try {
      await this.supabase.db.from('ai_audit_logs').insert({
        tenant_id: input.tenantId,
        session_id: sessionId,
        model: 'system',
        provider: 'system',
        user_message: lastMessage,
        raw_response: JSON.stringify({ intent: 'CALLBACK', reply, cancelRequested: true }),
        parsed_json: { intent: 'CALLBACK', reply, cancelRequested: true },
        confidence: 90,
        latency_ms: 0,
        success: true,
      });
    } catch {
      /* yoksay */
    }
    return {
      reply,
      confidence: 90,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
      intent: 'CALLBACK',
      orderAction: 'none',
    };
  }

  private async maybeHandleDekont(input: BrainInput, lastMessage: string, sessionId: string): Promise<BrainOutput | null> {
    const hasAttachment = !!input.incomingAttachment;
    if (!hasAttachment) {
      // Yalnızca TAMAMLANMIŞ eylem: "attım / gönderdim / ödedim / havale yaptım".
      // "dekontu atayım / atacağım / göndereceğim" gibi gelecek zaman EŞLEŞMEZ.
      if (!isDekontSent(lastMessage)) return null;
      // "ürünü gönderdim / siparişi gönderdim" gibi ödeme dışı gönderim beyanlarını ayır.
      const folded = foldTr(lastMessage);
      const paymentCue = /(dekont|odeme|havale|eft|iban|para|ucret|tutar)/.test(folded);
      const otherCue = /(urun|kargo|siparis|paket|hediye)/.test(folded);
      if (otherCue && !paymentCue) return null;
    } else {
      const folded = foldTr(lastMessage);
      const paymentCue = /(dekont|odeme|havale|eft|iban|para|ucret|tutar|odedim|gonderdim)/.test(folded);
      const nonPaymentMedia = /(urun|foto|resim|katalog|fiyat|gramaj|ambalaj|beden|kargo|siparis|paket|hediye)/.test(folded);
      if (nonPaymentMedia && !paymentCue) return null;
    }

    // Önce BU oturumun siparişi (yanlış/eski siparişe bulaşmayı önler).
    const sessionOrderId = await this.getSessionOrderId(sessionId);
    let order: { id: string; order_number?: string; customer_name?: string } | null = null;

    if (sessionOrderId) {
      const handled = hasAttachment
        ? await this.orderEngine.markDekontReceived(sessionOrderId, 'auto')
        : await this.orderEngine.recordDekontClaim(sessionOrderId);
      if (!handled) return null; // bu oturumun siparişi uygun değil → telefon yedeğine DÜŞME
      const { data } = await this.supabase.db
        .from('orders')
        .select('order_number, customer_name')
        .eq('id', sessionOrderId)
        .maybeSingle();
      order = {
        id: sessionOrderId,
        order_number: (data as Record<string, unknown> | null)?.order_number as string | undefined,
        customer_name: (data as Record<string, unknown> | null)?.customer_name as string | undefined,
      };
    } else {
      // Yeni oturumda aynı numarada birden fazla bekleyen IBAN siparişi varsa
      // otomatik en son siparişi seçme; hangi sipariş olduğunu sor.
      const pending = await this.orderEngine.findAwaitingDekontOrders(input.tenantId, input.phone);
      if (!pending.length) return null;
      if (pending.length > 1) {
        const numbers = pending
          .map((item) => item.order_number)
          .filter(Boolean)
          .join(', ');
        return {
          reply: `Aynı telefon numarasına ait birden fazla ödeme bekleyen sipariş var${numbers ? `: ${numbers}` : ''}. Hangi sipariş için dekont gönderdiğinizi sipariş numarasıyla yazar mısınız?`,
          confidence: 100,
          orderCreated: false,
          sessionId,
          needsHuman: false,
          maintenanceMode: false,
          afterHours: false,
          intent: 'PRODUCT_INFO',
        };
      }
      order = pending[0];
      const handled = hasAttachment
        ? await this.orderEngine.markDekontReceived(order.id, 'auto')
        : await this.orderEngine.recordDekontClaim(order.id);
      if (!handled) return null;
    }

    this.logger.log(
      `Dekont ${hasAttachment ? 'attachment' : 'claim'} handled for order ${order.id} (${input.channel})`,
    );
    const name = String(order.customer_name || '').trim();
    let reply: string;
    if (hasAttachment) {
      const orderNumber = String(order.order_number || '').trim();
      const birthdayPhone = (await this.getSessionState(sessionId)).phone || input.phone || '';
      const askBirthday = birthdayPhone
        ? await this.shouldAskBirthday(input.tenantId, String(birthdayPhone)).catch(() => true)
        : true;
      const parts = [
        `Dekontunuzu aldım${name ? ', sayın ' + name : ''}.`,
        orderNumber ? `Sipariş numaranız: #${orderNumber}.` : '',
        'Ödemeniz kontrol edildikten sonra siparişiniz onaylanıp hazırlanacak; kargoya verildiğinde takip bilgisini paylaşacağız.',
      ];
      if (askBirthday) {
        parts.push('Efendim doğum gününüzü de öğrenebilir miyiz? O özel günde size sürpriz bir indirim tanımlamak isteriz.');
      }
      reply = parts.filter(Boolean).join(' ');
      await this.patchSessionState(sessionId, {
        postDekontInfoPending: undefined,
        postDekontInfoOrderId: undefined,
      });
    } else {
      reply = 'Teşekkürler efendim, dekont görselinizi bekliyorum.';
    }

    // Bu tur AI çağrısı yapmadan döndüğü için audit'e elle yazılır; böylece yapısal
    // geçmiş ve panel/replay ilgili turu görür.
    try {
      await this.supabase.db.from('ai_audit_logs').insert({
        tenant_id: input.tenantId,
        session_id: sessionId,
        model: 'system',
        provider: 'system',
        user_message: lastMessage,
        raw_response: JSON.stringify({
          intent: 'ORDER',
          payment: 'IBAN',
          confirmed: hasAttachment,
          paymentStatus: hasAttachment ? 'dekont_alindi' : 'awaiting_dekont',
          reply,
        }),
        parsed_json: {
          intent: 'ORDER',
          payment: 'IBAN',
          confirmed: hasAttachment,
          paymentStatus: hasAttachment ? 'dekont_alindi' : 'awaiting_dekont',
          reply,
        },
        confidence: 90,
        latency_ms: 0,
        success: true,
      });
    } catch {
      /* yoksay */
    }

    return {
      reply,
      confidence: 90,
      orderCreated: false,
      sessionId,
      needsHuman: false,
      maintenanceMode: false,
      afterHours: false,
    };
  }

  private detectHumanRequest(reply: string): boolean {
    return /yetkili|patron|müdür|insan|aktar/i.test(reply);
  }

  private detectWhatsappRequest(reply: string): boolean {
    return /whatsapp|WhatsApp|belge|fotoğraf|resim|liste|katalog|fiyat listesi|göndereyim/i.test(reply);
  }

  // ---- Faz 1: Görüşme Özeti & Duygu Analizi ----

  async generateCallSummary(sessionId: string): Promise<CallSummary | null> {
    try {
      const { data: session } = await this.supabase.db
        .from('conversation_sessions')
        .select('tenant_id, phone, messages, session_data, created_at, ended_at, status, call_recording_url')
        .eq('id', sessionId)
        .single();

      if (!session || !session.messages) return null;

      // Zaten özet üretildiyse tekrar üretme (idempotent)
      const existingData = typeof session.session_data === 'string'
        ? JSON.parse(session.session_data) : (session.session_data || {});
      if (existingData && existingData.summary) return null;

      const messages: { role: string; content: string }[] =
        typeof session.messages === 'string' ? JSON.parse(session.messages) : session.messages;
      if (!Array.isArray(messages) || messages.length === 0) return null;

      const startMs = new Date(session.created_at).getTime();
      const endMs = session.ended_at ? new Date(session.ended_at).getTime() : Date.now();
      const durationSeconds = Math.round((endMs - startMs) / 1000);

      const conversationText = messages
        .map((m) => `${m.role === 'user' ? 'Müşteri' : 'AI'}: ${m.content}`)
        .join('\n');

      const summaryPrompt = [
        'Aşağıdaki telefon görüşmesini analiz et ve JSON formatında özetle.',
        '',
        conversationText,
        '',
        'JSON ÇIKTI (sadece JSON, başka metin yok):',
        '{',
        '  "shortSummary": "1-2 cümlelik Türkçe özet",',
        '  "products": ["ürün1 - miktar", "ürün2 - miktar"],',
        '  "productCount": 2,',
        '  "paymentMethod": "IBAN|KAPIDA_NAKIT|KAPIDA_KART|BELIRSIZ",',
        '  "address": "teslimat adresi veya null",',
        '  "customerName": "müşteri adı veya null",',
        '  "sentiment": "HAPPY|NEUTRAL|UNHAPPY|ANGRY",',
        '  "sentimentScore": 85,',
        '  "aiErrors": ["hata1", "hata2"],',
        '  "needsHuman": false,',
        '  "success": true',
        '}',
      ].join('\n');

      const provider = this.aiFactory.getProvider(undefined);
      const result = await provider.complete({
        messages: [{ role: 'user', content: summaryPrompt }],
        temperature: 0.2, maxTokens: 500,
      });

      let parsed: Record<string, unknown>;
      try {
        const cleaned = result.content.replace(/```json\s*|```\s*/g, '').trim();
        parsed = JSON.parse(cleaned);
      } catch {
        return null;
      }

      const summary: CallSummary = {
        success: !!parsed.success,
        productCount: Number(parsed.productCount) || 0,
        products: Array.isArray(parsed.products) ? parsed.products.map(String) : [],
        paymentMethod: String(parsed.paymentMethod || 'BELIRSIZ'),
        address: String(parsed.address || ''),
        customerName: String(parsed.customerName || ''),
        durationSeconds,
        sentiment: (['HAPPY', 'NEUTRAL', 'UNHAPPY', 'ANGRY'].includes(String(parsed.sentiment))
          ? String(parsed.sentiment) : 'NEUTRAL') as CallSummary['sentiment'],
        sentimentScore: Math.min(100, Math.max(0, Number(parsed.sentimentScore) || 50)),
        aiErrors: Array.isArray(parsed.aiErrors) ? parsed.aiErrors.map(String) : [],
        needsHuman: !!parsed.needsHuman,
        shortSummary: String(parsed.shortSummary || ''),
      };

      const { data: current } = await this.supabase.db
        .from('conversation_sessions').select('session_data').eq('id', sessionId).maybeSingle();
      const existing = typeof current?.session_data === 'string'
        ? JSON.parse(current.session_data) : (current?.session_data || {});

      await this.supabase.db
        .from('conversation_sessions')
        .update({
          session_data: JSON.stringify({
            ...existing,
            summary: summary.shortSummary,
            sentiment: summary.sentiment,
            sentiment_score: summary.sentimentScore,
            products: summary.products,
            payment_method: summary.paymentMethod,
            address: summary.address,
            customer_name: summary.customerName,
            ai_errors: summary.aiErrors,
            duration_seconds: summary.durationSeconds,
            needs_human: summary.needsHuman,
          }),
        })
        .eq('id', sessionId);

      this.logger.log(`Call summary generated for session ${sessionId}: ${summary.shortSummary}`);
      return summary;
    } catch (e) {
      this.logger.error(`Call summary failed for session ${sessionId}: ${(e as Error).message}`);
      return null;
    }
  }
}
