# Opale

Un lecteur Spotify léger et joli pour Windows : interface en verre aux couleurs de la pochette,
paroles synchronisées, aléatoire intelligent, pages album / playlist / artiste, et le son de l'appli
Spotify officielle en haute qualité.

## Installer

Télécharge le dernier `Opale_x.y.z_x64-setup.exe` dans les [Releases](../../releases/latest) et lance-le.
Les mises à jour suivantes se font depuis l'appli (bulle « Mettre à jour » en haut à droite).

Il faut **Spotify Premium** et, pour la haute qualité, l'**appli Spotify** installée.
L'app Spotify utilisée est en mode développement : son propriétaire doit t'ajouter dans
*User Management* du [tableau de bord Spotify for Developers](https://developer.spotify.com/dashboard),
ou tu peux mettre ton propre Client ID dans « Réglages avancés » sur l'écran de connexion.

## Développement

Tauri 2 (Rust + HTML/CSS/JS sans framework).

```
npm install
npx tauri build
```
