/** DELETE /api/logs/file/<id>: the owner removes their log (see functions/_logs.ts). */
import { handleDeleteFile, methodNotAllowed, type LogsCtx } from '../../../_logs';

export const onRequestDelete = (ctx: LogsCtx): Promise<Response> => handleDeleteFile(ctx);

export const onRequest = (): Response => methodNotAllowed('DELETE');
