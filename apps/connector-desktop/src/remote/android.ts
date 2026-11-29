// Android phone remote control over plain adb (core-automation-proposal §4, step 5): the phone is plugged into this
// machine (USB debugging allowed on the phone), and the owner's Agent looks at the screen and acts one step at a time —
// the same shape as the browser sessions (sessions.ts). adb is Apache-2.0 platform tooling; mobilecli is not used
// because of its FSL-1.1 licence (see the proposal's §4.1 correction).
//
// Boundaries:
// - only apps the owner allowed for this phone (package names; the launcher and SmartSell's own checks excepted);
// - a protected screen (FLAG_SECURE: payment, some sign-in pages) screenshots black: stop and hand it to the owner;
// - every step answers with a fresh snapshot; element refs are valid until the next snapshot;
// - `input text` types ASCII only. Other text (Chinese, emoji) goes through ADBKeyboard (design E58) when the owner
//   installed it on the phone and allowed it for this machine: the phone's keyboard is switched to it for that one step
//   and always switched back.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { inflateSync } from 'node:zlib';

export interface Adb {
  /** Runs `adb -s <serial> <args>` (or `adb <args>` without a serial) and returns stdout as bytes. */
  run(args: string[], options?: { serial?: string; timeoutMs?: number }): Promise<Buffer>;
}

/** What to tell the owner when this machine has no adb; like the other engine messages it goes to the Agent, in English. */
export const ADB_MISSING = 'adb (Android platform-tools) is not installed on this machine. Ask the owner to install it there '
  + '(macOS: brew install android-platform-tools; Windows: winget install Google.PlatformTools; or set SMARTSELL_ADB to the adb path), '
  + 'then try again. The Worker does not need a restart.';

/**
 * Where adb is on this machine. An App opened from Finder or the Start menu does not get the terminal's PATH, so besides
 * PATH this looks where Homebrew, the Android SDK (Android Studio) and winget put it. SMARTSELL_ADB wins when it exists.
 */
export function findAdb(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync,
  home = homedir()): string | null {
  const { join, delimiter } = platform === 'win32' ? win32 : posix;
  const exe = platform === 'win32' ? 'adb.exe' : 'adb';
  const sdks = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT].filter((dir): dir is string => !!dir).map(dir => join(dir, 'platform-tools', exe));
  const usual = platform === 'darwin' ? ['/opt/homebrew/bin/adb', '/usr/local/bin/adb', join(home, 'Library', 'Android', 'sdk', 'platform-tools', 'adb')]
    : platform === 'win32' ? [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', exe),
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', exe)].filter((path): path is string => !!path)
      : ['/usr/bin/adb', join(home, 'Android', 'Sdk', 'platform-tools', 'adb')];
  const onPath = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, exe));
  const candidates = [...(env.SMARTSELL_ADB ? [env.SMARTSELL_ADB] : []), ...onPath, ...sdks, ...usual];
  return candidates.find(path => exists(path)) ?? null;
}

/** adb on this machine, looked up again on every call so installing it later needs no Worker restart. */
export function systemAdb(executable?: string): Adb {
  return {
    run: (args, options = {}) => new Promise((resolve, reject) => {
      const adb = executable ?? findAdb();
      if (!adb) { reject(new PhoneError('ADB_FAILED', ADB_MISSING)); return; }
      execFile(adb, [...(options.serial ? ['-s', options.serial] : []), ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: options.timeoutMs ?? 20_000, windowsHide: true },
        (error, stdout, stderr) => {
          if (!error) { resolve(stdout); return; }
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') { reject(new PhoneError('ADB_FAILED', ADB_MISSING)); return; }
          reject(new PhoneError('ADB_FAILED', (stderr.toString('utf8').trim() || error.message).slice(0, 300)));
        });
    }),
  };
}

export class PhoneError extends Error {
  constructor(readonly code: 'ADB_FAILED' | 'NO_DEVICE' | 'UNAUTHORIZED' | 'APP_NOT_ALLOWED' | 'STALE_REF' | 'INVALID_ACTION' | 'PROTECTED_SCREEN' | 'TEXT_NOT_SUPPORTED'
    | 'ADB_KEYBOARD_MISSING' | 'ADB_KEYBOARD_FAILED', message: string) {
    super(message); this.name = 'PhoneError';
  }
}

export interface AndroidDevice { serial: string; state: 'device' | 'unauthorized' | 'offline' | string; model: string | null }

