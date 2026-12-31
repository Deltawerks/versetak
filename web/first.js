// Before anything is drawn, and before app.js has loaded: the overlay lies on top of the game, so its page is see-through from the first
// moment. A plain script and no module, as a module would wait for the page.
if (new URLSearchParams(location.hash.slice(1)).get("v") === "ov") document.documentElement.dataset.screen = "overlay";
