/**
 * Starts the Bun LAN WebSocket signaling server (port 3001) and Vite dev server (port 5173)
 * simultaneously on 0.0.0.0 so a second device on the same Wi-Fi can join in 1 second.
 */
const serverProc = Bun.spawn(['bun', 'run', 'server/index.ts'], {
  stdout: 'inherit',
  stderr: 'inherit',
});

const clientProc = Bun.spawn(['bunx', 'vite', '--host', '0.0.0.0', '--port', '5173'], {
  stdout: 'inherit',
  stderr: 'inherit',
});

const shutdown = () => {
  serverProc.kill();
  clientProc.kill();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await Promise.race([serverProc.exited, clientProc.exited]);
shutdown();

export {};
