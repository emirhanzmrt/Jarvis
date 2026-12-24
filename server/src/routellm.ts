import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { saglayici, type Rol, type Saglayici, type SaglayiciId } from './providers.js';

// Beyin ayarı: hangi sağlayıcı, hangi anahtar, hangi modeller. Kaynak sırası:
//   1) server/data/beyin.json (Ayarlar → Beyin'den kaydedilir; gizli, git'e girmez)
//   2) .env: AI_PROVIDER + AI_API_KEY (+ AI_BASE_URL), geriye uyum için ABACUS_API_KEY
//   3) hiçbiri: DEMO modu (hazır cevaplar + ücretsiz gerçek veriler)
// Değerler `export let`: uygulama çalışırken sağlayıcı değişince bütün modüller yeni değeri okur (ESM canlı bağ).

export interface BeyinAyari {
  saglayici: SaglayiciId;
  anahtar: string;
  /** Yalnızca özel sağlayıcıda zorunlu */
  adres?: string;
  modeller?: Partial<Record<Rol, string>>;
}
interface BeyinDosyasi extends Partial<BeyinAyari> { demo?: boolean; yedekler?: BeyinAyari[]; guncellendi?: string }

export interface KotaUyariOlayi {
  eski: string;
  yeni: string | null;
  model: string | null;
  durum: number | null;
  mesaj: string;
}

export const BEYIN_DOSYA = process.env.BEYIN_DOSYA || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'beyin.json');

export let PROVIDER: Saglayici = saglayici('abacus')!;
export let BASE_URL = '';
export let API_KEY = '';
export let CHAT_MODEL = '';
/** Kamera ve kitaplık taraması */
export let VISION_MODEL = '';
/** Sohbette gönderilen fotoğraf (Abacus'ta varsayılan CHAT_MODEL: route-llm görsel girdiyi kendisi yönlendirir) */
export let PHOTO_MODEL = '';
/** Boş = sunucuda ses tanıma yok (tarayıcının ses tanıması) */
export let STT_MODEL = '';
/** /audio/speech modeli (OpenAI) */
export let TTS_MODEL = '';
/** Temsili görsel üretimi; boş = kapalı */
export let IMAGE_MODEL = '';
export let MOCK = true;
/** Ayar nereden geldi */
export let KAYNAK: 'dosya' | 'env' | 'demo' | 'yok' = 'yok';
/** Kota/limit dolunca sırayla devreye girecek yedek altyapılar */
export let YEDEKLER: BeyinAyari[] = [];

const dinleyiciler: (() => void)[] = [];
/** Sağlayıcı değişince (önbellekler sıfırlansın); kayıt anında bir kez de çalışır */
export const beyinDinle = (fn: () => void) => { dinleyiciler.push(fn); fn(); };

const kotaDinleyicileri: ((olay: KotaUyariOlayi) => void)[] = [];
/** Kota dolduğunda veya yedek altyapıya geçildiğinde tetiklenir */
export const kotaDinle = (fn: (olay: KotaUyariOlayi) => void) => { kotaDinleyicileri.push(fn); };
function kotaBildir(olay: KotaUyariOlayi) {
  console.warn(`[kota-uyari] ${olay.mesaj}`);
  for (const fn of kotaDinleyicileri) { try { fn(olay); } catch { /* yok say */ } }
}

function envAyari(): BeyinAyari | null {
  const e = process.env;
  const m = { chat: e.CHAT_MODEL, vision: e.VISION_MODEL, stt: e.STT_MODEL, tts: undefined as string | undefined };
  if (e.AI_API_KEY && (saglayici(e.AI_PROVIDER) || e.AI_BASE_URL)) {
    const id = saglayici(e.AI_PROVIDER)?.id ?? 'ozel';
    // Abacus'ta TTS_MODEL ses kataloğundaki modeldir (tts.ts okur); /audio/speech'te ise modelin kendisi
    if (saglayici(id)?.tts === 'speech') m.tts = e.TTS_MODEL;
    // Eski .env'deki Abacus model adları başka sağlayıcıda çalışmaz
    for (const k of ['chat', 'vision', 'stt'] as const) if (/^route-llm/i.test(m[k] ?? '')) m[k] = undefined;
    return { saglayici: id, anahtar: e.AI_API_KEY, adres: e.AI_BASE_URL, modeller: m };
  }
  if (e.ABACUS_API_KEY) return { saglayici: 'abacus', anahtar: e.ABACUS_API_KEY, adres: e.ROUTELLM_BASE_URL, modeller: m };
  return null;
}

