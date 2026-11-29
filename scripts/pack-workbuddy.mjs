// Packs SmartSell for the WorkBuddy open platform (phase1-design E53): a connector (MCP + Skill), a market Skill and an expert.
//   node scripts/pack-workbuddy.mjs --author-email <publisher e-mail> [--author-name <name>] [--out build/workbuddy] [--check]
// The rule text is generated here from the sources of truth, never copied by hand: the hub's server instructions
// (apps/server/src/integration/mcp-hub-instructions.ts), the caption rules (packages/contracts/src/caption-limits.ts), the
// hub tools' descriptions and schemas (mcp-hub-tools.ts) and the shipped Skills (apps/connector-desktop/skills). Every package
// is validated against the fields the platform documents (open.workbuddy.cn/docs/skill, /docs/connector, /docs/expert) before
// anything is written; the zips go to build/workbuddy/ (gitignored).
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { avatarPng } from './workbuddy-avatar.mjs';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const SOURCE_DIR = 'integrations/workbuddy';
export const OUT_DIR = 'build/workbuddy';

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const SECRET_KEY = /token|secret|password|passwd|api[_-]?key|private[_-]?key|credential/i;
/** Expert categories (docs/expert, 行业分类). */
export const EXPERT_CATEGORIES = ['01-ProductDesign', '02-Engineering', '03-GameSpatial', '04-DataAI', '05-MarketingGrowth', '06-ContentCreative',
  '07-SalesCommerce', '08-FinanceInvestment', '09-OperationsHR', '10-ProjectQuality', '11-SecurityCompliance', '12-IndustryConsultant',
  '13-TencentZone', '14-WorldWise', '15-Education'];
