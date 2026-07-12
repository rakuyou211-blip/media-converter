const { app, BrowserWindow, ipcMain, dialog, shell, Notification, powerSaveBlocker, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { sanitizeSettings, imageArgs, videoArgs, audioArgs } = require('./ffargs');

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'jfif', 'png', 'webp', 'bmp', 'tiff', 'tif', 'gif', 'heic', 'heif', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'm4v', 'mts', 'm2ts', '3gp', 'mpg', 'mpeg', 'ts']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'aif']);

let mainWindow = null;
let activeRun = null; // { cancelled: boolean }
const runningProcs = new Set();
const reservedOut = new Set(); // 並列ジョブ間の出力ファイル名衝突を防ぐ

// macOS(APFS既定)/Windows は大文字小文字を区別しないので、予約キーは
// これらの OS では小文字化して衝突判定する(Photo.jpg と photo.jpg を同一視)
const caseInsensitiveFS = process.platform === 'darwin' || process.platform === 'win32';
const reserveKey = (p) => caseInsensitiveFS ? p.toLowerCase() : p;

function ffmpegBin() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bin', exe);
  }
  return path.join(__dirname, 'bin', `${process.platform}-${process.arch}`, exe);
}

function kindOf(p) {
  const ext = path.extname(p).slice(1).toLowerCase();
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  return null;
}

// フォルダに紛れ込む OS 生成ファイル。Windows の隠し属性は名前で判別できないため
// 既知名を小文字比較で弾く(Explorer には見えないのに変換対象になるのを防ぐ)
const JUNK_NAMES = new Set(['desktop.ini', 'thumbs.db', 'folder.jpg', 'albumartsmall.jpg']);
const isJunk = (name) => {
  const n = name.toLowerCase();
  return n.startsWith('.') || JUNK_NAMES.has(n) || n.startsWith('albumart_');
};

// rel: フォルダごとドロップされた時の、そのフォルダの親から見た相対ディレクトリ
// (「フォルダ構造を維持」で保存先に階層を再現するのに使う)
function expandPaths(paths) {
  const items = [];
  const seen = new Set(); // 同一実ファイルの重複登録を防ぐ(realpath 単位)
  let skipped = 0;
  const walk = (p, root, top) => {
    let st;
    // サブ階層のシンボリックリンクは追わない(自己/祖先を指すリンクによる無限展開を防ぐ)。
    // ただしユーザーが直接ドロップした最上位のリンクは stat で追従して受け付ける。
    try { st = top ? fs.statSync(p) : fs.lstatSync(p); } catch { return; }
    if (!top && st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      let entries;
      try { entries = fs.readdirSync(p); } catch { return; }
      for (const name of entries) {
        if (isJunk(name)) continue;
        walk(path.join(p, name), root ?? path.dirname(p), false);
      }
    } else if (st.isFile()) {
      const kind = kindOf(p);
      if (!kind) { skipped++; return; }
      let real;
      try { real = fs.realpathSync(p); } catch { real = p; }
      const key = caseInsensitiveFS ? real.toLowerCase() : real;
      if (seen.has(key)) return;
      seen.add(key);
      const rel = root ? path.relative(root, path.dirname(p)) : '';
      items.push({ path: p, name: path.basename(p), kind, size: st.size, rel });
    }
  };
  paths.forEach(p => walk(p, null, true));
  return { items, skipped };
}

// レンダラー由来の rel は信頼せず、".." や絶対パスの断片を取り除いてから使う
function safeRel(rel) {
  return String(rel || '')
    .split(/[\\/]+/)
    .filter(seg => seg && seg !== '.' && seg !== '..' && !/^[a-zA-Z]:$/.test(seg))
    .join(path.sep);
}

function outPathFor(job, targetExt, settings) {
  let dir;
  if (settings.outDir) {
    const rel = settings.keepStructure ? safeRel(job.rel) : '';
    dir = rel ? path.join(settings.outDir, rel) : settings.outDir;
  } else {
    dir = path.join(path.dirname(job.path), 'converted');
  }
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(job.path, path.extname(job.path));
  let candidate = path.join(dir, `${base}.${targetExt}`);
  let i = 1;
  while (fs.existsSync(candidate) || reservedOut.has(reserveKey(candidate))) {
    candidate = path.join(dir, `${base}_${i++}.${targetExt}`);
  }
  reservedOut.add(reserveKey(candidate));
  return candidate;
}

function removePartial(p) {
  try { fs.unlinkSync(p); } catch { }
}

