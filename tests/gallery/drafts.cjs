// Draws the drafts in the Chromium of the program, on the same screen and with the same letters: a
// browser without a window places the letters otherwise, and every line of text would differ. A page
// of its own beside the product, which opens no other address than its own (docs/desktop.md 10.4).
const { app, BrowserWindow } = require("electron");

app.setPath("userData", process.env.LEMON_GALLERY_DRAFTS);
app.whenReady().then(() => {
  const window = new BrowserWindow({ show: false, frame: false, useContentSize: true });
  window.loadURL("about:blank");
  // Without the focus, as the page of a window that was not clicked yet.
  window.showInactive();
});
