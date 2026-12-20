// PC 클립보드에 복사된 파일 목록(탐색기에서 Ctrl+C). Windows는 CF_HDROP을 직접 읽는다.
import { clipboard } from 'electron';
import { fileURLToPath } from 'node:url';

type Reader = () => string[];

function createWinReader(): Reader {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi') as typeof import('koffi');
  const user32 = koffi.load('user32.dll');
  const shell32 = koffi.load('shell32.dll');
  // Win32 BOOL은 32비트 int다
  const OpenClipboard = user32.func('int __stdcall OpenClipboard(void *hWndNewOwner)');
  const CloseClipboard = user32.func('int __stdcall CloseClipboard()');
  const IsClipboardFormatAvailable = user32.func('int __stdcall IsClipboardFormatAvailable(uint32_t format)');
  const GetClipboardData = user32.func('void * __stdcall GetClipboardData(uint32_t format)');
  // 버퍼는 Buffer를 void*로 넘기면 koffi가 그 메모리 주소를 그대로 전달한다
  const DragQueryFileW = shell32.func('uint32_t __stdcall DragQueryFileW(void *hDrop, uint32_t iFile, void *lpszFile, uint32_t cch)');
  const CF_HDROP = 15;

  return () => {
    if (!IsClipboardFormatAvailable(CF_HDROP)) return [];
    // 다른 프로그램이 클립보드를 잡고 있으면 다시 시도
    let opened = false;
    for (let i = 0; i < 5 && !opened; i++) opened = (OpenClipboard(null) as number) !== 0;
    if (!opened) throw new Error('클립보드를 열 수 없습니다');
    try {
      const hDrop = GetClipboardData(CF_HDROP);
      if (!hDrop) return [];
      const count = DragQueryFileW(hDrop, 0xffffffff, null, 0) as number;
      const out: string[] = [];
      for (let i = 0; i < count; i++) {
        const len = DragQueryFileW(hDrop, i, null, 0) as number;
        const buf = Buffer.alloc((len + 1) * 2);
        const n = DragQueryFileW(hDrop, i, buf, len + 1) as number;
        out.push(buf.toString('utf16le', 0, n * 2));
      }
      return out;
    } finally {
      CloseClipboard();
    }
  };
}

/** Windows가 아닐 때(개발·테스트용): 클립보드 텍스트의 file:// 줄 */
async function readFileUrlsFromText(): Promise<string[]> {
  const text = await clipboard.readText();
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('file://'))
    .map((l) => fileURLToPath(l));
}

let winReader: Reader | null = null;

export async function readClipboardFiles(): Promise<string[]> {
  if (process.platform !== 'win32') return readFileUrlsFromText();
  if (!winReader) winReader = createWinReader();
  return winReader();
}
