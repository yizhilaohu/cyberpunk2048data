/**
 * 远程接入点的各种上限，放在一处。
 * 新建身份的限频（每个 IP 每小时、每天几个，全站每天几个）不在这里：在数据库的配置那一行（app_private.agent_config），
 * 由数据库一次数清、占名额，改数值不用重新部署。
 */

/** 请求体最多多少字节（一条评论正文最多 2000 字，远小于这个数）。 */
export const MAX_BODY_BYTES = 64 * 1024;
/** 网址里的查询串最多多长。 */
export const MAX_QUERY_CHARS = 4096;
/** 一次返回最多多少个字符：见 catalog.ts 的 MAX_RESULT_CHARS（两张脸共用）。读的工具一次最多回多少条，沿用各工具自己的上限。 */
export { MAX_RESULT_CHARS } from '../catalog.ts';
