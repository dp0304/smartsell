// E53: the WorkBuddy packages (connector, market Skill, expert) are generated from the sources of truth and validated against
// the platform's documented fields (open.workbuddy.cn/docs/skill, /docs/connector, /docs/expert) before they are zipped.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EXPERT_CATEGORIES, ROOT, createZip, imageInfo, loadTruth, parseFrontmatter, readZip, renderPackages, toolReference,
  validatePackage, validatePackages, zipPackage,
} from '../../scripts/pack-workbuddy.mjs';
import { avatarPng } from '../../scripts/workbuddy-avatar.mjs';
import { CAPTION_RULES_MARKDOWN } from '../../packages/contracts/src/index.ts';
import { hubInstructions } from '../../apps/server/src/integration/mcp-hub-instructions.ts';
import { HUB_TOOLS } from '../../apps/server/src/integration/mcp-hub-tools.ts';
import { RELAY_ENV } from '../../packages/agent-relay/src/cli.ts';

const truth = await loadTruth();
const fresh = () => renderPackages(truth, { authorName: 'SmartSell', authorEmail: 'publisher@example.com' });
const base = fresh();
/** Validators and readers never change a package, so the tests share one rendering. */
const byKind = (kind: string, packages = base) => packages.find(pkg => pkg.kind === kind)!;
const text = (pkg: { files: Map<string, Buffer> }, path: string) => pkg.files.get(path)!.toString('utf8');
const shipped = async (id: string) => parseFrontmatter(await readFile(join(ROOT, 'apps/connector-desktop/skills', id, 'SKILL.md'), 'utf8')).body.trim();

/** Validates a copy of one package after `change` edits its files; returns the errors. */
function errorsAfter(kind: string, change: (files: Map<string, Buffer>) => void) {
  const pkg = byKind(kind);
  const files = new Map(pkg.files);
  change(files);
  return validatePackage({ ...pkg, files }, { connectors: ['smartsell'] }).errors;
}
const editJson = (files: Map<string, Buffer>, path: string, edit: (value: any) => void) => {
  const value = JSON.parse(files.get(path)!.toString('utf8'));
  edit(value);
  files.set(path, Buffer.from(JSON.stringify(value, null, 2)));
};
const editText = (files: Map<string, Buffer>, path: string, edit: (value: string) => string) => files.set(path, Buffer.from(edit(files.get(path)!.toString('utf8'))));

test('the three packages render from the repository and pass every documented check without warnings', () => {
  const results = validatePackages(fresh());
  assert.deepEqual(results.map(({ pkg }) => [pkg.kind, pkg.name, pkg.version]),
    [['connector', 'smartsell', '1.0.0'], ['skill', 'smartsell-video-publish', '1.0.0'], ['expert', 'smartsell-post-editor', '1.0.0']]);
  for (const { pkg, errors, warnings } of results) assert.deepEqual({ errors, warnings }, { errors: [], warnings: [] }, pkg.kind);
  assert.deepEqual([...byKind('connector').files.keys()].sort(), ['connector-meta.json', 'icon.svg', 'mcp.json', 'skills/smartsell-data-collection/SKILL.md',
    'skills/smartsell-product-listing/SKILL.md', 'skills/smartsell-video-publish/SKILL.md', 'skills/smartsell/SKILL.md', 'token-schema.json']);
  assert.deepEqual([...byKind('expert').files.keys()].sort(), ['.codebuddy-plugin/plugin.json', 'README.md', 'agents/smartsell-post-editor.md', 'avatars/expert.png',
    'skills/smartsell-video-publish/SKILL.md', 'skills/smartsell-video-publish/references/hub-rules.md']);
});

