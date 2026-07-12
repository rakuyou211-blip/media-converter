// FFmpeg の引数構築（純粋関数）。Electron に依存しないので node 単体でテストできる。

const IMAGE_TARGETS = { png: 'png', jpg: 'jpg', webp: 'webp', bmp: 'bmp', tiff: 'tiff' };
const VIDEO_TARGETS = { mp4: 'mp4', mov: 'mov', webm: 'webm', mkv: 'mkv', gif: 'gif', mp3: 'mp3' };
const AUDIO_TARGETS = { mp3: 'mp3', m4a: 'm4a', wav: 'wav', flac: 'flac', ogg: 'ogg' };

const QUALITY = {
  high: { jpgQ: '2', webpQ: '95', crf264: '18', crfVp9: '28', gifFps: 15, mp3Q: '0', m4aBr: '256k', opusBr: '160k' },
  std:  { jpgQ: '4', webpQ: '88', crf264: '22', crfVp9: '34', gifFps: 12, mp3Q: '2', m4aBr: '192k', opusBr: '128k' },
  low:  { jpgQ: '8', webpQ: '75', crf264: '28', crfVp9: '40', gifFps: 10, mp3Q: '5', m4aBr: '128k', opusBr: '96k' }
};

const RESIZES = new Set([3840, 1920, 1280, 640]);

// hasOwn で判定し、'constructor'/'__proto__' など Object.prototype 由来の
// キーが「検証済み」としてすり抜けるのを防ぐ
const pick = (table, v, fallback) => Object.hasOwn(table, v) ? v : fallback;

// レンダラーから渡された settings を信頼せず、既知の値へ丸める
function sanitizeSettings(s = {}) {
  return {
    imageFormat: pick(IMAGE_TARGETS, s.imageFormat, 'png'),
    videoFormat: pick(VIDEO_TARGETS, s.videoFormat, 'mp4'),
    audioFormat: pick(AUDIO_TARGETS, s.audioFormat, 'mp3'),
    quality: pick(QUALITY, s.quality, 'std'),
    resize: RESIZES.has(+s.resize) ? +s.resize : 0,
    outDir: typeof s.outDir === 'string' && s.outDir ? s.outDir : null,
    keepStructure: s.keepStructure === true,
    lang: s.lang === 'en' ? 'en' : 'ja'
  };
}

// 長辺が max 以下になるよう縮小（拡大はしない）。偶数化は yuv420p 系エンコーダの要件
function fitScale(max) {
  return `scale=min(${max}\\,iw):min(${max}\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2`;
}

function imageArgs(fmt, quality, resize) {
  const q = QUALITY[quality];
  if (fmt === 'jpg') {
    // 透過画像は白背景に合成。リサイズ指定時は合成前に縮小する
    const pre = resize ? `[0]${fitScale(resize)}[s];` : '';
    const ref = resize ? '[s]' : '[0]';
    return {
      ext: 'jpg',
      args: ['-filter_complex',
        `${pre}color=white[c];[c]${ref}scale2ref[bg][img];[bg][img]overlay=shortest=1,format=yuv420p`,
        '-frames:v', '1', '-q:v', q.jpgQ]
    };
  }
  const args = [];
  if (resize) args.push('-vf', fitScale(resize));
  args.push('-frames:v', '1');
  if (fmt === 'webp') args.push('-quality', q.webpQ);
  return { ext: IMAGE_TARGETS[fmt], args };
}

// -sn -dn: 字幕/データストリームが原因の変換失敗を防ぐ
// -ac 2: libopus が受け付けない 5.1(side) 等のレイアウトをステレオに落とす
// yadif=deint=interlaced: インターレース素材のみデインターレース
function videoArgs(fmt, quality, resize) {
  const q = QUALITY[quality];
  const evenScale = resize ? fitScale(resize) : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  const h264 = ['-vf', `yadif=deint=interlaced,${evenScale}`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', q.crf264, '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-sn', '-dn'];
  switch (fmt) {
    case 'mp4': return { ext: 'mp4', args: [...h264, '-movflags', '+faststart'] };
    case 'mov': return { ext: 'mov', args: h264 };
    case 'mkv': return { ext: 'mkv', args: h264 };
    case 'webm': {
      const args = [];
      if (resize) args.push('-vf', fitScale(resize));
      args.push('-c:v', 'libvpx-vp9', '-crf', q.crfVp9, '-b:v', '0', '-cpu-used', '4', '-row-mt', '1',
        '-c:a', 'libopus', '-b:a', '128k', '-ac', '2', '-sn', '-dn');
      return { ext: 'webm', args };
    }
    case 'gif': {
      const w = resize ? `min(${resize}\\,iw)` : '480';
      return { ext: 'gif', twoPass: true, vfChain: `fps=${q.gifFps},scale=${w}:-2:flags=lanczos` };
    }
    case 'mp3': return { ext: 'mp3', args: ['-vn', '-c:a', 'libmp3lame', '-q:a', q.mp3Q, '-ac', '2'] };
  }
  return null;
}

// -vn: mp3等のカバーアート(映像ストリーム扱い)を除去して失敗を防ぐ
function audioArgs(fmt, quality) {
  const q = QUALITY[quality];
  switch (fmt) {
    case 'mp3':  return { ext: 'mp3',  args: ['-vn', '-c:a', 'libmp3lame', '-q:a', q.mp3Q, '-ac', '2'] };
    case 'm4a':  return { ext: 'm4a',  args: ['-vn', '-c:a', 'aac', '-b:a', q.m4aBr] };
    case 'wav':  return { ext: 'wav',  args: ['-vn', '-c:a', 'pcm_s16le'] };
    case 'flac': return { ext: 'flac', args: ['-vn', '-c:a', 'flac'] };
    case 'ogg':  return { ext: 'ogg',  args: ['-vn', '-c:a', 'libopus', '-b:a', q.opusBr, '-ac', '2'] };
  }
  return null;
}

module.exports = { QUALITY, sanitizeSettings, imageArgs, videoArgs, audioArgs };