export function beyinDosyasi(): BeyinDosyasi | null {
  try { return JSON.parse(fs.readFileSync(BEYIN_DOSYA, 'utf8')); } catch { return null; }
}

/**
 * Yapıştırılan anahtarı temizler: API anahtarlarında boşluk olmaz; kopyalarken gelen boşluk, satır sonu, görünmez
 * karakter (sıfır genişlikli boşluk, BOM) ve çevreleyen tırnaklar atılır. Bunlar istek başlığına girince Node isteği
 * hiç göndermiyor ("ByteString") ve kullanıcı yalnızca "Servise ulaşılamadı" görüyordu.
 */
export const anahtarTemizle = (k: string) => k.replace(/[\s\u200B-\u200D\u2060\uFEFF]+/g, '').replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '');

/** Ayarı uygular (null = demo). Model boşsa sağlayıcının varsayılanı. */
export function beyinUygula(cfg: BeyinAyari | null, kaynak: typeof KAYNAK) {
  const s = (cfg && saglayici(cfg.saglayici)) || saglayici('abacus')!;
  const m = cfg?.modeller ?? {};
  const v = s.varsayilan;
  PROVIDER = s;
  API_KEY = anahtarTemizle(cfg?.anahtar ?? '');
  BASE_URL = (cfg?.adres?.trim() || s.baseUrl).replace(/\/+$/, '');
  CHAT_MODEL = m.chat || v.chat || '';
  // Sohbet modeli görüntü de anlıyorsa (Gemini, OpenAI, Claude) seçilen sohbet modeli; ayrı görüntü modeli varsa (Groq, Abacus) o
  VISION_MODEL = m.vision || (v.vision && v.vision !== v.chat ? v.vision : CHAT_MODEL);
  PHOTO_MODEL = s.id === 'abacus' ? m.vision || CHAT_MODEL : VISION_MODEL;
  STT_MODEL = s.stt ? m.stt || v.stt || '' : '';
  TTS_MODEL = s.tts === 'speech' ? m.tts || v.tts || '' : '';
  IMAGE_MODEL = s.gorselUretim ? process.env.IMAGE_MODEL ?? s.gorselUretim : '';
  MOCK = process.env.MOCK === '1' || !API_KEY || !BASE_URL || !CHAT_MODEL;
  KAYNAK = MOCK ? (kaynak === 'yok' ? 'yok' : 'demo') : kaynak;
  for (const fn of dinleyiciler) { try { fn(); } catch { /* dinleyici hatası ayarı bozmaz */ } }
}

/** Dosya → env → demo */
export function beyinYukle() {
  const d = beyinDosyasi();
  YEDEKLER = Array.isArray(d?.yedekler)
    ? d!.yedekler.filter(y => y && saglayici(y.saglayici) && anahtarTemizle(y.anahtar || '')).map(y => ({
      ...y,
      anahtar: anahtarTemizle(y.anahtar),
    }))
    : [];
  if (d?.demo) return beyinUygula(null, 'demo');
  if (d?.saglayici && d.anahtar) return beyinUygula(d as BeyinAyari, 'dosya');
  const e = envAyari();
  beyinUygula(e, e ? 'env' : 'yok');
}

/** Ayarı kaydeder ve hemen uygular. `null` = demoyu seç (anahtar silinir; yedek listesi korunur). */
export function beyinKaydet(cfg: BeyinAyari | null) {
  fs.mkdirSync(path.dirname(BEYIN_DOSYA), { recursive: true });
  const mevcut = beyinDosyasi();
  const yedekler = Array.isArray(mevcut?.yedekler) ? mevcut!.yedekler : YEDEKLER;
  const veri: BeyinDosyasi = cfg
    ? { ...cfg, yedekler, guncellendi: new Date().toISOString() }
    : { demo: true, yedekler, guncellendi: new Date().toISOString() };
  fs.writeFileSync(BEYIN_DOSYA, JSON.stringify(veri, null, 2), { mode: 0o600 });
  beyinYukle();
}

