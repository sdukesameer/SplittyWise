// Loads a module from src/domain/ in plain Node, through Vite's own
// TypeScript handling, so the cross-checks run the code the app ships.
import { createServer } from 'vite';

export async function loadDomain(name) {
  const server = await createServer({
    configFile: false, logLevel: 'error', server: { middlewareMode: true, watch: null }, appType: 'custom',
  });
  try {
    return await server.ssrLoadModule(`/src/domain/${name}.ts`);
  } finally {
    await server.close();
  }
}