function runCommand(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    runningProcs.add(child);
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => { runningProcs.delete(child); reject(err); });
    child.on('close', (code) => {
      runningProcs.delete(child);
      if (code === 0) resolve();
      else reject(new Error(stderr.slice(-400) || `exit code ${code}`));
    });
  });
}

// inputBuf を渡すと stdin から流し込む(HEIC の生RGBAデータ用)
function runFFmpeg(args, onProgress, inputBuf) {
  return new Promise((resolve, reject) => {
    const fullArgs = ['-hide_banner', '-nostats', '-y', '-progress', 'pipe:1', ...args];
    const child = spawn(ffmpegBin(), fullArgs, { windowsHide: true });
    runningProcs.add(child);
    if (inputBuf) {
      child.stdin.on('error', () => { }); // 途中終了時の EPIPE を無視
      child.stdin.end(inputBuf);
    }

    let stderr = '';
    let durationSec = 0;

    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-10000);
      if (!durationSec) {
        const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (m) durationSec = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
      }
    });

    child.stdout.on('data', (d) => {
      if (!onProgress || !durationSec) return;
      const m = d.toString().match(/out_time_us=(\d+)/);
      if (m) {
        const pct = Math.min(99, Math.round((+m[1] / 1e6) / durationSec * 100));
        onProgress(pct);
      }
    });

    child.on('error', (err) => { runningProcs.delete(child); reject(err); });
    child.on('close', (code) => {
      runningProcs.delete(child);
      if (code === 0) resolve();
      else reject(new Error(stderr.slice(-400) || `exit code ${code}`));
    });
  });
}

// HEIC/HEIF: バンドルの ffmpeg 6.0 はデコード不可。WASM 版 libheif で
// RGBA に展開して ffmpeg に流す(Windows/macOS 共通・完全オフライン)
let heicDecode = null;
async function convertHeic(job, spec, out, onProgress) {
  // まず WASM デコードを試す。ここでの失敗(デコード不能)だけを sips 送りにする。
  // ffmpeg 実行段の失敗(キャンセルによる SIGKILL 含む)を握りつぶして
  // sips で最後までやり直すと、キャンセルしたのに「完了」になってしまう。
  let decoded;
  try {
    if (!heicDecode) heicDecode = require('heic-decode');
    decoded = await heicDecode({ buffer: await fs.promises.readFile(job.path) });
  } catch (err) {
    // デコード失敗。macOS は OS 内蔵 sips でPNGに展開して再挑戦する
    if (process.platform !== 'darwin') {
      throw new Error(`HEIC のデコードに失敗しました / Failed to decode HEIC: ${String(err.message || err).slice(-200)}`);
    }
    if (activeRun?.cancelled) throw new Error('cancelled');
    const tmp = path.join(os.tmpdir(), `conv_${Date.now()}_${Math.random().toString(36).slice(2)}.png`);
    await runCommand('sips', ['-s', 'format', 'png', job.path, '--out', tmp]);
    try {
      await runFFmpeg(['-i', tmp, ...spec.args, out], onProgress);
    } finally {
      try { fs.unlinkSync(tmp); } catch { }
    }
    return out;
  }
  const { width, height, data } = decoded;
  await runFFmpeg(
    ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-i', 'pipe:0', ...spec.args, out],
    onProgress, Buffer.from(data));
  return out;
}

async function convertImage(job, settings, onProgress) {
  const fmt = settings.imageFormat;
  const spec = imageArgs(fmt, settings.quality, settings.resize);
  const out = outPathFor(job, spec.ext, settings);
  const ext = path.extname(job.path).slice(1).toLowerCase();

  try {
    if (ext === 'heic' || ext === 'heif') {
      return await convertHeic(job, spec, out, onProgress);
    }
    await runFFmpeg(['-i', job.path, ...spec.args, out], onProgress);
    return out;
  } catch (err) {
    removePartial(out);
    throw err;
  }
}

async function convertAudio(job, settings, onProgress) {
  const spec = audioArgs(settings.audioFormat, settings.quality);
  const out = outPathFor(job, spec.ext, settings);
  try {
    await runFFmpeg(['-i', job.path, ...spec.args, out], onProgress);
    return out;
  } catch (err) {
    removePartial(out);
    throw err;
  }
}

