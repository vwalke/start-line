/** GET /api/logs/day/<id>: a day, its races and each race's boats (see functions/_logs.ts). */
import { handleDay, methodNotAllowed, type LogsCtx } from '../../../_logs';

export const onRequestGet = (ctx: LogsCtx): Promise<Response> => handleDay(ctx);

export const onRequest = (): Response => methodNotAllowed('GET');
