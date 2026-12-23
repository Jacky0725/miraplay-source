import { test } from 'node:test';
import assert from 'node:assert/strict';
import axios, { AxiosError } from 'axios';
import Fastify from 'fastify';
import hub51 from '../src/spider/video/hub51.js';
import jinguo from '../src/spider/video/jinguodj.js';
import lvguo from '../src/spider/video/lvguodj.js';
import dj2048, { decode2048Cover, playbackUrl2048 } from '../src/spider/video/dj2048.js';
import { publicCover } from '../src/spider/video/cover-url.js';
import hg from '../src/spider/video/huangguodj.js';
import hgjc from '../src/spider/video/huangguojc.js';
import xiguadj from '../src/spider/video/xiguadj.js';
import huangguotop from '../src/spider/video/huangguotop.js';
import crdj91 from '../src/spider/video/crdj91.js';
import youzidj from '../src/spider/video/youzidj.js';
import { publishedHuangguoOrigins } from '../src/spider/video/huangguodj.js';
import { use51Database, login51 } from '../src/settings/hub51-credentials.js';
import { getXiangjiao, useXiangjiaoDatabase } from '../src/settings/xiangjiao-credentials.js';
import { requestYeguodj, useYeguodjDatabase } from '../src/settings/yeguodj-credentials.js';
import { inlineJson } from '../src/spider/video/source-utils.js';
import router from '../src/router.js';

function response(config, data, status = 200, extra = {}) {
    const r = { config, status, data, statusText: String(status), headers: {}, ...extra };
    if (status >= 400) throw new AxiosError('fixture request failed', AxiosError.ERR_BAD_RESPONSE, config, null, r);
    return r;
}
async function withMock(handler, work) {
    const before = axios.defaults.adapter;
    const calls = [];
    axios.defaults.adapter = async config => { calls.push(config); return handler(config, calls); };
    try { await work(calls); } finally { axios.defaults.adapter = before; }
}
async function appFor(source, work, listen = false) {
    const app = Fastify({ logger: false });
    await app.register(source.api, { prefix: `/spider/${source.meta.key}/3` });
    if (listen) await app.listen({ port: 0, host: '127.0.0.1' }); else await app.ready();
    const call = async (action, body = {}) => {
        const r = await app.inject({ method: 'POST', url: `/spider/${source.meta.key}/3/${action}`, payload: body });
        return { status: r.statusCode, data: r.json() };
    };
    try { await work(call, app); } finally { await app.close(); }
}
const sample = { id: '17', title: '示例都市剧', description: '中性测试资料', tags: ['都市'], cover: 'https://img.example/17.jpg' };
const detailHtml = (brand, id = '17') => `<title>${brand}</title><script id="videoInitialData" type="application/json">${JSON.stringify({ ...sample, id, coverSrc: sample.cover })}</script><a data-ep-id="1" href="/video/${id}/">第1集</a><a data-ep-id="2" href="/video/${id}/ep-2/">第2集</a>`;

test('51 switches to current catalog and authorized episode-number protocol', async () => {
    use51Database(null);
    await withMock(config => {
        const url = new URL(config.url);
        if (url.pathname.includes('/category/')) return response(config, { status: 1, data: { items: [sample, { ...sample, id: 18, title: '未成年测试条目' }], pagination: { pages: 3 } } });
        if (url.pathname === '/api/videos/17/play') return response(config, { status: 1, data: { ep_num: 2, video_url: 'https://cdn.example/17-2.m3u8' } });
        if (url.pathname === '/search/') return response(config, `<title>51短剧</title><main class="hg-list-page"><article class="hg-drama-card"><a href="/video/17/"><img data-src="https://pic.mmgbaa.cn/test.jpg"></a><h2 class="hg-drama-card__title">示例剧</h2></article></main>`);
        return response(config, detailHtml('51短剧'));
    }, async calls => appFor(hub51, async call => {
        const h = await call('home'); assert.equal(h.status, 200); assert.equal(h.data.list.length, 1); assert.equal(h.data.pagecount, 3);
        const d = await call('detail', { id: '17' }); assert.match(d.data.list[0].vod_play_url, /web:17\/2/);
        const p = await call('play', { id: 'web:17/2' }); assert.equal(p.data.url, 'https://cdn.example/17-2.m3u8');
        const old = await call('play', { id: '17/999' }); assert.equal(old.status, 400);
        const s = await call('search', { wd: '示例' }); assert.equal(s.data.list.length, 1); assert.match(s.data.list[0].vod_pic, /imgpublic.ycomesc.live/);
        assert(calls.every(c => !c.url.includes('api.51dj1.com')));
    }));
});

