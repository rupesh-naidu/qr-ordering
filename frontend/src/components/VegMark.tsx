/**
 * The green-dot and red-dot food marks every Indian diner already knows.
 * Shown only when the menu tags say so. No tag means no mark, never a guess.
 */
export type Diet = "veg" | "nonveg" | null;

const VEG = ["vegetarian", "veg", "vegan"];
const NONVEG = ["non-veg", "nonveg", "non-vegetarian", "non veg"];

export function dietOf(tags: string[]): Diet {
  const t = tags.map((x) => x.trim().toLowerCase());
  if (t.some((x) => NONVEG.includes(x))) return "nonveg";
  if (t.some((x) => VEG.includes(x))) return "veg";
  return null;
}

export default function VegMark({ kind, className = "" }: { kind: Diet; className?: string }) {
  if (!kind) return null;
  const color = kind === "veg" ? "var(--color-veg)" : "var(--color-nonveg)";
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      role="img"
      aria-label={kind === "veg" ? "Vegetarian" : "Non-vegetarian"}
      className={className}
    >
      <rect x="1" y="1" width="14" height="14" rx="2" fill="#fff" stroke={color} strokeWidth="1.5" />
      <circle cx="8" cy="8" r="4" fill={color} />
    </svg>
  );
}
