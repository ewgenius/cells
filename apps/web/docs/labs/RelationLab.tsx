import { useReducer } from "react";
import { LabCard } from "../components/LabCard.tsx";
import type { LabCardOutcome } from "../components/LabCard.tsx";
import type {
  DocsWasm,
  PrefabInstanceSnap,
  RelationDemoSnap,
  TreeNodeSnap,
} from "../wasm.ts";
import "./RelationLab.css";

interface RelationLabProps {
  wasm: DocsWasm;
}

type LabMode = "mobile" | "cookie";

type LastAction =
  | { kind: "idle" }
  | { kind: "snipped"; label: string; removedCount: number }
  | { kind: "cycle_blocked" }
  | { kind: "cycle_noop" }
  | { kind: "recipe_resized"; hp: number }
  | { kind: "cookie_overridden"; label: string; hp: number }
  | { kind: "cookie_inherited"; label: string; hp: number }
  | { kind: "reset" };

interface LabState {
  mode: LabMode;
  snap: RelationDemoSnap;
  hoveredRaw: string | null;
  action: LastAction;
}

type LabEvent =
  | { type: "mode_changed"; mode: LabMode }
  | { type: "hovered"; raw: string | null }
  | { type: "snipped"; snap: RelationDemoSnap; label: string; removedCount: number }
  | { type: "cycle_tested"; snap: RelationDemoSnap }
  | { type: "recipe_resized"; snap: RelationDemoSnap; hp: number }
  | { type: "cookie_toggled"; snap: RelationDemoSnap; label: string; nowOverridden: boolean; hp: number }
  | { type: "reset"; snap: RelationDemoSnap };

function assertNever(x: never): never {
  throw new Error(`Unhandled event: ${JSON.stringify(x)}`);
}

function reducer(state: LabState, event: LabEvent): LabState {
  switch (event.type) {
    case "mode_changed":
      return {
        ...state,
        mode: event.mode,
        hoveredRaw: null,
        action: { kind: "idle" },
      };
    case "hovered":
      return state.hoveredRaw === event.raw
        ? state
        : { ...state, hoveredRaw: event.raw };
    case "snipped":
      return {
        ...state,
        snap: event.snap,
        hoveredRaw: null,
        action: {
          kind: "snipped",
          label: event.label,
          removedCount: event.removedCount,
        },
      };
    case "cycle_tested":
      return {
        ...state,
        snap: event.snap,
        action: event.snap.cycle_rejected
          ? { kind: "cycle_blocked" }
          : { kind: "cycle_noop" },
      };
    case "recipe_resized":
      return {
        ...state,
        snap: event.snap,
        action: { kind: "recipe_resized", hp: event.hp },
      };
    case "cookie_toggled":
      return {
        ...state,
        snap: event.snap,
        action: event.nowOverridden
          ? { kind: "cookie_overridden", label: event.label, hp: event.hp }
          : { kind: "cookie_inherited", label: event.label, hp: event.hp },
      };
    case "reset":
      return {
        ...state,
        snap: event.snap,
        hoveredRaw: null,
        action: { kind: "reset" },
      };
    default:
      return assertNever(event);
  }
}

/* ------------------------------------------------------------------ */
/* Dynamic layout helpers for the Hanging Kinetic Mobile (ChildOf)    */
/* ------------------------------------------------------------------ */

interface PositionedNode {
  node: TreeNodeSnap;
  x: number;
  y: number;
  barHalfW: number;
  childXs: number[];
  isBar: boolean;
}

function collectSubtree(nodes: TreeNodeSnap[], rootRaw: string | null): Set<string> {
  const out = new Set<string>();
  if (!rootRaw) return out;
  const childrenByParent = new Map<string, string[]>();
  for (const n of nodes) {
    const list = childrenByParent.get(n.parent) ?? [];
    list.push(n.raw);
    childrenByParent.set(n.parent, list);
  }
  const stack = [rootRaw];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || out.has(cur)) continue;
    out.add(cur);
    const kids = childrenByParent.get(cur);
    if (kids) {
      for (const k of kids) stack.push(k);
    }
  }
  return out;
}

function isBarLabel(label: string): boolean {
  return label === "beam" || label.endsWith("_arm");
}

function layoutMobile(nodes: TreeNodeSnap[]): {
  items: PositionedNode[];
  byRaw: Map<string, PositionedNode>;
  rootPos: PositionedNode | null;
  deepestPos: PositionedNode | null;
} {
  if (nodes.length === 0) {
    return { items: [], byRaw: new Map(), rootPos: null, deepestPos: null };
  }

  const nodeSet = new Set(nodes.map((n) => n.raw));
  const childrenByParent = new Map<string, TreeNodeSnap[]>();
  const roots: TreeNodeSnap[] = [];

  for (const n of nodes) {
    if (n.parent === "0" || !nodeSet.has(n.parent)) {
      roots.push(n);
    } else {
      const list = childrenByParent.get(n.parent) ?? [];
      list.push(n);
      childrenByParent.set(n.parent, list);
    }
  }

  const leafWeight = new Map<string, number>();
  const computeWeight = (node: TreeNodeSnap): number => {
    const kids = childrenByParent.get(node.raw) ?? [];
    if (kids.length === 0) {
      leafWeight.set(node.raw, 1);
      return 1;
    }
    let sum = 0;
    for (const k of kids) sum += computeWeight(k);
    leafWeight.set(node.raw, sum);
    return sum;
  };
  for (const r of roots) computeWeight(r);

  const maxDepth = nodes.reduce((best, n) => Math.max(best, n.depth), 0);
  const topY = 58;
  const bottomY = maxDepth >= 3 ? 222 : 204;
  const yForDepth = (d: number): number => {
    if (maxDepth === 0) return 96;
    if (maxDepth <= 2) return topY + d * 73;
    return topY + (d / maxDepth) * (bottomY - topY);
  };

  const items: PositionedNode[] = [];
  const byRaw = new Map<string, PositionedNode>();

  const place = (node: TreeNodeSnap, spanL: number, spanR: number): PositionedNode => {
    const kids = childrenByParent.get(node.raw) ?? [];
    const totalW = leafWeight.get(node.raw) ?? 1;
    const x = (spanL + spanR) * 0.5;
    const y = yForDepth(node.depth);

    const childXs: number[] = [];
    if (kids.length > 0) {
      let cursor = spanL;
      for (const k of kids) {
        const kw = leafWeight.get(k.raw) ?? 1;
        const share = ((spanR - spanL) * kw) / totalW;
        const placed = place(k, cursor, cursor + share);
        childXs.push(placed.x);
        cursor += share;
      }
    }

    const isBar = kids.length > 0 || isBarLabel(node.label);
    let barHalfW = 34;
    if (node.label === "beam") {
      barHalfW = Math.max(108, childXs.length > 1 ? Math.max(...childXs.map((cx) => Math.abs(cx - x))) + 24 : 108);
    } else if (kids.length > 0) {
      const furthest = Math.max(...childXs.map((cx) => Math.abs(cx - x)));
      barHalfW = Math.max(54, furthest + 20);
    } else if (isBarLabel(node.label)) {
      barHalfW = 46;
    }

    const pos: PositionedNode = { node, x, y, barHalfW, childXs, isBar };
    items.push(pos);
    byRaw.set(node.raw, pos);
    return pos;
  };

  const totalRootW = roots.reduce((sum, r) => sum + (leafWeight.get(r.raw) ?? 1), 0);
  const availL = 74;
  const availR = 486;
  let rootCursor = availL;
  for (const r of roots) {
    const rw = leafWeight.get(r.raw) ?? 1;
    const share = ((availR - availL) * rw) / Math.max(1, totalRootW);
    place(r, rootCursor, rootCursor + share);
    rootCursor += share;
  }

  // Match RelationDemo.try_cycle(): root = tree[0], deepest = last node with max depth
  const rootPos = byRaw.get(nodes[0].raw) ?? null;
  let deepestNode = nodes[0];
  let bestDepth = 0;
  for (const n of nodes) {
    if (n.depth >= bestDepth) {
      bestDepth = n.depth;
      deepestNode = n;
    }
  }
  const deepestPos = byRaw.get(deepestNode.raw) ?? null;

  return { items, byRaw, rootPos, deepestPos };
}

