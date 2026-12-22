import axios from 'axios';
import { randomUUID } from 'crypto';

const PLAYLIST_LIFETIME = 15 * 60 * 1000;

export async function fetchMedia(url, options) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await axios.get(url, options);
        } catch (error) {
            const status = error.response?.status;
            const temporary = status === 408 || status >= 500 ||
                ['ECONNABORTED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(error.code);
            if (attempt > 0 || !temporary || error.response?.headers?.['retry-after']) throw error;
            error.response?.data?.destroy?.();
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
    }
}

async function loadPlaylist(url, base, headers, options, depth = 0) {
    const { stripWatermarkTag, resolveMaster } = options;
    const response = await fetchMedia(url, {
        headers: { ...headers, Accept: 'application/vnd.apple.mpegurl, */*' },
        responseType: 'text', timeout: 8000, maxContentLength: 2 * 1024 * 1024,
    });
    const manifest = String(response.data).trimStart();
    if (!manifest.startsWith('#EXTM3U')) throw new Error('源站返回了无效的播放清单');
    const manifestUrl = response.request?.res?.responseUrl || url;
    if (manifest.includes('#EXT-X-STREAM-INF:') && resolveMaster) {
        if (depth >= 3) throw new Error('播放清单嵌套层数过多');
        const rows = manifest.split(/\r?\n/).map(line => line.trim());
        const variants = [];
        for (let i = 0; i < rows.length - 1; i++) {
            if (!rows[i].startsWith('#EXT-X-STREAM-INF:') || !rows[i + 1] || rows[i + 1].startsWith('#')) continue;
            // Do not discard an independently declared audio track when selecting a variant.
            if (/(?:[:,])AUDIO=/.test(rows[i])) return { redirect: manifestUrl };
            const variant = new URL(rows[i + 1], manifestUrl);
            if (!['https:', 'http:'].includes(variant.protocol)) continue;
            variants.push({ url: variant.href, avc: /avc1/i.test(rows[i]), bandwidth: Number(rows[i].match(/(?:[:,])BANDWIDTH=(\d+)/)?.[1]) || 0 });
        }
        variants.sort((a, b) => Number(b.avc) - Number(a.avc) || b.bandwidth - a.bandwidth);
        if (!variants.length) throw new Error('播放清单没有有效的视频线路');
        return loadPlaylist(variants[0].url, base, headers, options, depth + 1);
    }
    if (!manifest.includes('#EXTINF:') || manifest.includes('#EXT-X-STREAM-INF:')) return { redirect: manifestUrl };
    const keyUrls = new Map();
    const segments = [];
    const lines = manifest.split(/\r?\n/).filter((line) => !stripWatermarkTag || !line.trimStart().startsWith('#EXT-X-WJ-T:')).map((line) => {
        const entry = line.trim();
        if (!entry) return line;
        if (!entry.startsWith('#')) {
            const segment = new URL(entry, manifestUrl);
            if (options.proxySegments === false || segment.protocol !== 'https:' || !segment.pathname.toLowerCase().endsWith('.ts')) return segment.href;
            const index = segments.push(segment.href) - 1;
            return `${base}/segment/${index}.ts`;
        }
        return entry.replace(/([:,])URI="([^"]+)"/g, (_match, separator, raw) => {
            const resolved = new URL(raw, manifestUrl);
            if (!entry.startsWith('#EXT-X-KEY:') || !/(?:[:,])METHOD=AES-128(?:,|$)/.test(entry) ||
                !['https:', 'data:'].includes(resolved.protocol)) return `${separator}URI="${resolved.href}"`;
            if (!keyUrls.has(resolved.href)) keyUrls.set(resolved.href, keyUrls.size);
            return `${separator}URI="${base}/key/${keyUrls.get(resolved.href)}"`;
        });
    });
    if (lines.includes('#EXT-X-ENDLIST') && !lines.some((line) => line.startsWith('#EXT-X-PLAYLIST-TYPE:'))) {
        lines.splice(1, 0, '#EXT-X-PLAYLIST-TYPE:VOD');
    }

    const keys = await Promise.all(Array.from(keyUrls.keys(), async (keyUrl) => {
        if (keyUrl.startsWith('data:')) {
            const encoded = keyUrl.match(/^data:[^,]*;base64,([A-Za-z0-9+/=]+)$/)?.[1];
            const key = encoded ? Buffer.from(encoded, 'base64') : null;
            if (key?.length !== 16) throw new Error('源站返回了无效的内嵌播放密钥');
            return key;
        }
        const response = await fetchMedia(keyUrl, {
            headers, responseType: 'arraybuffer', timeout: 8000, maxContentLength: 64 * 1024,
        });
        if (response.data.length !== 16) throw new Error('源站返回了无效的播放密钥');
        return Buffer.from(response.data);
    }));
    return { body: lines.join('\n'), keys, segments };
}

