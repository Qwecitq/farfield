import type { IncomingMessage, ServerResponse } from 'node:http'

export function handleMetricsRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean>
