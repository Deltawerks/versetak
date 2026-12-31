// The game reports seats separately from ship channels. Never change a roster
// record or use a party role, a callsign, or a shared station as proof of boarding.
import { isAbsent, manned, parseShip } from "./logic.js";

export const RECENT_SEAT_MS = 90_000;

const active = (v) => Boolean(v.unit && v.shard) && !isAbsent(v);
const seated = (v) => v.loco === "seated";
const samePlace = (a, b) => a.place.length > 0 && a.place.length === b.place.length
  && a.place.every((name, i) => name === b.place[i]);

// A station identifier can survive a lost chat channel. Its numeric tail is
// neither a seat number nor an identifier for a particular vehicle.
// Another maker's code is never shown, and its model is not compared with a
// ship channel's: how the channel names that maker is not known.
const makers = {
  AEGS: "Aegis", ANVL: "Anvil", ARGO: "Argo", CRUS: "Crusader", DRAK: "Drake", ESPR: "Esperia",
  GRIN: "Greycat", MRAI: "Mirai", ORIG: "Origin", RSI: "RSI", TMBL: "Tumbril", XIAN: "Aopoa",
};
// Words of an identifier, in lower case. The model ends at the first of any.
const seatMarkers = new Set(["seat", "seatdashboard", "seatdash", "seataccess", "turretseat"]);
const stationNames = new Map([["pilot", "Pilot"], ["copilot", "Co-Pilot"], ["driver", "Driver"], ["gunner", "Gunner"],
  ["passenger", "Passenger"], ["operator", "Operator"], ["captain", "Captain"], ["engineer", "Engineer"]]);
const seatParts = new Set(["scitem", "components", "console", "access", "support", "turret", "remote", "manned",
  "left", "right", "middle", "front", "rear", "bridge", "battlebridge"]);
// The MXC dashboard is shared by the MFC, MDC and MTC. Only a vehicle
// channel can identify the variant when the seat reports the family.
const groundModels = new Set(["Tumbril Nova", "Greycat MXC series", "Greycat MFC", "Greycat MDC", "Greycat MTC"]);

/** The model and the station an identifier names, undefined when it does not
 * fit. The roster caps it at 32 characters: half a word is no known word. */
function readSeatId(id) {
  const [code, ...words] = id.replace(/_co_pilot(?=_|$)/i, "_CoPilot").split("_");
  const keys = words.map((word) => word.toLowerCase());
  const station = keys.find((key) => stationNames.has(key));
  if (!/^[A-Z]{3,4}$/.test(code) || (!station && !keys.some((key) => seatMarkers.has(key)))) return undefined;
  const end = keys.findIndex((key) => stationNames.has(key) || seatParts.has(key) || /seat|dash/.test(key));
  const model = words.slice(0, end).filter(Boolean).join(" ");
  return model ? { maker: makers[code], model, station: stationNames.get(station) ?? "" } : undefined;
}

/** A seat can name less of a ship than its channel does: "Drake Cutlass" is a "Drake Cutlass Black" too, but no "Drake Cutter". */
const fits = (seatModel, shipModel) => shipModel === seatModel || shipModel.startsWith(`${seatModel} `);

function readStation(v) {
  if (!seated(v) || isAbsent(v) || !v.seat) return v;
  // An ordinary name such as "Port turret" stays exactly as the game sent it.
  if (!/_|^\S*(seat|scitem)\S*$/i.test(v.seat)) return v;
  const read = readSeatId(v.seat);
  // A new or clipped identifier belongs in the tooltip only.
  if (!read) return { ...v, seat: "", seatId: v.seat };
  const { maker, model, station } = read;
  const seatModel = maker === "Greycat" && model === "MXC" ? "Greycat MXC series" : [maker, model].filter(Boolean).join(" ");
  // A driver can report the carrier's vehicle type or no type at all.
  const veh = groundModels.has(seatModel) || station === "Driver" ? "ground" : v.veh;
  const driver = veh === "ground" && (station === "Pilot" || (!station && v.crew === "pilot"));
  return { ...v, veh, seat: driver ? "Driver" : station, seatModel, seatId: v.seat, ...(maker && { channelModel: seatModel }) };
}

// Only corroborate a missing pilot channel with a seated crewmate on the
// owner's matching ship. Never group tanks (or two hulls) by seat ID.
function pilotAnchor(v, views) {
  if (v.veh !== "spaceship" || v.crew !== "pilot" || v.seat !== "Pilot" || !v.channelModel || v.level === "down") return;
  const matches = views.filter((p) => {
    if (!p.ship || p.brief || !seated(p) || isAbsent(p) || p.veh !== "spaceship"
      || p.unit !== v.unit || p.shard !== v.shard || !samePlace(p, v)) return false;
    const { model, owner } = parseShip(p.ship);
    return fits(v.channelModel, model) && owner && owner.toLowerCase() === v.handle.toLowerCase();
  });
  if (!matches.length || new Set(matches.map((p) => p.ship)).size !== 1) return;
  const [anchor] = matches;
  if (views.some((p) => p !== v && !isAbsent(p) && p.crew === "pilot"
    && (p.ship === anchor.ship || (!p.ship && p.shard === v.shard && p.channelModel && fits(p.channelModel, parseShip(anchor.ship).model))))) return;
  return anchor;
}

