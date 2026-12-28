import { keep } from "../carry.js";
import { pairOf } from "../pairs.js";

const SOLAR_SYSTEM_EPHEMERIS = "../solar-system-ephemeris/";
const DAY = 86400;
const J2000 = Date.UTC(2000, 0, 1, 12);
const PERIODS = 4;
const FLOWN = { model: "cr3bp/1", kinds: ["periodic-orbit", "trajectory", "transfer"] };
const STAGES = { kernels: "SPICE kernels", propagation: "Propagation" };
const LABEL = "Send to ephemeris";
const DECIMAL = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const TEXT = {
  duration:
    "The duration is the time in days over which the object is propagated in the ephemeris model from the start date. A negative duration propagates it backward in time. By default, the duration is four periods of a periodic orbit, the time of flight of a trajectory, or the time from the departure state of a transfer to its arrival.",
  about:
    "The object is propagated from the start date over the duration in the ephemeris model. The positions of the Sun, the planets, and the moons are read from the SPICE kernels of the Solar system ephemeris page. The Solar system ephemeris page is then opened with the ephemeris trajectory.",
  locked:
    "The object is opened on the Single object page of the licensed build, for holders of a DyLAN license, and can be propagated there.",
  none: "An object has not been opened.",
  kind: "Only periodic orbits, trajectories, and transfers of the CR3BP are sent to the ephemeris model.",
  pair: "The pair of bodies of this object is not one of the pairs of the Solar system ephemeris page.",
  kernels:
    "The ephemeris model of this build of tycho.observer was built with other SPICE kernels than the Solar system ephemeris page.",
  start: "The ephemeris model could not be started in this browser.",
  ready:
    "The ephemeris trajectory is ready. The Solar system ephemeris page is being opened.",
  kept: "The browser refused to keep the ephemeris trajectory, hence the Solar system ephemeris page is not opened.",
  invalid:
    "The ephemeris model returned an ephemeris trajectory that is not a valid object, hence the Solar system ephemeris page is not opened.",
  from: "The ephemeris model returned the ephemeris trajectory of another object, hence the Solar system ephemeris page is not opened.",
  long: "The object is too long for a link. Save the .tyo file, and open it on the Single object page of the licensed build.",
};

export const secondsOf = (date) =>
  (Date.parse(`${date}T00:00:00Z`) - J2000) / 1000;
export const dateOf = (seconds) =>
  new Date(J2000 + seconds * 1000).toISOString().slice(0, 10);
const percent = (done) =>
  `${String(Math.round(100 * Math.min(1, Math.max(0, done)))).padStart(3, "0")} %`;
const timeOf = ({ kind, recipe }) =>
  kind === "transfer"
    ? recipe.burns[0].time + recipe.time_of_flight
    : kind === "trajectory"
      ? recipe.duration
      : PERIODS * recipe.period;
const days = (value) => Math.round(value * 100) / 100;

