#!/usr/bin/env node
'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
if (process.env.FAKE_RG_LOG) fs.appendFileSync(process.env.FAKE_RG_LOG, `${JSON.stringify(args)}\n`);
if (process.env.FAKE_RG_MODE === 'fail') {
  process.stderr.write('fake rg failed\n');
  process.exit(2);
}
const dash = args.indexOf('--');
const query = args[dash + 1];
const files = args.slice(dash + 2);
if (process.env.FAKE_RG_MODE === 'bytes') {
  process.stdout.write(`${JSON.stringify({ type: 'match', data: { path: { text: files[0] }, lines: { bytes: 'eA==' }, line_number: 1 } })}\n`);
  process.exit(0);
}
const insensitive = args.includes('--ignore-case');
const needle = insensitive ? query.toLowerCase() : query;
const counted = args.includes('--count');
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const line = insensitive ? lines[i].toLowerCase() : lines[i];
    if (line.includes(needle)) hits.push({ lineNo: i + 1, line: lines[i] });
  }
  if (counted) {
    if (hits.length) process.stdout.write(`${file}\0${hits.length}\n`);
    continue;
  }
  for (const hit of hits.slice(0, 81)) {
    process.stdout.write(`${JSON.stringify({ type: 'match', data: { path: { text: file }, lines: { text: hit.line }, line_number: hit.lineNo } })}\n`);
  }
}
