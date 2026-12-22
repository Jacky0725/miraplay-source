import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import axios, { AxiosError } from 'axios';
import Fastify from 'fastify';
import { registerHlsProxy } from '../src/spider/video/hls-proxy.js';

const key = Buffer.alloc(16, 7);
const fixture = (token = 'old', bytes = key) => '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-KEY:METHOD=AES-128,URI="data:application/octet-stream;base64,' + bytes.toString('base64') + '",IV=0x00000000000000000000000000000000\n#EXTINF:4,\nhttps://cdn.example/segment.ts?token=' + token + '\n#EXT-X-ENDLIST\n';
function reply(config, data, status = 200, headers = {}) {
    const result = { config, data, status, headers, statusText: String(status) };
    if (status >= 400 && !(config.validateStatus?.(status))) throw new AxiosError('fixture failure', AxiosError.ERR_BAD_RESPONSE, config, null, result);
    return result;
}
async function withProxy(handler, options, work) {
    const adapter = axios.defaults.adapter;
    axios.defaults.adapter = async config => handler(config);
    const app = Fastify();
    await app.register(async scoped => {
        const proxy = registerHlsProxy(scoped, { Referer: 'https://site.example/' });
        scoped.post('/play', async request => ({ url: await proxy('https://cdn.example/master.m3u8', request, options) }));
    }, { prefix: '/spider/fixture/3' });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const get = url => app.inject({ method: 'GET', url: new URL(url).pathname, headers: { Range: 'bytes=0-31' } });
    try {
        const p = await app.inject({ method: 'POST', url: '/spider/fixture/3/play' });
        assert.equal(p.statusCode, 200, p.body);
        await work({ app, get, url: p.json().url });
    } finally { axios.defaults.adapter = adapter; await app.close(); }
}
function uris(body) {
    return { key: body.match(/URI="([^"]+)"/)?.[1], segment: body.split('\n').find(l => l && !l.startsWith('#')) };
}

test('master playlists resolve H264 and serve embedded AES keys over local HTTP', async () => {
    let hevc = false;
    await withProxy(config => {
        if (config.url.includes('master')) return reply(config, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=400,CODECS="hev1"\nhevc.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=200,CODECS="avc1"\navc.m3u8\n');
        if (config.url.includes('hevc')) hevc = true;
        return reply(config, fixture());
    }, { resolveMaster: true }, async ({ get, url }) => {
        const m = await get(url); assert.equal(m.statusCode, 200); assert.equal(hevc, false);
        assert.equal(m.headers['content-type'], 'application/vnd.apple.mpegurl');
        assert(!m.body.includes('data:')); const k = await get(uris(m.body).key); assert.equal(k.rawPayload.length, 16); assert(k.rawPayload.equals(key));
    });
});

test('banana compatibility keeps CDN segments direct and retains its four-hour key lifetime', async () => {
    const original = Date.now; let time = original(); Date.now = () => time;
    try {
        await withProxy(config => reply(config, fixture()), { proxySegments: false, playlistLifetime: 4 * 60 * 60 * 1000 }, async ({ get, url }) => {
            const m = await get(url), addresses = uris(m.body);
            assert.match(addresses.segment, /^https:\/\/cdn.example\//);
            time += 2 * 60 * 60 * 1000;
            assert.equal((await get(addresses.key)).statusCode, 200);
        });
    } finally { Date.now = original; }
});

test('master playlists with separate audio preserve the native player route', async () => {
    await withProxy(config => reply(config, '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=200,AUDIO="audio"\nvideo.m3u8\n'),
        { resolveMaster: true, refreshUrl: async () => 'https://cdn.example/master.m3u8' }, async ({ get, url }) => {
            const result = await get(url); assert.equal(result.statusCode, 302); assert.equal(result.headers.location, 'https://cdn.example/master.m3u8');
        });
});

test('a 403 segment refreshes its authorized URL once for concurrent requests', async () => {
    let refreshes = 0, fresh = false, segments = 0;
    await withProxy(config => {
        if (config.url.endsWith('.m3u8')) return reply(config, fixture(fresh ? 'fresh' : 'old'));
        segments++;
        assert.equal(config.headers.Range, 'bytes=0-31');
        if (config.url.includes('token=old')) return reply(config, '', 403);
        return reply(config, Readable.from([Buffer.alloc(32, 71)]), 206, { 'content-range': 'bytes 0-31/100', 'content-length': '32', 'accept-ranges': 'bytes' });
    }, { refreshUrl: async () => { refreshes++; await new Promise(r => setTimeout(r, 5)); fresh = true; return 'https://cdn.example/fresh.m3u8'; } }, async ({ get, url }) => {
        const m = await get(url), segment = uris(m.body).segment;
        const results = await Promise.all([get(segment), get(segment)]);
        assert(results.every(r => r.statusCode === 206)); assert.equal(refreshes, 1); assert.equal(segments, 4);
        assert.equal(results[0].headers['content-range'], 'bytes 0-31/100');
    });
});

test('a changed key prevents a stale manifest from returning incorrectly encrypted segments', async () => {
    let fresh = false, delivered = false;
    await withProxy(config => {
        if (config.url.endsWith('.m3u8')) return reply(config, fixture(fresh ? 'fresh' : 'old', fresh ? Buffer.alloc(16, 9) : key));
        if (config.url.includes('token=old')) return reply(config, '', 403);
        delivered = true; return reply(config, Readable.from([Buffer.alloc(16)]));
    }, { refreshUrl: async () => { fresh = true; return 'https://cdn.example/fresh.m3u8'; } }, async ({ get, url }) => {
        const m = await get(url), s = await get(uris(m.body).segment);
        assert.equal(s.statusCode, 502); assert.equal(delivered, false);
    });
});

test('active playback remains available after 15 minutes while idle entries expire', async () => {
    const original = Date.now; let time = original(); Date.now = () => time;
    try {
        await withProxy(config => config.url.endsWith('.m3u8') ? reply(config, fixture()) : reply(config, Readable.from([Buffer.alloc(32)])), {}, async ({ get, url }) => {
            const m = await get(url), segment = uris(m.body).segment;
            time += 14 * 60 * 1000; assert.equal((await get(segment)).statusCode, 200);
            time += 14 * 60 * 1000; assert.equal((await get(segment)).statusCode, 200);
            time += 16 * 60 * 1000; assert.equal((await get(segment)).statusCode, 404);
        });
    } finally { Date.now = original; }
});

test('invalid inline keys and nested master loops fail instead of being passed to the player', async () => {
    await withProxy(config => reply(config, fixture('old', Buffer.alloc(4))), { refreshUrl: async () => 'https://cdn.example/fresh.m3u8' }, async ({ get, url }) => {
        assert.equal((await get(url)).statusCode, 502);
    });
    let calls = 0;
    await withProxy(config => { calls++; return reply(config, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=10\nmaster.m3u8\n'); }, { resolveMaster: true, refreshUrl: async () => 'https://cdn.example/master.m3u8' }, async ({ get, url }) => {
        assert.equal((await get(url)).statusCode, 502); assert(calls <= 8);
    });
});
