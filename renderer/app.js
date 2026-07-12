const $ = (id) => document.getElementById(id);
const dropzone = $('dropzone');
const filelist = $('filelist');

let files = [];        // {id, path, name, kind, size, rel, status, percent, message, outPath, outSize}
let nextId = 1;
let converting = false;
let lastOutDirs = [];
let customOutDir = null;

// --- 多言語 ---
let lang = 'ja';
const t = (key, ...args) => {
  const v = (window.I18N[lang] || {})[key] ?? window.I18N.ja[key] ?? key;
  return typeof v === 'function' ? v(...args) : v;
};
function applyLang() {
  document.documentElement.lang = lang;
  document.title = t('title');
  document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = t(el.dataset.i18nTitle); });
  if (!customOutDir) $('outdirLabel').textContent = t('outdirDefault');
  render();
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4000);
}

// ファイル名・パスは信頼できない文字列として必ずエスケープしてから innerHTML に入れる
const esc = (s) => String(s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

function fmtSize(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + ' GB';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + ' MB';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + ' KB';
  return n + ' B';
}

function sizeText(f) {
  if (f.status === 'done' && f.outSize != null) {
    return `${fmtSize(f.size)} → ${fmtSize(f.outSize)}`;
  }
  return fmtSize(f.size);
}

function statusBadge(f) {
  switch (f.status) {
    case 'running': return `<span class="badge running">${t('stRun', f.percent ?? 0)}</span>`;
    case 'done': return `<span class="badge done">${t('stDone')}</span>`;
    case 'error': return `<span class="badge error">${t('stErr')}</span>`;
    case 'cancelled': return `<span class="badge">${t('stCancel')}</span>`;
    default: return `<span class="badge">${t('stWait')}</span>`;
  }
}

function render() {
  if (files.length === 0) {
    filelist.innerHTML = `<div class="empty">${t('empty')}</div>`;
  } else {
    filelist.innerHTML = files.map(f => `
      <div class="row ${f.status === 'error' ? 'has-error' : ''}" data-id="${f.id}">
        <span class="icon">${f.kind === 'image' ? '🖼' : f.kind === 'audio' ? '🎵' : '🎬'}</span>
        <span class="name ${f.status === 'done' && f.outPath ? 'openable' : ''}"
              title="${f.status === 'done' && f.outPath ? t('openConverted') : esc(f.path)}">${esc(f.name)}</span>
        <span class="size">${sizeText(f)}</span>
        <span class="status">${statusBadge(f)}</span>
        <button class="del" data-del="${f.id}" ${converting ? 'disabled' : ''}>✕</button>
        ${f.status === 'error' && f.message ? `<span class="err-msg">${esc(f.message)}</span>` : ''}
      </div>`).join('');
  }
  updateFooter();
}

function updateRow(f) {
  const row = filelist.querySelector(`.row[data-id="${f.id}"]`);
  if (!row) return;
  row.querySelector('.status').innerHTML = statusBadge(f);
  row.querySelector('.size').textContent = sizeText(f);
  if (f.status === 'done' && f.outPath) {
    const name = row.querySelector('.name');
    name.classList.add('openable');
    name.title = t('openConverted');
  }
  const isError = f.status === 'error';
  row.classList.toggle('has-error', isError);
  let err = row.querySelector('.err-msg');
  if (isError && f.message) {
    if (!err) {
      err = document.createElement('span');
      err.className = 'err-msg';
      row.appendChild(err);
    }
    err.textContent = f.message;
  } else if (err) {
    err.remove();
  }
  updateFooter();
}

function updateFooter() {
  const total = files.length;
  const doneFiles = files.filter(f => f.status === 'done');
  const done = doneFiles.length;
  const errors = files.filter(f => f.status === 'error').length;
  const finished = (f) => f.status === 'done' || f.status === 'error' || f.status === 'cancelled';
  const pctSum = files.reduce((s, f) =>
    s + (finished(f) ? 100 : f.status === 'running' ? (f.percent || 0) : 0), 0);
  $('overallBar').style.width = total ? (pctSum / total) + '%' : '0%';

  // 変換後サイズが分かるものは合計の増減も見せる
  const sized = doneFiles.filter(f => f.outSize != null);
  const sizeNote = sized.length
    ? `　${fmtSize(sized.reduce((s, f) => s + f.size, 0))} → ${fmtSize(sized.reduce((s, f) => s + f.outSize, 0))}`
    : '';
  $('summary').textContent = total ? t('summary', done, total, errors) + sizeNote : '';
  $('startBtn').disabled = converting || total === 0;
  $('clearBtn').disabled = converting;

  // Dock / タスクバーにも全体進捗を出す(変換中のみ)
  window.api.setProgress(converting && total ? pctSum / total / 100 : -1);
}

function addFiles(items) {
  const existing = new Set(files.map(f => f.path));
  for (const it of items) {
    if (existing.has(it.path)) continue;
    existing.add(it.path);
    files.push({ id: nextId++, ...it, status: 'pending', percent: 0 });
  }
  render();
}

// expandPaths/pickFiles/pickFolder の結果 {items, skipped} を取り込む
async function ingest(resultPromise) {
  const r = await resultPromise;
  if (!r) return;
  addFiles(r.items || []);
  if (r.skipped) showToast(t('skipped', r.skipped));
}

// --- ドラッグ＆ドロップ ---
// ウィンドウ全体で受け付ける。preventDefault を全域に掛けることで、
// ドロップ位置がずれた時に Chromium が file:// へ遷移してしまう事故も防ぐ。
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!converting) dropzone.classList.add('dragover');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) dropzone.classList.remove('dragover');
});
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  if (converting) return;
  const paths = [...e.dataTransfer.files].map(f => window.api.pathForFile(f)).filter(Boolean);
  if (paths.length) await ingest(window.api.expandPaths(paths));
});

