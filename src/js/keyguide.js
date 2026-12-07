// « Ta clé Spotify » : guide pas à pas pour créer sa propre appli Spotify for Developers.
//
// Pourquoi : Spotify limite les applis en mode développement (5 personnes invitées à la main, et un
// quota de requêtes partagé par tous ceux qui utilisent la même clé). Avec sa propre clé (gratuite,
// 2 minutes), chacun a son accès à lui : pas d'invitation à demander, pas de quota partagé.

import { REDIRECT_URI, DEFAULT_CLIENT_ID, session } from "./auth.js";

const DASHBOARD = "https://developer.spotify.com/dashboard/create";
const FIELDS = [
  ["Nom de l'appli", "App name", "Opale"],
  ["Description", "App description", "Mon lecteur Opale"],
  ["Adresse de retour", "Redirect URIs", REDIRECT_URI],
];
const isClientId = (v) => /^[0-9a-f]{32}$/i.test(v.trim());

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

export class KeyGuide {
  /** handlers = { onLogin(clientId) → Promise, openUrl(url) } */
  constructor(root, handlers) {
    this.root = root;
    this.h = handlers;
    root.addEventListener("pointerdown", (e) => e.target === root && this.close());
    document.addEventListener("keydown", (e) => e.key === "Escape" && !root.hidden && this.close());
  }

  open() {
    this.render();
    this.root.hidden = false;
    this.root.classList.remove("leaving");
    setTimeout(() => this.root.querySelector(".kg-input")?.focus({ preventScroll: true }), 350);
  }

  close() {
    if (this.root.hidden) return;
    this.root.classList.add("leaving");
    setTimeout(() => {
      this.root.hidden = true;
      this.root.classList.remove("leaving");
    }, 200);
  }

  render() {
    const own = session.clientId !== DEFAULT_CLIENT_ID;
    const steps = [];
    const step = (n, title, ...content) => {
      const s = h("li", "kg-step", h("span", "kg-num", String(n)), h("div", "kg-step-body", h("b", "kg-step-title", title), ...content));
      steps.push(s);
      return s;
    };
    const done = (i) => steps[i]?.classList.add("done");

    // 1. Ouvrir le tableau de bord
    const openBtn = h("button", "kg-btn", svgUse("i-cloud"), "Ouvrir Spotify for Developers");
    openBtn.addEventListener("click", () => {
      this.h.openUrl(DASHBOARD);
      done(0);
    });
    step(1, "Ouvre le tableau de bord Spotify",
      h("p", "kg-hint", "Connecte-toi avec ton compte Spotify (Premium), puis clique sur « Create app »."),
      openBtn);

    // 2. Remplir le formulaire (valeurs à copier)
    const rows = FIELDS.map(([label, en, value], i) => {
      const copy = h("button", "kg-copy", "Copier");
      copy.addEventListener("click", async () => {
        await navigator.clipboard.writeText(value).catch(() => {});
        copy.textContent = "Copié ✓";
        copy.classList.add("ok");
        setTimeout(() => {
          copy.textContent = "Copier";
          copy.classList.remove("ok");
        }, 1600);
        if (i === FIELDS.length - 1) done(1);
      });
      return h("div", `kg-field${i === FIELDS.length - 1 ? " key" : ""}`,
        h("span", "kg-field-label", label, h("small", "", en)),
        h("code", "", value),
        copy);
    });
    step(2, "Remplis le formulaire",
      h("div", "kg-fields", ...rows),
      h("p", "kg-hint", "Pour l'adresse de retour, colle-la puis clique sur « Add ». Coche ", h("b", "", "Web API"), " et ", h("b", "", "Web Playback SDK"), ", accepte les conditions, puis « Save »."));

    // 3. Coller le Client ID
    const input = h("input", "kg-input");
    input.type = "text";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = "Ton Client ID (32 caractères)";
    const paste = h("button", "kg-copy", "Coller");
    const check = h("span", "kg-check", svgUse("i-check"));
    const go = h("button", "kg-go", "Se connecter avec ma clé");
    const msg = h("p", "kg-msg");
    const refresh = () => {
      const ok = isClientId(input.value);
      check.classList.toggle("on", ok);
      go.disabled = !ok;
      if (ok) done(2);
      else steps[2].classList.remove("done");
      msg.textContent = input.value.trim() && !ok ? "Ça ne ressemble pas à un Client ID : 32 lettres et chiffres, pas le « Client secret »." : "";
    };
    input.addEventListener("input", refresh);
    input.addEventListener("keydown", (e) => e.key === "Enter" && !go.disabled && go.click());
    paste.addEventListener("click", async () => {
      const t = await navigator.clipboard.readText().catch(() => "");
      if (t) input.value = t.trim();
      refresh();
      input.focus();
    });
    go.addEventListener("click", async () => {
      go.disabled = true;
      go.textContent = "Valide dans ton navigateur…";
      msg.textContent = "";
      try {
        await this.h.onLogin(input.value.trim());
        this.close();
      } catch (e) {
        msg.textContent = e?.message || String(e);
      } finally {
        go.textContent = "Se connecter avec ma clé";
        refresh();
      }
    });
    step(3, "Colle ton Client ID",
      h("p", "kg-hint", "Il est affiché sur la page de ton appli, juste après l'avoir créée."),
      h("div", "kg-paste", input, check, paste),
      go,
      msg);

    const back = h("button", "icon-btn kg-close", svgUse("i-close"));
    back.title = "Fermer";
    back.addEventListener("click", () => this.close());

    const foot = [];
    if (own) {
      const shared = h("button", "kg-link", "Revenir à la clé partagée d'Opale");
      shared.addEventListener("click", async () => {
        try {
          await this.h.onLogin(DEFAULT_CLIENT_ID);
          this.close();
        } catch (e) {
          msg.textContent = e?.message || String(e);
        }
      });
      foot.push(h("div", "kg-foot", h("span", "kg-badge", svgUse("i-check"), "Tu utilises déjà ta propre clé"), shared));
    }

    const card = h("div", "kg-card glass",
      h("header", "kg-head",
        h("span", "kg-ring"),
        h("div", "kg-titles",
          h("h2", "", "Ta clé Spotify"),
          h("p", "", "Ton propre accès à Spotify, gratuit, en 2 minutes : plus besoin d'être invité, et Opale ne partage plus sa limite de requêtes avec les autres.")),
        back),
      h("ol", "kg-steps", ...steps),
      ...foot);
    this.root.replaceChildren(card);
  }
}
