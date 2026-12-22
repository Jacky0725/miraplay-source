import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import axios from 'axios';
import { createHuangguoEdge } from '../src/spider/video/huangguo-edge.js';

const { subtle } = webcrypto, enc = new TextEncoder();
async function fixtureServer(mode, work) {
    const original = axios.defaults.adapter;
    const ecdh = { name: 'ECDH', namedCurve: 'P-256' };
    let count = 0, requestKey, responseKey, info, calls = [], sequences = new Set();
    axios.defaults.adapter = async config => {
        const body = JSON.parse(config.data);
        let data;
        assert.equal(config.headers.Authorization, undefined);
        if (body.type === 'hello') {
            count++;
            const pair = await subtle.generateKey(ecdh, false, ['deriveBits']);
            const client = await subtle.importKey('raw', Buffer.from(body.client_pub, 'base64url'), ecdh, false, []);
            const shared = await subtle.deriveBits({ name: 'ECDH', public: client }, pair.privateKey, 256);
            const material = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
            const salt = Buffer.alloc(32, 3), now = Math.floor(Date.now() / 1000);
            data = { v: 1, type: 'hello', kid: 'fixture', sid: 'fixture-session-0000000001', site: 'huangguo.example', server_time: now, expires_at: now + 120,
                salt: salt.toString('base64url'), server_pub: Buffer.from(await subtle.exportKey('raw', pair.publicKey)).toString('base64url') };
            info = ['dx150-edge-v1', 'playback', data.site, data.kid, data.sid].join('\n');
            const derive = (direction, usage) => subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(info + '\n' + direction) }, material, { name: 'AES-GCM', length: 256 }, false, [usage]);
            [requestKey, responseKey] = await Promise.all([derive('req', 'decrypt'), derive('res', 'encrypt')]);
        } else {
            assert(!sequences.has(body.seq)); sequences.add(body.seq);
            const iv = Buffer.alloc(12); iv.writeUInt32BE(body.seq, 8);
            const params = direction => ({ name: 'AES-GCM', iv, additionalData: enc.encode([info, direction, body.seq, body.ts].join('\n')) });
            const raw = await subtle.decrypt(params('req'), requestKey, Buffer.from(body.ciphertext, 'base64url'));
            const packet = JSON.parse(Buffer.from(raw).toString('utf8'));
            assert.equal(packet.authorization, undefined);
            assert.equal(packet.request.method, 'POST');
            assert.match(packet.request.path, /^\/api\/videos\/17\/episodes\/[12]\/playback$/);
            assert.equal(Buffer.from(packet.request.body, 'base64').toString(), '{}');
            calls.push(packet.request.path);
            const inner = { status: mode === 'denied' ? 403 : 200, headers: {}, body: Buffer.from(JSON.stringify({ status: 1, data: { streams: { main: 'https://cdn.example/issued.m3u8' } } })).toString('base64') };
            const ciphertext = Buffer.from(await subtle.encrypt(params('res'), responseKey, enc.encode(JSON.stringify(inner))));
            if (mode === 'tamper') ciphertext[0] ^= 1;
            data = { v: 1, type: 'result', kid: body.kid, sid: body.sid, seq: body.seq, ts: body.ts, ciphertext: ciphertext.toString('base64url') };
        }
        return { config, status: 200, headers: {}, statusText: 'OK', data };
    };
    try { await work(() => ({ count, calls })); } finally { axios.defaults.adapter = original; }
}

test('guest playback handshake derives authenticated keys and deduplicates concurrent handshakes', async () => {
    await fixtureServer('ok', async state => {
        const client = createHuangguoEdge();
        const replies = await Promise.all([client('https://huangguo.example', '/api/videos/17/episodes/1/playback'), client('https://huangguo.example', '/api/videos/17/episodes/2/playback')]);
        assert(replies.every(x => x.status === 1)); assert.equal(state().count, 1); assert.equal(state().calls.length, 2);
    });
});
test('a tampered authenticated response is rejected', async () => fixtureServer('tamper', async () => {
    const client = createHuangguoEdge();
    await assert.rejects(client('https://huangguo.example', '/api/videos/17/episodes/1/playback'), /无法验证或解码/);
}));
test('server permission refusal remains a refusal after decryption', async () => fixtureServer('denied', async () => {
    const client = createHuangguoEdge();
    await assert.rejects(client('https://huangguo.example', '/api/videos/17/episodes/1/playback'), e => e.statusCode === 403);
}));
test('payment and unlocking endpoints cannot be passed to the transport', async () => {
    const client = createHuangguoEdge();
    await assert.rejects(client('https://huangguo.example', '/api/videos/17/unlock'), e => e.statusCode === 400);
});
