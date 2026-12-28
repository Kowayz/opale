// Panneau « IA Claude » : clé API, activation, consommation, mémoire de Claude, ce que le modèle a appris.

import { ai } from "./ai.js";
import { learner } from "./learn.js";
import { mind } from "./mind.js";

function h(tag, className, ...children) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  for (const c of children) if (c != null && c !== false) n.append(c);
  return n;
}
function svgUse(id) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
}

export class AiPanel {
  /** handlers = { onChange(), refreshTaste() → Promise, openUrl(url) } */
  constructor(root, handlers) {
    this.root = root;
    this.h = handlers;
    root.addEventListener("pointerdown", (e) => e.target === root && this.close());
    document.addEventListener("keydown", (e) => e.key === "Escape" && !root.hidden && this.close());
  }

  async open() {
    await this.render();
    this.root.hidden = false;
  }

  close() {
    this.root.hidden = true;
  }

  async render() {
    const has = await ai.hasKey();
    const enabled = ai.enabled();
    const close = h("button", "icon-btn kg-close", svgUse("i-close"));
    close.title = "Fermer";
    close.addEventListener("click", () => this.close());

    const msg = h("p", "kg-msg");
    const parts = [];

    // --- Clé ---
    const hint = has ? await ai.keyHint() : null;
    const input = h("input", "kg-input");
    input.type = "password";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = has ? "Clé enregistrée — colle une nouvelle clé pour la remplacer" : "Colle ta clé API Anthropic (sk-ant-…)";
    const save = h("button", "kg-go", has ? "Remplacer" : "Enregistrer");
    save.addEventListener("click", async () => {
      const v = input.value.trim();
      if (!/^sk-ant-/.test(v)) {
        msg.textContent = "Ça ne ressemble pas à une clé API Anthropic (elle commence par « sk-ant- »).";
        return;
      }
      save.disabled = true;
      msg.textContent = "Vérification de la clé…";
      try {
        await ai.setKey(v);
        await ai.json("Réponds au format demandé.", "Test de connexion : renvoie ok = true.", {
          type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { type: "boolean" } },
        }, { effort: "low", maxTokens: 2000 });
        input.value = "";
        this.h.onChange?.();
        await this.render();
      } catch (e) {
        msg.textContent = `La clé ne fonctionne pas : ${String(e?.message ?? e).slice(0, 160)}`;
        save.disabled = false;
      }
    });
    // Clé déjà enregistrée : on l'affiche comme telle (rien à recoller) ; le champ n'apparaît que pour la remplacer.
    const keyBox = h("div", "ai-keybox", h("div", "kg-paste", input), h("div", "ai-row", save));
    keyBox.hidden = has;
    const saved = has
      ? h("div", "ai-saved",
          h("span", "ai-saved-ok", svgUse("i-check")),
          h("span", "ai-saved-txt", h("b", "", "Clé enregistrée"), h("small", "", `${hint ?? "sk-ant-…"} · gardée sur ce PC, même après les mises à jour`)),
          (() => {
            const b = h("button", "kg-link", "Remplacer la clé");
            b.addEventListener("click", () => {
              keyBox.hidden = false;
              b.remove();
              input.focus();
            });
            return b;
          })())
      : null;
    parts.push(h("section", "ai-sec",
      h("b", "kg-step-title", "Ta clé API"),
      has ? null : h("p", "kg-hint", "Elle reste sur ton PC (dans le dossier d'Opale) et n'est jamais affichée."),
      saved,
      keyBox,
      h("div", "ai-row", has ? (() => {
        const del = h("button", "kg-link", "Supprimer la clé");
        del.addEventListener("click", async () => {
          await ai.setKey("");
          this.h.onChange?.();
          await this.render();
        });
        return del;
      })() : null),
      msg));

    if (has) {
      // --- Activation ---
      const toggle = h("button", `ai-toggle${enabled ? " on" : ""}`, h("span", "ai-knob"));
      toggle.addEventListener("click", async () => {
        ai.setEnabled(!ai.enabled());
        this.h.onChange?.();
        await this.render();
      });
      parts.push(h("section", "ai-sec ai-line", h("div", "", h("b", "kg-step-title", "Utiliser Claude dans le Radar"), h("p", "kg-hint", "Il choisit et ordonne les prochains sons, comme un DJ.")), toggle));

      // --- Consommation ---
      const u = ai.usage();
      parts.push(h("section", "ai-sec",
        h("b", "kg-step-title", "Ce mois-ci"),
        h("p", "ai-usage", h("b", "", String(u.calls)), ` appel${u.calls > 1 ? "s" : ""} · environ `, h("b", "", `${u.cost.toFixed(2)} $`), " (Claude Opus 5.5)")));

      // --- Mémoire de Claude ---
      const t = ai.taste();
      const refresh = h("button", "kg-btn", svgUse("i-sparkle"), t ? "Mettre à jour maintenant" : "Créer mon profil");
      refresh.addEventListener("click", async () => {
        refresh.disabled = true;
        refresh.lastChild.textContent = "Claude écoute tes stats…";
        try {
          await this.h.refreshTaste?.();
          await this.render();
        } catch (e) {
          refresh.disabled = false;
          refresh.lastChild.textContent = "Réessayer";
          msg.textContent = String(e?.message ?? e).slice(0, 160);
        }
      });
      parts.push(h("section", "ai-sec",
        h("b", "kg-step-title", "Ce que Claude sait de tes goûts"),
        t ? h("p", "ai-profile", t.profile) : h("p", "kg-hint", "Pas encore de profil : il se crée tout seul une fois par jour, dès que tu as assez écouté."),
        t ? h("p", "kg-hint", `Mis à jour le ${new Date(t.at).toLocaleString("fr-FR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}`) : null,
        refresh));
    }

    // --- Ce que le modèle local a appris (marche aussi sans clé) ---
    const m = learner.summary();
    const learned = m.weights.slice(1).sort((a, b) => b.w - a.w);
    const pg = mind.progress();
    const pct = (x) => Math.round((100 * x.kept) / x.n);
    const trend = pg.week.n >= 8 ? ` Cette semaine tu as gardé ${pct(pg.week)} % de ses découvertes${pg.before.n >= 8 ? ` (${pct(pg.before)} % la semaine d'avant)` : ""}.` : "";
    parts.push(h("section", "ai-sec",
      h("b", "kg-step-title", "Ce que l'algorithme a appris de toi"),
      m.n
        ? h("p", "kg-hint", `Entraîné sur ${m.n} écoute${m.n > 1 ? "s" : ""} du Radar. ${trend ? trend.trim() + " " : ""}Les indices qui comptent le plus pour toi :`)
        : h("p", "kg-hint", "Il s'entraîne à chaque son du Radar que tu écoutes ou passes."),
      m.n ? h("div", "ai-weights", ...learned.slice(0, 4).map((x) => h("span", `ai-chip${x.w < 0 ? " neg" : ""}`, `${x.w >= 0 ? "▲" : "▼"} ${x.name}`))) : null));

    parts.push(h("p", "ai-privacy", "Opale envoie à Claude des titres, des artistes et des statistiques d'écoute — jamais ton nom ni ton compte Spotify."));

    const card = h("div", "kg-card glass ai-card",
      h("header", "kg-head",
        h("span", "kg-ring"),
        h("div", "kg-titles", h("h2", "", "IA Claude"), h("p", "", "Le cerveau du Radar : il choisit tes prochains sons comme un DJ, et se souvient de tes goûts.")),
        close),
      ...parts);
    this.root.replaceChildren(card);
  }
}
