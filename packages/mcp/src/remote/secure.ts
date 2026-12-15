/**
 * 钥匙的散列，和用钥匙加密的会话缓存。只用 Web 标准的 crypto.subtle（Deno、Node、浏览器都有）。
 *
 * 库里存的是：钥匙的 SHA-256（用来查是哪个身份），和用钥匙派生的密钥加密过的会话（AES-256-GCM）。
 * 库里没有钥匙本身，所以就算这张表泄露，也没法从里面拿到能用的令牌；只有带着钥匙来的请求解得开。
 */
const enc = new TextEncoder();
const dec = new TextDecoder();

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

function toB64(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function boxKey(key: string): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey('raw', enc.encode(key), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('qidian.agent.session'), info: enc.encode('v1') }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const BOX_VERSION = 'v1.';

/** 用钥匙把一段文字加密成密文（每次的随机数不同）。 */
export async function seal(key: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await boxKey(key), enc.encode(plain)));
  const all = new Uint8Array(new ArrayBuffer(iv.length + ct.length));
  all.set(iv);
  all.set(ct, iv.length);
  return BOX_VERSION + toB64(all);
}

/** 用钥匙解开；解不开（钥匙不对、密文坏了）回 null。 */
export async function unseal(key: string, box: string): Promise<string | null> {
  if (!box.startsWith(BOX_VERSION)) return null;
  try {
    const all = fromB64(box.slice(BOX_VERSION.length));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, await boxKey(key), all.slice(12));
    return dec.decode(plain);
  } catch {
    return null;
  }
}
