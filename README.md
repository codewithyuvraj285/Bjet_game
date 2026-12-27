# BJET — 3D Jet Fighter

A browser-based 3D jet combat game with single-player, two-player co-op and phone remote controls.

## Run locally
1. Extract this folder.
2. Open it with a local static server (ES modules do not run reliably from `file://`). For example: `python -m http.server 8000`
3. Visit `http://localhost:8000`. For phone pairing / two-player rooms, deploy over HTTPS (GitHub Pages works).

## Controls
- WASD / Arrow keys: steer; Space: gun; M: missile; F: flare
- Shift: boost; G: landing gear; C: camera; Q/E: barrel roll

## Fighter customization
Choose one of three existing airframes — VAJRA stealth, FALCON twin-tail, or RAPTOR delta — and select a paint color. In two-player mode each pilot selects their own design and color; the selected loadouts are exchanged over the room connection and rendered independently.

## Two-player QR invite
1. Host selects **2 Players** and presses **CREATE ROOM**.
2. The host shares the room QR code or room code.
3. The second player scans the QR code; the game opens and joins the room automatically. The second player can still change their jet and paint color before launch.
4. Host presses **LAUNCH**.

Both players need internet access and the site must be served over HTTPS for remote devices. PeerJS is loaded from jsDelivr.

## Phone remote
Use **Connect phone** to display the separate phone-control QR code. Scan it on a phone to open `remote.html`.

## Graphics architecture
The project already contains a custom WebGL2 renderer, procedural terrain chunks, instanced environment geometry, volumetric effects and custom-built jet meshes. This update preserves that renderer instead of introducing a second Three.js scene graph that would duplicate rendering and risk breaking the existing game.

## Files
- `index.html` — game shell, lightweight vector branding and favicon
- `src/main.js` — menus, room networking, loadouts, game loop
- `src/render.js`, `src/gfx/` — WebGL2 rendering pipeline
- `src/models.js` — fighter and weapon geometry
- `src/world.js`, `src/scatter.js` — procedural terrain and environment
- `remote.html`, `src/remote.js` — phone remote

## 2 Players (split screen)
Menu mein **2 Players** dabao. Dono players apna QR scan karein, phone par jet aur colour chunein aur **READY** dabayein. Dono ready hote hi takeoff. Zyada score wala jeetta hai.
Keyboard: P1 = WASD, Space, E, F, Shift · P2 = Arrows, Enter, /, ., R-Shift. Alag PC se khelna ho to **Online room**.