test('51 login uses JSON protocol and only persists returned credentials', async () => {
    let saved;
    use51Database({ getData: async () => null, push: async (key, value) => { saved = { key, value }; } });
    await withMock(config => {
        assert.equal(new URL(config.url).pathname, '/api/account/loginByPassword');
        assert.deepEqual(JSON.parse(config.data), { username: 'fixture-user', password: 'fixture-password' });
        return response(config, { status: 1, data: { token: 'fixture-token' } });
    }, async () => { await login51('fixture-user', 'fixture-password'); assert.equal(saved.value.token, 'fixture-token'); });
    use51Database(null);
});

test('banana concurrent metadata calls refresh an expired account once', async () => {
    let current = { username: 'fixture-user', access_token: 'expired', refresh_token: 'fixture-refresh', expires_at: '2000-01-01' };
    useXiangjiaoDatabase({ getData: async () => current, push: async (_key, data) => { current = data; } });
    let refreshCount = 0;
    await withMock(async config => {
        if (config.url.endsWith('/api/auth/refresh')) {
            refreshCount++;
            await new Promise(resolve => setTimeout(resolve, 5));
            return response(config, { data: { access_token: 'fixture-fresh', refresh_token: 'fixture-new-refresh', expires_at: '2099-01-01' } });
        }
        assert.equal(config.headers.Authorization, 'Bearer fixture-fresh');
        return response(config, { data: [] });
    }, async () => {
        await Promise.all([getXiangjiao('/api/categories'), getXiangjiao('/api/categories')]);
        assert.equal(refreshCount, 1); assert.equal(current.access_token, 'fixture-fresh');
    });
    useXiangjiaoDatabase(null);
});

test('Yeguo network errors retain status without exposing the request containing account tokens', async () => {
    useYeguodjDatabase({ getData: async () => ({ token: 'fixture-private-token' }) });
    await withMock(config => response(config, '', 503, { headers: { 'retry-after': '2' } }), async calls => {
        await assert.rejects(requestYeguodj('/api/home/homePage'), error => {
            assert.equal(error.statusCode, 502); assert.equal(error.upstreamStatus, 503);
            assert.equal(error.config, undefined); assert(!JSON.stringify(error).includes('fixture-private-token'));
            return true;
        });
        assert.equal(calls.length, 1);
    });
    useYeguodjDatabase(null);
});

test('Jinguo guest session is shared and playback checks actual episode membership', async () => {
    let guests = 0, plays = 0;
    await withMock(async config => {
        const path = new URL(config.url).pathname;
        if (path.endsWith('/auth/device')) { guests++; await new Promise(r => setTimeout(r, 5)); return response(config, { token: 'fixture-guest' }); }
        if (path.endsWith('/dramas')) return response(config, [sample]);
        if (path.endsWith('/episodes/e1/play')) { plays++; return response(config, { videoUrl: 'https://cdn.example/authorized.m3u8' }); }
        return response(config, { drama: sample, episodes: [{ id: 'e1', number: 1, title: '第1集' }] });
    }, async () => appFor(jinguo, async call => {
        await Promise.all([call('home'), call('home')]); assert.equal(guests, 1);
        const foreign = await call('play', { id: '17/not-in-series' }); assert.equal(foreign.data.url, ''); assert.equal(plays, 0);
        const p = await call('play', { id: '17/e1' }); assert.equal(p.status, 200); assert.match(p.data.url, /authorized/); assert.equal(plays, 1);
    }));
});

test('Jinguo reuses its locally stored guest identity across server restarts', async () => {
    let saved, writes = 0;
    const devices = [];
    const db = { getData: async () => saved, push: async (key, value) => { assert.equal(key, '/settings/jinguodj-device'); saved = value; writes++; } };
    await withMock(config => {
        if (config.url.endsWith('/auth/device')) { devices.push(JSON.parse(config.data).deviceId); return response(config, { token: 'fixture-token' }); }
        return response(config, [sample]);
    }, async () => {
        for (let i = 0; i < 2; i++) {
            const app = Fastify(); app.decorate('db', db); await app.register(jinguo.api); await app.ready();
            try { assert.equal((await app.inject({ method: 'POST', url: '/home', payload: {} })).statusCode, 200); }
            finally { await app.close(); }
        }
        assert.equal(writes, 1); assert.equal(devices[0], devices[1]); assert.match(saved, /^[a-f0-9]{32}$/);
    });
});