async function streamSegment(request, reply, url, headers, refresh) {
    const range = request.headers.range;
    let response;
    try {
        const options = {
            headers: { ...headers, 'Accept-Encoding': 'identity', ...(range ? { Range: range } : {}) },
            responseType: 'stream', timeout: 10000,
            validateStatus: (status) => status === 200 || status === 206 || status === 416,
        };
        try { response = await fetchMedia(url, options); }
        catch (error) {
            if (!refresh || ![401, 403, 410].includes(error.response?.status)) throw error;
            error.response?.data?.destroy?.();
            response = await fetchMedia(await refresh(), options);
        }
    } catch (error) {
        error.response?.data?.destroy?.();
        request.log.warn({ upstreamStatus: error.response?.status, networkCode: error.code }, '视频分片请求失败');
        return reply.code(502).send();
    }
    reply.code(response.status).header('Cache-Control', 'no-store')
        .header('Access-Control-Allow-Origin', '*')
        .header('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range');
    for (const header of ['accept-ranges', 'content-length', 'content-range']) {
        if (response.headers[header] !== undefined) reply.header(header, response.headers[header]);
    }
    return reply.type('video/mp2t').send(response.data);
}

export function registerHlsProxy(fastify, headers) {
    const playlists = new Map();
    fastify.get('/hls/:id/playlist.m3u8', async (request, reply) => {
        const entry = playlists.get(request.params.id);
        if (!entry || entry.expiresAt <= Date.now()) return reply.code(404).send();
        entry.expiresAt = Date.now() + entry.lifetime;
        if (!entry.media) {
            try {
                entry.pending ??= entry.load().finally(() => { entry.pending = null; });
                entry.media = await entry.pending;
            } catch (error) {
                request.log.warn({ upstreamStatus: error.response?.status, networkCode: error.code }, '本机播放清单加载失败');
                return reply.code(502).send();
            }
        }
        if (entry.media.redirect) return reply.redirect(302, entry.media.redirect);
        return reply.header('Cache-Control', 'no-store')
            .header('Access-Control-Allow-Origin', '*')
            .type('application/vnd.apple.mpegurl').send(entry.media.body);
    });
    fastify.get('/hls/:id/key/:index', (request, reply) => {
        const entry = playlists.get(request.params.id);
        const index = Number(request.params.index);
        const key = Number.isInteger(index) && entry?.media?.keys?.[index];
        if (!key || entry.expiresAt <= Date.now()) {
            return reply.code(404).send();
        }
        entry.expiresAt = Date.now() + entry.lifetime;
        return reply.header('Cache-Control', 'no-store')
            .header('Access-Control-Allow-Origin', '*')
            .type('application/octet-stream').send(key);
    });
    fastify.get('/hls/:id/segment/:index.ts', (request, reply) => {
        const entry = playlists.get(request.params.id);
        const index = Number(request.params.index);
        const url = Number.isInteger(index) && entry?.media?.segments?.[index];
        if (!url || entry.expiresAt <= Date.now()) return reply.code(404).send();
        entry.expiresAt = Date.now() + entry.lifetime;
        return streamSegment(request, reply, url, entry.headers || headers, entry.refresh ? async () => {
            const before = entry.media;
            // Another failed segment may already have refreshed this manifest.
            if (before.segments[index] !== url) return before.segments[index];
            entry.refreshPending ??= (async () => {
                const fresh = await entry.refresh();
                const keyTags = media => media.body?.split(/\r?\n/).filter(line => line.startsWith('#EXT-X-KEY:')).join('\n');
                const sequence = media => media.body?.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1] || '0';
                if (!fresh.body || fresh.keys.length !== before.keys.length ||
                    !fresh.keys.every((key, i) => key.equals(before.keys[i])) || keyTags(fresh) !== keyTags(before) ||
                    sequence(fresh) !== sequence(before) || fresh.segments.length !== before.segments.length ||
                    !fresh.segments.every((value, i) => new URL(value).pathname === new URL(before.segments[i]).pathname)) {
                    throw new Error('播放清单内容已变化，请重新选择该集');
                }
                entry.media = fresh;
            })().finally(() => { entry.refreshPending = null; });
            await entry.refreshPending;
            return entry.media.segments[index];
        } : undefined);
    });
    return async (url, request, options = {}) => {
        const port = request.server.address?.()?.port || request.server.server.address()?.port ||
            request.raw.socket.localPort;
        if (!port) return url;

        const id = randomUUID();
        const base = `http://127.0.0.1:${port}${request.server.prefix}/hls/${id}`;
        const entryHeaders = options.headers ? { ...headers, ...options.headers } : headers;
        const entry = { headers: entryHeaders, load: () => loadPlaylist(url, base, entryHeaders, options) };
        if (options.refreshUrl) {
            entry.refresh = async () => loadPlaylist(await options.refreshUrl(), base, entryHeaders, options);
            entry.load = async () => {
                try { return await loadPlaylist(url, base, headers, options); }
                catch (error) {
                    if (error.response?.headers?.['retry-after']) throw error;
                    return entry.refresh();
                }
            };
        } else {
            entry.media = await entry.load();
            if (entry.media.redirect) return entry.media.redirect;
        }
        const now = Date.now();
        for (const [entryId, cached] of playlists) {
            if (cached.expiresAt <= now) playlists.delete(entryId);
        }
        if (playlists.size >= 100) playlists.delete(playlists.keys().next().value);
        entry.lifetime = Math.max(60 * 1000, Math.min(Number(options.playlistLifetime) || PLAYLIST_LIFETIME, 4 * 60 * 60 * 1000));
        entry.expiresAt = now + entry.lifetime;
        playlists.set(id, entry);
        return `${base}/playlist.m3u8`;
    };
}
