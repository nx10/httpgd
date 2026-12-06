## Test environments

- GitHub Actions: macOS (release, oldrel-1), Windows (release), Ubuntu (devel, release, oldrel-1, oldrel-2), Ubuntu R-devel with clang 21.
- R-hub: <fill in after the run>.
- win-builder: devel, release, oldrelease.

## R CMD check results

0 errors | 0 warnings | 1 note

- installed size: <n> MB, mostly the compiled web server.

## Notes

- This release requires unigd 1.0.0 (submitted <date>, now on CRAN).
- The package is compiled as C++20: under C++17, the macOS 11 SDK's libc++ warns about std::allocator<void> in 'AsioHeaders' (the r-oldrel-macos WARN of 2.1.4).

## Downstream dependencies

There are no downstream dependencies.
