/** GET /api/logs/mine: the signed-in sailor's own boat logs, newest first (see functions/_logs.ts). */
import { handleMine, methodNotAllowed, type LogsCtx } from '../../_logs';

export const onRequestGet = (ctx: LogsCtx): Promise<Response> => handleMine(ctx);

export const onRequest = (): Response => methodNotAllowed('GET');