dropzone.addEventListener('click', async (e) => {
  if (e.target.id === 'pickFolderLink') return;
  if (converting) return;
  await ingest(window.api.pickFiles());
});
$('pickFolderLink').addEventListener('click', async (e) => {
  e.preventDefault();
  e.stopPropagation();
  if (converting) return;
  await ingest(window.api.pickFolder());
});

// --- キーボードショートカット ---
// Cmd/Ctrl+O: ファイル選択, Cmd/Ctrl+Shift+O: フォルダ選択, Esc: キャンセル
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    if (converting) return;
    ingest(e.shiftKey ? window.api.pickFolder() : window.api.pickFiles());
  } else if (e.key === 'Escape' && converting) {
    window.api.cancelAll();
  }
});

// --- 行の削除 / 完了ファイルの表示 ---
filelist.addEventListener('click', (e) => {
  const id = e.target.dataset?.del;
  if (id && !converting) {
    files = files.filter(f => f.id !== +id);
    render();
    return;
  }
  if (e.target.classList?.contains('openable')) {
    const row = e.target.closest('.row');
    const f = files.find(x => x.id === +row.dataset.id);
    if (f?.outPath) window.api.showItem(f.outPath);
  }
});

// --- 保存先 ---
// フォルダ構造の維持は保存先を指定した時だけ意味を持つ
function syncKeepStructure() {
  const enabled = !!customOutDir;
  $('keepStructure').disabled = !enabled;
  $('keepWrap').classList.toggle('disabled', !enabled);
}
$('pickOutdir').addEventListener('click', async () => {
  const dir = await window.api.pickOutDir();
  if (dir) {
    customOutDir = dir;
    $('outdirLabel').textContent = dir;
    $('resetOutdir').style.display = '';
    syncKeepStructure();
  }
});
$('resetOutdir').addEventListener('click', () => {
  customOutDir = null;
  $('outdirLabel').textContent = t('outdirDefault');
  $('resetOutdir').style.display = 'none';
  syncKeepStructure();
});

// --- クリア ---
$('clearBtn').addEventListener('click', () => {
  if (converting) return;
  files = [];
  $('openFolderBtn').style.display = 'none';
  render();
});

