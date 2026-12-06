# Catalog

The catalog of TyCHO is made of the periodic orbits of JPL's [Three-Body Periodic Orbit Catalog](https://ssd.jpl.nasa.gov/tools/periodic_orbits.html), continued with PyDyLAN, as [objects](objects.md).
It is published as releases of static files, and an object is found by its identifier or by a query with a few requests, without a server.
In pytycho and in the runtime, objects are found with the functions `get` and `query`, which are described under [Functions](#functions).
The files are described below precisely enough for another client to be written from this page alone.

A release is named by its year and month, e.g. `2026.12`.
The files of a release are never changed or deleted once they are published, hence a citation of a release stays valid.
Only the list of releases, `releases.json`, is changed, when a release is added or its DOI is set.

## Files

The files are kept below one folder, the root of the catalog, e.g. `https://tycho.observer/catalog/`.
Every path below is relative to this root.

| Path | Content |
|---|---|
| `releases.json` | The releases, each with the SHA-256 of its manifest |
| `<release>/manifest.json` | The systems and the branches of a release, with the SHA-256 of every other file of the release |
| `<release>/locator/<two characters>.bin` | The map from the identifier of a periodic orbit to its branch and its row, in 1,024 files |
| `blob/<sha256>.tyd` | The members of one branch, or its [drawn members](#drawn-members), as a data container named by its own SHA-256 |
| `map/<sha256>.webp` | The [map of a body](#maps-of-the-bodies) or of its rings, as a WebP image named by its own SHA-256 |
| `object/<identifier>.tyo` | One object, i.e. a system or a family, in a `.tyo` file named by its identifier |

Blobs, maps, and object files are kept outside the folder of a release, since their names are computed from their content, and two releases share a file where its content is equal.

Each SHA-256 is written as 64 lowercase hexadecimal digits.
JSON files are UTF-8 text without a byte order mark, and end with one newline.

## The list of releases

`releases.json` is the JSON object below.

```json
{"format": "tycho-releases", "version": "1.0", "releases": [{"release": "2026.12", "manifest": "<sha256>", "doi": null}]}
```

The releases are listed from the oldest to the newest, hence the last one is the latest release.
`manifest` is the SHA-256 of the bytes of `<release>/manifest.json`.
`doi` is the DOI of the archived release, e.g. `"10.5281/zenodo.1234567"`, or `null` while the release is not archived.

## The manifest

`<release>/manifest.json` is one JSON object with the keys below.
Its numbers are written as JSON numbers, which are read as binary64.

| Key | Value |
|---|---|
| `format` | `"tycho-catalog"` |
| `version` | `"1.0"` |
| `release` | The name of the release, e.g. `"2026.12"` |
| `source` | The `title`, the `address`, and the date `retrieved` of JPL's catalog, and `credit`, the citation that JPL asks for |
| `input` | The SHA-256 of the data container from which the release was built |
| `sources` | The names of the sources of the members, in the order of their codes, i.e. `["JPL", "PyDyLAN"]` |
| `systems` | The systems, as a list |
| `branches` | The branches, as a list |
| `excluded` | The members of the input that were left out of the release, as a list |
| `corrected` | The members of the input that were corrected for the release, as a list |
| `bodies` | The [maps of the bodies](#maps-of-the-bodies) of the systems, as an object with one key per body |
| `locator` | The SHA-256 of the bytes of the 1,024 locator files of the release, concatenated in the order of their names |
| `objects` | The SHA-256 of the bytes of the object files of the release, concatenated in the order of their identifiers |

Every other file of a release is thus pinned by a SHA-256, either in the manifest or in its name, and the manifest is pinned in `releases.json`.
A client checks the manifest against `releases.json`, each blob and each map against its name, and each object file by the identifier of its object.
A single locator file cannot be checked, since only the concatenation of all 1,024 files is pinned.
The object files of a release are those of its systems and of the families of its branches.

### Systems

Each entry of `systems` is a JSON object with the keys below.

| Key | Value |
|---|---|
| `name` | The name of the system in the paths, e.g. `"earth-moon"` |
| `identifier` | The identifier of the system object |
| `mass_ratio` | The mass ratio as JPL reports it, e.g. `0.01215058560962404` |
| `system` | The block `system` of every object of the system, as described on the [Objects](objects.md#an-object) page |

The system object is `{"kind": "system", "recipe": {"model": "cr3bp/1", "mass_ratio": <mass_ratio>, "primary": <primary_naif>, "secondary": <secondary_naif>}, "system": <system>}`, and it is stored at `object/<identifier>.tyo`.
Its `<primary_naif>` and `<secondary_naif>` are the NAIF ID codes of the block `system`.
The identifier of the Earth–Moon system is `crwfj8z31617c89kf0nbg8x2m2a0fstj`.

### Branches

A branch is the part of a family that is told apart by its libration point and by a symmetry or a resonance, e.g. the northern halo orbits of L1 of the Earth–Moon system.
Its path is `<system>/<family>[/L<n>][/<branch>]`, e.g. `earth-moon/halo/L1/N`, `earth-moon/lyapunov/L1`, `earth-moon/resonant/21`, or `earth-moon/dro`.
The segment `L<n>` gives the libration point, and it is written only for the families that JPL gives by libration point.
The last segment gives the branch, and it is written only for the families that JPL splits into branches.
Only the segment of the libration point is the letter `L` followed by one digit.

Each entry of `branches` is a JSON object with the keys below.
Its position in the list, counted from 0, is the number of the branch in the locator.

| Key | Value |
|---|---|
| `path` | The path of the branch |
| `identifier` | The identifier of the family object of the branch |
| `blob` | The SHA-256 of the blob from which the members are read |
| `count` | The number of members |
| `period` | The least and the largest period of the members, as `[least, largest]` |
| `jacobi` | The least and the largest Jacobi constant of the members |
| `stability` | The least and the largest stability index of the members |
| `mirror` | The definition of the members of a mirrored branch, and only on a mirrored branch |
| `drawn` | The [drawn members](#drawn-members), as `{"blob": <sha256>, "count": <number of drawn members>}` |
| `pieces` | The rows at which a new [piece](#pieces) begins, as a list |
| `ends` | Why the family [ends](#ends) at its first and at its last member, as a list of two entries |
| `bifurcations` | The [bifurcations](#bifurcations) of the family, as a list |

A branch whose limits do not overlap the bounds of a query is skipped without its blob being fetched.

A mirrored branch is the mirror image of another branch, its partner, and its members are not stored.
Its `mirror` is `{"of": <path of the partner>, "negate": [...]}`, and its `blob` is the blob of its partner.
Its members are those of the partner in the same order, each with the components of the state at the positions in `negate`, counted from 0, multiplied by -1.
The period, the Jacobi constant, the stability index, and the source of a member are those of the partner.
Its `pieces`, `ends`, and `bifurcations` are those of the partner as well, apart from the paths in `into`, which are described under [Bifurcations](#bifurcations).
With `[2, 5]`, an orbit is reflected in the xy plane, as the southern halo orbits are from the northern ones.
With `[1, 3, 5]`, an orbit is reflected in the xz plane with time reversed, as the orbits of L5 are from those of L4.

### Drawn members

The drawn members of a branch are the members that the catalog tool of the site draws.
They are at most 1000 members of the branch, among them its first and its last member, in the order of the family.
The `blob` of `drawn` is the blob that holds them, and its `count` is their number.
On a branch with at most 1000 members, every member is drawn, and the `blob` of `drawn` is the `blob` of the branch.
On a branch with more members, the blob of `drawn` has a sixth column, `row`, with the row of each drawn member among all members of the branch.
A mirrored branch has the `drawn` of its partner, and the state of each drawn member is mirrored as the state of each member is.
How the drawn members are chosen is described in [the README of the site](https://github.com/beeson-group/tycho/blob/main/site/README.md#drawn-members).

### Pieces

A piece of a family is a stretch of its members between two gaps, i.e. between two neighbors much farther apart than the members around them.
Each entry of `pieces` is the row of the first member of a piece, in increasing order, and the first piece, which begins at row 0, is not listed.
A family without a gap thus has `"pieces": []`.

### Ends

`ends` is `[<first>, <last>]`, where `<first>` gives why the family ends at its first member and `<last>` why it ends at its last member.
Each is `{"reason": <text>, "detail": <text>}`, or `null` when the reason is not known.
A reason that opens with `natural: ` is a property of the family, e.g. `"natural: surface of the secondary"`, and other reasons are limits of the computation, e.g. `"corrector failed"`.
`detail` is a sentence that explains the reason, e.g. with the distance from the center of the body.

### Bifurcations

Each entry of `bifurcations` is `{"at": <row>, "type": <type>, "into": [<path>, ...]}`, in increasing order of `at`.
`at` is the place of the bifurcation along the family, as a fractional row with three decimals, i.e. the row of the member before it plus the fraction of the way to the member after it.
`type` is one of the types below.

| Type | Bifurcation |
|---|---|
| `tangent` | A tangent bifurcation, where a family with the same period branches off |
| `fold` | A simple fold, where the family turns back |
| `doubling` | A period-doubling bifurcation, where a family with twice the period begins |
| `tripling` | A period-tripling bifurcation, where a family with three times the period begins |
| `quadrupling` | A period-quadrupling bifurcation, where a family with four times the period begins |
| `krein` | A Krein collision, where two pairs of eigenvalues on the unit circle meet and leave it |
| `hyperbolic` | A collision of two pairs of real eigenvalues, which leave the real axis |

`into` gives the paths of the branches of the release that are born at the bifurcation, and it is empty when none of them is.
On a mirrored branch, each path in `into` whose branch is the partner of a mirrored branch with the same `negate` is replaced by the path of this mirrored branch.
The southern halo orbits of L2 are thus born into the southern dragonfly orbits where the northern ones are born into the northern dragonfly orbits.

### Excluded members

Each entry of `excluded` is `{"path": <path>, "row": <row>, "reason": <text>}`.
In it, a member of a stored branch of the input that was left out of the release is given by its row in the input, together with the reason, e.g. that the member does not close with the mass ratio of its system.
The rows of the release are counted after the excluded members are removed, and a mirrored branch is without the members that are removed from its partner.
The rows of `pieces` and of `bifurcations` are rows of the release as well.
A piece whose members are all excluded is left out, and so is a bifurcation whose member before it or after it is excluded, since it was found from a member that is not in the release.
An end whose member is excluded becomes `null`.

### Corrected members

Each entry of `corrected` is `{"path": <path>, "row": <row>, "moved": <distance>}`.
In it, a member of a stored branch of the input that is a [candidate](glossary.md#candidate) with the mass ratio of its system, or whose mirror image is, is given by its row in the input.
The mirror image of a member of the partner of a mirrored branch is the member of the mirrored branch in the same row.
In the release, the state and the period of the member are those of the periodic orbit nearest to it, and its Jacobi constant and its stability index are computed from them.
`moved` is the Euclidean distance between the state of the input and the state of the release, in normalized units.
The source of a corrected member is the source that the input gives.

A member is corrected only when four conditions are met by the nearest periodic orbit.
It is not a candidate, and neither is its mirror image when the branch is the partner of a mirrored branch.
Its stability index is within 0.5 percent of the one of the input.
The Euclidean distance between its state and the state of the input, i.e. `moved`, is at most a tenth of the Euclidean distance between the state of the input and the state of the nearer of the rows before and after it in the input.
Its [distance](guide/periodic-orbits.md#distance) to the nearest member of the release before it and to the nearest one after it is above `SAME_ORBIT_TOLERANCE`.
A member for which one of the conditions is not met is excluded, with this condition as its reason.
The reason opens with the mirror image in place of the member when only the mirror image is a candidate.

## Blobs

A blob of members is a [data container](format.md#the-data-container) with the members of one stored branch, or with its drawn members, in the order of the family.
It is made of five arrays, and of a sixth, `row`, in a blob of drawn members that is not the blob of the branch.
Each array is named by its SHA-256 as its [array reference](objects.md#array-references) gives it.
The meta of the container is `{"columns": {"state": <sha256>, "period": <sha256>, "jacobi": <sha256>, "stability": <sha256>, "source": <sha256>}}`, from which the array of each column is found, with `"row": <sha256>` when the blob has the column `row`.

| Column | Array |
|---|---|
| `state` | The initial state of each member, as `float64` of shape `[n, 6]` |
| `period` | The period, as `float64` of shape `[n]` |
| `jacobi` | The Jacobi constant, as `float64` of shape `[n]` |
| `stability` | The stability index, as `float64` of shape `[n]` |
| `source` | The code of the source, i.e. an index into `sources` of the manifest, as `uint8` of shape `[n]` |
| `row` | The row of each drawn member among all members of the branch, as `uint32` of shape `[n]` |

The arrays are stored raw, i.e. without the encoding `shuffle-delta-deflate`, hence their bytes do not depend on the zlib library of the build.
The largest blob of release 2026.12 is about 1.5 MB.
A blob is fetched whole, and the SHA-256 of its bytes is checked against its name.

## Maps of the bodies

`bodies` gives, for each body of the systems by its name in the block `system`, e.g. `"Earth"`, the map that is drawn on its sphere.
Each entry is `{"texture": <sha256>}`, with `portrait`, the longitude and the latitude that face the viewer, and `rings`, as described for the [bodies of a scene](format.md#bodies).
The `texture` of a body and the `texture` of its rings are the SHA-256 of a map, which is stored at `map/<sha256>.webp`.
A map is fetched only by the tools that draw the bodies, and only for the systems that they show.

## Objects

Each object file is a [`.tyo` file](objects.md#the-tyo-file) with one object.
The file is the text that `pytycho.write` writes, i.e. the envelope as JSON without whitespace, followed by one newline.

The family object of a branch is the object below, in which the array references are those of the columns of its members.

```json
{
  "kind": "family",
  "recipe": {"model": "cr3bp/1", "mass_ratio": 0.01215058560962404, "state": {"sha256": "...", "dtype": "float64", "shape": [5731, 6]}, "period": {"...": "..."}},
  "parameters": {"jacobi": {"...": "..."}, "stability": {"...": "..."}},
  "source": {"name": "JPL", "continued": "PyDyLAN"},
  "system": {"primary": "Earth", "secondary": "Moon", "...": "..."}
}
```

The key `continued` is written only when the family was continued with PyDyLAN past the members of JPL.
The arrays of a stored branch are those of its blob.
The arrays of a mirrored branch are computed from the blob of its partner, as described under [Branches](#branches), and only the state differs from the state of the partner.

## Periodic orbits

Every member of a branch is a periodic orbit, whose object is computed from its row and is not stored.
The object of the member at row `i` is given below, where `mass_ratio` and `system` are those of its system in the manifest, and the source is the name of its code in `sources`.

```json
{
  "kind": "periodic-orbit",
  "recipe": {"model": "cr3bp/1", "mass_ratio": <mass_ratio>, "state": <state[i]>, "period": <period[i]>},
  "parameters": {"jacobi": <jacobi[i]>, "stability": <stability[i]>},
  "source": {"name": <source>},
  "system": <system>
}
```

The identifier of a member is computed from its kind and its recipe, as described on the [Objects](objects.md#the-identifier) page.
Two members of two branches have the same identifier when their recipes are equal bit for bit.

## The locator

The locator of a release maps the identifier of each member to its branch and its row, for every member of every branch, mirrored branches included.
It is split into 1,024 files by the first two characters of the identifier, i.e. by its first 10 bits.
The file of an identifier is `<release>/locator/<first two characters>.bin`, e.g. `2026.12/locator/cr.bin` for the identifier `crwfj8z31617c89kf0nbg8x2m2a0fstj`.
Every one of the 1,024 files is written, and a file without entries is empty.

A locator file is a sequence of entries of 9 bytes each, without a header.

| Bytes | Value |
|---|---|
| 0 to 3 | The key, i.e. the bits 10 to 41 of the identifier, as an unsigned integer, big endian |
| 4 to 5 | The number of the branch, as an unsigned integer, big endian |
| 6 to 8 | The row of the member in the branch, as an unsigned integer, big endian |

The bits of an identifier are those of its 32 characters, 5 bits each, where each character stands for its position in the alphabet `0123456789abcdefghjkmnpqrstvwxyz`, the most significant bit first.
Bit 0 is the most significant bit of the first character.
The entries are sorted by their 9 bytes, hence the entries of a key are found by a binary search.

Only 32 of the 150 bits that are not given by the file name are kept in the key, hence two members may share a key.
The object of every member whose entry has the key is therefore computed, and only the members with the identifier that is looked for are kept.

## Finding an object

An address of an object is its identifier, optionally followed by `@` and a release, and then optionally by `/` and the path of a branch, e.g. `egn1g3arpztp66sd2syq5q84f6yj1340@2026.12/earth-moon/halo/L1/N`.
A name is the path of a branch or the name of a system, optionally followed by `@` and a release, e.g. `earth-moon/halo/L1/N@2026.12`.
A link to the Single object tool is read as the address or the name after its last `#`, e.g. `https://tycho.observer/o/#egn1g3arpztp66sd2syq5q84f6yj1340@2026.12`.
The text is an address when the part before `@` is 32 characters of the alphabet of identifiers, and a name otherwise.
An empty release or an empty path is read as if it were left out.

- `catalog-address`. An address or a name is refused when its release is not a year and a month, e.g. `2026.12`, when a path follows the release of a name, or when its release differs from the release that is given to `get` as an option.

An identifier is resolved in a release in four steps.

1. `releases.json` is fetched, and then the manifest of the release, whose SHA-256 is checked.
2. When the identifier is that of a system or of a family in the manifest, `object/<identifier>.tyo` is fetched, and the identifier of its one object is checked.
3. Otherwise, the locator file of the identifier is fetched, and its entries with the key of the identifier are taken.
4. For each such entry, the blob of the branch is fetched, and the object of the member at the row is computed and returned if it has the identifier.

The locator file does not depend on the manifest, hence both are fetched at once.
Where an identifier is found in several branches, the branch of the path of the address is preferred, and otherwise the first entry of the locator file.
Without a release, the releases are tried from the latest to the oldest, and the object is taken from the first release in which it is found.

A name is resolved to the family object of the branch, or to the system object, in the manifest of its release, or of the latest release without one.

- `catalog-fetch`. A file is refused when it cannot be fetched, e.g. when the server answers with an HTTP status other than 200.
- `catalog-file`. A file is refused when it is not of the format that this page gives it, e.g. when `releases.json` is not a nonempty list of releases, a blob lacks a column, or the manifest has a branch whose system is not among its systems.
- `catalog-hash`. A file is refused when its SHA-256 differs from the SHA-256 with which it is pinned, or when an object file does not hold one object with the identifier of its name.
- `catalog-release`. A release is refused when `releases.json` does not list it.
- `catalog-identifier`. An identifier is refused when it is neither a system, nor a family, nor a member of the release, or of any release when no release is given.
- `catalog-name`. A name is refused when it is neither the name of a system nor the path of a branch of the release.
  A query and the path of a branch are refused under the same rule when the release does not have a matching branch.

## Queries

A query gives a system and a family, and optionally a libration point and a branch, with the parameter names of the [periodic orbit API of JPL](https://ssd-api.jpl.nasa.gov/doc/periodic_orbits.html): `sys`, `family`, `libr`, and `branch`.
`sys` is the first segment of the path of a branch, and `family` the second.
`libr` is the number of the libration point, e.g. `1`, or the segment `L1`, and `branch` is the last segment of the path, e.g. `N`.
It may bound the period, the Jacobi constant, and the stability index with `periodmin`, `periodmax`, `jacobimin`, `jacobimax`, `stabmin`, and `stabmax`, in the normalized units of the system.
Each bound is inclusive.
The answer is the list of the periodic orbits of every matching branch within all bounds, in the order of the branches in the manifest and of the rows in each branch.
Without `libr` or `branch`, every libration point or every branch of the family is matched.
A query is answered from the latest release unless a release is given.

- `catalog-query`. A query is refused when it lacks `sys` or `family`, when it has a key other than the ten parameter names, or when a bound is not a number.
  In pytycho, a key other than the parameter names is refused by Python as an unexpected keyword argument.

## Functions

The functions below are provided by pytycho and by the runtime.
Each takes the options `release`, the name of a release, and `catalog`, the URL of the root of the catalog, whose default is `https://tycho.observer/catalog/`.
In pytycho, `catalog` may also be a local folder, e.g. a downloaded release, and in the runtime it may be a URL relative to the page.

| pytycho | Runtime | Returns |
|---|---|---|
| `get(address)` | `get(address)` | The object of an identifier, an address, a name, or a link |
| `query(sys, family, libr, branch, **bounds)` | `query({sys, family, libr, branch, ...bounds})` | The periodic orbits of a query, in order |
| | `members(path)` | The members of one branch as columns, i.e. typed arrays, or its drawn members with the option `drawn` |
| | `lookup(address)` | The object of `get`, the release in which it was found, and its path |
| | `manifest()` | The manifest of a release, checked against its SHA-256 in `releases.json` |

In the runtime, each function returns a promise, and every error is a `TychoError` whose `rule` is the name of the broken rule.
In pytycho, an object that is not found raises a `LookupError`, a file that cannot be fetched an `OSError`, and any other broken rule a `ValueError`, each with a message that begins with the name of the rule.
The runtime fetches each file at most once per page and keeps it in memory, and the fetches that do not depend on each other are made at once.

`lookup` returns `object`, `release`, and `path`, i.e. the path of the branch of a periodic orbit or a family, or the name of a system.
`members` is meant for the tools of the site that draw a whole family, since it does not build one object per member.
It returns `path`, `release`, and `count`, the columns `state`, `period`, `jacobi`, `stability`, `source`, and `row` of the blob as typed arrays, `sources`, `massRatio`, and `system`.
`row` gives the row of each member among all members of the branch, and it is `0, 1, 2, ...` when the blob does not have the column `row`.
The state is given as 6 numbers per member, one member after another, and the state of a mirrored branch is computed from the blob of its partner.
With the option `drawn`, the columns are read from the blob of `drawn`, and `count` is the number of the drawn members.
`manifest` is meant for the tools of the site as well, which fill their menus of systems and branches from it.

The answers that both clients must give are kept in `spec/catalog/cases.json`, for the catalog in `spec/catalog/fixture/`.
The fixture is built by `site/catalog/build.py` from the sample in `site/catalog/sample/`, with at most 30 drawn members per branch in place of 1000, without excluded and without corrected members.
In `drawn` of the cases, the rows of the drawn members of each branch are given among all its members, and `members` with the option `drawn` must give them as `row`.
A case of a failure with `corrupt` is run after the last byte of the named file is flipped.
