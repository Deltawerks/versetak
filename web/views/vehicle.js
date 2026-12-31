// The ride bar draws the squad vehicle and, during approach, a separate line of pilot readings.
import { percentText } from "../logic.js";
import { UNCLEAR_PILOT, aboardText, alarmChips, countermeasures, droppedFromBar, droppedParts, facesText, hullTone, nameList, ownerText, quantumText, widthKey } from "../readout.js";
import { $, make, setIcon, setText, setTitle } from "./dom.js";

const FACES = ["front", "back", "left", "right"];
/** What the names of who is not aboard keep of the bar, in rem: the rest of them is in the tooltip. */
const NAMES_REM = 6;

function showNumber(part, id, value) {
  $(part).hidden = value === undefined;
  setText($(id), value === undefined ? "" : percentText(value));
}

function showNames(part, id, names) {
  $(part).hidden = !names.length;
  setText($(id), nameList(names));
  setTitle($(id), names.join(", "));
}

function showAlarms(alarms) {
  const chips = alarmChips(alarms);
  const root = $("ride-alarms");
  root.hidden = !chips.length;
  while (root.children.length > chips.length) root.lastChild.remove();
  while (root.children.length < chips.length) make("span", "mark", root);
  chips.forEach(({ text, tone, urgent, title }, i) => {
    const chip = root.children[i];
    setText(chip, text);
    setTitle(chip, title);
    if (chip.dataset.tone !== tone) chip.dataset.tone = tone;
    chip.classList.toggle("urgent", urgent);
  });
}

/** The shield's faces around the ship, each filled by its percent. */
function showFaces(faces) {
  const root = $("ride-faces");
  const text = facesText(faces);
  root.hidden = !text;
  if (!text) return;
  while (root.children.length > faces.length) root.lastChild.remove();
  while (root.children.length < faces.length) make("i", `face ${FACES[root.children.length]}`, root);
  faces.forEach((value, i) => root.children[i].style.setProperty("--fill", `${value}%`));
  setTitle(root, text);
  root.setAttribute("aria-label", text);
}

/** Landing instruments have their own line so they never push warnings out of view. */
function showDrop(drop) {
  const line = $("ride-drop");
  line.hidden = !drop;
  if (!drop) return;
  const { landed, alt, speed, vsi, gear, open } = drop;
  $("drop-landed").hidden = !landed;
  setText($("drop-alt"), alt === undefined ? "" : `Alt ${alt} m`);
  setText($("drop-speed"), speed === undefined ? "" : `Speed ${speed} m/s`);
  const vertical = vsi === undefined ? "" : vsi === 0 ? "Level" : `${vsi < 0 ? "Descending" : "Climbing"} ${Math.abs(vsi)} m/s`;
  setText($("drop-vsi"), vertical);
  setText($("drop-gear"), gear ? `Gear ${gear}` : "");
  setText($("drop-doors"), open === undefined ? "" : open ? "Doors open" : "Doors closed");
  $("drop-doors").dataset.tone = open && !landed ? "warn" : "";
}

function showChip(id, text) {
  $(id).hidden = !text;
  setText($(id), text);
}

/** The fuel and the quantum state share a slot of fixed width; the fuel goes when both do not fit. The stacked layout shows both. */
function fitSlot() {
  const slot = $("ride-flight");
  const style = getComputedStyle(slot);
  slot.classList.add("measuring");
  const width = (part) => (part.hidden ? 0 : part.getBoundingClientRect().width);
  const [fuel, quantum] = [width($("ride-fuel")), width($("ride-quantum"))];
  slot.classList.remove("measuring");
  const widths = { fuel: fuel && fuel + (quantum ? parseFloat(style.columnGap) || 0 : 0), quantum };
  const dropped = style.display === "contents" ? [] : droppedParts(widths, slot.clientWidth, ["fuel"]);
  $("ride-fuel").classList.toggle("dropped", dropped.includes("fuel"));
}

const PARTS = { mode: "ride-mode", cm: "ride-cm", fuel: "ride-flight", faces: "ride-faces" };

/** How wide the parts of the line are now: `fixed` for all that stays, with what the names keep, and each of PARTS. */
function lineWidths(line) {
  const tally = $("vehicle-aboard");
  const gap = parseFloat(getComputedStyle(line).columnGap) || 0;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const width = (part) => (part.hidden ? 0 : part.getBoundingClientRect().width);
  const withGap = (part) => (part.hidden ? 0 : width(part) + gap);
  const hasFuel = !$("ride-fuel").hidden && !$("ride-fuel").classList.contains("dropped");
  const sum = (parts, of) => parts.reduce((total, part) => total + of(part), 0);
  const widths = {
    // Alone it takes its box and the gap before it along.
    mode: $("ride-mode").hidden ? 0 : withGap($("ride-landed").hidden ? $("ride-chips") : $("ride-mode")),
    cm: withGap($("ride-cm")),
    // Alone it takes its slot along; the quantum drive stays in it.
    fuel: $("ride-quantum").hidden ? withGap($("ride-flight")) : hasFuel ? width($("ride-fuel")) + (parseFloat(getComputedStyle($("ride-flight")).columnGap) || 0) : 0,
    faces: width($("ride-faces")),
  };
  const said = [...tally.children].filter(({ textContent }) => textContent);
  const names = sum(said, (part) => gap + (part.id === "vehicle-missing" ? Math.min(width(part), NAMES_REM * rem) : width(part)));
  const all = sum([...line.children].filter((part) => part !== tally), withGap);
  return { fixed: all + names - Object.values(widths).reduce((total, each) => total + each, 0), ...widths };
}

