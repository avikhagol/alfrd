import { esc, loadCss } from "../utils/dom.js";
import { server } from "../data/server.js";
import { clearWorkdirCache } from "./attach.js";

export function validateChange(key, value, keys = []) {
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(key)) return "Enter an ASCII key name";
  if (keys.includes(key)) return "Key already exists";
  return /[\r\n\0#]/.test(value) ? "Values cannot contain CR, LF, NUL or #" : "";
}
export const needsReload = (error) => !error.status || error.status === 409;
export function acceptSave(state, result) {
  state.file = result;
  state.values = Object.assign(Object.create(null), Object.fromEntries(result.entries.map((e) => [e.key, e.value])));
  state.content = result.content;
}

export async function openInputFileEditor(ctx, project, path) {
  if (ctx.avicaWizardCanLeave && !ctx.avicaWizardCanLeave()) return;
  loadCss("css/lazy.css");
  const file = await server.inputFile(project, path);
  if ((ctx.activeProject ? ctx.activeProject() : ctx.state.selectedProject) !== project) return;
  const state = {};
  acceptSave(state, file);
  let saving = false, uncertain = false, textMode = file.format === "text";
  const writable = file.writable && server.session?.mutations_enabled;
  const changes = () => Object.entries(state.values).filter(([key, value]) => !state.file.entries.some((e) => e.key === key && e.value === value)).map(([key, value]) => ({key, value}));
  const dirty = () => textMode ? state.content !== state.file.content : changes().length > 0;
  ctx.modal(`<header class="modal-h"><h2 id="input-title">Edit ${esc(file.file)}</h2><button class="btn" data-close>Close</button></header><div class="modal-b input-editor"><p>${esc(file.file)} · Physical file. Overrides may supersede these values.</p><div id="input-fields"></div><p role="alert" id="input-error"></p></div><footer class="modal-f"><span role="status" id="input-status" class="grow"></span><button class="btn" id="input-reload">Reload</button><button class="btn primary" id="input-save">Save</button></footer>`, (root, close) => {
    root.setAttribute("aria-labelledby", "input-title");
    const fields = root.querySelector("#input-fields"), status = root.querySelector("#input-status"), error = root.querySelector("#input-error"), save = root.querySelector("#input-save");
    const unload = (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", unload);
    const guard = () => { close(); return !root.isConnected; };
    ctx.avicaWizardCanLeave = guard;
    root.addEventListener("beforeclose", (e) => {
      if (saving || (dirty() && !confirm("Discard unsaved input changes?"))) { e.preventDefault(); return; }
      window.removeEventListener("beforeunload", unload);
      if (ctx.avicaWizardCanLeave === guard) delete ctx.avicaWizardCanLeave;
    });
    const update = () => { save.disabled = !writable || saving || uncertain || !dirty(); };
    const render = () => {
      if (textMode) {
        fields.innerHTML = '<label>Complete input text<textarea class="input mono" rows="18"></textarea></label>';
        const area = fields.querySelector("textarea"); area.value = state.content; area.disabled = !writable;
        area.oninput = () => { state.content = area.value; update(); };
      } else {
        fields.innerHTML = Object.entries(state.values).map(([key, value], i) => {
          const entry = state.file.entries.find((e) => e.key === key);
          return `<label class="input-editor-row"><span>${esc(key)}${entry?.duplicate ? " (duplicate lines " + entry.lines.join(", ") + ")" : ""}${!entry && writable ? '<button class="btn sm" type="button" data-remove="' + i + '">Remove</button>' : ""}</span><input class="input mono" data-row="${i}" value="${esc(value)}" ${!writable || entry?.duplicate ? "disabled" : ""}></label>`;
        }).join("") + '<label>New key<input class="input" id="new-key"></label><label>New value<input class="input" id="new-value"></label><button class="btn" id="input-add">Add key</button><button class="btn" id="input-text">Edit complete text</button>';
        fields.querySelectorAll("[data-row]").forEach((input) => { input.oninput = () => { state.values[Object.keys(state.values)[Number(input.dataset.row)]] = input.value; update(); }; });
        fields.querySelectorAll("[data-remove]").forEach((button) => { button.onclick = () => { delete state.values[Object.keys(state.values)[Number(button.dataset.remove)]]; render(); }; });
        fields.querySelector("#input-add").disabled = !writable;
        fields.querySelector("#input-add").onclick = () => {
          const key = fields.querySelector("#new-key").value, value = fields.querySelector("#new-value").value;
          error.textContent = validateChange(key, value, Object.keys(state.values));
          if (!error.textContent) { state.values[key] = value; render(); }
        };
        fields.querySelector("#input-text").onclick = () => { if (dirty()) { error.textContent = "Save your changes before switching editors"; return; } textMode = true; render(); };
      }
      status.textContent = writable ? "" : (file.read_only_reason || "Read-only session");
      update();
    };
    root.querySelector("#input-reload").onclick = async () => {
      if (saving || (dirty() && !confirm("Discard draft and reload?"))) return;
      try { acceptSave(state, await server.inputFile(project, state.file.file)); uncertain = false; error.textContent = ""; render(); } catch (e) { error.textContent = e.message; }
    };
    save.onclick = async () => {
      if (save.disabled) return;
      const edits = changes();
      if (!textMode) {
        error.textContent = edits.map((e) => validateChange(e.key, e.value)).find(Boolean) || "";
        if (error.textContent) return;
      }
      saving = true; update(); status.textContent = "Saving…";
      try {
        const result = await server.saveInputFile(project, {file: state.file.file, base_hash: state.file.base_hash, exists: state.file.exists, format: textMode ? "text" : "key_value", ...(textMode ? {content: state.content} : {changes: edits})});
        acceptSave(state, result); error.textContent = ""; render(); status.textContent = "Saved";
        clearWorkdirCache(project);
        if (ctx.state.avica) delete ctx.state.avica[project];
        Promise.resolve(ctx.refreshProject?.(project)).catch((e) => ctx.toast(e.message, "fail"));
      } catch (e) { uncertain = needsReload(e); error.textContent = e.message + (uncertain ? " Reload to reconcile before saving." : " Correct and retry."); }
      finally { saving = false; update(); }
    };
    render();
  }, "input-file-editor");
}