/** Lowest WorkBuddy version per connector feature (docs/connector, 特性 → 最低版本速查表). */
const FEATURE_VERSIONS = [
  ['auth_mode "token" and token-schema.json', '4.23.0', ({ meta }) => meta.auth_mode === 'token'],
  ['name_zh / name_en / examples_zh / examples_en', '4.24.0', ({ meta }) => ['name_zh', 'name_en', 'examples_zh', 'examples_en'].some(key => meta[key] !== undefined)],
  ['server_auth', '4.24.0', ({ meta }) => meta.server_auth !== undefined],
  ['mcpServers[].cwd / disabledTools', '4.22.15', ({ server }) => server?.cwd !== undefined || server?.disabledTools !== undefined],
  ['mcpServers[].runtime / npmRegistry / npmRegistries / staticEnv / staticHeaders', '5.0.0',
    ({ server }) => ['runtime', 'npmRegistry', 'npmRegistries', 'staticEnv', 'staticHeaders'].some(key => server?.[key] !== undefined)],
  ['name_map / description_map', '5.2.0', ({ meta }) => meta.name_map !== undefined || meta.description_map !== undefined],
];
const SECRET_PATTERNS = [
  [/ss_command_[A-Za-z0-9_-]{16,}/, 'a SmartSell agent token'],
  [/\bBearer\s+(?!\$\{)[A-Za-z0-9._~+/=-]{16,}/, 'a bearer token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{20,}/, 'an API key'],
  [/\b[a-z0-9-]+\.[a-z0-9-]+\.ts\.net\b/i, "a real Tailscale hub address (use the owner's own address only at connect time)"],
];
const TEXT_FILE = /\.(?:md|json|svg|txt)$/;

// ---------- Small parsers ----------

const codePoints = text => [...text].length;
export const versionAtLeast = (version, minimum) => {
  const parts = value => String(value).split(/[.-]/).slice(0, 3).map(Number);
  const [a, b] = [parts(version), parts(minimum)];
  for (let index = 0; index < 3; index++) if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) > (b[index] || 0);
  return true;
};

function scalar(raw, errors, where) {
  const value = raw.trim();
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch { errors.push(`${where}: invalid double-quoted value ${value}`); return value; }
  }
  if (value.startsWith("'")) {
    if (!value.endsWith("'") || value.length < 2) errors.push(`${where}: unterminated single-quoted value`);
    return value.slice(1, -1).replaceAll("''", "'");
  }
  if (value.startsWith('[')) {
    if (!value.endsWith(']')) { errors.push(`${where}: unterminated list ${value}`); return []; }
    const inner = value.slice(1, -1).trim();
    return inner ? inner.split(',').map(item => scalar(item, errors, where)) : [];
  }
  if (/^[{&*!|>%@`]/.test(value) || / #/.test(value) || /:(?:\s|$)/.test(value)) {
    errors.push(`${where}: quote this value; YAML would not read it as plain text: ${value}`);
  }
  return value;
}

/** The YAML subset WorkBuddy's examples use: scalars, `key:` + `- item` lists, `key:` + one level of `sub: value`, `[a, b]`. */
export function parseFrontmatter(text) {
  const errors = [];
  if (!text.startsWith('---\n')) return { data: {}, body: text, errors: ['missing YAML frontmatter (the file must start with ---)'] };
  const end = text.indexOf('\n---', 4);
  if (end === -1 || !['\n', undefined].includes(text[end + 4])) return { data: {}, body: text, errors: ['frontmatter is not closed with ---'] };
  const lines = text.slice(4, end).split('\n');
  const data = {};
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (/\t/.test(line)) { errors.push(`frontmatter line ${index + 2}: tabs are not allowed`); continue; }
    const match = line.match(/^([A-Za-z_][\w-]*):(?:\s+(.*))?$/);
    if (!match) { errors.push(`frontmatter line ${index + 2}: cannot read "${line}"`); continue; }
    const [, key, value] = match;
    if (key in data) errors.push(`frontmatter: ${key} appears twice`);
    if (value !== undefined && value.trim()) { data[key] = scalar(value, errors, `frontmatter ${key}`); continue; }
    const nested = [];
    while (index + 1 < lines.length && /^\s+\S/.test(lines[index + 1])) nested.push(lines[++index].trim());
    if (nested.length && nested.every(item => item.startsWith('- '))) data[key] = nested.map(item => scalar(item.slice(2), errors, `frontmatter ${key}`));
    else if (nested.length && nested.every(item => /^[A-Za-z_][\w-]*:\s+\S/.test(item))) {
      data[key] = Object.fromEntries(nested.map(item => { const at = item.indexOf(':'); return [item.slice(0, at), scalar(item.slice(at + 1), errors, `frontmatter ${key}.${item.slice(0, at)}`)]; }));
    } else if (nested.length) errors.push(`frontmatter ${key}: mixed or unsupported nested values`);
    else data[key] = '';
  }
  return { data, body: text.slice(end + 4).replace(/^\n/, ''), errors };
}

/** Width, height and color type of a PNG, or the format of a JPEG; null for anything else. */
export function imageInfo(buffer) {
  if (buffer.length > 24 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && buffer.toString('ascii', 12, 16) === 'IHDR') {
    return { format: 'png', width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    for (let at = 2; at + 9 < buffer.length;) {
      if (buffer[at] !== 0xff) break;
      const marker = buffer[at + 1];
      const length = buffer.readUInt16BE(at + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { format: 'jpeg', width: buffer.readUInt16BE(at + 7), height: buffer.readUInt16BE(at + 5) };
      at += 2 + length;
    }
    return { format: 'jpeg', width: 0, height: 0 };
  }
  return null;
}

// ---------- Zip (deterministic: fixed dates, sorted entries, UTF-8 names) ----------

const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** A zip archive of `entries` ({name, data}); names ending in / are directories. */
export function createZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data = Buffer.alloc(0) } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const directory = name.endsWith('/');
    const deflated = directory ? data : deflateRawSync(data, { level: 9 });
    const method = !directory && deflated.length < data.length ? 8 : 0;
    const body = method === 8 ? deflated : data;
    const crc = directory ? 0 : crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(DOS_DATE, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(0x0314, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(DOS_DATE, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE((directory ? (0o40755 << 16) | 0x10 : 0o100644 << 16) >>> 0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** Reads a zip written by createZip (or any zip without zip64): [{name, data}], checking each CRC. */
export function readZip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('not a zip archive');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const entries = [];
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory');
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extra = buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + size);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    if (!name.endsWith('/') && (crc32(data) >>> 0) !== crc) throw new Error(`CRC mismatch in ${name}`);
    entries.push({ name, data });
    at += 46 + nameLength + extra;
  }
  return entries;
}

// ---------- Sources of truth ----------

/** Loads the hub instructions, caption rules, hub tools and shipped Skills (TypeScript through tsx). */
export async function loadTruth(root = ROOT) {
  const { tsImport } = await import('tsx/esm/api');
  const load = path => tsImport(join(root, path), import.meta.url);
  const [{ hubInstructions }, { CAPTION_RULES_MARKDOWN }, { HUB_TOOLS }] = await Promise.all([
    load('apps/server/src/integration/mcp-hub-instructions.ts'),
    load('packages/contracts/src/caption-limits.ts'),
    load('apps/server/src/integration/mcp-hub-tools.ts'),
  ]);
  const skillsDir = join(root, 'apps/connector-desktop/skills');
  const catalog = JSON.parse(readFileSync(join(skillsDir, 'catalog.json'), 'utf8'));
  const skills = catalog.map(({ id, title }) => {
    const text = readFileSync(join(skillsDir, id, 'SKILL.md'), 'utf8');
    const { data, body, errors } = parseFrontmatter(text);
    if (errors.length) throw new Error(`${id}/SKILL.md: ${errors.join('; ')}`);
    return { id, title, description: String(data.description ?? ''), body: body.trim() };
  });
  return { hubInstructions, captionRules: CAPTION_RULES_MARKDOWN, tools: HUB_TOOLS, skills };
}

const cell = text => String(text ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
function schemaType(schema = {}) {
  if (schema.enum) return schema.enum.map(value => JSON.stringify(value)).join(' \\| ');
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  const options = schema.anyOf ?? schema.oneOf;
  if (options) {
    const kinds = options.map(option => option.properties?.kind?.const).filter(Boolean);
    return kinds.length ? `object (kind: ${kinds.join(', ')})` : options.map(schemaType).join(' \\| ');
  }
  if (schema.type === 'array') return `${schemaType(schema.items)}[]`;
  if (schema.type === 'object') return schema.properties ? `object {${Object.keys(schema.properties).join(', ')}}` : 'object';
  return Array.isArray(schema.type) ? schema.type.join(' \\| ') : schema.type ?? '';
}
function schemaNotes(schema = {}) {
  const notes = [schema.description];
  if (!schema.description && schema.type === 'object' && schema.properties) {
    const described = Object.values(schema.properties).map(child => child.description).filter(Boolean);
    if (described.length) notes.push(described.join(' '));
  }
  if (schema.default !== undefined) notes.push(`Default ${JSON.stringify(schema.default)}.`);
  if (schema.minimum !== undefined && schema.maximum !== undefined) notes.push(`${schema.minimum}–${schema.maximum}.`);
  if (schema.maxItems !== undefined) notes.push(`${schema.minItems ?? 0}–${schema.maxItems} items.`);
  return notes.filter(Boolean).join(' ');
}

/** "MCP 工具类写法": each tool's purpose and a parameter table, from the hub's own descriptions and input schemas. */
export function toolReference(tools) {
  return tools.map(tool => {
    const properties = Object.entries(tool.inputSchema?.properties ?? {});
    const required = new Set(tool.inputSchema?.required ?? []);
    const table = properties.length
      ? ['| Parameter | Type | Required | Notes |', '| --- | --- | :-: | --- |',
        ...properties.map(([name, schema]) => `| \`${name}\` | ${schemaType(schema)} | ${required.has(name) ? 'yes' : '-'} | ${cell(schemaNotes(schema))} |`)].join('\n')
      : 'No parameters: call it with `{}`.';
    return `### \`${tool.name}\`\n\n${tool.description}\n\n${table}`;
  }).join('\n\n');
}

