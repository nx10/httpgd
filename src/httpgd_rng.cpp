#include "httpgd_rng.h"

#include <initializer_list>
#include <random>
#include <string>

namespace httpgd
{
namespace rng
{
namespace
{
// Draws straight from the OS entropy source, no seeded PRNG in between.
template <std::size_t N>
std::string random_chars(const char (&alphabet)[N], int length)
{
  std::random_device rd;
  std::uniform_int_distribution<int> dist(0, static_cast<int>(N) - 2);
  std::string out(length, '\0');
  for (int i = 0; i < length; ++i)
  {
    out[i] = alphabet[dist(rd)];
  }
  return out;
}
}  // namespace

std::string uuid()
{
  static const char hex[] = "0123456789abcdef";
  auto s = random_chars(hex, 32);
  for (const int pos : {20, 16, 12, 8})
  {
    s.insert(pos, 1, '-');
  }
  return s;
}

std::string token(int length)
{
  static const char alphanum[] =
      "0123456789"
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
      "abcdefghijklmnopqrstuvwxyz";
  return random_chars(alphanum, length);
}
}  // namespace rng
}  // namespace httpgd