/** With something the pilot's newer program says there is more on the line: first the slots give up their spare room, then the least important reading goes. */
function fitLine() {
  const line = $("vehicle-line");
  for (const id of [...Object.values(PARTS), "ride-chips"]) $(id).classList.remove("dropped");
  const isNew = ["ride-alarms", "ride-faces", "ride-cm", "ride-chips"].some((id) => !$(id).hidden);
  if (!isNew || getComputedStyle($("ride-flight")).display === "contents") return;
  line.classList.add("measuring");
  const tooWide = () => droppedFromBar(lineWidths(line), line.clientWidth);
  if (tooWide().length) line.classList.add("tight");
  const dropped = tooWide();
  line.classList.remove("measuring");
  for (const part of dropped) $(part === "fuel" && !$("ride-quantum").hidden ? "ride-fuel" : PARTS[part]).classList.add("dropped");
  // Without a chip in it there is no box.
  $("ride-chips").classList.toggle("dropped", dropped.includes("mode") && $("ride-landed").hidden);
}

function fit() {
  $("vehicle-line").classList.remove("tight");
  $("ride-flight").classList.remove("dropped");
  fitSlot();
  fitLine();
}

let fitted = "";
let resizing = null;

/** Measures only when a text got longer or shorter. */
function fitIfChanged() {
  if (!resizing) {
    resizing = new ResizeObserver(fit);
    resizing.observe($("ride-flight"));
    // The first measure may have been made with a stand-in font.
    document.fonts.addEventListener("loadingdone", fit);
  }
  const texts = widthKey(["ride-fuel", "ride-quantum", "ride-alarms", "ride-faces", "ride-cm", "ride-mode", "ride-landed", "vehicle-ship", "ride-hull", "ride-crew", "vehicle-count", "vehicle-at", "vehicle-missing", "vehicle-away"].map((id) => ($(id).hidden ? "" : $(id).textContent)));
  if (texts === fitted) return;
  fitted = texts;
  fit();
}

/** `ride` is the squad's vehicle. */
export function updateVehicleBar(ride) {
  const known = Boolean(ride.ship);
  setIcon($("vehicle-icon"), known ? ride.veh ?? "spaceship" : "");
  setText($("vehicle-model"), known ? ride.model : "none");
  setTitle($("vehicle-model"), known ? ride.model : "");
  setText($("vehicle-owner"), ownerText(ride.owner));
  setTitle($("vehicle-owner"), ride.owner);

  const { count, at, names, away, everyone, complete } = aboardText(ride);
  $("vehicle-aboard").hidden = !known;
  setText($("vehicle-count"), count);
  setText($("vehicle-at"), at);
  setText($("vehicle-missing"), names);
  setText($("vehicle-away"), away);
  setTitle($("vehicle-aboard"), everyone);
  $("vehicle-missing").classList.toggle("complete", complete);

  showNumber("ride-hull", "ride-hull-value", ride.hull);
  $("ride-hull").dataset.tone = hullTone(ride.hull);
  showNumber("ride-shields", "ride-shields-value", ride.shields);
  showAlarms(ride.alarms);
  showFaces(ride.faces);
  const flares = countermeasures(ride.cm);
  $("ride-cm").hidden = !flares;
  setText($("ride-cm-value"), flares?.text ?? "");
  setTitle($("ride-cm"), flares?.title ?? "");
  $("ride-cm").dataset.tone = flares?.tone ?? "";
  showChip("ride-mode", ride.mode?.toUpperCase() ?? "");
  showDrop(ride.drop);
  showChip("ride-landed", ride.landed && !ride.drop ? "Landed" : "");
  $("ride-chips").hidden = !ride.mode && $("ride-landed").hidden;
  $("ride-fuel").hidden = ride.veh !== "spaceship" || (ride.h2 === undefined && ride.qf === undefined);
  showNumber("ride-h2", "ride-h2-value", ride.h2);
  showNumber("ride-qf", "ride-qf-value", ride.qf);

  const quantum = quantumText(ride.quantum);
  $("ride-quantum").hidden = !quantum;
  setText($("ride-quantum-label"), quantum?.label ?? "");
  setText($("ride-quantum-dest"), quantum?.dest ? `→ ${quantum.dest}` : "");
  setTitle($("ride-quantum-dest"), quantum?.dest ?? "");
  setText($("ride-quantum-time"), quantum?.time ? `· ${quantum.time}` : "");

  // The slots keep their place, empty or not, as long as there is a pilot or somebody says so.
  const hasPilot = Boolean(ride.pilot) || ride.pilotUnclear;
  $("ride-flight").hidden = !hasPilot;
  $("ride-crew").hidden = !hasPilot;
  $("ride-pilot").classList.toggle("unclear", ride.pilotUnclear);
  showNames("ride-pilot", "ride-pilot-name", ride.pilotUnclear ? [UNCLEAR_PILOT] : ride.pilot ? [ride.pilot] : []);
  $("ride-pilot-away").hidden = !ride.pilotAway;
  showNames("ride-gunners", "ride-gunners-names", ride.gunners);
  fitIfChanged();
}