async function convertVideo(job, settings, onProgress) {
  const fmt = settings.videoFormat;
  const spec = videoArgs(fmt, settings.quality, settings.resize);
  const out = outPathFor(job, spec.ext, settings);
  try {
    if (spec.twoPass) {
      // GIF: パレットを一時ファイルに書く2パス方式(1パスのsplitはメモリを食い過ぎる)
      const palette = path.join(os.tmpdir(), `pal_${Date.now()}_${Math.random().toString(36).slice(2)}.png`);
      try {
        await runFFmpeg(['-i', job.path, '-vf', `${spec.vfChain},palettegen`, palette],
          (p) => onProgress(Math.round(p / 2)));
        await runFFmpeg(['-i', job.path, '-i', palette, '-lavfi', `${spec.vfChain}[x];[x][1:v]paletteuse`, '-loop', '0', out],
          (p) => onProgress(50 + Math.round(p / 2)));
      } finally {
        try { fs.unlinkSync(palette); } catch { }
      }
      return out;
    }
    await runFFmpeg(['-i', job.path, ...spec.args, out], onProgress);
    return out;
  } catch (err) {
    removePartial(out);
    if (fmt === 'mp3' && /does not contain any stream/i.test(String(err.message || err))) {
      throw new Error('音声トラックが見つかりません / No audio track found in this video');
    }
    throw err;
  }
}

ipcMain.handle('expand-paths', (e, paths) => expandPaths(paths));

ipcMain.handle('pick-files', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '画像・動画', extensions: [...IMAGE_EXTS, ...VIDEO_EXTS] },
      { name: 'すべてのファイル', extensions: ['*'] }
    ]
  });
  if (r.canceled) return [];
  return expandPaths(r.filePaths);
});

ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  if (r.canceled) return [];
  return expandPaths(r.filePaths);
});

ipcMain.handle('pick-outdir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return null;
  return r.filePaths[0];
});

ipcMain.handle('open-folder', (e, p) => {
  if (typeof p === 'string' && p && fs.existsSync(p)) shell.openPath(p);
});

ipcMain.handle('show-item', (e, p) => {
  if (typeof p === 'string' && p && fs.existsSync(p)) shell.showItemInFolder(p);
});

// Dock / タスクバーの進捗表示 (0〜1、負値でクリア)
ipcMain.handle('set-progress', (e, v) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setProgressBar(typeof v === 'number' && v >= 0 && v < 1 ? v : -1);
  }
});

ipcMain.handle('cancel-all', () => {
  if (activeRun) activeRun.cancelled = true;
  for (const child of runningProcs) {
    try { child.kill('SIGKILL'); } catch { }
  }
});

ipcMain.handle('get-version', () => app.getVersion());

// 同期 confirm()/alert() は Windows でダイアログ後にキー入力を取りこぼす既知問題があり、
// 表示中はレンダラも固まる。ネイティブの非同期ダイアログに置き換える。
ipcMain.handle('confirm', async (e, opts) => {
  const o = opts && typeof opts === 'object' ? opts : {};
  const buttons = Array.isArray(o.buttons) && o.buttons.length ? o.buttons.map(String) : ['OK', 'Cancel'];
  const r = await dialog.showMessageBox(mainWindow, {
    type: o.type === 'info' ? 'info' : 'question',
    message: String(o.message || ''),
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true
  });
  return r.response === 0;
});

