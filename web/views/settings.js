// The Settings dialog, and About, which opens from here and from the landing page.
import { $, setText, wireDialog } from "./dom.js";

export function openAbout() {
  $("about").showModal();
}

export function showAlertNote(text) {
  setText($("alert-note"), text);
}

/** `on` holds what the dialog changes: theme(name), showSelf(bool), alert(bool), threshold(text), tones(bool), layout(name), test(), testDown(). */
export function createSettings(on) {
  const dialog = $("settings");
  const threshold = $("alert-below");
  const themes = [...dialog.querySelectorAll('[name="theme"]')];
  const layouts = [...dialog.querySelectorAll('[name="layout"]')];
  wireDialog(dialog);
  wireDialog($("about"));
  $("about-open").addEventListener("click", openAbout);
  for (const radio of themes) radio.addEventListener("change", () => on.theme(radio.value));
  for (const radio of layouts) radio.addEventListener("change", () => on.layout(radio.value));
  $("alert-on").addEventListener("change", (event) => on.alert(event.target.checked));
  $("overlay-self").addEventListener("change", (event) => on.showSelf(event.target.checked));
  $("tones-on").addEventListener("change", (event) => on.tones(event.target.checked));
  $("alert-test").addEventListener("click", on.test);
  $("down-test").addEventListener("click", async () => {
    const button = $("down-test");
    button.disabled = true;
    try {
      setText($("down-note"), await on.testDown() ? "" : "The sound could not be played.");
    } finally {
      button.disabled = false;
    }
  });
  // A number within the limits applies while it is typed; anything else is put right when the field is left.
  threshold.addEventListener("input", () => {
    if (threshold.value && threshold.validity.valid) on.threshold(threshold.value);
  });
  const settle = () => { threshold.value = on.threshold(threshold.value); };
  threshold.addEventListener("blur", settle);
  dialog.addEventListener("close", () => {
    settle();
    showAlertNote("");
    setText($("down-note"), "");
  });

  return {
    open: () => dialog.showModal(),
    show(settings) {
      for (const radio of themes) radio.checked = radio.value === settings.theme;
      for (const radio of layouts) radio.checked = radio.value === settings.layout;
      $("alert-on").checked = settings.alert;
      $("overlay-self").checked = settings.showSelf;
      $("tones-on").checked = settings.tones;
      if (document.activeElement !== threshold) threshold.value = settings.threshold;
    },
  };
}
