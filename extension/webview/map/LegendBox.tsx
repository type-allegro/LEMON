// A swatch of the map's legends (docs/extension.md section 12.7): the frame of a box with the icon that
// box carries. In dark and High Contrast the color of Claude Code and that of an error are both an
// orange red, so by its frame alone `Editing now` looked like `Check failed` (G8-DESIGN-8 P2-31).
const LOOKS = {
  editing: { frame: "", icon: "codicon-edit" },
  reading: { frame: " lm-lg-dashed", icon: "codicon-eye" },
  failed: { frame: " lm-lg-failed", icon: "codicon-error" },
};

export function LegendBox({ look }: { look: keyof typeof LOOKS }) {
  const { frame, icon } = LOOKS[look];
  return (
    <span className={`lm-lg-box${frame}`} aria-hidden="true">
      <span className={`codicon ${icon}`} />
    </span>
  );
}
