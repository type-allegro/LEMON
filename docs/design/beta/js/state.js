// Theme and state toggles for the static mockups. Nothing else runs in these pages.
//   screens/<name>.html?theme=dark|light|hc&state=<one of <html data-states>>
// The theme only picks which block of themes.css applies and the body class VS Code sets on a
// webview (vscode-dark, vscode-light, vscode-high-contrast). Screens never branch on it.
(function () {
  var params = new URLSearchParams(location.search);
  var root = document.documentElement;
  var kinds = { dark: "vscode-dark", light: "vscode-light", hc: "vscode-high-contrast" };
  var theme = kinds[params.get("theme")] ? params.get("theme") : "dark";
  var states = (root.getAttribute("data-states") || "").split(/\s+/).filter(Boolean);
  var state = states.indexOf(params.get("state")) >= 0 ? params.get("state") : states[0] || "";
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-state", state);

  function go(next) {
    var q = new URLSearchParams(location.search);
    if (next.theme) q.set("theme", next.theme);
    if (next.state) q.set("state", next.state);
    location.search = q.toString();
  }

  document.addEventListener("DOMContentLoaded", function () {
    document.body.classList.add(kinds[theme]);
    document.querySelectorAll("[data-when]").forEach(function (el) {
      el.hidden = el.getAttribute("data-when").split(/\s+/).indexOf(state) < 0;
    });
    document.querySelectorAll("[data-when-not]").forEach(function (el) {
      el.hidden = el.getAttribute("data-when-not").split(/\s+/).indexOf(state) >= 0;
    });
    // A control marked data-go-state switches the mockup to that state, like the real control would.
    document.querySelectorAll("[data-go-state]").forEach(function (el) {
      el.addEventListener("click", function () {
        go({ state: el.getAttribute("data-go-state") });
      });
    });
  });

  // The harness page asks a framed screen to switch theme or state.
  window.addEventListener("message", function (event) {
    if (event.data && typeof event.data === "object" && event.data.lemonMockup) go(event.data);
  });
})();
