'use client';

import React, { useEffect, useRef } from 'react';
import type { LoginTheme } from '@/lib/login-page-state';

type Pt = { x: number; y: number };
const LIT = new Set(['0-L1', '1-R0', '2-L0', '3-L2', '4-R1', '5-L1', '6-L0']);
const GLINT = new Set(['0-R0', '1-R1', '2-L2', '3-R0', '4-R1', '5-R0']);

function lg(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, stops: Array<[number, string]>) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  stops.forEach(([o, c]) => g.addColorStop(o, c));
  return g;
}

function quad(ctx: CanvasRenderingContext2D, a: Pt, b: Pt, c: Pt, d: Pt, fill: string | CanvasGradient) {
  ctx.fillStyle = fill;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.closePath(); ctx.fill();
}

export function LoginTowerCanvas({ theme }: { theme: LoginTheme }) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    let raf = 0; let phase = 0.4;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round((canvas.clientWidth || window.innerWidth) * dpr);
      canvas.height = Math.round((canvas.clientHeight || window.innerHeight) * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (p: number) => {
      const [W, H, day] = [canvas.clientWidth || 1440, canvas.clientHeight || 900, theme === 'day'];
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = lg(ctx, 0, 0, W * 0.92, H * 0.85, day
        ? [[0, '#BDD0E2'], [0.32, '#DCE5EE'], [0.64, '#ECECEA'], [1, '#F2F2F0']]
        : [[0, '#0F1827'], [0.35, '#0A0F18'], [0.72, '#080B10'], [1, '#070A0F']]);
      ctx.fillRect(0, 0, W, H);

      const orb = ctx.createRadialGradient(W * 0.62, H * 0.14, 24, W * 0.62, H * 0.14, W * 0.54);
      orb.addColorStop(0, day ? 'rgba(255,250,240,0.92)' : 'rgba(180,206,242,0.09)');
      orb.addColorStop(0.45, day ? 'rgba(255,243,224,0.40)' : 'rgba(120,150,195,0.03)');
      orb.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = orb; ctx.fillRect(0, 0, W, H);

      if (day) {
        ctx.save(); ctx.filter = 'blur(24px)';
        const drift = Math.sin(p * 0.5) * 10;
        for (let i = 0; i < 3; i++) {
          const x0 = W * (0.48 + i * 0.14) + drift;
          quad(ctx, { x: x0, y: 0 }, { x: x0 + 110, y: 0 }, { x: x0 - 240, y: H * 0.78 }, { x: x0 - 360, y: H * 0.78 },
            lg(ctx, x0, 0, x0 - 320, H * 0.78, [[0, 'rgba(255,252,245,0.38)'], [0.55, 'rgba(255,248,236,0.16)'], [1, 'rgba(255,248,236,0)']]));
        }
        ctx.restore();
      } else {
        const bounce = ctx.createRadialGradient(W * 0.34, H * 0.46, 20, W * 0.34, H * 0.46, 520);
        bounce.addColorStop(0, 'rgba(244,194,122,0.045)'); bounce.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = bounce; ctx.fillRect(0, 0, W, H);
      }

      const [lX, aX, rX] = [56 * Math.min(1, W / 1280), Math.min(436, W * 0.31), Math.min(678, W * 0.48)];
      const [aY, bY] = [Math.max(84, H * 0.108), H - 90];
      const [lY, rY] = [aY + 76, aY + 100];

      const trail = ctx.createRadialGradient(rX + 80, H * 0.56, 10, rX + 80, H * 0.56, 320);
      trail.addColorStop(0, day ? 'rgba(218,224,232,0.22)' : 'rgba(24,34,52,0.22)'); trail.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = trail; ctx.fillRect(rX - 120, H * 0.22, 460, 480);

      quad(ctx, { x: lX, y: lY }, { x: aX, y: aY }, { x: aX, y: bY }, { x: lX, y: bY },
        lg(ctx, lX, aY, aX, bY, day ? [[0, '#6F7D8F'], [0.55, '#8A98A8'], [0.86, '#CFD5DB'], [1, '#F2F2F0']] : [[0, '#131A24'], [0.55, '#0D121A'], [1, '#070A0F']]));
      quad(ctx, { x: aX, y: aY }, { x: rX, y: rY }, { x: rX, y: bY }, { x: aX, y: bY },
        lg(ctx, aX, aY, rX, bY, day ? [[0, '#F5F1EA'], [0.55, '#E5DFD5'], [0.86, '#EAE8E4'], [1, '#F2F2F0']] : [[0, '#1C2533'], [0.55, '#121822'], [1, '#070A0F']]));

      ctx.strokeStyle = day ? 'rgba(255,253,248,0.96)' : 'rgba(205,224,248,0.28)'; ctx.lineWidth = day ? 1.5 : 1.2;
      ctx.beginPath(); ctx.moveTo(lX, lY); ctx.lineTo(aX, aY); ctx.lineTo(rX, rY); ctx.moveTo(aX, aY); ctx.lineTo(aX, bY - 110); ctx.stroke();

      const span = bY - 120 - aY;
      const pt = (x0: number, x1: number, y0: number, y1: number, u: number): Pt => ({ x: x0 + u * (x1 - x0), y: y0 + u * (y1 - y0) });
      for (let f = 0; f < 9; f++) {
        const [t0, t1, fade] = [f / 9, (f + 0.66) / 9, f >= 6 ? Math.max(0.15, 1 - (f - 5) * 0.28) : 1];
        const [ys0, ys1, yl0, yl1, yr0, yr1] = [aY + 30 + t0 * span, aY + 30 + t1 * span, lY + 22 + t0 * (span - 48), lY + 22 + t1 * (span - 48), rY + 20 + t0 * (span - 64), rY + 20 + t1 * (span - 64)];
        const bay = (u0: number, u1: number, code: string, right: boolean) => {
          const [p00, p10] = right ? [pt(aX, rX, ys0, yr0, u0), pt(aX, rX, ys0, yr0, u1)] : [pt(lX, aX, yl0, ys0, u0), pt(lX, aX, yl0, ys0, u1)];
          const [p11, p01] = right ? [pt(aX, rX, ys1, yr1, u1), pt(aX, rX, ys1, yr1, u0)] : [pt(lX, aX, yl1, ys1, u1), pt(lX, aX, yl1, ys1, u0)];
          ctx.save(); ctx.globalAlpha = fade;
          if (day) {
            quad(ctx, p00, p10, p11, p01, lg(ctx, p00.x, p00.y, p01.x, p01.y,
              right ? [[0, '#788696'], [0.32, '#A9BFD3'], [0.84, '#D5E1EC'], [1, '#F1ECE4']] : [[0, '#404D5E'], [0.32, '#6A839C'], [0.84, '#99B3CA'], [1, '#B3C7D9']]));
            if (GLINT.has(`${f}-${code}`)) quad(ctx, p00, p10, p11, p01, lg(ctx, p00.x, p00.y, p11.x, p11.y, [[0, 'rgba(255,252,245,0)'], [0.45, 'rgba(255,252,245,0.34)'], [1, 'rgba(255,252,245,0)']]));
          } else if (LIT.has(`${f}-${code}`)) {
            const b = 0.88 + 0.12 * Math.sin(p + f * 1.1); const [cx, cy] = [(p00.x + p11.x) / 2, (p00.y + p11.y) / 2];
            const sp = ctx.createRadialGradient(cx, cy, 4, cx, cy, 88);
            sp.addColorStop(0, `rgba(244,194,122,${0.28 * b})`); sp.addColorStop(0.5, `rgba(220,158,82,${0.09 * b})`); sp.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = sp; ctx.fillRect(cx - 90, cy - 60, 180, 120);
            quad(ctx, p00, p10, p11, p01, lg(ctx, p00.x, p00.y, p01.x, p01.y, [[0, `rgba(255,224,174,${0.94 * b})`], [0.6, `rgba(232,168,92,${0.84 * b})`], [1, `rgba(110,72,34,${0.7 * b})`]]));
          } else quad(ctx, p00, p10, p11, p01, right ? '#0A0E15' : '#080C12');
          ctx.strokeStyle = day ? (right ? 'rgba(65,75,88,0.35)' : 'rgba(32,42,54,0.45)') : 'rgba(18,24,34,0.72)'; ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.moveTo(p00.x, p00.y + (p01.y - p00.y) * 0.68); ctx.lineTo(p10.x, p10.y + (p11.y - p10.y) * 0.68); ctx.stroke(); ctx.restore();
        };
        ([[0.08, 0.34, 'L0'], [0.39, 0.65, 'L1'], [0.7, 0.94, 'L2']] as const).forEach(([u0, u1, c]) => bay(u0, u1, c, false));
        ([[0.09, 0.47, 'R0'], [0.54, 0.91, 'R1']] as const).forEach(([u0, u1, c]) => bay(u0, u1, c, true));
        ctx.save(); ctx.globalAlpha = fade; ctx.strokeStyle = day ? 'rgba(255,252,246,0.40)' : 'rgba(205,222,245,0.11)';
        ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(lX, yl1); ctx.lineTo(aX, ys1); ctx.lineTo(rX, yr1); ctx.stroke(); ctx.restore();
      }
    };

    resize(); draw(phase);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { resize(); draw(phase); }) : null;
    ro?.observe(canvas);
    if (!reduced) { const tick = () => { phase += 0.015; draw(phase); raf = window.requestAnimationFrame(tick); }; raf = window.requestAnimationFrame(tick); }
    return () => { ro?.disconnect(); if (raf) window.cancelAnimationFrame(raf); };
  }, [theme]);

  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 block h-full w-full" />;
}
