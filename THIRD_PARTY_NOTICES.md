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
| CMU Serif | 0.7.0 | OFL-1.1 | https://ctan.org/pkg/cm-unicode |
| CMSY10 | 003.002 | OFL-1.1 | https://ctan.org/pkg/amsfonts |
| Scientific colour maps | 8.0.1 | MIT | https://doi.org/10.5281/zenodo.1243862 |
| Turbo | 2019 | Apache-2.0 | https://gist.github.com/mikhailov-work/ee72ba4191942acecc03fe6da94fc73f |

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

## CMU Serif 0.7.0

Source: https://ctan.org/pkg/cm-unicode

The symbols in the labels are set in Tycho Math, a modified version of the
roman and the italic of CMU Serif. Only the characters of the symbols are kept
in it, and the hinting is removed. The script letter ℒ is not in CMU Serif and is
taken from CMSY10, the symbols of Computer Modern in the AMSFonts, whose
copyright is stated below the one of CMU Serif.

```text
Copyright (C) Authors of original metafont fonts:
Donald Ervin Knuth (cm, concrete fonts)
1995, 1996, 1997 J"org Knappen, 1990, 1992 Norbert Schwarz (ec fonts)
1992-2006 A.Khodulev, O.Lapko, A.Berdnikov, V.Volovich (lh fonts)
1997-2005 Claudio Beccari (cb greek fonts)
2002 FUKUI Rei (tipa fonts)
2003-2005 Han The Thanh (Vietnamese fonts)
1996-2005 Walter Schmidt (cmbright fonts)

Copyright (C) 2003-2009, Andrey V. Panov (panov@canopus.iacp.dvo.ru),
with Reserved Font Family Name "Computer Modern Unicode fonts".

Copyright (c) 1997, 2009 American Mathematical Society <http://www.ams.org>,
with Reserved Font Name CMSY10.

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

## Scientific colour maps 8.0.1

Source: https://doi.org/10.5281/zenodo.1243862

The colormaps `acton` and `batlow` of the runtime are 16 colors of each map of
the same name.

```text
MIT License

Copyright (c) 2023, Fabio Crameri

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

## Turbo

Source: https://gist.github.com/mikhailov-work/ee72ba4191942acecc03fe6da94fc73f

The colormap `turbo` of the runtime is 10 colors of the map of the same name.
The text of its license is in the file [LICENSE](LICENSE).

```text
Copyright 2019 Google LLC.
SPDX-License-Identifier: Apache-2.0

Author: Anton Mikhailov
```

## Maps of bodies

pytycho ships 34 maps in `pytycho/_maps/`, and a scene embeds a map only
for the bodies that are declared with it. We made each map from a work of
NASA, the Jet Propulsion Laboratory (JPL), the U.S. Geological Survey (USGS),
the Planetary Data System (PDS), or the Outer Planet Atmospheres Legacy
program (OPAL) of the Hubble Space Telescope, and saved it as WebP. We resized
each map to 2048 by 1024 pixels, or the map of Mars to 4096 by 2048 pixels,
and kept the maps of Deimos, Miranda, Ariel, Umbriel, Titania, Oberon, Uranus,
and Neptune at the size of their sources. We also rendered a disk of 128 by
128 pixels from each map, in `pytycho/_maps/disks/`. The map of Mars of the
catalog release 2026.12 has 8192 by 4096 pixels and the same source.
We tinted the gray maps of Mercury, Phobos, Deimos, Ceres, Amalthea, Europa,
Callisto, Titan, Miranda, Ariel, Umbriel, Titania, Oberon, and Charon. We scaled
the brightness of the maps of Amalthea, Miranda, Ariel, and Umbriel toward the brightness of these
moons. We turned the maps of Amalthea, Europa, Saturn, Mimas, Enceladus,
Tethys, Dione, Rhea, Titan, Iapetus, Ceres, Ganymede, Callisto, and Pluto by
180 degrees of longitude, so that longitude 0 is at the center of every map.
We replaced the dark lines at the borders of the sources of Mimas, Tethys,
Dione, Rhea, Iapetus, Miranda, Ariel, and Umbriel, which are a few pixels
wide, with the pixels beside them. We joined the two halves of the map of
Venus, which is in simulated color. In its source, the gaps of the radar
mosaic were filled with altimetry of the Pioneer Venus Orbiter or with a
constant color.

