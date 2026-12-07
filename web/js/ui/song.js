// The Song dialog (in the "..." menu): which tune a run starts with, a preview of each in
// the browser, and whether the copied code plays it too. Just for fun, so it stays out
// of the way: nothing about the song is on the main screen.

import { SONGS, seconds, tones } from "../core/songs.js";
import { openDialog } from "./dialogs.js";
import { h, icon } from "./dom.js";

// ---- the browser preview: one square-wave oscillator, switched on and off per note.
let audio = null; // made on the first press: browsers only allow sound after a click
let playing = null; // { osc, name, done() }

export function stopPreview() {
  if (!playing) return;
  const p = playing;
  playing = null;
  p.osc.onended = null;
  try {
    p.osc.stop();
  } catch {
    // already stopped
  }
  p.osc.disconnect();
  p.done();
}

function preview(name, done) {
  stopPreview();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return false;
  audio = audio || new Ctx();
  if (audio.state === "suspended") audio.resume();
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "square";
  gain.gain.value = 0;
  osc.connect(gain).connect(audio.destination);
  let t = audio.currentTime + 0.05;
  for (const [hz, on, off] of tones(SONGS[name].notes, SONGS[name].tempo)) {
    if (hz) {
      osc.frequency.setValueAtTime(hz, t);
      gain.gain.setValueAtTime(0.06, t); // a square wave is loud: keep it modest
      gain.gain.setValueAtTime(0, t + on / 1000);
    }
    t += (on + off) / 1000;
  }
  osc.start();
  osc.stop(t + 0.05);
  playing = { osc, name, done };
  osc.onended = () => stopPreview();
  return true;
}

// session: the Session.
export function openSong(session) {
  const list = h("div", { class: "song-list", role: "radiogroup", "aria-label": "The song" });
  const now = h("p", { class: "hint song-now", "data-value": "song-now" });
  const inCode = h("input", { type: "checkbox", role: "switch", class: "switch", "data-field": "song-in-code" });
  const cost = h("small", { class: "song-cost", "data-value": "song-cost" });

  const row = (choice, label, extra = null) => {
    const radio = h("input", { type: "radio", name: "song", value: choice, "data-song-choice": choice });
    radio.addEventListener("change", () => {
      session.setSong({ choice });
      draw();
    });
    return h("div", { class: "song-row", "data-song-row": choice }, h("label", {}, radio, h("span", {}, label)), extra);
  };
  const speaker = (name) => {
    const btn = h("button", { type: "button", class: "icon-button small", "data-action": "song-preview", "data-song": name, "aria-label": `Play ${name}`, title: "Play it here" }, icon("speaker", 20));
    btn.addEventListener("click", () => {
      const again = playing && playing.name === name;
      stopPreview();
      if (again) return;
      const show = (on) => {
        btn.replaceChildren(icon(on ? "stop" : "speaker", 20));
        btn.setAttribute("aria-label", `${on ? "Stop" : "Play"} ${name}`);
        btn.classList.toggle("playing", on);
      };
      if (preview(name, () => show(false))) show(true);
    });
    return btn;
  };
  list.append(row("random", "Random"), ...Object.keys(SONGS).map((name) => row(name, name, speaker(name))), row("off", "Off"));

  inCode.addEventListener("change", () => {
    session.setSong({ inCode: inCode.checked });
    draw();
  });

  const draw = () => {
    const song = session.state.song;
    for (const radio of list.querySelectorAll("input[type=radio]")) radio.checked = radio.value === song.choice;
    now.textContent = song.choice === "random" && song.name ? `This time: ${song.name}` : "";
    now.hidden = !now.textContent;
    inCode.checked = song.inCode;
    // The one that would go in (as session.songForCode() picks it): Random means the one
    // on the robot now; before there is one, it is anybody's guess.
    const name = song.choice === "random" ? song.name : song.choice === "off" ? null : song.choice;
    const length = name in SONGS ? `about ${seconds(SONGS[name])} seconds` : "a few seconds";
    cost.textContent = song.choice === "off" ? "With Off there is no song to put in." : `A pasted program plays the song first, then drives, so it adds ${length} to the run.`;
  };

  const d = openDialog({
    title: "Song",
    className: "song-dialog",
    onClose: () => stopPreview(),
    content: [
      h("p", { class: "hint" }, "The robot plays a short song when a Run starts from the launch spot. A new pick plays from the next Back to start."),
      list,
      now,
      h("label", { class: "switch-row" }, inCode, h("span", {}, h("strong", {}, "Put the song in my code"), cost)),
    ],
  });
  draw();
  list.querySelector("input:checked")?.focus();
  return d;
}
