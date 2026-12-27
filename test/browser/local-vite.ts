import type { FullConfig } from '@playwright/test';
import { createServer } from 'vite';

/** Use the same strict loopback endpoint as the CLI server, with explicit teardown. */
export default async function startVite(config: FullConfig) {
  const endpoint = new URL(config.projects[0]!.use.baseURL!);
  const server = await createServer({
    server: { host: endpoint.hostname, port: Number(endpoint.port), strictPort: true },
  });
  try {
    await server.listen();
    return () => server.close();
  } catch (error) {
    await server.close();
    throw error;
  }
}
