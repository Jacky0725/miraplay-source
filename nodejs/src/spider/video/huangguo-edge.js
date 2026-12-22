import { randomUUID, webcrypto } from 'crypto';
import { fetchSource, sourceError } from './source-utils.js';

const subtle = webcrypto?.subtle;
const utf8 = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true });
const NAME = '黄果短剧';
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };

function bytes(value, urlSafe = true) {
    if (typeof value !== 'string' || (urlSafe && !/^[A-Za-z0-9_-]+$/.test(value))) throw sourceError(NAME, '加密响应编码无效');
    return Buffer.from(value, urlSafe ? 'base64url' : 'base64');
}

// Implements the site's published dx150-edge-v1 guest playback transport.
// No account authorization, payment, unlock or advertising requests are made here.
export function createHuangguoEdge() {
    const sessions = new Map(), pending = new Map();
    const visitor = randomUUID().replaceAll('-', '');
    async function post(origin, body) {
        const response = await fetchSource(NAME, `${origin}/api/playback/request`, {
            method: 'POST', data: body, maxRedirects: 0, timeout: 8000,
            headers: { 'Content-Type': 'application/json', Referer: origin + '/', Origin: origin },
        });
        return response.data;
    }
    async function open(origin) {
        if (!subtle) throw sourceError(NAME, '当前运行环境不支持网站要求的播放传输加密');
        const pair = await subtle.generateKey(ECDH, false, ['deriveBits']);
        const publicKey = Buffer.from(await subtle.exportKey('raw', pair.publicKey)).toString('base64url');
        const hello = await post(origin, { v: 1, type: 'hello', client_pub: publicKey });
        if (hello?.v !== 1 || hello.type !== 'hello' || !/^[A-Za-z0-9_-]{1,64}$/.test(hello.kid || '') ||
            !/^[A-Za-z0-9_-]{16,128}$/.test(hello.sid || '') || !/^[A-Za-z0-9.:[\]-]{1,256}$/.test(hello.site || '') ||
            !Number.isSafeInteger(hello.server_time) || !Number.isSafeInteger(hello.expires_at) ||
            hello.expires_at <= hello.server_time || hello.expires_at - hello.server_time > 600) {
            throw sourceError(NAME, '加密握手返回格式无效');
        }
        const salt = bytes(hello.salt);
        if (salt.length !== 32) throw sourceError(NAME, '加密握手盐长度无效');
        const serverKey = await subtle.importKey('raw', bytes(hello.server_pub), ECDH, false, []);
        const shared = await subtle.deriveBits({ name: 'ECDH', public: serverKey }, pair.privateKey, 256);
        const material = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
        const info = ['dx150-edge-v1', 'playback', hello.site, hello.kid, hello.sid].join('\n');
        const derive = (direction, usage) => subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8.encode(`${info}\n${direction}`) },
            material, { name: 'AES-GCM', length: 256 }, false, [usage]);
        const [requestKey, responseKey] = await Promise.all([derive('req', 'encrypt'), derive('res', 'decrypt')]);
        const now = Math.floor(Date.now() / 1000);
        const session = { info, kid: hello.kid, sid: hello.sid, offset: hello.server_time - now,
            expires: now + hello.expires_at - hello.server_time, sequence: 0, requestKey, responseKey };
        if (sessions.size >= 6) sessions.delete(sessions.keys().next().value);
        sessions.set(origin, session);
        return session;
    }
    async function sessionFor(origin) {
        const cached = sessions.get(origin);
        if (cached?.expires > Math.floor(Date.now() / 1000) + 5 && cached.sequence < 16384) return cached;
        if (!pending.has(origin)) pending.set(origin, open(origin).finally(() => pending.delete(origin)));
        return pending.get(origin);
    }
    return async (origin, path) => {
        if (!/^\/api\/videos\/\d+\/episodes\/\d+\/playback$/.test(path)) throw sourceError(NAME, '不支持的播放请求', 400);
        try {
            const session = await sessionFor(origin), seq = ++session.sequence;
            if (seq > 16384) throw sourceError(NAME, '播放传输会话已到期');
            const ts = Math.floor(Date.now() / 1000) + session.offset;
            const iv = Buffer.alloc(12); iv.writeUInt32BE(seq, 8);
            const parameters = direction => ({ name: 'AES-GCM', iv, additionalData: utf8.encode([session.info, direction, seq, ts].join('\n')) });
            const body = { request: { method: 'POST', path, body: Buffer.from('{}').toString('base64'), content_type: 'application/json', visitor_id: visitor } };
            const encrypted = await subtle.encrypt(parameters('req'), session.requestKey, utf8.encode(JSON.stringify(body)));
            const result = await post(origin, { v: 1, type: 'call', kid: session.kid, sid: session.sid, seq, ts,
                ciphertext: Buffer.from(encrypted).toString('base64url') });
            if (result?.v !== 1 || result.type !== 'result' || result.sid !== session.sid || result.kid !== session.kid || result.seq !== seq || result.ts !== ts) {
                throw sourceError(NAME, '加密播放响应与请求不匹配');
            }
            const plain = await subtle.decrypt(parameters('res'), session.responseKey, bytes(result.ciphertext));
            const inner = JSON.parse(decode.decode(plain));
            if (!Number.isInteger(inner.status) || inner.status < 200 || inner.status > 599 || !inner.headers || typeof inner.headers !== 'object' || Array.isArray(inner.headers)) {
                throw sourceError(NAME, '加密接口返回格式无效');
            }
            if (inner.status >= 400) throw sourceError(NAME, `网站未授权该播放请求（HTTP ${inner.status}）`, inner.status);
            return JSON.parse(decode.decode(bytes(inner.body, false)));
        } catch (error) {
            if (error.statusCode === 401) sessions.delete(origin);
            if (error.statusCode) throw error;
            throw sourceError(NAME, '播放传输响应无法验证或解码');
        }
    };
}
