// The fonts of the package (docs/desktop.md section 15.2). Nothing is drawn before they are there:
// a window that changes its letters after it appeared looks broken.

/** One of each file: the browser takes the file by the weight. */
const FACES = [
  '400 12px "Pretendard"',
  '500 12px "Pretendard"',
  '600 12px "Pretendard"',
  '700 12px "Pretendard"',
  '450 12px "JetBrains Mono"',
  '400 12px "Pretendard Variable"',
  '400 12px "Geist"',
  '400 12px "Geist Mono"',
];

/** Resolves when the letters can be drawn. A font that is missing holds nothing up. */
export async function loadFonts(): Promise<void> {
  await Promise.allSettled(FACES.map((face) => document.fonts.load(face)));
}

/** The licenses that come with the fonts, as files of the package. */
export const FONT_LICENSES = [
  { name: "Pretendard", file: new URL("./fonts/Pretendard-OFL.txt", import.meta.url).href },
  { name: "JetBrains Mono", file: new URL("./fonts/JetBrainsMono-OFL.txt", import.meta.url).href },
  { name: "Geist", file: new URL("./fonts/Geist-OFL.txt", import.meta.url).href },
] as const;