/** Replaces {{…}} in a template; JSON files get JSON-escaped values. Unknown placeholders stay for the validator to report. */
export function renderTemplate(text, truth, vars, { json = false } = {}) {
  const skill = id => {
    const found = truth.skills.find(row => row.id === id);
    if (!found) throw new Error(`unknown shipped Skill ${id}`);
    return found;
  };
  const escape = value => json ? JSON.stringify(String(value)).slice(1, -1) : String(value);
  return text.replace(/\{\{([a-z_]+)(?::([a-z0-9-]+))?\}\}/g, (match, name, arg) => {
    switch (name) {
      case 'hub_rules': return escape(truth.hubInstructions);
      case 'caption_rules': return escape(truth.captionRules);
      case 'tools': return escape(toolReference(truth.tools));
      case 'skill': return escape(skill(arg).body);
      case 'skill_description': return json ? escape(skill(arg).description) : JSON.stringify(skill(arg).description);
      case 'version': case 'author': case 'author_email': return vars[name] === undefined ? match : escape(vars[name]);
      default: return match;
    }
  });
}

// ---------- Packages ----------

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path, base);
    return entry.isFile() ? [path.slice(base.length + 1).split('\\').join('/')] : [];
  });
}

/** Renders the three packages from integrations/workbuddy plus the sources of truth: [{kind, name, version, files: Map}]. */
export function renderPackages(truth, { root = ROOT, authorName = 'SmartSell', authorEmail = '' } = {}) {
  const source = join(root, SOURCE_DIR);
  const render = (dir, vars) => new Map(walk(join(source, dir)).map(path => {
    const raw = readFileSync(join(source, dir, path));
    return [path, TEXT_FILE.test(path) ? Buffer.from(renderTemplate(raw.toString('utf8'), truth, vars, { json: path.endsWith('.json') })) : raw];
  }));
  const author = { author: authorName, author_email: authorEmail };

  const meta = JSON.parse(readFileSync(join(source, 'connector/connector-meta.json'), 'utf8'));
  const connector = render('connector', { ...author, version: meta.version });
  // The shipped Skills travel with the connector, with WorkBuddy's frontmatter (name, description, version, author).
  for (const skill of truth.skills) {
    connector.set(`skills/${skill.id}/SKILL.md`, Buffer.from(['---', `name: ${skill.id}`, `description: ${JSON.stringify(skill.description)}`,
      `version: ${meta.version}`, `author: ${JSON.stringify(authorName)}`, '---', '', skill.body, ''].join('\n')));
  }

  const skillDir = 'skill/smartsell-video-publish';
  const skillVersion = parseFrontmatter(readFileSync(join(source, skillDir, 'SKILL.md'), 'utf8')).data.version;
  const skill = render(skillDir, { ...author, version: skillVersion });

  const plugin = JSON.parse(readFileSync(join(source, 'expert/.codebuddy-plugin/plugin.json'), 'utf8'));
  const expert = render('expert', { ...author, version: plugin.version });
  // An avatar the owner put in integrations/workbuddy/expert/avatars/ wins; otherwise the generated one (scripts/workbuddy-avatar.mjs).
  if (!expert.has(plugin.avatar)) expert.set(plugin.avatar, avatarPng());

  return [
    { kind: 'connector', name: meta.source, version: meta.version, files: connector },
    { kind: 'skill', name: skillDir.split('/').pop(), version: String(skillVersion), files: skill },
    { kind: 'expert', name: plugin.name, version: plugin.version, files: expert },
  ];
}

