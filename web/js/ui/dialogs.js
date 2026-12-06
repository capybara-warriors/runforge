// Dialogs on the native <dialog> element: Esc closes them, focus stays inside, and the
// keys of the main screen are ignored while one is open (see keys.js).

import { h, icon } from "./dom.js";

export function anyDialogOpen() {
  return Boolean(document.querySelector("dialog[open]"));
}

// A dialog with a title bar and a close button. Resolves `closed` when it closes.
// Returns { dialog, body, close(value) , closed }.
export function openDialog({ title, className = "", content = [], onClose = null, label = title }) {
  let result;
  const close = (value) => {
    result = value;
    if (dialog.open) dialog.close();
  };
  const body = h("div", { class: "dialog-body" }, content);
  const dialog = h(
    "dialog",
    { class: `dialog ${className}`, "aria-label": label },
    h(
      "div",
      { class: "dialog-head" },
      h("h2", {}, title),
      h("button", { class: "icon-button", type: "button", "aria-label": "Close", title: "Close (Esc)", onclick: () => close(undefined) }, icon("close")),
    ),
    body,
  );
  const closed = new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      onClose?.(result);
      resolve(result);
    });
  });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, body, close, closed };
}

// Ask for one line of text. Resolves with the text (maybe ""), or null for Cancel / Esc.
// emptyOk: Enter with nothing typed is an answer ("" = no name).
export function ask({ title, label, placeholder = "", value = "", okLabel = "OK", hint = "", emptyOk = true }) {
  const input = h("input", { type: "text", class: "text-input", placeholder, value, autocomplete: "off", "aria-label": label, spellcheck: "false" });
  const error = h("p", { class: "field-error", role: "alert" });
  const form = h(
    "form",
    { method: "dialog", class: "ask-form" },
    h("label", { class: "field" }, h("span", { class: "field-label" }, label), input),
    hint && h("p", { class: "hint" }, hint),
    error,
    h(
      "div",
      { class: "dialog-actions" },
      h("button", { type: "button", class: "btn", value: "cancel", onclick: () => d.close(null) }, "Cancel"),
      h("button", { type: "submit", class: "btn primary" }, okLabel),
    ),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!emptyOk && !input.value.trim()) {
      error.textContent = "Type something first.";
      return;
    }
    d.close(input.value);
  });
  const d = openDialog({ title, className: "small", content: form });
  input.focus();
  input.select();
  return d.closed.then((v) => (v === undefined ? null : v));
}

// Yes or no. Resolves true for the OK button only.
export function confirmBox({ title, text, okLabel = "Yes", cancelLabel = "Cancel", danger = false }) {
  const ok = h("button", { type: "button", class: `btn ${danger ? "danger" : "primary"}`, onclick: () => d.close(true) }, okLabel);
  const d = openDialog({
    title,
    className: "small",
    content: [
      h("p", { class: "lead" }, text),
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { type: "button", class: "btn", onclick: () => d.close(false) }, cancelLabel),
        ok,
      ),
    ],
  });
  // Cancel has the focus, so a stray Enter doesn't wipe anything.
  d.dialog.querySelector(".dialog-actions .btn").focus();
  return d.closed.then((v) => v === true);
}

// A short message that fades away by itself.
let toastTimer = null;
export function toast(text, kind = "") {
  let el = document.getElementById("toast");
  if (!el) {
    el = h("div", { id: "toast", class: "toast", role: "status", "aria-live": "polite" });
    document.body.append(el);
  }
  el.className = `toast show ${kind}`;
  el.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = "toast"), 3200);
}
