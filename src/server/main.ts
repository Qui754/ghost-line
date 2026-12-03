import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { createCore } from './core.js';
import type { Core } from './core.js';
import { StartupError, resolveDataFilePath } from './data-file-io.js';
import { loadManagerConfig } from './manager.js';
import { createRouter } from './router.js';

/** Port used when `PORT` is not set (Requirement 9.2). */
const DEFAULT_PORT = 3000;

/** Address the server listens on, so other devices on the LAN can connect (Requirement 9.1). */
const LISTEN_HOST = '0.0.0.0';

/**
 * Reads the port from `PORT`. An unset or empty variable gives 3000.
 * Anything other than an integer from 0 to 65535 is an error (port 0 asks the
 * OS for a free port).
 */
function parsePort(raw: string | undefined): { ok: true; port: number } | { ok: false; error: string } {
  if (raw === undefined || raw.trim() === '') return { ok: true, port: DEFAULT_PORT };
  const text = raw.trim();
  const port = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return { ok: false, error: `Invalid PORT "${raw}": it must be an integer from 0 to 65535.` };
  }
  return { ok: true, port };
}

/** Every non-loopback IPv4 address of this host (Requirement 9.3). */
function lanAddresses(): string[] {
  const found: string[] = [];
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      // Node 18.0 to 18.3 reported the family as the number 4.
      const isIpv4 = address.family === 'IPv4' || (address.family as unknown) === 4;
      if (isIpv4 && !address.internal && !found.includes(address.address)) {
        found.push(address.address);
      }
    }
  }
  return found;
}

/** Waits for the server to start listening; rejects with the listen error otherwise. */
function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once('error', onError);
    server.listen(port, LISTEN_HOST, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

async function main(): Promise<void> {
  const portResult = parsePort(process.env['PORT']);
  if (!portResult.ok) {
    console.error(`Error: ${portResult.error}`);
    process.exit(1);
  }

  // The Manager is read and validated first, so an invalid value exits before the Data_File is opened.
  const managerResult = loadManagerConfig(process.env);
  if (!managerResult.ok) {
    console.error(`Error: ${managerResult.error}`);
    process.exit(1);
  }
  const manager = managerResult.manager;
  console.log(
    manager === null
      ? 'No Manager configured, ASSIGN is disabled'
      : `Manager: ${manager.handle}`,
  );

  const dataFilePath = resolveDataFilePath(process.env);

  let core: Core;
  try {
    core = await createCore({ dataFilePath, manager });
  } catch (error) {
    if (error instanceof StartupError) {
      console.error(
        `Error: cannot start. Data file "${dataFilePath}" line ${error.lineNumber} is malformed: ${error.reason}`,
      );
      console.error('The data file was not changed. Fix or remove that line and start again.');
    } else {
      console.error(`Error: cannot start. ${error instanceof Error ? error.message : String(error)}`);
    }
    process.exit(1);
  }

  const server = createServer(createRouter(core));

  try {
    await listen(server, portResult.port);
  } catch (error) {
    core.hub.close();
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.error(`Error: port ${portResult.port} is already in use. Stop the other program or set PORT to a free port.`);
    } else {
      console.error(
        `Error: cannot listen on port ${portResult.port}. ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    process.exit(1);
  }

  const port = (server.address() as AddressInfo).port;
  console.log(`Ghost Line is running. Data file: ${dataFilePath}`);
  console.log(`  http://localhost:${port}`);
  const addresses = lanAddresses();
  if (addresses.length === 0) {
    console.log('  No non-loopback IPv4 address found; only this computer can connect.');
  }
  for (const address of addresses) {
    console.log(`  http://${address}:${port}`);
  }

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down.`);
    // End the SSE streams first, otherwise server.close() waits for them forever.
    core.hub.close();
    server.close((error) => {
      if (error !== undefined) {
        console.error(`Error while closing the server: ${error.message}`);
        process.exit(1);
      }
      process.exit(0);
    });
    server.closeIdleConnections();
    // Give in-flight requests a moment, then drop whatever is left.
    setTimeout(() => server.closeAllConnections(), 2000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
