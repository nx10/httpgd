## Test environments

- Local: Windows 11, R 4.5.2.
- GitHub Actions: Ubuntu (R devel, release, oldrel-1, oldrel-2; R-devel with clang 21), macOS (release, oldrel-1), Windows (release).
- R-hub (R-devel): Linux (GCC 15 and 16, clang 23 with libc++, LTO, nold, donttest), macOS (x86_64, arm64), Windows; ASan, UBSan, valgrind, M1 sanitizers, rchk.
- win-builder: <fill in after unigd 1.0.0 is on CRAN: devel, release, oldrelease>.

## R CMD check results

0 errors | 0 warnings | 1 note

- installed size is 12.4Mb (libs 11.6Mb) on Linux: the compiled web server.

## Notes

- Requires unigd >= 1.0.0, now on CRAN.
- Compiled as C++20: under C++17, the macOS 11 SDK's libc++ warns about std::allocator<void> in 'AsioHeaders' (the r-oldrel-macos WARN of 2.1.4).

## Reverse dependencies

None.
