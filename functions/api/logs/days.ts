/** GET /api/logs/days[?q&before]: recent boat-log days, newest first (see functions/_logs.ts). */
import { handleDays, methodNotAllowed, type LogsCtx } from '../../_logs';

export const onRequestGet = (ctx: LogsCtx): Promise<Response> => handleDays(ctx);

export const onRequest = (): Response => methodNotAllowed('GET');
