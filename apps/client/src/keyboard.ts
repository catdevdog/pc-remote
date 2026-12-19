// 폰 가상 키보드 → PC 텍스트 입력
//
// 안드로이드 Chrome의 가상 키보드는 keydown에 실제 키 값을 주지 않는 경우가 많다(key='Unidentified').
// 그래서 숨긴 textarea의 값 변화를 비교(diff)해 "추가된 글자"와 "지운 글자 수"를 계산해 보낸다.
// 한글처럼 조합 중인 글자는 조합이 끝났을 때(compositionend) 보낸다.
import type { InputMsg } from '@pcremote/protocol';

/** 빈 칸에서 백스페이스를 눌러도 input 이벤트가 오도록 맨 앞에 두는 보이지 않는 문자 */
const SENTINEL = '\u200b';
const RESET_AT = 64;

export class KeyboardBridge {
  private sent = '';
  private composing = false;

  constructor(
    private readonly ta: HTMLTextAreaElement,
    private readonly send: (msg: InputMsg) => void,
    private readonly onComposing?: (text: string) => void,
    private readonly onFocusChange?: (focused: boolean) => void,
  ) {
    this.reset();
    ta.addEventListener('compositionstart', this.onCompStart);
    ta.addEventListener('compositionupdate', this.onCompUpdate);
    ta.addEventListener('compositionend', this.onCompEnd);
    ta.addEventListener('input', this.onInput);
    ta.addEventListener('keydown', this.onKeyDown);
    ta.addEventListener('focus', this.onFocus);
    ta.addEventListener('blur', this.onBlur);
  }

  destroy() {
    this.ta.removeEventListener('compositionstart', this.onCompStart);
    this.ta.removeEventListener('compositionupdate', this.onCompUpdate);
    this.ta.removeEventListener('compositionend', this.onCompEnd);
    this.ta.removeEventListener('input', this.onInput);
    this.ta.removeEventListener('keydown', this.onKeyDown);
    this.ta.removeEventListener('focus', this.onFocus);
    this.ta.removeEventListener('blur', this.onBlur);
  }

  /**
   * 키보드를 띄운다. 뒤로가기로 키보드만 내려간 경우 입력창은 아직 포커스 상태라
   * focus()만으로는 다시 뜨지 않는다. 그래서 blur 후 다시 focus 한다.
   */
  show() {
    if (document.activeElement === this.ta) this.ta.blur();
    this.ta.focus({ preventScroll: true });
    this.moveCaretToEnd();
  }

  hide() {
    if (this.composing) this.onCompEnd();
    this.ta.blur();
  }

  get focused() {
    return document.activeElement === this.ta;
  }

  private onFocus = () => this.onFocusChange?.(true);

  private onBlur = () => {
    this.composing = false;
    this.onComposing?.('');
    this.onFocusChange?.(false);
  };

  private onCompStart = () => {
    this.composing = true;
  };

  private onCompUpdate = (e: CompositionEvent) => this.onComposing?.(e.data);

  private onCompEnd = () => {
    this.composing = false;
    this.onComposing?.('');
    this.sync();
  };

  private onInput = (e: Event) => {
    if ((e as InputEvent).isComposing || this.composing) return;
    this.sync();
  };

  /** 하드웨어 키보드(블루투스 등)를 폰에 붙였을 때 특수키 처리 */
  private onKeyDown = (e: KeyboardEvent) => {
    const map: Record<string, InputMsg> = {
      ArrowLeft: { t: 'key', k: 'left' },
      ArrowRight: { t: 'key', k: 'right' },
      ArrowUp: { t: 'key', k: 'up' },
      ArrowDown: { t: 'key', k: 'down' },
      Escape: { t: 'key', k: 'esc' },
      Tab: { t: 'key', k: 'tab' },
      Delete: { t: 'key', k: 'delete' },
      Home: { t: 'key', k: 'home' },
      End: { t: 'key', k: 'end' },
    };
    const m = map[e.key];
    if (m) {
      e.preventDefault();
      this.send(m);
    }
  };

  private sync() {
    const v = this.ta.value;
    let body: string;
    let extraBack = 0;
    if (v.startsWith(SENTINEL)) {
      body = v.slice(SENTINEL.length);
    } else {
      // 센티넬까지 지워졌다 = 빈 상태에서 백스페이스
      body = v.replace(SENTINEL, '');
      extraBack = 1;
    }

    let i = 0;
    while (i < this.sent.length && i < body.length && this.sent[i] === body[i]) i++;
    const back = this.sent.length - i + extraBack;
    const add = body.slice(i);

    for (let k = 0; k < back; k++) this.send({ t: 'key', k: 'backspace' });
    if (add) this.send({ t: 'text', s: add });

    this.sent = body;
    if (extraBack || body.length > RESET_AT || body.endsWith('\n')) this.reset();
  }

  private reset() {
    this.ta.value = SENTINEL;
    this.sent = '';
    this.moveCaretToEnd();
  }

  private moveCaretToEnd() {
    const end = this.ta.value.length;
    try {
      this.ta.setSelectionRange(end, end);
    } catch {
      /* 포커스 전에는 실패할 수 있음 */
    }
  }
}
