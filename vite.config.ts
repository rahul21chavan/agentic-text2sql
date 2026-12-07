import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { defineConfig, type Plugin } from 'vite';
import { handleLlm } from './src/server/llmProxy.ts';

/**
 * Serves /api/llm during `npm run dev` with the same handler that runs as a
 * Vercel Function in production, so local and deployed behaviour match.
 */
function devApi(): Plugin {
  return {
    name: 'dev-api-llm',
    configureServer(server) {
      server.middlewares.use('/api/llm', async (req: IncomingMessage, res: ServerResponse) => {
        const controller = new AbortController();
        res.on('close', () => controller.abort());
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
        const request = new Request(`http://localhost${req.url ?? ''}`, {
          method: req.method,
          headers,
          body: req.method === 'POST' ? (Readable.toWeb(req) as ReadableStream) : undefined,
          signal: controller.signal,
          duplex: 'half',
        } as RequestInit);
        const response = await handleLlm(request);
        res.statusCode = response.status;
        response.headers.forEach((value, key) => res.setHeader(key, value));
        res.end(await response.text());
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), devApi()],
  build: { target: 'es2022' },
});