We filled the gaps of the maps of Jupiter, Europa, and Saturn, and the parts
of the other maps that were not imaged, from the nearest imaged latitudes. A
part near a pole is filled with the mean color of the edge of the imaged
part, flat, with a soft edge. The filled parts are listed below.

- The parts of the Sun beyond about 75 degrees from its equator.
- Small parts near the poles of Mercury, Ceres, Io, Ganymede, and Callisto.
- The parts of Venus in the constant color of its source, i.e. north of
  about 82 degrees north and south of about 72 degrees south, and a dark gap
  near 65 degrees south.
- The southern hemisphere of Uranus, south of about 7 degrees south.
- The north of Neptune, north of a line between 30 and 45 degrees north.
- The south of Pluto and of Charon, south of about 30 degrees south.
- The north of Triton, north of a line between 0 and 45 degrees north.
- The north of Titania and of Oberon, north of a line between 5 and 40
  degrees south.
- The north of Miranda, north of a line between 5 and 30 degrees south.
- The north of Ariel, north of a line between 5 and 65 degrees south.
- The north of Umbriel, north of a line between 0 and 50 degrees south.

| Map | Source | Credit |
|---|---|---|
| `sun.webp` | SDO/HMI continuum images of 1, 10, and 19 May 2024, https://sdo.gsfc.nasa.gov/data/ | NASA/SDO and the HMI science team |
| `earth.webp` | Blue Marble Next Generation, July 2004, https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/july/world.topo.bathy.200407.3x21600x10800.jpg | NASA Earth Observatory |
| `moon.webp` | CGI Moon Kit, LROC WAC color, https://svs.gsfc.nasa.gov/4720 | NASA Scientific Visualization Studio, LRO/LROC, Arizona State University |
| `mars.webp` | Viking MDIM 2.1 color mosaic, https://astrogeology.usgs.gov/search/map/mars_viking_mdim21_clrmosaic_1km | NASA/JPL/USGS |
| `phobos.webp` | NASA 3D Resources, https://github.com/nasa/NASA-3D-Resources | NASA |
| `jupiter.webp` | PIA07782, https://science.nasa.gov/photojournal/cassinis-best-maps-of-jupiter-cylindrical-map | NASA/JPL/Space Science Institute |
| `amalthea.webp` | Stooke Small Bodies Maps V1.0, the file amalcyl.jpg, https://sbn.psi.edu/pds/resource/stookemaps.html, DOI 10.26033/a1dy-7451 | Philip Stooke, PDS Small Bodies Node, CC0 1.0 |
| `europa.webp` | Voyager and Galileo SSI global mosaic, https://planetarymaps.usgs.gov/mosaic/Europa_Voyager_GalileoSSI_global_mosaic_500m.tif | NASA/JPL/USGS |
| `saturn.webp` | Cassini ISS global color map, Li et al. (2023), https://atmos.nmsu.edu/PDS/data/PDS4/co_iss_global-maps/ | NASA/JPL/Space Science Institute, PDS Atmospheres Node |
| `saturn-rings.webp` | Colors of PIA11142, https://science.nasa.gov/photojournal/a-full-sweep-of-saturns-rings, and opacity of the Voyager 2 PPS occultation of δ Scorpii, https://pds-rings.seti.org/holdings/volumes/VG_28xx/VG_2801/ | NASA/JPL/Space Science Institute, PDS Ring-Moon Systems Node |
| `mimas.webp` | PIA18437, https://science.nasa.gov/photojournal/color-maps-of-mimas-2014/ | NASA/JPL-Caltech/Space Science Institute/Lunar and Planetary Institute |
| `enceladus.webp` | PIA18435, https://science.nasa.gov/photojournal/color-maps-of-enceladus-2014 | NASA/JPL-Caltech/Space Science Institute/Lunar and Planetary Institute |
| `tethys.webp` | PIA18439, https://science.nasa.gov/photojournal/color-maps-of-tethys-2014/ | NASA/JPL-Caltech/Space Science Institute/Lunar and Planetary Institute |
| `dione.webp` | PIA18434, https://science.nasa.gov/photojournal/color-maps-of-dione-2014/ | NASA/JPL-Caltech/Space Science Institute/Lunar and Planetary Institute |
| `rhea.webp` | PIA18438, https://science.nasa.gov/photojournal/color-maps-of-rhea-2014/ | NASA/JPL-Caltech/Space Science Institute/Lunar and Planetary Institute |
| `titan.webp` | PIA22770, https://science.nasa.gov/photojournal/titan-mosaic-the-surface-under-the-haze | NASA/JPL-Caltech/University of Arizona |
| `iapetus.webp` | PIA18436, https://science.nasa.gov/photojournal/color-maps-of-iapetus-2014/ | NASA/JPL-Caltech/Space Science Institute/Lunar and Planetary Institute |
| `mercury.webp` | PIA16298, https://science.nasa.gov/photojournal/a-world-view/ | NASA/Johns Hopkins University Applied Physics Laboratory/Carnegie Institution of Washington |
| `venus.webp` | PIA00256, https://science.nasa.gov/photojournal/venus-simple-cylindrical-map-of-surface-eastern-half/, and PIA00255, https://science.nasa.gov/photojournal/venus-simple-cylindrical-map-of-surface-western-half/ | NASA/JPL |
| `deimos.webp` | JPL Solar System Simulator map, https://maps.jpl.nasa.gov/tmaps/pix/mar2kuu2.jpg | NASA/JPL-Caltech |
| `ceres.webp` | Dawn FC global mosaic, https://planetarymaps.usgs.gov/mosaic/Ceres_Dawn_FC_DLR_global_20ppd_Oct2015.tif | NASA/JPL-Caltech/UCLA/MPS/DLR/IDA |
| `io.webp` | Galileo SSI and Voyager global color mosaic, https://planetarymaps.usgs.gov/mosaic/Io_GalileoSSI-Voyager_Global_Mosaic_ClrMerge_1km.tif | NASA/JPL/USGS |
| `ganymede.webp` | Voyager and Galileo SSI global color mosaic, https://planetarymaps.usgs.gov/mosaic/Ganymede_Voyager_GalileoSSI_Global_ClrMosaic_1435m.tif | NASA/JPL/USGS |
| `callisto.webp` | Voyager and Galileo SSI global mosaic, https://planetarymaps.usgs.gov/mosaic/Callisto_Voyager_GalileoSSI_global_mosaic_1km.tif | NASA/JPL/USGS |
| `uranus.webp` | OPAL global map of 2024, https://archive.stsci.edu/missions/hlsp/opal/cycle32/uranus/hlsp_opal_hst_wfc3-uvis_uranus-2024a_f657n-f547m-f467m_v1_globalmap.tif, DOI 10.17909/T9G593 | NASA, ESA, A.A. Simon, M.H. Wong, CC BY 4.0 |
| `miranda.webp` | JPL Solar System Simulator map, https://maps.jpl.nasa.gov/tmaps/pix/ura5vuu2.jpg | NASA/JPL-Caltech/USGS |
| `ariel.webp` | JPL Solar System Simulator map, https://maps.jpl.nasa.gov/tmaps/pix/ura1vuu2.jpg | NASA/JPL-Caltech/USGS |
| `umbriel.webp` | JPL Solar System Simulator map, https://maps.jpl.nasa.gov/tmaps/pix/ura2vuu2.jpg | NASA/JPL-Caltech/USGS |
| `titania.webp` | JPL Solar System Simulator map, https://maps.jpl.nasa.gov/tmaps/pix/ura3vuu2.jpg | NASA/JPL-Caltech/USGS |
| `oberon.webp` | JPL Solar System Simulator map, https://maps.jpl.nasa.gov/tmaps/pix/ura4vuu2.jpg | NASA/JPL-Caltech/USGS |
| `neptune.webp` | OPAL global map of 2025, https://archive.stsci.edu/missions/hlsp/opal/cycle32/neptune/hlsp_opal_hst_wfc3-uvis_neptune-2025b_f467m-f547m-f657n_v1_globalmap.tif, DOI 10.17909/T9G593 | NASA, ESA, A.A. Simon, M.H. Wong, CC BY 4.0 |
| `triton.webp` | PIA18668, https://science.nasa.gov/photojournal/map-of-triton/ | NASA/JPL-Caltech/Lunar & Planetary Institute |
| `pluto.webp` | PIA11707, https://science.nasa.gov/photojournal/pluto-color-map/ | NASA/JHUAPL/SwRI |
| `charon.webp` | PIA21860, the mosaic without topography, https://science.nasa.gov/photojournal/charons-surface-in-detail/ | NASA/JHUAPL/SwRI |

