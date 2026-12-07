## Test environments

- Local: Windows 11, R 4.5.2 (Rtools45, GCC 14.3), `R CMD check --as-cran` with `_R_CHECK_LIMIT_CORES_=TRUE` and `OMP_THREAD_LIMIT=2`.
- GitHub Actions: macOS (release, oldrel-1), Windows (release), Ubuntu (devel, release, oldrel-1, oldrel-2), Ubuntu R-devel with clang 21.
- R-hub: <fill in after the run>.
- win-builder: <fill in after unigd 1.0.0 is on CRAN: devel, release, oldrelease>.

## R CMD check results

0 errors | 0 warnings | 1 note

- installed size: <n> MB, mostly the compiled web server.

## Notes

- This release requires unigd 1.0.0 (submitted <date>, now on CRAN).
- The package is compiled as C++20: under C++17, the macOS 11 SDK's libc++ warns about std::allocator<void> in 'AsioHeaders' (the r-oldrel-macos WARN of 2.1.4).

## Downstream dependencies

There are no downstream dependencies.
