# Third-party notices

The TyCHO browser runtime is bundled with esbuild into one file,
`tycho.js` (with `tycho.esm.js` beside it in the npm package `@beeson-group/tycho`).
In pytycho, we ship it as `pytycho/_static/tycho.js`, inlined into every
HTML page we create. The bundle contains the following third-party works,
each under its own license, reproduced in full below.

| Package | Version | License | Source |
|---|---|---|---|
| three.js | 0.187.0 | MIT | https://github.com/mrdoob/three.js |
| mp4-muxer | 5.2.2 | MIT | https://github.com/Vanilagy/mp4-muxer |

## three.js 0.187.0

Source: https://github.com/mrdoob/three.js/tree/r187

```text
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## mp4-muxer 5.2.2

Source: https://github.com/Vanilagy/mp4-muxer/tree/v5.2.2

```text
MIT License

Copyright (c) 2023 Vanilagy

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Maps of bodies

pytycho ships eleven maps in `pytycho/_maps/`, and a scene embeds a map only
for the bodies that are declared with it. We made each map from a work of
NASA, the Jet Propulsion Laboratory (JPL), the U.S. Geological Survey (USGS),
or the Planetary Data System (PDS), resized it to 2048 by 1024 pixels, or the
map of Mars to 8192 by 4096 pixels, and saved it as WebP. We tinted the gray
maps of Phobos, Europa, and Titan, filled the gaps of the maps of Jupiter,
Europa, and Saturn, and turned the maps of Europa, Saturn, Enceladus, and
Titan by 180 degrees of longitude, so that longitude 0 is at the center of
every map.

| Map | Source | Credit |
|---|---|---|
| `sun.webp` | SDO/HMI continuum images of 1, 10, and 19 May 2024, https://sdo.gsfc.nasa.gov/data/ | NASA/SDO and the HMI science team |
| `earth.webp` | Blue Marble Next Generation, July 2004, https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/july/world.topo.bathy.200407.3x21600x10800.jpg | NASA Earth Observatory |
| `moon.webp` | CGI Moon Kit, LROC WAC color, https://svs.gsfc.nasa.gov/4720 | NASA Scientific Visualization Studio, LRO/LROC, Arizona State University |
| `mars.webp` | Viking MDIM 2.1 color mosaic, https://astrogeology.usgs.gov/search/map/mars_viking_mdim21_clrmosaic_1km | NASA/JPL/USGS |
| `phobos.webp` | NASA 3D Resources, https://github.com/nasa/NASA-3D-Resources | NASA |
| `jupiter.webp` | PIA07782, https://science.nasa.gov/photojournal/cassinis-best-maps-of-jupiter-cylindrical-map | NASA/JPL/Space Science Institute |
| `europa.webp` | Voyager and Galileo SSI global mosaic, https://planetarymaps.usgs.gov/mosaic/Europa_Voyager_GalileoSSI_global_mosaic_500m.tif | NASA/JPL/USGS |
| `saturn.webp` | Cassini ISS global color map, Li et al. (2023), https://atmos.nmsu.edu/PDS/data/PDS4/co_iss_global-maps/ | NASA/JPL/Space Science Institute, PDS Atmospheres Node |
| `saturn-rings.webp` | Colors of PIA11142, https://science.nasa.gov/photojournal/a-full-sweep-of-saturns-rings, and opacity of the Voyager 2 PPS occultation of δ Scorpii, https://pds-rings.seti.org/holdings/volumes/VG_28xx/VG_2801/ | NASA/JPL/Space Science Institute, PDS Ring-Moon Systems Node |
| `enceladus.webp` | PIA18435, https://science.nasa.gov/photojournal/color-maps-of-enceladus-2014 | NASA/JPL-Caltech/Space Science Institute/Lunar and Planetary Institute |
| `titan.webp` | PIA22770, https://science.nasa.gov/photojournal/titan-mosaic-the-surface-under-the-haze | NASA/JPL-Caltech/University of Arizona |

NASA works are not protected by copyright in the United States, as stated at
https://www.nasa.gov/nasa-brand-center/images-and-media/. The same holds for
the works of the USGS, https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits,
and of the Scientific Visualization Studio, https://svs.gsfc.nasa.gov/help/.
JPL lets its images be used for any purpose with their credit, as stated at
https://www.jpl.nasa.gov/jpl-image-use-policy. The SDO data are used under
the rules at https://sdo.gsfc.nasa.gov/data/rules.php.