test('the rule text is generated from the hub instructions, the caption rules, the tools and the shipped Skills, so it cannot drift', async () => {
  const [connector, skill, expert] = ['connector', 'skill', 'expert'].map(kind => byKind(kind));
  const rules = text(connector!, 'skills/smartsell/SKILL.md');
  assert.ok(rules.includes(`\n${hubInstructions}\n`), 'server instructions verbatim (WorkBuddy drops them, E48)');
  assert.ok(rules.includes(CAPTION_RULES_MARKDOWN));
  assert.ok(rules.includes(toolReference(HUB_TOOLS)));
  for (const tool of HUB_TOOLS) {
    assert.ok(rules.includes(`### \`${tool.name}\`\n\n${tool.description}\n`), tool.name);
    for (const field of Object.keys((tool.inputSchema as { properties?: object }).properties ?? {})) assert.ok(rules.includes(`| \`${field}\` |`), `${tool.name}.${field}`);
  }
  for (const id of ['smartsell-video-publish', 'smartsell-data-collection', 'smartsell-product-listing']) {
    const generated = parseFrontmatter(text(connector!, `skills/${id}/SKILL.md`));
    assert.deepEqual(generated.errors, []);
    assert.equal(generated.body.trim(), await shipped(id), id);
    assert.equal(generated.data.version, '1.0.0');
  }
  const body = await shipped('smartsell-video-publish');
  assert.ok(body.includes(CAPTION_RULES_MARKDOWN), 'the shipped posting Skill carries the caption rules');
  assert.ok(text(skill!, 'SKILL.md').includes(body));
  assert.ok(text(skill!, 'references/hub-rules.md').includes(hubInstructions));
  assert.ok(text(skill!, 'references/tools.md').includes(toolReference(HUB_TOOLS)));
  const agent = text(expert!, 'agents/smartsell-post-editor.md');
  assert.ok(agent.includes(hubInstructions) && agent.includes(CAPTION_RULES_MARKDOWN));
  assert.ok(text(expert!, 'skills/smartsell-video-publish/SKILL.md').includes(body));
  for (const pkg of [connector, skill, expert]) for (const [path, data] of pkg!.files) if (/\.(md|json)$/.test(path)) assert.doesNotMatch(data.toString('utf8'), /\{\{/, path);
});

test('mcp.json starts the npm relay with npmmirror then npmjs, and the hub and token come from the user\'s form', () => {
  const connector = byKind('connector');
  const meta = JSON.parse(text(connector, 'connector-meta.json'));
  const servers = JSON.parse(text(connector, 'mcp.json')).mcpServers;
  assert.deepEqual(Object.keys(servers), ['smartsell']);
  const server = servers.smartsell;
  assert.deepEqual([server.type, server.command, server.args], ['stdio', 'npx', ['-y', 'smartsell-mcp@latest']]);
  assert.deepEqual(server.npmRegistries, ['https://registry.npmmirror.com', 'https://registry.npmjs.org']);
  assert.equal(server.runtime.type, 'node');
  assert.deepEqual(server.env, { [RELAY_ENV.hub]: `\${${RELAY_ENV.hub}}`, [RELAY_ENV.token]: `\${${RELAY_ENV.token}}` }, 'the names the relay reads');
  assert.deepEqual([meta.auth_mode, meta.minWorkbuddyVersion, meta.source], ['token', '5.0.0', 'smartsell']);
  const form = JSON.parse(text(connector, 'token-schema.json'));
  assert.deepEqual(form.fields.map((field: { key: string; type: string; required: boolean }) => [field.key, field.type, field.required]),
    [[RELAY_ENV.hub, 'text', true], [RELAY_ENV.token, 'password', true]]);
  assert.match(form.docUrl, /^https:\/\//);
  const plugin = JSON.parse(text(byKind('expert'), '.codebuddy-plugin/plugin.json'));
  assert.deepEqual(plugin.dependencies, { connectors: [meta.source] }, 'the expert asks for this connector before it starts');
});

test('the validator rejects what the platform documents as invalid', () => {
  const expect = (errors: string[], pattern: RegExp) => assert.ok(errors.some(error => pattern.test(error)), `${pattern} not in ${JSON.stringify(errors)}`);
  // mcp.json: one server, no hard-coded secrets, every ${VAR} from the form, versions declared.
  expect(errorsAfter('connector', files => editJson(files, 'mcp.json', value => { value.mcpServers.second = { command: 'node' }; })), /exactly one server \(found 2\)/);
  expect(errorsAfter('connector', files => editJson(files, 'mcp.json', value => { value.mcpServers.smartsell.env.SMARTSELL_TOKEN = `ss_command_${'a'.repeat(64)}`; })), /contains a SmartSell agent token/);
  expect(errorsAfter('connector', files => editJson(files, 'mcp.json', value => { value.mcpServers.smartsell.env.SMARTSELL_TOKEN = 'abc'; })), /env\.SMARTSELL_TOKEN must be a \$\{VAR\}/);
  expect(errorsAfter('connector', files => editJson(files, 'mcp.json', value => { value.mcpServers.smartsell.env.EXTRA = '${HUB_KEY}'; })), /\$\{HUB_KEY\} has no field with that key/);
  expect(errorsAfter('connector', files => editJson(files, 'mcp.json', value => { value.mcpServers.smartsell.args.push('--hub=${SMARTSELL_HUB_URL}'); })), /not in args/);
  expect(errorsAfter('connector', files => editJson(files, 'mcp.json', value => { value.mcpServers.smartsell.staticEnv = { SMARTSELL_TOKEN: 'x' }; })), /staticEnv\.SMARTSELL_TOKEN looks like a credential/);
  expect(errorsAfter('connector', files => editJson(files, 'mcp.json', value => { value.mcpServers.smartsell.env.SMARTSELL_HUB_URL = 'https://hub.tail1234.ts.net'; })), /real Tailscale hub address/);
  expect(errorsAfter('connector', files => editJson(files, 'connector-meta.json', value => { value.minWorkbuddyVersion = '4.23.0'; })), /below 5\.0\.0, needed for mcpServers\[\]\.runtime/);
  expect(errorsAfter('connector', files => editJson(files, 'connector-meta.json', value => { value.source = 'SmartSell'; })), /source must be kebab-case/);
  expect(errorsAfter('connector', files => editJson(files, 'connector-meta.json', value => { delete value.description_en; })), /description_en is required/);
  expect(errorsAfter('connector', files => editJson(files, 'token-schema.json', value => { value.fields[1].type = 'text'; })), /SMARTSELL_TOKEN is a credential; use type "password"/);
  expect(errorsAfter('connector', files => editJson(files, 'token-schema.json', value => { delete value.docUrl; })), /docUrl \(https\) is required/);
  expect(errorsAfter('connector', files => { files.delete('icon.svg'); }), /icon\.svg or icon\.png is required/);
  // Skills: required frontmatter, YAML pitfalls, @references, leftover placeholders.
  expect(errorsAfter('skill', files => editText(files, 'SKILL.md', value => value.replace(/^display_name_en: .*\n/m, ''))), /display_name_en is required/);
  expect(errorsAfter('skill', files => editText(files, 'SKILL.md', value => value.replace(/^description_en: .*$/m, 'description_en: Posts: X and TikTok'))), /quote this value/);
  expect(errorsAfter('skill', files => { files.delete('references/tools.md'); }), /@references\/tools\.md does not resolve/);
  expect(errorsAfter('skill', files => editText(files, 'SKILL.md', value => `${value}\n{{caption_rules_v2}}\n`)), /unfilled placeholder \{\{caption_rules_v2\}\}/);
  expect(errorsAfter('connector', files => editText(files, 'skills/smartsell/SKILL.md', value => value.replace(/^name: smartsell$/m, 'name: SmartSell Rules'))), /name must be kebab-case/);
  // Expert: avatar size and bytes, 40–50 character description, exactly 3 tags and prompts, the first prompt as default, no tools.
  expect(errorsAfter('expert', files => files.set('avatars/expert.png', avatarPng(256))), /must be 512×512 \(is 256×256\)/);
  expect(errorsAfter('expert', files => files.set('avatars/expert.png', Buffer.concat([avatarPng(), Buffer.alloc(500_001)]))), /at most 500 KB/);
  expect(errorsAfter('expert', files => files.set('avatars/expert.png', Buffer.from('GIF89a'))), /must be a PNG or JPG/);
  expect(errorsAfter('expert', files => editJson(files, '.codebuddy-plugin/plugin.json', value => { value.displayDescription.zh = '太短的說明'; })), /40–50 characters \(is 5\)/);
  expect(errorsAfter('expert', files => editJson(files, '.codebuddy-plugin/plugin.json', value => { value.tags.pop(); })), /tags must have exactly 3 entries/);
  expect(errorsAfter('expert', files => editJson(files, '.codebuddy-plugin/plugin.json', value => { value.defaultInitPrompt.zh = '別的'; })), /defaultInitPrompt must equal the first quickPrompts entry/);
  expect(errorsAfter('expert', files => editJson(files, '.codebuddy-plugin/plugin.json', value => { value.categoryId = '01-Design'; })), /categoryId 01-Design is not one of/);
  expect(errorsAfter('expert', files => editJson(files, '.codebuddy-plugin/plugin.json', value => { value.plugin = 'other'; })), /plugin must equal name/);
  expect(errorsAfter('expert', files => editJson(files, '.codebuddy-plugin/plugin.json', value => { value.author.email = ''; })), /author\.email is required/);
  expect(errorsAfter('expert', files => editText(files, 'agents/smartsell-post-editor.md', value => value.replace('maxTurns: 60', 'maxTurns: 60\ntools: [Read, Bash]'))), /may not declare tools/);
  expect(errorsAfter('expert', files => editText(files, 'agents/smartsell-post-editor.md', value => value.replace('name: smartsell-post-editor', 'name: sola'))), /must equal the file name/);
  assert.ok(EXPERT_CATEGORIES.includes('05-MarketingGrowth'));
});

test('zips are deterministic, rooted in one folder per package, and round-trip byte for byte', () => {
  for (const pkg of fresh()) {
    const zip = zipPackage(pkg);
    assert.ok(zip.equals(zipPackage(pkg)), `${pkg.kind} zip is deterministic`);
    const entries = readZip(zip);
    assert.ok(entries.every(entry => entry.name.startsWith(`${pkg.name}/`)), pkg.kind);
    for (const [path, data] of pkg.files) assert.ok(entries.find(entry => entry.name === `${pkg.name}/${path}`)!.data.equals(data), path);
  }
  const small = readZip(createZip([{ name: 'a/' }, { name: 'a/中文.md', data: Buffer.from('文案 '.repeat(200)) }]));
  assert.deepEqual(small.map(entry => entry.name), ['a/', 'a/中文.md']);
  assert.equal(small[1]!.data.toString(), '文案 '.repeat(200));
});

test('the expert avatar is an original 512×512 PNG well under 500 KB', () => {
  const png = avatarPng();
  assert.deepEqual(imageInfo(png), { format: 'png', width: 512, height: 512 });
  assert.ok(png.length < 100_000, `${png.length} bytes`);
  assert.ok(png.equals(avatarPng()), 'deterministic');
  assert.ok(byKind('expert').files.get('avatars/expert.png')!.equals(png));
});

test('frontmatter: the YAML subset WorkBuddy uses, with errors for values YAML would misread', () => {
  const parsed = parseFrontmatter('---\nname: a-b\ndescription: "x: y"\nlist:\n  - "one"\n  - two\nmap:\n  en: "Sola"\n  zh: 索拉\ninline: [a, "b c"]\n---\n\n# Body\n');
  assert.deepEqual(parsed, { data: { name: 'a-b', description: 'x: y', list: ['one', 'two'], map: { en: 'Sola', zh: '索拉' }, inline: ['a', 'b c'] }, body: '\n# Body\n', errors: [] });
  assert.match(parseFrontmatter('---\ndescription: a: b\n---\n').errors[0]!, /quote this value/);
  assert.match(parseFrontmatter('# no frontmatter').errors[0]!, /missing YAML frontmatter/);
});

test('the command line refuses to write without the publisher e-mail and otherwise writes three zips', async t => {
  const script = fileURLToPath(new URL('../../scripts/pack-workbuddy.mjs', import.meta.url));
  const env = { ...process.env, WORKBUDDY_AUTHOR_EMAIL: '' };
  const refused = spawnSync(process.execPath, [script, '--check'], { cwd: ROOT, encoding: 'utf8', env });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /author\.email is required.*--author-email/);
  assert.match(refused.stderr, /Nothing was written/);
  const out = await mkdtemp(join(tmpdir(), 'smartsell-workbuddy-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const packed = spawnSync(process.execPath, [script, '--author-email', 'publisher@example.com', '--out', out], { cwd: ROOT, encoding: 'utf8', env });
  assert.equal(packed.status, 0, packed.stderr);
  assert.deepEqual((await readdir(out)).filter(name => name.endsWith('.zip')).sort(),
    ['smartsell-connector-1.0.0.zip', 'smartsell-post-editor-expert-1.0.0.zip', 'smartsell-video-publish-skill-1.0.0.zip']);
  assert.match(await readFile(join(ROOT, '.gitignore'), 'utf8'), /^\/build\/$/m, 'build/workbuddy stays out of git');
});