const pairsOf = () =>
  fetch(`${SOLAR_SYSTEM_EPHEMERIS}pairs.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((file) => file?.pairs ?? null)
    .catch(() => null);

export function sendRow({ main, say, linkOf, fragmentKeys }) {
  const $ = (id) => document.getElementById(id);
  const ui = {
    row: $("send"),
    start: $("start"),
    duration: $("duration"),
    button: $("send-button"),
    label: $("send-label"),
    info: $("send-info"),
  };
  $("duration-info").setAttribute("text", TEXT.duration);
  ui.button
    .querySelector(".send-icon")
    .replaceChildren(tycho.icon(main.dataset.propagator ? "send" : "lock"));
  const state = {
    shown: null,
    pair: null,
    worker: null,
    ready: null,
    blocked: null,
    run: "idle",
    id: null,
    done: 0,
    stage: "kernels",
    asks: 0,
  };
  let pairs;

  const refusal = () => {
    const shown = state.shown;
    if (shown === null) return TEXT.none;
    if (shown.refused) return tycho.objectRefusal(shown.object);
    if (
      shown.object.recipe?.model !== FLOWN.model ||
      !FLOWN.kinds.includes(shown.object.kind)
    )
      return TEXT.kind;
    if (state.pair === null) return TEXT.pair;
    return state.worker === null && main.dataset.propagator
      ? TEXT.start
      : state.blocked;
  };

  const running = () =>
    state.run === "kernels" ||
    state.run === "propagation" ||
    state.run === "done";

  function bounds() {
    const [first, last] = state.ready?.span ?? [-Infinity, Infinity];
    const duration = Number(ui.duration.value);
    const epoch = secondsOf(ui.start.value);
    const before = Number.isFinite(duration) ? Math.max(0, -duration * DAY) : 0;
    const after = Number.isFinite(duration) ? Math.max(0, duration * DAY) : 0;
    ui.start.min = Number.isFinite(first)
      ? dateOf(Math.ceil((first + before) / DAY + 0.5) * DAY - DAY / 2)
      : "";
    ui.start.max = Number.isFinite(last)
      ? dateOf(Math.floor((last - after) / DAY + 0.5) * DAY - DAY / 2)
      : "";
    ui.duration.min =
      Number.isFinite(first) && Number.isFinite(epoch)
        ? String(Math.ceil(((first - epoch) / DAY) * 100) / 100)
        : "";
    ui.duration.max =
      Number.isFinite(last) && Number.isFinite(epoch)
        ? String(Math.floor(((last - epoch) / DAY) * 100) / 100)
        : "";
  }

  function clamp(input, read, write) {
    const value = read(input.value);
    if (!Number.isFinite(value)) return false;
    const low = input.min === "" ? -Infinity : read(input.min);
    const high = input.max === "" ? Infinity : read(input.max);
    const kept = Math.min(high, Math.max(low, value));
    if (kept !== value) input.value = write(kept);
    return true;
  }

  function render() {
    const reason = refusal();
    const busy = running();
    ui.row.dataset.run = state.run;
    ui.row.style.setProperty(
      "--done",
      busy ? String(state.run === "done" ? 1 : state.done) : "0",
    );
    const label =
      state.run === "done"
        ? `${STAGES.propagation} ${percent(1)}`
        : busy
          ? `${STAGES[state.stage]} ${percent(state.done)}`
          : LABEL;
    if (ui.label.textContent !== label) ui.label.textContent = label;
    const waiting =
      main.dataset.propagator && state.worker !== null && state.ready === null;
    ui.button.disabled = reason !== null || busy || waiting;
    ui.start.disabled = ui.duration.disabled = reason !== null || busy;
    ui.info.setAttribute(
      "text",
      reason ?? (main.dataset.propagator ? TEXT.about : TEXT.locked),
    );
  }

  function defaults(keys) {
    const { object } = state.shown;
    const pair = state.pair;
    const unit = pair.time_s / DAY;
    const duration =
      keys.duration ??
      days(timeOf(object) * unit);
    ui.start.value = keys.epoch ?? new Date().toISOString().slice(0, 10);
    ui.duration.value = String(duration);
    bounds();
    clamp(ui.start, secondsOf, dateOf);
    bounds();
    clamp(ui.duration, Number, String);
    bounds();
  }

  function cancel() {
    if (state.id !== null)
      state.worker?.postMessage({ type: "cancel", id: state.id });
    end("idle");
  }

  function end(run) {
    state.run = run;
    state.id = null;
    removeEventListener("beforeunload", leave);
  }

  function leave() {
    if (state.id === null) return;
    cancel();
    say("");
    render();
  }

  async function show(shown) {
    const ask = ++state.asks;
    cancel();
    state.shown = shown;
    state.pair = null;
    let keys;
    try {
      keys = fragmentKeys();
    } catch {
      keys = {};
    }
    if (shown !== null && !shown.refused) {
      pairs ??= pairsOf();
      const found = await pairs;
      if (found === null) pairs = null;
      if (ask !== state.asks) return;
      const flown =
        FLOWN.kinds.includes(shown.object.kind) &&
        shown.object.recipe?.model === FLOWN.model;
      state.pair =
        found !== null && flown
          ? (pairOf(shown.object, found, tycho, undefined, FLOWN.kinds).pair ??
            null)
          : null;
    }
    if (state.pair !== null) defaults(keys);
    else ui.start.value = ui.duration.value = "";
    render();
  }

  function prefetch() {
    const views = state.pair.views;
    fetch(`${SOLAR_SYSTEM_EPHEMERIS}views.json`)
      .then((r) => r.json())
      .then((files) => {
        const wanted = new Set([
          "scene.tys",
          "moons.json",
          "home.tyd",
          ...views.flatMap((view) => files[view] ?? []),
        ]);
        for (const file of wanted)
          fetch(`${SOLAR_SYSTEM_EPHEMERIS}${file}`).catch(() => undefined);
      })
      .catch(() => undefined);
  }

  async function press() {
    if (!main.dataset.propagator) {
      const link = await linkOf([state.shown]);
      if (link === null) return say(TEXT.long);
      const fragment = link.slice(link.indexOf("#"));
      const epoch = dateOf(secondsOf(ui.start.value));
      const duration = Number(ui.duration.value);
      location.assign(
        `${main.dataset.licensed}${fragment}&epoch=${epoch}&duration=${duration}`,
      );
      return;
    }
    say("");
    const { object, identifier } = state.shown;
    const id = `${identifier}-${Date.now()}`;
    state.id = id;
    state.run = "kernels";
    state.stage = "kernels";
    state.done = 0;
    addEventListener("beforeunload", leave);
    render();
    const text = await tycho.write([object]).text();
    if (state.id !== id) return;
    state.worker.postMessage({
      type: "propagate",
      id,
      object: text,
      arrays: {},
      pair: { primary: state.pair.naif[0], secondary: state.pair.naif[1] },
      unit: state.pair.time_s,
      epoch: secondsOf(ui.start.value),
      duration: Number(ui.duration.value) * DAY,
    });
    prefetch();
  }

  async function carry(message) {
    const { id } = message;
    const refuse = (text) => {
      if (state.id !== id) return;
      end("error");
      render();
      say(text);
    };
    state.run = "done";
    let identifier;
    let text;
    try {
      const [trajectory] = await tycho.read(message.object);
      if (trajectory.source?.from !== state.shown.identifier)
        return refuse(TEXT.from);
      identifier = tycho.identifier(trajectory);
      text = await tycho.write([state.shown.object, trajectory]).text();
    } catch {
      return refuse(TEXT.invalid);
    }
    if (state.id !== id) return;
    render();
    say(TEXT.ready);
    try {
      await keep(identifier, { object: text, arrays: message.arrays });
    } catch {
      return refuse(TEXT.kept);
    }
    if (state.id !== id) return;
    end("done");
    location.assign(`${SOLAR_SYSTEM_EPHEMERIS}#tyk=${identifier}`);
  }

  function receive({ data: message }) {
    if (message?.type === "ready") {
      state.ready = message;
      state.blocked =
        message.kernels === main.dataset.kernels ? null : TEXT.kernels;
      if (state.blocked !== null) say(state.blocked);
      if (state.pair !== null) {
        bounds();
        clamp(ui.start, secondsOf, dateOf);
        bounds();
        clamp(ui.duration, Number, String);
        bounds();
      }
      render();
      return;
    }
    if (message?.id !== state.id || state.id === null || state.run === "done")
      return;
    if (message.type === "progress") {
      state.stage = message.stage === "propagation" ? "propagation" : "kernels";
      state.run = state.stage;
      state.done = message.done;
      render();
    } else if (message.type === "trajectory") {
      carry(message);
    } else if (message.type === "error") {
      end("error");
      render();
      say(message.message);
    }
  }

  if (main.dataset.propagator) {
    try {
      state.worker = new Worker(
        new URL(main.dataset.propagator, location.href),
      );
      state.worker.addEventListener("message", receive);
      state.worker.addEventListener("error", () => {
        state.worker = null;
        end("idle");
        render();
        say(TEXT.start);
      });
    } catch {
      state.worker = null;
    }
  }
  ui.button.addEventListener("click", press);
  addEventListener("popstate", leave);
  addEventListener("pagehide", leave);
  addEventListener("pageshow", (event) => {
    if (!event.persisted || state.run !== "done") return;
    state.run = "idle";
    say("");
    render();
  });
  ui.start.addEventListener("change", () => {
    if (!clamp(ui.start, secondsOf, dateOf)) defaults({});
    bounds();
  });
  ui.duration.addEventListener("change", () => {
    const typed = ui.duration.value.trim().replace("−", "-").replace(",", ".");
    ui.duration.value = DECIMAL.test(typed) ? typed : "";
    if (!clamp(ui.duration, Number, String) || Number(ui.duration.value) === 0)
      defaults({ epoch: ui.start.value });
    bounds();
  });
  render();
  return { show };
}
