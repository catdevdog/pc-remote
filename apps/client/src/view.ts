// 화면 확대·이동 계산. 영상 요소에 transform(translate + scale, 기준점 왼쪽 위)을 건다.
export interface View {
  s: number;
  tx: number;
  ty: number;
}

export const MAX_ZOOM = 5;
export const IDENTITY: View = { s: 1, tx: 0, ty: 0 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function clampView(v: View, w: number, h: number): View {
  const s = clamp(v.s, 1, MAX_ZOOM);
  return { s, tx: clamp(v.tx, w - w * s, 0), ty: clamp(v.ty, h - h * s, 0) };
}

/** (cx, cy) 지점을 고정한 채 확대·축소 */
export function zoomAt(v: View, factor: number, cx: number, cy: number, w: number, h: number): View {
  const s = clamp(v.s * factor, 1, MAX_ZOOM);
  const k = s / v.s;
  return clampView({ s, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k }, w, h);
}

export const panBy = (v: View, dx: number, dy: number, w: number, h: number): View =>
  clampView({ ...v, tx: v.tx + dx, ty: v.ty + dy }, w, h);

/** object-fit: contain 으로 그려진 영상 영역(확대 전 좌표) */
export function contentBox(w: number, h: number, vw: number, vh: number) {
  if (!vw || !vh) return { ox: 0, oy: 0, cw: w, ch: h };
  const sc = Math.min(w / vw, h / vh);
  const cw = vw * sc;
  const ch = vh * sc;
  return { ox: (w - cw) / 2, oy: (h - ch) / 2, cw, ch };
}

/** 커서(0~1 좌표)가 화면 가장자리 여백 안에 들어오도록 화면을 옮긴다 */
export function follow(v: View, nx: number, ny: number, w: number, h: number, vw: number, vh: number, margin = 0.22): View {
  if (v.s <= 1.001) return v;
  const b = contentBox(w, h, vw, vh);
  const sx = v.tx + (b.ox + nx * b.cw) * v.s;
  const sy = v.ty + (b.oy + ny * b.ch) * v.s;
  const mx = w * margin;
  const my = h * margin;
  let { tx, ty } = v;
  if (sx < mx) tx += mx - sx;
  else if (sx > w - mx) tx -= sx - (w - mx);
  if (sy < my) ty += my - sy;
  else if (sy > h - my) ty -= sy - (h - my);
  return clampView({ s: v.s, tx, ty }, w, h);
}

/** 커서 위치를 가운데에 두고 배율 s로 확대 */
export function zoomToPoint(s: number, nx: number, ny: number, w: number, h: number, vw: number, vh: number): View {
  const b = contentBox(w, h, vw, vh);
  const px = b.ox + nx * b.cw;
  const py = b.oy + ny * b.ch;
  return clampView({ s, tx: w / 2 - px * s, ty: h / 2 - py * s }, w, h);
}
