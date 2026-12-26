# Licensing

Two works are kept in this repository, and each has a license, a list of authors, and a notice of its own.
The license names below are the identifiers of the [SPDX License List](https://spdx.org/licenses/).

| Work | Files | License | Copyright holders | Notice |
| --- | --- | --- | --- | --- |
| TyCHO | every file outside `talk/` | [Apache-2.0](LICENSE) | The TyCHO Authors, listed in [AUTHORS](AUTHORS) | [NOTICE](NOTICE) |
| tycho.talk | `talk/` and every folder below it | [AGPL-3.0-only](talk/LICENSE), with the exception for talks | The tycho.talk Authors, listed in [talk/AUTHORS](talk/AUTHORS) | [talk/NOTICE](talk/NOTICE) |

The default license of the repository is Apache-2.0.
On GitHub, only the `LICENSE` file at the root is read, hence the repository is shown there as Apache-2.0.

## The exception for talks

The exception for talks is an additional permission under section 7 of AGPL-3.0, and its text is in [talk/NOTICE](talk/NOTICE).
Under this exception, a talk that is made with tycho.talk is not covered by AGPL-3.0 only because tycho.talk is included in it or loaded by it.
The files of tycho.talk that are included in a talk are still under AGPL-3.0-only.

## Files with other terms

- The TyCHO runtime is bundled with three.js and mp4-muxer, both under MIT. The font of its symbols, Tycho Math, is a modified version of CMU Serif with a letter of CMSY10, both under OFL-1.1. The license texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Each folder of `talk/theme/vendor/` is a third-party work under the license in the `LICENSE` file of the folder. The copy of the TyCHO runtime in `talk/theme/vendor/tycho/` is still under Apache-2.0.
- The files of `talk/brand/` are trademarks of Princeton University and of the Beeson Group. They are outside both licenses, and the terms of their use are in [talk/brand/NOTICE.md](talk/brand/NOTICE.md). The three icons of the browser tab among them are copied into the built tycho.observer by `observer/build.py`, and these copies are under the same terms. The logo `logo.png` is copied too when a DyLAN-licensed tool is built into tycho.observer with `--tools`, and this copy is under the same terms. Anyone who builds tycho.observer outside the group must remove the step `icons` from `observer/build.py` and the links to the icons from the pages of tycho.observer.

## Moving code between the two works

Code of TyCHO may be copied into `talk/`, where the copy is then distributed as a part of tycho.talk under AGPL-3.0-only.
Code of `talk/` may be moved out of `talk/` only after every copyright holder of this code has agreed to license it under Apache-2.0.