function humanNodeName(label: string): string {
  switch (label) {
    case "beam":
      return "top beam";
    case "left_arm":
      return "left arm";
    case "right_arm":
      return "right arm";
    default:
      return label.replace("_", " ");
  }
}

/* ------------------------------------------------------------------ */
/* Cookie geometry helpers                                            */
/* ------------------------------------------------------------------ */

const COOKIE_CHIPS: ReadonlyArray<{ nx: number; ny: number; rx: number; ry: number; rot: number }> = [
  { nx: -0.44, ny: -0.26, rx: 0.14, ry: 0.11, rot: -18 },
  { nx: 0.34, ny: -0.34, rx: 0.13, ry: 0.10, rot: 22 },
  { nx: -0.08, ny: 0.06, rx: 0.15, ry: 0.11, rot: 8 },
  { nx: -0.42, ny: 0.36, rx: 0.13, ry: 0.10, rot: 35 },
  { nx: 0.38, ny: 0.28, rx: 0.14, ry: 0.11, rot: -25 },
  { nx: 0.08, ny: 0.50, rx: 0.11, ry: 0.09, rot: 12 },
  { nx: 0.02, ny: -0.52, rx: 0.11, ry: 0.09, rot: -10 },
];

function cookieRadius(hp: number): number {
  const clamped = Math.max(40, Math.min(160, hp));
  return 20 + ((clamped - 40) / 120) * 19;
}

function scallopedIcingPath(r: number): string {
  const topR = r * 1.03;
  const startX = -topR;
  const endX = topR;
  const dripY = r * 0.14;
  return [
    `M ${startX.toFixed(1)} 0`,
    `A ${topR.toFixed(1)} ${topR.toFixed(1)} 0 0 1 ${endX.toFixed(1)} 0`,
    `Q ${(r * 0.72).toFixed(1)} ${(dripY + r * 0.22).toFixed(1)} ${(r * 0.48).toFixed(1)} ${(dripY * 0.5).toFixed(1)}`,
    `Q ${(r * 0.24).toFixed(1)} ${(dripY + r * 0.34).toFixed(1)} 0 ${(dripY * 0.55).toFixed(1)}`,
    `Q ${(-r * 0.24).toFixed(1)} ${(dripY + r * 0.30).toFixed(1)} ${(-r * 0.48).toFixed(1)} ${(dripY * 0.45).toFixed(1)}`,
    `Q ${(-r * 0.74).toFixed(1)} ${(dripY + r * 0.24).toFixed(1)} ${startX.toFixed(1)} 0`,
    "Z",
  ].join(" ");
}

function wavyCookiePath(r: number): string {
  const lobes = 12;
  const pts: string[] = [];
  for (let i = 0; i < lobes; i += 1) {
    const a = (i / lobes) * Math.PI * 2;
    const wobble = i % 2 === 0 ? 1.03 : 0.96;
    const px = Math.cos(a) * r * wobble;
    const py = Math.sin(a) * r * wobble;
    if (i === 0) {
      pts.push(`M ${px.toFixed(1)} ${py.toFixed(1)}`);
    } else {
      const prevA = ((i - 0.5) / lobes) * Math.PI * 2;
      const ctrlR = r * (i % 2 === 0 ? 0.99 : 1.04);
      const cx = Math.cos(prevA) * ctrlR;
      const cy = Math.sin(prevA) * ctrlR;
      pts.push(`Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${px.toFixed(1)} ${py.toFixed(1)}`);
    }
  }
  const midLast = ((lobes - 0.5) / lobes) * Math.PI * 2;
  const endR = r * 1.03;
  pts.push(
    `Q ${(Math.cos(midLast) * r * 1.02).toFixed(1)} ${(Math.sin(midLast) * r * 1.02).toFixed(1)} ${endR.toFixed(1)} 0 Z`,
  );
  return pts.join(" ");
}

/* ------------------------------------------------------------------ */
/* Snippets                                                           */
/* ------------------------------------------------------------------ */

const MOBILE_CODE = `let child_of = cells.RelationId.new(cells.REL_CHILD_OF)
let _ = w.link(left_arm, child_of, beam)?
let _ = w.link(star, child_of, left_arm)?
w.despawn(left_arm)? // cascades to descendants
w.link(beam, child_of, star)? // Err: CycleDetected`;

function cookieCode(prefabHp: number): string {
  return `let c0 = w.instantiate_prefab(recipe)?
let _ = w.set_word(recipe, c_size, ${prefabHp})?
let _ = w.set_word(c1, c_size, 60)? // local override
let _ = w.remove_component(c1, c_size)? // back to inherit
let size = w.get_word_resolved(c0, c_size)?`;
}

/* ------------------------------------------------------------------ */
/* Hanging Charm SVG Renderers                                        */
/* ------------------------------------------------------------------ */