/** `adb devices -l` → devices; `unauthorized` means the owner still has to allow USB debugging on the phone. */
export function parseDevices(output: string): AndroidDevice[] {
  return output.split('\n').slice(1).map(line => line.trim()).filter(Boolean).map(line => {
    const [serial, state, ...rest] = line.split(/\s+/);
    const model = rest.find(item => item.startsWith('model:'))?.slice(6).replaceAll('_', ' ') ?? null;
    return { serial, state, model };
  });
}

export interface PhoneElement { ref: string; text: string; description: string; resource_id: string; class: string; clickable: boolean; editable: boolean; box: [number, number, number, number] }

const attr = (tag: string, name: string) => {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? match[1].replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&') : '';
};

/** A text field on the screen with its whole text, kept to read typed text back (not sent to the Agent). */
export interface PhoneField { box: [number, number, number, number]; text: string; focused: boolean; password: boolean }

/**
 * uiautomator's XML dump → the elements an Agent can act on (clickable, editable or labelled), in document order, and
 * the editable fields with their untruncated text for reading typed text back.
 */
export function parseUiDump(xml: string, limit = 200): { elements: Omit<PhoneElement, 'ref'>[]; packageName: string | null; fields: PhoneField[] } {
  const elements: Omit<PhoneElement, 'ref'>[] = [];
  const fields: PhoneField[] = [];
  let packageName: string | null = null;
  for (const match of xml.matchAll(/<node\b[^>]*?>/g)) {
    const tag = match[0];
    packageName ??= attr(tag, 'package') || null;
    const bounds = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(attr(tag, 'bounds'));
    if (!bounds) continue;
    const [x1, y1, x2, y2] = bounds.slice(1).map(Number);
    if (x2 <= x1 || y2 <= y1) continue;
    const text = attr(tag, 'text'), description = attr(tag, 'content-desc'), className = attr(tag, 'class');
    const clickable = attr(tag, 'clickable') === 'true' || attr(tag, 'long-clickable') === 'true';
    const editable = /EditText/.test(className) || attr(tag, 'focusable') === 'true' && /edit|search/i.test(attr(tag, 'resource-id'));
    if (!clickable && !editable && !text && !description) continue;
    if (attr(tag, 'enabled') === 'false') continue;
    const box: [number, number, number, number] = [x1, y1, x2 - x1, y2 - y1];
    if (editable && fields.length < 50) fields.push({ box, text: text.slice(0, 5000), focused: attr(tag, 'focused') === 'true', password: attr(tag, 'password') === 'true' });
    if (elements.length >= limit) continue;
    elements.push({ text: text.slice(0, 120), description: description.slice(0, 120), resource_id: attr(tag, 'resource-id'), class: className, clickable, editable, box });
  }
  return { elements, packageName, fields };
}

/** PNG width/height from the IHDR chunk. */
export function pngSize(png: Buffer) {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw new PhoneError('ADB_FAILED', 'The phone did not return a PNG screenshot.');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/**
 * Share of near-black pixels (each of R, G, B below 16) in an 8-bit RGB or RGBA, non-interlaced PNG — what
 * `screencap -p` writes. Rows are un-filtered per the PNG spec (None, Sub, Up, Average, Paeth). null for other formats.
 */
export function darkFraction(png: Buffer): number | null {
  const { width, height } = pngSize(png);
  const bitDepth = png[24], colorType = png[25], interlace = png[28];
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (bitDepth !== 8 || !channels || interlace !== 0) return null;
  const idat: Buffer[] = [];
  for (let offset = 8; offset + 8 <= png.length;) {
    const length = png.readUInt32BE(offset), type = png.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT') idat.push(png.subarray(offset + 8, offset + 8 + length));
    if (type === 'IEND') break;
    offset += 12 + length;
  }
  const data = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  let previous = Buffer.alloc(stride), dark = 0;
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1), filter = data[start];
    const line = Buffer.from(data.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? line[i - channels] : 0, up = previous[i], upLeft = i >= channels ? previous[i - channels] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
        add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      line[i] = (line[i] + add) & 0xff;
    }
    for (let x = 0; x < stride; x += channels) if (line[x] < 16 && line[x + 1] < 16 && line[x + 2] < 16) dark++;
    previous = line;
  }
  return dark / (width * height);
}

/**
 * A FLAG_SECURE window (payment, some sign-in screens) screenshots black; the status bar may still show. Treat a frame
 * that is at least 92 % near-black as protected and hand it to the owner.
 */
