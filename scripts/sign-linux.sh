#!/usr/bin/env bash
# 在 Linux 上给 Windows exe 签名（交叉签名，用 osslsigncode）
#
#   sudo apt install osslsigncode
#   ./scripts/sign-linux.sh release/帧序-1.5.4-win64.exe cert.pfx 证书密码
#
# 同样只对 CA 签发的证书有意义；自签名不会消掉 SmartScreen 提示。
set -euo pipefail

EXE="${1:?用法: sign-linux.sh <exe> <pfx> <password>}"
PFX="${2:?缺少 pfx}"
PASS="${3:?缺少密码}"
OUT="${EXE%.exe}-signed.exe"

command -v osslsigncode >/dev/null || { echo "先装 osslsigncode：sudo apt install osslsigncode"; exit 1; }

osslsigncode sign \
  -pkcs12 "$PFX" -pass "$PASS" \
  -h sha256 -n "帧序" -i "https://github.com/mmmx1016-gif/FrameStepStudio" \
  -t "http://timestamp.digicert.com" \
  -in "$EXE" -out "$OUT"

mv "$OUT" "$EXE"
echo "签名完成：$EXE"
