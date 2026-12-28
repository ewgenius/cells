import { useEffect, useRef } from "react";

interface DitherCanvasProps {
  width: number;
  height: number;
  className?: string;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  ariaLabel?: string;
}

export function DitherCanvas({ width, height, className, draw, ariaLabel }: DitherCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Synchronize halftone illustration pixels with the Canvas2D drawing context.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.clearRect(0, 0, width, height);
    draw(ctx, width, height);
    ctx.restore();
  }, [width, height, draw]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      className={`dither-canvas ${className ?? ""}`.trim()}
      aria-label={ariaLabel}
      role={ariaLabel ? "img" : undefined}
    />
  );
}
