#!/bin/bash
# FFmpeg バイナリを ffmpeg-static (GPL ビルド, FFmpeg 6.0) から取得して bin/ に配置する。
# ダウンロードは一時ファイル経由 + SHA256 照合。壊れた/改竄された/中途のバイナリを
# そのまま配置・再利用しないようにする(オフライン必須アプリなので供給元の完全性を確認する)。
set -euo pipefail
cd "$(dirname "$0")/.."

VER="b6.0"
BASE="https://github.com/eugeneware/ffmpeg-static/releases/download/${VER}"

# ${VER} が配布する既知バイナリの SHA256(2026-07 時点で URL の実物と一致確認済み)
SHA_MAC="a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584"
SHA_WIN="e9fd5e711debab9d680955fc1e38a2c1160fd280b144476cc3f62bc43ef49db1"

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else sha256sum "$1" | awk '{print $1}'; fi
}

# fetch <url> <dest> <expected-sha256>
fetch() {
  local url="$1" dest="$2" want="$3"
  if [ -f "$dest" ] && [ "$(sha256_of "$dest")" = "$want" ]; then
    echo "OK (cached): $dest"
    return
  fi
  echo "Downloading $(basename "$dest")..."
  local tmp="${dest}.part"
  # -f: HTTPエラーを本文保存せず失敗させる / --retry: 一時的な回線断に対処
  curl -fL --retry 3 --retry-delay 2 -o "$tmp" "$url"
  local got; got="$(sha256_of "$tmp")"
  if [ "$got" != "$want" ]; then
    rm -f "$tmp"
    echo "ERROR: checksum mismatch for $(basename "$dest")" >&2
    echo "  expected $want" >&2
    echo "  got      $got" >&2
    exit 1
  fi
  mv "$tmp" "$dest"
}

mkdir -p bin/darwin-arm64 bin/win32-x64
fetch "${BASE}/ffmpeg-darwin-arm64" bin/darwin-arm64/ffmpeg "$SHA_MAC"
chmod +x bin/darwin-arm64/ffmpeg
fetch "${BASE}/ffmpeg-win32-x64" bin/win32-x64/ffmpeg.exe "$SHA_WIN"

echo "Done."
