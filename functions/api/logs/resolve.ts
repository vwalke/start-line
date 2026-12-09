/** POST /api/logs/resolve {races:[{gunMs, lat, lon}]}: the day and start each race would join (see functions/_logs.ts). */
import { handleResolve, methodNotAllowed, type LogsCtx } from '../../_logs';

export const onRequestPost = (ctx: LogsCtx): Promise<Response> => handleResolve(ctx);

export const onRequest = (): Response => methodNotAllowed('POST');