// ---------- Validation ----------

function reporter(pkg) {
  const errors = [];
  const warnings = [];
  const text = path => pkg.files.get(path)?.toString('utf8');
  const json = path => {
    const raw = text(path);
    if (raw === undefined) { errors.push(`${path} is missing`); return undefined; }
    try { return JSON.parse(raw); } catch (error) { errors.push(`${path} is not valid JSON: ${error.message}`); return undefined; }
  };
  return { errors, warnings, text, json };
}

const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;
const bilingual = value => value && typeof value === 'object' && nonEmpty(value.en) && nonEmpty(value.zh);

function requireFields(object, fields, where, errors) {
  for (const field of fields) {
    const value = object?.[field];
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length)) {
      errors.push(`${where}: ${field} is required`);
    }
  }
}

function checkCommon(pkg, r) {
  for (const [path, data] of pkg.files) {
    if (path.split('/').some(part => part === '.DS_Store' || part === '__MACOSX')) r.errors.push(`${path}: remove system files`);
    if (!TEXT_FILE.test(path)) continue;
    const content = data.toString('utf8');
    if (!Buffer.from(content, 'utf8').equals(data)) r.errors.push(`${path} is not valid UTF-8`);
    const left = content.match(/\{\{[^{}\n]*\}\}/);
    if (left) r.errors.push(`${path}: unfilled placeholder ${left[0]}`);
    for (const [pattern, what] of SECRET_PATTERNS) if (pattern.test(content)) r.errors.push(`${path} contains ${what}; never ship secrets or personal addresses`);
    if (path.endsWith('.md')) {
      // @references/… (and @scripts/, @templates/) resolve from the Skill's folder, the nearest one with a SKILL.md.
      const parts = path.split('/').slice(0, -1);
      let skillRoot = '';
      for (let depth = parts.length; depth >= 0; depth--) {
        const candidate = parts.slice(0, depth).join('/');
        if (pkg.files.has(candidate ? `${candidate}/SKILL.md` : 'SKILL.md')) { skillRoot = candidate; break; }
      }
      for (const match of content.matchAll(/(?<![\w@/])@((?:references|scripts|templates)\/[\w./-]*[\w-])/g)) {
        const target = skillRoot ? `${skillRoot}/${match[1]}` : match[1];
        if (!pkg.files.has(target)) r.errors.push(`${path}: @${match[1]} does not resolve (expected ${target})`);
      }
    }
  }
}

function checkSkillFile(pkg, r, path, { market = false } = {}) {
  const { data, errors } = parseFrontmatter(r.text(path) ?? '');
  for (const error of errors) r.errors.push(`${path}: ${error}`);
  const required = market ? ['name', 'display_name', 'display_name_en', 'description', 'description_zh', 'description_en', 'version', 'author'] : ['name', 'description'];
  requireFields(data, required, path, r.errors);
  if (nonEmpty(data.name) && !KEBAB.test(data.name)) r.errors.push(`${path}: name must be kebab-case (${data.name})`);
  const folder = path.split('/').slice(-2, -1)[0];
  if (nonEmpty(data.name) && folder && data.name !== folder) r.warnings.push(`${path}: name ${data.name} differs from its folder ${folder}`);
  if (data.version !== undefined && !SEMVER.test(String(data.version))) r.errors.push(`${path}: version must be semantic (1.0.0), got ${data.version}`);
  for (const key of ['examples_zh', 'examples_en']) if (data[key] !== undefined && (!Array.isArray(data[key]) || !data[key].every(nonEmpty))) r.errors.push(`${path}: ${key} must be a list of strings`);
  return data;
}

