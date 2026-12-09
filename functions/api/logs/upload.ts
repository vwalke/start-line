/**
 * POST /api/logs/upload: one race of a boat's log (see functions/_logs.ts). A static path, so Pages
 * serves it before the catch-all functions/api/[[path]].ts proxy, as functions/api/vkx/* are.
 */
import { edgeCache } from '../../_vkx';
import { handleUpload, methodNotAllowed, type LogsCtx } from '../../_logs';

export const onRequestPost = (ctx: LogsCtx): Promise<Response> => handleUpload(ctx, { cache: edgeCache() });

export const onRequest = (): Response => methodNotAllowed('POST');
