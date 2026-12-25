# @beeson-group/tycho
The browser runtime of [TyCHO](https://github.com/beeson-group/tycho), with which astrodynamics trajectories are displayed as animated, interactive panels in the `<tycho-viewer>` element.
```sh
npm install @beeson-group/tycho
```
```js
import '@beeson-group/tycho'; // registers <tycho-viewer>
const [scene, data] = await Promise.all([fetch('scene.tys').then((r) => r.text()), fetch('data.tyd').then((r) => r.arrayBuffer())]);
await document.querySelector('tycho-viewer').load(scene, new Uint8Array(data));
```
License: Apache-2.0 AND MIT AND OFL-1.1, with the third-party notices in `THIRD_PARTY_NOTICES.md`.