function CharmArt({
  node,
  barHalfW,
  isHot,
}: {
  node: TreeNodeSnap;
  barHalfW: number;
  isHot: boolean;
}) {
  if (node.label === "beam" || node.label.endsWith("_arm")) {
    const isBeam = node.label === "beam";
    const h = isBeam ? 13 : 10;
    return (
      <g>
        {/* Top brass hanging eye */}
        <circle
          cx={0}
          cy={-h / 2 - 4}
          r={4}
          fill="none"
          stroke={isHot ? "#ff8c92" : "#e2b86b"}
          strokeWidth={1.8}
        />
        {/* Wooden / brass crossbar body */}
        <rect
          x={-barHalfW}
          y={-h / 2}
          width={barHalfW * 2}
          height={h}
          rx={h / 2}
          fill={isHot ? "url(#rel-bar-hot)" : isBeam ? "url(#rel-bar-main)" : "url(#rel-bar-arm)"}
          stroke={isHot ? "#ff8c92" : "rgba(255, 226, 173, 0.35)"}
          strokeWidth={isHot ? 1.5 : 1}
        />
        {/* Subtle top wood highlight */}
        <line
          x1={-barHalfW + 8}
          y1={-h / 2 + 2.6}
          x2={barHalfW - 8}
          y2={-h / 2 + 2.6}
          stroke={isHot ? "rgba(255,255,255,0.45)" : "rgba(255,244,218,0.28)"}
          strokeWidth={1.4}
          strokeLinecap="round"
        />
        {/* Brass end caps */}
        <circle cx={-barHalfW + 4} cy={0} r={isBeam ? 3.2 : 2.6} fill={isHot ? "#ffd9dc" : "#e5bc70"} />
        <circle cx={barHalfW - 4} cy={0} r={isBeam ? 3.2 : 2.6} fill={isHot ? "#ffd9dc" : "#e5bc70"} />
      </g>
    );
  }

  if (node.label === "star") {
    return (
      <g>
        <circle
          cx={0}
          cy={-23}
          r={3.5}
          fill="none"
          stroke={isHot ? "#ff8c92" : "#e2b86b"}
          strokeWidth={1.6}
        />
        <polygon
          points="0,-21 5.6,-7.2 20.5,-6.2 9.1,3.5 12.7,18 0,10 -12.7,18 -9.1,3.5 -20.5,-6.2 -5.6,-7.2"
          fill={isHot ? "url(#rel-hot-grad)" : "url(#rel-star-grad)"}
          stroke={isHot ? "#ffb2b6" : "#ffe6a8"}
          strokeWidth={1.4}
          strokeLinejoin="round"
        />
        <polygon
          points="0,-13 3.1,-4.2 11.4,-3.6 5.2,1.8 7.2,10.2 0,5.6 -7.2,10.2 -5.2,1.8 -11.4,-3.6 -3.1,-4.2"
          fill="rgba(255, 248, 224, 0.24)"
        />
      </g>
    );
  }

  if (node.label === "bell") {
    return (
      <g>
        <circle
          cx={0}
          cy={-20}
          r={3.8}
          fill="none"
          stroke={isHot ? "#ff8c92" : "#e2b86b"}
          strokeWidth={1.6}
        />
        {/* Golden clapper peeking underneath */}
        <circle
          cx={0}
          cy={14}
          r={4.2}
          fill={isHot ? "#ffd9dc" : "#f4b942"}
          stroke={isHot ? "#f2545b" : "#9c6d17"}
          strokeWidth={1}
        />
        {/* Bell silhouette */}
        <path
          d="M 0 -17 C -9 -17 -13 -9 -13.5 1 C -14 7 -17 10 -19.5 12.5 L 19.5 12.5 C 17 10 14 7 13.5 1 C 13 -9 9 -17 0 -17 Z"
          fill={isHot ? "url(#rel-hot-grad)" : "url(#rel-bell-grad)"}
          stroke={isHot ? "#ffb2b6" : "#a4f0dc"}
          strokeWidth={1.4}
          strokeLinejoin="round"
        />
        {/* Gloss highlight */}
        <path
          d="M -6.5 -10 C -8 -5 -8.5 1 -10.5 7.5"
          fill="none"
          stroke="rgba(255, 255, 255, 0.36)"
          strokeWidth={2.2}
          strokeLinecap="round"
        />
        {/* Rim ridge */}
        <rect
          x={-19.5}
          y={10.2}
          width={39}
          height={3.6}
          rx={1.8}
          fill={isHot ? "#ff8c92" : "#70dfc3"}
        />
      </g>
    );
  }

  if (node.label === "moon") {
    return (
      <g>
        <circle
          cx={0}
          cy={-22}
          r={3.5}
          fill="none"
          stroke={isHot ? "#ff8c92" : "#e2b86b"}
          strokeWidth={1.6}
        />
        {/* Crescent moon silhouette */}
        <path
          d="M 6 -19 A 19 19 0 1 0 15 11 A 14.5 14.5 0 1 1 6 -19 Z"
          fill={isHot ? "url(#rel-hot-grad)" : "url(#rel-moon-grad)"}
          stroke={isHot ? "#ffb2b6" : "#cde3ff"}
          strokeWidth={1.4}
          strokeLinejoin="round"
        />
        {/* Tiny crater accents */}
        <circle cx={-8.5} cy={-3.5} r={2.2} fill="rgba(95, 168, 255, 0.25)" />
        <circle cx={-5} cy={7} r={1.6} fill="rgba(95, 168, 255, 0.20)" />
        <circle cx={-2} cy={-11} r={1.3} fill="rgba(255, 255, 255, 0.45)" />
      </g>
    );
  }

  return (
    <g>
      <circle
        cx={0}
        cy={-18}
        r={3.2}
        fill="none"
        stroke={isHot ? "#ff8c92" : "#e2b86b"}
        strokeWidth={1.5}
      />
      <circle
        cx={0}
        cy={0}
        r={14}
        fill={isHot ? "url(#rel-hot-grad)" : "#283148"}
        stroke={isHot ? "#ffb2b6" : "rgba(255,255,255,0.3)"}
        strokeWidth={1.4}
      />
    </g>
  );
}

/* ------------------------------------------------------------------ */
/* Main Lab Component                                                 */
/* ------------------------------------------------------------------ */