/** Yedek altyapı ekler (aynı sağlayıcı varsa günceller). Kota dolunca sırayla devreye girer. */
export function yedekBeyinEkle(cfg: BeyinAyari) {
  fs.mkdirSync(path.dirname(BEYIN_DOSYA), { recursive: true });
  const mevcut = beyinDosyasi() ?? {};
  const temiz: BeyinAyari = { ...cfg, anahtar: anahtarTemizle(cfg.anahtar) };
  const liste = [...(Array.isArray(mevcut.yedekler) ? mevcut.yedekler : YEDEKLER)];
  const i = liste.findIndex(x => x.saglayici === temiz.saglayici && (x.adres || '') === (temiz.adres || ''));
  if (i >= 0) liste[i] = temiz;
  else liste.push(temiz);
  const veri: BeyinDosyasi = { ...mevcut, yedekler: liste, guncellendi: new Date().toISOString() };
  fs.writeFileSync(BEYIN_DOSYA, JSON.stringify(veri, null, 2), { mode: 0o600 });
  beyinYukle();
}

/** Yedek altyapıyı sıradan kaldırır */
export function yedekBeyinSil(idx: number) {
  const mevcut = beyinDosyasi() ?? {};
  const liste = [...(Array.isArray(mevcut.yedekler) ? mevcut.yedekler : YEDEKLER)];
  if (idx < 0 || idx >= liste.length) return;
  liste.splice(idx, 1);
  fs.mkdirSync(path.dirname(BEYIN_DOSYA), { recursive: true });
  fs.writeFileSync(BEYIN_DOSYA, JSON.stringify({ ...mevcut, yedekler: liste, guncellendi: new Date().toISOString() }, null, 2), { mode: 0o600 });
  beyinYukle();
}

/** Kurulum ekranındaki ayarı siler: .env'e döner */
export function beyinSifirla() {
  fs.rmSync(BEYIN_DOSYA, { force: true });
  beyinYukle();
}

/** Sağlayıcının istediği başlıklar (Anthropic: x-api-key + sürüm) */
export const yetki = (anahtar = API_KEY, s = PROVIDER): Record<string, string> => ({ Authorization: `Bearer ${anahtar}`, ...s.basliklar?.(anahtar) });

beyinYukle();

export class RouteLLMError extends Error {
  constructor(public status: number, public body: string) {
    super(`Model servisi ${status}: ${body.slice(0, 300)}`);
  }
}

