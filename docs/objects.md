# Objects

An object is one astrodynamics result, e.g. a system, an equilibrium point, a periodic orbit, a family of periodic orbits, a trajectory, a transfer, or a low-thrust transfer.
It is made of a kind and a recipe, i.e. what is needed to compute it again.
Its identifier is computed from the kind and the recipe alone, hence two people who compute the same orbit get the same identifier.
Objects are exchanged between scripts and pages as `.tyo` files and as links, and their arrays are kept in a [data container](format.md#the-data-container), `.tyd`.

The name of the broken rule is written at the start of each error, e.g. `object-kind: ...`.
Each rule is defined in a bullet that opens with its name in backticks.
pytycho and the runtime are tested with the same vectors, which are kept in `spec/objects/vectors.json`.

## An object

The periodic orbit below is the first member of the Earth–Moon L1 northern halo family of JPL.

```json
{
  "kind": "periodic-orbit",
  "recipe": {
    "model": "cr3bp/1",
    "mass_ratio": 0.01215058560962404,
    "state": [-0.4145618480314011, 2.772689506889051e-23, 0.9075312043329507, -1.1555581216266303e-12, 1.4076145460136695, 3.997993612440678e-13],
    "period": 3.123314392276159
  },
  "parameters": { "jacobi": 0.195162730858155, "stability": 243.405726813375 },
  "source": { "name": "JPL" }
}
```

An object is a JSON object with the keys below, of which only `kind` and `recipe` are required.

| Key | Value |
|---|---|
| `kind` | The kind of the object, e.g. `"periodic-orbit"` |
| `recipe` | What is needed to compute the object again, the only part from which the identifier is computed |
| `parameters` | The numbers reported with the object, e.g. the Jacobi constant and the stability index, each a number or an array reference |
| `source` | Where the object comes from, e.g. `{"name": "JPL"}`, as an object of any keys, whose values are strings, finite numbers, booleans, `null`, lists, and objects |
| `system` | The names of the primary and the secondary, their NAIF ID codes, and the units of length and time |
| `samples` | References to sampled arrays by name, e.g. to the positions of an orbit along one period |

The block `system` takes the keys `primary` and `secondary`, which are names, `primary_naif` and `secondary_naif`, which are integers, and `length_km` and `time_s`, which are positive numbers.
Each key is optional.
The unit of length is given in km, and the unit of time in s.

## Frozen recipes

The recipes of the kinds `system`, `equilibrium-point`, `periodic-orbit`, `family`, `trajectory`, `transfer`, and `low-thrust-transfer` are frozen for the models below.
An object of any other kind is refused until the recipe of its kind is frozen.
Every recipe holds its model and the parameters of its model inline.

| Kind | Recipe |
|---|---|
| `system` | `model`, `mass_ratio`, and optionally `primary` and `secondary` |
| `equilibrium-point` | `model`, `mass_ratio`, and `point` |
| `periodic-orbit` | `model`, the parameters of the model, `state`, `period`, and `epoch` in a forced model |
| `family` | `model`, the parameters of the model, `state`, `period`, and `epoch` in a forced model, with the values of every member in array references |
| `trajectory` | `model`, the parameters of the model, `state`, `duration`, and `epoch` in a forced model |
| `transfer` | `model`, the parameters of the model, `departure`, `arrival`, `burns`, `time_of_flight` |
| `low-thrust-transfer` | `model`, the parameters of the model, `departure`, `arrival`, `thrust_acceleration`, `exhaust_velocity`, `thrust`, `time_of_flight` |

### Models

A model is named by its equations and a version, e.g. `cr3bp/1`.
A reader refuses a model it does not know, hence a model of other equations or of other parameters is given a new name or a new version.
The models below are frozen, with their parameters.

| Model | Equations | Parameters | Forced |
|---|---|---|---|
| `cr3bp/1` | The circular restricted three-body problem (CR3BP) | `mass_ratio` | No |
| `cr3bp/2` | The CR3BP with the secondary parameter σ | `mass_ratio`, `secondary_parameter` | No |
| `s2bp/1` | The two-body problem about the primary (S2BP) | `mass_ratio` | No |
| `er3bp/1` | The elliptic restricted three-body problem (ER3BP) | `mass_ratio`, `eccentricity` | Yes |
| `bcr4bp/1` | The bicircular restricted four-body problem (BCR4BP) | `mass_ratio`, `sun_parameter`, `sun_mass`, `sun_distance`, `initial_sun_angle` | Yes |
| `hr4bp/1` | The Hill restricted four-body problem (HR4BP) | `mass_ratio`, `hill_parameter` | Yes |
| `ephemeris/1` | The ephemeris model on the SPICE kernels of the Solar system page | `kernels`, `frame`, `center`, `bodies` | Yes |

The model `cr3bp/1` is the circular restricted three-body problem in the rotating frame, with its origin at the barycenter.
The primary and the secondary are placed on the x axis at `-mass_ratio` and `1 - mass_ratio`, respectively.
The z axis points along the orbital angular momentum of the primary and the secondary.
A state is `[x, y, z, vx, vy, vz]` in normalized units of length and velocity, and a period is given in normalized units of time.
The mass ratio is a number in (0, 0.5].
Every other model takes the mass ratio, the frame, and the units of `cr3bp/1` unless its entry below says otherwise.

- `cr3bp/2`. The gravity of the secondary is scaled by the secondary parameter σ, a number in [0, 1].
  At σ = 1, the model is `cr3bp/1`, and at σ = 0, it is the two-body problem about the primary, with the gravitational parameter 1 - `mass_ratio`.
  An object of `cr3bp/1` keeps its model and its identifier, and an object at σ = 1 may be written in either model, with two identifiers.
- `s2bp/1`. The two-body problem about the primary, with the gravitational parameter 1 - `mass_ratio` in normalized units.
  Its frame is inertial, with its origin at the primary and its axes along those of the rotating frame at time 0.
- `er3bp/1`. The eccentricity of the orbit of the secondary about the primary is a number in [0, 1).
  The independent variable is the true anomaly of the secondary, in rad.
  The frame rotates and pulsates with the primary and the secondary, and a length is given in units of their distance.
- `bcr4bp/1`. The Sun moves on a circle about the barycenter of the primary and the secondary, in the plane of their orbit.
  Both terms of the Sun are multiplied by the Sun parameter ε, `sun_parameter`, a number in [0, 1], hence the model is `cr3bp/1` at ε = 0.
  The mass of the Sun, `sun_mass`, is a positive number in units of the mass of the primary and the secondary together.
  The distance of the Sun from their barycenter, `sun_distance`, is a positive number in normalized units of length.
  The angle of the Sun from the x axis at time 0, `initial_sun_angle`, is given in rad.
- `hr4bp/1`. The primary and the secondary move on Hill's variation orbit about their barycenter under the Sun.
  The Hill parameter, `hill_parameter`, is a number of at least 0, and the model is `cr3bp/1` at 0.
- `ephemeris/1`. The model of an [ephemeris trajectory](#ephemeris-trajectories), and of no other kind.
  It does not take a mass ratio, and its frame and its units are those of SPICE.
  The `kernels` are the SHA-256 of `examples/solar-system/kernels.json`, the list of the SPICE kernels of the Solar system page, as 64 lowercase hexadecimal digits.
  The `frame` is `"ECLIPJ2000"`, the frame of the Solar system page.
  The `center` is the NAIF ID code of the body at the origin.
  The `bodies` are the NAIF ID codes of every body whose gravity is felt, in increasing order, and the center is one of them.
  The independent variable is the time in seconds of TDB past J2000, i.e. the ephemeris time of SPICE.
  A state is `[x, y, z, vx, vy, vz]` in km and km/s, in the frame and about the center of the recipe.

The equations of a forced model depend on the independent variable, i.e. on the time or on the true anomaly.
In a forced model, the epoch is the value of the independent variable at which a state is given.
In a model that is not forced, a state is given at time 0, and a recipe does not hold an epoch.

### Systems

A system is given with the model `cr3bp/1` alone.
The `primary` and the `secondary` of a system are the NAIF ID codes of its bodies, i.e. the integers by which bodies are identified in SPICE, e.g. 399 for the Earth and 301 for the Moon.
Hence two systems of the same mass ratio but of other bodies have two identifiers.
Both keys are given, or neither is.
A system without them is given by its mass ratio alone, e.g. `496d4szddkmqk17aabv0krv3k9yb7wms` is the identifier of the system of the Earth–Moon mass ratio without its bodies.

### Equilibrium points

An equilibrium point is given with the model `cr3bp/1` alone.
Its `point` is the number of a libration point, an integer from 1 to 5 for L1 to L5.
L1 lies between the primary and the secondary, L2 beyond the secondary, and L3 beyond the primary, all on the x axis.
L4 lies at a positive y and L5 at a negative y, each at the third vertex of an equilateral triangle with the primary and the secondary.
The position of the point is computed again from the mass ratio, hence the recipe does not hold it.

```json
{
  "kind": "equilibrium-point",
  "recipe": { "model": "cr3bp/1", "mass_ratio": 0.01215058560962404, "point": 1 },
  "system": { "primary": "Earth", "secondary": "Moon", "primary_naif": 399, "secondary_naif": 301 }
}
```

Its identifier is `a3bp22x1k6mxgbea80czwhwcv4r8td6k`.

### Periodic orbits and families

The state of a periodic orbit is a list of 6 numbers, and its period is a positive number.
Its epoch, in a forced model, is a number.
The state of a family is a reference to an array of `float64` of shape `[n, 6]`, with one row per member.
Its period, and its epoch in a forced model, are references to arrays of `float64` of shape `[n]`.

### Trajectories

A trajectory is the path from an initial state over a duration, as a propagator computes it again.
Its `state` is the initial state, a list of 6 numbers, and its `duration` is a nonzero number in units of the independent variable, negative for a propagation backward in time.
Its `epoch`, in a forced model, is the value of the independent variable at the initial state.
The integrator and its tolerance are not part of the recipe, and they may be given in the block `source`.
The states along the trajectory may be given in `samples`, e.g. as `time` of shape `[n]` and `state` of shape `[n, 6]`.

```json
{
  "kind": "trajectory",
  "recipe": {
    "model": "cr3bp/1",
    "mass_ratio": 0.01215058560962404,
    "state": [0.84, 0, 0, -0.08, 0.2, 0],
    "duration": 25
  },
  "source": { "name": "TyCHO propagator", "integrator": "RK54", "tolerance": 1e-12 }
}
```

Its identifier is `g9y7hp1sjf37yh7m396f4t1j5mkkwr4x`.

### Ephemeris trajectories

An ephemeris trajectory is a trajectory of the model `ephemeris/1`, propagated from a periodic orbit or a trajectory of the CR3BP.
Its `epoch` is the start date, its `state` is the state at the epoch, and its `duration` is the time of the propagation, in s.
Its `center` is the primary of the pair of bodies of the object that was propagated.
Its samples are required.
They are `time`, of shape `[n]`, and `state`, of shape `[n, 6]`, both `float64`, with n of at least 2.
The times are given in seconds of TDB past J2000, and they increase strictly.
The sample at the epoch is the first of a forward ephemeris trajectory and the last of a backward one, whose duration is negative.
The straight line between two neighboring samples stays within 100 m of the propagated path.
An ephemeris trajectory that meets the surface of a body ends there, and the NAIF ID code of this body is given in the block `source` as `ended_at`.
The block `source` also gives the identifier of the object that was propagated as `from`, and the name and the version of the propagator.
The block `system` is the one of the object that was propagated.

### Transfers

A transfer is the path from a departure orbit to an arrival orbit with impulsive burns.
Its `departure` and its `arrival` are its boundary conditions, held by value as `{"kind": ..., "recipe": ...}`, with no other key.
Each is a periodic orbit of the model of the transfer, with the same values of its parameters.
Hence a transfer is never without its boundary conditions, and its identifier changes when one of them changes.
The clock of a transfer is the one at which the departure orbit is at its state, i.e. at its epoch in a forced model and at time 0 otherwise.

Its `burns` are a nonempty list of `{"time": number, "dv": [dvx, dvy, dvz]}`, in the order of their times, each later than the one before.
The time of a burn is a value of the independent variable on the clock of the transfer.
Its `dv` is the change of velocity, in normalized units of velocity, in the frame of the model.
The `time_of_flight` is a positive number, from the first burn to the arrival on the arrival orbit, and the burns span at most the time of flight.
The arcs between the burns are computed again from the departure orbit and the burns, hence the recipe does not hold them.
Their states may be given in `samples`, as for a trajectory, and the total Δv in `parameters`.

The transfer below is the Hohmann transfer of the two-body problem about the Earth from a circular orbit of radius 0.5 to a circular orbit of radius 0.8, in the units of the Earth–Moon system.

```json
{
  "kind": "transfer",
  "recipe": {
    "model": "s2bp/1",
    "mass_ratio": 0.01215058560962404,
    "departure": {
      "kind": "periodic-orbit",
      "recipe": {
        "model": "s2bp/1",
        "mass_ratio": 0.01215058560962404,
        "state": [0.5, 0.0, 0.0, 0.0, 1.405595542387906, 0.0],
        "period": 2.2350616225295337
      }
    },
    "arrival": {
      "kind": "periodic-orbit",
      "recipe": {
        "model": "s2bp/1",
        "mass_ratio": 0.01215058560962404,
        "state": [0.8, 0.0, 0.0, 0.0, 1.111220845731383, 0.0],
        "period": 4.523446680335895
      }
    },
    "burns": [
      {
        "time": 0.0,
        "dv": [0.0, 0.15377270396385168, 0.0]
      },
      {
        "time": 1.6564355181337471,
        "dv": [0.0, -0.13661569176153432, 0.0]
      }
    ],
    "time_of_flight": 1.6564355181337471
  },
  "parameters": {
    "total_dv": 0.290388395725386
  },
  "source": {
    "name": "Hohmann"
  }
}
```

Its identifier is `fygmb1dh8xsr67z3m4jejdmm0g58cv70`.

### Low-thrust transfers

A low-thrust transfer is the path from a departure orbit to an arrival orbit under the thrust of one engine.
Its `departure`, its `arrival`, and its clock are those of [a transfer](#transfers).

Its `thrust_acceleration` is the acceleration that the full thrust of the engine gives the spacecraft at the mass it has on the departure orbit.
It is a positive number, in normalized units of acceleration.
Its `exhaust_velocity` is the effective exhaust velocity of the engine, a positive number in normalized units of velocity.
The mass of the spacecraft is counted in units of its mass on the departure orbit, hence the recipe holds no mass.
At the throttle `u` and the mass `m`, the engine accelerates the spacecraft by `thrust_acceleration * u / m`, and the mass falls at the rate `thrust_acceleration * u / exhaust_velocity`.

Its `thrust` is a nonempty list of settings `{"time": number, "throttle": number, "direction": [x, y, z]}`, in the order of their times, each later than the one before.
The time of a setting is a value of the independent variable on the clock of the transfer.
A setting holds from its time to the time of the next setting, and the last setting holds to the arrival.
Before the first setting, the spacecraft coasts on the departure orbit.
The `throttle` is the share of the full thrust, from 0 to 1, and the `direction` is the direction of the thrust in the frame of the model.
Both are constant while the setting holds.
The direction need not have unit length.
It is not zero in a setting that thrusts, and it is not read in a setting with a throttle of 0, which is a coast.
The `time_of_flight` is a positive number, from the first setting to the arrival on the arrival orbit, and the settings span at most the time of flight.
The path is computed again from the departure orbit, the engine, and the settings, hence the recipe does not hold it.
Its states may be given in `samples`, as for a trajectory, and the total Δv and the final mass in `parameters`.

The low-thrust transfer below leaves a circular orbit of radius 0.5 about the Earth, in the units of the Earth–Moon system.
It holds the full thrust for six settings of 0.2 each, along the velocity at the start of each setting, and then coasts for 0.3 to its arrival orbit.

```json
{
  "kind": "low-thrust-transfer",
  "recipe": {
    "model": "s2bp/1",
    "mass_ratio": 0.01215058560962404,
    "departure": {
      "kind": "periodic-orbit",
      "recipe": {
        "model": "s2bp/1",
        "mass_ratio": 0.01215058560962404,
        "state": [
          0.5,
          0.0,
          0.0,
          0.0,
          1.405595542387906,
          0.0
        ],
        "period": 2.2350616225295337
      }
    },
    "arrival": {
      "kind": "periodic-orbit",
      "recipe": {
        "model": "s2bp/1",
        "mass_ratio": 0.01215058560962404,
        "state": [
          -1.0123798035614877,
          0.020827483837126477,
          0.0,
          -0.5760657822217374,
          -0.9206311705285789,
          0.0
        ],
        "period": 9.155605852238486
      }
    },
    "thrust_acceleration": 0.36,
    "exhaust_velocity": 9.6,
    "thrust": [
      {
        "time": 0.0,
        "throttle": 1.0,
        "direction": [
          0.0,
          1.0,
          0.0
        ]
      },
      {
        "time": 0.2,
        "throttle": 1.0,
        "direction": [
          -0.5090773978809261,
          0.8607207462160914,
          0.0
        ]
      },
      {
        "time": 0.4,
        "throttle": 1.0,
        "direction": [
          -0.8568665634362967,
          0.5155382550935197,
          0.0
        ]
      },
      {
        "time": 0.6000000000000001,
        "throttle": 1.0,
        "direction": [
          -0.9941521446867488,
          0.10798848649155779,
          0.0
        ]
      },
      {
        "time": 0.8,
        "throttle": 1.0,
        "direction": [
          -0.9690780607841205,
          -0.24675435580124686,
          0.0
        ]
      },
      {
        "time": 1.0,
        "throttle": 1.0,
        "direction": [
          -0.8615178539773888,
          -0.5077272764764513,
          0.0
        ]
      },
      {
        "time": 1.2000000000000002,
        "throttle": 0.0,
        "direction": [
          0.0,
          0.0,
          0.0
        ]
      }
    ],
    "time_of_flight": 1.5
  },
  "parameters": {
    "total_dv": 0.44202180967673427,
    "final_mass": 0.95499999999371
  },
  "source": {
    "name": "Tangential thrust"
  }
}
```

Its identifier is `asj095nfe7e204d4m2ckhag0m43eh5qj`.

## Array references

An array reference is `{"sha256": string, "dtype": string, "shape": [int, ...]}`.
The SHA-256 is taken of the bytes of the array as a data container stores them, i.e. little endian and in C order, and written as 64 lowercase hexadecimal digits.
The dtype is one of those of rule `array-dtype` of the [scene format](format.md#the-data-container).
The array is stored in a data container with its SHA-256 as its name.

The values of an array of a floating dtype are written as the numbers of a recipe are, before the bytes are hashed and stored.
Each -0 is written as +0, hence an array with -0 and the same array with +0 have one reference.
NaN and the infinities are refused with rule `object-array`.
The values of an integer array are kept as they are.
The array is stored with the values of its reference, e.g. as `array + 0.0` in NumPy, so that the SHA-256 of the stored bytes is the SHA-256 of its reference.

## The identifier

The identifier of an object is computed from the canonical bytes of its kind and its recipe in five steps.

1. Every key but `kind` and `recipe` is left out.
2. Each number is written as a string of `=` followed by the 16 lowercase hexadecimal digits of its binary64 bits, big endian, after -0 is replaced by +0.
3. The keys of each JSON object are sorted by their bytes, the arrays are kept in their order, and the JSON text is written without whitespace.
4. The SHA-256 is taken of the ASCII bytes of this text.
5. Its first 20 bytes, i.e. 160 bits, are written as 32 characters of the lowercase Crockford base32 alphabet `0123456789abcdefghjkmnpqrstvwxyz`, 5 bits each, the most significant first.

The canonical bytes of the Earth–Moon system are given below, and its identifier is `crwfj8z31617c89kf0nbg8x2m2a0fstj`.

```
{"kind":"system","recipe":{"mass_ratio":"=3f88e267fe908e12","model":"cr3bp/1","primary":"=4078f00000000000","secondary":"=4072d00000000000"}}
```

The integer 1 and the number 1.0 are written alike, since both have the same binary64 bits.
A kind and a recipe have canonical bytes and an identifier also when the kind is not frozen.

- `object-canonical`. A kind and a recipe are refused when they cannot be written as canonical bytes.
  A boolean, `null`, a NaN, and an infinity are refused, and so is a number whose magnitude is above 2^53 - 1.
  A key or a string is refused when it begins with `=`, or when one of its characters is `"`, `\`, or outside the printable ASCII range from U+0020 to U+007E.
  An escape is thus never written in canonical bytes.
  A kind and a recipe are also refused when their arrays and objects would nest deeper than the limit of rule `object-json` in a file.
  In the runtime, an array with a hole or an `undefined` entry is refused, and so is an object that is not a plain object, e.g. a typed array, a `Map`, or a `Date`.
  In pytycho, an ndarray is refused, hence a state is given as a list in both.

## The .tyo file

A `.tyo` file is the UTF-8 JSON text `{"format": "tycho-objects", "version": "1.0", "objects": [...]}`, in which the objects are listed in any order.
The numbers of the file are written as JSON numbers.
Each is read as a binary64, rounded to nearest with ties to even.

- `object-json`. A file is refused when it is not UTF-8 JSON, when it begins with a byte order mark, when a JSON object of it has a key twice, or when a number of it is NaN, an infinity, or beyond the range of binary64.
  It is also refused when its arrays and objects nest deeper than 64 levels, where the envelope is the first level, `objects` the second, and each object the third.
- `object-envelope`. A file is refused when it is not a JSON object with the keys `format`, `version`, and `objects`, when `format` is not `"tycho-objects"`, when `version` is not `"1.0"`, or when `objects` is not a list.
  An object is refused when it is not a JSON object, when it has a key other than those of [an object](#an-object), or when it lacks a string `kind` or an object `recipe`.
  It is also refused when `parameters`, `source`, `system`, or `samples` do not have the types given there.
  An ephemeris trajectory is also refused when its samples are not those of [ephemeris trajectories](#ephemeris-trajectories).
  A system is also refused when `primary_naif` or `secondary_naif` of its block `system` differs from `primary` or `secondary` of its recipe, or is given while its recipe lacks them.
  It is also refused when its arrays and objects would nest deeper than the limit of rule `object-json` in a file, or when a key or a string of it holds a lone surrogate, i.e. a code point from U+D800 to U+DFFF, which UTF-8 does not encode.
  In pytycho, an integer that is beyond the range of binary64 is refused there as the runtime refuses an infinity.
- `object-kind`. An object is refused when its kind is not one of the frozen kinds `system`, `equilibrium-point`, `periodic-orbit`, `family`, `trajectory`, `transfer`, and `low-thrust-transfer`.
- `object-recipe`. An object is refused when its model is not one of [the frozen models](#models), when its recipe does not have the keys of its kind and of its model, or when a value of the recipe is not as [the frozen recipes](#frozen-recipes) give it.
  A transfer is also refused when its departure or its arrival is not a periodic orbit of its model with the same values of the parameters, or when its burns are not in the order of their times.
  A low-thrust transfer is refused for its departure and its arrival as a transfer is, and when the settings of its thrust are not in the order of their times, when a throttle is outside 0 to 1, or when the direction of a setting that thrusts is zero.
  An object of the model `ephemeris/1` is refused when it is not a trajectory, when its kernels are not 64 lowercase hexadecimal digits, when its frame is not `"ECLIPJ2000"`, or when its bodies are not integers in increasing order with its center among them.
- `object-array`. An array of a floating dtype is refused as the array of a reference when it holds NaN or an infinity.
  An array reference is refused when it does not have the keys `sha256`, `dtype`, and `shape`, when its SHA-256 is not 64 lowercase hexadecimal digits, when its dtype is not one of rule `array-dtype`, or when its shape is not a nonempty list of counts.
  An array is refused when its data container lacks it, or when its dtype, its shape, or its SHA-256 differ from its reference.

Each object is checked against the rules in the order `object-envelope`, `object-kind`, `object-canonical`, and `object-recipe`, and then its blocks outside the recipe are checked.
The first broken rule is reported.

## Links

Objects are sent in a link as the fragment `#tyo=` followed by the base64url text, without padding, of the zlib-compressed UTF-8 text of a `.tyo` file.
The fragment is appended to the URL of a page, e.g. `https://tycho.observer/o/#tyo=eNpNj8Fu...`.
A `.tyo` file is exchanged instead when the link would be longer than about 1,800 characters.

A link may give keys after its objects, each after an `&`, e.g. `#tyo=eNpNj8Fu...&epoch=2026-12-09&duration=53.57&send`.
The keys may also follow the address of an object of the catalog.
The objects end at the first `&`.

| Key | Value |
|---|---|
| `epoch=` | The start date, `YYYY-MM-DD`, read as 00:00:00 TDB of that day |
| `duration=` | The span in days, a nonzero decimal number, negative for a propagation backward in time |
| `send` | Without a value, it asks the Single object page to send the object to the ephemeris model at once |

- `object-link`. A link is refused when it lacks `#tyo=`, when the text after `#tyo=` is not base64url without padding, or when its bytes do not inflate as one zlib stream.
  A byte after the end of the zlib stream is refused, and so is a stream that is cut short.
  A link is also refused when its inflated text is longer than 16 MiB, i.e. 16,777,216 bytes, the limit that pytycho and the runtime give as `LINK_TEXT_LIMIT`.
  The inflated text is then checked as a `.tyo` file.
  A link is also refused when a key after its objects is not one of the keys above, or when a key is given twice.
  It is refused as well when `epoch=` is not a date of the Gregorian calendar, or when `duration=` is not a nonzero decimal number.

## Functions

The same functions are provided by pytycho and by the runtime, with the names below.

| pytycho | Runtime | Returns |
|---|---|---|
| `canonical_bytes(obj)` | `canonicalBytes(object)` | The canonical bytes of the kind and the recipe |
| `identifier(obj)` | `identifier(object)` | The identifier |
| `validate_object(obj)` | `validateObject(object)` | Nothing, and raises or throws on a broken rule |
| `read(source)` | `read(source)` | The objects of a `.tyo` file, given by its path or its bytes in Python, and by its text, a `Blob`, or its bytes in JavaScript |
| `write(path, objects)` | `write(objects)` | Nothing in Python, where the file is written, and a `Blob` in JavaScript |
| `encode_link(objects)` | `encodeLink(objects)` | The fragment `#tyo=...` |
| `decode_link(link)` | `decodeLink(link)` | The objects of a link |
| `link_keys(link)` | `linkKeys(link)` | The keys of a link after its objects, as `{"send": bool}` with `"epoch"` and `"duration"` when the link gives them |
| `array_reference(array)` | `arrayReference(array)` | The array reference to an array |
| `resolve_array(reference, container)` | `resolveArray(reference, store)` | The array, from a data container |

In the runtime, `read`, `encodeLink`, and `decodeLink` return a promise, and every error is a `TychoError` whose `rule` is the name of the broken rule.
In pytycho, every error is an `ObjectError`.
Below, a family of one member is written to `halo.tyo`, and its arrays to `halo.tyd`.

```python
import numpy as np
import pytycho as ty

state = np.array([[-0.4145618480314011, 0.0, 0.9075312043329507, 0.0, 1.4076145460136695, 0.0]])
period = np.array([3.123314392276159])
writer = ty.ContainerWriter()
recipe = {"model": "cr3bp/1", "mass_ratio": 0.01215058560962404}
for name, array in (("state", state), ("period", period)):
    recipe[name] = ty.array_reference(array)
    writer.add_array(recipe[name]["sha256"], array + 0.0)
family = {"kind": "family", "recipe": recipe, "source": {"name": "JPL"}}
ty.write("halo.tyo", [family])
writer.write("halo.tyd")
print(ty.identifier(family))
```

## Showing and contributing objects

With `show`, objects are opened on the object tool of tycho.observer, `https://tycho.observer/o/`, with the objects in the link.
With `contribute`, a contribution of objects to the catalog is prepared, i.e. its files and the new-issue form of GitHub filled with the objects.
Both functions are provided by pytycho and by the runtime under the same names.
Another site is given with the argument `site`, e.g. while the object tool is served under another address.

| pytycho | Runtime | Returns |
|---|---|---|
| `show(objects, path=None, *, site, browse=True)` | `show(objects, {site, target})` | The link `<site>o/#tyo=...`, or `<site>o/` above the limit of a link |
| `contribute(objects, directory, arrays=(), *, browse=True)` | `contribute(objects, viewer)` | The files of the contribution, the link of the filled form, and the file to attach |

A link of `show` longer than 1,800 characters is not built.
The objects are then written to the `.tyo` file `<identifier>.tyo`, where the identifier is that of the first object.
In pytycho, the file is written to `path`, by default in the current directory, and a `UserWarning` is issued with its path.
In the runtime, the file is saved as a download.
The object tool is then opened without the objects, and the file is dropped on it.
In pytycho, the link is opened in the browser unless `browse` is false.
In the runtime, the link is opened with `window.open` in the target `_blank` unless `target` is given, and nothing is opened or saved when `target` is null.

The form of a contribution is `.github/ISSUE_TEMPLATE/contribute-object.yml` in the repository `beeson-group/tycho`.
Its field Object is filled with the `.tyo` text when the link of the form is at most 6,000 characters long.
Above this limit, the field is left empty, and the `.tyo` file is copied to `<identifier>.json`, a type that GitHub accepts as an attachment.
The author drags this file into the field Files of the form, together with a figure or a video of the objects.
The author then fills in the other fields, agrees to publish the data under CC BY 4.0, and submits the form.

In pytycho, the `.tyo` file is written into `directory`, and the arrays to which the objects refer are written into `<identifier>.tyd`.
Each array is looked up in `arrays` by its SHA-256.
GitHub does not accept a `.tyd` file, hence both files are packed into `<identifier>.zip` to attach.
The form is opened unless `browse` is false.
A figure is not drawn by pytycho, and the figure of a contribution from Python is saved with the export of the viewer on the object tool.

In the runtime, the files are returned as `File` objects, together with a PNG of `viewer` drawn with its method `exportImage`, and the form is not opened.
Objects that refer to arrays are refused, since the runtime does not write a data container.

```python
import pytycho as ty

orbit = ty.read("halo.tyo")
ty.show(orbit)
made = ty.contribute(orbit, "contribution")
print(made.files, made.link)
```

### After the form is submitted

Each issue whose title starts with `Object ` is taken by the workflow `.github/workflows/contribute.yml`, in which `.github/contribute.py` is run.
The object is read from the field Object.
When this field is empty, the one `.json` file in the field Files is downloaded from the hosts on which GitHub keeps the attachments of issues.
An object longer than 1 MiB is refused.
The checks below are made with the integrator of pytycho.

- The text is a valid `.tyo` text, and its objects do not refer to arrays.
- The identifier of each object is not the one of an object in `contributions/`.
- A periodic orbit is not a candidate, as `is_candidate` tells.
- A periodic orbit is not a point, i.e. the norm of the derivative of its state, times its period, is larger than `SAME_ORBIT_TOLERANCE`.
  A state that does not move in floating point over its period, e.g. a state at rest at the origin with a mass ratio of 0.5 or a state with a period of 1e-300, is refused by this check, although it is not a [candidate](guide/periodic-orbits.md#closure-and-candidates).
- The Jacobi constant of a periodic orbit, when its parameters give one, differs by at most 1e-9 from the one computed from its state.
- A periodic orbit is not the same orbit as another one in `contributions/` or in the contribution, i.e. their `distance` is larger than `SAME_ORBIT_TOLERANCE`.
- The identifier of the first object is not the one of a branch `contribution/<identifier>` of another contribution.

Objects that fail a check are refused, and so are forms without an author, forms whose license box is not ticked, and issues that a bot opened.
The reason is then written in a comment on the issue, and nothing is opened.
An object attached as a `.zip`, or one that refers to arrays, is added by hand by a maintainer, as is said in a comment on the issue.
Systems, and periodic orbits that are not checked within 10 minutes, are verified by hand by a maintainer, as is said in the pull request.

Otherwise, the objects are written to `contributions/<identifier>.tyo`, where the identifier is that of the first object.
The fields Author, Credit, and Method, the login of the author of the issue, the number of the issue, and the license are written to `contributions/<identifier>.credit.json`.
Both files are committed with the author of the issue as co-author.
A pull request into the default branch is then opened, and the issue is closed when it is merged.
Its description shows the link of the objects on the object tool, the figure and the video of the field Files, the result of each check with the closure of each periodic orbit, and the fields Author, Credit, and Method as code.
At most 10 figures and videos are shown, and the checks and the fields are cut after 2000 characters each when the description would be longer than a pull request holds.
The link of the pull request is written in a comment on the issue.
The figure and the video are not committed.
A maintainer merges the pull request when an author is named and the objects are not in a release of the catalog, which is not searched by the workflow.

The workflows of `pull_request`, e.g. CI, are not started by a pull request that a workflow opens, hence the result of the checks is written into its description.
CI is started once a maintainer pushes to the branch of the pull request, or closes and reopens it.
The same checks are then made on every file in `contributions/` by `tests/test_contribute.py`.

The workflow needs the setting "Allow GitHub Actions to create and approve pull requests" of the repository, under Settings, Actions, General.
Without this setting, the workflow fails with the name of the setting, its branch is deleted, and a comment on the issue says that a maintainer looks into it.
A branch that could not be deleted is named in this comment.
The same comment is written when the branch cannot be made or pushed.
A maintainer who closes the pull request of a contribution without a merge deletes its branch, since the object is refused while the branch is there.
