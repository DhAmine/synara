// FILE: logo.tsx
// Purpose: Render the Synara mark as an inline SVG that follows theme foreground color.
// Shared branding primitive used by the web app and the public profile page.
// Layer: profile-ui shared component.

import { type SVGProps, useId } from "react";
import { cn } from "./cn";

// Shared SVG path data for the Synara mark (four petals), drawn in a 512 frame.
export const SYNARA_LOGO_VIEW_BOX = "64 64 384 384";

export const SYNARA_LOGO_PATHS = [
  "M64 170.667C64 110.933 110.933 64 170.667 64H234.667C248.889 64 256 71.1111 256 85.3333V104.533C256 183.467 183.467 247.467 104.533 247.467H85.3333C71.1111 247.467 64 240.356 64 226.133V170.667Z",
  "M288 85.3333C288 71.1111 295.111 64 309.333 64H349.867C405.333 64 448 108.8 448 164.267V209.067C448 221.867 441.6 228.267 428.8 228.267H392.533C330.667 228.267 288 185.6 288 123.733V85.3333Z",
  "M64 302.933C64 290.133 70.4 283.733 83.2 283.733H119.467C181.333 283.733 224 326.4 224 388.267V426.667C224 440.889 216.889 448 202.667 448H162.133C106.667 448 64 403.2 64 347.733V302.933Z",
  "M448 341.333C448 401.067 401.067 448 341.333 448H277.333C263.111 448 256 440.889 256 426.667V407.467C256 328.533 328.533 264.533 407.467 264.533H426.667C440.889 264.533 448 271.644 448 285.867V341.333Z",
] as const;

// The app icon's per-petal gradients (Figma "Intelligence · Gradient"), in the same 512 frame
// as the paths. Brand palette: white, soft lavender, lavender, violet.
const SYNARA_LOGO_GRADIENTS = [
  { x1: 64, y1: 64, x2: 171.665, y2: 251.787, from: "#ffffff", to: "#e4dfff" },
  { x1: 288, y1: 228.267, x2: 452.21, y2: 68.3221, from: "#e4dfff", to: "#7955ed" },
  { x1: 64, y1: 448, x2: 228.21, y2: 288.055, from: "#7955ed", to: "#e4dfff" },
  { x1: 256, y1: 448, x2: 439.277, y2: 256.198, from: "#ffffff", to: "#b4a5f5" },
] as const;

export function SynaraLogo({
  className,
  variant = "mono",
  ...props
}: SVGProps<SVGSVGElement> & {
  /** `mono` follows `currentColor`; `gradient` is the full-color mark, made for dark surfaces. */
  variant?: "mono" | "gradient";
}) {
  const ariaLabel = props["aria-label"];
  const gradientId = useId();

  return (
    <svg
      viewBox={SYNARA_LOGO_VIEW_BOX}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden={ariaLabel ? undefined : true}
      {...props}
      className={cn("shrink-0 text-foreground", className)}
    >
      {variant === "gradient" ? (
        <defs>
          {SYNARA_LOGO_GRADIENTS.map((gradient, index) => (
            <linearGradient
              key={gradient.x1 + gradient.y1}
              id={`${gradientId}-${index}`}
              x1={gradient.x1}
              y1={gradient.y1}
              x2={gradient.x2}
              y2={gradient.y2}
              gradientUnits="userSpaceOnUse"
            >
              <stop stopColor={gradient.from} />
              <stop offset="1" stopColor={gradient.to} />
            </linearGradient>
          ))}
        </defs>
      ) : null}
      {SYNARA_LOGO_PATHS.map((path, index) => (
        <path
          key={path}
          d={path}
          fill={variant === "gradient" ? `url(#${gradientId}-${index})` : "currentColor"}
        />
      ))}
    </svg>
  );
}
