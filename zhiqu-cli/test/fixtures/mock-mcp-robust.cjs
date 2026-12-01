#!/usr/bin/env node
'use strict';
const fs = require('fs');
const readline = require('readline');
if (process.env.START_FILE) fs.appendFileSync(process.env.START_FILE, `${process.pid}\n`);
const tools = JSON.parse(process.env.MOCK_TOOLS || '[{"name":"echo","inputSchema":{"type":"object","properties":{}}}]');
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} } } });
  } else if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools } });
  } else if (msg.method === 'tools/call') {
    const name = msg.params.name;
    if (name === 'crash') { process.exit(17); return; }
    if (name === 'flood') {
      process.stdout.write('x'.repeat(1_100_000));
      setTimeout(() => process.exit(0), 500);
      return;
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `${name}:${process.pid}` }] } });
  } else if (msg.id != null) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no such method' } });
  }
});
