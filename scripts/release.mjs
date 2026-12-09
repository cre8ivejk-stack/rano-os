// 배포용 맥 앱 묶기: (npm run package 뒤에) 앱 전체에 서명(이 맥의 서명용 인증서, 없으면 ad-hoc)을 하고 zip 으로 묶는다.
// 결과: out/rano-os-<버전>-mac-arm64.zip  — GitHub Releases 에 올려 받게 한다.
// Apple 개발자 인증서가 없으므로 받은 사람은 처음 한 번 "그래도 열기"를 눌러야 한다(README 참고).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf-8'));
const outDir = path.join(root, 'out');
const appDir = path.join(outDir, '라노 OS-darwin-arm64');
const app = path.join(appDir, '라노 OS.app');
if (!existsSync(app)) {
  console.error('포장된 앱이 없어요. 먼저 npm run package 를 실행해 주세요.');
  process.exit(1);
}
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });

// 서명 신원: 이 맥 키체인에 서명용 인증서가 있으면 그것으로 서명한다(RANO_SIGN_IDENTITY 로 이름을 바꿀 수 있다).
// 이름표 없는 임시 서명(ad-hoc)은 포장할 때마다 신원이 달라져, 맥이 준 허락(손쉬운 사용·화면 기록 등)이 새 버전에서 풀린다.
// 같은 인증서로 서명하면 신원이 "앱 식별자 + 인증서"로 고정돼 허락이 유지된다. 인증서가 없으면 예전처럼 임시 서명한다.
const wanted = process.env.RANO_SIGN_IDENTITY ?? 'Rano OS Local Signing';
let identity = '-';
try {
  if (execFileSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf-8' }).includes(`"${wanted}"`)) identity = wanted;
} catch {
  // 키체인을 볼 수 없으면 임시 서명
}
console.log(identity === '-' ? '1/3 앱 전체에 임시 서명(ad-hoc)…' : `1/3 앱 전체에 서명(${identity})…`);
run('codesign', ['--force', '--deep', '--sign', identity, app]);
run('codesign', ['--verify', '--deep', '--strict', app]);

console.log('2/3 zip 으로 묶기…');
const zip = path.join(outDir, `rano-os-${version}-mac-arm64.zip`);
rmSync(zip, { force: true });
// ditto 는 맥 앱의 링크·권한·서명을 그대로 보존한다
run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip]);

console.log(`3/3 완료: ${path.relative(root, zip)} (${Math.round(statSync(zip).size / 1024 / 1024)}MB)`);