test('Lvguo obeys playback authorization even if detail contains a media URL', async () => {
    await withMock(config => {
        const path = new URL(config.url).pathname;
        if (path.endsWith('/age/confirm')) return response(config, { data: { token: 'fixture-age', expires_in: 3600 } });
        if (path.endsWith('/play-url')) return response(config, { error: 'vip_required' }, 403);
        return response(config, { data: { ...sample, episodes: [{ id: 3, episode_number: 1, video_url: 'https://cdn.example/must-not-use.mp4', title: '第1集' }] } });
    }, async calls => appFor(lvguo, async call => {
        const p = await call('play', { id: '17/3' }); assert.equal(p.status, 403); assert.equal(p.data.url, undefined);
        assert(calls.every(c => !/unlock|payment|purchase/.test(c.url)));
    }));
});

test('2048 rereads the requested series at play time and does not retain expiring URLs', async () => {
    let reads = 0;
    await withMock(config => response(config, { code: 200, data: { ...sample, episodes: [{ episodeNo: 1, title: '第1集', videoUrl: `https://cdn.example/17.mp4?generation=${++reads}` }] } }),
        async () => appFor(dj2048, async call => {
            const d = await call('detail', { id: '17' }); assert.match(d.data.list[0].vod_play_url, /17\/1/); assert(!d.data.list[0].vod_play_url.includes('cdn.example'));
            const p = await call('play', { id: '17/1' }); assert.match(p.data.url, /generation=2/);
            const invalid = await call('play', { id: '17/999' }); assert.equal(invalid.data.url, '');
        }));
});

test('2048 decodes XOR-obfuscated covers and serves them via cover proxy', async () => {
    assert.equal(publicCover('https://pic.biacea.cn/upload/test.png', 'https://yeguodj.com'), 'https://imgpublic.ycomesc.live/upload/test.png');
    const plainJpeg = Buffer.from('ffd8ffe000104a4649460001', 'hex');
    assert.deepEqual(decode2048Cover(plainJpeg), plainJpeg);
    const key = Buffer.from('2020-zq3-888');
    const encryptedJpeg = Buffer.from(plainJpeg);
    for (let i = 0; i < encryptedJpeg.length; i++) encryptedJpeg[i] ^= key[i % key.length];
    assert.deepEqual(decode2048Cover(encryptedJpeg), plainJpeg);

    await withMock(config => {
        if (config.url === 'https://madou.ymkizv84.work/hr-ai/images/madou/demo.jpg') {
            return response(config, encryptedJpeg);
        }
        return response(config, { code: 200, data: { items: [{ ...sample, coverUrl: 'https://madou.ymkizv84.work/hr-ai/images/madou/demo.jpg', episodeCount: 1 }], totalPages: 1 } });
    }, async () => appFor(dj2048, async (call, app) => {
        const h = await call('home');
        assert.match(h.data.list[0].vod_pic, /^http:\/\/127\.0\.0\.1:\d+\/spider\/dj2048\/3\/cover\?url=/);
        const path = new URL(h.data.list[0].vod_pic).pathname + new URL(h.data.list[0].vod_pic).search;
        const img = await app.inject({ method: 'GET', url: path });
        assert.equal(img.statusCode, 200);
        assert.equal(img.headers['content-type'], 'image/jpeg');
        assert.deepEqual(img.rawPayload, plainJpeg);
    }, true));
});

test('2048 follows the published media decoder without replacing a paid episode by a preview', () => {
    const mapped = new URL(playbackUrl2048('https://media.example/jpg/series/1.m3u8'));
    assert.equal(mapped.pathname, '/api/resource-pool/m3u8/decode/by/path');
    assert.equal(mapped.searchParams.get('path'), 'jpg/series/1.m3u8');
    assert.equal(playbackUrl2048('https://media.example/jpg/1.m3u8?signed=fixture'), 'https://media.example/jpg/1.m3u8?signed=fixture');
    assert.throws(() => playbackUrl2048('https://media.example/short-drama-preview/17.m3u8'), e => e.statusCode === 403);
});

