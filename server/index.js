// Starts the Securinets AI API (and serves the React build when STATIC_DIR is set).
import { createServer } from 'node:http';
import { config, checkConfig } from './config.js';
import { handle } from './app.js';

for (const p of checkConfig()) console.warn(`[config] ${p}`);
if (config.production && checkConfig().length) {
  console.error('[config] refusing to start in production with the problems above.');
  process.exit(1);
}

const server = createServer(handle);
server.requestTimeout = 120_000; // a long answer still finishes; a stuck client doesn't hold a socket
server.headersTimeout = 15_000;
server.keepAliveTimeout = 10_000;

server.listen(config.port, config.host, () => {
  console.log(`[api] listening on http://${config.host}:${config.port}`);
  console.log(`[api] sign-in: ${config.authMode === 'local' ? `test accounts (${config.accountsFile})` : `CTFd ${config.ctfd.url || '(not set)'}`} | model: ${config.llm.mode} | keys: ${config.llm.keys.length} | quota: ${config.quota} | db: ${config.dbPath}`);
});

const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
