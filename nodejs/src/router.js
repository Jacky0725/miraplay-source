import chengguodj from './spider/video/chengguodj.js';
import settings from './spider/video/settings.js';
import hub51 from './spider/video/hub51.js';
import xiangjiao from './spider/video/xiangjiao.js';
import yeguodj from './spider/video/yeguodj.js';
import javday from './spider/video/javday.js';
import huangguodj from './spider/video/huangguodj.js';
import huangguojc from './spider/video/huangguojc.js';
import jinguodj from './spider/video/jinguodj.js';
import kuangbiaodj from './spider/video/kuangbiaodj.js';
import lvguodj from './spider/video/lvguodj.js';
import yeshedj from './spider/video/yeshedj.js';
import dj2048 from './spider/video/dj2048.js';
import xiguadj from './spider/video/xiguadj.js';
import huangguotop from './spider/video/huangguotop.js';
import crdj91 from './spider/video/crdj91.js';
import youzidj from './spider/video/youzidj.js';

// Add each future video source here so it appears beside 配置中心 in MiraPlay.
const spiders = [settings, chengguodj, hub51, xiangjiao, yeguodj, javday,
    huangguodj, huangguojc, jinguodj, kuangbiaodj, lvguodj, yeshedj, dj2048,
    xiguadj, huangguotop, crdj91, youzidj];
const spiderPrefix = '/spider';

/**
 * A function to initialize the router.
 *
 * @param {Object} fastify - The Fastify instance
 * @return {Promise<void>} - A Promise that resolves when the router is initialized
 */
export default async function router(fastify) {
    // register all spider router
    spiders.forEach((spider) => {
        const path = spiderPrefix + '/' + spider.meta.key + '/' + spider.meta.type;
        fastify.register(spider.api, { prefix: path });
        console.log('Register spider: ' + path);
    });
    /**
     * @api {get} /check 检查
     */
    fastify.register(
        /**
         *
         * @param {import('fastify').FastifyInstance} fastify
         */
        async (fastify) => {
            fastify.get(
                '/check',
                /**
                 * check api alive or not
                 * @param {import('fastify').FastifyRequest} _request
                 * @param {import('fastify').FastifyReply} reply
                 */
                async function (_request, reply) {
                    reply.send({ run: !fastify.stop });
                }
            );
            fastify.get(
                '/config',
                /**
                 * get catopen format config
                 * @param {import('fastify').FastifyRequest} _request
                 * @param {import('fastify').FastifyReply} reply
                 */
                async function (_request, reply) {
                    const config = {
                        video: {
                            sites: [],
                        },
                        read: {
                            sites: [],
                        },
                        comic: {
                            sites: [],
                        },
                        music: {
                            sites: [],
                        },
                        pan: {
                            sites: [],
                        },
                        color: fastify.config.color || [],
                    };
                    spiders.forEach((spider) => {
                        let meta = Object.assign({}, spider.meta);
                        meta.api = spiderPrefix + '/' + meta.key + '/' + meta.type;
                        meta.key = 'nodejs_' + meta.key;
                        const stype = spider.meta.type;
                        if (stype < 10) {
                            config.video.sites.push(meta);
                        } else if (stype >= 10 && stype < 20) {
                            config.read.sites.push(meta);
                        } else if (stype >= 20 && stype < 30) {
                            config.comic.sites.push(meta);
                        } else if (stype >= 30 && stype < 40) {
                            config.music.sites.push(meta);
                        } else if (stype >= 40 && stype < 50) {
                            config.pan.sites.push(meta);
                        }
                    });
                    reply.send(config);
                }
            );
        }
    );
}