export function RelationLab({ wasm }: RelationLabProps) {
  const [state, dispatch] = useReducer(reducer, wasm, (w): LabState => ({
    mode: "mobile",
    snap: w.relSnap(),
    hoveredRaw: null,
    action: { kind: "idle" },
  }));

  const { mode, snap, hoveredRaw, action } = state;

  const handleReset = () => {
    dispatch({ type: "reset", snap: wasm.relReset() });
  };

  const handleSnip = (node: TreeNodeSnap) => {
    const before = snap.tree.length;
    const next = wasm.relDespawn(node.raw);
    const removedCount = Math.max(1, before - next.tree.length);
    dispatch({ type: "snipped", snap: next, label: node.label, removedCount });
  };

  const handleTryCycle = () => {
    dispatch({ type: "cycle_tested", snap: wasm.relTryCycle() });
  };

  const handleRecipeSize = (hp: number) => {
    dispatch({ type: "recipe_resized", snap: wasm.relSetPrefabHp(hp), hp });
  };

  const handleToggleCookie = (inst: PrefabInstanceSnap) => {
    const willOverride = !inst.hp_overridden;
    const targetHp = willOverride ? 60 : 0;
    const next = wasm.relOverrideHp(inst.raw, targetHp);
    const updated = next.instances.find((i) => i.raw === inst.raw);
    dispatch({
      type: "cookie_toggled",
      snap: next,
      label: inst.label,
      nowOverridden: willOverride,
      hp: updated?.hp ?? (willOverride ? 60 : next.prefab_hp),
    });
  };

  /* Mobile layout + hover subtree */
  const mobile = layoutMobile(snap.tree);
  const hoveredSubtree = mode === "mobile" ? collectSubtree(snap.tree, hoveredRaw) : new Set<string>();
  const hoveredPos = hoveredRaw ? mobile.byRaw.get(hoveredRaw) ?? null : null;
  const canTryCycle = snap.tree.length >= 2;

  /* Derived outcome, highlight line, and code note */
  let outcome: LabCardOutcome;
  let codeHighlightLine: number | undefined;
  let codeNote: string;

  if (mode === "mobile") {
    switch (action.kind) {
      case "snipped":
        outcome = {
          badge: action.removedCount > 1 ? `Cascade x${action.removedCount}` : "Snipped",
          tone: "coral",
          text:
            action.removedCount > 1
              ? `Despawning ${humanNodeName(action.label)} removed it plus ${action.removedCount - 1} hanging piece${action.removedCount - 1 === 1 ? "" : "s"} automatically.`
              : `Despawned ${humanNodeName(action.label)}.`,
        };
        codeHighlightLine = 4;
        codeNote = "Despawning a parent cascades through every ChildOf descendant in one call.";
        break;
      case "cycle_blocked":
        outcome = {
          badge: "CycleDetected",
          tone: "coral",
          text: `Blocked tying ${humanNodeName(mobile.rootPos?.node.label ?? "beam")} under ${humanNodeName(mobile.deepestPos?.node.label ?? "leaf")}. A mobile cannot loop back onto itself.`,
        };
        codeHighlightLine = 5;
        codeNote = "Cells validates ChildOf links on write and rejects any edge that creates a cycle.";
        break;
      case "cycle_noop":
        outcome = {
          badge: "Need 2 pieces",
          tone: "neutral",
          text: "Reset the mobile to test tying the top beam to the deepest charm.",
        };
        codeHighlightLine = 2;
        codeNote = "Cycle checks require a parent-child chain with at least two live pieces.";
        break;
      case "reset":
        outcome = {
          badge: "Rehung",
          tone: "teal",
          text: `All ${snap.tree.length} mobile pieces are hanging from the ceiling beam again.`,
        };
        codeHighlightLine = 2;
        codeNote = "Each rod and charm is linked with REL_CHILD_OF to form a strict tree.";
        break;
      default:
        outcome = {
          badge: `${snap.tree.length} Hanging`,
          tone: "neutral",
          text: "Hover any arm or charm to preview the branch that falls when you snip it.",
        };
        codeHighlightLine = 3;
        codeNote = "REL_CHILD_OF links keep parent-child trees cycle-free and cascade on despawn.";
    }
  } else {
    const inheritedCount = snap.instances.filter((i) => !i.hp_overridden).length;
    switch (action.kind) {
      case "recipe_resized":
        outcome = {
          badge: `Recipe ${action.hp}`,
          tone: "teal",
          text: `${inheritedCount} linked cookie${inheritedCount === 1 ? "" : "s"} resized live; custom-frosted cookies kept their own size.`,
        };
        codeHighlightLine = 2;
        codeNote = "Updating the prefab changes every instance that has not overridden that component.";
        break;
      case "cookie_overridden":
        outcome = {
          badge: "Overridden",
          tone: "amber",
          text: `${action.label} now stores its own local size (${action.hp}) and detached from the recipe tube.`,
        };
        codeHighlightLine = 3;
        codeNote = "Writing the component directly on an instance masks the prefab value locally.";
        break;
      case "cookie_inherited":
        outcome = {
          badge: "Inherited",
          tone: "teal",
          text: `${action.label} cleared its override and reconnected to Master Recipe (${action.hp}).`,
        };
        codeHighlightLine = 4;
        codeNote = "Removing the local component restores live IsA inheritance from the prefab.";
        break;
      case "reset":
        outcome = {
          badge: "Fresh Batch",
          tone: "teal",
          text: "Recipe reset to 100. cookie_0 and cookie_2 inherit; cookie_1 holds a custom 60.",
        };
        codeHighlightLine = 1;
        codeNote = "bake/armor uses COMP_FLAG_AUTO_OVERRIDE, so each cookie keeps a copied value.";
        break;
      default:
        outcome = {
          badge: `${inheritedCount}/${snap.instances.length} Linked`,
          tone: "neutral",
          text: "Slide Master Recipe Size to watch connected cookies grow, or click a cookie to frost a custom size.",
        };
        codeHighlightLine = 5;
        codeNote = "get_word_resolved checks the instance first, then walks the IsA link to the prefab.";
    }
  }

  return (
    <LabCard
      eyebrow="Lab 05"
      title="Hanging Mobile & Cookie Recipe"
      goal={
        mode === "mobile"
          ? "Snip any arm or charm to drop its whole branch, then try tying the top beam to the bottom."
          : "Resize the master recipe to scale linked cookies, or click any cookie to override its own size."
      }
      modes={[
        { id: "mobile", label: "Hanging Mobile" },
        { id: "cookie", label: "Cookie Recipe" },
      ]}
      activeMode={mode}
      onModeChange={(id) => dispatch({ type: "mode_changed", mode: id as LabMode })}
      onReset={handleReset}
      controls={
        mode === "mobile" ? (
          <>
            <button
              type="button"
              className={`cta-btn is-primary${canTryCycle && !snap.cycle_rejected ? " is-pulse" : ""}`}
              disabled={!canTryCycle}
              onClick={handleTryCycle}
            >
              Try Tying Top to Bottom
            </button>
            <span className="click-cue">
              {hoveredPos
                ? `Click to snip ${humanNodeName(hoveredPos.node.label)} (${hoveredSubtree.size})`
                : "Click any rod or charm to snip its branch"}
            </span>
          </>
        ) : (
          <>
            <label className="rel-slider-wrap">
              <span className="rel-slider-label">Master Recipe Size</span>
              <input
                type="range"
                className="rel-slider"
                min={40}
                max={160}
                step={5}
                value={snap.prefab_hp}
                onChange={(ev) => handleRecipeSize(Number(ev.target.value))}
              />
              <span className="rel-slider-val">{snap.prefab_hp}</span>
            </label>
            <span className="click-cue">Click any cookie to toggle custom size</span>
          </>
        )
      }
      outcome={outcome}
      code={mode === "mobile" ? MOBILE_CODE : cookieCode(snap.prefab_hp)}
      codeLang="blood"
      codeHighlightLine={codeHighlightLine}
      codeNote={codeNote}
    >
      {mode === "mobile" ? (
        <svg
          className="rel-stage"
          viewBox="0 0 560 270"
          role="img"
          aria-label="Hanging kinetic mobile demonstrating ChildOf hierarchy, cascade delete, and cycle rejection"
          onMouseLeave={() => dispatch({ type: "hovered", raw: null })}
        >
          <defs>
            <radialGradient id="rel-ceil-glow" cx="50%" cy="6%" r="58%">
              <stop offset="0%" stopColor="rgba(244, 185, 66, 0.16)" />
              <stop offset="48%" stopColor="rgba(95, 168, 255, 0.05)" />
              <stop offset="100%" stopColor="rgba(12, 14, 20, 0)" />
            </radialGradient>
            <linearGradient id="rel-bar-main" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#c79557" />
              <stop offset="100%" stopColor="#7a5128" />
            </linearGradient>
            <linearGradient id="rel-bar-arm" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#d9aa6b" />
              <stop offset="100%" stopColor="#8c5f30" />
            </linearGradient>
            <linearGradient id="rel-bar-hot" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ff787f" />
              <stop offset="100%" stopColor="#c7353d" />
            </linearGradient>
            <linearGradient id="rel-star-grad" x1="0" y1="0" x2="0.4" y2="1">
              <stop offset="0%" stopColor="#ffd977" />
              <stop offset="65%" stopColor="#f4b942" />
              <stop offset="100%" stopColor="#c98617" />
            </linearGradient>
            <linearGradient id="rel-bell-grad" x1="0" y1="0" x2="0.3" y2="1">
              <stop offset="0%" stopColor="#6be3c5" />
              <stop offset="70%" stopColor="#3ec9a7" />
              <stop offset="100%" stopColor="#1e876e" />
            </linearGradient>
            <linearGradient id="rel-moon-grad" x1="0" y1="0" x2="0.6" y2="1">
              <stop offset="0%" stopColor="#f5f8ff" />
              <stop offset="55%" stopColor="#a9ceff" />
              <stop offset="100%" stopColor="#5fa8ff" />
            </linearGradient>
            <linearGradient id="rel-hot-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ff8a90" />
              <stop offset="100%" stopColor="#e03a43" />
            </linearGradient>
            <filter id="rel-coral-glow" x="-40%" y="-40%" width="180%" height="180%">
              <feDropShadow dx="0" dy="0" stdDeviation="4.5" floodColor="#f2545b" floodOpacity="0.65" />
            </filter>
            <marker
              id="rel-cycle-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1 L 9 5 L 1 9 z" fill="#ff6b72" />
            </marker>
          </defs>

          {/* Warm studio ceiling stage backdrop */}
          <rect x="0" y="0" width="560" height="270" fill="#0d1018" />
          <rect x="0" y="0" width="560" height="270" fill="url(#rel-ceil-glow)" />

          {/* Subtle ceiling molding */}
          <rect x="0" y="0" width="560" height="14" fill="#171b27" />
          <line x1="0" y1="14" x2="560" y2="14" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />

          {/* Brass ceiling mount rosette & hook */}
          <g transform="translate(280, 14)">
            <rect x="-26" y="-2" width="52" height="7" rx="3.5" fill="#8f6c3a" stroke="#e2b86b" strokeWidth="1" />
            <path
              d="M 0 5 L 0 13 C 0 17 5 18 5 14 C 5 11.5 2.5 11 1.5 12"
              fill="none"
              stroke="#e5bc70"
              strokeWidth="2.1"
              strokeLinecap="round"
            />
          </g>

          {/* Subtle relation chip in top-left corner */}
          <g className="rel-stage-cue" transform="translate(18, 26)">
            <rect
              x="0"
              y="0"
              width="126"
              height="22"
              rx="11"
              fill="rgba(19, 22, 32, 0.84)"
              stroke="rgba(255, 255, 255, 0.12)"
            />
            <circle cx="13" cy="11" r="3.5" fill="#f4b942" />
            <text x="23" y="14" className="rel-mono-xs" fill="#a5aec0">
              REL_CHILD_OF
            </text>
          </g>

          {mobile.items.length === 0 ? (
            <g transform="translate(280, 138)">
              <rect
                x="-132"
                y="-22"
                width="264"
                height="44"
                rx="12"
                fill="rgba(19, 22, 32, 0.86)"
                stroke="rgba(255, 255, 255, 0.14)"
                strokeDasharray="4 4"
              />
              <text y="-2" textAnchor="middle" className="rel-label is-bright">
                Every piece has been snipped.
              </text>
              <text y="13" textAnchor="middle" className="rel-mono-xs" fill="#6f788c">
                Click Reset to rehang the mobile
              </text>
            </g>
          ) : (
            <g className={`rel-sway-slow${hoveredRaw || snap.cycle_rejected ? " is-paused" : ""}`}>
              {/* Top string from ceiling hook to root beam */}
              {mobile.rootPos && (
                <line
                  className="rel-edge"
                  x1={280}
                  y1={28}
                  x2={mobile.rootPos.x}
                  y2={mobile.rootPos.y - (mobile.rootPos.isBar ? 12 : 23)}
                  stroke={hoveredSubtree.has(mobile.rootPos.node.raw) ? "#ff6b72" : "rgba(235, 222, 194, 0.56)"}
                  strokeWidth={hoveredSubtree.has(mobile.rootPos.node.raw) ? 2 : 1.4}
                  opacity={hoveredRaw && !hoveredSubtree.has(mobile.rootPos.node.raw) ? 0.35 : 1}
                />
              )}

              {/* ChildOf hanging strings */}
              {mobile.items.map((p) => {
                const parentPos = mobile.byRaw.get(p.node.parent);
                if (!parentPos) return null;
                const edgeHot = hoveredSubtree.has(p.node.raw);
                const dimmed = hoveredRaw !== null && !edgeHot;
                const anchorY = parentPos.y + (parentPos.node.label === "beam" ? 6.5 : 5);
                const topAttachY = p.y - (p.isBar ? 12 : 23);
                return (
                  <g key={`str-${p.node.raw}`}>
                    <line
                      className="rel-edge"
                      x1={p.x}
                      y1={anchorY}
                      x2={p.x}
                      y2={topAttachY}
                      stroke={edgeHot ? "#ff6b72" : "rgba(235, 222, 194, 0.52)"}
                      strokeWidth={edgeHot ? 2.1 : 1.35}
                      opacity={dimmed ? 0.32 : 1}
                    />
                    <circle
                      cx={p.x}
                      cy={anchorY}
                      r={2.4}
                      fill={edgeHot ? "#ff8c92" : "#e5bc70"}
                      opacity={dimmed ? 0.32 : 1}
                    />
                  </g>
                );
              })}

              {/* Cycle rejection dashed coral bounce arc */}
              {snap.cycle_rejected && mobile.rootPos && mobile.deepestPos && mobile.rootPos.node.raw !== mobile.deepestPos.node.raw && (
                <g pointerEvents="none">
                  <path
                    className="rel-cycle-arc"
                    d={`M ${mobile.deepestPos.x + 22} ${mobile.deepestPos.y + 4} C ${Math.min(542, mobile.deepestPos.x + 116)} ${mobile.deepestPos.y - 4}, ${Math.min(544, mobile.rootPos.x + 225)} ${mobile.rootPos.y - 4}, ${mobile.rootPos.x + mobile.rootPos.barHalfW + 8} ${mobile.rootPos.y}`}
                    fill="none"
                    stroke="#f2545b"
                    strokeWidth="2.4"
                    strokeDasharray="6 6"
                    strokeLinecap="round"
                    markerEnd="url(#rel-cycle-arrow)"
                    filter="url(#rel-coral-glow)"
                  />
                  {/* Blocked pill label along arc */}
                  <g transform={`translate(${Math.min(488, mobile.rootPos.x + mobile.rootPos.barHalfW + 58)}, ${mobile.rootPos.y + 38})`}>
                    <rect
                      x="-52"
                      y="-11"
                      width="104"
                      height="22"
                      rx="11"
                      fill="#2c1216"
                      stroke="#f2545b"
                      strokeWidth="1.2"
                    />
                    <text y="3.5" textAnchor="middle" className="rel-mono-xs" fill="#ffd9dc">
                      CycleDetected
                    </text>
                  </g>
                </g>
              )}

              {/* Crossbars and charms */}
              {mobile.items.map((p) => {
                const isHot = hoveredSubtree.has(p.node.raw);
                const isHoveredRoot = hoveredRaw === p.node.raw;
                const dimmed = hoveredRaw !== null && !isHot;
                const hitW = p.isBar ? Math.max(96, p.barHalfW * 2 + 12) : 56;
                const hitH = p.isBar ? 34 : 52;
                const labelY = p.isBar ? (p.node.label === "beam" ? -18 : -16) : 32;
                const snipCount = isHoveredRoot ? hoveredSubtree.size : 0;

                return (
                  <g
                    key={p.node.raw}
                    className="rel-node"
                    transform={`translate(${p.x}, ${p.y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={`Snip ${humanNodeName(p.node.label)}`}
                    onMouseEnter={() => dispatch({ type: "hovered", raw: p.node.raw })}
                    onFocus={() => dispatch({ type: "hovered", raw: p.node.raw })}
                    onBlur={() => dispatch({ type: "hovered", raw: null })}
                    onClick={() => handleSnip(p.node)}
                    onKeyDown={(ev) => {
                      if (ev.key === "Enter" || ev.key === " ") {
                        ev.preventDefault();
                        handleSnip(p.node);
                      }
                    }}
                  >
                    {/* Generous invisible hit area */}
                    <rect
                      x={-hitW / 2}
                      y={-hitH / 2}
                      width={hitW}
                      height={hitH}
                      rx={10}
                      fill="transparent"
                    />

                    {/* Keyboard focus halo */}
                    <rect
                      className="rel-focus-ring"
                      x={-hitW / 2 + 2}
                      y={-hitH / 2 + 2}
                      width={hitW - 4}
                      height={hitH - 4}
                      rx={10}
                      fill="none"
                      stroke="#5fa8ff"
                      strokeWidth="1.8"
                      strokeDasharray="4 3"
                    />

                    <g
                      className="rel-node-body"
                      opacity={dimmed ? 0.36 : 1}
                      filter={isHot ? "url(#rel-coral-glow)" : undefined}
                    >
                      <CharmArt node={p.node} barHalfW={p.barHalfW} isHot={isHot} />

                      {/* Crisp node label */}
                      {p.isBar && (
                        <rect
                          x={-(p.node.label.length * 6.8 + 14) / 2}
                          y={labelY - 10.5}
                          width={p.node.label.length * 6.8 + 14}
                          height="14"
                          rx="7"
                          fill="#121622"
                          stroke={isHot ? "rgba(242,84,91,0.55)" : "rgba(255,255,255,0.12)"}
                          strokeWidth="0.9"
                        />
                      )}
                      <text
                        y={labelY}
                        textAnchor="middle"
                        className={`rel-label${isHot ? " is-coral" : p.node.label === "beam" ? " is-bright" : ""}`}
                      >
                        {p.node.label}
                      </text>
                    </g>

                    {/* Floating Snip cue on hovered piece */}
                    {isHoveredRoot && (
                      <g
                        className="rel-snip-pill"
                        transform={`translate(0, ${p.isBar ? 21 : -38})`}
                      >
                        <rect
                          x={snipCount > 1 ? -38 : -31}
                          y="-10"
                          width={snipCount > 1 ? 76 : 62}
                          height="20"
                          rx="10"
                          fill="#f2545b"
                          stroke="#ffd9dc"
                          strokeWidth="1"
                        />
                        <text y="3.2" textAnchor="middle" className="rel-mono-xs" fill="#0c0e14">
                          {snipCount > 1 ? `✂ Snip ${snipCount}` : "✂ Snip"}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </g>
          )}
        </svg>
      ) : (
        <svg
          className="rel-stage"
          viewBox="0 0 560 270"
          role="img"
          aria-label="Master cookie recipe prefab connected by frosting tubes to three cookie instances"
        >
          <defs>
            <radialGradient id="rel-bakery-glow" cx="50%" cy="22%" r="65%">
              <stop offset="0%" stopColor="rgba(244, 185, 66, 0.13)" />
              <stop offset="55%" stopColor="rgba(62, 201, 167, 0.05)" />
              <stop offset="100%" stopColor="rgba(12, 14, 20, 0)" />
            </radialGradient>
            <radialGradient id="rel-cookie-dough" cx="38%" cy="34%" r="72%">
              <stop offset="0%" stopColor="#ebb66d" />
              <stop offset="58%" stopColor="#c5813a" />
              <stop offset="100%" stopColor="#854e1d" />
            </radialGradient>
            <linearGradient id="rel-icing-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ffd77a" />
              <stop offset="100%" stopColor="#e8a225" />
            </linearGradient>
            <linearGradient id="rel-recipe-card" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#232838" />
              <stop offset="100%" stopColor="#181c28" />
            </linearGradient>
            <filter id="rel-cookie-shadow" x="-30%" y="-30%" width="160%" height="160%">
              <feDropShadow dx="0" dy="5" stdDeviation="5" floodColor="#000000" floodOpacity="0.46" />
            </filter>
          </defs>

          {/* Warm bakery board backdrop */}
          <rect x="0" y="0" width="560" height="270" fill="#0d1018" />
          <rect x="0" y="0" width="560" height="270" fill="url(#rel-bakery-glow)" />

          {/* Subtle baking sheet tray beneath the 3 cookies */}
          <rect
            x="40"
            y="132"
            width="480"
            height="130"
            rx="18"
            fill="rgba(255, 255, 255, 0.024)"
            stroke="rgba(255, 255, 255, 0.09)"
          />
          <rect
            x="48"
            y="140"
            width="464"
            height="114"
            rx="13"
            fill="none"
            stroke="rgba(255, 255, 255, 0.045)"
            strokeDasharray="4 6"
          />

          {/* Curved frosting tubes from Master Recipe down to each cookie */}
          {snap.instances.slice(0, 3).map((inst, idx) => {
            const count = Math.min(3, snap.instances.length);
            const targetX = count === 1 ? 280 : count === 2 ? 190 + idx * 180 : 120 + idx * 160;
            const startX = 280 + (idx - (count - 1) / 2) * 58;
            const startY = 76;
            const endY = 142;

            if (!inst.hp_overridden) {
              // Continuous animated dashed teal frosting stream
              const d = `M ${startX} ${startY} C ${startX} 112, ${targetX} 106, ${targetX} ${endY}`;
              const midX = (startX + targetX) * 0.5;
              return (
                <g key={`tube-${inst.raw}`}>
                  <path
                    d={d}
                    fill="none"
                    stroke="rgba(62, 201, 167, 0.22)"
                    strokeWidth="7"
                    strokeLinecap="round"
                  />
                  <path
                    className="rel-tube-flow"
                    d={d}
                    fill="none"
                    stroke="#3ec9a7"
                    strokeWidth="2.6"
                    strokeDasharray="6 6"
                    strokeLinecap="round"
                  />
                  {/* Connector nozzle badge */}
                  <g transform={`translate(${midX}, 109)`}>
                    <rect
                      x="-18"
                      y="-9"
                      width="36"
                      height="18"
                      rx="9"
                      fill="#102924"
                      stroke="#3ec9a7"
                      strokeWidth="1"
                    />
                    <text y="3" textAnchor="middle" className="rel-mono-xs" fill="#b4f0df">
                      IsA
                    </text>
                  </g>
                </g>
              );
            }

            // Snapped / stubbed frosting tube with amber gap
            const upperEndX = startX + (targetX - startX) * 0.28;
            const upperEndY = 98;
            const lowerStartX = startX + (targetX - startX) * 0.72;
            const lowerStartY = 121;
            const gapMidX = (upperEndX + lowerStartX) * 0.5;
            const gapMidY = (upperEndY + lowerStartY) * 0.5;

            return (
              <g key={`tube-${inst.raw}`}>
                {/* Upper stub */}
                <path
                  d={`M ${startX} ${startY} Q ${startX} 92 ${upperEndX} ${upperEndY}`}
                  fill="none"
                  stroke="rgba(244, 185, 66, 0.35)"
                  strokeWidth="6"
                  strokeLinecap="round"
                />
                <circle className="rel-tube-cap" cx={upperEndX} cy={upperEndY} r={3.6} fill="#f4b942" />
                {/* Lower stub */}
                <path
                  d={`M ${lowerStartX} ${lowerStartY} Q ${targetX} 127 ${targetX} ${endY}`}
                  fill="none"
                  stroke="rgba(244, 185, 66, 0.35)"
                  strokeWidth="6"
                  strokeLinecap="round"
                />
                <circle className="rel-tube-cap" cx={lowerStartX} cy={lowerStartY} r={3.6} fill="#f4b942" />
                {/* Detached amber pill in the gap */}
                <g transform={`translate(${gapMidX}, ${gapMidY})`}>
                  <rect
                    x="-28"
                    y="-9.5"
                    width="56"
                    height="19"
                    rx="9.5"
                    fill="#2b2110"
                    stroke="#f4b942"
                    strokeWidth="1.1"
                  />
                  <text y="3" textAnchor="middle" className="rel-mono-xs" fill="#ffe2a3">
                    custom
                  </text>
                </g>
              </g>
            );
          })}

          {/* Master Recipe Card */}
          <g transform="translate(280, 44)">
            {/* Amber recipe tab */}
            <rect
              x="-52"
              y="-36"
              width="104"
              height="16"
              rx="6"
              fill="#2c2212"
              stroke="rgba(244, 185, 66, 0.45)"
              strokeWidth="1"
            />
            <text y="-25.2" textAnchor="middle" className="rel-mono-xs" fill="#ffe2a3">
              IsA Prefab
            </text>

            {/* Card body */}
            <rect
              x="-144"
              y="-26"
              width="288"
              height="58"
              rx="14"
              fill="url(#rel-recipe-card)"
              stroke="rgba(244, 185, 66, 0.42)"
              strokeWidth="1.3"
            />
            {/* Dashed inner stitch */}
            <rect
              x="-136"
              y="-19"
              width="272"
              height="44"
              rx="9"
              fill="none"
              stroke="rgba(255, 255, 255, 0.08)"
              strokeDasharray="3 4"
            />

            {/* Mini preview cookie emblem */}
            <g transform="translate(-108, 3)">
              <circle r="15.5" fill="url(#rel-cookie-dough)" stroke="rgba(255, 224, 168, 0.4)" strokeWidth="1" />
              <circle cx="-5.5" cy="-4.5" r="2.1" fill="#3a2010" />
              <circle cx="4.5" cy="-3.5" r="1.9" fill="#3a2010" />
              <circle cx="-2" cy="3.8" r="2.2" fill="#3a2010" />
              <circle cx="6.2" cy="5.4" r="1.7" fill="#3a2010" />
            </g>

            {/* Card title & live stats */}
            <text x="-80" y="-2" className="rel-card-title">
              Master Recipe
            </text>

            {/* Size badge */}
            <g transform="translate(-80, 6)">
              <rect
                x="0"
                y="0"
                width="82"
                height="17"
                rx="8.5"
                fill="rgba(62, 201, 167, 0.16)"
                stroke="rgba(62, 201, 167, 0.46)"
              />
              <text x="41" y="11.5" textAnchor="middle" className="rel-mono-sm" fill="#b4f0df">
                size: {snap.prefab_hp}
              </text>
            </g>

            {/* Armor / bake badge (AUTO_OVERRIDE copied) */}
            <g transform="translate(10, 6)">
              <rect
                x="0"
                y="0"
                width="116"
                height="17"
                rx="8.5"
                fill="rgba(244, 185, 66, 0.14)"
                stroke="rgba(244, 185, 66, 0.42)"
              />
              <text x="58" y="11.5" textAnchor="middle" className="rel-mono-sm" fill="#ffe2a3">
                bake: {snap.prefab_armor} (copy)
              </text>
            </g>

            {/* 3 Brass output ports at bottom edge */}
            {[-58, 0, 58].map((px, i) => {
              const inst = snap.instances[i];
              const isOvr = inst?.hp_overridden ?? false;
              return (
                <circle
                  key={px}
                  cx={px}
                  cy={32}
                  r={4.2}
                  fill={isOvr ? "#f4b942" : "#3ec9a7"}
                  stroke="#0c0e14"
                  strokeWidth="1.5"
                />
              );
            })}
          </g>

          {/* 3 Interactive Cookie Instances */}
          {snap.instances.slice(0, 3).map((inst, idx) => {
            const count = Math.min(3, snap.instances.length);
            const cx = count === 1 ? 280 : count === 2 ? 190 + idx * 180 : 120 + idx * 160;
            const cy = 184;
            const r = cookieRadius(inst.hp);
            const isOvr = inst.hp_overridden;

            return (
              <g
                key={inst.raw}
                className="rel-cookie"
                transform={`translate(${cx}, ${cy})`}
                role="button"
                tabIndex={0}
                aria-label={`${inst.label}: ${isOvr ? `custom size ${inst.hp}. Click to inherit ${snap.prefab_hp}` : `inherits size ${inst.hp}. Click to set custom size 60`}`}
                onClick={() => handleToggleCookie(inst)}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    handleToggleCookie(inst);
                  }
                }}
              >
                {/* Invisible hit box covering cookie + label */}
                <rect className="rel-cookie-hit" x="-64" y="-44" width="128" height="118" rx="14" />

                {/* Parchment coaster beneath cookie */}
                <circle
                  r={42}
                  fill="rgba(255, 255, 255, 0.03)"
                  stroke={isOvr ? "rgba(244, 185, 66, 0.25)" : "rgba(62, 201, 167, 0.20)"}
                  strokeDasharray="3 3"
                />

                {/* Focus ring */}
                <circle
                  className="rel-cookie-ring"
                  r={45}
                  fill="none"
                  stroke="#5fa8ff"
                  strokeWidth="1.8"
                />

                {/* Live-scaled cookie art */}
                <g className="rel-cookie-shape" filter="url(#rel-cookie-shadow)">
                  <path
                    d={wavyCookiePath(r)}
                    fill="url(#rel-cookie-dough)"
                    stroke={isOvr ? "#ffd77a" : "#6b3d14"}
                    strokeWidth={isOvr ? 1.6 : 1.2}
                  />

                  {/* Chocolate chips scale live with radius */}
                  {COOKIE_CHIPS.map((chip, ci) => (
                    <g
                      key={ci}
                      transform={`translate(${(chip.nx * r).toFixed(1)}, ${(chip.ny * r).toFixed(1)}) rotate(${chip.rot})`}
                    >
                      <ellipse
                        rx={(chip.rx * r).toFixed(1)}
                        ry={(chip.ry * r).toFixed(1)}
                        fill="#3b2011"
                      />
                      <circle
                        cx={(-chip.rx * r * 0.28).toFixed(1)}
                        cy={(-chip.ry * r * 0.28).toFixed(1)}
                        r={(Math.max(0.8, chip.rx * r * 0.24)).toFixed(1)}
                        fill="rgba(255, 224, 196, 0.22)"
                      />
                    </g>
                  ))}

                  {/* Distinct scalloped amber/teal icing frosting for overridden cookies */}
                  {isOvr && (
                    <g>
                      <path
                        d={scallopedIcingPath(r)}
                        fill="url(#rel-icing-grad)"
                        stroke="#fff1c4"
                        strokeWidth="1.2"
                        opacity="0.94"
                      />
                      {/* Playful teal icing sprinkles on top */}
                      <rect
                        x={(-r * 0.52).toFixed(1)}
                        y={(-r * 0.42).toFixed(1)}
                        width={(r * 0.26).toFixed(1)}
                        height="3.2"
                        rx="1.6"
                        fill="#3ec9a7"
                        transform={`rotate(-22 ${(-r * 0.39).toFixed(1)} ${(-r * 0.42).toFixed(1)})`}
                      />
                      <rect
                        x={(r * 0.16).toFixed(1)}
                        y={(-r * 0.58).toFixed(1)}
                        width={(r * 0.26).toFixed(1)}
                        height="3.2"
                        rx="1.6"
                        fill="#3ec9a7"
                        transform={`rotate(20 ${(r * 0.29).toFixed(1)} ${(-r * 0.58).toFixed(1)})`}
                      />
                      <rect
                        x={(-r * 0.12).toFixed(1)}
                        y={(-r * 0.24).toFixed(1)}
                        width={(r * 0.24).toFixed(1)}
                        height="3.2"
                        rx="1.6"
                        fill="#0c0e14"
                        opacity="0.55"
                        transform={`rotate(10 0 ${(-r * 0.24).toFixed(1)})`}
                      />
                    </g>
                  )}
                </g>

                {/* Hover toggle cue pill */}
                <g className="rel-cookie-cue" transform="translate(0, -40)">
                  <rect
                    x="-46"
                    y="-9.5"
                    width="92"
                    height="19"
                    rx="9.5"
                    fill={isOvr ? "#3ec9a7" : "#f4b942"}
                    stroke="#0c0e14"
                    strokeWidth="1"
                  />
                  <text y="3" textAnchor="middle" className="rel-mono-xs" fill="#0c0e14">
                    {isOvr ? "relink recipe" : "override 60"}
                  </text>
                </g>

                {/* Plate label + live value */}
                <text y="53" textAnchor="middle" className="rel-label is-bright">
                  {inst.label}
                </text>
                <text
                  y="66"
                  textAnchor="middle"
                  className="rel-mono-xs"
                  fill={isOvr ? "#ffe2a3" : "#b4f0df"}
                >
                  {isOvr ? `custom ${inst.hp}` : `inherits ${inst.hp}`}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </LabCard>
  );
}
