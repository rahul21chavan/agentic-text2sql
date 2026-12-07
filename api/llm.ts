import { handleLlm } from '../src/server/llmProxy.js';

/** Vercel Function (Node.js runtime, Web-standard handler). */
export function POST(request: Request): Promise<Response> {
  return handleLlm(request);
}
