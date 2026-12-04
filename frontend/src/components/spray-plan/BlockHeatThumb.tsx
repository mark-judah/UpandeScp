/**
 * One block's heat thumbnail on a canvas: the smear from lib/block-heat scaled up smoothly (the
 * blur is the point), the block outline on top. No WebGL; drawn once per change.
 */
import { useEffect, useMemo, useRef } from "react";
import { buildThumbnail, type BlockHeat } from "@/lib/block-heat";
import { rgbOf } from "@/lib/pest-tone";

const W = 200;
const MAX_H = 120;

export function BlockHeatThumb({
  block, features, heat, obs, color, label,
}: {
  block: string;
  features: Array<{ geometry: any; properties?: any }>;
  heat: BlockHeat | undefined;
  obs: number;
  color: string;
  label: string;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const hex = useMemo(() => {
    const c = rgbOf(color);
    return c ? `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}` : "#5a5a54";
  }, [color]);
  const style = useMemo(
    () => features.find((f) => f.geometry && (f.properties?.block || f.properties?.block_label || f.properties?.name) === block)?.properties?.heat_style,
    [features, block],
  );
  const thumb = useMemo(() => buildThumbnail(block, features, heat, obs, hex, style), [block, features, heat, obs, hex, style]);

  const h = thumb ? Math.min(MAX_H, Math.round(W / thumb.aspect)) : 64;
  const w = thumb ? Math.round(h * thumb.aspect) : W;

  useEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext?.("2d");
    if (!cv || !ctx || !thumb) return;
    ctx.clearRect(0, 0, cv.width, cv.height);
    const off = document.createElement("canvas");
    off.width = thumb.cols;
    off.height = thumb.rows;
    off.getContext("2d")?.putImageData(new ImageData(thumb.rgba as Uint8ClampedArray<ArrayBuffer>, thumb.cols, thumb.rows), 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.filter = "blur(1.5px)";
    ctx.drawImage(off, 0, 0, cv.width, cv.height);
    ctx.filter = "none";
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(42,42,38,0.55)";
    ctx.lineJoin = "round";
    for (const ring of thumb.outline) {
      ctx.beginPath();
      ring.forEach(([x, y], i) => (i ? ctx.lineTo(x * cv.width, y * cv.height) : ctx.moveTo(x * cv.width, y * cv.height)));
      ctx.closePath();
      ctx.stroke();
    }
  }, [thumb, w, h]);

  return (
    <canvas
      ref={ref}
      width={w}
      height={h}
      role="img"
      aria-label={label}
      data-testid="block-heat-thumb"
      data-obs={obs}
      className="block h-[7.5rem] w-full object-contain"
    />
  );
}
