## Test environments

- Local: Windows 11, R 4.5.2.
- GitHub Actions: macOS, Windows, Ubuntu (R devel, release, oldrel-1, oldrel-2).
- R-hub: <fill in after the run>.
- win-builder: <fill in after unigd 1.0.0 is on CRAN: devel, release, oldrelease>.

## R CMD check results

0 errors | 0 warnings | 1 note

- installed size: <n> MB, mostly the compiled web server.

## Notes

- Requires unigd >= 1.0.0, now on CRAN.
- Compiled as C++20: under C++17, the macOS 11 SDK's libc++ warns about std::allocator<void> in 'AsioHeaders' (the r-oldrel-macos WARN of 2.1.4).

## Reverse dependencies

None.