ipcMain.handle('start-convert', async (e, jobs, rawSettings) => {
  if (activeRun) return { error: 'busy' };
  const settings = sanitizeSettings(rawSettings);
  const run = { cancelled: false };
  activeRun = run;
  reservedOut.clear();
  // 長い変換中に OS がスリープして中断されるのを防ぐ
  const psbId = powerSaveBlocker.start('prevent-app-suspension');
  try {
    const send = (data) => { try { e.sender.send('job-progress', data); } catch { } };

    const imageJobs = jobs.filter(j => j.kind === 'image');
    const audioJobs = jobs.filter(j => j.kind === 'audio');
    const videoJobs = jobs.filter(j => j.kind !== 'image' && j.kind !== 'audio');
    const outDirs = new Set();
    let doneCount = 0;
    let errorCount = 0;

    const runJob = async (job) => {
      if (run.cancelled) { send({ id: job.id, status: 'cancelled' }); return; }
      send({ id: job.id, status: 'running', percent: 0 });
      const onProgress = (pct) => send({ id: job.id, status: 'running', percent: pct });
      try {
        const out = job.kind === 'image'
          ? await convertImage(job, settings, onProgress)
          : job.kind === 'audio'
            ? await convertAudio(job, settings, onProgress)
            : await convertVideo(job, settings, onProgress);
        outDirs.add(path.dirname(out));
        doneCount++;
        let outSize = null;
        try { outSize = fs.statSync(out).size; } catch { }
        send({ id: job.id, status: 'done', percent: 100, outPath: out, outSize });
      } catch (err) {
        if (run.cancelled) {
          send({ id: job.id, status: 'cancelled' });
        } else {
          errorCount++;
          send({ id: job.id, status: 'error', message: String(err.message || err).slice(-300) });
        }
      }
    };

    const runQueue = async (queue, concurrency) => {
      let idx = 0;
      const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (idx < queue.length && !run.cancelled) {
          const job = queue[idx++];
          await runJob(job);
        }
      });
      await Promise.all(workers);
    };

    // 画像は並列3、音声は並列2、動画は逐次(ffmpeg自体がマルチスレッドで動く)
    await Promise.all([
      runQueue(imageJobs, 3),
      runQueue(audioJobs, 2),
      runQueue(videoJobs, 1)
    ]);

    // ウィンドウが背面にある時だけ完了を通知する
    if (!run.cancelled && (doneCount + errorCount) > 0
        && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
      const ja = settings.lang !== 'en';
      if (Notification.isSupported()) {
        new Notification({
          title: ja ? '変換完了' : 'Conversion complete',
          body: ja
            ? `${doneCount} 件完了${errorCount ? ` / エラー ${errorCount} 件` : ''}`
            : `${doneCount} done${errorCount ? ` / ${errorCount} error${errorCount > 1 ? 's' : ''}` : ''}`
        }).show();
      }
      // Windows の zip(ポータブル)版は AppUserModelID 未登録でトーストが出ないことがある。
      // flashFrame は登録不要でタスクバーを点滅させ、完了に気付ける。
      mainWindow.flashFrame(true);
    }

    return { outDirs: [...outDirs], cancelled: run.cancelled };
  } finally {
    powerSaveBlocker.stop(psbId);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setProgressBar(-1);
    activeRun = null;
  }
});

const windowStatePath = () => path.join(app.getPath('userData'), 'window-state.json');

// 前回のウィンドウ位置・サイズ。画面外(モニタ構成変更後など)は無視する
function loadWindowState() {
  try {
    const st = JSON.parse(fs.readFileSync(windowStatePath(), 'utf8'));
    if (![st.x, st.y, st.width, st.height].every(Number.isFinite)) return null;
    const visible = screen.getAllDisplays().some(d => {
      const a = d.workArea;
      return st.x < a.x + a.width && st.x + st.width > a.x && st.y < a.y + a.height && st.y + st.height > a.y;
    });
    return visible ? st : null;
  } catch { return null; }
}

function createWindow() {
  const st = loadWindowState();
  mainWindow = new BrowserWindow({
    width: st?.width ?? 940,
    height: st?.height ?? 720,
    x: st?.x,
    y: st?.y,
    minWidth: 720,
    minHeight: 520,
    title: '一括メディア変換',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.setMenuBarVisibility(false);
  // ファイルをウィンドウにドロップした際の file:// への遷移などを一切禁止する
  mainWindow.webContents.on('will-navigate', (ev) => ev.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.on('focus', () => mainWindow.flashFrame(false));
  mainWindow.on('close', () => {
    try { fs.writeFileSync(windowStatePath(), JSON.stringify(mainWindow.getNormalBounds())); } catch { }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// Windows でトースト通知を出すには AppUserModelID の設定が必要
if (process.platform === 'win32') app.setAppUserModelId('com.duckale.mediaconverter');

// 二重起動は既存ウィンドウにフォーカスを移すだけにする
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    if (process.env.MC_SELFTEST) return selfTest(process.env.MC_SELFTEST);
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

// MC_SELFTEST=<画像ファイル> で起動すると、ウィンドウを開かずに
// HEICデコード(WASM)と同梱FFmpegの実行だけ確認して終了する。CI・パッケージ検証用
async function selfTest(inFile) {
  try {
    const settings = sanitizeSettings({ imageFormat: 'jpg', quality: 'std', outDir: os.tmpdir() });
    const out = await convertImage({ path: inFile }, settings, () => { });
    console.log('SELFTEST OK', out);
    try { fs.unlinkSync(out); } catch { }
    app.exit(0);
  } catch (e) {
    console.error('SELFTEST FAIL', String(e.message || e));
    app.exit(1);
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  for (const child of runningProcs) {
    try { child.kill('SIGKILL'); } catch { }
  }
});
