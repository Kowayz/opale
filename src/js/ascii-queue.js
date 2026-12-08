// Thème ASCII — la file (« à suivre ») et « ajouter à une playlist ».
//
// La file : titre en cours, titres à suivre (déplacer en glissant, lire ensuite, retirer, ajouter à
// une playlist), puis les derniers titres joués. Tout passe par les mêmes règles que le thème Verre
// (this.a.queueMove, queueRemove…), rien n'est dupliqué.

import * as sp from "./api.js";

const DRAG_START_PX = 5;
const HISTORY_PEEK = 4;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const ago = (at) => {
  const min = Math.floor((Date.now() - at) / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? "hier" : `il y a ${d} j`;
};
const total = (ms) => {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
};

/** `u` = petits outils de ascii.js (el, esc, pad2, fmt, T). */
export function installQueue(Theme, u) {
  const { el, esc, pad2, fmt, T } = u;
  const P = Theme.prototype;

  // ───────────────────────── la file ─────────────────────────

  P.renderQueue = function () {
    if (!this.built) return;
    // pendant qu'on déplace un titre, on ne redessine pas la liste sous la souris
    if (this.qDrag) {
      this.qPending = true;
      return;
    }
    this.qPending = false;
    const p = this.$("pQueue");
    const top = p.scrollTop;
    p.innerHTML = "";

    // -- en cours
    p.append(el("div", "sh", "// EN COURS"));
    const now = this.queue.now ? T(this.queue.now) : this.cur;
    if (now) {
      const d = el("div", "qnow");
      d.append(this.thumb(now.img, 12, 9));
      const sug = this.a.isSuggestion?.(now.uri);
      const ctx = this.a.contextLine?.() ?? "";
      d.insertAdjacentHTML(
        "beforeend",
        `<div class="qt"><div class="t">${esc(now.name)}</div><div class="a">${esc(now.artists)}</div><div class="c"><span class="qeq"></span>${esc((ctx || "en lecture").toLowerCase())}${sug ? " · ~suggestion" : ""}</div></div>`,
      );
      d.title = "Revenir au lecteur";
      d.onclick = () => this.show("play");
      p.append(d);
    } else p.append(el("div", "none", "rien en lecture."));

    // -- à suivre
    const entries = (this.queue.entries ?? []).slice(0, 40);
    const tracks = entries.map((e) => T(e.track));
    const sum = tracks.reduce((a, t) => a + (t?.dur || 0), 0);
    const smart = this.state?.shuffle && this.a.smartOn?.();
    const head = el("div", "sh qh", `<span>// À SUIVRE</span>${entries.length ? `<span class="qn">${entries.length} titre${entries.length > 1 ? "s" : ""} · ${total(sum)}</span>` : ""}`);
    p.append(head);
    if (smart) p.append(el("div", "qsm", "~ aléatoire intelligent : opale glisse des titres proches"));
    const list = el("div", "ql");
    p.append(list);
    entries.forEach((e, i) => {
      const tr = tracks[i];
      if (tr) list.append(this.queueRow(tr, e, i, list));
    });
    if (!entries.length) list.append(el("div", "none", "[0] la file est vide.<br><span class=\"dim\">« +file » sur un titre l'ajoute ici.</span>"));
    else if (entries.length > 1) p.append(el("div", "qtip", "glisse un titre pour le déplacer"));

    // -- le reste de l'album / de la playlist
    const more = this.queueMore();
    if (more) p.append(more);

    // -- déjà joués
    const hist = (this.a.history?.() ?? []).filter((e) => e?.uri);
    const past = hist.slice();
    if (now && past.at(-1)?.uri === now.uri) past.pop(); // titre relancé : on ne le montre pas deux fois
    if (past.length) {
      const hh = el("div", "sh qh", `<span>// DÉJÀ JOUÉS</span>`);
      if (past.length > HISTORY_PEEK) {
        const b = el("button", "lt", this.histOpen ? "réduire" : `tout voir (${past.length})`);
        b.onclick = () => {
          this.histOpen = !this.histOpen;
          this.renderQueue();
        };
        hh.append(b);
      }
      p.append(hh);
      const shown = (this.histOpen ? past : past.slice(-HISTORY_PEEK)).slice().reverse();
      for (const e of shown) {
        const r = el("div", "qi past");
        r.append(el("span", "qno", "&lt;-"), this.thumb(e.img, 8, 6));
        r.insertAdjacentHTML("beforeend", `<div class="qt"><div class="t">${esc(e.name ?? "")}</div><div class="a">${esc(e.sub ?? "")}</div></div><span class="d">${esc(ago(e.at))}</span>`);
        r.title = "Réécouter";
        r.onclick = () => {
          this.a.replay?.(e);
          this.show("play");
        };
        p.append(r);
      }
    }
    p.scrollTop = top;
  };

  /** Une ligne de la file : numéro, miniature, titre, durée ; au survol, ses trois actions. */
  P.queueRow = function (tr, entry, i, list) {
    const r = el("div", "qi up");
    r.append(el("span", "qno", pad2(i + 1)), this.thumb(tr.img, 8, 6));
    const tag = entry.suggested ? (entry.playlist ? `<span class="sg pl" title="Dans ta playlist « ${esc(entry.playlist)} »">+ ${esc(entry.playlist)}</span>` : `<span class="sg" title="Suggestion de l'aléatoire intelligent">~suggestion</span>`) : "";
    r.insertAdjacentHTML(
      "beforeend",
      `<div class="qt"><div class="t">${esc(tr.name)}</div><div class="a">${tag}${esc(tr.artists)}</div></div><span class="d">${fmt(tr.dur)}</span><span class="qa">${i > 0 ? '<button class="lt" data-a="next" title="Lire ensuite">^</button>' : ""}<button class="lt" data-a="pl" title="Ajouter à une playlist">+pl</button><button class="lt" data-a="rm" title="Retirer de la file">x</button></span>`,
    );
    r.title = `${tr.name} — ${tr.artists}`;
    r.onclick = (e) => {
      if (this.qNoClick) return;
      const a = e.target.closest?.("[data-a]")?.dataset.a;
      if (a === "next") return this.queueMove(r, i, 0, list);
      if (a === "rm") {
        r.classList.add("gone");
        setTimeout(() => this.a.queueRemove?.(i), 160);
        return;
      }
      if (a === "pl") return this.openPicker(tr, e.target.closest("[data-a]"));
      this.a.playQueueEntry(i);
    };
    r.onpointerdown = (e) => {
      if (e.button !== 0 || this.qDrag || e.target.closest?.("[data-a]")) return;
      const sy = e.clientY;
      const move = (ev) => {
        if (Math.abs(ev.clientY - sy) < DRAG_START_PX || !r.isConnected) return;
        stop();
        this.startQueueDrag(r, i, list, ev);
      };
      const stop = () => {
        removeEventListener("pointermove", move);
        removeEventListener("pointerup", stop);
        removeEventListener("pointercancel", stop);
      };
      addEventListener("pointermove", move);
      addEventListener("pointerup", stop);
      addEventListener("pointercancel", stop);
    };
    return r;
  };

  /** Déplace tout de suite la ligne à l'écran, puis demande le vrai déplacement à l'appli. */
  P.queueMove = function (row, from, to, list) {
    if (from === to) return;
    const rows = [...list.querySelectorAll(".qi.up")].filter((x) => x !== row);
    list.insertBefore(row, rows[to] ?? null);
    row.classList.add("moved");
    // refusé (pendant le DJ par exemple) : la liste reprend son ordre réel
    if (this.a.queueMove?.(from, to) === false) this.renderQueue();
  };

  P.startQueueDrag = function (row, from, list, ev0) {
    const pane = this.$("pQueue");
    const others = [...list.querySelectorAll(".qi.up")].filter((x) => x !== row);
    const mark = el("div", "qins");
    const d = (this.qDrag = { row, from, to: from, y: ev0.clientY });
    row.classList.add("drag");
    this.root.classList.add("qdragging");
    const place = () => {
      // place d'arrivée : nombre de lignes dont le milieu est au-dessus du pointeur
      let slot = 0;
      for (const o of others) {
        const b = o.getBoundingClientRect();
        if (d.y > b.top + b.height / 2) slot++;
      }
      d.to = slot;
      list.insertBefore(mark, others[slot] ?? null);
      mark.classList.toggle("same", slot === from);
    };
    const scroll = () => {
      if (this.qDrag !== d) return;
      const b = pane.getBoundingClientRect();
      const edge = 36;
      const v = d.y < b.top + edge ? -1 : d.y > b.bottom - edge ? 1 : 0;
      if (v) {
        pane.scrollTop += v * 7;
        place();
      }
      requestAnimationFrame(scroll);
    };
    const move = (ev) => {
      d.y = ev.clientY;
      place();
    };
    const end = (ev) => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      this.qDrag = null;
      this.root.classList.remove("qdragging");
      row.classList.remove("drag");
      mark.remove();
      // le clic qui suit le relâchement ne doit pas lancer le titre
      this.qNoClick = true;
      setTimeout(() => (this.qNoClick = false), 0);
      if (ev.type === "pointerup" && d.to !== from) this.queueMove(row, from, d.to, list);
      else if (this.qPending) this.renderQueue();
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
    place();
    requestAnimationFrame(scroll);
  };

  /** Spotify ne donne que les prochains titres : un bouton ouvre l'album / la playlist en entier. */
  P.queueMore = function () {
    const uri = this.a.contextUri?.();
    if (!uri) return null;
    const id = uri.split(":").pop();
    let label;
    let arg;
    if (uri.includes(":playlist:")) [label, arg] = ["voir toute la playlist", { type: "playlist", id }];
    else if (uri.includes(":album:")) [label, arg] = ["voir tout l'album", { type: "album", id }];
    else if (uri.endsWith(":collection")) [label, arg] = ["voir tous tes titres likés", { type: "liked", id: "me", name: "Titres likés" }];
    else if (uri.includes(":artist:")) [label, arg] = ["voir la page de l'artiste", { type: "artist", id }];
    else return null;
    const b = el("button", "qmore", `${label} -&gt;`);
    b.onclick = () => this.show("coll", arg);
    return b;
  };

  // ───────────────────────── ajouter à une playlist (sans liker) ─────────────────────────

  P.closePicker = function () {
    this.pickEl?.remove();
    this.pickEl = null;
    removeEventListener("pointerdown", this.pickOutside, true);
  };

  /** Petit panneau près du bouton cliqué : tes playlists, les plus utilisées d'abord. Reste ouvert pour en choisir plusieurs. */
  P.openPicker = function (track, anchor) {
    const api = this.a.playlists;
    const same = this.pickEl && this.pickUri === track?.uri;
    this.closePicker();
    if (same || !api || !track?.uri) return;
    const lists = api.editable?.() ?? [];
    const done = new Map(); // id → « ok » (ajouté) ou « déjà »
    const cur = api.current?.();
    if (cur) done.set(cur, "déjà");

    const box = el("div", "pick");
    box.innerHTML = `<div class="pkh"><span class="sh">// AJOUTER À UNE PLAYLIST</span><button class="lt" title="Fermer (Échap)">x</button></div><div class="pkt"><b>${esc(track.name ?? "")}</b>${track.artists ? `<span>${esc(track.artists)}</span>` : ""}</div>`;
    box.querySelector(".pkh button").onclick = () => this.closePicker();
    const listEl = el("div", "pkl");
    // ligne du bas : rappel au repos, sinon le résultat du dernier ajout (dans le panneau, pas par-dessus)
    const REST = "le titre n'est pas liké pour autant · échap ferme";
    const foot = el("div", "pkf", REST);
    let footT = 0;
    const say = (html, ms = 3200) => {
      clearTimeout(footT);
      foot.innerHTML = html;
      foot.classList.add("msg");
      footT = setTimeout(() => {
        foot.textContent = REST;
        foot.classList.remove("msg");
      }, ms);
    };
    let filter = null;
    const draw = () => {
      const q = (filter?.value ?? "").trim().toLowerCase();
      const shown = lists.filter((p) => !q || (p.name ?? "").toLowerCase().includes(q));
      listEl.replaceChildren(
        ...shown.map((p) => {
          const st = done.get(p.id);
          const r = el("button", `pkr${st ? " done" : ""}`);
          r.append(this.thumb(sp.pickImage(p.images, 64), 6, 4));
          const n = p.items?.total ?? p.tracks?.total;
          r.insertAdjacentHTML("beforeend", `<span class="kn">${esc(p.name ?? "")}</span><span class="kc">${n != null ? n : ""}</span><span class="ks">${st ? `[${st}]` : "[+]"}</span>`);
          r.title = st ? `Déjà dans « ${p.name} »` : `Ajouter à « ${p.name} »`;
          r.onclick = async () => {
            if (done.has(p.id) || r.classList.contains("busy")) return;
            r.classList.add("busy");
            r.querySelector(".ks").textContent = "[..]";
            try {
              const res = await api.add(track, p);
              done.set(p.id, res === "already" ? "déjà" : "ok");
              r.classList.add("done");
              r.querySelector(".ks").textContent = `[${done.get(p.id)}]`;
              say(res === "already" ? `<span class="dim">[=]</span> il était déjà dans « ${esc(p.name)} »` : `<span class="acc">[ok]</span> ajouté à « ${esc(p.name)} »`);
            } catch (e) {
              r.querySelector(".ks").textContent = "[+]";
              say(`<span class="hot">[err]</span> pas pu l'ajouter à « ${esc(p.name)} » : ${esc(String(e?.message ?? e))}`, 7000);
            } finally {
              r.classList.remove("busy");
            }
          };
          return r;
        }),
      );
      if (!shown.length) listEl.append(el("div", "none", lists.length ? "[0] aucune playlist ne correspond." : "[0] tu n'as pas encore de playlist à toi."));
    };
    if (lists.length > 6) {
      const lab = el("label", "filter", `<span>&gt;</span><input placeholder="filtrer tes playlists" spellcheck="false" autocomplete="off">`);
      filter = lab.querySelector("input");
      filter.oninput = draw;
      filter.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === "Escape") this.closePicker();
        else if (e.key === "Enter") listEl.querySelector(".pkr:not(.done)")?.click();
      };
      box.append(lab);
    }
    box.append(listEl, foot);
    draw();
    this.root.append(box);
    this.pickEl = box;
    this.pickUri = track.uri;

    // placement : au-dessus du bouton s'il y a la place, sinon dessous, sinon à sa gauche ; jamais hors de l'écran
    const a = anchor?.getBoundingClientRect?.() ?? { left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 2, bottom: innerHeight / 2 };
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const TOP = 50;
    let left = clamp(a.right - w, 10, innerWidth - w - 10);
    let topPx;
    const side = anchor?.closest?.(".side");
    if (side) {
      // ouvert depuis la file : à gauche du panneau, pour ne pas cacher la liste
      const sl = side.getBoundingClientRect().left;
      left = sl - w - 10 >= 10 ? sl - w - 10 : 10;
      topPx = clamp(a.top - 46, TOP, Math.max(TOP, innerHeight - h - 10));
    } else if (a.top - h - 8 >= TOP) topPx = a.top - h - 8;
    else if (a.bottom + 8 + h <= innerHeight - 10) topPx = a.bottom + 8;
    else {
      left = a.left - w - 12 >= 10 ? a.left - w - 12 : clamp(a.right + 12, 10, innerWidth - w - 10);
      topPx = clamp(a.top + a.height / 2 - h / 2, TOP, Math.max(TOP, innerHeight - h - 10));
    }
    box.style.left = `${left}px`;
    box.style.top = `${topPx}px`;
    box.classList.add("on");
    filter?.focus();

    this.pickOutside = (e) => {
      const path = e.composedPath();
      if (!path.includes(box) && !path.includes(anchor)) this.closePicker();
    };
    addEventListener("pointerdown", this.pickOutside, true);
  };

}
