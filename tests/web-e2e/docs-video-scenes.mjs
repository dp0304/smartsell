// The screen recordings of the tutorial video, in order: docs-video.spec.mjs records each as .local/docs-video/<id>.webm
// and docs/video-script.md names the file in the scene that uses it (tests/docs/video-script.test.mjs checks both).
export const VIDEO_SCENES = [
  { id: '00-intro', scene: 0, title: '開場' },
  { id: '01-setup-wizard', scene: 1, title: '安裝中樞' },
  { id: '02-pair-worker', scene: 2, title: '配對 Worker' },
  { id: '03-own-chrome', scene: 3, title: '用你自己的 Chrome' },
  { id: '04-readiness', scene: 4, title: '就緒清單' },
  { id: '05-connect-agent', scene: 5, title: '連接 AI 助手' },
  { id: '06-ask-to-post', scene: 6, title: '請它發文' },
  { id: '07-review', scene: 7, title: '在今日與貼文頁檢查' },
];