export function looksProtected(png: Buffer) {
  const fraction = darkFraction(png);
  return fraction !== null && fraction >= 0.92;
}

const ascii = /^[\x20-\x7e]*$/;
/** Whether adb's own `input text` can type this (printable ASCII); anything else needs ADBKeyboard. */
export const typableWithInputText = (text: string) => ascii.test(text);

/** Non-ASCII text while the owner has not allowed ADBKeyboard for this machine (E58). */
export const NON_ASCII_OFF = 'adb can only type ASCII; this text has other characters (Chinese, emoji or line breaks). '
  + 'The owner has not allowed SmartSell to switch this phone\'s keyboard to ADBKeyboard (machine page > remote control in the web app). '
  + 'Ask the owner to allow it there, or to type this text on the phone. ASCII text still works.';

/** `input text` escaping: spaces become %s and shell metacharacters are backslash-escaped. */
export function inputTextArgument(text: string) {
  if (!typableWithInputText(text)) throw new PhoneError('TEXT_NOT_SUPPORTED', NON_ASCII_OFF);
  return text.replace(/([\\"'`$&|;<>()*?#~!{}[\]])/g, '\\$1').replaceAll(' ', '%s');
}

/**
 * ADBKeyboard (https://github.com/senzhk/ADBKeyBoard, GPL-2.0, a third-party app): an Android input method that commits
 * the text it receives in a broadcast. The owner installs it on the phone; SmartSell never bundles or installs it and
 * only talks to it over adb: `ime` to switch to it and back, and `am broadcast -a ADB_INPUT_B64 --es msg <base64 UTF-8>`
 * (the action and extra in its README and AdbIME.java), addressed to its package so no other app receives the text.
 */
export const ADB_KEYBOARD = {
  ime: 'com.android.adbkeyboard/.AdbIME',
  package: 'com.android.adbkeyboard',
  base64Action: 'ADB_INPUT_B64',
  project: 'https://github.com/senzhk/ADBKeyBoard',
} as const;

/** The owner allowed ADBKeyboard but it is not on the phone (E58): what to install, and that ASCII still works. */
export const ADB_KEYBOARD_MISSING = `ADBKeyboard is not installed on this phone, so this text (Chinese, emoji or line breaks) cannot be typed. `
  + `Ask the owner to install its APK from ${ADB_KEYBOARD.project}/releases (adb install <apk>, a third-party GPL-2.0 app). `
  + 'SmartSell enables it through adb by itself; the owner can also enable it in the phone\'s keyboard settings. ASCII text still works.';

/**
 * UTF-8 text → base64 chunks of at most `maxBase64` characters. ADBKeyboard decodes every broadcast on its own, so a
 * chunk never splits a character (code point); keeping each command short also keeps it under old adb's 4 KB limit.
 */
export function base64Chunks(text: string, maxBase64 = 600): string[] {
  const maxBytes = Math.max(4, Math.floor(maxBase64 / 4) * 3);
  const chunks: string[] = [];
  let current: Buffer[] = [], size = 0;
  for (const character of text) {
    const bytes = Buffer.from(character, 'utf8');
    if (size + bytes.length > maxBytes && size) { chunks.push(Buffer.concat(current).toString('base64')); current = []; size = 0; }
    current.push(bytes); size += bytes.length;
  }
  if (size) chunks.push(Buffer.concat(current).toString('base64'));
  return chunks;
}

/** `ime list -s` output → input method ids, one per line. */
export const imeIds = (output: string) => output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
/** `settings get secure default_input_method` → the current input method, or null when the phone has none set. */
export const currentIme = (output: string) => { const value = output.trim(); return value && value !== 'null' ? value : null; };

/** What happened to a `type` step, read back from the next snapshot. */
export interface TypedText {
  method: 'input_text' | 'adb_keyboard';
  /** The field's text after typing (null when no field could be found or it is a password field). */
  field_text: string | null;
  /** Whether the field now contains the typed text; null when it could not be read back. */
  matches: boolean | null;
  /** adb_keyboard only: whether the owner's own keyboard is back. false: tell the owner to pick it again in the phone's settings. */
  keyboard_restored?: boolean;
}

export const KEYS: Record<string, string> = {
  back: 'KEYCODE_BACK', home: 'KEYCODE_HOME', enter: 'KEYCODE_ENTER', delete: 'KEYCODE_DEL', app_switch: 'KEYCODE_APP_SWITCH', search: 'KEYCODE_SEARCH',
};

export type PhoneAction =
  | { kind: 'tap'; ref?: string; x?: number; y?: number }
  | { kind: 'long_press'; ref?: string; x?: number; y?: number; ms?: number }
  | { kind: 'swipe'; from: [number, number]; to: [number, number]; ms?: number }
  | { kind: 'type'; text: string; ref?: string }
  | { kind: 'key'; key: keyof typeof KEYS }
  | { kind: 'launch'; package: string }
  | { kind: 'wait'; ms: number };

export interface PhoneSnapshot {
  serial: string; foreground: string | null; screen: { width: number; height: number };
  elements: PhoneElement[];
  /** `scale`: image pixels per screen pixel; tap x,y are screen pixels (image x / scale). */
  screenshot: { mime: string; base64: string; scale: number }; taken_at: string;
  /** After a `type` step: how it was typed and whether the field reads back the text. */
  typed?: TypedText;
  /** Something the Agent must tell the owner (for example, the phone's keyboard could not be switched back). */
  warning?: string;
}

export interface AndroidPhoneOptions {
  adb: Adb;
  serial: string;
  /** Apps (package names) the owner allowed on this phone. */
  apps(): readonly string[];
  /** Whether the owner allowed switching this phone's keyboard to ADBKeyboard for non-ASCII text (E58; off by default). */
  adbKeyboard?(): boolean;
  /** Turns the PNG into what the Agent gets (the App scales it and encodes JPEG with Electron's nativeImage). */
  encode?(png: Buffer): Promise<{ mime: string; bytes: Buffer; width?: number }>;
  sleep(ms: number): Promise<void>;
  now?(): number;
}

/** Apps that are always fine to be on: the home screen and system UI (lock screen, notification shade). */
const ALWAYS_ALLOWED = [/launcher/i, /^com\.android\.systemui$/, /^com\.google\.android\.apps\.nexuslauncher$/];

export class AndroidPhone {
  #refs = new Map<string, [number, number]>();
  #fields: PhoneField[] = [];
  constructor(private readonly options: AndroidPhoneOptions) {}

  #adb(args: string[], timeoutMs?: number) { return this.options.adb.run(args, { serial: this.options.serial, timeoutMs }); }

  appAllowed(packageName: string | null) {
    if (!packageName) return true;
    return ALWAYS_ALLOWED.some(pattern => pattern.test(packageName)) || this.options.apps().includes(packageName);
  }

  async state(): Promise<AndroidDevice | undefined> {
    const devices = parseDevices((await this.options.adb.run(['devices', '-l'])).toString('utf8'));
    return devices.find(device => device.serial === this.options.serial);
  }

  async #ready() {
    const device = await this.state();
    if (!device) throw new PhoneError('NO_DEVICE', 'The phone is not connected to this machine (check the USB cable).');
    if (device.state === 'unauthorized') throw new PhoneError('UNAUTHORIZED', 'Allow USB debugging on the phone (a prompt is on its screen), then try again.');
    if (device.state !== 'device') throw new PhoneError('NO_DEVICE', `The phone is ${device.state}.`);
  }

  async snapshot(): Promise<PhoneSnapshot> {
    await this.#ready();
    const png = await this.#adb(['exec-out', 'screencap', '-p'], 30_000);
    if (looksProtected(png)) {
      this.#refs.clear();
      throw new PhoneError('PROTECTED_SCREEN', 'The phone shows a protected screen (payment, sign-in or a secure app). Ask the owner to handle it on the phone.');
    }
    const xml = (await this.#adb(['exec-out', 'uiautomator', 'dump', '/dev/tty'], 30_000)).toString('utf8');
    const { elements, packageName, fields } = parseUiDump(xml.slice(xml.indexOf('<?xml')));
    this.#fields = fields;
    if (!this.appAllowed(packageName)) {
      this.#refs.clear();
      await this.#adb(['shell', 'input', 'keyevent', KEYS.home]).catch(() => {});
      throw new PhoneError('APP_NOT_ALLOWED', `${packageName} is not in the apps the owner allowed for this phone; went back to the home screen.`);
    }
    const screen = pngSize(png);
    const shot = this.options.encode ? await this.options.encode(png) : { mime: 'image/png', bytes: png };
    this.#refs = new Map();
    const listed = elements.map((element, index) => {
      const ref = `p${index + 1}`;
      this.#refs.set(ref, [element.box[0] + element.box[2] / 2, element.box[1] + element.box[3] / 2]);
      return { ref, ...element };
    });
    return { serial: this.options.serial, foreground: packageName, screen, elements: listed,
      screenshot: { mime: shot.mime, base64: shot.bytes.toString('base64'), scale: 'width' in shot && shot.width ? shot.width / screen.width : 1 }, taken_at: new Date(this.options.now?.() ?? Date.now()).toISOString() };
  }

  #point(action: { ref?: string; x?: number; y?: number }): [number, number] {
    if (action.ref) {
      const point = this.#refs.get(action.ref);
      if (!point) throw new PhoneError('STALE_REF', `${action.ref} is not on the last snapshot. Take a new snapshot and use its refs.`);
      return [Math.round(point[0]), Math.round(point[1])];
    }
    if (!Number.isFinite(action.x) || !Number.isFinite(action.y) || action.x! < 0 || action.y! < 0) throw new PhoneError('INVALID_ACTION', 'Needs a ref or x and y in screen pixels.');
    return [Math.round(action.x!), Math.round(action.y!)];
  }

  async #shell(...args: string[]) { return (await this.#adb(['shell', ...args])).toString('utf8'); }
  async #currentIme() { return currentIme(await this.#shell('settings', 'get', 'secure', 'default_input_method')); }

  /**
   * Non-ASCII text through ADBKeyboard (E58): remember the phone's keyboard, enable and select ADBKeyboard, tap the field,
   * send the text in base64 chunks, and switch back to the owner's keyboard whatever happened. Returns a warning for the
   * owner when the keyboard could not be switched back; throws when the text could not be typed.
   */
  async #typeWithAdbKeyboard(text: string, at: [number, number] | undefined): Promise<string | null> {
    const { ime } = ADB_KEYBOARD;
    if (!imeIds(await this.#shell('ime', 'list', '-a', '-s')).includes(ime)) throw new PhoneError('ADB_KEYBOARD_MISSING', ADB_KEYBOARD_MISSING);
    const wasEnabled = imeIds(await this.#shell('ime', 'list', '-s')).includes(ime);
    const previous = await this.#currentIme();
    const switching = previous !== ime;
    const chunks = base64Chunks(text);
    let sent = 0, failure: PhoneError | undefined;
    try {
      if (switching) {
        try {
          if (!wasEnabled) await this.#shell('ime', 'enable', ime);
          await this.#shell('ime', 'set', ime);
          const now = await this.#currentIme();
          if (now !== ime) throw new Error(`the keyboard is still ${now ?? 'unset'}`);
        } catch (error) {
          throw new PhoneError('ADB_KEYBOARD_FAILED', `The phone did not switch its keyboard to ADBKeyboard (${errorText(error)}). Nothing was typed. `
            + 'Some phones (Xiaomi, OPPO, vivo) also need "USB debugging (Security settings)" or similar on in developer options; the owner can also enable ADBKeyboard in the phone\'s keyboard settings. Then try again.');
        }
        await this.options.sleep(400);   // ADBKeyboard's service starts and registers its receiver
      }
      if (at) { await this.#shell('input', 'tap', String(at[0]), String(at[1])); await this.options.sleep(300); }
      for (const chunk of chunks) {
        await this.#shell('am', 'broadcast', '-a', ADB_KEYBOARD.base64Action, '-p', ADB_KEYBOARD.package, '--es', 'msg', chunk);
        sent++;
      }
    } catch (error) {
      failure = error instanceof PhoneError && error.code !== 'ADB_FAILED' ? error
        : new PhoneError('ADB_KEYBOARD_FAILED', `Typing with ADBKeyboard stopped after ${sent} of ${chunks.length} parts (${errorText(error)}). `
          + 'The field may hold part of the text: take a snapshot and check it before typing again.');
    }
    const warning = switching ? await this.#restoreKeyboard(previous, wasEnabled) : null;
    if (failure) throw warning ? new PhoneError(failure.code, `${failure.message} ${warning}`.slice(0, 500)) : failure;
    return warning;
  }

  /** Back to the keyboard the phone had before; ADBKeyboard is disabled again when SmartSell enabled it. */
  async #restoreKeyboard(previous: string | null, wasEnabled: boolean): Promise<string | null> {
    const { ime } = ADB_KEYBOARD;
    await this.options.sleep(200);   // let the last commit land before the input method changes
    if (previous) await this.#shell('ime', 'set', previous).catch(() => {});
    if (!wasEnabled) await this.#shell('ime', 'disable', ime).catch(() => {});
    const now = await this.#currentIme().catch(() => undefined);
    if (now !== undefined && (previous ? now === previous : now !== ime)) return null;
    return `The phone's keyboard could not be switched back${previous ? ` to ${previous}` : ''} after typing with ADBKeyboard`
      + `${now === ime ? ' (ADBKeyboard shows no keys)' : ''}. Tell the owner to choose their keyboard again in the phone's keyboard settings.`;
  }

  /** The field a `type` step went into (the tapped one, else the focused one), read from the latest snapshot. */
  #readBack(text: string, at: [number, number] | undefined): Pick<TypedText, 'field_text' | 'matches'> {
    const contains = (field: PhoneField) => !!at && at[0] >= field.box[0] && at[0] <= field.box[0] + field.box[2] && at[1] >= field.box[1] && at[1] <= field.box[1] + field.box[3];
    const field = this.#fields.find(contains) ?? this.#fields.find(item => item.focused);
    if (!field || field.password) return { field_text: null, matches: null };
    return { field_text: field.text.slice(0, 2000), matches: field.text.includes(text) };
  }

  async act(action: PhoneAction): Promise<PhoneSnapshot> {
    await this.#ready();
    let typed: Pick<TypedText, 'method' | 'keyboard_restored'> | undefined, at: [number, number] | undefined, warning: string | null = null;
    switch (action.kind) {
      case 'tap': { const [x, y] = this.#point(action); await this.#adb(['shell', 'input', 'tap', String(x), String(y)]); break; }
      case 'long_press': {
        const [x, y] = this.#point(action);
        const ms = Math.max(300, Math.min(5000, action.ms ?? 800));
        await this.#adb(['shell', 'input', 'swipe', String(x), String(y), String(x), String(y), String(ms)]);
        break;
      }
      case 'swipe': {
        const values = [...action.from, ...action.to];
        if (values.some(value => !Number.isFinite(value) || value < 0)) throw new PhoneError('INVALID_ACTION', 'swipe needs from and to points in screen pixels.');
        await this.#adb(['shell', 'input', 'swipe', ...values.map(value => String(Math.round(value))), String(Math.max(100, Math.min(3000, action.ms ?? 300)))]);
        break;
      }
      case 'type': {
        if (typeof action.text !== 'string') throw new PhoneError('INVALID_ACTION', 'type needs text.');
        at = action.ref ? this.#point(action) : undefined;
        if (typableWithInputText(action.text)) {
          const text = inputTextArgument(action.text);
          if (at) await this.#adb(['shell', 'input', 'tap', String(at[0]), String(at[1])]);
          await this.#adb(['shell', 'input', 'text', text]);
          typed = { method: 'input_text' };
        } else {
          if (this.options.adbKeyboard?.() !== true) throw new PhoneError('TEXT_NOT_SUPPORTED', NON_ASCII_OFF);
          warning = await this.#typeWithAdbKeyboard(action.text, at);
          typed = { method: 'adb_keyboard', keyboard_restored: !warning };
        }
        break;
      }
      case 'key': {
        const code = KEYS[action.key];
        if (!code) throw new PhoneError('INVALID_ACTION', `key must be one of ${Object.keys(KEYS).join(', ')}.`);
        await this.#adb(['shell', 'input', 'keyevent', code]);
        break;
      }
      case 'launch': {
        if (!/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(action.package)) throw new PhoneError('INVALID_ACTION', 'package must be an Android package name like com.xingin.xhs.');
        if (!this.appAllowed(action.package)) throw new PhoneError('APP_NOT_ALLOWED', `${action.package} is not in the apps the owner allowed for this phone.`);
        await this.#adb(['shell', 'monkey', '-p', action.package, '-c', 'android.intent.category.LAUNCHER', '1']);
        break;
      }
      case 'wait': break;
      default: throw new PhoneError('INVALID_ACTION', 'Unknown action.');
    }
    await this.options.sleep(action.kind === 'wait' ? Math.max(0, Math.min(10_000, action.ms)) : action.kind === 'launch' ? 2000 : 800);
    let snapshot: PhoneSnapshot;
    try { snapshot = await this.snapshot(); } catch (error) {
      // The owner still has to hear that the keyboard is not back, whatever the screen shows now.
      if (warning && error instanceof PhoneError) throw new PhoneError(error.code, `${error.message} ${warning}`.slice(0, 500));
      throw error;
    }
    if (action.kind !== 'type' || !typed) return snapshot;
    return { ...snapshot, typed: { ...typed, ...this.#readBack(action.text, at) }, ...(warning && { warning }) };
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 120);
