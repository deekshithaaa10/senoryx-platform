'use client';
import { useEffect, useRef, type PointerEvent } from 'react';

export interface Stroke { color: string; width: number; points: [number, number][] }
const W = 1600, H = 1000;

/** A whiteboard. Points are stored as 0–1 so it looks the same on every screen. Read-only without `pen`. */
export function Board({ strokes, pen, onStroke, className = '' }: { strokes: Stroke[]; pen?: { color: string; width: number }; onStroke?: (s: Stroke) => void; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null), now = useRef<Stroke | null>(null);
  const line = (g: CanvasRenderingContext2D, s: Stroke, from = 0) => {
    g.strokeStyle = g.fillStyle = s.color; g.lineWidth = s.width * 1.6; g.lineCap = g.lineJoin = 'round';
    g.beginPath(); s.points.slice(from).forEach(([x, y], i) => (i ? g.lineTo(x * W, y * H) : g.moveTo(x * W, y * H)));
    if (s.points.length === 1) { const [x, y] = s.points[0]; g.arc(x * W, y * H, s.width * 0.8, 0, 7); g.fill(); } else g.stroke();
  };
  useEffect(() => { const g = ref.current!.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); strokes.forEach((s) => line(g, s)); if (now.current) line(g, now.current); }, [strokes]);
  const at = (e: PointerEvent): [number, number] => { const r = ref.current!.getBoundingClientRect(), c = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10_000) / 10_000; return [c((e.clientX - r.left) / r.width), c((e.clientY - r.top) / r.height)]; };
  const end = () => { const s = now.current; now.current = null; if (s) onStroke?.(s); };
  return (
    <canvas ref={ref} width={W} height={H} role="img" aria-label="Whiteboard" className={`rounded-xl bg-white ${pen ? 'cursor-crosshair touch-none' : ''} ${className}`} style={{ aspectRatio: '16 / 10' }}
      onPointerDown={(e) => { if (!pen) return; e.currentTarget.setPointerCapture(e.pointerId); now.current = { ...pen, points: [at(e)] }; line(ref.current!.getContext('2d')!, now.current); }}
      onPointerMove={(e) => { const s = now.current; if (!s) return; s.points.push(at(e)); line(ref.current!.getContext('2d')!, s, s.points.length - 2); if (s.points.length >= 1500) end(); }}
      onPointerUp={end} onPointerCancel={end} />
  );
}