// --- 変換 ---
$('startBtn').addEventListener('click', async () => {
  if (converting || files.length === 0) return;

  // 変換済みはスキップ。全部変換済みなら確認の上で全件再変換
  let targets = files.filter(f => f.status !== 'done');
  if (targets.length === 0) {
    const ok = await window.api.confirm({
      type: 'question', message: t('confirmReconvert'),
      buttons: [t('dlgReconvert'), t('dlgCancel')]
    });
    if (!ok) return;
    targets = files;
  }

  converting = true;
  $('cancelBtn').style.display = '';
  $('openFolderBtn').style.display = 'none';
  targets.forEach(f => { f.status = 'pending'; f.percent = 0; f.message = ''; });
  render();

  const jobs = targets.map(f => ({ id: f.id, path: f.path, kind: f.kind, rel: f.rel || '' }));
  const settings = {
    imageFormat: $('imageFormat').value,
    videoFormat: $('videoFormat').value,
    audioFormat: $('audioFormat').value,
    quality: $('quality').value,
    resize: $('resize').value,
    outDir: customOutDir,
    keepStructure: !!customOutDir && $('keepStructure').checked,
    lang
  };

  let result = null;
  try {
    result = await window.api.startConvert(jobs, settings);
  } finally {
    converting = false;
    $('cancelBtn').style.display = 'none';
  }

  if (result?.error === 'busy') {
    await window.api.confirm({ type: 'info', message: t('busy'), buttons: [t('dlgOk')] });
    render();
    return;
  }
  if (result?.cancelled) {
    files.forEach(f => {
      if (f.status === 'pending' || f.status === 'running') f.status = 'cancelled';
    });
  }
  lastOutDirs = result?.outDirs || [];
  if (lastOutDirs.length) $('openFolderBtn').style.display = '';
  render();
});

$('cancelBtn').addEventListener('click', () => window.api.cancelAll());

$('openFolderBtn').addEventListener('click', () => {
  lastOutDirs.forEach(d => window.api.openFolder(d));
});

// --- 進捗受信 ---
window.api.onProgress((data) => {
  const f = files.find(x => x.id === data.id);
  if (!f) return;
  f.status = data.status;
  if (data.percent != null) f.percent = data.percent;
  if (data.message) f.message = data.message;
  if (data.outSize != null) f.outSize = data.outSize;
  if (data.outPath) f.outPath = data.outPath;
  updateRow(f);
});

// --- 設定の保存/復元 ---
const PREF_IDS = ['imageFormat', 'videoFormat', 'audioFormat', 'quality', 'resize', 'lang'];
function loadPrefs() {
  let prefs;
  try { prefs = JSON.parse(localStorage.getItem('prefs') || '{}'); } catch { return; }
  for (const id of PREF_IDS) {
    const el = $(id);
    const v = prefs[id];
    if (v != null && [...el.options].some(o => o.value === v)) el.value = v;
  }
  if (typeof prefs.keepStructure === 'boolean') $('keepStructure').checked = prefs.keepStructure;
}
function savePrefs() {
  const prefs = Object.fromEntries(PREF_IDS.map(id => [id, $(id).value]));
  prefs.keepStructure = $('keepStructure').checked;
  localStorage.setItem('prefs', JSON.stringify(prefs));
}
PREF_IDS.forEach(id => $(id).addEventListener('change', savePrefs));
$('keepStructure').addEventListener('change', savePrefs);
$('lang').addEventListener('change', () => { lang = $('lang').value; applyLang(); });

// 初期言語: 保存済み設定 > OSの言語
$('lang').value = (navigator.language || '').toLowerCase().startsWith('ja') ? 'ja' : 'en';
loadPrefs();
lang = $('lang').value;
syncKeepStructure();
applyLang();

window.api.getVersion().then(v => { $('version').textContent = `v${v}`; }).catch(() => { });

// --- E2Eテスト用フック(MC_TEST=1 で起動した時のみ) ---
if (window.api.isTest) {
  window.__test = {
    addPaths: (paths) => ingest(window.api.expandPaths(paths)),
    setFormats: (o) => { for (const [id, v] of Object.entries(o)) $(id).value = v; },
    setOutDir: (dir, keep) => {
      customOutDir = dir;
      $('outdirLabel').textContent = dir;
      $('resetOutdir').style.display = '';
      syncKeepStructure();
      $('keepStructure').checked = !!keep;
    },
    setLang: (l) => { lang = l; $('lang').value = l; applyLang(); },
    start: () => $('startBtn').click(),
    state: () => files.map(f => ({ name: f.name, kind: f.kind, rel: f.rel, status: f.status, outPath: f.outPath, outSize: f.outSize }))
  };
}

render();
console.log('[app] renderer ready');
