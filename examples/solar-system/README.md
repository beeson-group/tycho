# The solar system

The planets, Ceres, comet Halley, thirteen moons, and five spacecraft from 1972 to 2062, as one TyCHO page.

## Input

`ephemeris.tyd` is not in the repository. It is attached to the GitHub Release of each version after 0.5.0, together with `solar-system.html` and its poster `solar-system.png`, and is downloaded next to `fetch.py`:

```sh
gh release download vX.Y.Z --repo beeson-group/tycho --pattern ephemeris.tyd --dir examples/solar-system
```

or from `https://github.com/beeson-group/tycho/releases/download/vX.Y.Z/ephemeris.tyd`, with the version of the checkout in place of X.Y.Z. For a release, `INPUT_SHA256` in `build.py` is set to the hash of the attached file, so that the page is built only from it.

The same file is written from the Horizons API of JPL by [`fetch.py`](fetch.py), with one request at a time and a pause of one second between requests:

```sh
uv run python examples/solar-system/fetch.py
```

The answers of Horizons are kept in `data/horizons/`, and a second run does not download them again. The script imports only NumPy, pytycho, and the standard library. When Python cannot verify the certificate of Horizons, set `SSL_CERT_FILE` to a file of trusted root certificates. On macOS, such a file is written by `security find-certificate -a -p /System/Library/Keychains/SystemRootCertificates.keychain > roots.pem`.

The file is a TyCHO data container. For each body, it holds the float64 arrays `<body>/time`, in days from J2000 in TDB, and `<body>/positions`, in km, in the ecliptic frame of J2000. The planets, Ceres, Halley, and the spacecraft are centered on the Sun, and each moon on its planet. The meta of the container holds, per body, the Horizons target, the center, the step, the span, and the sample count. For each spacecraft, the meta also holds its planetary flybys, near which the step is one hour. Where the Horizons ephemeris of a spacecraft ends before 2062, the meta holds the time from which its positions are continued as a Kepler orbit about the Sun. For each moon, the meta holds the mean motion, in rad/day, and the unit normal of its mean orbit plane. For each flyby, the file also holds `<spacecraft>-at-<planet>/time` and `<spacecraft>-at-<planet>/positions`, the positions of the spacecraft about the center of the planet, from its entry into the sphere of influence of the planet to its exit. Their step is at most one hour, and short enough that a straight line between two samples stays within 0.5 percent of the closest distance. The radius of the sphere of influence is a (m/M)^(2/5), with the semimajor axis a of the planet from the table of approximate orbits of JPL (Standish), and the masses m of the planet system and M of the Sun from the GM of the planetary ephemeris DE440 of JPL.

## Page

[`build.py`](build.py) writes `solar-system.html` from `ephemeris.tyd`:

```sh
uv run python examples/solar-system/build.py
```

With `--show jupiter`, the page is opened on the view of Jupiter, and likewise for each planet, Pluto, and each moon. The view that the page is opened on shows every body at first, also the other planets. Only NumPy, pytycho, and the standard library are imported by `build.py`.

The page is opened on the whole system, seen from the ecliptic of J2000. The row of round buttons holds one button for the Sun and one for each planet and Pluto. A button is lit while its body is drawn. A hold of a button hides its body, and a second hold shows it again. A ring fills around the button while it is held. Each view keeps the bodies that were shown in it when it was left. A press of a button, or Enter, flies the camera in 2.5 seconds to the planet, in a frame that is centered on it and that does not rotate, with its moons and the five libration points of each moon. The camera of each planet view is placed so that, on 1972-01-01, the Sun is behind it and 35 degrees to one side, and the planet is seen on its day side. The camera looks from the north of the orbit of the planet, unless the plane of the moons, the ring plane of Saturn, or the equator of Mercury and Venus would then be seen less than 15 degrees from edge-on. It then looks from the side where this plane is seen most open, which is the south for Saturn and Neptune. The path of the planet about the Sun over the last 0.3 revolutions is drawn through the center of the planet. A grid lies in the plane of the orbit of the planet about the Sun on J2000, so that the tilt of the orbits of the moons and of the equator can be read against this plane. A spacecraft that flies by the planet is shown in its view with its path about the planet, from the time it enters the sphere of influence of the planet until it leaves it, and its path is hidden once it leaves. At the first zoom of the view, the spacecraft comes into the panel only near its closest approach. The Sun is drawn at its true size in each planet view, and it comes into the panel when the view is zoomed out. A planet view is opened with the other planets and Pluto hidden, and a hold of the button of one of them shows its dot, its label, and its path about the Sun over the last 0.3 revolutions. The planet of the view is always drawn, and a hold of its button does nothing. In this view, the clock is slowed so that the innermost moon goes around once in four seconds or the planet turns once in a second, whichever is slower, at the speed 1×. Mercury and Venus have no moons, and their clock is slowed so that each planet turns once in about twelve seconds.

The view of a planet adds a second row of buttons, one for each of its moons. A moon view is centered on the moon, in a frame that does not rotate, and shows the moon, its planet, and the Sun at their true sizes, with the five libration points of the moon and its planet and their labels. Most of the libration points come into the panel only when the view is zoomed out. A moon view is opened with the other moons of its planet and the other planets hidden, and a hold of the button of one of them shows it. The moon of the view is always drawn. A grid lies in the plane of the orbit of the moon about its planet on J2000. The globe of the moon takes a third of the height of a panel twice as wide as it is high, and the clock is slowed so that the moon turns once in twelve seconds. The camera is placed as in the planet views, with the Sun behind it on 1972-01-01, 30 degrees above the plane of the grid. It looks from below the plane instead when the day side of the moon would not be seen from above, as for Phobos, Deimos, Enceladus, Titan, and Charon.

The spheres are lit by the Sun, and their night sides are dim. The date is shown in TDB, to the minute. The playback control plays, pauses, and moves the clock. The step control jumps to the launches of the five spacecraft, to their flybys, and to the two perihelia of Halley's comet.

Each moon is stored with 3 to 16 samples per revolution in a frame that follows its orbit plane and turns at its mean rate, and its position is interpolated linearly between samples in this frame. These positions were compared with Horizons at 240 steps per revolution, in windows at the start, the middle, and the end of the span. The largest error, as seen from the planet, is 0.17 degrees, for the Moon.

The poles and the prime meridians of the Sun, the planets, Pluto, and the moons are the constant terms of the rotation model of the IAU Working Group on Cartographic Coordinates and Rotational Elements, in its report of 2015 (Archinal et al., Celestial Mechanics and Dynamical Astronomy 130, 22, 2018). The periodic terms of the model are not used, except for Mars and Triton. The model of Mars keeps 1.6 degrees of its pole and 0.6 degrees of its prime meridian in terms with a period of about 71,000 years, which are held at their values on 2017-01-01, the middle of the span. The pole of Triton is held at its value with the periodic terms on the same day, and its prime meridian turns at the rate that matches the periodic terms at the two ends of the span. This held pole is at most 9.3 degrees from the pole of the IAU model. The poles of the Moon and of Deimos have periodic terms of a few degrees with periods of 19 and 55 years, shorter than the span. Hence their constant terms are kept, which are at most 1.6 and 1.8 degrees from the poles of the IAU model.
