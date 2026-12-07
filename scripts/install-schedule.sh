#!/usr/bin/env bash
# 生成并安装 macOS launchd 定时任务（每天 09:30 自动运行 daily 流水线）
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PLIST_PATH="$HOME/Library/LaunchAgents/com.kerui.overseas-jobs.plist"
NODE_BIN="$(command -v node)"
LOG_DIR="$ROOT_DIR/data/logs"
mkdir -p "$LOG_DIR"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.kerui.overseas-jobs</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$ROOT_DIR/bin/pipeline.mjs</string>
    <string>--mode=daily</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$ROOT_DIR</string>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>9</integer>
    <key>Minute</key>
    <integer>30</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/launchd-stdout.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/launchd-stderr.log</string>
</dict>
</plist>
EOF

echo "已生成 launchd 配置: $PLIST_PATH"
echo "如需立即启用每日 09:30 自动执行，请运行:"
echo "  launchctl unload \"$PLIST_PATH\" 2>/dev/null || true"
echo "  launchctl load \"$PLIST_PATH\""
