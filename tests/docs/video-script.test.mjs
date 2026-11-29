// The tutorial video (docs/video-script.md): about five minutes in order, every scene says what to show and what to say
// at a pace a narrator can keep, every screen recording that docs-video.spec.mjs makes is used by its scene, and the
// recordings land where git ignores them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { VIDEO_SCENES } from '../web-e2e/docs-video-scenes.mjs';

const root = new URL('../../', import.meta.url);
const script = readFileSync(new URL('docs/video-script.md', root), 'utf8');
const spec = readFileSync(new URL('tests/web-e2e/docs-video.spec.mjs', root), 'utf8');
const seconds = (minutes, secs) => Number(minutes) * 60 + Number(secs);

/** `## 場景 N：標題（m:ss–m:ss）` sections with their body. */
const scenes = [...script.matchAll(/^## 場景 (\d+)：(.+?)（(\d+):(\d\d)–(\d+):(\d\d)）\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)].map(match => ({
  number: Number(match[1]), title: match[2], start: seconds(match[3], match[4]), end: seconds(match[5], match[6]), body: match[7],
}));

test('about five minutes, scene after scene with no gaps, each with what to show and what to say', () => {
  assert.deepEqual(scenes.map(scene => scene.number), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(scenes[0].start, 0);
  for (let i = 1; i < scenes.length; i++) assert.equal(scenes[i].start, scenes[i - 1].end, `場景 ${scenes[i].number} starts where the last one ends`);
  const total = scenes.at(-1).end;
  assert.ok(total >= 270 && total <= 330, `about 5 minutes, got ${total} s`);
  for (const scene of scenes) {
    assert.match(scene.body, /^- \*\*畫面\*\*：/m, `場景 ${scene.number} says what to show`);
    const narration = /^- \*\*旁白\*\*：(.+)$/m.exec(scene.body)?.[1];
    assert.ok(narration, `場景 ${scene.number} says what to say`);
    // A Traditional Chinese narrator reads about four characters a second; leave room to breathe.
    const characters = [...narration.replace(/[，。、「」：；？！（）\s]/g, '')].length;
    const pace = characters / (scene.end - scene.start);
    assert.ok(pace >= 2.5 && pace <= 4.8, `場景 ${scene.number}: ${characters} characters in ${scene.end - scene.start} s (${pace.toFixed(2)}/s)`);
  }
});

test('the scenes the owner asked for: install the hub, pair a Worker, own Chrome, the readiness checklist, the AI assistant, posting, Today and the post page', () => {
  const titles = scenes.map(scene => scene.title).join('｜');
  for (const step of ['安裝中樞', '配對 Worker', '用你自己的 Chrome', '就緒清單', '連接 AI 助手', '請它發文', '在今日與貼文頁檢查']) assert.ok(titles.includes(step), step);
  assert.match(script, /請先了解平台規則|條款限制自動化/, 'the platform rules are said aloud');
  assert.match(script, /絕對不要在真的帳號上按「發布」/);
});

test('every screen recording the spec makes is used by its scene, and the spec records exactly those', () => {
  for (const recording of VIDEO_SCENES) {
    const scene = scenes.find(item => item.number === recording.scene);
    assert.ok(scene, recording.id);
    assert.ok(scene.title.includes(recording.title) || recording.title === '開場', `${recording.id} → 場景 ${recording.scene}`);
    assert.ok(scene.body.includes(`\`${recording.id}.webm\``), `場景 ${recording.scene} uses ${recording.id}.webm`);
    assert.ok(spec.includes(`record('${recording.id}'`), `the spec records ${recording.id}`);
  }
  assert.equal((spec.match(/await record\('/g) ?? []).length, VIDEO_SCENES.length);
});

test('recording is opt-in and lands where git ignores it; no video is committed under docs/', () => {
  assert.match(spec, /test\.skip\(process\.env\.SMARTSELL_DOCS_VIDEO !== '1'/);
  assert.match(spec, /\.local\/docs-video\//);
  assert.match(script, /SMARTSELL_DOCS_VIDEO=1 pnpm exec playwright test tests\/web-e2e\/docs-video\.spec\.mjs/);
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (git('rev-parse', '--git-dir').status !== 0) return;   // not a checkout (a source archive): nothing to check
  assert.equal(git('check-ignore', '-q', '.local/docs-video/00-intro.webm').status, 0, '.local/ is ignored');
  const tracked = git('ls-files', 'docs', 'website', '.local').stdout.split('\n').filter(path => /\.(webm|mp4|mov|mkv)$/i.test(path));
  assert.deepEqual(tracked, []);
});
