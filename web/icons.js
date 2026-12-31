// The page's icons: 24x24 line drawings in the text's own colour. They are decoration: words carry the meaning.

export const SVG = "http://www.w3.org/2000/svg";

/** Each drawing as one path. */
export const PATHS = {
  member: "M4 14v-3a7.5 7.5 0 0 1 15 0l3 3H2M7 15l4 6h4l2-6",
  leader: "M12 3l2.7 5.8 6.3.8-4.6 4.4 1.2 6.3-5.6-3.1-5.6 3.1 1.2-6.3L3 9.6l6.3-.8z",
  heavy: "M3 20V9l1.5-4L6 9v11zM10.5 20V9L12 5l1.5 4v11zM18 20V9l1.5-4L21 9v11z",
  medic: "M9 3h6v6h6v6h-6v6H9v-6H3V9h6z",
  sniper: "M12 5a7 7 0 1 1 0 14 7 7 0 1 1 0-14zM12 2v6M12 16v6M2 12h6M16 12h6",
  marine: "M4 12l8-7 8 7M4 20l8-7 8 7",
  pilot: "M12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 1 1 0-7zM8 10L1.5 6 3 12l6 3.5M16 10l6.5-4-1.5 6-6 3.5",
  copilot: "M6 8a4 4 0 1 1 0 8 4 4 0 1 1 0-8zM10 9l12.5-3.5-3 7L10 15",
  gunner: "M2 21h18M4 21v-2a7 7 0 0 1 14 0v2M14.5 12.5L21 4",
  engineer: "M2.1 19.1L11.3 9.9L10.9 5.3L14.8 1.4L18.9 2L15 5.8L18.2 9L22 5.1L22.6 9.2L18.7 13.1L14.1 12.7L4.9 21.9z",
  miner: "M3 21L15.5 8.5M5.5 3C15 2 22 9 21 18.5 19 12 12 5 5.5 3z",
  salvager: "M12 2v7c4 .5 6 2.5 6 5.5a6 6 0 0 1-12 0",
  avatar: "M12 3a4.6 4.6 0 0 1 4.6 4.6v1.6a4.6 5 0 0 1-9.2 0V7.6A4.6 4.6 0 0 1 12 3zM2.5 23v-1.5a6 6 0 0 1 6-6h7a6 6 0 0 1 6 6V23z",
  heart: "M12 20.5l-8-8.3a4.8 4.8 0 0 1 6.8-6.8L12 6.6l1.2-1.2a4.8 4.8 0 0 1 6.8 6.8z",
  gear: "M10.3 5l.1-2.9h3.2l.1 2.9 2 .8 2.2-1.9 2.2 2.2-1.9 2.2.8 2 2.9.1v3.2l-2.9.1-.8 2 1.9 2.2-2.2 2.2-2.2-1.9-2 .8-.1 2.9h-3.2l-.1-2.9-2-.8-2.2 1.9-2.2-2.2 1.9-2.2-.8-2-2.9-.1v-3.2l2.9-.1.8-2-1.9-2.2 2.2-2.2 2.2 1.9zM12 9a3 3 0 1 1 0 6 3 3 0 1 1 0-6z",
  tick: "M4 12.5l5.5 5.5L20 6.5",
  chevron: "M5 9l7 7 7-7",
  on_foot: "M12 2a2.5 2.5 0 1 1 0 5 2.5 2.5 0 1 1 0-5zM12 9.5V15M7 14v-4h10v4M8.5 22v-3.5L12 15l3.5 3.5V22",
  eva: "M10 3a5 5 0 1 1 0 10 5 5 0 1 1 0-10zM8 8h4M3 21v-2l3-3h8l3 3v2M17 17c4 0 5-3 4-5s-4-1-3 1",
  spaceship: "M12 4l3 7 6 6v3l-9-3-9 3v-3l6-6zM12 11v2",
  ground: "M4.5 16H2v-5h5l3-5h6l3 5h3v5h-2.5M9.5 16h5M7 13.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 1 1 0-5zM17 13.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 1 1 0-5z",
  gravlev: "M15 5h2l5 7-3 3H6L2 9h6l3 2h4l3-3M7 19h3M14 19h3",
  boat: "M3 12h18l-3 5H6zM11 12V3l6 6h-6M2 21c2-1.5 3-1.5 5 0s3 1.5 5 0 3-1.5 5 0 3 1.5 5 0",
};

/** Drawn as a filled shape instead of a line. */
const SOLID = ["avatar"];

/** A fresh SVG element for one of the names above. */
export function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  const attributes = {
    viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "2", "stroke-linecap": "square", "stroke-linejoin": "miter", "aria-hidden": "true",
  };
  if (SOLID.includes(name)) Object.assign(attributes, { fill: "currentColor", stroke: "none" });
  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
