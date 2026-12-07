// The Copy dialog: three ways to take the code away, each with a preview of exactly what
// will be copied, highlighted like the code panel. What is copied or downloaded is the
// plain text (the preview's text is exactly that text).

import { INTERNAL_NAMES } from "../core/codegen.js";
import { STARTER_NAMES, completeProgram, movesText, starterKit } from "../core/programs.js";
import { seconds } from "../core/songs.js";
import { openDialog } from "./dialogs.js";
import { download, h, icon } from "./dom.js";
import { highlight } from "./syntax.js";

// The text as highlighted lines (the same blues and whites as the code panel).
function highlighted(text) {
  return text.split("\n").flatMap((line, i) => (i ? ["\n", ...highlight(line)] : highlight(line)));
}

// Put text on the clipboard. The clipboard API only exists on secure origins (https,
// localhost); elsewhere fall back to the old execCommand("copy") on a hidden textarea.
// Resolves "copied" or "failed" (then the caller selects the preview: "press Ctrl+C").
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return "copied";
    }
  } catch {
    // fall through to the old way
  }
  const area = h("textarea", { class: "offscreen", readonly: true, "aria-hidden": "true" });
  area.value = text;
  (document.querySelector("dialog[open]") || document.body).append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok ? "copied" : "failed";
}

function selectAll(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  el.focus();
}

const OPTIONS = [
  { id: "moves", title: "Just the moves", blurb: "The moves only, for pasting into a program you already have." },
  { id: "complete", title: "Complete program", blurb: "One file that runs as it is." },
  { id: "starter", title: "Starter kit", blurb: "Three files: the robot, a menu on the hub's buttons, and this run." },
];

// session: the Session; kind: "steps" or "arc" to start on.
export function openCopy(session, { kind = "steps", option = "moves" } = {}) {
  const config = session.config;
  let current = option;
  let currentKind = kind === "arc" && config.arcs ? "arc" : "steps";
  let file = "run_A.py";
  // Asked once, so all three outputs have the same song (Random can pick a new one).
  const song = session.songForCode();

  const status = h("p", { class: "copy-status", role: "status", "aria-live": "polite" });
  const optionBar = h("div", { class: "segmented copy-options", role: "tablist", "aria-label": "What to copy" });
  const kindBar = config.arcs ? h("div", { class: "segmented copy-kinds", role: "tablist", "aria-label": "Which code" }) : null;
  const blurb = h("p", { class: "hint copy-blurb" });
  const fileBar = h("div", { class: "file-tabs", role: "tablist", "aria-label": "Files" });
  const preview = h("pre", { class: "code-preview", tabindex: "0", "aria-label": "What will be copied" });
  const copyBtn = h("button", { type: "button", class: "btn primary big", "data-action": "copy-now" }, icon("copy"), h("span", {}, "Copy"));
  const downloadBtn = h("button", { type: "button", class: "btn", "data-action": "download-file" }, icon("download"), h("span", {}, "Download"));
  const allBtn = h("button", { type: "button", class: "btn", "data-action": "download-all" }, icon("download"), "Download all three");

  const text = () => {
    if (current === "moves") return movesText(session.code(currentKind), song);
    if (current === "complete") return completeProgram(config, session.code(currentKind, INTERNAL_NAMES), song);
    return starterKit(config, session.code(currentKind, STARTER_NAMES), song)[file];
  };

  const render = () => {
    optionBar.replaceChildren(
      ...OPTIONS.map((o) =>
        h("button", { type: "button", role: "tab", class: "seg", "aria-selected": String(o.id === current), "data-option": o.id, onclick: () => ((current = o.id), render()) }, o.title),
      ),
    );
    if (kindBar) {
      kindBar.replaceChildren(
        ...[["steps", "Steps"], ["arc", "Smooth arcs"]].map(([k, label]) =>
          h("button", { type: "button", role: "tab", class: "seg", "aria-selected": String(k === currentKind), "data-kind": k, onclick: () => ((currentKind = k), render()) }, label),
        ),
      );
    }
    const o = OPTIONS.find((x) => x.id === current);
    blurb.textContent =
      current === "complete" ? `${o.blurb} Paste it into a new file in Pybricks Code and press Run.` : current === "moves" ? `${o.blurb} The names come from the settings.` : `${o.blurb} Make each file in Pybricks Code with the same name.`;
    fileBar.hidden = current !== "starter";
    allBtn.hidden = current !== "starter";
    downloadBtn.hidden = current !== "starter";
    if (current === "starter") {
      fileBar.replaceChildren(
        ...["bot.py", "main.py", "run_A.py"].map((f) =>
          h("button", { type: "button", role: "tab", class: "file-tab", "aria-selected": String(f === file), "data-file": f, onclick: () => ((file = f), render()) }, f),
        ),
      );
      copyBtn.lastChild.textContent = `Copy ${file}`;
      downloadBtn.lastChild.textContent = `Download ${file}`;
    } else {
      copyBtn.lastChild.textContent = current === "moves" ? "Copy the moves" : "Copy the program";
    }
    const t = text();
    if (t) preview.replaceChildren(...highlighted(t));
    else preview.textContent = "(no moves yet)";
    copyBtn.disabled = !t;
    status.textContent = "";
    status.className = "copy-status";
  };

  copyBtn.addEventListener("click", async () => {
    const result = await copyText(text());
    if (result === "copied") {
      status.textContent = current === "complete" ? "Copied! Paste it into a new file in Pybricks Code." : "Copied!";
      status.className = "copy-status ok";
    } else {
      selectAll(preview);
      status.textContent = "This browser won't copy by itself here: the code is selected, press Ctrl+C.";
      status.className = "copy-status warn";
    }
  });
  downloadBtn.addEventListener("click", () => download(file, text(), "text/x-python"));
  allBtn.addEventListener("click", async () => {
    const files = starterKit(config, session.code(currentKind, STARTER_NAMES), song);
    for (const [name, body] of Object.entries(files)) {
      download(name, body, "text/x-python");
      await new Promise((r) => setTimeout(r, 300)); // browsers drop downloads fired all at once
    }
  });

  const title = "Copy the code";
  const d = openDialog({
    title,
    className: "wide copy-dialog",
    content: [
      optionBar,
      kindBar,
      blurb,
      fileBar,
      preview,
      song && h("p", { class: "hint copy-song", "data-value": "copy-song" }, `The song ${song.name} plays first (about ${seconds(song)} seconds). To leave it out, untick it in More, Song.`),
      h("div", { class: "dialog-actions" }, status, allBtn, downloadBtn, copyBtn),
    ],
  });
  render();
  copyBtn.focus();
  return d;
}
