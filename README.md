<h1 align="center">🔄 一括メディア変換 — MediaConverter</h1>

<p align="center">
  <b>画像・動画・音声を、ドラッグ＆ドロップでまとめて変換。ぜんぶオフライン。</b><br>
  <sub>Windows / macOS 対応 ・ 日本語 / English</sub>
</p>

<p align="center">
  <img src="docs/screenshot.png" alt="MediaConverter のスクリーンショット" width="720">
</p>

「この写真、JPEGにしたいだけなのに」「動画をLINEで送れるサイズにしたい」——
そんな時、変換サイトを探してファイルをアップロードして…って、ちょっと面倒だし、正直ちょっと不安ですよね。

このアプリは、**ファイルを外に一切送りません**。変換エンジン（FFmpeg）をまるごと同梱しているので、
ネットに繋がっていなくても動きます。窓にファイルを放り込んで、変換先を選んで、ボタンを押すだけ。何百枚でもまとめてどうぞ。

*A drag-and-drop batch converter for images, video and audio — 100% offline, nothing ever leaves your computer. Runs on Windows & macOS, in Japanese or English.*

## 対応形式

| | 入力 | 出力 |
|---|---|---|
| 画像 | JPEG / PNG / WebP / BMP / TIFF / GIF / HEIC / AVIF | PNG / JPEG / WebP / BMP / TIFF |
| 動画 | MP4 / MOV / MKV / WebM / AVI / WMV / FLV / M2TS など | MP4 / MOV / WebM / MKV / GIFアニメ / MP3(音声抽出) |
| 音声 | MP3 / WAV / FLAC / M4A / AAC / OGG / Opus / WMA / AIFF | MP3 / M4A(AAC) / WAV / FLAC / OGG(Opus) |

HEIC（iPhone写真）は Windows / Mac 両対応。同梱の WASM 版 libheif でデコードするため、ネット接続は不要です。

## 使い方

1. アプリを起動し、ファイルやフォルダをウィンドウにドラッグ＆ドロップ（何百枚でもOK）
2. 「画像の変換先」「動画の変換先」を選ぶ（必要なら「画質」「リサイズ」も）
3. 「変換開始」を押す

変換結果は、既定では各ファイルと同じ場所の `converted` フォルダに保存されます（元ファイルは変更されません）。保存先は「変更」ボタンでまとめて指定もできます。

### 主な機能

- **完全オフライン・Windows/Mac共通**: 変換も HEIC の読み込みもすべて同梱エンジンで完結（ネット接続不要）
- **日本語 / English**: OSの言語で自動選択、右上でいつでも切替
- **画像・動画・音声すべて対応**: 種類ごとに変換先を選べて、混ぜて一括変換できる
- **フォルダ構造を維持**: フォルダごとドロップ→保存先を指定すると、元の階層をそのまま再現して保存できる
- **ショートカット**: Cmd/Ctrl+O でファイル選択、Cmd/Ctrl+Shift+O でフォルダ選択、Esc でキャンセル
- **画質プリセット**: 高画質 / 標準 / 軽量 の3段階（JPEG・WebP の品質、動画の CRF、GIF のフレームレート、音声ビットレートに反映）
- **リサイズ**: 長辺 3840 / 1920 / 1280 / 640 px に縮小（元がそれより小さい場合は拡大しません）
- **変換後サイズ表示**: ファイルごと・全体の「変換前 → 変換後」のサイズが見える
- **完了ファイルをすぐ開ける**: 変換済みのファイル名をクリックすると Finder / エクスプローラーで表示
- **設定を記憶**: 変換先・画質・リサイズの選択とウィンドウ位置は次回起動時に復元
- **完了通知と進捗表示**: Dock / タスクバーに全体進捗を表示し、ウィンドウが背面なら OS 通知
- **安心設計**: 変換中は OS のスリープを抑止、二重起動は既存ウィンドウにフォーカス、元ファイルは変更しない
- **ダークモード**: OS の外観設定に自動追従

## ダウンロード

[Releases](../../releases) から入手できます。

- **Mac (Apple Silicon)**: `MediaConverter-x.x.x-arm64.dmg` を開いて Applications にドラッグ
- **Windows (x64)**: `MediaConverter Setup x.x.x.exe` を実行
  - 「WindowsによってPCが保護されました」と出たら「詳細情報」→「実行」（未署名のため）

## ソースからビルド

Node.js 18 以降が必要です。FFmpeg バイナリはサイズが大きいためリポジトリに含めていません。付属スクリプトで取得してください。

```bash
git clone https://github.com/rakuyou211-blip/media-converter.git
cd media-converter
npm install
bash scripts/fetch-ffmpeg.sh   # FFmpeg バイナリを bin/ にダウンロード
npm start                      # 開発起動
npm run dist:mac               # Mac版ビルド (dmg/zip, Apple Silicon)
npm run dist:win               # Windows版ビルド (インストーラ/zip, x64)
```

FFmpeg は [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) の GPL ビルド（FFmpeg 6.0）を使用しています。`fetch-ffmpeg.sh` はダウンロードした各バイナリを **SHA256 で照合**し、壊れた・改竄された・中途のファイルを配置しません。

### リリース（自動ビルド）

`v*` 形式のタグを push すると GitHub Actions が **macOS ランナーで Mac版を、Windows ランナーで Windows版を**それぞれビルドし、各OS上でパッケージ版を HEIC 変換により自己診断してからドラフトの Release に添付します（[.github/workflows/release.yml](.github/workflows/release.yml)）。

```bash
git tag v1.4.0
git push origin v1.4.0
# Actions 完了後、Releases のドラフトを確認して公開
```

## 変換の仕様

- 透過画像 → JPEG は白背景に合成（黒くならない）
- 動画の音声はステレオに統一（5.1ch などでも失敗しない）
- 字幕・データトラックは除去（字幕起因の変換失敗を防止）
- インターレース素材は自動でデインターレース
- GIF アニメは2パス方式（パレット生成→適用）で高画質・省メモリ
- 出力ファイル名が重複する場合は `_1`, `_2` … を自動付与
- キャンセル・失敗時は書きかけの出力ファイルを自動削除

## 既知の制限

- HDR動画（iPhoneのHLG等）はSDRに単純変換されるため、色が薄くなることがある
- アニメーションWebP の読み込みは不可（FFmpeg 6.0 の制限）
- アニメーションGIF を画像形式に変換すると先頭フレームのみになる

## 構成

- `main.js` — Electron メインプロセス。FFmpeg の起動・進捗解析・並列キュー（画像3並列、音声2並列、動画は逐次）。HEIC は [heic-decode](https://github.com/catdad-experiments/heic-decode)（WASM版libheif）でRGBA展開して ffmpeg へパイプ
- `ffargs.js` — FFmpeg 引数の構築（画質・リサイズを反映する純粋関数。node 単体でテスト可能）
- `preload.js` — レンダラーとの安全なブリッジ
- `renderer/` — UI。`i18n.js` に日本語/英語の文言テーブル
- `scripts/fetch-ffmpeg.sh` — FFmpeg バイナリの取得（SHA256 照合つき）
- `test/sample.heic` — CI 自己診断用の小さな HEIC フィクスチャ
- `build/icon.png` — アプリアイコン（electron-builder が icns/ico に自動変換）

## ライセンス

MIT（本体コード）。同梱する FFmpeg バイナリは GPL — 詳細は `bin/*/ffmpeg*.LICENSE` を参照。
