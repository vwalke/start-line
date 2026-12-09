/** GET /api/logs/data?race&file&h: one boat's payload for one race, private to the browser (see functions/_logs.ts). */
import { handleData, methodNotAllowed, type LogsCtx } from '../../_logs';

export const onRequestGet = (ctx: LogsCtx): Promise<Response> => handleData(ctx);

export const onRequest = (): Response => methodNotAllowed('GET');