const uyu = (ms: number, signal?: AbortSignal | null) => new Promise<void>(r => {
  const t = setTimeout(r, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
});

/** Geçici hatada beklenecek süre: 502/503 (sağlayıcı yoğun: Gemini "high demand") ve kısa Retry-After'lı 429 (Groq dakikalık sınır) */
function beklemeSuresi(res: Response, deneme: number): number | null {
  if (res.status === 502 || res.status === 503) return 1500 * (deneme + 1) ** 2; // 1,5 sn, 6 sn
  if (res.status === 429) {
    const sn = Number(res.headers.get('retry-after'));
    if (Number.isFinite(sn) && sn > 0 && sn <= 20) return sn * 1000 + 250;
  }
  return null;
}

/** fetch + geçici hatalarda en fazla iki yeniden deneme (istek baştan gider; akış başlamadan önce). Kalıcı hata olduğu gibi döner. */
export async function istekGonder(url: string, init: RequestInit): Promise<Response> {
  for (let deneme = 0; ; deneme++) {
    const res = await fetch(url, init);
    if (res.ok || deneme >= 2 || init.signal?.aborted) return res;
    const bekle = beklemeSuresi(res, deneme);
    if (bekle === null) return res;
    await res.body?.cancel().catch(() => {});
    console.warn(`[beyin] ${PROVIDER.ad} HTTP ${res.status}; ${(bekle / 1000).toFixed(1)} sn sonra yeniden deneniyor (${deneme + 1}/2)`);
    await uyu(bekle, init.signal);
  }
}

const KOTA_KODLARI = new Set([402, 413, 429, 502, 503, 529]);

function yedekHedefleri(): { s: Saglayici; baseUrl: string; anahtar: string; model: string }[] {
  const out: { s: Saglayici; baseUrl: string; anahtar: string; model: string }[] = [];
  for (const y of YEDEKLER) {
    const s = saglayici(y.saglayici);
    if (!s) continue;
    const baseUrl = (y.adres?.trim() || s.baseUrl).replace(/\/+$/, '');
    const anahtar = anahtarTemizle(y.anahtar || '');
    const model = y.modeller?.chat || s.varsayilan.chat || '';
    if (!baseUrl || !anahtar || !model) continue;
    if (s.id === PROVIDER.id && anahtar === API_KEY) continue;
    out.push({ s, baseUrl, anahtar, model });
  }
  return out;
}

function kotaNedeniMetni(status: number | null): string {
  if (status === 429) return 'limiti/kotası doldu';
  if (status === 413) return 'dakikalık token sınırını aştı';
  if (status === 402) return 'kredisi bitti';
  if (status === 502 || status === 503 || status === 529) return 'şu an aşırı yoğun';
  return 'yanıt veremedi';
}

function govdeyiUyarla(body: unknown, model: string): unknown {
  if (!body || typeof body !== 'object') return body;
  const kopya = { ...(body as Record<string, unknown>) };
  if ('model' in kopya) kopya.model = model;
  return kopya;
}

export async function routellm<T = any>(pathStr: string, body?: unknown, method = body ? 'POST' : 'GET'): Promise<T> {
  let res: Response | null = null;
  let agHata: unknown = null;
  try {
    res = await istekGonder(BASE_URL + pathStr, {
      method,
      headers: { ...yetki(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    agHata = e;
  }

  if (res?.ok) return JSON.parse(await res.text()) as T;
  const ilkDurum = res ? res.status : null;
  const ilkMetin = res ? await res.text().catch(() => '') : '';

  const yedekDenenecek = pathStr === '/chat/completions' && (!res || KOTA_KODLARI.has(res.status));
  if (yedekDenenecek) {
    const adaylar = yedekHedefleri();
    for (const aday of adaylar) {
      try {
        const yRes = await fetch(aday.baseUrl + pathStr, {
          method,
          headers: { ...yetki(aday.anahtar, aday.s), 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(govdeyiUyarla(body, aday.model)) : undefined,
        });
        if (yRes.ok) {
          kotaBildir({
            eski: PROVIDER.ad,
            yeni: aday.s.ad,
            model: aday.model,
            durum: ilkDurum,
            mesaj: `⚠️ ${PROVIDER.ad} ${kotaNedeniMetni(ilkDurum)} — otomatik olarak ${aday.s.ad} (${aday.model}) altyapısına geçildi.`,
          });
          return JSON.parse(await yRes.text()) as T;
        }
        await yRes.body?.cancel().catch(() => {});
      } catch { /* sıradaki yedeği dene */ }
    }
    if (ilkDurum === 429 || ilkDurum === 413 || ilkDurum === 402) {
      kotaBildir({
        eski: PROVIDER.ad,
        yeni: null,
        model: null,
        durum: ilkDurum,
        mesaj: `⚠️ ${PROVIDER.ad} ${kotaNedeniMetni(ilkDurum)}! Ayarlar → Beyin'den yedek altyapı ekleyerek kesintisiz devam edebilirsin.`,
      });
    }
  }

  if (agHata) throw agHata;
  throw new RouteLLMError(ilkDurum ?? 500, ilkMetin);
}

export interface StreamResult {
  content: string;
  tool_calls: NonNullable<ChatMessage['tool_calls']>;
  model: string | null;
  /** İsteğin gönderilmesinden ilk içerik/araç parçasına kadar geçen süre */
  firstTokenMs: number | null;
  totalMs: number;
}

/**
 * Akışlı sohbet isteği (`stream: true`). İçerik geldikçe `onContent` çağrılır; araç çağrıları parçalardan birleştirilir.
 * Kota/limit dolduğunda yedek altyapılara otomatik geçiş yapar ve kullanıcıya uyarı yayınlar.
 */
export async function routellmStream(body: object, onContent?: (delta: string, full: string) => void, signal?: AbortSignal): Promise<StreamResult> {
  const t0 = performance.now();
  let res: Response | null = null;
  let agHata: unknown = null;
  let aktifModelEtiket: string | null = null;
  try {
    res = await istekGonder(BASE_URL + '/chat/completions', {
      method: 'POST',
      headers: { ...yetki(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
  } catch (e) {
    agHata = e;
  }

  if (!res || !res.ok || !res.body) {
    const ilkDurum = res ? res.status : null;
    const ilkMetin = res ? await res.text().catch(() => '') : '';
    const yedekDenenecek = !signal?.aborted && (!res || KOTA_KODLARI.has(res.status));
    let gecildi = false;
    if (yedekDenenecek) {
      const adaylar = yedekHedefleri();
      for (const aday of adaylar) {
        try {
          const yRes = await fetch(aday.baseUrl + '/chat/completions', {
            method: 'POST',
            headers: { ...yetki(aday.anahtar, aday.s), 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...(govdeyiUyarla(body, aday.model) as object), stream: true }),
            signal,
          });
          if (yRes.ok && yRes.body) {
            res = yRes;
            aktifModelEtiket = `${aday.s.ad} · ${aday.model}`;
            gecildi = true;
            kotaBildir({
              eski: PROVIDER.ad,
              yeni: aday.s.ad,
              model: aday.model,
              durum: ilkDurum,
              mesaj: `⚠️ ${PROVIDER.ad} ${kotaNedeniMetni(ilkDurum)} — otomatik olarak ${aday.s.ad} (${aday.model}) altyapısına geçildi.`,
            });
            break;
          }
          await yRes.body?.cancel().catch(() => {});
        } catch { /* sıradaki yedeği dene */ }
      }
      if (!gecildi && (ilkDurum === 429 || ilkDurum === 413 || ilkDurum === 402)) {
        kotaBildir({
          eski: PROVIDER.ad,
          yeni: null,
          model: null,
          durum: ilkDurum,
          mesaj: `⚠️ ${PROVIDER.ad} ${kotaNedeniMetni(ilkDurum)}! Ayarlar → Beyin'den yedek altyapı ekleyerek otomatik geçiş açabilirsin.`,
        });
      }
    }
    if (!gecildi) {
      if (agHata) throw agHata;
      throw new RouteLLMError(ilkDurum ?? 500, ilkMetin);
    }
  }
  const dec = new TextDecoder();
  let buf = '';
  let content = '';
  let model: string | null = aktifModelEtiket;
  let firstTokenMs: number | null = null;
  const calls: { id: string; name: string; args: string }[] = [];
  for await (const chunk of res!.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let j: any;
      try { j = JSON.parse(data); } catch { continue; }
      model ??= j.model ?? null;
      const d = j.choices?.[0]?.delta ?? {};
      if ((d.content || d.tool_calls) && firstTokenMs === null) firstTokenMs = Math.round(performance.now() - t0);
      for (const tc of d.tool_calls ?? []) {
        const i = tc.index ?? 0;
        calls[i] ??= { id: '', name: '', args: '' };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].name += tc.function.name;
        if (tc.function?.arguments) calls[i].args += tc.function.arguments;
      }
      if (typeof d.content === 'string' && d.content) {
        content += d.content;
        onContent?.(d.content, content);
      }
    }
  }
  return {
    content,
    tool_calls: calls.filter(Boolean).map((c, i) => ({ id: c.id || `call_${i}`, type: 'function' as const, function: { name: c.name, arguments: c.args } })),
    model,
    firstTokenMs,
    totalMs: Math.round(performance.now() - t0),
  };
}

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'input_audio'; input_audio: { data: string; format: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null | ContentPart[];
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export interface ChatResponse {
  model?: string;
  choices: {
    message: ChatMessage & {
      audio?: { data: string };
      audios?: { id: string; data: string; expires_at: number; transcript: string }[];
    };
    finish_reason: string;
  }[];
}