/** Recent evidence is only valid within the same squad, shard, place and ship.
 * An independent ship channel, a pilot or a different vehicle always wins. */
export function matchSeats(raw, now, recent = new Map()) {
  // A tank can still have the carrier's chat channel. Its driver is not the
  // ship's pilot. The telemetry does not tell us which side of the ramp it is on.
  const stations = raw.map(readStation);
  const carriers = stations.filter((v) => v.ship && seated(v) && v.veh === "spaceship" && !isAbsent(v));
  const views = stations.map((v) => seated(v) && v.veh && v.veh !== "spaceship" && v.ship
    && carriers.some((p) => p.ship === v.ship && p.shard === v.shard) ? { ...v, ship: "" } : v);
  const ships = views.filter((v) => active(v) && !v.brief && v.ship && v.loco !== "eva");
  const pilots = ships.filter((v) => seated(v) && v.crew === "pilot" && v.veh === "spaceship");
  const matched = views.map((v) => {
    if (!active(v) || (!seated(v) && v.loco !== "on_foot")) return v;
    if (seated(v) && !v.ship && !v.brief && v.crew === "pilot") {
      const anchor = pilotAnchor(v, views);
      if (anchor) return { ...v, ship: anchor.ship, inferredShip: true, estimate: "pilot", anchor: anchor.uid };
    }
    if (seated(v) && (v.ship || v.crew === "pilot" || v.qt || (v.veh && v.veh !== "spaceship"))) return v;
    const nearby = (p) => p.unit === v.unit && p.shard === v.shard && samePlace(p, v);
    if (v.ship) {
      if (manned(v.ship, views)) return v;
      // A folded squad only reports the innermost place of its passengers.
      const pilot = pilots.find((p) => p.ld && p.ship === v.ship && p.shard === v.shard
        && p.place.length && p.place.at(-1) === v.place.at(-1));
      if (pilot) return { ...v, estimate: "landed", anchor: pilot.uid };
    }
    if (v.brief) return v;
    const last = recent.get(v.uid);
    const valid = last && last.unit === v.unit && last.shard === v.shard && Array.isArray(last.place) && samePlace(v, last)
      && last.at <= now && now - last.at < RECENT_SEAT_MS;
    // Keep a recent crew together through landing and getting out of the seats.
    // If the player had a channel, leaving it is stronger evidence than memory.
    if (valid && (v.ship ? v.ship === last.ship : !last.linked)) {
      const anchor = ships.find((p) => p.uid === last.anchor && p.ship === last.ship && nearby(p));
      if (anchor && (!seated(v) || !seated(anchor))) {
        return { ...v, ship: anchor.ship, inferredShip: !v.ship, estimate: "recent", anchor: anchor.uid };
      }
    }
    if (!seated(v) || (!v.crew && !(v.veh === "spaceship" && v.op))) return v;
    // A crew station can report combat while a different pilot is mining.
    // Without a unique candidate don't pick by order or transfer to another ship.
    const pilotsHere = pilots.filter((p) => nearby(p) && (!v.channelModel || fits(v.channelModel, parseShip(p.ship).model)));
    const candidates = pilotsHere.length > 1 && v.op ? pilotsHere.filter((p) => !p.op || p.op === v.op) : pilotsHere;
    if (candidates.length !== 1) return v;
    const [pilot] = candidates;
    if (valid && last.ship !== pilot.ship) return v;
    return { ...v, ship: pilot.ship, inferredShip: true, estimate: "seat", anchor: pilot.uid };
  });
  // A pilot who is only a likely match flies the ship, but proves nobody else aboard.
  const guesses = new Map(matched.filter((v) => v.estimate === "pilot" && manned(v.ship, matched) && !manned(v.ship, views)).map((v) => [v.ship, v.uid]));
  return matched.map((v) => (guesses.has(v.ship) && !v.estimate && !seated(v) && v.loco !== "eva"
    ? { ...v, estimate: "flown", anchor: guesses.get(v.ship) } : v));
}

/** Per-op tab memory. Only real seats refresh the clock. Walking around a
 * landing zone must never extend the estimate. Ignore broken tab storage. */
export function readSeats(text) {
  try { return new Map(JSON.parse(text)); } catch { return new Map(); }
}

export function trackSeats(recent, views, now) {
  const next = new Map();
  for (const v of views) {
    if (v.brief) {
      const last = recent.get(v.uid);
      if (last && now - last.at < RECENT_SEAT_MS) next.set(v.uid, last);
      continue;
    }
    if (!active(v) || !v.ship || v.estimate === "pilot") continue;
    if (seated(v) && v.estimate !== "recent" && (!v.veh || v.veh === "spaceship")) {
      const at = now - v.seenSecs * 1000;
      next.set(v.uid, { ship: v.ship, shard: v.shard, unit: v.unit, place: v.place, anchor: v.anchor ?? v.uid,
        linked: !v.estimate, at: Math.floor(at / 1000) * 1000 });
    } else if (v.estimate === "recent" || v.estimate === "landed") {
      const last = recent.get(v.uid);
      if (last && last.ship === v.ship && now - last.at < RECENT_SEAT_MS) next.set(v.uid, last);
    }
  }
  return next;
}
