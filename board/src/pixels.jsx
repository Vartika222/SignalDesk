// Every pixel shape on the site: small icons here, and the 3D model on the landing page builds from the same rows.
// "#" is a pixel, "-" and "=" are holes in the icon (in 3D: a line of text, and the highlighted line).
export const SHAPES = {
  filing: ["########....", "#########...", "##########..", "############", "############", "##------####", "############", "##========##",
    "############", "##=====#####", "############", "##-------###", "############", "############"],
  raised: ["......#......", ".....###.....", "....#####....", "...#######...", "..#########..", ".###########.", "#############",
    "....#####....", "....#####....", "....#####....", "....#####....", "....#####....", "....#####...."],
  not_sure: [".#######.", "#########", "###...###", "###...###", "......###", ".....####", "...#####.", "...###...", "...###...",
    ".........", "...###...", "...###..."],
  search: ["..####....", ".######...", "##....##..", "##....##..", "##....##..", "##....##..", ".######...", "..#####...", "......###.", ".......###"],
  check: [".........#", "........##", ".......###", "#.....###.", "##...###..", "###.###...", ".#####....", "..###.....", "...#......"],
  insider: ["...####...", "..######..", "..######..", "...####...", "..........", ".########.", "##########", "##########", "##########"],
  cross: ["##....##", "###..###", ".######.", "..####..", "..####..", ".######.", "###..###", "##....##"],
  bell: ["....##....", "..######..", ".########.", ".########.", ".########.", ".########.", "##########", "##########", "..........", "....##...."],
};
SHAPES.lowered = [...SHAPES.raised].reverse();

export function Pixel({ name, size = 14, ...rest }) {
  const rows = SHAPES[name], w = rows[0].length, h = rows.length, n = Math.max(w, h);
  const d = rows.flatMap((row, y) => [...row].map((c, x) => (c === "#" ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return (
    <svg width={size} height={size} viewBox={`${(w - n) / 2} ${(h - n) / 2} ${n} ${n}`} shapeRendering="crispEdges" aria-hidden="true" {...rest}>
      <path d={d} fill="currentColor" />
    </svg>
  );
}

const INK = { k: "var(--fill)", o: "var(--khaki)", y: "var(--yellow)", b: "var(--hover)", ".": "none" };

/** Stray blocks: each row is a string of k (carbon), o (khaki), y (yellow), b (bone) and "." (gap). */
export function Blocks({ rows, size = 12, className = "" }) {
  const w = Math.max(...rows.map((r) => r.length));
  return (
    <svg className={`blocks ${className}`} width={w * size} height={rows.length * size} viewBox={`0 0 ${w} ${rows.length}`} shapeRendering="crispEdges" aria-hidden="true">
      {rows.flatMap((row, y) => [...row].map((c, x) => c !== "." && <rect key={`${x},${y}`} x={x} y={y} width="1.02" height="1.02" fill={INK[c]} />))}
    </svg>
  );
}

/** The transparency checkerboard, cut to a pixel blob. */
export function Checker({ className = "" }) {
  const cells = [];
  for (let y = 0; y < 30; y++) for (let x = 0; x < 60; x++) {
    const u = (x - 30) / 30, v = (y - 15) / 15, a = Math.atan2(v, u);
    if (Math.hypot(u, v) < 0.72 + 0.16 * Math.sin(3 * a + 0.6) + 0.1 * Math.sin(5 * a) && (x + y) % 2) cells.push(`M${x} ${y}h1v1h-1z`);
  }
  return <svg className={`checker ${className}`} viewBox="0 0 60 30" shapeRendering="crispEdges" aria-hidden="true"><path d={cells.join("")} fill="var(--line)" /></svg>;
}
