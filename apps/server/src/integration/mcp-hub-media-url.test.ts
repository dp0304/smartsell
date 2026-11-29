import assert from 'node:assert/strict';
import test from 'node:test';
import { Problem, type Data } from '@smartsell/contracts';
import type { McpInvocation } from '../extensions/mcp.js';
import { parseToolArgs, toolInputSchema } from '../modules/posting/schemas.js';
import { createHubTools, HUB_TOOLS } from './mcp-hub-tools.js';

/**
 * E52: media_upload {url} is a relay form. The hub never fetches links (it sits on the owner's tailnet, so that would be SSRF);
 * a client that reaches the hub directly gets RELAY_REQUIRED saying so, and the rule is in the tool description as well,
 * because WorkBuddy drops the server instructions (E48).
 */

const tool = HUB_TOOLS.find(item => item.name === 'media_upload')!;
const unused = () => { throw new Error('not used'); };

async function dispatch(args: Data, directUpload?: (principal: unknown, input: Data) => Promise<Data>) {
  const tools = createHubTools({ operation: unused, read: unused, origin: 'https://hub.tail1234.ts.net/', ...(directUpload && { directUpload }) });
  const body = parseToolArgs('media_upload', args) as Data;
  return tools.dispatch({ principal: {}, tool, input: { body, params: {}, query: {} } } as unknown as McpInvocation);
}

test('the media_upload schema has url (http or https only) and never with path or the direct form', () => {
  const schema = toolInputSchema('media_upload') as { properties: Record<string, { description?: string; pattern?: string }> };
  assert.match(schema.properties.url.description!, /relay downloads it on THIS computer/);
  assert.match(schema.properties.url.description!, /never fetches links/);
  assert.ok(Buffer.byteLength(JSON.stringify(schema)) < 4096);
  assert.equal((parseToolArgs('media_upload', { url: 'https://cdn.example.com/a.mp4' }) as Data).url, 'https://cdn.example.com/a.mp4');
  const issues = (args: Data) => {
    try { parseToolArgs('media_upload', args); return []; }
    catch (error) { return ((error as Problem).details as { issues: { path: string }[] }).issues.map(issue => issue.path); }
  };
  assert.deepEqual(issues({ url: 'ftp://example.com/a.mp4' }), ['url']);
  assert.deepEqual(issues({ url: 'https://example.com/a.mp4', path: '/tmp/a.mp4' }), ['url']);
  assert.deepEqual(issues({ url: 'https://example.com/a.mp4', sha256: 'a'.repeat(64) }), ['sha256']);
  assert.deepEqual(issues({ url: 'https://example.com/a.mp4', filename: 'a.mp4', bytes: 1 }), ['filename', 'bytes']);
});

test('a direct client sending url gets RELAY_REQUIRED: the hub never downloads it; download it yourself or use the relay', async () => {
  let direct = 0;
  await assert.rejects(dispatch({ url: 'http://10.0.0.5/admin.mp4' }, async () => { direct++; return {}; }), (error: Problem) => {
    assert.equal(error.code, 'RELAY_REQUIRED');
    assert.match(error.message, /the hub never downloads links \(url needs the SmartSell relay on this computer\)/);
    assert.match(error.message, /curl -fL -o <file> <url>/);
    assert.match(error.message, /\{filename, bytes, sha256\}/);
    const details = error.details as { owner_message: string; install: Record<string, string> };
    assert.match(details.owner_message, /中樞不會自己下載連結/);
    assert.match(details.install.codex, /^codex mcp add smartsell -- node ~\/\.smartsell\/relay\.mjs --hub https:\/\/hub\.tail1234\.ts\.net --token-file/);
    return true;
  });
  assert.equal(direct, 0, 'the direct-upload host is never asked to fetch anything');
  // The path form keeps its own message.
  await assert.rejects(dispatch({ path: '/Users/me/a.mp4' }), (error: Problem) => error.code === 'RELAY_REQUIRED' && /cannot read path/.test(error.message));
});

test('the tool description carries the url rule itself (WorkBuddy drops the server instructions, E48)', () => {
  assert.match(tool.description, /URL form \{url\}: the relay downloads an http\(s\) link on this computer/);
  assert.match(tool.description, /The hub never fetches links/);
  assert.match(tool.description, /while "downloading" call again with the same url/);
});
