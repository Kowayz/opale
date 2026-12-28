// Accès à Deezer (radios d'artistes, artistes proches, playlists publiques, genres), au rythme qu'il accepte :
// 50 demandes par tranche de 5 secondes. Au-delà il refuse, et les recommandations se faisaient alors avec
// la moitié des informations. Ici on attend son tour, et un refus est retenté une fois.

const { invoke } = window.__TAURI__.core;
const SPAN = 5000;
const MAX = 42;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let sent = [];

/** Attend son tour. `low` : travail de fond (les caps…), il laisse la moitié de la place à ce que tu attends. */
async function turn(low) {
  for (;;) {
    const t = performance.now();
    sent = sent.filter((x) => t - x < SPAN);
    if (sent.length < (low ? MAX / 2 : MAX)) return void sent.push(t);
    await wait(low ? 700 : SPAN - (t - sent[0]) + 20);
  }
}

export async function deezer(path, low = false, again = true) {
  await turn(low);
  const j = JSON.parse(await invoke("deezer", { path }));
  if (!j?.error) return j;
  if (j.error.code === 4 && again) {
    await wait(1600); // trop de demandes d'un coup (une autre partie d'Opale en envoie aussi)
    return deezer(path, low, false);
  }
  throw new Error(j.error.message || "Deezer indisponible");
}
