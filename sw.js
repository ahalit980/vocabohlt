// sw.js - Kelime Kartları Servis Çalışanı (v3 - Timestamp Tabanlı)
// ==================================================================
// MİMARİ:
//   Her keepalive fetch geldiğinde SW uyanır, zamanı kontrol eder.
//   "nextAt" timestamp'i geçtiyse VE son bildirimden 90sn geçtiyse → bildirim gönder.
//   Böylece burst (toplu bildirim) olmaz; sadece TEK bildirim gider.
//
//   Sayfa açık → 10sn'de bir keepalive fetch → SW tick'i
//   Sayfa kapalı → SW kendi timeout zinciriyle devam eder
// ==================================================================

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(clients.claim()));

const INTERVAL   = 2 * 60 * 1000;  // 2 dakika
const MIN_GAP    = 90 * 1000;       // Minimum bildirimler arası süre (burst koruması)

let isRunning    = false;
let wordList     = [];
let currentIndex = 0;
let nextAt       = 0;   // Bir sonraki bildirimin gönderilmesi gereken zaman
let lastShownAt  = 0;   // Son bildirimin gönderildiği zaman
let backupHandle = null;

// ---- Mesaj dinleyici ----
self.addEventListener('message', (event) => {
    if (!event.data || !event.data.type) return;
    const msg = event.data;

    if (msg.type === 'START') {
        wordList     = Array.isArray(msg.cards) ? msg.cards : [];
        currentIndex = msg.index || 0;
        nextAt       = msg.nextAt || (Date.now() + INTERVAL);
        isRunning    = true;
        rescheduleBackup();

    } else if (msg.type === 'SYNC') {
        // Sayfa açık, state'i güncelle (bildirim gönderme)
        if (Array.isArray(msg.cards) && msg.cards.length > 0) wordList = msg.cards;
        if (msg.index != null)  currentIndex = msg.index;
        if (msg.nextAt != null) nextAt       = msg.nextAt;
        if (msg.lastShownAt != null) lastShownAt = msg.lastShownAt;
        rescheduleBackup();

    } else if (msg.type === 'STOP') {
        isRunning = false;
        clearTimeout(backupHandle);
        backupHandle = null;
        wordList = [];
    }
});

// ---- Fetch: keepalive tick + SW ömrünü uzat ----
self.addEventListener('fetch', (event) => {
    if (!event.request.url.includes('sw-keepalive')) return;

    // waitUntil ile SW'nin hemen ölmesini engelle, zamanlama kontrolü yap
    event.waitUntil(checkAndNotify());
    event.respondWith(new Response('alive', { status: 200 }));
});

// ---- Ana kontrol fonksiyonu ----
async function checkAndNotify() {
    if (!isRunning || wordList.length === 0) return;

    const now = Date.now();

    // Burst koruması: son bildirimden MIN_GAP geçmeden gönderme
    if (now - lastShownAt < MIN_GAP) return;

    // Zaman geldi mi?
    if (now >= nextAt) {
        await showWordNotification();
    }
}

// ---- Backup timeout zinciri (sayfa kapalıyken) ----
function rescheduleBackup() {
    clearTimeout(backupHandle);
    if (!isRunning) return;

    const delay = Math.max(nextAt - Date.now(), 5000);

    backupHandle = setTimeout(async () => {
        if (!isRunning || wordList.length === 0) return;
        const now = Date.now();

        // Sayfa açıksa backup'a gerek yok, o zaten halledecek
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        const pageOpen = clients.length > 0;

        if (!pageOpen && now - lastShownAt >= MIN_GAP) {
            await showWordNotification();
        }

        // Bir sonraki backup'ı planla
        rescheduleBackup();
    }, delay);
}

// ---- Bildirim gönder ----
async function showWordNotification() {
    if (!isRunning || wordList.length === 0) return;

    const card = wordList[currentIndex % wordList.length];
    currentIndex++;
    lastShownAt = Date.now();
    nextAt      = lastShownAt + INTERVAL;

    // Açık sekmeye SPEAK mesajı
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
        client.postMessage({ type: 'SPEAK', word: card.word });
    }

    await self.registration.showNotification('🔔 Kelime Tekrarı', {
        body: `${card.word}  →  ${card.meaning}`,
        icon:  'icon-192.png',
        badge: 'icon-192.png',
        tag:   'ducards-word-current', // SABİT TAG: eski bildirimi değiştirir, biriktirmez
        renotify: true,
        requireInteraction: false,
        silent: false,
        vibrate: [200, 100, 200],
        data: { word: card.word, meaning: card.meaning }
    });
}

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
            for (const c of list) { if ('focus' in c) return c.focus(); }
            if (clients.openWindow) return clients.openWindow('./');
        })
    );
});
