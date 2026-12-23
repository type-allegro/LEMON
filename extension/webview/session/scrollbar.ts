/**
 * How many pixels a scroll bar takes from the box it stands in on this computer: about 15 on Linux
 * and Windows, none where it lies over the content (macOS). The rail counts them as its padding.
 */
export function scrollbarWidth(): number {
  const probe = document.createElement("div");
  probe.dataset.scrollbarProbe = "";
  probe.style.cssText = "position: absolute; visibility: hidden; width: 50px; overflow-y: scroll";
  document.body.append(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return width;
}
