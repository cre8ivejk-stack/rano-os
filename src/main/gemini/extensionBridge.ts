// 평소 크롬의 라노 확장 ⇄ 라노 앱 (D안, 2026-12-18). Electron 을 부르지 않아 가짜 중계로 시험할 수 있다.
// - ExtBridge: 앱 데이터 폴더의 소켓 파일에서 중계 프로그램(host.js)의 연결을 받고, 그림 만들기 요청을 보내 결과를 받는다.
// - prepareExtension: [크롬 확장 준비] 단추 — 확장 파일 복사, 중계 프로그램 쓰기, 크롬에 안내 파일 쓰기.
// - pickImageMaker: 확장이 연결돼 있으면 확장으로 만들고, 아니면 [크롬 확장 준비] 안내를 돌려준다(예전 라노 전용 크롬 방식은 12/18 없앰).
import { randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { EXTENSION_FILES, HOST_JS, NATIVE_HOST_NAME, hostWrapper, nativeHostManifest, nativeHostsDir } from './extensionRules.js';
import { geminiRequestText, sniffImageMime } from './geminiRules.js';
import type { ImageMakeRequest, ImageMakeResult, ImageMaker } from './imageMaker.js';

const MAX_BYTES = 30 * 1024 * 1024;
const MAX_LINE = Math.ceil((MAX_BYTES * 4) / 3) + 64 * 1024; // base64 그림 한 줄
export const EXT_AUTO_WAIT_MS = 3 * 60_000;
export const EXT_MANUAL_WAIT_MS = 10 * 60_000;

type Pending = { resolve: (r: ImageMakeResult) => void; onNote?: (t: string) => void; client: net.Socket };

export class ExtBridge {
  private server: net.Server | null = null;
  private clients: { sock: net.Socket; version: string | null }[] = [];
  private pending = new Map<string, Pending>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly sockPath: string,
    private readonly waits = { autoMs: EXT_AUTO_WAIT_MS, manualMs: EXT_MANUAL_WAIT_MS, extraMs: 2 * 60_000 },
  ) {}

  /** 소켓 파일을 열어 기다린다. 남은 옛 소켓 파일은 지우고 연다 */
  async start(): Promise<void> {
    if (this.server) return;
    await fs.mkdir(path.dirname(this.sockPath), { recursive: true });
    await fs.rm(this.sockPath, { force: true });
    const server = net.createServer((sock) => this.accept(sock));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.sockPath, () => resolve());
    });
    server.on('error', () => undefined);
    await fs.chmod(this.sockPath, 0o600).catch(() => undefined);
    this.server = server;
  }

  async stop(): Promise<void> {
    for (const c of this.clients) c.sock.destroy();
    this.clients = [];
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
    await fs.rm(this.sockPath, { force: true }).catch(() => undefined);
  }

  /** 확장이 인사(hello)까지 마친 연결이 있는지 */
  status(): { connected: boolean; version: string | null } {
    const c = this.live();
    return { connected: !!c, version: c?.version ?? null };
  }

  private live() {
    for (let i = this.clients.length - 1; i >= 0; i--) {
      const c = this.clients[i];
      if (c.version && !c.sock.destroyed) return c;
    }
    return null;
  }

  private accept(sock: net.Socket): void {
    const me = { sock, version: null as string | null };
    this.clients.push(me);
    sock.setEncoding('utf8');
    let buf = '';
    sock.on('data', (d: string) => {
      buf += d;
      if (buf.length > MAX_LINE) {
        buf = '';
        sock.destroy();
        return;
      }
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg: unknown;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        this.onMessage(me, msg);
      }
    });
    const gone = () => {
      this.clients = this.clients.filter((c) => c !== me);
      for (const [id, p] of this.pending) {
        if (p.client === sock) {
          this.pending.delete(id);
          p.resolve({ ok: false, message: '크롬 확장과의 연결이 끊겨 그림을 받지 못했어요(크롬이 꺼졌거나 확장이 다시 켜졌어요)' });
        }
      }
    };
    sock.on('close', gone);
    sock.on('error', () => undefined);
  }

  private onMessage(me: { sock: net.Socket; version: string | null }, raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const m = raw as Record<string, unknown>;
    if (m.type === 'hello' || m.type === 'pong') {
      me.version = typeof m.version === 'string' ? m.version.slice(0, 20) : '?';
      return;
    }
    const id = typeof m.id === 'string' ? m.id : '';
    const p = id ? this.pending.get(id) : undefined;
    if (!p || p.client !== me.sock) return;
    if (m.type === 'note') {
      if (typeof m.text === 'string') p.onNote?.(m.text.slice(0, 400));
      return;
    }
    if (m.type !== 'result') return;
    this.pending.delete(id);
    if (m.ok !== true) {
      const message = typeof m.message === 'string' && m.message ? m.message.slice(0, 300) : '크롬 확장에서 그림을 만들지 못했어요';
      p.resolve(m.needsLogin === true ? { ok: false, needsLogin: true, message } : { ok: false, message });
      return;
    }
    const b64 = typeof m.b64 === 'string' ? m.b64 : '';
    const data = new Uint8Array(Buffer.from(b64, 'base64'));
    if (!data.length) return p.resolve({ ok: false, message: '그림은 나왔는데 받아 오지 못했어요' });
    if (data.length > MAX_BYTES) return p.resolve({ ok: false, message: '그림 파일이 너무 커요(30MB 넘음)' });
    const mime = sniffImageMime(data);
    if (!mime) return p.resolve({ ok: false, message: '받아 온 파일이 그림(png·jpg·webp)이 아니에요' });
    p.resolve({ ok: true, data, mime, manual: m.manual === true });
  }

  /** 그림 하나 만들기(한 번에 하나씩) */
  make(req: ImageMakeRequest): Promise<ImageMakeResult> {
    const run = this.chain.then(
      () => this.makeOne(req),
      () => this.makeOne(req),
    );
    this.chain = run.catch(() => undefined);
    return run.catch(() => ({ ok: false as const, message: '크롬 확장에서 그림을 만들다 오류가 났어요' }));
  }

  private makeOne(req: ImageMakeRequest): Promise<ImageMakeResult> {
    const c = this.live();
    if (!c) return Promise.resolve({ ok: false, message: '크롬 확장이 연결되어 있지 않아요' });
    if (req.signal?.aborted) return Promise.resolve({ ok: false, message: '과제가 멈춰 그림 만들기를 그만뒀어요' });
    const id = randomUUID();
    return new Promise<ImageMakeResult>((resolve) => {
      let timer: NodeJS.Timeout | null = null;
      const onAbort = () => {
        this.send(c.sock, { type: 'cancel', id });
        done({ ok: false, message: '과제가 멈춰 그림 만들기를 그만뒀어요' });
      };
      const done = (r: ImageMakeResult) => {
        if (timer) clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
        resolve(r);
      };
      this.pending.set(id, { resolve: done, onNote: req.onNote, client: c.sock });
      req.signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => {
        this.send(c.sock, { type: 'cancel', id });
        done({ ok: false, message: '크롬 확장에서 그림이 제때 오지 않았어요(시간 초과)' });
      }, this.waits.autoMs + this.waits.manualMs + this.waits.extraMs);
      req.onNote?.('평소 크롬의 Gemini 탭에서 그림을 만드는 중이에요');
      if (!this.send(c.sock, { type: 'make', id, text: geminiRequestText(req.prompt), prompt: req.prompt, autoMs: this.waits.autoMs, manualMs: this.waits.manualMs })) {
        done({ ok: false, message: '크롬 확장에 요청을 보내지 못했어요' });
      }
    });
  }

  private send(sock: net.Socket, msg: unknown): boolean {
    if (sock.destroyed) return false;
    try {
      sock.write(`${JSON.stringify(msg)}\n`);
      return true;
    } catch {
      return false;
    }
  }
}

