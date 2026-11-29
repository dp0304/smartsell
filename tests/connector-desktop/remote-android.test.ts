// Android remote control over adb (core-automation-proposal step 5). No phone is attached in CI, so a fake adb answers
// with the formats real adb prints (`devices -l`, `screencap -p` PNGs, `uiautomator dump` XML) and records every
// command; the assertions check exactly what would run on the phone.
import assert from 'node:assert/strict';
import { deflateSync, crc32 } from 'node:zlib';
import { test } from 'node:test';
import {
  ADB_KEYBOARD, ADB_KEYBOARD_MISSING, ADB_MISSING, AndroidPhone, base64Chunks, currentIme, darkFraction, findAdb, imeIds, inputTextArgument, looksProtected, NON_ASCII_OFF,
  parseDevices, parseUiDump, PhoneError, pngSize, systemAdb, type Adb,
} from '../../apps/connector-desktop/src/remote/android.ts';

/** An RGBA PNG like `screencap -p`; 'black' keeps a bright status bar (the top 4 %) as a secure window would. */
function png(width: number, height: number, fill: 'noise' | 'black', filter = 1) {
  const row = (y: number) => {
    const line = Buffer.alloc(1 + width * 4);
    line[0] = 0;
    for (let x = 0; x < width; x++) {
      const bright = fill === 'noise' || y < height * 0.04;
      const v = bright ? (x * 31 + y * 17 + ((x * y) % 97)) & 0xff | 0x40 : 0;
      line[1 + x * 4] = v; line[2 + x * 4] = (v * 7) & 0xff | (bright ? 0x20 : 0); line[3 + x * 4] = (v * 13) & 0xff; line[4 + x * 4] = 255;
    }
    if (filter === 1) {   // Sub filter, as zlib-based encoders often pick
      const raw = Buffer.from(line.subarray(1));
      for (let i = raw.length - 1; i >= 4; i--) raw[i] = (raw[i] - raw[i - 4]) & 0xff;
      raw.copy(line, 1);
      line[0] = 1;
    }
    return line;
  };
  const raw = Buffer.concat(Array.from({ length: height }, (_, y) => row(y)));
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const XHS = `UI hierchary dumped to: /dev/tty<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.xingin.xhs" content-desc="" clickable="false" enabled="true" focusable="false" bounds="[0,0][1080,2400]">
<node index="1" text="" resource-id="com.xingin.xhs:id/search" class="android.widget.EditText" package="com.xingin.xhs" content-desc="搜尋" clickable="true" enabled="true" focusable="true" bounds="[40,120][900,220]" />
<node index="2" text="發布" resource-id="com.xingin.xhs:id/post" class="android.widget.Button" package="com.xingin.xhs" content-desc="" clickable="true" enabled="true" focusable="true" bounds="[440,2200][640,2340]" />
<node index="3" text="已關閉" resource-id="" class="android.widget.Button" package="com.xingin.xhs" content-desc="" clickable="true" enabled="false" focusable="true" bounds="[0,0][10,10]" />
<node index="4" text="&quot;新魚餌&quot; &amp; more" resource-id="" class="android.widget.TextView" package="com.xingin.xhs" content-desc="" clickable="false" enabled="true" focusable="false" bounds="[40,400][1040,480]" />
</node></hierarchy>`;

function fakePhone(options: { state?: string; screen?: 'noise' | 'black'; xml?: string } = {}) {
  const calls: string[][] = [];
  let xml = options.xml ?? XHS;
  const screen = png(108, 240, options.screen ?? 'noise');
  const adb: Adb = {
    async run(args) {
      calls.push(args);
      if (args[0] === 'devices') return Buffer.from(`List of devices attached\nR5CT12345   ${options.state ?? 'device'} usb:1-1 product:a54 model:SM_A546E device:a54x transport_id:3\n\n`);
      if (args.join(' ') === 'exec-out screencap -p') return screen;
      if (args.join(' ') === 'exec-out uiautomator dump /dev/tty') return Buffer.from(xml);
      return Buffer.alloc(0);
    },
  };
  const phone = new AndroidPhone({ adb, serial: 'R5CT12345', apps: () => ['com.xingin.xhs'], sleep: async () => {} });
  return { phone, calls, setXml: (value: string) => { xml = value; } };
}

test('adb devices -l: serial, state and model; unauthorized means the owner must allow USB debugging', () => {
  assert.deepEqual(parseDevices('List of devices attached\nemulator-5554 device product:sdk model:Pixel_8 device:emu\nR5CT1 unauthorized usb:1-1 transport_id:2\n'),
    [{ serial: 'emulator-5554', state: 'device', model: 'Pixel 8' }, { serial: 'R5CT1', state: 'unauthorized', model: null }]);
});

test('uiautomator dump: clickable, editable and labelled nodes with boxes; disabled ones dropped; entities decoded', () => {
  const { elements, packageName } = parseUiDump(XHS.slice(XHS.indexOf('<?xml')));
  assert.equal(packageName, 'com.xingin.xhs');
  assert.deepEqual(elements.map(element => [element.text || element.description, element.editable, element.box]), [
    ['搜尋', true, [40, 120, 860, 100]], ['發布', false, [440, 2200, 200, 140]], ['"新魚餌" & more', false, [40, 400, 1000, 80]],
  ]);
});

test('PNG size and protected-screen detection (un-filtered RGBA pixels, status bar still lit)', () => {
  assert.deepEqual(pngSize(png(108, 240, 'noise')), { width: 108, height: 240 });
  assert.equal(looksProtected(png(270, 600, 'black')), true, 'a black FLAG_SECURE frame with a status bar');
  assert.equal(looksProtected(png(270, 600, 'black', 0)), true, 'same with filter None');
  assert.equal(looksProtected(png(108, 240, 'noise')), false);
  assert.ok((darkFraction(png(270, 600, 'black')) ?? 0) > 0.95);
});

test('input text escaping; non-ASCII text is refused instead of being mangled', () => {
  assert.equal(inputTextArgument('new lure test'), 'new%slure%stest');
  assert.equal(inputTextArgument('a&b $(x)'), 'a\\&b%s\\$\\(x\\)');
  assert.throws(() => inputTextArgument('新魚餌'), (error: unknown) => error instanceof PhoneError && error.code === 'TEXT_NOT_SUPPORTED');
});

test('snapshot then tap by ref: the tap goes to the element centre; a stale ref is refused', async () => {
  const { phone, calls } = fakePhone();
  const snap = await phone.snapshot();
  assert.equal(snap.foreground, 'com.xingin.xhs');
  assert.deepEqual(snap.screen, { width: 108, height: 240 });
  const post = snap.elements.find(element => element.text === '發布')!;
  await phone.act({ kind: 'tap', ref: post.ref });
  assert.deepEqual(calls.find(args => args[1] === 'input' && args[2] === 'tap'), ['shell', 'input', 'tap', '540', '2270']);
  await assert.rejects(phone.act({ kind: 'tap', ref: 'p99' }), (error: unknown) => error instanceof PhoneError && error.code === 'STALE_REF');
});

test('type into a field, keys, swipe and launch run the expected adb commands', async () => {
  const { phone, calls } = fakePhone();
  const snap = await phone.snapshot();
  await phone.act({ kind: 'type', ref: snap.elements[0].ref, text: 'fishing lure' });
  await phone.act({ kind: 'key', key: 'back' });
  await phone.act({ kind: 'swipe', from: [540, 1800], to: [540, 600], ms: 400 });
  await phone.act({ kind: 'launch', package: 'com.xingin.xhs' });
  const commands = calls.filter(args => args[0] === 'shell').map(args => args.slice(1).join(' '));
  assert.deepEqual(commands, ['input tap 470 170', 'input text fishing%slure', 'input keyevent KEYCODE_BACK', 'input swipe 540 1800 540 600 400',
    'monkey -p com.xingin.xhs -c android.intent.category.LAUNCHER 1']);
});

test('an app the owner did not allow: launch is refused without touching the phone; in the foreground it goes home', async () => {
  const { phone, calls, setXml } = fakePhone();
  await assert.rejects(phone.act({ kind: 'launch', package: 'com.tencent.mm' }), (error: unknown) => error instanceof PhoneError && error.code === 'APP_NOT_ALLOWED');
  assert.equal(calls.filter(args => args[1] === 'monkey').length, 0);
  setXml(XHS.replaceAll('com.xingin.xhs', 'com.tencent.mm'));
  await assert.rejects(phone.snapshot(), (error: unknown) => error instanceof PhoneError && error.code === 'APP_NOT_ALLOWED');
  assert.deepEqual(calls.at(-1), ['shell', 'input', 'keyevent', 'KEYCODE_HOME']);
});

test('a protected screen and an unauthorized phone hand over to the owner', async () => {
  await assert.rejects(fakePhone({ screen: 'black' }).phone.snapshot(), (error: unknown) => error instanceof PhoneError && error.code === 'PROTECTED_SCREEN');
  await assert.rejects(fakePhone({ state: 'unauthorized' }).phone.snapshot(), (error: unknown) => error instanceof PhoneError && error.code === 'UNAUTHORIZED');
});

test('adb is found where an App opened from Finder or the Start menu cannot see it, and a missing adb says how to install it', async () => {
  const has = (...paths: string[]) => (path: string) => paths.includes(path);
  // Finder gives the App a short PATH: Homebrew's adb is still found.
  assert.equal(findAdb({ PATH: '/usr/bin:/bin' }, 'darwin', has('/opt/homebrew/bin/adb'), '/Users/you'), '/opt/homebrew/bin/adb');
  assert.equal(findAdb({ PATH: '/usr/bin:/bin' }, 'darwin', has('/Users/you/Library/Android/sdk/platform-tools/adb'), '/Users/you'),
    '/Users/you/Library/Android/sdk/platform-tools/adb');
  // PATH first, then SMARTSELL_ADB overrides everything that exists.
  assert.equal(findAdb({ PATH: '/opt/tools:/usr/bin' }, 'linux', has('/opt/tools/adb', '/usr/bin/adb'), '/home/you'), '/opt/tools/adb');
  assert.equal(findAdb({ PATH: '/opt/tools', SMARTSELL_ADB: '/x/adb' }, 'linux', has('/opt/tools/adb', '/x/adb'), '/home/you'), '/x/adb');
  const local = 'C:\\Users\\you\\AppData\\Local';
  assert.equal(findAdb({ Path: 'C:\\Windows', LOCALAPPDATA: local }, 'win32', has(`${local}\\Microsoft\\WinGet\\Links\\adb.exe`), 'C:\\Users\\you'),
    `${local}\\Microsoft\\WinGet\\Links\\adb.exe`);
  assert.equal(findAdb({ PATH: '/usr/bin' }, 'darwin', () => false, '/Users/you'), null);
  // No adb anywhere: the phone engine answers with what to install, not "spawn adb ENOENT".
  await assert.rejects(systemAdb('/nonexistent/smartsell-test/adb').run(['devices']),
    (error: PhoneError) => error.code === 'ADB_FAILED' && error.message === ADB_MISSING);
});

// ---------- Non-ASCII text through ADBKeyboard (design E58) ----------
const GBOARD = 'com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME';
const xmlText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * A phone whose `ime` and `settings` answer like Android's and whose ADBKeyboard commits ADB_INPUT_B64 broadcasts into
 * the focused field — only while it is the selected input method, as the real app does.
 */
function imePhone(options: { installed?: boolean; enabled?: boolean; current?: string | null; allowed?: boolean; password?: boolean;
  fail?: (command: string) => boolean; ignoreSetTo?: string } = {}) {
  const calls: string[][] = [];
  const state = {
    installed: [GBOARD, ...(options.installed === false ? [] : [ADB_KEYBOARD.ime])],
    enabled: new Set([GBOARD, ...(options.enabled ? [ADB_KEYBOARD.ime] : [])]),
    current: options.current === undefined ? GBOARD : options.current,
    field: '',
  };
  const xml = () => `UI hierchary dumped to: /dev/tty<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.xingin.xhs" content-desc="" clickable="false" enabled="true" focusable="false" bounds="[0,0][1080,2400]">
<node index="1" text="${xmlText(state.field)}" resource-id="com.xingin.xhs:id/title" class="android.widget.EditText" package="com.xingin.xhs" content-desc="標題" clickable="true" enabled="true" focusable="true" focused="true" password="${options.password === true}" bounds="[40,120][900,220]" />
</node></hierarchy>`;
  const screen = png(108, 240, 'noise');
  const adb: Adb = {
    async run(args) {
      calls.push(args);
      if (args[0] === 'devices') return Buffer.from('List of devices attached\nR5CT12345   device usb:1-1 model:SM_A546E\n\n');
      if (args.join(' ') === 'exec-out screencap -p') return screen;
      if (args.join(' ') === 'exec-out uiautomator dump /dev/tty') return Buffer.from(xml());
      const command = args.slice(1).join(' ');
      if (options.fail?.(command)) throw new PhoneError('ADB_FAILED', 'error: closed');
      const [tool, verb, ...rest] = args.slice(1);
      const id = rest.at(-1)!;
      if (command === 'ime list -a -s') return Buffer.from(`${state.installed.join('\n')}\n`);
      if (command === 'ime list -s') return Buffer.from(`${[...state.enabled].join('\r\n')}\r\n`);
      if (command === 'settings get secure default_input_method') return Buffer.from(`${state.current ?? 'null'}\n`);
      if (tool === 'ime' && verb === 'enable') { if (state.installed.includes(id)) state.enabled.add(id); return Buffer.from(`Input method ${id}: now enabled\n`); }
      if (tool === 'ime' && verb === 'disable') {
        state.enabled.delete(id);
        if (state.current === id) state.current = [...state.enabled][0] ?? null;
        return Buffer.from(`Input method ${id}: now disabled\n`);
      }
      if (tool === 'ime' && verb === 'set') {
        // Android prints the refusal and still exits 0, so only reading the setting back tells.
        if (!state.enabled.has(id) || id === options.ignoreSetTo) return Buffer.from(`Unknown input method ${id} cannot be selected for user #0\n`);
        state.current = id;
        return Buffer.from(`Input method ${id} selected for user #0\n`);
      }
      if (tool === 'am' && verb === 'broadcast') {
        assert.deepEqual(args.slice(1, 8), ['am', 'broadcast', '-a', 'ADB_INPUT_B64', '-p', 'com.android.adbkeyboard', '--es']);
        assert.equal(args[8], 'msg');
        if (state.current === ADB_KEYBOARD.ime) state.field += Buffer.from(args[9], 'base64').toString('utf8');
        return Buffer.from('Broadcasting: Intent { act=ADB_INPUT_B64 flg=0x400000 pkg=com.android.adbkeyboard (has extras) }\nBroadcast completed: result=0\n');
      }
      if (tool === 'input' && verb === 'text') { state.field += rest[0].replaceAll('%s', ' ').replace(/\\(.)/g, '$1'); return Buffer.alloc(0); }
      return Buffer.alloc(0);
    },
  };
  const phone = new AndroidPhone({ adb, serial: 'R5CT12345', apps: () => ['com.xingin.xhs'], adbKeyboard: () => options.allowed ?? true, sleep: async () => {} });
  /** The phone-changing commands, without the snapshot's own adb calls. */
  const shell = () => calls.filter(args => args[0] === 'shell').map(args => args.slice(1).join(' '));
  return { phone, calls, state, shell };
}

test('ADBKeyboard ids: ime list -s lines and the current input method ("null" when none) are parsed', () => {
  assert.deepEqual(imeIds(`${GBOARD}\r\n${ADB_KEYBOARD.ime}\r\n\r\n`), [GBOARD, ADB_KEYBOARD.ime]);
  assert.equal(currentIme(`${GBOARD}\n`), GBOARD);
  assert.equal(currentIme('null\n'), null);
  assert.equal(currentIme(''), null);
  // The id and action ADBKeyboard documents (README and AdbIME.java); the text goes only to its package.
  assert.deepEqual(ADB_KEYBOARD, { ime: 'com.android.adbkeyboard/.AdbIME', package: 'com.android.adbkeyboard', base64Action: 'ADB_INPUT_B64', project: 'https://github.com/senzhk/ADBKeyBoard' });
});

test('base64 chunks: short enough for old adb, never split a character, and decode back to the text one by one', () => {
  const text = '新路亞實測 🎣 #fishing 夜釣 👨‍👩‍👧 '.repeat(30);
  const chunks = base64Chunks(text, 64);
  assert.ok(chunks.length > 10);
  assert.ok(chunks.every(chunk => chunk.length <= 64 && /^[A-Za-z0-9+/]+=*$/.test(chunk)), 'shell-safe and within the limit');
  const decoded = chunks.map(chunk => Buffer.from(chunk, 'base64').toString('utf8'));
  assert.ok(decoded.every(part => !part.includes('�') && Buffer.from(part, 'utf8').toString('base64').length <= 64), 'each chunk is whole UTF-8');
  assert.equal(decoded.join(''), text);
  assert.deepEqual(base64Chunks('新魚餌'), [Buffer.from('新魚餌').toString('base64')]);
  assert.deepEqual(base64Chunks(''), []);
  assert.ok(base64Chunks('字'.repeat(2000)).every(chunk => chunk.length <= 600), 'the default stays under 600 characters per command');
});

test('Chinese text: remember the keyboard, enable and select ADBKeyboard, send base64, switch back and disable it again; the field reads back', async () => {
  const { phone, shell, state } = imePhone();
  const snap = await phone.snapshot();
  const result = await phone.act({ kind: 'type', ref: snap.elements[0].ref, text: '新路亞實測 🎣' });
  const b64 = Buffer.from('新路亞實測 🎣', 'utf8').toString('base64');
  assert.deepEqual(shell(), [
    'ime list -a -s', 'ime list -s', 'settings get secure default_input_method',
    `ime enable ${ADB_KEYBOARD.ime}`, `ime set ${ADB_KEYBOARD.ime}`, 'settings get secure default_input_method',
    'input tap 470 170',
    `am broadcast -a ADB_INPUT_B64 -p com.android.adbkeyboard --es msg ${b64}`,
    `ime set ${GBOARD}`, `ime disable ${ADB_KEYBOARD.ime}`, 'settings get secure default_input_method',
  ]);
  assert.equal(state.current, GBOARD, 'the owner\'s keyboard is back');
  assert.ok(!state.enabled.has(ADB_KEYBOARD.ime), 'ADBKeyboard is disabled again, as it was');
  assert.deepEqual(result.typed, { method: 'adb_keyboard', keyboard_restored: true, field_text: '新路亞實測 🎣', matches: true });
  assert.equal(result.warning, undefined);
});

test('long text goes in several broadcasts; an owner who keeps ADBKeyboard enabled or selected is left as they were', async () => {
  const text = '這支新路亞在夜釣時的表現很穩定，'.repeat(40);   // 640 characters, 1920 bytes of UTF-8
  const enabled = imePhone({ enabled: true });
  const result = await enabled.phone.act({ kind: 'type', text });
  assert.equal(enabled.shell().filter(command => command.startsWith('am broadcast')).length, base64Chunks(text).length);
  assert.ok(base64Chunks(text).length >= 4);
  assert.equal(enabled.state.field, text);
  assert.equal(result.typed?.matches, true);
  assert.ok(!enabled.shell().some(command => command.startsWith('ime enable') || command.startsWith('ime disable')), 'already enabled: not touched');
  assert.equal(enabled.state.current, GBOARD);

  const selected = imePhone({ enabled: true, current: ADB_KEYBOARD.ime });
  await selected.phone.act({ kind: 'type', text: '夜釣' });
  assert.ok(!selected.shell().some(command => /^ime (enable|set|disable)/.test(command)), 'already the keyboard: no switch, no restore');
  assert.equal(selected.state.current, ADB_KEYBOARD.ime);
  assert.equal(selected.state.field, '夜釣');
});

test('ASCII text still uses input text and never touches the keyboard, even with ADBKeyboard allowed', async () => {
  const { phone, shell } = imePhone();
  const result = await phone.act({ kind: 'type', text: 'fishing lure' });
  assert.deepEqual(shell(), ['input text fishing%slure']);
  assert.deepEqual(result.typed, { method: 'input_text', field_text: 'fishing lure', matches: true });
});

test('the keyboard is switched back even when typing fails half-way, and the error says what may be in the field', async () => {
  let broadcasts = 0;
  const { phone, shell, state } = imePhone({ fail: command => command.startsWith('am broadcast') && ++broadcasts === 2 });
  const text = '夜'.repeat(400);   // 1200 bytes: three broadcasts
  await assert.rejects(phone.act({ kind: 'type', text }), (error: PhoneError) => error.code === 'ADB_KEYBOARD_FAILED'
    && /stopped after 1 of 3 parts/.test(error.message) && /take a snapshot/.test(error.message));
  assert.deepEqual(shell().slice(-3), [`ime set ${GBOARD}`, `ime disable ${ADB_KEYBOARD.ime}`, 'settings get secure default_input_method']);
  assert.equal(state.current, GBOARD);
  assert.ok(!state.enabled.has(ADB_KEYBOARD.ime));
});

test('a phone that refuses to switch: nothing is typed, the keyboard is checked and restored, and the error says what to try', async () => {
  const { phone, shell, state } = imePhone({ ignoreSetTo: ADB_KEYBOARD.ime });
  await assert.rejects(phone.act({ kind: 'type', text: '夜釣' }), (error: PhoneError) => error.code === 'ADB_KEYBOARD_FAILED'
    && /Nothing was typed/.test(error.message) && /USB debugging \(Security settings\)/.test(error.message) && error.message.length <= 500);
  assert.ok(!shell().some(command => command.startsWith('am broadcast')));
  assert.equal(state.field, '');
  assert.equal(state.current, GBOARD);
  assert.ok(!state.enabled.has(ADB_KEYBOARD.ime), 'enabled for the attempt, disabled again');
});

test('the owner\'s keyboard cannot be selected again: the text is typed and the snapshot carries a warning for the owner', async () => {
  const { phone, state } = imePhone({ fail: command => command === `ime set ${GBOARD}` || command.startsWith('ime disable') });
  const result = await phone.act({ kind: 'type', text: '夜釣' });
  assert.equal(state.field, '夜釣');
  assert.equal(result.typed?.keyboard_restored, false);
  assert.match(result.warning ?? '', /could not be switched back to com\.google\.android\.inputmethod\.latin.*ADBKeyboard shows no keys.*keyboard settings/);
});

test('ADBKeyboard missing: a clear error says how to install it and that ASCII still works; the keyboard is not touched', async () => {
  const { phone, shell } = imePhone({ installed: false });
  await assert.rejects(phone.act({ kind: 'type', text: '新魚餌' }), (error: PhoneError) => error.code === 'ADB_KEYBOARD_MISSING' && error.message === ADB_KEYBOARD_MISSING);
  assert.deepEqual(shell(), ['ime list -a -s']);
  assert.match(ADB_KEYBOARD_MISSING, /github\.com\/senzhk\/ADBKeyBoard\/releases/);
  assert.match(ADB_KEYBOARD_MISSING, /adb install/);
  assert.match(ADB_KEYBOARD_MISSING, /keyboard settings/);
  assert.match(ADB_KEYBOARD_MISSING, /ASCII text still works/);
  assert.ok(ADB_KEYBOARD_MISSING.length <= 500, 'the hub keeps 500 characters of a Worker error');
});

test('ADBKeyboard not allowed for this machine (off by default): non-ASCII is refused before any adb command', async () => {
  const { phone, shell } = imePhone({ allowed: false });
  await assert.rejects(phone.act({ kind: 'type', text: '新魚餌' }), (error: PhoneError) => error.code === 'TEXT_NOT_SUPPORTED' && error.message === NON_ASCII_OFF);
  assert.deepEqual(shell(), []);
  // A Worker that predates the setting (no adbKeyboard option) behaves the same.
  const { phone: old, calls } = fakePhone();
  await assert.rejects(old.act({ kind: 'type', text: '新魚餌' }), (error: PhoneError) => error.code === 'TEXT_NOT_SUPPORTED');
  assert.equal(calls.filter(args => args[0] === 'shell').length, 0);
  assert.ok(NON_ASCII_OFF.length <= 500 && /ASCII text still works/.test(NON_ASCII_OFF));
});

test('read back: a password field is not read; the uiautomator dump lists editable fields with their whole text', async () => {
  const { phone } = imePhone({ password: true });
  const result = await phone.act({ kind: 'type', text: '密碼' });
  assert.deepEqual(result.typed, { method: 'adb_keyboard', keyboard_restored: true, field_text: null, matches: null });
  const long = 'x'.repeat(300);
  const { fields } = parseUiDump(`<node class="android.widget.EditText" text="${long}" focused="true" enabled="true" bounds="[0,0][10,10]" />`);
  assert.deepEqual(fields, [{ box: [0, 0, 10, 10], text: long, focused: true, password: false }]);
});
