#!/bin/zsh
# node·npm 이 없는 맥에서 npm test 와 같은 일을 한다(Electron 을 node 로 씀): 화면 타입 검사 → 본체 빌드 → 시험
# 전체:   zsh scripts/test-with-electron.sh
# 일부만: zsh scripts/test-with-electron.sh dist/main/mission/bashRules.test.js
cd "${0:A:h}/.." || exit 1
e=node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
export ELECTRON_RUN_AS_NODE=1
export ELECTRON_NO_ASAR=1 # .asar 를 보통 파일로 읽어야 localBuild 시험이 진짜 node 와 같게 돈다
echo "== 화면 타입 검사"
"$e" node_modules/typescript/bin/tsc -p tsconfig.renderer.json --noEmit || exit 1
echo "== 본체 타입 검사·빌드"
"$e" node_modules/typescript/bin/tsc -p tsconfig.json || exit 1
echo "== 시험"
if (( $# )); then
  "$e" --test "$@"
else
  "$e" --test dist/main/*/*.test.js
fi