NASA works are not protected by copyright in the United States, as stated at
https://www.nasa.gov/nasa-brand-center/images-and-media/. The same applies to
the works of the USGS, https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits,
and of the Scientific Visualization Studio, https://svs.gsfc.nasa.gov/help/.
JPL lets its images be used for any purpose with their credit, as stated at
https://www.jpl.nasa.gov/jpl-image-use-policy. The SDO data are used under
the rules at https://sdo.gsfc.nasa.gov/data/rules.php. The OPAL maps of
Uranus and Neptune, and their disks of 128 by 128 pixels, are used under the
Creative Commons Attribution 4.0 International license,
https://creativecommons.org/licenses/by/4.0/, and we resampled them, joined
the columns at longitude -180 and 180, filled their unimaged parts, and
rendered the disks from them. The map of Amalthea
was released under the Creative Commons Zero v1.0 Universal dedication,
https://creativecommons.org/publicdomain/zero/1.0/, as stated at
https://sbn.psi.edu/pds/resource/doi/stookemaps_1.0.html.

The Photojournal pages of PIA16298, PIA11707, PIA21860, PIA18668, PIA18434,
PIA18436, PIA18437, PIA18438, and PIA18439 credit NASA together with the institutions named in the table and do not name a
copyright holder. NASA marks third-party works on its sites with the name of
their copyright holder, as stated at
https://www.nasa.gov/nasa-brand-center/images-and-media/, and JPL notes in the
caption when an image is owned by others, as stated at
https://www.jpl.nasa.gov/jpl-image-use-policy.

