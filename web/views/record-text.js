// How the record of an op is worded, on the account's page and on an org's.
import { ROLE_LABELS } from "../logic.js";
import { leadText } from "../op.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The day by this device's calendar, "24 Dec", with the year when it is another one. */
export function dayText(at, now) {
  const [date, today] = [new Date(at), new Date(now)];
  const year = date.getFullYear() === today.getFullYear() ? "" : ` ${date.getFullYear()}`;
  return `${date.getDate()} ${MONTHS[date.getMonth()]}${year}`;
}

/** "48 min", "2 h 10 min". */
export function spanText(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** The words for a role; "" for whoever only was there. */
export const roleWords = (role) => (role && role !== "member" ? ROLE_LABELS[role].toLowerCase() : "");
export const leadWords = (lead) => leadText(lead).toLowerCase();

/** "1 op", "7 ops". */
export const countText = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** How far the squad got on this contract, and whether they quit or failed it. */
export function contractProgress({ n, c, e }) {
  if (c) return "Done";
  const far = n ? `${countText(n, "objective", "objectives")} in` : "";
  if (e) return [e === "q" ? "Quit" : "Failed", far].filter(Boolean).join(" · ");
  return far || "Started";
}

/** The class of its row's last cell, for the colour. */
export const contractTone = ({ n, c, e }) => c ? "done" : e ? (e === "q" ? "quit" : "failed") : n ? "progress" : "";