function validateConnector(pkg, r) {
  const meta = r.json('connector-meta.json') ?? {};
  requireFields(meta, ['name', 'name_en', 'description', 'description_zh', 'description_en', 'source', 'examples_zh', 'examples_en'], 'connector-meta.json', r.errors);
  if (nonEmpty(meta.source) && !KEBAB.test(meta.source)) r.errors.push(`connector-meta.json: source must be kebab-case (lowercase letters, digits, -): ${meta.source}`);
  if ((meta.type ?? 'mcp') !== 'mcp') r.errors.push('connector-meta.json: this package is an MCP connector; type must be "mcp"');
  if (pkg.files.has('cli.json')) r.errors.push('cli.json: a connector is either MCP + Skill or CLI + Skill, not both');
  if (meta.version !== undefined && !SEMVER.test(String(meta.version))) r.errors.push(`connector-meta.json: version must be semantic, got ${meta.version}`);
  if (meta.version === undefined) r.warnings.push('connector-meta.json: version is recommended and must grow with every update');
  for (const key of ['examples_zh', 'examples_en']) {
    if (meta[key] !== undefined && (!Array.isArray(meta[key]) || !meta[key].every(nonEmpty))) r.errors.push(`connector-meta.json: ${key} must be a list of strings`);
    else if (Array.isArray(meta[key]) && (meta[key].length < 2 || meta[key].length > 5)) r.warnings.push(`connector-meta.json: ${key} should have 2–5 examples`);
  }
  if (nonEmpty(meta.name) && (codePoints(meta.name) < 2 || codePoints(meta.name) > 20)) r.warnings.push('connector-meta.json: name should be 2–20 characters');
  for (const key of ['description_zh', 'description_en']) {
    if (nonEmpty(meta[key]) && (codePoints(meta[key]) < 20 || codePoints(meta[key]) > 120)) r.warnings.push(`connector-meta.json: ${key} should be about 20–100 characters`);
  }
  if (![undefined, 'token', 'server-side'].includes(meta.auth_mode)) r.errors.push(`connector-meta.json: auth_mode must be omitted, "token" or "server-side", got ${meta.auth_mode}`);
  if (meta.auth_mode === 'server-side' && !meta.server_auth) r.errors.push('connector-meta.json: auth_mode "server-side" needs server_auth');
  if (!['icon.svg', 'icon.png', 'icon.jpg'].some(path => pkg.files.has(path))) r.errors.push('icon.svg or icon.png is required');
  const icon = pkg.files.get('icon.png');
  if (icon) {
    const info = imageInfo(icon);
    if (info?.format !== 'png') r.errors.push('icon.png is not a PNG');
    else if (info.width !== 64 || info.height !== 64) r.warnings.push(`icon.png should be 64×64 (is ${info.width}×${info.height})`);
  }

  const mcp = r.json('mcp.json') ?? {};
  const servers = Object.entries(mcp.mcpServers ?? {});
  if (servers.length !== 1) r.errors.push(`mcp.json: mcpServers must hold exactly one server (found ${servers.length}); WorkBuddy reads only the first`);
  const [key, server = {}] = servers[0] ?? [];
  if (key !== undefined && !KEBAB.test(key)) r.errors.push(`mcp.json: the server key must be kebab-case (${key})`);
  if (key !== undefined && nonEmpty(meta.source) && key !== meta.source) r.warnings.push(`mcp.json: the server key ${key} should match source ${meta.source}`);
  const type = server.type ?? (server.command ? 'stdio' : undefined);
  if (!['stdio', 'sse', 'streamableHttp'].includes(type)) r.errors.push(`mcp.json: type must be stdio, sse or streamableHttp (got ${server.type})`);
  if (type === 'stdio' && !nonEmpty(server.command)) r.errors.push('mcp.json: a stdio server needs command');
  if (type === 'stdio' && server.args !== undefined && (!Array.isArray(server.args) || !server.args.every(arg => typeof arg === 'string'))) r.errors.push('mcp.json: args must be a list of strings');
  if (type !== 'stdio' && type && !nonEmpty(server.url)) r.errors.push('mcp.json: an HTTP server needs url');
  if (nonEmpty(server.url) && !/^(?:https:\/\/|\$\{)/.test(server.url)) r.errors.push('mcp.json: url must be https');
  for (const arg of server.args ?? []) if (typeof arg === 'string' && /\$\{/.test(arg)) r.errors.push(`mcp.json: WorkBuddy fills \${VAR} only in url, headers and env, not in args (${arg})`);
  const used = new Set();
  const collect = value => { for (const match of String(value).matchAll(PLACEHOLDER)) used.add(match[1]); };
  if (server.url) collect(server.url);
  for (const [name, value] of Object.entries(server.env ?? {})) {
    collect(value);
    if (!/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(String(value))) {
      r.errors.push(`mcp.json: env.${name} must be a \${VAR} filled from the user's form; fixed, non-secret values go in staticEnv`);
    }
  }
  for (const [name, value] of Object.entries(server.headers ?? {})) {
    collect(value);
    if ((SECRET_KEY.test(name) || /^authorization$/i.test(name)) && !/\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(String(value))) {
      r.errors.push(`mcp.json: headers.${name} must use a \${VAR}, never a fixed credential`);
    }
  }
  for (const field of ['staticEnv', 'staticHeaders']) {
    for (const name of Object.keys(server[field] ?? {})) if (SECRET_KEY.test(name)) r.errors.push(`mcp.json: ${field}.${name} looks like a credential; credentials come from the user's form`);
  }
  if (server.timeout !== undefined && !(Number.isInteger(server.timeout) && server.timeout > 0)) r.errors.push('mcp.json: timeout must be a positive number of milliseconds');
  if (server.runtime !== undefined && server.runtime?.type !== 'node') r.errors.push('mcp.json: runtime.type can only be "node"');
  if ((server.npmRegistry !== undefined || server.npmRegistries !== undefined) && server.runtime?.type !== 'node') r.errors.push('mcp.json: npmRegistry / npmRegistries work only with runtime.type "node"');
  for (const registry of [server.npmRegistry, ...(server.npmRegistries ?? [])].filter(value => value !== undefined)) {
    if (!/^https:\/\//.test(String(registry))) r.errors.push(`mcp.json: npm registry must be an https URL (${registry})`);
  }

  if (meta.auth_mode === 'token') {
    const schema = r.json('token-schema.json') ?? {};
    requireFields(schema, ['title', 'description', 'fields'], 'token-schema.json', r.errors);
    if (!nonEmpty(schema.docUrl) || !/^https:\/\//.test(schema.docUrl)) r.errors.push('token-schema.json: docUrl (https) is required by the submission checklist');
    const keys = new Set();
    for (const [index, field] of (Array.isArray(schema.fields) ? schema.fields : []).entries()) {
      const where = `token-schema.json fields[${index}]`;
      requireFields(field, ['key', 'label', 'type'], where, r.errors);
      if (typeof field.required !== 'boolean') r.errors.push(`${where}: required must be true or false`);
      if (!['text', 'password'].includes(field.type)) r.errors.push(`${where}: type must be "text" or "password"`);
      if (nonEmpty(field.key) && SECRET_KEY.test(field.key) && field.type !== 'password') r.errors.push(`${where}: ${field.key} is a credential; use type "password"`);
      if (nonEmpty(field.key) && keys.has(field.key)) r.errors.push(`${where}: duplicate key ${field.key}`);
      if (nonEmpty(field.key)) keys.add(field.key);
      if (nonEmpty(field.defaultValue) && SECRET_KEY.test(field.key ?? '')) r.errors.push(`${where}: a credential field must not have a defaultValue`);
    }
    for (const name of used) if (!keys.has(name)) r.errors.push(`mcp.json: \${${name}} has no field with that key in token-schema.json (keys are case-sensitive)`);
    for (const name of keys) if (!used.has(name)) r.warnings.push(`token-schema.json: ${name} is never referenced in mcp.json`);
  } else if (used.size) {
    r.errors.push(`mcp.json uses ${[...used].map(name => `\${${name}}`).join(', ')} but auth_mode is not "token", so nothing fills them`);
  }

  const needed = FEATURE_VERSIONS.filter(([, , applies]) => applies({ meta, server })).sort((a, b) => (versionAtLeast(a[1], b[1]) ? -1 : 1));
  if (needed.length) {
    const [feature, minimum] = needed[0];
    if (!nonEmpty(meta.minWorkbuddyVersion)) r.errors.push(`connector-meta.json: minWorkbuddyVersion is required (at least ${minimum} for ${feature})`);
    else if (!versionAtLeast(meta.minWorkbuddyVersion, minimum)) r.errors.push(`connector-meta.json: minWorkbuddyVersion ${meta.minWorkbuddyVersion} is below ${minimum}, needed for ${feature}`);
  }

  const skills = [...pkg.files.keys()].filter(path => /^skills\/[^/]+\/SKILL\.md$/.test(path));
  if (!skills.length) r.warnings.push('skills/: no Skill; the MCP tool descriptions alone will guide the model');
  for (const path of skills) checkSkillFile(pkg, r, path);
  return { source: meta.source };
}

function validateSkill(pkg, r) {
  if (!pkg.files.has('SKILL.md')) { r.errors.push('SKILL.md is required at the top of the Skill folder'); return; }
  const data = checkSkillFile(pkg, r, 'SKILL.md', { market: true });
  if (nonEmpty(data.name) && data.name !== pkg.name) r.errors.push(`SKILL.md: name ${data.name} must match the Skill folder ${pkg.name}`);
  for (const path of pkg.files.keys()) {
    const top = path.split('/')[0];
    if (path !== 'SKILL.md' && !['references', 'scripts', 'templates'].includes(top)) r.warnings.push(`${path}: WorkBuddy documents only references/, scripts/ and templates/ next to SKILL.md`);
  }
}

function validateExpert(pkg, r, { connectors = [] } = {}) {
  const plugin = r.json('.codebuddy-plugin/plugin.json');
  if (!plugin) return;
  const where = '.codebuddy-plugin/plugin.json';
  requireFields(plugin, ['name', 'expertType', 'version', 'description', 'author', 'agents', 'agentName', 'displayName', 'profession', 'displayDescription',
    'avatar', 'categoryId', 'defaultInitPrompt', 'plugin', 'tags', 'quickPrompts'], where, r.errors);
  if (nonEmpty(plugin.name) && !KEBAB.test(plugin.name)) r.errors.push(`${where}: name must be lowercase letters, digits and hyphens`);
  if (plugin.plugin !== plugin.name) r.errors.push(`${where}: plugin must equal name (${plugin.name})`);
  if (!['agent', 'team'].includes(plugin.expertType)) r.errors.push(`${where}: expertType must be "agent" or "team"`);
  if (plugin.expertType === 'team' && !(plugin.teamInfo?.leadAgent && Array.isArray(plugin.teamInfo?.memberAgents))) r.errors.push(`${where}: a team needs teamInfo {leadAgent, memberAgents}`);
  if (nonEmpty(plugin.version) && !SEMVER.test(plugin.version)) r.errors.push(`${where}: version must be semantic, got ${plugin.version}`);
  if (nonEmpty(plugin.description) && /[^\x20-\x7e]/.test(plugin.description)) r.errors.push(`${where}: description must be short English`);
  if (!nonEmpty(plugin.author?.name)) r.errors.push(`${where}: author.name is required`);
  if (!EMAIL.test(String(plugin.author?.email ?? ''))) {
    r.errors.push(`${where}: author.email is required (the publisher's e-mail); run with --author-email <e-mail> or set WORKBUDDY_AUTHOR_EMAIL`);
  }
  for (const field of ['displayName', 'profession', 'displayDescription', 'defaultInitPrompt']) if (plugin[field] !== undefined && !bilingual(plugin[field])) r.errors.push(`${where}: ${field} needs both en and zh`);
  if (bilingual(plugin.displayDescription)) {
    const length = codePoints(plugin.displayDescription.zh);
    if (length < 40 || length > 50) r.errors.push(`${where}: displayDescription.zh must be 40–50 characters (is ${length})`);
  }
  for (const field of ['tags', 'quickPrompts']) {
    if (!Array.isArray(plugin[field]) || plugin[field].length !== 3) r.errors.push(`${where}: ${field} must have exactly 3 entries`);
    else if (!plugin[field].every(bilingual)) r.errors.push(`${where}: every ${field} entry needs en and zh`);
  }
  const first = plugin.quickPrompts?.[0];
  if (first && plugin.defaultInitPrompt && (first.zh !== plugin.defaultInitPrompt.zh || first.en !== plugin.defaultInitPrompt.en)) {
    r.errors.push(`${where}: defaultInitPrompt must equal the first quickPrompts entry`);
  }
  if (nonEmpty(plugin.categoryId) && !EXPERT_CATEGORIES.includes(plugin.categoryId)) r.errors.push(`${where}: categoryId ${plugin.categoryId} is not one of ${EXPERT_CATEGORIES.join(', ')}`);

  const avatar = nonEmpty(plugin.avatar) ? pkg.files.get(plugin.avatar.replace(/^\.\//, '')) : undefined;
  if (nonEmpty(plugin.avatar) && !avatar) r.errors.push(`${where}: avatar ${plugin.avatar} is missing`);
  if (avatar) {
    const info = imageInfo(avatar);
    if (!info) r.errors.push(`${plugin.avatar}: the avatar must be a PNG or JPG`);
    else if (info.width !== 512 || info.height !== 512) r.errors.push(`${plugin.avatar}: the avatar must be 512×512 (is ${info.width}×${info.height})`);
    if (avatar.length > 500 * 1000) r.errors.push(`${plugin.avatar}: the avatar must be at most 500 KB (is ${Math.ceil(avatar.length / 1000)} KB)`);
  }

  const agents = Array.isArray(plugin.agents) ? plugin.agents.map(path => String(path).replace(/^\.\//, '')) : [];
  for (const path of agents) if (!pkg.files.has(path)) r.errors.push(`${where}: agents lists ${path}, which is missing`);
  if (nonEmpty(plugin.agentName) && !agents.includes(`agents/${plugin.agentName}.md`)) r.errors.push(`${where}: agentName ${plugin.agentName} must name agents/${plugin.agentName}.md in agents`);
  const skillNames = [];
  for (const dir of Array.isArray(plugin.skills) ? plugin.skills : []) {
    const path = `${String(dir).replace(/^\.\//, '').replace(/\/$/, '')}/SKILL.md`;
    if (!pkg.files.has(path)) { r.errors.push(`${where}: skills lists ${dir} without a SKILL.md`); continue; }
    skillNames.push(checkSkillFile(pkg, r, path).name);
  }
  for (const path of agents.filter(path => pkg.files.has(path))) {
    const { data, errors } = parseFrontmatter(r.text(path));
    for (const error of errors) r.errors.push(`${path}: ${error}`);
    requireFields(data, ['name', 'description', 'displayName', 'profession'], path, r.errors);
    const file = path.split('/').pop().replace(/\.md$/, '');
    if (nonEmpty(data.name) && data.name !== file) r.errors.push(`${path}: name ${data.name} must equal the file name ${file}`);
    if (nonEmpty(data.description) && /[\u3000-\u9fff]/.test(data.description)) r.errors.push(`${path}: description must be English (the model uses it to decide when to activate)`);
    for (const field of ['displayName', 'profession']) if (data[field] !== undefined && !bilingual(data[field])) r.errors.push(`${path}: ${field} needs en and zh`);
    if (data.tools !== undefined) r.errors.push(`${path}: developers may not declare tools; WorkBuddy assigns them`);
    if (data.maxTurns !== undefined && !/^\d+$/.test(String(data.maxTurns))) r.errors.push(`${path}: maxTurns must be a whole number`);
    for (const name of Array.isArray(data.skills) ? data.skills : []) if (!skillNames.includes(name)) r.warnings.push(`${path}: preloads Skill ${name}, which this package does not include`);
  }
  const dependencies = plugin.dependencies ?? {};
  for (const source of dependencies.connectors ?? []) {
    if (!KEBAB.test(String(source))) r.errors.push(`${where}: dependencies.connectors entry ${source} must be a connector source`);
    else if (!connectors.includes(source)) r.warnings.push(`${where}: depends on connector ${source}, which must already be listed on WorkBuddy`);
  }
  for (const path of [].concat(dependencies.mcpServers ?? [])) if (!pkg.files.has(String(path).replace(/^\.\//, ''))) r.errors.push(`${where}: dependencies.mcpServers ${path} is missing`);
  if (!pkg.files.has('README.md')) r.warnings.push('README.md is recommended');
}

/** Validates one package; `context.connectors` are the connector sources packed alongside it. */
export function validatePackage(pkg, context = {}) {
  const r = reporter(pkg);
  checkCommon(pkg, r);
  if (pkg.kind === 'connector') validateConnector(pkg, r);
  else if (pkg.kind === 'skill') validateSkill(pkg, r);
  else if (pkg.kind === 'expert') validateExpert(pkg, r, context);
  else r.errors.push(`unknown package kind ${pkg.kind}`);
  return { errors: r.errors, warnings: r.warnings };
}

export function validatePackages(packages) {
  const connectors = packages.filter(pkg => pkg.kind === 'connector').map(pkg => pkg.name);
  return packages.map(pkg => ({ pkg, ...validatePackage(pkg, { connectors }) }));
}

/** The zip of one package: everything under a top folder named after it (as the platform's templates are). */
export function zipPackage(pkg) {
  const paths = [...pkg.files.keys()].sort();
  const dirs = new Set();
  for (const path of paths) { const parts = path.split('/'); for (let depth = 1; depth < parts.length; depth++) dirs.add(`${parts.slice(0, depth).join('/')}/`); }
  const entries = [{ name: `${pkg.name}/` }, ...[...dirs].sort().map(dir => ({ name: `${pkg.name}/${dir}` })),
    ...paths.map(path => ({ name: `${pkg.name}/${path}`, data: pkg.files.get(path) }))];
  return createZip(entries.sort((a, b) => a.name.localeCompare(b.name)));
}
export const zipName = pkg => `${pkg.name}-${pkg.kind}-${pkg.version}.zip`;

/** Writes the unpacked trees and the zips; returns the written zip paths. */
export function writePackages(packages, outDir) {
  mkdirSync(outDir, { recursive: true });
  for (const entry of readdirSync(outDir)) {
    if (['connector', 'skill', 'expert'].includes(entry) || packages.some(pkg => entry.startsWith(`${pkg.name}-${pkg.kind}-`) && entry.endsWith('.zip'))) {
      rmSync(join(outDir, entry), { recursive: true, force: true });
    }
  }
  return packages.map(pkg => {
    for (const [path, data] of pkg.files) {
      const target = join(outDir, pkg.kind, pkg.name, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
    const zip = join(outDir, zipName(pkg));
    writeFileSync(zip, zipPackage(pkg));
    return zip;
  });
}

function parseArgs(argv) {
  const options = { out: OUT_DIR, authorName: process.env.WORKBUDDY_AUTHOR_NAME || 'SmartSell', authorEmail: process.env.WORKBUDDY_AUTHOR_EMAIL || '', check: false };
  for (let index = 0; index < argv.length; index++) {
    const [flag, inline] = argv[index].includes('=') ? argv[index].split(/=(.*)/s, 2) : [argv[index], undefined];
    const value = () => inline ?? argv[++index];
    if (flag === '--out') options.out = value();
    else if (flag === '--author-name') options.authorName = value();
    else if (flag === '--author-email') options.authorEmail = value();
    else if (flag === '--check') options.check = true;
    else if (flag === '--help' || flag === '-h') options.help = true;
    else throw new Error(`Unknown option ${argv[index]}`);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('node scripts/pack-workbuddy.mjs --author-email <publisher e-mail> [--author-name <name>] [--out build/workbuddy] [--check]');
    return;
  }
  const truth = await loadTruth(ROOT);
  const packages = renderPackages(truth, { authorName: options.authorName, authorEmail: options.authorEmail });
  const results = validatePackages(packages);
  let failed = false;
  for (const { pkg, errors, warnings } of results) {
    console.log(`${pkg.kind} ${pkg.name} ${pkg.version}: ${pkg.files.size} files, ${errors.length ? `${errors.length} error(s)` : 'valid'}`);
    for (const warning of warnings) console.log(`  warning: ${warning}`);
    for (const error of errors) console.error(`  error: ${error}`);
    failed ||= errors.length > 0;
  }
  if (failed) {
    console.error('\nNothing was written. Fix the errors above and run again. 沒有寫出任何檔案：請修正上面的錯誤後再執行。');
    process.exitCode = 1;
    return;
  }
  if (options.check) return;
  const outDir = resolve(ROOT, options.out);
  for (const zip of writePackages(packages, outDir)) console.log(`wrote ${zip} (${statSync(zip).size} bytes)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}