test('inline JSON parsing respects escaped braces and never executes JavaScript', () => {
    assert.deepEqual(inlineJson('var player_aaaa={"title":"brace } and \\\"quote","nested":{"id":1}};throw Error()', 'player_aaaa'), { title: 'brace } and "quote', nested: { id: 1 } });
    assert.equal(inlineJson('player_aaaa = runCode()', 'player_aaaa'), null);
});

test('Huangguo uses official web endpoints, not the third-party parser key', async () => {
    const origins = publishedHuangguoOrigins(`const SPEED_LINES = [{url:'https://route.example/'},{url:'https://127.0.0.1/'},{url:'http://bad.example'}];`);
    assert.deepEqual(origins, ['https://huangguoai.com', 'https://route.example']);
    await withMock(config => {
        const path = new URL(config.url).pathname;
        if (path === '/') return response(config, '<title>黄果短剧</title><article class="hg-drama-card"></article>');
        if (path.includes('/category/')) return response(config, { status: 1, data: { items: [{ ...sample, cover: 'https://pic.hfdqcn.cn/17.jpg' }], pagination: { pages: 2 } } });
        if (path.endsWith('/playback')) return response(config, { status: 1, data: { ep: 2, manifest_method: 'GET', streams: { main: 'https://cdn.example/hg-2.m3u8' } } });
        return response(config, detailHtml('黄果短剧'));
    }, async calls => appFor(hg, async call => {
        const h = await call('home'); assert.equal(h.status, 200); assert.equal(h.data.list.length, 1);
        assert.match(h.data.list[0].vod_pic, /^https:\/\/imgpublic\.ycomesc\.live\//);
        const d = await call('detail', { id: '17' }); assert.match(d.data.list[0].vod_play_url, /direct:17\/2/);
        const p = await call('play', { id: 'direct:17/2' }); assert.equal(p.data.url, 'https://cdn.example/hg-2.m3u8');
        assert(calls.every(c => !c.url.includes('workers.dev') && !c.headers['X-HG-Key']));
    }));
});

test('Huangguo theater rechecks episode pages and declines unissued addresses', async () => {
    await withMock(config => {
        const path = new URL(config.url).pathname;
        return response(config, `<title>黄果短剧场</title><h1>示例剧</h1><meta name="description" content="中性说明"><a class="ep-chip" href="/video/e1">第1集</a>${path === '/video/e1' ? '<video data-hls="https://cdn.example/e1.m3u8"></video>' : ''}`);
    }, async () => appFor(hgjc, async call => {
        const d = await call('detail', { id: 'series:s1' }); assert.match(d.data.list[0].vod_play_url, /series:s1\|e1/);
        const p = await call('play', { id: 'series:s1|e1' }); assert.equal(p.data.url, 'https://cdn.example/e1.m3u8');
        const foreign = await call('play', { id: 'series:s1|foreign' }); assert.equal(foreign.data.url, '');
    }));
});

test('Xiguadj rewrites pic.hfdqcn.cn covers, proxies HLS, and keeps direct fallback', async () => {
    await withMock(config => {
        const url = new URL(config.url);
        if (url.pathname.includes('/category/')) {
            return response(config, { status: 1, data: { items: [{ ...sample, cover: 'https://pic.hfdqcn.cn/17.jpg' }, { ...sample, id: 18, title: '未成年测试条目' }], pagination: { pages: 4 } } });
        }
        if (url.pathname === '/api/videos/17/episodes/2/playback') {
            return response(config, { status: 1, data: { ep_num: 2, manifest_method: 'GET', streams: { main: 'https://cdn.example/xg-2.m3u8' }, cdn: { m3u8Enabled: true, authKey: 'x-cdn-auth', authValue: 'fixture-auth' } } });
        }
        if (url.pathname === '/xg-2.m3u8') {
            return response(config, '#EXTM3U\n#EXTINF:5,\nhttps://tp1.hfdqcn.cn/seg0.ts\n');
        }
        if (url.pathname === '/search/') {
            return response(config, `<title>西瓜短剧</title><main class="hg-list-page"><article class="hg-drama-card"><a href="/detail/17/"><img data-src="https://pic.hfdqcn.cn/17.jpg"></a><h2 class="hg-drama-card__title">示例剧</h2></article></main>`);
        }
        return response(config, detailHtml('西瓜短剧'));
    }, async () => appFor(xiguadj, async call => {
        const h = await call('home'); assert.equal(h.status, 200); assert.equal(h.data.list.length, 1); assert.equal(h.data.pagecount, 4);
        assert.equal(h.data.list[0].vod_pic, 'https://imgpublic.ycomesc.live/17.jpg');
        const d = await call('detail', { id: '17' });
        assert.equal(d.data.list[0].vod_play_from, '西瓜短剧$$$原站直连');
        assert.match(d.data.list[0].vod_play_url, /direct:17\/2/);
        const p = await call('play', { id: '17/2' }); assert.match(p.data.url, /^http:\/\/127\.0\.0\.1:\d+\/spider\/xiguadj\/3\/hls\/.+\/playlist\.m3u8$/);
        const pd = await call('play', { id: 'direct:17/2' }); assert.equal(pd.data.url, 'https://cdn.example/xg-2.m3u8'); assert.equal(pd.data.header['x-cdn-auth'], 'fixture-auth');
        const s = await call('search', { wd: '示例' }); assert.equal(s.data.list[0].vod_pic, 'https://imgpublic.ycomesc.live/17.jpg');
    }, true));
});

test('Huangguotop rewrites pic.hfdqcn.cn covers, normalizes long episode titles, and proxies HLS', async () => {
    await withMock(config => {
        const url = new URL(config.url);
        if (url.pathname.includes('/category/')) return response(config, { status: 1, data: { items: [{ ...sample, cover: 'https://pic.hfdqcn.cn/17.jpg' }], pagination: { pages: 2 } } });
        if (url.pathname === '/rank/soar/') {
            return response(config, `<div class="cdw topw"><a href="/detail/17/"><img data-src="https://pic.hfdqcn.cn/17.jpg" src="/static/web/hg-v2/placeholder-tall.png"><span class="ep">更新至6集</span><h3>示例榜单剧</h3></a></div><li class="rk"><a href="/detail/18/"><img data-src="https://pic.hfdqcn.cn/18.jpg"></a><div><h3><a href="/detail/18/">第二名剧集</a></h3><p>AI短剧 全4集</p><div class="tg"><a href="/tag/dushi/">都市</a></div></div></li><li class="rk"><a href="/detail/19/"></a><div><h3><a href="/detail/19/">未成年测试条目</a></h3></div></li>`);
        }
        if (url.pathname === '/api/videos/17') {
            return response(config, { status: 1, data: { ...sample, cover: 'https://pic.hfdqcn.cn/17.jpg', episodes: [{ ep_num: 1, title: '第1集' }, { ep_num: 2, title: '这是一个超过二十个字符的详细剧情介绍而不是简短分集标题' }] } });
        }
        if (url.pathname === '/api/videos/17/episodes/2/playback') {
            return response(config, { status: 1, data: { ep_num: 2, manifest_method: 'GET', streams: { main: 'https://cdn.example/hgtop-2.m3u8' } } });
        }
        if (url.pathname === '/hgtop-2.m3u8') {
            return response(config, '#EXTM3U\n#EXTINF:5,\nhttps://tp2.hfdqcn.cn/seg0.ts\n');
        }
        return response(config, `<ul class="list"><li class="sr" data-video-id="17"><a class="sr-p" href="/detail/17/"><img data-src="https://pic.hfdqcn.cn/17.jpg" src="/static/web/hg-v2/placeholder-tall.png"></a><h2>示例都市剧</h2><p class="sr-t">都市剧情</p></li></ul>`);
    }, async () => appFor(huangguotop, async call => {
        const h = await call('home'); assert.equal(h.status, 200); assert.equal(h.data.list[0].vod_pic, 'https://imgpublic.ycomesc.live/17.jpg');
        assert.deepEqual(h.data.class.map(x => x.type_name), ['AI短剧', 'AI漫剧', '热播榜', '飙升榜', '新剧榜', '好评榜', '完结榜']);
        const rk = await call('category', { id: 'rank:soar', page: 1 });
        assert.equal(rk.data.list.length, 2);
        assert.equal(rk.data.list[0].vod_pic, 'https://imgpublic.ycomesc.live/17.jpg');
        assert.equal(rk.data.list[1].vod_id, '18');
        const rk2 = await call('category', { id: 'rank:soar', page: 2 });
        assert.equal(rk2.data.list.length, 0);
        const d = await call('detail', { id: '17' }); assert.match(d.data.list[0].vod_play_url, /第2集\$17\/2/); assert.match(d.data.list[0].vod_play_url, /direct:17\/2/);
        const p = await call('play', { id: '17/2' }); assert.match(p.data.url, /^http:\/\/127\.0\.0\.1:\d+\/spider\/huangguotop\/3\/hls\/.+\/playlist\.m3u8$/);
        const pd = await call('play', { id: 'direct:17/2' }); assert.equal(pd.data.url, 'https://cdn.example/hgtop-2.m3u8');
        const s = await call('search', { wd: '都市' }); assert.equal(s.data.list[0].vod_pic, 'https://imgpublic.ycomesc.live/17.jpg');
    }, true));
});

test('Crdj91 rewrites pic.hfdqcn.cn covers, skips ssp ads, and proxies HLS', async () => {
    await withMock(config => {
        const url = new URL(config.url);
        if (url.pathname === '/duanju/' || url.pathname === '/search/') {
            return response(config, `<div class="pm-ssp-card"><a href="/duanju/99-ad/">广告</a></div><div class="card"><a href="/duanju/17-sample/"><img class="p-img" alt="示例短剧" data-src="https://pic.hfdqcn.cn/17.jpg" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="><span class="eps-flag">全2集</span></a></div><a href="/duanju/page/5/">5</a>`);
        }
        if (url.pathname === '/duanju/17-sample/1/') {
            return response(config, `<script id="playInitialData" type="application/json">${JSON.stringify({ id: 17, title: '示例短剧', description: '中性说明', poster: 'https://pic.hfdqcn.cn/17.jpg', eps: [{ n: 1, title: '正片' }, { n: 2, title: '第2集' }] })}</script>`);
        }
        if (url.pathname === '/api/videos/17/episodes/2/playback') {
            return response(config, { status: 1, data: { manifest_method: 'GET', streams: { main: 'https://cdn.example/91-2.m3u8' } } });
        }
        if (url.pathname === '/91-2.m3u8') {
            return response(config, '#EXTM3U\n#EXTINF:5,\nhttps://tp1.hfdqcn.cn/seg0.ts\n');
        }
        return response(config, '');
    }, async () => appFor(crdj91, async call => {
        const h = await call('home'); assert.equal(h.status, 200); assert.equal(h.data.list[0].vod_pic, 'https://imgpublic.ycomesc.live/17.jpg');
        const d = await call('detail', { id: 'duanju/17-sample' }); assert.match(d.data.list[0].vod_play_url, /direct:duanju\/17-sample\/2/);
        const p = await call('play', { id: 'duanju/17-sample/2' }); assert.match(p.data.url, /^http:\/\/127\.0\.0\.1:\d+\/spider\/crdj91\/3\/hls\/.+\/playlist\.m3u8$/);
        const pd = await call('play', { id: 'direct:duanju/17-sample/2' }); assert.equal(pd.data.url, 'https://cdn.example/91-2.m3u8');
        const s = await call('search', { wd: '示例' }); assert.equal(s.data.list[0].vod_pic, 'https://imgpublic.ycomesc.live/17.jpg');
    }, true));
});

test('Youzidj coalesces guest bootstrap, merges playback cookies, and blocks paid episodes', async () => {
    let bootstraps = 0, orders = 0;
    await withMock(async config => {
        const url = new URL(config.url);
        if (url.pathname === '/dramas/') {
            return response(config, `<article><a class="home-drama-card-link" aria-label="查看详情：示例柚子剧" href="https://youzidj.com/dramas/demo-work/"><img src="/catalogue-art/demo.webp"></a><a href="/tags/romance/">言情</a></article><a href="https://youzidj.com/dramas/page/3/">3</a>`);
        }
        if (url.pathname === '/dramas/demo-work/') {
            return response(config, `<h1>示例柚子剧</h1><meta name="description" content="中性说明"><meta property="og:image" content="https://youzidj.com/catalogue-art/demo.webp"><a href="https://youzidj.com/dramas/demo-work/season-1/episode-1/">立即观看</a><a href="https://youzidj.com/dramas/demo-work/season-1/episode-1/">01 第一集</a>`);
        }
        if (url.pathname === '/ai-face-swap/demo123/') {
            return response(config, `<h1>换脸示例</h1><meta name="description" content="中性说明"><div id="player" data-video="vid-paid" data-price="1"></div>`);
        }
        if (url.pathname === '/dramas/demo-work/season-1/episode-1/') {
            return response(config, `<h1>示例柚子剧</h1><meta name="description" content="中性说明"><div id="player" data-video="vid-free" data-price="0"></div>`);
        }
        if (url.pathname === '/api/account/bootstrap') {
            bootstraps++;
            await new Promise(r => setTimeout(r, 5));
            return response(config, { id: 'guest-1' }, 200, { headers: { 'set-cookie': ['eden_account=acc-cookie; Path=/; HttpOnly'] } });
        }
        if (url.pathname === '/api/playback/vid-free') {
            assert.match(config.headers.Cookie || '', /eden_account=acc-cookie/);
            return response(config, { url: '/media/vid-free/v1/master.m3u8' }, 200, { headers: { 'set-cookie': ['eden_play_vid-free=play-cookie; Path=/'] } });
        }
        if (url.pathname === '/api/orders') { orders++; }
        return response(config, '');
    }, async () => appFor(youzidj, async call => {
        const h = await call('home'); assert.equal(h.status, 200); assert.equal(h.data.list[0].vod_id, 'dramas/demo-work'); assert.equal(h.data.pagecount, 3);
        const d = await call('detail', { id: 'dramas/demo-work' }); assert.equal(d.data.list[0].vod_play_url, '01 第一集$dramas/demo-work/season-1/episode-1');
        const [p1, p2] = await Promise.all([
            call('play', { id: 'dramas/demo-work/season-1/episode-1' }),
            call('play', { id: 'dramas/demo-work/season-1/episode-1' }),
        ]);
        assert.equal(bootstraps, 1);
        assert.equal(p1.data.url, 'https://youzidj.com/media/vid-free/v1/master.m3u8');
        assert.match(p2.data.header.Cookie, /eden_account=acc-cookie/);
        assert.match(p2.data.header.Cookie, /eden_play_vid-free=play-cookie/);
        const paid = await call('play', { id: 'ai-face-swap/demo123' });
        assert.equal(paid.status, 403); assert.equal(orders, 0);
    }));
});

test('all 14 video sources and settings register without network access', async () => {
    const app = Fastify();
    app.decorate('db', { getData: async () => null, push: async () => {} });
    app.config = {};
    await app.register(router); await app.ready();
    try {
        const r = await app.inject({ method: 'GET', url: '/config' }); const data = r.json();
        assert.equal(data.video.sites.length, 15);
        assert(data.video.sites.some(x => x.key === 'nodejs_xiangjiao'));
        for (const key of ['nodejs_xiguadj', 'nodejs_huangguotop', 'nodejs_crdj91', 'nodejs_youzidj']) {
            assert(data.video.sites.some(x => x.key === key), `missing ${key}`);
        }
        assert(!data.video.sites.some(x => x.key === 'nodejs_kuangbiaodj' || x.key === 'nodejs_yeshedj'));
        assert(!JSON.stringify(data).includes('乱伦伊甸园'));
    } finally { await app.close(); }
});

test('settings enforces X-Config-Token on all 5 account status endpoints', async () => {
    const app = Fastify();
    app.decorate('db', { getData: async () => null, push: async () => {} });
    app.config = {};
    await app.register(router); await app.ready();
    try {
        const page = await app.inject({ method: 'GET', url: '/spider/baseset/3/website' });
        assert.equal(page.statusCode, 200);
        const secret = JSON.parse(page.body.match(/const secret=("[^"]+");/)?.[1] || '""');
        assert.match(secret, /^[a-f0-9]{64}$/);
        for (const path of ['/website/api/status', '/website/api/51/status', '/website/api/xj/status', '/website/api/yg/status', '/website/api/jd/status']) {
            const unauth = await app.inject({ method: 'GET', url: `/spider/baseset/3${path}` });
            assert.equal(unauth.statusCode, 403, `expected 403 for ${path}`);
            const auth = await app.inject({ method: 'GET', url: `/spider/baseset/3${path}`, headers: { 'X-Config-Token': secret } });
            assert.equal(auth.statusCode, 200, `expected 200 for ${path}`);
            assert.equal(auth.json().loggedIn, false);
        }
    } finally { await app.close(); }
});
