import { useId } from "react";
import type { Item } from "../contract";

const skies = [
  ["#7196af", "#e4e7d7"],
  ["#92739b", "#ffc578"],
  ["#18204a", "#da8190"],
  ["#89b9b6", "#feefb2"],
] as const;

// A bucket and key share an illustration across variants, including in the results pane.
export function Thumbnail({ item }: { item: Item }) {
  const gradient = useId();
  let seed = 0;
  for (const c of item.bucket + "/" + item.key) seed = (seed * 33 + c.charCodeAt(0)) >>> 0;
  const scene = seed % skies.length;
  const [top, horizon] = skies[scene]!;
  const label = `${item.bucket} / ${item.key} · ${item.variant}`;
  return (
    <svg
      viewBox="0 0 144 86"
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label={label}
      xmlns="http://www.w3.org/2000/svg"
    >
      <title>{label}</title>
      <defs>
        <linearGradient id={gradient} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop stopColor={top} />
          <stop offset="65%" stopColor={horizon} />
          <stop offset="100%" stopColor={top} />
        </linearGradient>
      </defs>
      <rect width="144" height="86" fill={`url(#${gradient})`} />
      {scene === 0 && (
        <>
          <path fill="#698597" d="M0 51 33 23 43 31 62 10 79 28 89 18 131 54Z" />
          <path fill="#415e72" d="m62 10 18 19 9-11 42 36-50 4-18-18 6-3Z" />
          <path
            fill="#f6f6ec"
            d="m23 32 10-9 10 8 19-21 18 19 9-11 15 13-13-6-3 5-6-1 3 8-15-13-3 4-5-6-13 13-8-1-7-6Z"
          />
          <path fill="#314959" d="m0 36 15 5 22 8 30 6 38-10 39-15v36H0Z" />
          <path fill="#649fa2" d="M0 55H144V86H0Z" />
          <path fill="#426c77" d="M0 55h144l-21 5-23 1-32 14-19-9-30-4Z" />
          <path stroke="#acd8d2" d="M84 74h43M24 69h43M30 78h45M76 64h32M16 58h26" />
        </>
      )}
      {scene === 1 && (
        <>
          <circle cx="94" cy="33" r="10" fill="#fff1b2" />
          <path fill="#985e66" d="m0 37 28 4 23 9 29-5 37 3 27-9v15H0Z" />
          <path
            stroke="#ffda85"
            strokeWidth="1.6"
            d="M90 55h9M84 59h20M89 63h11M83 67h18M91 71h17M84 76h22M74 81h24"
          />
          <path fill="#353143" d="m0 40 16 4 8 14 24 9 16 19H0Zm144 21-26 7-16 18h42Z" />
        </>
      )}
      {scene === 2 && (
        <>
          <circle cx="31" cy="20" r="5.5" fill="#ffefc7" />
          {Array.from({ length: 14 }, (_, i) => {
            const h = 13 + ((seed + i * 17) % 26);
            return (
              <g key={i} transform={`translate(${i * 11 - 2} ${65 - h})`}>
                <rect width="9" height={h} fill={i % 2 ? "#162239" : "#283953"} />
                <path
                  stroke={i % 3 ? "#9fb5cf" : "#f1b584"}
                  strokeDasharray="2 3"
                  strokeWidth="2"
                  d={`M3 4v${h - 6}M7 6v${h - 8}`}
                />
              </g>
            );
          })}
          <path fill="#101c31" d="M0 63h144v23H0Z" />
          <path fill="#eba06f" d="m91 9 3 30 8 24H80l8-24Z" />
          <path stroke="#ffde9f" strokeWidth="3" d="M86 37h10M84 50h14" />
          <path stroke="#7e96b2" strokeDasharray="5 8 1 4" d="M0 68h144M7 76h134M21 82h99" />
        </>
      )}
      {scene === 3 && (
        <>
          <path fill="#768d6f" d="M0 34Q22 20 52 43T101 34T144 19V86H0Z" />
          <path fill="#395e54" d="M0 46Q27 32 59 55T144 29V86H0Z" />
          <path fill="#9caa58" d="M0 86Q49 59 86 64T144 53V86Z" />
          <path fill="#e9d589" d="M24 86Q56 70 107 65L144 86Z" />
          <path
            fill="#213f39"
            d="m14 38 8 31H6Zm9 3 8 25H16Zm40-1 6 26H56Zm10 15 4 10h-8Zm40-19 7 26h-15Zm13-6 7 30h-15Z"
          />
        </>
      )}
    </svg>
  );
}
