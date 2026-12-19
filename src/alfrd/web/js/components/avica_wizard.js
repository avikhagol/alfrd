import { esc, loadCss } from "../utils/dom.js";
import { server } from "../data/server.js";

export const groups = [
  ["Paths and installations", ["folder_for_fits", "casadir", "target_dir", "picard_input_template", "picard_input_template_update"]],
  ["Input preparation", ["use_local_antab", "apply_flag_from_idi"]],
  ["Resources and selection", ["fits_to_ms.mpi_cores", "avica_avg.mpi_cores", "rpicard.mpi_cores", "snr_threshold_phref", "size_limit"]],
];
export function validate(f, v) {
  if (v === "" || v == null) return f.required ? "Required" : "";
  if (typeof v === "string" && /[\r\n\0#]/.test(v)) return "Line breaks, NUL and # are not supported";
  if (f.type === "number" && (!Number.isFinite(Number(v)) || Number(v) < (f.min ?? 0) || (f.key.endsWith(".mpi_cores") && !Number.isInteger(Number(v))))) return "Enter a valid number in range (cores must be integers)";
  return "";
}

export async function openAvicaWizard(ctx, project) {
  loadCss("css/lazy.css");
  ctx.toast("Loading avica.inp…", "info");
  const { forms } = await server.quickstart(project);
  if ((ctx.activeProject ? ctx.activeProject() : ctx.state.selectedProject) !== project) return;
  const form = forms.find((f) => f.id === "setup");
  if (!form || form.error || form.target?.format !== "key_value" || form.fields.some((f) => !groups.some((g) => g[1].includes(f.key)))) {
    ctx.toast(form?.error || "This project's setup form is incompatible with the AVICA wizard.", "fail"); return;
  }
  const writable = Boolean(server.session?.mutations_enabled);
  const draft = Object.fromEntries(form.fields.map((f) => [f.key, f.value ?? f.default ?? ""]));
  const initial = { ...draft };
  let step = 0, saving = false, uncertain = false;
  const changes = () => Object.fromEntries(form.fields.filter((f) => draft[f.key] !== initial[f.key] && draft[f.key] !== "").map((f) => [f.key, f.type === "number" ? Number(draft[f.key]) : draft[f.key]]));
  ctx.modal(`<header class="modal-h"><h2 id="av-title">Configure ${esc(form.target.file)} — ${esc(project)}</h2><button class="btn" data-close>Close</button></header><div class="modal-b" id="av-body"></div><footer class="modal-f"><span id="av-status" role="status" class="grow"></span><button class="btn" id="av-back">Back</button><button class="btn primary" id="av-next">Next</button></footer>`, (root, close) => {
    root.setAttribute("aria-labelledby", "av-title");
    const browsers = [];
    const body = root.querySelector("#av-body"), status = root.querySelector("#av-status");
    const back = root.querySelector("#av-back"), next = root.querySelector("#av-next");
    ctx.avicaWizardCanLeave = () => {
      if (saving) return false;
      if (Object.keys(changes()).length && !confirm("Discard unsaved configuration changes?")) return false;
      Object.assign(initial, draft);
      close();
      return true;
    };
    root.addEventListener("beforeclose", (e) => {
      if (saving || (Object.keys(changes()).length && !confirm("Discard unsaved configuration changes?"))) e.preventDefault();
      else { delete ctx.avicaWizardCanLeave; browsers.forEach((b) => b.destroy()); }
    });
    const render = () => {
      browsers.splice(0).forEach((b) => b.destroy());
      back.disabled = step === 0 || saving;
      next.textContent = step === 3 ? "Save" : "Next";
      next.disabled = saving || (step === 3 && (!writable || uncertain || !Object.keys(changes()).length));
      body.innerHTML = `<h3 tabindex="-1">${step + 1} / 4 · ${step === 3 ? "Review" : groups[step][0]}</h3><p class="muted">${form.exists ? "Existing configuration" : "Missing file: created on Save"}. ${writable ? "Optional blank fields stay unchanged. Path existence is checked on Save." : "Read-only session."}</p>`;
      if (step === 3) {
        body.innerHTML += `<p>Existing files receive a .bak backup. Full history requires history.files configuration.</p><pre>${esc(Object.entries(changes()).map(([k, v]) => `- ${k} = ${form.fields.find((f) => f.key === k).value ?? "(absent)"}\n+ ${k} = ${typeof v === "boolean" ? (v ? "True" : "False") : v}`).join("\n") || "No changes" )}</pre>`;
      } else {
        form.fields.filter((f) => groups[step][1].includes(f.key)).forEach((f) => {
          const box = document.createElement("div"); box.className = "field";
          box.innerHTML = `<label for="av-${esc(f.key)}">${esc(f.label)}${f.value == null && f.default != null ? " (suggested default)" : ""}</label><input class="input" id="av-${esc(f.key)}" aria-describedby="av-error-${esc(f.key)}" ${f.type === "toggle" ? 'type="checkbox"' : f.type === "number" ? 'type="number" step="any"' : 'type="text"'} ${writable ? "" : "disabled"}><small id="av-error-${esc(f.key)}" role="alert"></small>`;
          const input = box.querySelector("input"), error = box.querySelector("small");
          if (f.type === "toggle") input.checked = draft[f.key] === true; else input.value = draft[f.key];
          const check = () => { error.textContent = validate(f, draft[f.key]); input.setAttribute("aria-invalid", String(Boolean(error.textContent))); };
          input.addEventListener("input", () => { draft[f.key] = f.type === "toggle" ? input.checked : input.value; check(); status.textContent = "Unsaved changes"; });
          if (f.type === "path" && writable) {
            const browse = document.createElement("button"); browse.type = "button"; browse.className = "btn"; browse.textContent = "Browse…";
            const folders = document.createElement("div"); folders.hidden = true;
            browse.onclick = () => browsers.push(ctx.browseFolder(folders, input));
            box.append(browse, folders);
            input.addEventListener("change", () => { draft[f.key] = input.value; check(); status.textContent = "Unsaved changes"; });
          }
          check(); body.append(box);
        });
      }
      body.querySelector("h3").focus();
    };
    back.onclick = () => { step--; render(); };
    next.onclick = async () => {
      if (step < 3) {
        const invalid = form.fields.find((f) => groups[step][1].includes(f.key) && validate(f, draft[f.key]));
        if (writable && invalid) { body.querySelector('[aria-invalid="true"]')?.focus(); return; }
        step++; render(); return;
      }
      if (!writable || saving || uncertain) return;
      saving = true; render(); status.textContent = "Saving…";
      try {
        const result = await server.quickstartApply(project, form.id, changes(), form.base_hash);
        form.base_hash = result.base_hash;
        form.fields.forEach((f) => { if (f.key in result.written) f.value = result.written[f.key]; });
        Object.assign(initial, draft); status.textContent = `Saved ${result.file}. ${Object.values(result.warnings || {}).join("; ")}`;
        ctx.toast(`Saved ${result.file}`, "ok");
        await ctx.refreshProject?.(project);
      } catch (e) { uncertain = !e.status || e.status === 409; status.textContent = e.message + (uncertain ? " Close and reopen to reload before retrying." : " Correct the values and retry."); }
      finally { saving = false; render(); }
    };
    render();
  }, "avica-wizard");
}
