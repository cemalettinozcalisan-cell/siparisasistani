import 'dotenv/config';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import qrTerminal from 'qrcode-terminal';
import QRCode from 'qrcode';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WASocket,
} from '@whiskeysockets/baileys';

const HOST = process.env.BRIDGE_HOST || '127.0.0.1';
const PORT = Number(process.env.BRIDGE_PORT || 3333);
const API_KEY = String(process.env.BRIDGE_API_KEY || '').trim();
const AUTH_DIR = path.resolve(process.cwd(), process.env.BRIDGE_AUTH_DIR || './auth');
const MAX_BODY_BYTES = 1024 * 1024;

let socket: WASocket | null = null;
let connected = false;
let connecting = false;
let pairReady = false;
let reconnectTimer: NodeJS.Timeout | null = null;

function log(...args: unknown[]) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}

function json(res: ServerResponse, status: number, body: Record<string, unknown>) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function normalizeGroupJid(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.includes('chat.whatsapp.com/')) return '';
  if (raw.endsWith('@g.us')) return raw;
  if (/^\d+$/.test(raw)) return `${raw}@g.us`;
  return raw;
}

function normalizePhoneNumber(value: unknown): string {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0') && digits.length === 11) digits = `90${digits.slice(1)}`;
  else if (digits.length === 10) digits = `90${digits}`;
  return /^[1-9]\d{9,14}$/.test(digits) ? digits : '';
}

async function ensureSocketForPairing(): Promise<WASocket> {
  if (socket && pairReady) return socket;
  if (!socket && !connecting && !connected) void connect();
  for (let i = 0; i < 50; i++) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (socket && pairReady) return socket;
  }
  throw new Error('WhatsApp soketi hazır değil; QR/bağlantı yenilenmesini bekleyip birkaç saniye sonra tekrar deneyin');
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('İstek gövdesi çok büyük'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error('Geçersiz JSON'));
      }
    });
    req.on('error', reject);
  });
}

function isAuthorized(req: IncomingMessage): boolean {
  if (!API_KEY) return true;
  return String(req.headers['x-api-key'] || '').trim() === API_KEY;
}

async function connect() {
  if (connecting || connected) return;
  connecting = true;
  try {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined as never }));
    socket = makeWASocket({
      auth: state,
      version,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    socket.ev.on('creds.update', saveCreds);
    socket.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        pairReady = true;
        const qrPath = path.join(process.cwd(), 'qr.png');
        log(`WhatsApp QR oluşturuldu. QR görseli: ${qrPath} — WhatsApp > Bağlı Cihazlar üzerinden tarayın.`);
        qrTerminal.generate(qr, { small: true });
        void QRCode.toFile(qrPath, qr, { width: 360, margin: 1 })
          .then(() => log(`QR görseli kaydedildi: ${qrPath}`))
          .catch((err) => log('QR görseli kaydedilemedi:', (err as Error).message));
      }
      if (connection === 'open') {
        connected = true;
        pairReady = false;
        connecting = false;
        log(`WhatsApp bağlantısı açıldı: ${socket?.user?.id || 'bilinmiyor'}`);
      }
      if (connection === 'close') {
        connected = false;
        pairReady = false;
        connecting = false;
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        if (statusCode === DisconnectReason.loggedOut) {
          log('WhatsApp oturumu kapatıldı (loggedOut). auth klasörünü temizleyip QR ile yeniden bağlanın.');
        } else if (!reconnectTimer) {
          log(`WhatsApp bağlantısı kapandı (kod=${statusCode ?? 'bilinmiyor'}), 3 sn sonra yeniden bağlanılıyor...`);
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            void connect();
          }, 3000);
        }
      }
    });
    log(`WhatsApp bağlantısı başlatıldı; auth=${AUTH_DIR}`);
  } catch (err) {
    connecting = false;
    log('WhatsApp bağlantı hatası:', (err as Error).message);
    if (!reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, 5000);
    }
  }
}

async function listGroups() {
  if (!socket || !connected) throw new Error('WhatsApp bağlantısı henüz hazır değil');
  const groups = await socket.groupFetchAllParticipating();
  return Object.values(groups)
    .map((group) => ({ jid: group.id, subject: group.subject || '' }))
    .sort((a, b) => a.subject.localeCompare(b.subject, 'tr'));
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/health') {
    json(res, 200, {
      ok: true,
      connected,
      user: socket?.user?.id || null,
      authDir: AUTH_DIR,
    });
    return;
  }

  if (!isAuthorized(req)) {
    json(res, 401, { success: false, error: 'Yetkisiz istek' });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/pair') {
    try {
      if (connected) {
        json(res, 409, { success: false, error: 'WhatsApp hesabı zaten bağlı', connected: true, user: socket?.user?.id || null });
        return;
      }
      const body = await readJsonBody(req);
      const phoneNumber = normalizePhoneNumber(body.phoneNumber || body.phone);
      if (!phoneNumber) {
        json(res, 400, { success: false, error: 'Geçerli bir telefon numarası gerekli (ör. 905xxxxxxxxx)' });
        return;
      }
      const sock = await ensureSocketForPairing();
      const pairingCode = await sock.requestPairingCode(phoneNumber);
      log(`Telefon numarasıyla eşleştirme kodu üretildi: ${phoneNumber.slice(0, 4)}***${phoneNumber.slice(-2)}`);
      json(res, 200, {
        success: true,
        phoneNumber,
        pairingCode,
        hint: 'Arkadaşınız WhatsApp > Bağlı Cihazlar > Telefon numarasıyla bağla ekranına bu kodu girsin.',
      });
    } catch (err) {
      log('Eşleştirme kodu üretilemedi:', (err as Error).message);
      json(res, 502, { success: false, error: (err as Error).message });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/groups') {
    try {
      const groups = await listGroups();
      json(res, 200, { success: true, groups });
    } catch (err) {
      json(res, 503, { success: false, error: (err as Error).message });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/send') {
    try {
      const body = await readJsonBody(req);
      const groupId = normalizeGroupJid(body.groupId);
      const message = String(body.message || '').trim();
      if (!groupId) {
        json(res, 400, {
          success: false,
          error: 'Geçerli bir WhatsApp grup JID gerekli (ör. 120363...@g.us). Davet linki kullanılamaz.',
        });
        return;
      }
      if (!message) {
        json(res, 400, { success: false, error: 'Mesaj içeriği boş' });
        return;
      }
      if (!socket || !connected) {
        json(res, 503, { success: false, error: 'WhatsApp bağlantısı henüz hazır değil' });
        return;
      }
      const result = await socket.sendMessage(groupId, { text: message });
      json(res, 200, {
        success: true,
        provider: 'whatsapp_group_bridge',
        providerMessageId: result?.key?.id || null,
      });
    } catch (err) {
      log('Grup mesajı gönderilemedi:', (err as Error).message);
      json(res, 502, { success: false, error: (err as Error).message });
    }
    return;
  }

  json(res, 404, { success: false, error: 'Bulunamadı' });
}

const server = http.createServer((req, res) => {
  void handle(req, res).catch((err) => {
    log('HTTP hatası:', (err as Error).message);
    if (!res.headersSent) json(res, 500, { success: false, error: 'Sunucu hatası' });
  });
});

server.listen(PORT, HOST, () => {
  log(`WhatsApp grup köprüsü dinliyor: http://${HOST}:${PORT}`);
  if (!API_KEY) log('UYARI: BRIDGE_API_KEY tanımlı değil; yerel isteklerde x-api-key doğrulaması yapılmayacak.');
  void connect();
});

function shutdown() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  try { socket?.end(undefined); } catch { /* yoksay */ }
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