/** 확장이 연결되지 않았을 때 리더·팀원에게 돌려주는 안내 */
export const EXT_NOT_CONNECTED_MSG =
  '크롬 확장이 연결되어 있지 않아 그림을 만들지 못했어요. 정규님께 "설정 › 그림 만들기 › [크롬 확장 준비]로 평소 크롬에 라노 확장을 설치·연결해 주세요"라고 알려 주세요(크롬이 켜져 있어야 연결돼요).';

/** 그림은 평소 크롬의 라노 확장으로만 만든다. 연결이 없으면 다른 방식으로 넘어가지 않고 안내만 돌려준다 */
export function pickImageMaker(bridge: { status(): { connected: boolean }; make: ImageMaker }): ImageMaker {
  return (req) => (bridge.status().connected ? bridge.make(req) : Promise.resolve({ ok: false, message: EXT_NOT_CONNECTED_MSG }));
}

export interface ExtPaths {
  appExtDir: string; // 앱 안 chrome-extension 폴더(포장본은 app.asar 안)
  dataDir: string; // 앱 데이터 폴더
  exe: string; // 라노 앱 실행 파일(중계 프로그램을 node 로 돌림)
  home: string;
}

export function extPathsFrom(p: ExtPaths) {
  const bridgeDir = path.join(p.dataDir, 'chrome-bridge');
  return {
    extDir: path.join(p.dataDir, 'chrome-extension'),
    bridgeDir,
    hostJs: path.join(bridgeDir, 'host.js'),
    wrapper: path.join(bridgeDir, 'host.sh'),
    sock: path.join(p.dataDir, 'gemini-ext.sock'),
    manifest: path.join(nativeHostsDir(p.home), `${NATIVE_HOST_NAME}.json`),
  };
}

/** 크롬 안내 파일이 이미 있는지(한 번 준비한 적 있는지) */
export function extensionPrepared(p: ExtPaths): boolean {
  return existsSync(extPathsFrom(p).manifest);
}

/**
 * [크롬 확장 준비]: 확장 파일을 앱 데이터 폴더로 복사하고, 중계 프로그램과 크롬 안내 파일을 쓴다.
 * 앱을 켤 때도(이미 준비한 적 있으면) 다시 불러 새 판의 파일로 맞춘다.
 */
export async function prepareExtension(p: ExtPaths): Promise<{ ok: boolean; message: string; folder?: string }> {
  const t = extPathsFrom(p);
  try {
    await fs.mkdir(t.extDir, { recursive: true });
    for (const f of EXTENSION_FILES) await fs.writeFile(path.join(t.extDir, f), await fs.readFile(path.join(p.appExtDir, f)));
    await fs.mkdir(t.bridgeDir, { recursive: true });
    await fs.writeFile(t.hostJs, HOST_JS, { mode: 0o644 });
    await fs.writeFile(t.wrapper, hostWrapper(p.exe, t.hostJs, t.sock), { mode: 0o755 });
    await fs.chmod(t.wrapper, 0o755);
    await fs.mkdir(path.dirname(t.manifest), { recursive: true });
    await fs.writeFile(t.manifest, nativeHostManifest(t.wrapper));
    return { ok: true, message: '크롬 확장을 준비했어요', folder: t.extDir };
  } catch (e) {
    return { ok: false, message: `크롬 확장을 준비하지 못했어요 (${(e as Error)?.message?.slice(0, 120) ?? '오류'})` };
  }
}
