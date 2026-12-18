#!/usr/bin/env node
/**
 * Zero-dependency static server for the local-only spin lab.
 * It binds to 127.0.0.1 and exposes only the lab page, its two ES modules and
 * the injectable agent bundle. No remote origin is proxied or embedded.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const publicDir = path.join(here, 'public');

const FILES = {
  '/': path.join(publicDir, 'index.html'),
  '/index.html': path.join(publicDir, 'index.html'),
  '/app.js': path.join(publicDir, 'app.js'),
  '/engine.js': path.join(here, 'engine.js'),
  '/planner.js': path.join(here, 'planner.js'),
  '/dist/spin-lab-agent.js': path.join(root, 'dist', 'spin-lab-agent.js'),
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

export function createLabServer() {
  return http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/health') {
      res.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, localOnly: true }));
      return;
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    const file = FILES[pathname];
    if (!file) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    fs.readFile(file, (error, body) => {
      if (error) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(`missing ${pathname}`);
        return;
      }
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      });
      res.end(body);
    });
  });
}

export function startLabServer({ port = Number(process.env.LAB_PORT || 7810), open = false } = {}) {
  const server = createLabServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      const url = `http://127.0.0.1:${address.port}`;
      if (open) {
        const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
        exec(`${command} ${url}`, () => {});
      }
      resolve({ server, url, port: address.port });
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const portArg = args.indexOf('--port');
  const port = portArg >= 0 ? Number(args[portArg + 1]) : Number(process.env.LAB_PORT || 7810);
  const open = !args.includes('--no-open') && !process.env.LAB_NO_OPEN;
  startLabServer({ port, open }).then(({ url }) => {
    console.log(`spin lab: ${url}  (local-only; ctrl-c to stop)`);
  }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