## Pictures of the landing page of tycho.talk

The landing page of tycho.talk, in `talk/app/web/landing/`, shows the Moon and
the Earth. We projected the maps in the table below onto a disk for
`luna.webp`, and onto the six faces of a cube for the other pictures. We saved
them as WebP. We computed the slopes of the ground from the maps of height. The
works of NASA are used as stated above. NOAA lets its model be used and
redistributed for free.

| Picture | Source | Credit |
| --- | --- | --- |
| `luna.webp`, `relief.webp` | CGI Moon Kit, LROC WAC color and LOLA height, https://svs.gsfc.nasa.gov/4720 | NASA Scientific Visualization Studio, LRO/LROC, LRO/LOLA, Arizona State University |
| `earth-day.webp` | Blue Marble Next Generation, July 2004, https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base/july/world.200407.3x5400x2700.jpg and https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/july/world.topo.bathy.200407.3x5400x2700.jpg | NASA Earth Observatory |
| `earth-relief.webp`, city lights | Black Marble 2016, https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144898/BlackMarble_2016_3km.jpg | NASA Earth Observatory, Suomi NPP VIIRS |
| `earth-relief.webp`, mountains and water | ETOPO1 1 Arc-Minute Global Relief Model, Amante and Eakins (2009), https://coastwatch.pfeg.noaa.gov/erddap/griddap/etopo180.html | NOAA National Geophysical Data Center |

## Bright stars

pytycho ships the 1630 stars of the Yale Bright Star Catalog, 5th Revised
Edition, by D. Hoffleit and W. H. Warren, Jr. (1991), with a visual magnitude
V of at most 5.0, in `pytycho/_stars.npy`. We read them from the file
`catalog` of catalog V/50 of the Centre de Données astronomiques de
Strasbourg (CDS), https://cdsarc.cds.unistra.fr/viz-bin/cat/V/50, and kept the
J2000 position, V, and the color index B-V of each star. We saved each
position as a unit vector in float32, and gave the 9 stars without a B-V the
B-V of the Sun, 0.6.

The catalog page of the High Energy Astrophysics Science Archive Research
Center (HEASARC), https://heasarc.gsfc.nasa.gov/W3Browse/star-catalog/bsc5p.html,
provides the catalog "solely for the purposes of scientific research" and
states that the HEASARC does not own its copyright. The same page states that
the 4th edition is copyright by Yale University Observatory, and that Yale
University Observatory or the authors may own the copyright of the 5th
edition.

## Logos of coding agents

The Claude logo is a trademark of Anthropic, the ChatGPT logo is a trademark
of OpenAI, the Cursor logo is a trademark of Anysphere, and the Antigravity
logo is a trademark of Google. We display them unchanged in tycho.talk, only to
show which coding agent edits a slide, and none of these companies endorses
tycho.talk. We copied the four files in `talk/theme/vendor/agent-icons/` from
`@lobehub/icons-static-svg` 1.107.0, https://github.com/lobehub/lobe-icons,
which is under the MIT license in the file `LICENSE-lobehub` of the same folder.
